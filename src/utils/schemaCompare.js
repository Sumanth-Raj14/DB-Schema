/**
 * schemaCompare.js — diff two normalized schemas and build a sync migration.
 *
 * Pure and dependency-free (reuses the DDL builders in ddlGenerate.js).
 * Inputs are arrays of normalized model tables (relationalModel.js
 * normalizeTable shape). compareSchemas() computes the structural diff;
 * syncDDL() emits the script that makes TARGET look like SOURCE.
 */

import { createTableDDL, createIndexDDL, foreignKeyDDL, dropForeignKeyDDL } from './ddlGenerate.js';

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

/** Identity of a foreign key for diffing: columns → refTable(refColumns) + actions. */
function fkKey(fk) {
  const act = (a) => {
    const v = String(a || '').toUpperCase();
    return v === 'NO ACTION' ? '' : v; // NO ACTION is the implicit default
  };
  return `${(fk.columns || []).map(lc).join(',')}>${lc(fk.refTable)}(${(fk.refColumns || []).map(lc).join(',')})|${act(fk.onDelete)}|${act(fk.onUpdate)}`;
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

function diffColumns(source, target) {
  const changes = [];
  if (normalizeType(source.type) !== normalizeType(target.type)) changes.push('type');
  if (isNotNull(source) !== isNotNull(target)) changes.push('nullable');
  if (normalizeDefault(source.default) !== normalizeDefault(target.default)) changes.push('default');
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
    const changes = diffColumns(sc, tc);
    if (changes.length) changedColumns.push({ name: sc.name, source: sc, target: tc, changes });
  }

  const tgtIx = new Set(realIndexes(target).map(indexKey));
  const srcIx = new Set(realIndexes(source).map(indexKey));
  const addedIndexes = realIndexes(source).filter((ix) => !tgtIx.has(indexKey(ix)));
  const removedIndexes = realIndexes(target).filter((ix) => !srcIx.has(indexKey(ix)));

  const tgtFk = new Set((target.foreignKeys || []).map(fkKey));
  const srcFk = new Set((source.foreignKeys || []).map(fkKey));
  const addedFks = (source.foreignKeys || []).filter((fk) => !tgtFk.has(fkKey(fk)));
  const removedFks = (target.foreignKeys || []).filter((fk) => !srcFk.has(fkKey(fk)));

  if (!addedColumns.length && !removedColumns.length && !changedColumns.length &&
      !addedIndexes.length && !removedIndexes.length && !addedFks.length && !removedFks.length) {
    return null;
  }
  return { name: source.name, source, target, addedColumns, removedColumns, changedColumns, addedIndexes, removedIndexes, addedFks, removedFks };
}

/**
 * Diff two arrays of normalized model tables (views ignored; names matched
 * case-insensitively). Deterministic: source order for added/changed/identical,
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
  if (/mysql|mariadb/.test(dialect)) return '`' + name + '`';
  if (/mssql|synapse/.test(dialect)) return '[' + name + ']';
  return '"' + name + '"';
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
      out.push(plain(`ALTER TABLE ${tref} CHANGE ${q(tc.name)} ${q(tc.name)} ${sc.type}${notNull ? ' NOT NULL' : ''};`));
    }
  } else if (/mssql|synapse/.test(dialect)) {
    if (typeChanged || nullChanged) {
      out.push(plain(`ALTER TABLE ${tref} ALTER COLUMN ${q(tc.name)} ${sc.type}${notNull ? ' NOT NULL' : ''};`));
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

function dropIndexDDL(tableName, ix, dialect, q) {
  const name = ix.name || `idx_${tableName}_${(ix.columns || []).join('_')}`;
  if (/mysql|mariadb/.test(dialect)) return `ALTER TABLE ${q(tableName)} DROP INDEX ${q(name)};`;
  if (/mssql|synapse/.test(dialect)) return `DROP INDEX ${q(name)} ON ${q(tableName)};`;
  return `DROP INDEX ${q(name)};`;
}

const addFkDDL = (tableName, fk, dialect) => foreignKeyDDL({
  fromTable: tableName,
  fromColumns: fk.columns,
  toTable: fk.refTable,
  toColumns: fk.refColumns,
  onDelete: fk.onDelete,
  onUpdate: fk.onUpdate,
  name: fk.name || undefined,
}, dialect);

/**
 * Build the migration that makes TARGET look like SOURCE.
 * @param {Object} diff  Result of compareSchemas().
 * @returns {{statements: {sql:string, destructive:boolean, note?:string}[], sql:string}}
 */
export function syncDDL(diff, dialect = 'postgresql', opts = {}) {
  const q = (n) => quoteIdent(n, dialect);
  const statements = [];

  // 1) New tables.
  for (const t of diff.added) statements.push(plain(createTableDDL(t, dialect)));

  // 2) ALTERs on changed tables (adds and modifications only; drops are destructive → last).
  for (const c of diff.changed) {
    const tref = q(c.target.name);
    // T-SQL rejects the COLUMN keyword in ADD.
    for (const col of c.addedColumns) statements.push(plain(`ALTER TABLE ${tref} ADD ${/mssql|synapse/.test(dialect) ? '' : 'COLUMN '}${columnDef(col, q)};`));
    for (const ch of c.changedColumns) statements.push(...alterColumnStmts(tref, ch, dialect, q));
  }

  // 3) New indexes and foreign keys — for added tables and changed ones.
  for (const t of diff.added) {
    for (const ix of realIndexes(t)) {
      const sql = createIndexDDL(t.name, ix, dialect);
      if (sql) statements.push(plain(sql));
    }
    for (const fk of t.foreignKeys || []) statements.push(wrap(addFkDDL(t.name, fk, dialect)));
  }
  for (const c of diff.changed) {
    for (const ix of c.addedIndexes) {
      const sql = createIndexDDL(c.target.name, ix, dialect);
      if (sql) statements.push(plain(sql));
    }
    for (const fk of c.addedFks) statements.push(wrap(addFkDDL(c.target.name, fk, dialect)));
  }

  // 4) Destructive statements last, each flagged. FKs drop first (they may
  // reference removed tables/columns/indexes), then indexes, then columns,
  // then tables.
  for (const c of diff.changed) {
    for (const fk of c.removedFks) {
      const name = fk.name || `fk_${c.target.name}_${(fk.columns || []).join('_')}`;
      statements.push(wrap(dropForeignKeyDDL({ fromTable: c.target.name, name }, dialect), true));
    }
  }
  for (const c of diff.changed) {
    for (const ix of c.removedIndexes) statements.push(plain(dropIndexDDL(c.target.name, ix, dialect, q), true));
  }
  for (const c of diff.changed) {
    const tref = q(c.target.name);
    for (const col of c.removedColumns) statements.push(plain(`ALTER TABLE ${tref} DROP COLUMN ${q(col.name)};`, true));
  }
  // ponytail: removed tables drop in target order — mutually-referencing removed
  // tables would need dependency sorting (or DROP ... CASCADE on postgres).
  for (const t of diff.removed) statements.push(plain(`DROP TABLE ${q(t.name)};`, true));

  const sql = statements
    .filter((s) => !s.destructive || opts.includeDestructive)
    .map((s) => s.sql)
    .join('\n');

  return { statements, sql };
}
