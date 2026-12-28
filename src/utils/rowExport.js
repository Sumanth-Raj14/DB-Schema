/**
 * rowExport.js — result rows → XML and Parquet.
 *
 * CSV/JSON/Excel already live in exportUtils.js; these two are the formats a
 * data platform expects and a spreadsheet can't give you: XML for systems that
 * still speak it, Parquet for anything analytical (DuckDB, Spark, pandas).
 *
 * Both builders are pure and return bytes/strings; downloading is separate so
 * the same functions can be tested without a DOM.
 */

import { parquetWriteBuffer } from 'hyparquet-writer';
import { nPrefix } from './rowSql.js';

// ── XML ──────────────────────────────────────────────────────────────────────

// XML 1.0 cannot carry most control characters; the parser rejects the whole
// document rather than the one byte. Tab, newline and carriage return are legal.
const CONTROL_CHARS = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(8)
  + String.fromCharCode(11) + String.fromCharCode(12)
  + String.fromCharCode(14) + '-' + String.fromCharCode(31) + ']', 'g');

// Element text needs only these three escaped; quoting " and ' as well is legal
// but turns every JSON value into an unreadable wall of &quot;.
const xmlEsc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(CONTROL_CHARS, '');

/**
 * A column name as a legal XML element name: letters, digits, `_`, `-`, `.`,
 * never leading with a digit or the reserved "xml" prefix.
 */
export function xmlName(name) {
  let s = String(name ?? '').trim().replace(/[^\w.-]+/g, '_');
  if (!s) s = 'column';
  if (/^[\d.-]/.test(s)) s = `_${s}`;
  if (/^xml/i.test(s)) s = `_${s}`;
  return s;
}

const xmlValue = (v) => {
  if (v == null) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') { try { return JSON.stringify(v); } catch { return String(v); } }
  return String(v);
};

/**
 * Rows → an XML document.
 * A null cell is written as `<col xsi:nil="true"/>` rather than an empty
 * element, so "no value" and "empty string" survive the round trip.
 */
