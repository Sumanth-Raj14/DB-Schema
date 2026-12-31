/**
 * sqlDumpExport.js — portable, binary-free SQL backup / dump for a LIVE database.
 *
 * A "backup" here means a single self-contained `.sql` script that recreates an
 * introspected database from scratch: `CREATE TABLE` DDL for every table,
 * `INSERT INTO` statements for the fetched rows, then the foreign keys. It needs
 * NO native tooling (no pg_dump / mysqldump / sqlcmd) — the whole dump is built
 * in JS from the relational model + rows the workbench already has, so it runs
 * anywhere the app runs (browser, Electron, headless).
 *
 * Three entry points:
 *   generateSqlDump(model, rowsByTable, opts)  → pure `.sql` string (unit-testable)
 *   downloadSqlDump(connectionId, model, opts) → fetch rows, build, trigger download
 *   downloadSchemaOnlySql(model, opts)         → schema-only (no data) download
 *
 * Load-order safety: foreign keys are emitted AFTER all tables + data (as trailing
 * `ALTER TABLE … ADD CONSTRAINT … FOREIGN KEY`), so inserting a child before its
 * parent can never violate a constraint. SQLite can't `ALTER … ADD FOREIGN KEY`,
 * so there FKs are inlined into `CREATE TABLE` and wrapped in
 * `PRAGMA foreign_keys = OFF/ON`.
 *
 * Purity: `generateSqlDump` never reads the clock — the caller passes
 * `opts.generatedAt` (epoch ms / Date / ISO string). Only the two download
 * helpers touch the DOM and default the timestamp to `Date.now()`.
 *
 * Expected shapes (from relationalModel.js `buildRelationalSchema`):
 *   model    : { engine, database, schemas:[{ name, system, tables:[Table] }] }
 *   Table    : { name, schema, kind, columns:[Column], primaryKey:[], foreignKeys:[],
 *                indexes:[], uniques:[], checks:[] }
 *   Column   : { name, type, rawType, nullable, default, isPk, isAutoIncrement,
 *                isIdentity, ... }
 *   rows     : array of plain objects keyed by column name (as api.fetchRows returns)
 */

import { api } from './api.js';
import { validateCheckExpression, checkRejectionNote } from './sqlExpr.js';
import { nPrefix } from './rowSql.js';

// ── Engine normalization ─────────────────────────────────────────────────────

/** Collapse any engine label (connection type / model.engine) to a canonical key. */
function engineKey(e) {
  const s = String(e || 'postgresql').toLowerCase();
  if (/maria/.test(s)) return 'mariadb';
  if (/mysql/.test(s)) return 'mysql';
  if (/mssql|sqlserver|sql[_ ]?server|synapse|azure-sql/.test(s)) return 'mssql';
  if (/sqlite/.test(s)) return 'sqlite';
  if (/oracle/.test(s)) return 'oracle';
  if (/postgres|redshift|cockroach|greenplum/.test(s)) return 'postgresql';
  return s;
}

const isMysql = (e) => e === 'mysql' || e === 'mariadb';
const isMssql = (e) => e === 'mssql';
const isSqlite = (e) => e === 'sqlite';
const isPg = (e) => e === 'postgresql';
const isOracle = (e) => e === 'oracle';

// ── Identifier + value quoting ───────────────────────────────────────────────

