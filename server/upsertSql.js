/**
 * upsertSql.js — import as insert, upsert, update or skip-existing.
 *
 * Import could only ever INSERT. Re-importing a corrected file therefore either
 * failed on the primary key or produced a second copy of every row, so the only
 * way to refresh a table was to empty it first. The four modes here are what
 * every competing importer offers:
 *
 *   insert   add rows; a clash is an error            (the old behaviour)
 *   skip     add rows; a clash is ignored
 *   upsert   add rows; a clash updates the existing row
 *   update   change existing rows only; a row that is not there is not added
 *
 * The engines split into two camps and it matters:
 *
 *   ON CONFLICT (cols) DO UPDATE      Postgres, SQLite, DuckDB — targets the
 *                                     columns you name
 *   ON DUPLICATE KEY UPDATE           MySQL — fires on ANY unique index, which
 *                                     is NOT the same thing and is called out
 *                                     to the caller rather than glossed over
 *   UPDATE, then INSERT if none       SQL Server — one pair per row, with the
 *                                     key range locked in between
 *   MERGE                             Oracle — a different statement shape; not
 *                                     built here, and reported as unsupported
 *                                     instead of silently inserting duplicates
 */

import { makeBinder } from './bind.js';

export const MODES = ['insert', 'skip', 'upsert', 'update'];

/** Quote an identifier for one engine. */
function q(kind, name) {
  const raw = String(name ?? '');
  if (!raw.trim()) throw new Error('An empty name cannot be used as a column.');
  if (raw.includes('\0')) throw new Error('That name contains a null byte.');
  if (kind === 'mysql') return `\`${raw.replace(/`/g, '``')}\``;
  if (kind === 'mssql') return `[${raw.replace(/]/g, ']]')}]`;
  return `"${raw.replace(/"/g, '""')}"`;
}

/** Can this engine do insert-or-update in one statement? */
export function supportsUpsert(kind) {
  return ['postgres', 'sqlite', 'duckdb', 'mysql', 'mssql'].includes(kind);
}

/**
 * Does the engine let you name WHICH columns the conflict is on?
 *
 * MySQL does not: ON DUPLICATE KEY UPDATE fires on any unique index at all. On
 * a table with a unique email as well as a primary key, importing by id will
 * also overwrite a row that merely shares an email. That is a genuinely
 * different operation, so the caller is told rather than left to find out.
 */
export function conflictTargetIsExact(kind) {
  return kind !== 'mysql';
}

/**
 * Check a mode is possible before anything runs.
 * @returns {{ ok, error, warning }}
 */
export function checkMode(kind, { mode = 'insert', keyColumns = [], columns = [] } = {}) {
  if (!MODES.includes(mode)) return { ok: false, error: `Unknown import mode "${mode}".`, warning: '' };
  if (mode === 'insert') return { ok: true, error: '', warning: '' };

  if (!keyColumns.length) {
    return { ok: false, error: `"${mode}" needs at least one key column to match rows on.`, warning: '' };
  }
  // A key that is not being imported cannot be matched on — the value simply is
  // not there. Without this the statement is built and fails at the database
  // with a message that does not explain the cause.
  const have = new Set(columns.map((c) => String(c).toLowerCase()));
  const missing = keyColumns.filter((k) => !have.has(String(k).toLowerCase()));
  if (missing.length) {
    return { ok: false, error: `The key column${missing.length > 1 ? 's' : ''} ${missing.join(', ')} must be among the imported columns.`, warning: '' };
  }

  if (mode === 'update') return { ok: true, error: '', warning: '' };   // plain UPDATE works everywhere

  if (!supportsUpsert(kind)) {
    return {
      ok: false,
      error: `${kind} needs a MERGE statement for this, which is not built yet. `
        + 'Use "update" to change existing rows, or "insert" into an empty table.',
      warning: '',
    };
  }

  const warning = conflictTargetIsExact(kind) ? '' :
    'MySQL matches on ANY unique index, not only the key columns chosen here — a row that '
    + 'clashes on some other unique column will be updated too.';
  return { ok: true, error: '', warning };
}

/** The columns that get written on a match: everything except the keys. */
export function updatableColumns(columns, keyColumns) {
  const keys = new Set((keyColumns || []).map((c) => String(c).toLowerCase()));
  return (columns || []).filter((c) => !keys.has(String(c).toLowerCase()));
}

/**
 * The tail appended to `INSERT INTO t (cols) VALUES (...)`.
 *
 * Returns '' for plain insert.
 */
export function conflictTail(kind, { mode, keyColumns = [], columns = [] }) {
  if (mode === 'insert') return '';

  const keys = keyColumns.map((c) => q(kind, c)).join(', ');
  const setCols = updatableColumns(columns, keyColumns);

  if (kind === 'mysql') {
    if (mode === 'skip') {
      // MySQL has no DO NOTHING. Assigning a key to itself is the standard
      // no-op: INSERT IGNORE would also swallow unrelated errors such as a
      // truncated value, turning a data problem into silent corruption.
      const k = q(kind, keyColumns[0]);
      return ` ON DUPLICATE KEY UPDATE ${k} = ${k}`;
    }
    if (!setCols.length) {
      const k = q(kind, keyColumns[0]);
      return ` ON DUPLICATE KEY UPDATE ${k} = ${k}`;
    }
    // VALUES(col) is deprecated in MySQL 8.0.20+ but is the only form that works
    // on 5.7 and MariaDB as well; the alias form works nowhere before 8.0.19.
    return ` ON DUPLICATE KEY UPDATE ${setCols.map((c) => `${q(kind, c)} = VALUES(${q(kind, c)})`).join(', ')}`;
  }

  // Postgres / SQLite / DuckDB
  if (mode === 'skip') return ` ON CONFLICT (${keys}) DO NOTHING`;
  if (!setCols.length) return ` ON CONFLICT (${keys}) DO NOTHING`;
  const sets = setCols.map((c) => `${q(kind, c)} = EXCLUDED.${q(kind, c)}`).join(', ');
  return ` ON CONFLICT (${keys}) DO UPDATE SET ${sets}`;
}

