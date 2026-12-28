/**
 * rowSql.js — turn a selected row into a statement you can paste elsewhere.
 *
 * The most common thing anyone does with a row they found in a grid is
 * reproduce it somewhere else: seed a test database, hand a colleague a repro,
 * write the UPDATE that fixes it. Doing that by hand means retyping every value
 * with the right quoting, and getting a NULL or a timestamp wrong is silent.
 *
 * Four shapes, because they answer different questions:
 *
 *   INSERT  put this row somewhere else
 *   UPDATE  change this row, keyed on its identity
 *   DELETE  remove exactly this row
 *   MERGE   upsert it — insert or update depending on what is there
 *
 * The care is all in the literals. A JavaScript value has to become SQL text
 * that means the same thing, and the failure mode of getting it wrong is not an
 * error — it is a statement that runs and stores something else.
 */

/** Quote an identifier for one engine. */
export function quoteId(kind, name) {
  const raw = String(name ?? '');
  if (kind === 'mysql') return `\`${raw.replace(/`/g, '``')}\``;
  if (kind === 'mssql') return `[${raw.replace(/]/g, ']]')}]`;
  return `"${raw.replace(/"/g, '""')}"`;
}

/** schema.table, or just table. */
export function qualify(kind, schema, table) {
  return schema ? `${quoteId(kind, schema)}.${quoteId(kind, table)}` : quoteId(kind, table);
}

/**
 * A JavaScript value as a SQL literal.
 *
 * Every branch here exists because the default would be wrong:
 *   - NULL must be the keyword, never the string 'null'
 *   - a boolean is 1/0 on engines that have no true boolean type
 *   - a Date must be a quoted ISO string, not [object Date]
 *   - a Buffer is binary and needs a hex literal, which every engine spells
 *     differently
 *   - a number that is not finite has no SQL representation at all
 */
export function literal(kind, value) {
  if (value === null || value === undefined) return 'NULL';

  if (typeof value === 'boolean') {
    // MySQL and SQL Server accept 1/0 everywhere; TRUE/FALSE is not valid in
    // every SQL Server context.
    if (kind === 'mysql' || kind === 'mssql' || kind === 'sqlite') return value ? '1' : '0';
    return value ? 'TRUE' : 'FALSE';
  }

  if (typeof value === 'number') {
    // NaN and Infinity are not numbers to SQL. Emitting them produces a syntax
    // error at best and a wrong value at worst.
    return Number.isFinite(value) ? String(value) : 'NULL';
  }

  if (typeof value === 'bigint') return String(value);

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? 'NULL' : `'${value.toISOString()}'`;
  }

  if (isBytes(value)) {
    const hex = toHex(value);
    if (kind === 'postgres') return `'\\x${hex}'::bytea`;
    if (kind === 'mysql' || kind === 'mssql') return `0x${hex}`;
    if (kind === 'sqlite') return `X'${hex}'`;
    return `'${hex}'`;
  }

  if (typeof value === 'object') {
    // A JSON column comes back parsed; re-serialising is the round trip.
    return str(JSON.stringify(value), kind);
  }

  return str(String(value), kind);
}

/** A SQL string literal, with the quote doubled. */
function str(s, kind) {
  return `${nPrefix(kind, s)}'${s.replace(/'/g, "''")}'`;
}

/** SQL Server reads '…' in the database's code page, where the rest of Unicode becomes a question mark. */
export const nPrefix = (kind, s) => (kind === 'mssql' && /[^ -~\s]/.test(s) ? 'N' : '');

/** Is this a byte buffer of some kind? */
function isBytes(v) {
  // Reached through globalThis because this module runs in the browser too,
  // where Buffer simply does not exist.
  const B = globalThis.Buffer;
  return (B && B.isBuffer(v))
    || v instanceof Uint8Array
    || (v && typeof v === 'object' && v.type === 'Buffer' && Array.isArray(v.data));
}

