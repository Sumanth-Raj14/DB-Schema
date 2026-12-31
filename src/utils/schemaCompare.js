/**
 * schemaCompare.js — diff two normalized schemas and build a sync migration.
 *
 * Pure and dependency-free (reuses the DDL builders in ddlGenerate.js).
 * Inputs are arrays of normalized model tables (relationalModel.js
 * normalizeTable shape). compareSchemas() computes the structural diff;
 * syncDDL() emits the script that makes TARGET look like SOURCE.
 */

import { createTableDDL, createIndexDDL, foreignKeyDDL, dropForeignKeyDDL, mssqlColumnType, mysqlColumnDef } from './ddlGenerate.js';
import { CATALOG_BY_TYPE } from './engineCatalog.js';

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

const lc = (s) => String(s ?? '').toLowerCase();

// Small alias map: common cross-dialect spellings of the same type.
const TYPE_ALIASES = {
  int: 'int', integer: 'int', int4: 'int', serial: 'int', serial4: 'int',
  bigint: 'bigint', int8: 'bigint', bigserial: 'bigint', serial8: 'bigint',
  smallint: 'smallint', int2: 'smallint',
  varchar: 'varchar', 'character varying': 'varchar',
  bool: 'bool', boolean: 'bool',
  float8: 'float8', 'double precision': 'float8',
  char: 'char', character: 'char', bpchar: 'char',
  numeric: 'numeric', decimal: 'numeric',
};

/** Canonical form of a formatted type string, e.g. 'character varying (50)' → 'varchar(50)'. */
function normalizeType(type) {
  const s = lc(type).trim().replace(/\s+/g, ' ');
  const m = s.match(/^([a-z0-9_ ]+?)\s*(\(.*\))?$/);
  if (!m) return s;
  const base = TYPE_ALIASES[m[1].trim()] || m[1].trim();
  return base + (m[2] ? m[2].replace(/\s+/g, '') : '');
}

/** null/undefined/'' → null; strip surrounding quotes/parens (nested too). */
function normalizeDefault(v) {
  if (v == null) return null;
  let s = String(v).trim();
  for (;;) {
    const m = s.match(/^\((.*)\)$/) || s.match(/^'(.*)'$/) || s.match(/^"(.*)"$/);
    if (!m) break;
    s = m[1].trim();
  }
  return s === '' ? null : s;
}

const isNotNull = (c) => c.nullable === false;

/** Identity of an index for diffing: columns + uniqueness, NOT its name. */
const indexKey = (ix) => `${(ix.columns || []).map(lc).join(',')}|${ix.unique ? 'u' : ''}`;

/** The schema a key points into, or '' for the table's own, whatever that one is called on this side. */
const otherSchema = (fk, own) => (fk.refSchema && lc(fk.refSchema) !== lc(own) ? fk.refSchema : '');

/** True when `fk`, a key of table `from`, points at table `to` (both from the same side). */
const pointsAt = (from, fk, to) => lc(fk.refTable) === lc(to.name) && lc(fk.refSchema || from.schema) === lc(to.schema);

/** Identity of a foreign key for diffing: columns → refTable(refColumns) + actions. */
function fkKey(fk, ownSchema) {
  const act = (a) => {
    const v = String(a || '').toUpperCase();
    return v === 'NO ACTION' ? '' : v; // NO ACTION is the implicit default
  };
  return `${(fk.columns || []).map(lc).join(',')}>${lc(otherSchema(fk, ownSchema))}.${lc(fk.refTable)}(${(fk.refColumns || []).map(lc).join(',')})|${act(fk.onDelete)}|${act(fk.onUpdate)}`;
}

/** Non-primary, non-automatic indexes. PK-backing indexes are covered by the
    table's PK, and engine-generated constraint indexes (sqlite_autoindex_* for
    UNIQUE/PK, pg's *_pkey) use reserved names that CREATE INDEX cannot re-create
    — emitting them would fail mid-migration and halt the apply. */