export function rowsToXml(columns, rows, { root = 'rows', row = 'row', indent = '  ' } = {}) {
  const cols = (columns || []).map((c) => ({ key: c, tag: xmlName(c) }));
  const body = (rows || []).map((r) => {
    const cells = cols.map(({ key, tag }) => {
      const v = xmlValue((r || {})[key]);
      return v === null
        ? `${indent}${indent}<${tag} xsi:nil="true"/>`
        : `${indent}${indent}<${tag}>${xmlEsc(v)}</${tag}>`;
    }).join('\n');
    return `${indent}<${xmlName(row)}>\n${cells}\n${indent}</${xmlName(row)}>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n`
    + `<${xmlName(root)} xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n`
    + `${body}${body ? '\n' : ''}</${xmlName(root)}>\n`;
}

// ── Parquet ──────────────────────────────────────────────────────────────────

/**
 * Decide one Parquet type for a whole column.
 *
 * Parquet columns are strictly typed, but a SQL result set is not: a column can
 * hold a number in one row and text in another (a UNION, a JSON field, a driver
 * that stringifies). Anything mixed falls back to text, because a readable file
 * beats a faithful crash.
 */
export function columnType(values) {
  let seen = null;
  for (const v of values) {
    if (v == null) continue;
    let kind;
    if (typeof v === 'bigint') kind = 'bigint';
    else if (typeof v === 'number') kind = Number.isInteger(v) ? 'int' : 'double';
    else if (typeof v === 'boolean') kind = 'bool';
    else if (v instanceof Date) kind = 'date';
    else kind = 'string';
    if (seen === null) { seen = kind; continue; }
    if (seen === kind) continue;
    // int and double are the same column with different precision; everything
    // else that disagrees becomes text.
    if ((seen === 'int' && kind === 'double') || (seen === 'double' && kind === 'int')) { seen = 'double'; continue; }
    if ((seen === 'int' && kind === 'bigint') || (seen === 'bigint' && kind === 'int')) { seen = 'bigint'; continue; }
    return 'string';
  }
  return seen || 'string';
}

/** Coerce one value into the column's chosen type; unconvertible values become text. */
function toType(v, kind) {
  if (v == null) return null;
  switch (kind) {
    // INT64 is a BigInt column: the writer refuses a plain number.
    case 'int': return Number.isFinite(Number(v)) ? BigInt(Math.trunc(Number(v))) : null;
    case 'bigint': return typeof v === 'bigint' ? v : BigInt(Math.trunc(Number(v)));
    case 'double': return Number.isFinite(Number(v)) ? Number(v) : null;
    case 'bool': return !!v;
    case 'date': return v instanceof Date ? v : new Date(v);
    default:
      if (typeof v === 'object' && !(v instanceof Date)) {
        try { return JSON.stringify(v); } catch { return String(v); }
      }
      return String(v);
  }
}

const PARQUET_TYPE = {
  int: 'INT64', bigint: 'INT64', double: 'DOUBLE', bool: 'BOOLEAN',
  date: 'TIMESTAMP', string: 'BYTE_ARRAY',
};

/** Rows → a Parquet file as an ArrayBuffer. */
export function rowsToParquet(columns, rows) {
  const cols = (columns || []).map((name) => {
    const raw = (rows || []).map((r) => (r || {})[name]);
    const kind = columnType(raw);
    return {
      name: xmlName(name),                       // same safe-name rule; Parquet dislikes odd names too
      data: raw.map((v) => toType(v, kind)),
      type: PARQUET_TYPE[kind],
      nullable: raw.some((v) => v == null),
    };
  });
  if (!cols.length) throw new Error('Nothing to export — no columns.');
  return parquetWriteBuffer({ columnData: cols });
}

// ── HTML ─────────────────────────────────────────────────────────────────────

const htmlEsc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

/**
 * Rows → a standalone HTML table.
 *
 * Standalone on purpose: the file is usually mailed or pasted into a ticket, so
 * it carries its own styling rather than depending on a stylesheet that will
 * not travel with it. NULL is marked rather than rendered as an empty cell, so
 * "no value" and "empty string" stay distinguishable in the output.
 */
export function rowsToHtml(columns, rows, { title = 'Query result' } = {}) {
  const cols = columns || [];
  const head = cols.map((c) => `<th>${htmlEsc(c)}</th>`).join('');
  const body = (rows || []).map((r) => {
    const cells = cols.map((c) => {
      const v = (r || {})[c];
      if (v == null) return '<td class="n">NULL</td>';
      const text = v instanceof Date ? v.toISOString()
        : typeof v === 'object' ? JSON.stringify(v) : String(v);
      return `<td>${htmlEsc(text)}</td>`;
    }).join('');
    return `<tr>${cells}</tr>`;
  }).join('\n');

  return `<!doctype html>
<html><head><meta charset="utf-8"><title>${htmlEsc(title)}</title>
<style>
 body{font:13px/1.5 system-ui,sans-serif;margin:24px;color:#111}
 h1{font-size:16px;margin:0 0 12px}
 table{border-collapse:collapse;font-variant-numeric:tabular-nums}
 th,td{border:1px solid #ccc;padding:4px 8px;text-align:left;vertical-align:top}
 th{background:#f3f4f6;font-weight:600}
 tr:nth-child(even) td{background:#fafafa}
 td.n{color:#9ca3af;font-style:italic}
</style></head>
<body>
<h1>${htmlEsc(title)}</h1>
<p>${(rows || []).length} row${(rows || []).length === 1 ? '' : 's'}</p>
<table><thead><tr>${head}</tr></thead>
<tbody>
${body}
</tbody></table>
</body></html>
`;
}

// ── INSERT statements ────────────────────────────────────────────────────────

/** Quote an identifier for the dialect. Mirrors the server's quoting rules. */
function quoteId(name, dialect) {
  const s = String(name);
  if (dialect === 'mysql') return `\`${s.replace(/`/g, '``')}\``;
  if (dialect === 'mssql') return `[${s.replace(/\]/g, ']]')}]`;
  return `"${s.replace(/"/g, '""')}"`;
}

/**
 * One value as a SQL literal.
 *
 * Strings are single-quoted with doubled quotes, which is the one escaping rule
 * every dialect here shares. A backslash is NOT treated as an escape: MySQL
 * would read it as one, so the output sets no expectation it cannot meet —
 * callers running this against MySQL should have NO_BACKSLASH_ESCAPES, and the
 * generated file says so in a header comment.
 */
export function sqlLiteral(value, dialect = 'postgresql') {
  if (value == null) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') {
    return dialect === 'mssql' ? (value ? '1' : '0') : (value ? 'TRUE' : 'FALSE');
  }
  if (value instanceof Date) return `'${value.toISOString()}'`;
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `${nPrefix(dialect, text)}'${text.replace(/'/g, "''")}'`;
}

/** Rows → INSERT statements for one table. */
export function rowsToInsertSql(columns, rows, { table = 'exported_rows', schema = '', dialect = 'postgresql' } = {}) {
  const cols = columns || [];
  if (!cols.length) throw new Error('Nothing to export — no columns.');
  const target = schema ? `${quoteId(schema, dialect)}.${quoteId(table, dialect)}` : quoteId(table, dialect);
  const colList = cols.map((c) => quoteId(c, dialect)).join(', ');

  const header = [
    `-- ${(rows || []).length} row${(rows || []).length === 1 ? '' : 's'} from ${schema ? `${schema}.` : ''}${table}`,
    "-- String literals escape ' by doubling it. On MySQL, run with",
    '-- NO_BACKSLASH_ESCAPES so a backslash in the data stays data.',
    '',
  ].join('\n');

  const body = (rows || []).map((r) => {
    const values = cols.map((c) => sqlLiteral((r || {})[c], dialect)).join(', ');
    return `INSERT INTO ${target} (${colList}) VALUES (${values});`;
  }).join('\n');

  return `${header}${body}${body ? '\n' : ''}`;
}