/** Dialect-aware identifier quoting (mirrors ddlGenerate.js). */
function quoteIdent(name, engine) {
  const n = String(name);
  if (isMysql(engine)) return '`' + n.replace(/`/g, '``') + '`';
  if (isMssql(engine)) return '[' + n.replace(/]/g, ']]') + ']';
  return '"' + n.replace(/"/g, '""') + '"'; // postgres / sqlite / oracle
}

/** Fully-qualified table reference (schema-qualified only when `multi`). */
function tableRef(table, engine, multi) {
  const q = (n) => quoteIdent(n, engine);
  if (multi && !isSqlite(engine) && table.schema) return `${q(table.schema)}.${q(table.name)}`;
  return q(table.name);
}

/** Hex-encode a byte array (for BLOB/bytea literals coming over JSON as {type:'Buffer',data}). */
function toHex(bytes) {
  let h = '';
  for (let i = 0; i < bytes.length; i++) h += (bytes[i] & 0xff).toString(16).padStart(2, '0');
  return h;
}

/** Escape + wrap a JS string as a SQL string literal for the dialect. */
function quoteString(str, engine) {
  let v = String(str);
  // MySQL/MariaDB treat backslash as an escape char unless NO_BACKSLASH_ESCAPES;
  // double it so the literal round-trips. Postgres (standard_conforming_strings)
  // and MSSQL/SQLite take backslash literally, so only single-quote doubling.
  if (isMysql(engine)) v = v.replace(/\\/g, '\\\\');
  v = v.replace(/'/g, "''");
  return `${nPrefix(engine, v)}'${v}'`;
}

/**
 * Serialize one JS value into a SQL literal for the dialect.
 * NULL/undefined → NULL, finite numbers/bigint unquoted, booleans dialect-aware,
 * Buffers → hex literal, objects/arrays → JSON text, everything else → quoted string.
 */
function quoteValue(value, engine) {
  if (value === null || value === undefined) return 'NULL';

  const t = typeof value;
  if (t === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (t === 'bigint') return value.toString();
  if (t === 'boolean') {
    if (isPg(engine)) return value ? 'TRUE' : 'FALSE';
    return value ? '1' : '0';
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'NULL' : quoteString(value.toISOString(), engine);
  }

  if (t === 'object') {
    // Node Buffer serialized over JSON, or a real byte array.
    const bytes = ArrayBuffer.isView(value)
      ? value
      : (value && value.type === 'Buffer' && Array.isArray(value.data) ? value.data : null);
    if (bytes) {
      const hex = toHex(bytes);
      if (isPg(engine)) return `'\\x${hex}'`;         // bytea hex format
      if (isSqlite(engine)) return `X'${hex}'`;        // blob literal
      if (isMysql(engine)) return `X'${hex}'`;         // 0x with no digits is an error
      if (isMssql(engine)) return `0x${hex}`;
      return quoteString(hex, engine);
    }
    // JSON / JSONB / array columns.
    return quoteString(JSON.stringify(value), engine);
  }

  return quoteString(value, engine);
}

// ── Column / DDL fragments ───────────────────────────────────────────────────

/** Column type as it should appear in DDL, applying autoincrement rewrites. */
function columnType(col, engine, singleColAutoPk) {
  const type = col.type || col.rawType || 'text';
  if (isPg(engine) && col.isAutoIncrement) {
    // SERIAL family owns its own sequence, so the dump needs no CREATE SEQUENCE.
    if (/big/i.test(type)) return 'BIGSERIAL';
    if (/small/i.test(type)) return 'SMALLSERIAL';
    return 'SERIAL';
  }
  if (isSqlite(engine) && singleColAutoPk) return 'INTEGER'; // must be INTEGER for AUTOINCREMENT
  return type;
}

/** True when a default expression is an auto-increment artifact we should drop. */
function isAutoDefault(def) {
  return /nextval\(|auto_increment|autoincrement|identity/i.test(String(def == null ? '' : def));
}

/**
 * One column definition line for CREATE TABLE.
 * `pkInline` requests the SQLite `INTEGER PRIMARY KEY AUTOINCREMENT` form.
 */
function columnClause(col, engine, opts) {
  const q = (n) => quoteIdent(n, engine);
  const parts = [q(col.name), columnType(col, engine, opts.pkInline)];

  // SQL Server works out the type of a computed column itself, and refuses to be told.
  if (isMssql(engine) && col.generated) return `${q(col.name)} ${col.generated}${/PERSISTED$/.test(col.generated) && col.nullable === false ? ' NOT NULL' : ''}`;

  if (col.generated) {
    parts.push(col.generated);
    if (col.nullable === false) parts.push('NOT NULL');
    return parts.join(' ');
  }

  if (opts.pkInline) {
    parts.push('PRIMARY KEY AUTOINCREMENT');
    return parts.join(' ');
  }

  if (isMssql(engine) && (col.isAutoIncrement || col.isIdentity)) parts.push('IDENTITY(1,1)');

  if (col.nullable === false) parts.push('NOT NULL');
  // A server older than MySQL 8 reads a bare TIMESTAMP as NOT NULL, set to now.
  else if (isMysql(engine) && /^timestamp/i.test(parts[1])) parts.push('NULL');

  // Keep a real default, but drop sequence/identity artifacts (handled by the type).
  if (!isAutoDefault(col.default) && col.default != null && col.default !== '') {
    parts.push(`DEFAULT ${col.default}`);
  }

  if (isMysql(engine) && col.isAutoIncrement) parts.push('AUTO_INCREMENT');
  return parts.join(' ');
}

/** Inline FOREIGN KEY clause (used for SQLite, or when opts.foreignKeys==='inline'). */
function inlineForeignKey(fk, engine) {
  const q = (n) => quoteIdent(n, engine);
  let s = `FOREIGN KEY (${fk.columns.map(q).join(', ')}) REFERENCES ${q(fk.refTable)} (${(fk.refColumns || []).map(q).join(', ')})`;
  if (fk.onDelete) s += ` ON DELETE ${fk.onDelete}`;
  if (fk.onUpdate) s += ` ON UPDATE ${fk.onUpdate}`;
  return s;
}

/** Trailing ALTER TABLE … ADD CONSTRAINT … FOREIGN KEY (load-order-safe). */
function alterForeignKey(table, fk, engine, multi) {
  const q = (n) => quoteIdent(n, engine);
  const name = fk.name || `fk_${table.name}_${fk.columns.join('_')}`;
  const ref = tableRef(table, engine, multi);
  const target = tableRef({ name: fk.refTable, schema: fk.refSchema || table.schema }, engine, multi);
  let s = `ALTER TABLE ${ref} ADD CONSTRAINT ${q(name)} ` +
    `FOREIGN KEY (${fk.columns.map(q).join(', ')}) ` +
    `REFERENCES ${target} (${(fk.refColumns || []).map(q).join(', ')})`;
  if (fk.onDelete) s += ` ON DELETE ${fk.onDelete}`;
  if (fk.onUpdate) s += ` ON UPDATE ${fk.onUpdate}`;
  return s + ';';
}

/** Ordered columns for a table (by ordinal, falling back to declared order). */
function orderedColumns(table) {
  const cols = table.columns || [];
  return [...cols].sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0));
}

/**
 * CREATE TABLE statement for one table.
 * PK is inline; checks are inline; FKs are inline only when `fkMode === 'inline'`.
 */
function createTableStatement(table, engine, multi, opts) {
  const q = (n) => quoteIdent(n, engine);
  const ref = tableRef(table, engine, multi);
  const cols = orderedColumns(table);
  const pk = table.primaryKey || [];

  // SQLite: a single INTEGER autoincrement PK must be declared inline on the column.
  const sqliteAutoPk =
    isSqlite(engine) && pk.length === 1 &&
    cols.some((c) => c.name === pk[0] && c.isAutoIncrement);

  const lines = cols.map((c) =>
    '  ' + columnClause(c, engine, { pkInline: sqliteAutoPk && c.name === pk[0] }));

  if (pk.length && !sqliteAutoPk) lines.push(`  PRIMARY KEY (${pk.map(q).join(', ')})`);

  // CHECK constraints. Engine-reported, so already valid SQL in this dialect —
  // but a dump is a script someone else runs later and the structural check is
  // nearly free, so it applies here too.
  for (const ck of table.checks || []) {
    const def = String(ck.definition || '').trim();
    if (!def) continue;
    const body = /^check\b/i.test(def) ? def : `CHECK (${def})`;
    if (!validateCheckExpression(body).ok) {
      lines.push('  ' + checkRejectionNote(table.name, def));
      continue;
    }
    lines.push('  ' + (ck.name ? `CONSTRAINT ${q(ck.name)} ${body}` : body));
  }

  // Inline FKs (SQLite always; other engines only if explicitly requested).
  if (opts.fkMode === 'inline') {
    for (const fk of table.foreignKeys || []) {
      if (!fk.columns || !fk.columns.length) continue;
      lines.push('  ' + inlineForeignKey(fk, engine));
    }
  }

  const drop = opts.includeDropTable ? `DROP TABLE IF EXISTS ${ref};\n` : '';
  return `${drop}CREATE TABLE ${ref} (\n${lines.join(',\n')}\n);`;
}

/** Secondary index / unique statements emitted after all tables (deduped vs PK). */
function indexStatements(table, engine, multi) {
  const q = (n) => quoteIdent(n, engine);
  const ref = tableRef(table, engine, multi);
  const out = [];
  const seen = new Set([(table.primaryKey || []).join(',')]);
  const push = (name, columns, unique, ix = {}) => {
    const sig = (ix.type || '') + columns.join(',');
    if (!sig || seen.has(sig)) return;
    seen.add(sig);
    const ixName = name || `${unique ? 'uq' : 'idx'}_${table.name}_${columns.join('_')}`;
    if (ix.constraint) { out.push(`ALTER TABLE ${ref} ADD CONSTRAINT ${q(ixName)} UNIQUE (${columns.map(q).join(', ')});`); return; }
    out.push(`CREATE ${ix.type ? `${ix.type} ` : unique ? 'UNIQUE ' : ''}INDEX ${q(ixName)} ON ${ref} (${ix.columnsSql || columns.map(q).join(', ')});`);
  };
  // These list the constraints apart from the indexes, which hold them as well.
  const constraint = isPg(engine) || isMssql(engine);
  if (constraint) for (const u of table.uniques || []) push(u.name, u.columns || [], true, { constraint });
  for (const ix of table.indexes || []) {
    if (ix.primary) continue;
    push(ix.name, ix.columns || [], !!ix.unique, ix);
  }
  if (!constraint) for (const u of table.uniques || []) push(u.name, u.columns || [], true);
  return out;
}

// ── INSERT generation ────────────────────────────────────────────────────────

/**
 * Batched multi-row INSERT statements for a table's rows.
 * Oracle (no multi-row VALUES) and MSSQL (1000-row cap) are handled.
 */
function insertStatements(table, rows, engine, multi, opts) {
  if (!rows || !rows.length) return [];
  const q = (n) => quoteIdent(n, engine);
  const ref = tableRef(table, engine, multi);
  const cols = orderedColumns(table).filter((c) => !c.generated);   // the engine computes those
  const colNames = cols.map((c) => c.name);
  const colList = colNames.map(q).join(', ');

  const multiRow = !isOracle(engine);
  let batchSize = opts.batchSize || 500;
  if (isMssql(engine)) batchSize = Math.min(batchSize, 1000); // T-SQL row-constructor cap
  if (!multiRow) batchSize = 1;

  const tuple = (row) => `(${colNames.map((name) => quoteValue(row[name], engine)).join(', ')})`;

  const out = [];
  const identityCol = cols.find((c) => c.isAutoIncrement || c.isIdentity);
  const idInsert = isMssql(engine) && identityCol; // rows carry explicit PK values

  if (idInsert) out.push(`SET IDENTITY_INSERT ${ref} ON;`);

  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    if (multiRow && batch.length > 1) {
      out.push(`INSERT INTO ${ref} (${colList}) VALUES\n${batch.map((r) => '  ' + tuple(r)).join(',\n')};`);
    } else {
      for (const r of batch) out.push(`INSERT INTO ${ref} (${colList}) VALUES ${tuple(r)};`);
    }
  }

  if (idInsert) out.push(`SET IDENTITY_INSERT ${ref} OFF;`);
  return out;
}

/** Postgres: realign SERIAL-owned sequences to MAX(id) after explicit-id inserts. */
function sequenceResets(table, engine, multi) {
  if (!isPg(engine)) return [];
  const ref = tableRef(table, engine, multi);
  const out = [];
  for (const c of table.columns || []) {
    if (!c.isAutoIncrement) continue;
    const col = quoteIdent(c.name, engine);
    // Single-quoted regclass literals so the ref survives regardless of quoting.
    const lit = (multi && table.schema ? `${table.schema}.${table.name}` : table.name).replace(/'/g, "''");
    out.push(
      `SELECT setval(pg_get_serial_sequence('${lit}', '${c.name.replace(/'/g, "''")}'), ` +
      `COALESCE((SELECT MAX(${col}) FROM ${ref}), 1), true);`);
  }
  return out;
}

// ── Header / timestamp ───────────────────────────────────────────────────────

/** Normalize opts.generatedAt (epoch ms / Date / ISO string) to an ISO string. */
function toIso(generatedAt) {
  if (generatedAt == null) return 'unknown';
  const d = generatedAt instanceof Date ? generatedAt : new Date(generatedAt);
  return Number.isNaN(d.getTime()) ? String(generatedAt) : d.toISOString();
}

// ── Public: pure dump generator ──────────────────────────────────────────────

/**
 * Build a portable `.sql` dump that recreates the database (schema + data).
 *
 * @param {Object} model        RelationalSchema from buildRelationalSchema.
 * @param {Object} rowsByTable  Map keyed by "schema.table" (bare "table" also accepted)
 *                              → array of row objects. Empty/missing → schema-only.
 * @param {Object} [opts]
 *   engine          Dialect key (defaults to model.engine).
 *   database        DB name for the header (defaults to model.database).
 *   generatedAt     Epoch ms / Date / ISO — REQUIRED for a timestamped header
 *                   (never read from the clock here).
 *   foreignKeys     'auto' | 'inline' | 'alter' (default 'auto': SQLite→inline, else→alter).
 *   includeSystem   Include system schemas (default false).
 *   includeDropTable Prefix each table with DROP TABLE IF EXISTS (default false).
 *   includeIndexes  Emit secondary indexes / uniques (default true).
 *   transaction     Wrap the data section in BEGIN/COMMIT (default true).
 *   batchSize       Rows per multi-row INSERT (default 500).
 *   truncatedTables Map "schema.table" → cap, to annotate truncated data.
 *   errorTables     Map "schema.table" → message, to annotate fetch failures.
 *   unordered       ["schema.table"] read in pages without a key to order by.
 * @returns {string} the complete SQL script.
 */
export function generateSqlDump(model, rowsByTable = {}, opts = {}) {
  const m = model || {};
  const engine = engineKey(opts.engine || m.engine);
  const database = opts.database || m.database || 'database';
  const includeSystem = !!opts.includeSystem;
  const includeIndexes = opts.includeIndexes !== false;
  const useTransaction = opts.transaction !== false;
  const truncated = opts.truncatedTables || {};
  const errors = opts.errorTables || {};
  const unordered = new Set(opts.unordered || []);

  const schemas = (m.schemas || []).filter((s) => includeSystem || !s.system);
  const tables = schemas.flatMap((s) => s.tables || []).filter((t) => t.kind === 'table');

  const multi = opts.qualifySchema != null
    ? !!opts.qualifySchema
    : new Set(tables.map((t) => t.schema)).size > 1;

  // FK strategy: trailing ALTER keeps insert order safe; SQLite can't ALTER-add
  // a FK, so it must inline them (guarded by PRAGMA foreign_keys OFF/ON).
  let fkMode = opts.foreignKeys || 'auto';
  if (fkMode === 'auto') fkMode = isSqlite(engine) ? 'inline' : 'alter';

  const key = (t) => `${t.schema}.${t.name}`;
  const rowsFor = (t) => rowsByTable[key(t)] || rowsByTable[t.name] || [];

  const out = [];

  // ── Header ─────────────────────────────────────────────────────────────────
  out.push('-- ============================================================');
  out.push(`-- SQL dump — ${database}`);
  out.push(`-- Engine:    ${engine}`);
  out.push(`-- Generated: ${toIso(opts.generatedAt ?? m.generatedAt)}`);
  out.push(`-- Tables:    ${tables.length}`);
  out.push('-- Portable, binary-free backup (no pg_dump/mysqldump required).');
  // Read page by page, so not from one moment in time.
  if (Object.values(rowsByTable).some((r) => r.length > SERVER_PAGE_CAP)) out.push('-- Rows changed while this backup was made may be missing or doubled.');
  out.push('-- ============================================================');
  out.push('');

  // The mode is mysqldump's: a zero date is accepted, and a key of 0 stays 0
  // instead of taking the next number.
  if (isMysql(engine)) out.push('SET FOREIGN_KEY_CHECKS = 0;', 'SET NAMES utf8mb4;', "SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';", '');
  if (isSqlite(engine)) out.push('PRAGMA foreign_keys = OFF;', '');
  // Otherwise a datetime is read as year-day-month where the sign-in's language is British.
  if (isMssql(engine)) out.push('SET DATEFORMAT ymd;', '');

  const made = multi ? [...new Set(tables.map((t) => t.schema))].filter((s) => s && !/^(public|dbo)$/.test(s)) : [];
  if (isPg(engine)) out.push(...made.map((s) => `CREATE SCHEMA IF NOT EXISTS ${quoteIdent(s, engine)};`));
  if (isMssql(engine)) out.push(...made.map((s) => `IF SCHEMA_ID(${quoteString(s, engine)}) IS NULL EXEC (${quoteString(`CREATE SCHEMA ${quoteIdent(s, engine)}`, engine)});`));

  // ── Schema: CREATE TABLE (+ indexes) ────────────────────────────────────────
  out.push('-- ---------- Schema ----------', '');
  for (const t of tables) {
    out.push(`-- Table: ${t.schema}.${t.name}`);
    out.push(createTableStatement(t, engine, multi, { fkMode, includeDropTable: !!opts.includeDropTable }));
    if (includeIndexes) {
      const ix = indexStatements(t, engine, multi);
      if (ix.length) out.push(...ix);
    }
    out.push('');
  }

  // ── Data: INSERTs ───────────────────────────────────────────────────────────
  const dataBlocks = [];
  for (const t of tables) {
    const rows = rowsFor(t);
    const notes = [];
    if (errors[key(t)]) notes.push(`-- WARNING: could not fetch rows for ${t.schema}.${t.name}: ${errors[key(t)]}`);
    if (unordered.has(key(t))) notes.push(`-- WARNING: ${t.schema}.${t.name} has no primary key, so rows may be missing or doubled in this backup.`);
    if (truncated[key(t)]) notes.push(`-- NOTE: data for ${t.schema}.${t.name} truncated to ${truncated[key(t)]} rows.`);
    const stmts = insertStatements(t, rows, engine, multi, { batchSize: opts.batchSize });
    if (!notes.length && !stmts.length) continue;
    dataBlocks.push(`-- Data: ${t.schema}.${t.name} (${rows.length} row${rows.length === 1 ? '' : 's'})`);
    dataBlocks.push(...notes, ...stmts, '');
  }

  if (dataBlocks.length) {
    out.push('-- ---------- Data ----------', '');
    if (useTransaction) out.push(isMssql(engine) ? 'BEGIN TRANSACTION;' : 'BEGIN;', '');
    out.push(...dataBlocks);
    if (useTransaction) out.push('COMMIT;', '');
  }

  // ── Postgres sequence realignment (after explicit-id data) ──────────────────
  if (isPg(engine)) {
    const resets = tables.flatMap((t) => (rowsFor(t).length ? sequenceResets(t, engine, multi) : []));
    if (resets.length) out.push('-- ---------- Sequence sync ----------', '', ...resets, '');
  }

  // ── Foreign keys (trailing ALTER; skipped when inlined) ─────────────────────
  if (fkMode === 'alter') {
    const fks = [];
    for (const t of tables) {
      for (const fk of t.foreignKeys || []) {
        if (fk.columns && fk.columns.length) fks.push(alterForeignKey(t, fk, engine, multi));
      }
    }
    if (fks.length) out.push('-- ---------- Foreign keys ----------', '', ...fks, '');
  }

  if (isMysql(engine)) out.push('SET FOREIGN_KEY_CHECKS = 1;');
  if (isSqlite(engine)) out.push('PRAGMA foreign_keys = ON;');

  // Every statement its own batch, as SQL Server's tools write one.
  const text = isMssql(engine) ? out.map((x) => (/;$/.test(x) ? `${x}\nGO` : x)) : out;
  return text.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

// ── Browser download helpers ─────────────────────────────────────────────────

/** Trigger a client-side download of `text` as `filename`. Browser-only. */
function triggerDownload(text, filename) {
  const blob = new Blob([text], { type: 'application/sql;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 100);
}

/** Filesystem-safe base name for the dump file. */
function safeName(name) {
  return String(name || 'database').replace(/[^\w.-]+/g, '_');
}

/**
 * Fetch every table's rows from the live connection, build a full dump, and
 * download it. Rows per table are capped at `opts.maxRows` (default DUMP_ROW_CAP); a
 * truncated table is annotated in the SQL with a NOTE comment.
 *
 * @param {string|number} connectionId  Live connection id.
 * @param {Object} model                RelationalSchema from buildRelationalSchema.
 * @param {Object} [opts]  engine, database, maxRows, generatedAt, includeSystem,
 *                         includeDropTable, foreignKeys, batchSize, transaction.
 * @returns {Promise<{success:boolean, tables:number, rows:number, filename:string}>}
 */
/** The server's own per-request ceiling (routes/data.js clamps pageSize here). */
export const SERVER_PAGE_CAP = 1000;

// A backup should be whole; this only stops one table from exhausting the
// browser's memory, and a table that reaches it is reported as incomplete.
export const DUMP_ROW_CAP = 1_000_000;

/** What to tell the user about a finished dump: missing rows are never "success". */
export function dumpMessage(r, done) {
  const short = r.incomplete.filter((t) => !r.unordered?.includes(t));
  if (short.length) return [`${done}, but these tables are not complete in it: ${r.incomplete.join(', ')}`, 'warn'];
  if (r.unordered?.length) return [`${done}, but these tables have no primary key, so rows may be missing or doubled in it: ${r.unordered.join(', ')}`, 'warn'];
  return [`${done} (${r.rows} rows, ${r.tables} tables)`, 'success'];
}

/**
 * Read a whole table by PAGING, up to `maxRows`.
 *
 * Asking for `maxRows` in one request silently returned 1000, because the
 * server clamps pageSize — and the old truncation check compared that 1000
 * against maxRows (5000), read as "not truncated", and wrote a short backup
 * with no warning. Every table over 1000 rows lost the rest.
 *
 * Takes the fetcher as an argument so the paging can be tested without a server.
 *
 * @returns {{rows: Array, capped: boolean, error: string|null}}
 */
export async function readAllRows(fetchRows, args, maxRows, pageCap = SERVER_PAGE_CAP) {
  const size = Math.min(pageCap, maxRows);
  const rows = [];
  let error = null;
  for (let page = 0; rows.length < maxRows; page++) {
    const res = await fetchRows({ ...args, page, pageSize: size });
    if (!res || !res.success) { error = (res && res.error) || 'fetch failed'; break; }
    const batch = res.rows || [];
    rows.push(...batch);
    if (batch.length < size) break;   // a short page is the end of the table
  }
  const capped = rows.length >= maxRows;
  if (rows.length > maxRows) rows.length = maxRows;
  return { rows, capped, error };
}

/** Read every table and build the dump text, without downloading it. */
export async function buildSqlDump(connectionId, model, opts = {}) {
  const m = model || {};
  const engine = opts.engine || m.engine;
  const database = opts.database || m.database || 'database';
  const maxRows = opts.maxRows ?? DUMP_ROW_CAP;
  const includeSystem = !!opts.includeSystem;

  const schemas = (m.schemas || []).filter((s) => includeSystem || !s.system);
  const tables = schemas.flatMap((s) => s.tables || []).filter((t) => t.kind === 'table');

  const rowsByTable = {};
  const truncatedTables = {};
  const errorTables = {};
  const unordered = [];
  let totalRows = 0;

  // One connection and one moment for the whole backup, where the engine has that: rows changed
  // meanwhile are then neither doubled nor missed, and the tables agree with each other.
  let snapshot;
  try { snapshot = (await api.openSnapshot(connectionId, database)).sessionId; }
  catch { /* read as without one, and the warning below stands */ }

  for (const t of tables) {
    const k = `${t.schema}.${t.name}`;
    const keyed = !!t.primaryKey?.length;
    try {
      // A table with no key has no order to page by, so a snapshot reads it in one piece.
      const got = await readAllRows(
        (args) => api.fetchRows(connectionId, args),
        {
          database, schema: t.schema, table: t.name, tieBreak: t.primaryKey,
          ...(snapshot && { snapshot, whole: !keyed, withCount: false }),
        },
        maxRows,
        snapshot && !keyed ? maxRows : SERVER_PAGE_CAP,
      );
      if (got.error && !got.rows.length) {
        rowsByTable[k] = [];
        errorTables[k] = got.error;
      } else {
        rowsByTable[k] = got.rows;
        totalRows += got.rows.length;
        if (got.rows.length > SERVER_PAGE_CAP && !keyed && !snapshot) unordered.push(k);
        if (got.capped) truncatedTables[k] = maxRows;
        // Rows read before a failure are kept, and the failure is still
        // reported: a partial table must not masquerade as a whole one.
        if (got.error) errorTables[k] = `${got.error} (after ${got.rows.length} rows)`;
      }
    } catch (e) {
      rowsByTable[k] = [];
      errorTables[k] = e && e.message ? e.message : String(e);
    }
  }
  if (snapshot) await api.closeSnapshot(snapshot).catch(() => { /* it closes itself when left idle */ });

  const sql = generateSqlDump(m, rowsByTable, {
    ...opts,
    engine,
    database,
    generatedAt: opts.generatedAt ?? Date.now(),
    maxRows,
    truncatedTables,
    errorTables,
    unordered,
  });

  return {
    success: true, sql, tables: tables.length, rows: totalRows, filename: `${safeName(database)}_dump.sql`,
    // Tables whose rows are not all in the dump, so a caller can say so.
    incomplete: [...new Set([...Object.keys(truncatedTables), ...Object.keys(errorTables), ...unordered])],
    unordered,
  };
}

export async function downloadSqlDump(connectionId, model, opts = {}) {
  const { sql, ...result } = await buildSqlDump(connectionId, model, opts);
  triggerDownload(sql, result.filename);
  return result;
}

/**
 * Build and download a SCHEMA-ONLY dump (CREATE TABLE + keys/indexes, no data).
 *
 * @param {Object} model  RelationalSchema from buildRelationalSchema.
 * @param {Object} [opts] engine, database, generatedAt, includeSystem, includeDropTable…
 * @returns {{success:boolean, filename:string}}
 */
export function downloadSchemaOnlySql(model, opts = {}) {
  const m = model || {};
  const database = opts.database || m.database || 'database';
  const sql = generateSqlDump(m, {}, {
    ...opts,
    engine: opts.engine || m.engine,
    database,
    generatedAt: opts.generatedAt ?? Date.now(),
  });
  const filename = `${safeName(database)}_schema.sql`;
  triggerDownload(sql, filename);
  return { success: true, filename };
}

export default generateSqlDump;