const AUTO_INDEX_RE = /^(sqlite_autoindex_|.*_pkey$)/i;
const realIndexes = (t) => (t.indexes || []).filter((ix) => !ix.primary && !AUTO_INDEX_RE.test(ix.name || ''));

// ---------------------------------------------------------------------------
// compareSchemas
// ---------------------------------------------------------------------------

function diffColumns(source, target, twoSchemas) {
  const changes = [];
  // Across differently named schemas each side numbers from its own sequence.
  // "Syncing" the default would point the target at the source's.
  const ownSequences = twoSchemas && [source, target].every((c) => /^nextval\(/i.test(c.default ?? ''));
  if (normalizeType(source.type) !== normalizeType(target.type)) changes.push('type');
  if (isNotNull(source) !== isNotNull(target)) changes.push('nullable');
  if (!ownSequences && normalizeDefault(source.default) !== normalizeDefault(target.default)) changes.push('default');
  return changes;
}

function diffTable(source, target) {
  const tgtCols = new Map(target.columns.map((c) => [lc(c.name), c]));
  const srcCols = new Set(source.columns.map((c) => lc(c.name)));

  const addedColumns = source.columns.filter((c) => !tgtCols.has(lc(c.name)));
  const removedColumns = target.columns.filter((c) => !srcCols.has(lc(c.name)));
  const changedColumns = [];
  for (const sc of source.columns) {
    const tc = tgtCols.get(lc(sc.name));
    if (!tc) continue;
    const changes = diffColumns(sc, tc, lc(source.schema) !== lc(target.schema));
    if (changes.length) changedColumns.push({ name: sc.name, source: sc, target: tc, changes });
  }

  const tgtIx = new Set(realIndexes(target).map(indexKey));
  const srcIx = new Set(realIndexes(source).map(indexKey));
  const addedIndexes = realIndexes(source).filter((ix) => !tgtIx.has(indexKey(ix)));
  const removedIndexes = realIndexes(target).filter((ix) => !srcIx.has(indexKey(ix)));

  const tgtFk = new Set((target.foreignKeys || []).map((fk) => fkKey(fk, target.schema)));
  const srcFk = new Set((source.foreignKeys || []).map((fk) => fkKey(fk, source.schema)));
  const addedFks = (source.foreignKeys || []).filter((fk) => !tgtFk.has(fkKey(fk, source.schema)));
  const removedFks = (target.foreignKeys || []).filter((fk) => !srcFk.has(fkKey(fk, target.schema)));

  if (!addedColumns.length && !removedColumns.length && !changedColumns.length &&
      !addedIndexes.length && !removedIndexes.length && !addedFks.length && !removedFks.length) {
    return null;
  }
  return { name: source.name, source, target, addedColumns, removedColumns, changedColumns, addedIndexes, removedIndexes, addedFks, removedFks };
}

/**
 * Diff two arrays of normalized model tables, one schema each (views ignored;
 * names matched case-insensitively; the two schemas may be named differently). Deterministic: source order for added/changed/identical,
 * target order for removed.
 */
export function compareSchemas(sourceTables, targetTables) {
  const onlyTables = (arr) => (arr || []).filter((t) => (t.kind || 'table') === 'table');
  const src = onlyTables(sourceTables);
  const tgt = onlyTables(targetTables);
  const tgtByName = new Map(tgt.map((t) => [lc(t.name), t]));
  const srcNames = new Set(src.map((t) => lc(t.name)));

  const added = [];
  const changed = [];
  const identical = [];
  for (const s of src) {
    const t = tgtByName.get(lc(s.name));
    if (!t) { added.push(s); continue; }
    const d = diffTable(s, t);
    if (d) changed.push(d);
    else identical.push(s.name);
  }
  const removed = tgt.filter((t) => !srcNames.has(lc(t.name)));

  return { added, removed, changed, identical };
}

// ---------------------------------------------------------------------------
// syncDDL
// ---------------------------------------------------------------------------

function quoteIdent(name, dialect) {
  const s = String(name);
  if (/mysql|mariadb/.test(dialect)) return '`' + s.replaceAll('`', '``') + '`';
  if (/mssql|synapse/.test(dialect)) return '[' + s.replaceAll(']', ']]') + ']';
  return '"' + s.replaceAll('"', '""') + '"';
}

function columnDef(c, q) {
  const parts = [`${q(c.name)} ${c.type || 'text'}`];
  if (c.nullable === false) parts.push('NOT NULL');
  if (c.default != null && c.default !== '') parts.push(`DEFAULT ${c.default}`);
  return parts.join(' ');
}

/** Collapse a '--' comment (possibly multi-line) into one '-- NOTE:' statement. */
function noteStmt(text, destructive = false) {
  const msg = String(text).split('\n').map((l) => l.replace(/^--\s*(NOTE:\s*)?/, '')).join(' ').trim();
  return { sql: `-- NOTE: ${msg}`, destructive, note: msg };
}

const plain = (sql, destructive = false) => ({ sql, destructive });
/** Wrap a ddlGenerate result: comment output becomes a NOTE statement. */
const wrap = (sql, destructive = false) => (sql.startsWith('--') ? noteStmt(sql, destructive) : plain(sql, destructive));

/** ALTER statements for one changed column — mirrors diffTableToDDL's dialect patterns. */
function alterColumnStmts(tref, change, dialect, q) {
  const { source: sc, target: tc, changes } = change;
  const out = [];
  const notNull = isNotNull(sc);
  const typeChanged = changes.includes('type');
  const nullChanged = changes.includes('nullable');

  if (/mysql|mariadb/.test(dialect)) {
    if (typeChanged || nullChanged) {
      // A default that is changing is set by the statement below, not said again here.
      const def = mysqlColumnDef(sc.type, tc, notNull, changes.includes('default') ? null : tc.default);
      out.push(plain(`ALTER TABLE ${tref} CHANGE ${q(tc.name)} ${q(tc.name)} ${def};`));
    }
  } else if (/mssql|synapse/.test(dialect)) {
    if (typeChanged || nullChanged) {
      // The target keeps its own collation, and its alias type while the type stays.
      const type = mssqlColumnType(sc.type, { aliasType: typeChanged ? null : tc.aliasType, collation: tc.collation });
      out.push(plain(`ALTER TABLE ${tref} ALTER COLUMN ${q(tc.name)} ${type}${notNull ? ' NOT NULL' : ''};`));
    }
  } else if (dialect === 'sqlite') {
    if (typeChanged) out.push(noteStmt(`SQLite cannot ALTER column type for ${tc.name}; recreate the table to change it.`));
    if (nullChanged) out.push(noteStmt(`SQLite cannot change NULL/NOT NULL for ${tc.name} in place.`));
  } else {
    if (typeChanged) out.push(plain(`ALTER TABLE ${tref} ALTER COLUMN ${q(tc.name)} TYPE ${sc.type};`));
    if (nullChanged) out.push(plain(`ALTER TABLE ${tref} ALTER COLUMN ${q(tc.name)} ${notNull ? 'SET' : 'DROP'} NOT NULL;`));
  }

  if (changes.includes('default')) {
    if (dialect === 'sqlite') {
      out.push(noteStmt(`SQLite cannot change the DEFAULT for ${tc.name} in place.`));
    } else if (/mssql|synapse/.test(dialect)) {
      out.push(noteStmt(`Changing the DEFAULT for ${tc.name} requires dropping and re-adding its default constraint on ${dialect}.`));
    } else if (sc.default == null || sc.default === '') {
      out.push(plain(`ALTER TABLE ${tref} ALTER COLUMN ${q(tc.name)} DROP DEFAULT;`));
    } else {
      out.push(plain(`ALTER TABLE ${tref} ALTER COLUMN ${q(tc.name)} SET DEFAULT ${sc.default};`));
    }
  }
  return out;
}

function dropIndexDDL(tableName, schema, ix, dialect, q) {
  const at = (n) => (schema ? `${q(schema)}.${q(n)}` : q(n));
  const name = ix.name || `idx_${tableName}_${(ix.columns || []).join('_')}`;
  if (/mysql|mariadb/.test(dialect)) return `ALTER TABLE ${at(tableName)} DROP INDEX ${q(name)};`;
  if (/mssql|synapse/.test(dialect)) return `DROP INDEX ${q(name)} ON ${at(tableName)};`;
  return `DROP INDEX ${at(name)};`; // an index lives in its table's schema
}

/**
 * Removed tables, each before the ones it references. `cycle` holds the keys
 * that close a loop: no order works until those are gone.
 */
function dropOrder(tables) {
  const order = [];
  const cycle = [];
  const done = new Map(); // table → false while its references are being walked
  const visit = (t) => {
    done.set(t, false);
    for (const fk of t.foreignKeys || []) {
      const to = tables.find((o) => o !== t && pointsAt(t, fk, o));
      if (!to) continue;
      if (done.get(to) === false) cycle.push([t, fk]);
      else if (!done.has(to)) visit(to);
    }
    done.set(t, true);
    order.unshift(t);
  };
  for (const t of tables) if (!done.has(t)) visit(t);
  return { order, cycle };
}

/**
 * Build the migration that makes TARGET look like SOURCE.
 * @param {Object} diff  Result of compareSchemas().
 * @param {Object} [opts] includeDestructive; targetSchema, the compared target
 *   schema. Without it names are bare and resolve through the search path, which
 *   can hit a same-named table in another schema.
 * @returns {{statements: {sql:string, destructive:boolean, note?:string}[], sql:string}}
 */
export function syncDDL(diff, dialect = 'postgresql', opts = {}) {
  const q = (n) => quoteIdent(n, dialect);
  const statements = [];
  const kind = CATALOG_BY_TYPE[dialect]?.kind || dialect;
  // The schema to write before a name. None for SQLite (one schema, and none
  // allowed after ON or REFERENCES), for QuestDB, or for the 'default' that the
  // JDBC/ODBC drivers make up. ponytail: a JDBC schema really called 'default'
  // stays bare too; the drivers would have to say when the name is made up.
  const ns = (schema) => (!opts.targetSchema || kind === 'sqlite' || kind === 'questdb'
    || (/^(jdbc|odbc)$/.test(kind) && schema === 'default') ? '' : schema || '');
  const ref = (t) => (ns(t.schema) ? `${q(ns(t.schema))}.${q(t.name)}` : q(t.name));
  // A serial column counts from a sequence of its own. Copying its default would point the target at the source's.
  const SERIAL = { int2: 'smallserial', smallint: 'smallserial', int4: 'serial', integer: 'serial', int8: 'bigserial', bigint: 'bigserial' };
  const own = (table, c) => {
    const counted = /^nextval\('(.+)'::regclass\)$/i.exec(c.default ?? '')?.[1];
    const serial = kind === 'postgres' && SERIAL[lc(c.type)];
    if (!serial || lc(counted?.split('.').pop().replaceAll('"', '')) !== lc(`${table}_${c.name}_seq`)) return c;
    return { ...c, type: serial, default: null };
  };
  // Added tables and keys are described by the source side; they land in the target's schema.
  const addIndex = (table, schema, ix) => createIndexDDL(table, ix, dialect, ns(schema));
  const addFk = (source, table, schema, fk) => foreignKeyDDL({
    fromSchema: ns(schema),
    fromTable: table,
    fromColumns: fk.columns,
    toSchema: ns(otherSchema(fk, source.schema) || schema),
    toTable: fk.refTable,
    toColumns: fk.refColumns,
    onDelete: fk.onDelete,
    onUpdate: fk.onUpdate,
    name: fk.name || undefined,
  }, dialect);
  const dropFk = (t, fk) => dropForeignKeyDDL({
    fromSchema: ns(t.schema), fromTable: t.name, name: fk.name || `fk_${t.name}_${(fk.columns || []).join('_')}`,
  }, dialect);

  // 1) New tables.
  for (const t of diff.added) statements.push(plain(createTableDDL({ ...t, columns: t.columns.map((c) => own(t.name, c)), schema: ns(opts.targetSchema) }, dialect, { multi: true })));

  // 2) ALTERs on changed tables (adds and modifications only; drops are destructive → last).
  for (const c of diff.changed) {
    const tref = ref(c.target);
    // T-SQL rejects the COLUMN keyword in ADD.
    for (const col of c.addedColumns) statements.push(plain(`ALTER TABLE ${tref} ADD ${/mssql|synapse/.test(dialect) ? '' : 'COLUMN '}${columnDef(own(c.source.name, col), q)};`));
    for (const ch of c.changedColumns) statements.push(...alterColumnStmts(tref, ch, dialect, q));
  }

  // 3) New indexes and foreign keys — for added tables and changed ones.
  for (const t of diff.added) {
    for (const ix of realIndexes(t)) {
      const sql = addIndex(t.name, opts.targetSchema, ix);
      if (sql) statements.push(plain(sql));
    }
    for (const fk of t.foreignKeys || []) statements.push(wrap(addFk(t, t.name, opts.targetSchema, fk)));
  }
  for (const c of diff.changed) {
    for (const ix of c.addedIndexes) {
      const sql = addIndex(c.target.name, c.target.schema, ix);
      if (sql) statements.push(plain(sql));
    }
    for (const fk of c.addedFks) statements.push(wrap(addFk(c.source, c.target.name, c.target.schema, fk)));
  }

  // 4) Destructive statements last, each flagged. FKs drop first (they may
  // reference removed tables/columns/indexes), then indexes, then columns,
  // then tables.
  for (const c of diff.changed) {
    for (const fk of c.removedFks) statements.push(wrap(dropFk(c.target, fk), true));
  }
  const { order, cycle } = dropOrder(diff.removed);
  // A table on its way out must also let go of one that stays but loses what the key points at.
  const same = (a, b) => a.map(lc).sort().join() === b.map(lc).sort().join();
  const pinned = diff.removed.flatMap((t) => (t.foreignKeys || [])
    .filter((fk) => diff.changed.some((c) => pointsAt(t, fk, c.target) && (
      c.removedColumns.some((col) => fk.refColumns.map(lc).includes(lc(col.name)))
      || c.removedIndexes.some((ix) => ix.unique && same(ix.columns, fk.refColumns)))))
    .map((fk) => [t, fk]));
  // SQLite and DuckDB cannot drop a key on its own.
  if (kind !== 'sqlite' && kind !== 'duckdb') {
    for (const [t, fk] of [...cycle, ...pinned]) statements.push(wrap(dropFk(t, fk), true));
  }
  for (const c of diff.changed) {
    for (const ix of c.removedIndexes) statements.push(plain(dropIndexDDL(c.target.name, ns(c.target.schema), ix, dialect, q), true));
  }
  for (const c of diff.changed) {
    const tref = ref(c.target);
    for (const col of c.removedColumns) statements.push(plain(`ALTER TABLE ${tref} DROP COLUMN ${q(col.name)};`, true));
  }
  // No CASCADE: it would silently drop keys that tables in other schemas hold.
  for (const t of order) statements.push(plain(`DROP TABLE ${ref(t)};`, true));

  const sql = statements
    .filter((s) => !s.destructive || opts.includeDestructive)
    .map((s) => s.sql)
    .join('\n');

  return { statements, sql };
}