/** SQL Server takes a value for its own numbering only between these two. */
export const withNumbers = (from, sql) => `SET IDENTITY_INSERT ${from} ON; ${sql}; SET IDENTITY_INSERT ${from} OFF`;

/**
 * Rows for SQL Server. In one VALUES list a column has one type, taken from its
 * numbers, and texts beside them are refused: a row of other types starts a new list.
 * The rows already there are left (`skip`) or updated (`upsert`), a statement each.
 */
const typeName = (v) => (v == null ? null : typeof v === 'object' ? v.constructor.name : typeof v);
export function buildMssqlInserts({ from, columns, rows, keyColumns, nullEmpty = false, put, mode, cap, numbered }) {
  const setCols = mode === 'upsert' ? updatableColumns(columns, keyColumns) : [];
  const at = new Map(columns.map((c, i) => [String(c).toLowerCase(), i]));
  const perRow = mode === 'insert' ? columns.length : columns.length * 2 + keyColumns.length;
  const size = Math.max(1, Math.floor(cap / perRow));
  const out = [];
  for (let i = 0; i < rows.length; i += size) {
    const { params, bind } = makeBinder('mssql');
    const batch = rows.slice(i, i + size);
    let types = [], length = 0;
    const list = `INSERT INTO ${from} (${columns.map((c) => q('mssql', c)).join(', ')}) VALUES `;
    const sql = batch.map((row) => {
      const value = (col) => {
        const v = (Array.isArray(row) ? row[at.get(String(col).toLowerCase())] : row[col]) ?? null;
        return nullEmpty && v === '' ? null : v;
      };
      const tuple = () => `(${columns.map((c) => put(c, value(c), bind)).join(', ')})`;
      if (mode === 'insert') {
        const own = columns.map((c) => typeName(value(c)));
        const fits = length > 0 && length < 1000 && own.every((t, k) => !t || !types[k] || t === types[k]);
        types = fits ? own.map((t, k) => t || types[k]) : own;
        length = fits ? length + 1 : 1;
        return `${fits ? ', ' : `;\n${list}`}${tuple()}`;
      }
      const where = () => keyColumns.map((c) => `${q('mssql', c)} = ${put(c, value(c), bind)}`).join(' AND ');
      const there = mode === 'insert' ? '' : setCols.length
        ? `UPDATE ${from} WITH (UPDLOCK, SERIALIZABLE) SET ${setCols.map((c) => `${q('mssql', c)} = ${put(c, value(c), bind)}`).join(', ')} WHERE ${where()}; IF @@ROWCOUNT = 0 `
        : `IF NOT EXISTS (SELECT 1 FROM ${from} WITH (UPDLOCK, SERIALIZABLE) WHERE ${where()}) `;
      return `;\n${there}${list}${tuple()}`;
    }).join('').slice(2);
    out.push({ sql: `SET XACT_ABORT ON; BEGIN TRANSACTION;\n${numbered ? withNumbers(from, sql) : sql};\nCOMMIT`, params, count: batch.length });
  }
  return out;
}

/**
 * Build UPDATE statements — one per row, because each row sets different values
 * for a different key.
 *
 * A row whose key matches nothing updates zero rows and is reported as skipped
 * rather than treated as an error: "update only what is already there" is
 * exactly what the mode means.
 */
export function buildUpdateStatements(kind, {
  from, columns, rows, keyColumns, nullEmpty = false, put = (_col, v, bind) => bind(v),
}) {
  const setCols = updatableColumns(columns, keyColumns);
  if (!setCols.length) throw new Error('Every imported column is a key column, so there is nothing to update.');

  const index = new Map(columns.map((c, i) => [String(c).toLowerCase(), i]));
  const valueOf = (row, col) => {
    const i = index.get(String(col).toLowerCase());
    let v = Array.isArray(row) ? row[i] : row[col];
    if (v === undefined) v = null;
    if (nullEmpty && v === '') v = null;
    return v;
  };

  return rows.map((row) => {
    const { params, bind } = makeBinder(kind);
    const sets = setCols.map((c) => `${q(kind, c)} = ${put(c, valueOf(row, c), bind)}`).join(', ');
    // A NULL key would need IS NULL, and a NULL key identifies nothing useful
    // anyway, so such a row is refused rather than silently updating nothing.
    const where = keyColumns.map((c) => {
      const v = valueOf(row, c);
      if (v === null) throw new Error(`A row has no value for the key column "${c}".`);
      return `${q(kind, c)} = ${bind(v)}`;
    }).join(' AND ');
    return { sql: `UPDATE ${from} SET ${sets} WHERE ${where}`, params, count: 1 };
  });
}
