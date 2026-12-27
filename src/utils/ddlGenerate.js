/**
 * ddlGenerate.js — diff an edited table against its original and emit ALTER DDL.
 *
 * Powers in-diagram editing: the user edits a table card (rename, retype,
 * add/drop columns) and gets a reviewable migration script — never auto-applied.
 * Pure and dependency-free → unit-tested across dialects.
 *
 * Column contract (edited.columns):
 *   { name, type, nullable, default, originalName? }
 *   - originalName present → an existing column (may be renamed/retyped)
 *   - originalName absent  → a new column (ADD COLUMN)
 *   before columns whose name is not referenced by any originalName → DROP COLUMN
 */

import { allTables } from './relationalModel.js';

// Mirrors server/routes/data.js quoteIdent: the dialect's own quote char is
// doubled so a crafted table/column name can't close the identifier and stack a
// second statement (every name here comes from a free-text input).
function quoteIdent(name, dialect) {
  const s = String(name ?? '');
  if (dialect === 'mysql' || dialect === 'mariadb' || dialect === 'aurora-mysql') return '`' + s.replaceAll('`', '``') + '`';
  if (dialect === 'mssql' || dialect === 'synapse') return '[' + s.replaceAll(']', ']]') + ']';
  return '"' + s.replaceAll('"', '""') + '"'; // postgres family + sqlite + oracle
}

/** T-SQL string literal — sp_rename takes names as literals, not identifiers. */
const lit = (s) => "'" + String(s ?? '').replaceAll("'", "''") + "'";

const isMysql = (d) => /mysql|mariadb/.test(d);
const isMssql = (d) => /mssql|synapse/.test(d);
const isSqlite = (d) => d === 'sqlite';
const isOracle = (d) => d === 'oracle';

function colDef(c, q) {
  const parts = [`${q(c.name)} ${c.type || 'text'}`];
  if (c.nullable === false) parts.push('NOT NULL');
  if (c.default != null && c.default !== '') parts.push(`DEFAULT ${c.default}`);
  return parts.join(' ');
}

/**
 * `before.schema` (optional) qualifies every statement — unqualified DDL is
 * resolved through search_path and would hit a same-named table in another schema.
 * @returns {string[]} ordered ALTER statements (empty if no changes)
 */