function toHex(v) {
  const bytes = (v && v.type === 'Buffer' && Array.isArray(v.data)) ? Uint8Array.from(v.data) : new Uint8Array(v);
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

/* ── the statements ────────────────────────────────────────────────────── */

const opts = (o = {}) => ({
  kind: o.kind || 'postgres',
  schema: o.schema ?? null,
  table: o.table || 'table_name',
  columns: o.columns || null,
  keyColumns: o.keyColumns || [],
  multiline: o.multiline !== false,
});

/** Which columns to emit, in order. */
function colsOf(row, o) {
  return (o.columns && o.columns.length) ? o.columns : Object.keys(row || {});
}

/** INSERT INTO t (...) VALUES (...) */
export function insertStatement(row, options) {
  const o = opts(options);
  const cols = colsOf(row, o);
  if (!cols.length) throw new Error('That row has no columns.');
  const names = cols.map((c) => quoteId(o.kind, c)).join(', ');
  const values = cols.map((c) => literal(o.kind, row[c])).join(', ');
  const sep = o.multiline ? '\n  ' : ' ';
  return `INSERT INTO ${qualify(o.kind, o.schema, o.table)} (${names})${sep}VALUES (${values});`;
}

/**
 * Several rows as one multi-row INSERT.
 *
 * The column list comes from the union of all rows, not the first: a row
 * missing a key would otherwise shift every later value into the wrong column.
 */
export function insertStatements(rows, options) {
  const o = opts(options);
  const list = rows || [];
  if (!list.length) return '';
  const cols = (o.columns && o.columns.length) ? o.columns : unionColumns(list);
  const names = cols.map((c) => quoteId(o.kind, c)).join(', ');
  const tuples = list.map((r) => `(${cols.map((c) => literal(o.kind, r[c])).join(', ')})`);
  const sep = o.multiline ? ',\n  ' : ', ';
  return `INSERT INTO ${qualify(o.kind, o.schema, o.table)} (${names})\nVALUES ${tuples.join(sep)};`;
}

function unionColumns(rows) {
  const seen = new Set();
  const out = [];
  for (const r of rows) for (const k of Object.keys(r || {})) if (!seen.has(k)) { seen.add(k); out.push(k); }
  return out;
}

/**
 * UPDATE t SET ... WHERE key = ...
 *
 * Refuses without a key. An UPDATE with no WHERE rewrites the whole table, and
 * producing one for a user to paste would be handing them a loaded gun.
 */
export function updateStatement(row, options) {
  const o = opts(options);
  const cols = colsOf(row, o);
  const keys = o.keyColumns.filter((k) => cols.includes(k));
  if (!keys.length) {
    throw new Error('An UPDATE needs a key column, or it would rewrite every row in the table.');
  }
  const setCols = cols.filter((c) => !keys.includes(c));
  if (!setCols.length) throw new Error('Every column is part of the key, so there is nothing to set.');

  const sets = setCols.map((c) => `${quoteId(o.kind, c)} = ${literal(o.kind, row[c])}`);
  const where = keys.map((c) => whereTerm(o.kind, c, row[c])).join(' AND ');
  const sep = o.multiline ? ',\n    ' : ', ';
  return `UPDATE ${qualify(o.kind, o.schema, o.table)}\n   SET ${sets.join(sep)}\n WHERE ${where};`;
}

/** DELETE FROM t WHERE key = ... — same refusal as UPDATE, for the same reason. */
export function deleteStatement(row, options) {
  const o = opts(options);
  const cols = colsOf(row, o);
  const keys = o.keyColumns.filter((k) => cols.includes(k));
  if (!keys.length) {
    throw new Error('A DELETE needs a key column, or it would empty the table.');
  }
  const where = keys.map((c) => whereTerm(o.kind, c, row[c])).join(' AND ');
  return `DELETE FROM ${qualify(o.kind, o.schema, o.table)} WHERE ${where};`;
}

/**
 * `col = value`, or `col IS NULL`.
 *
 * `= NULL` is never true in SQL, so a key that happens to be NULL would produce
 * a statement that silently matches nothing.
 */
function whereTerm(kind, col, value) {
  const id = quoteId(kind, col);
  return (value === null || value === undefined) ? `${id} IS NULL` : `${id} = ${literal(kind, value)}`;
}

/**
 * An upsert, in whatever the engine calls it.
 *
 * SQL Server and Oracle really do need MERGE; the others have a shorter form,
 * and emitting MERGE where ON CONFLICT exists would be needlessly unreadable.
 */
export function mergeStatement(row, options) {
  const o = opts(options);
  const cols = colsOf(row, o);
  const keys = o.keyColumns.filter((k) => cols.includes(k));
  if (!keys.length) throw new Error('A merge needs a key column to match on.');
  const setCols = cols.filter((c) => !keys.includes(c));

  const target = qualify(o.kind, o.schema, o.table);
  const names = cols.map((c) => quoteId(o.kind, c)).join(', ');
  const values = cols.map((c) => literal(o.kind, row[c])).join(', ');

  if (o.kind === 'mysql') {
    const upd = setCols.length
      ? setCols.map((c) => `${quoteId(o.kind, c)} = VALUES(${quoteId(o.kind, c)})`).join(', ')
      : `${quoteId(o.kind, keys[0])} = ${quoteId(o.kind, keys[0])}`;
    return `INSERT INTO ${target} (${names})\nVALUES (${values})\nON DUPLICATE KEY UPDATE ${upd};`;
  }

  if (o.kind === 'postgres' || o.kind === 'sqlite' || o.kind === 'duckdb') {
    const onCols = keys.map((c) => quoteId(o.kind, c)).join(', ');
    if (!setCols.length) return `INSERT INTO ${target} (${names})\nVALUES (${values})\nON CONFLICT (${onCols}) DO NOTHING;`;
    const upd = setCols.map((c) => `${quoteId(o.kind, c)} = EXCLUDED.${quoteId(o.kind, c)}`).join(', ');
    return `INSERT INTO ${target} (${names})\nVALUES (${values})\nON CONFLICT (${onCols}) DO UPDATE SET ${upd};`;
  }

  // SQL Server and Oracle: a real MERGE. The source is a one-row inline select.
  const srcCols = cols.map((c) => `${literal(o.kind, row[c])} AS ${quoteId(o.kind, c)}`).join(', ');
  const from = o.kind === 'oracle' ? ' FROM dual' : '';
  const on = keys.map((c) => `tgt.${quoteId(o.kind, c)} = src.${quoteId(o.kind, c)}`).join(' AND ');
  const upd = setCols.map((c) => `tgt.${quoteId(o.kind, c)} = src.${quoteId(o.kind, c)}`).join(', ');
  const insCols = cols.map((c) => quoteId(o.kind, c)).join(', ');
  const insVals = cols.map((c) => `src.${quoteId(o.kind, c)}`).join(', ');
  // SQL Server requires the terminating semicolon on MERGE; Oracle does not
  // mind it. Omitting it is one of the classic MERGE errors.
  return `MERGE INTO ${target} AS tgt\nUSING (SELECT ${srcCols}${from}) AS src\n   ON ${on}\n WHEN MATCHED THEN UPDATE SET ${upd}\n WHEN NOT MATCHED THEN INSERT (${insCols}) VALUES (${insVals});`;
}

/** Build whichever one was asked for. */
export function statementFor(op, rowOrRows, options) {
  switch (op) {
    case 'insert':
      return Array.isArray(rowOrRows)
        ? insertStatements(rowOrRows, options)
        : insertStatement(rowOrRows, options);
    case 'update': return updateStatement(first(rowOrRows), options);
    case 'delete': return deleteStatement(first(rowOrRows), options);
    case 'merge': return mergeStatement(first(rowOrRows), options);
    default: throw new Error(`Unknown statement type "${op}".`);
  }
}

function first(r) {
  const row = Array.isArray(r) ? r[0] : r;
  if (!row) throw new Error('No row selected.');
  return row;
}

/** For several rows, one statement each — UPDATE and DELETE cannot be batched. */
export function statementsFor(op, rows, options) {
  const list = Array.isArray(rows) ? rows : [rows];
  if (op === 'insert') return insertStatements(list, options);
  return list.map((r) => statementFor(op, r, options)).join('\n');
}