export function diffTableToDDL(before, edited, dialect = 'postgresql') {
  const q = (n) => quoteIdent(n, dialect);
  const ref = (n) => (before.schema ? `${q(before.schema)}.${q(n)}` : q(n));
  const plain = (n) => (before.schema ? `${before.schema}.${n}` : n); // sp_rename literal form
  const stmts = [];
  const startName = before.name;
  let tref = ref(startName);
  let tplain = plain(startName);

  // Rename table.
  if (edited.name && edited.name !== startName) {
    if (isMssql(dialect)) stmts.push(`EXEC sp_rename ${lit(tplain)}, ${lit(edited.name)};`);
    else stmts.push(`ALTER TABLE ${ref(startName)} RENAME TO ${q(edited.name)};`);
    tref = ref(edited.name);
    tplain = plain(edited.name);
  }

  // ADD COLUMN is postgres/mysql/sqlite syntax: T-SQL is `ADD col type`, Oracle `ADD (col type)`.
  const addColumn = (col) => {
    if (isMssql(dialect)) return `ALTER TABLE ${tref} ADD ${colDef(col, q)};`;
    if (isOracle(dialect)) return `ALTER TABLE ${tref} ADD (${colDef(col, q)});`;
    return `ALTER TABLE ${tref} ADD COLUMN ${colDef(col, q)};`;
  };

  const beforeByName = new Map(before.columns.map((c) => [c.name, c]));
  const keptOriginals = new Set();

  for (const col of edited.columns) {
    if (!col.originalName) {
      stmts.push(addColumn(col));
      continue;
    }
    keptOriginals.add(col.originalName);
    const orig = beforeByName.get(col.originalName);
    if (!orig) { // originalName no longer exists in before → treat as add
      stmts.push(addColumn(col));
      continue;
    }
    const renamed = col.name !== col.originalName;
    const retyped = (col.type || '') !== (orig.type || '');
    const nullChanged = (col.nullable === false) !== (orig.nullable === false);

    if (isMysql(dialect)) {
      // MySQL folds rename+type+null into one CHANGE statement.
      if (renamed || retyped || nullChanged) {
        const nn = col.nullable === false ? ' NOT NULL' : '';
        stmts.push(`ALTER TABLE ${tref} CHANGE ${q(col.originalName)} ${q(col.name)} ${col.type || orig.type}${nn};`);
      }
      continue;
    }

    if (renamed) {
      if (isMssql(dialect)) stmts.push(`EXEC sp_rename ${lit(`${tplain}.${col.originalName}`)}, ${lit(col.name)}, 'COLUMN';`);
      else stmts.push(`ALTER TABLE ${tref} RENAME COLUMN ${q(col.originalName)} TO ${q(col.name)};`);
    }
    if (retyped) {
      if (isSqlite(dialect)) stmts.push(`-- SQLite cannot ALTER column type for ${col.name}; recreate the table to change it.`);
      else if (isMssql(dialect)) stmts.push(`ALTER TABLE ${tref} ALTER COLUMN ${q(col.name)} ${col.type}${col.nullable === false ? ' NOT NULL' : ''};`);
      // Oracle has no ALTER COLUMN … TYPE; nullability is left to the block below
      // so a MODIFY never restates a NOT NULL the column already has (ORA-01442).
      else if (isOracle(dialect)) stmts.push(`ALTER TABLE ${tref} MODIFY (${q(col.name)} ${col.type});`);
      else stmts.push(`ALTER TABLE ${tref} ALTER COLUMN ${q(col.name)} TYPE ${col.type};`);
    }
    if (nullChanged && !isMysql(dialect) && !isMssql(dialect)) {
      if (isSqlite(dialect)) stmts.push(`-- SQLite cannot change NULL/NOT NULL for ${col.name} in place.`);
      else if (isOracle(dialect)) stmts.push(`ALTER TABLE ${tref} MODIFY (${q(col.name)} ${col.nullable === false ? 'NOT NULL' : 'NULL'});`);
      else stmts.push(`ALTER TABLE ${tref} ALTER COLUMN ${q(col.name)} ${col.nullable === false ? 'SET' : 'DROP'} NOT NULL;`);
    }
  }

  // Dropped columns.
  for (const c of before.columns) {
    if (!keptOriginals.has(c.name)) {
      stmts.push(`ALTER TABLE ${tref} DROP COLUMN ${q(c.name)};`);
    }
  }

  return stmts;
}

/** Emit DDL to drop an existing foreign key constraint. */
export function dropForeignKeyDDL(spec, dialect = 'postgresql') {
  const q = (n) => quoteIdent(n, dialect);
  if (isSqlite(dialect)) return `-- SQLite cannot drop a foreign key with ALTER TABLE; recreate ${spec.fromTable} without it.`;
  if (isMysql(dialect)) return `ALTER TABLE ${q(spec.fromTable)} DROP FOREIGN KEY ${q(spec.name)};`;
  return `ALTER TABLE ${q(spec.fromTable)} DROP CONSTRAINT ${q(spec.name)};`;
}

export function diffTableToSQL(before, edited, dialect = 'postgresql') {
  return diffTableToDDL(before, edited, dialect).join('\n');
}

/** CREATE TABLE DDL for a relational-model table (PK inline; FKs added separately). */
export function createTableDDL(table, dialect = 'postgresql', opts = {}) {
  const q = (n) => quoteIdent(n, dialect);
  const ref = opts.multi && table.schema ? `${q(table.schema)}.${q(table.name)}` : q(table.name);
  const lines = table.columns.map((c) => '  ' + colDef({ name: c.name, type: c.type, nullable: c.nullable, default: c.default }, q));
  if (table.primaryKey?.length) lines.push(`  PRIMARY KEY (${table.primaryKey.map(q).join(', ')})`);
  return `CREATE TABLE ${ref} (\n${lines.join(',\n')}\n);`;
}

/** CREATE INDEX DDL for a (possibly composite / unique) index on a table.
 * index = { name?, columns:[colName], unique? }. Empty column list → '' (skipped). */
export function createIndexDDL(tableName, index, dialect = 'postgresql') {
  const q = (n) => quoteIdent(n, dialect);
  const cols = (index.columns || []).filter(Boolean);
  if (!cols.length) return '';
  const name = (index.name && index.name.trim()) || `idx_${tableName}_${cols.join('_')}`;
  return `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${q(name)} ON ${q(tableName)} (${cols.map(q).join(', ')});`;
}

/** Full schema script: all CREATE TABLEs, then FK constraints as ALTERs. */
export function schemaToSQL(model, dialect = 'postgresql') {
  const multi = model.schemas.length > 1;
  const tables = allTables(model).filter((t) => t.kind === 'table');
  const creates = tables.map((t) => createTableDDL(t, dialect, { multi }));
  const fks = [];
  tables.forEach((t) => (t.foreignKeys || []).forEach((fk) => {
    const sql = foreignKeyDDL({ fromTable: t.name, fromColumns: fk.columns, toTable: fk.refTable, toColumns: fk.refColumns, onDelete: fk.onDelete, onUpdate: fk.onUpdate, name: fk.name }, dialect);
    if (!sql.startsWith('--')) fks.push(sql);
  }));
  return [...creates, ...(fks.length ? ['', '-- Foreign keys', ...fks] : [])].join('\n');
}

/** Paginated SELECT for the data browser (dialect-aware OFFSET/LIMIT). */
export function dataQuery(table, opts = {}) {
  const { page = 0, pageSize = 100, dialect = 'postgresql', multi = false } = opts;
  const q = (n) => quoteIdent(n, dialect);
  const ref = multi && table.schema ? `${q(table.schema)}.${q(table.name)}` : q(table.name);
  const offset = page * pageSize;
  if (isMssql(dialect)) {
    return `SELECT * FROM ${ref} ORDER BY (SELECT NULL) OFFSET ${offset} ROWS FETCH NEXT ${pageSize} ROWS ONLY;`;
  }
  return `SELECT * FROM ${ref} LIMIT ${pageSize} OFFSET ${offset};`;
}

/**
 * Split a migration script into individual executable statements, dropping
 * blank lines and comment-only lines (used when applying DDL statement-by-
 * statement, since some drivers prepare one statement at a time).
 * @returns {string[]}
 */
export function splitStatements(sql) {
  return String(sql || '')
    .split(/;\s*(?:\r?\n|$)/)          // split on statement terminators
    .map((s) => s.replace(/^\s*--.*$/gm, '').trim()) // strip whole-line comments
    .filter((s) => s.length > 0 && !/^--/.test(s));
}

/**
 * Emit DDL for a new foreign key (relationship drag-to-create).
 * @param {Object} spec { fromTable, fromColumns:[], toTable, toColumns:[], name?, onDelete?, onUpdate? }
 * @returns {string}
 */
export function foreignKeyDDL(spec, dialect = 'postgresql') {
  const q = (n) => quoteIdent(n, dialect);
  const name = spec.name || `fk_${spec.fromTable}_${spec.fromColumns.join('_')}`;
  if (isSqlite(dialect)) {
    return `-- SQLite cannot add a foreign key with ALTER TABLE.\n` +
      `-- Recreate ${spec.fromTable} with: FOREIGN KEY (${spec.fromColumns.join(', ')}) ` +
      `REFERENCES ${spec.toTable} (${spec.toColumns.join(', ')})` +
      `${spec.onDelete ? ` ON DELETE ${spec.onDelete}` : ''}${spec.onUpdate ? ` ON UPDATE ${spec.onUpdate}` : ''}.`;
  }
  let s = `ALTER TABLE ${q(spec.fromTable)} ADD CONSTRAINT ${q(name)} ` +
    `FOREIGN KEY (${spec.fromColumns.map(q).join(', ')}) ` +
    `REFERENCES ${q(spec.toTable)} (${spec.toColumns.map(q).join(', ')})`;
  if (spec.onDelete) s += ` ON DELETE ${spec.onDelete}`;
  if (spec.onUpdate) s += ` ON UPDATE ${spec.onUpdate}`;
  return s + ';';
}
