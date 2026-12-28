/**
 * exportStream.js — export a result set that does not fit in memory.
 *
 * Every exporter until now built the whole file as one string in the browser,
 * which is why `DataModal.jsx` warned that exporting "can freeze this tab" and
 * capped what it would even attempt. Anything past a few hundred thousand rows
 * was simply not exportable.
 *
 * The fix is to page the query on the server and write each page straight to
 * the HTTP response, so neither side ever holds more than one page. Two things
 * make that correct rather than merely smaller:
 *
 *   1. The paging runs inside ONE transaction. Without a stable snapshot,
 *      OFFSET paging over a table someone is writing to skips rows and repeats
 *      others — a silently wrong export, which is worse than a slow one.
 *   2. The user's SQL is wrapped, not edited. Appending `LIMIT` to a statement
 *      that already ends in one changes what it means; making it a subquery
 *      leaves the original semantics intact.
 *
 * Pure: SQL and rows in, SQL and text out. The route does the I/O.
 */
import { pageClause } from './bind.js';
import { nPrefix } from '../src/utils/rowSql.js';
import { maskLiterals } from '../src/utils/sqlInspect.js';

/** Strip the trailing semicolon so the statement can be wrapped. */
export function stripTrailer(sql) {
  return String(sql ?? '').trim().replace(/;\s*$/, '');
}

/** T-SQL takes a sorted query as a subquery only when it also says how much of it. */
export function countable(sql) {
  let top = maskLiterals(sql);
  for (let was = ''; was !== top;) { was = top; top = top.replace(/\([^()]*\)/g, ' '); }
  return /\bORDER\s+BY\b(?![\s\S]*\bOFFSET\b)/i.test(top) && !/^\s*SELECT\s+(?:DISTINCT\s+)?TOP\b/i.test(top) ? `${sql} OFFSET 0 ROWS` : sql;
}

/**
 * Wrap a SELECT so one page of it can be fetched.
 *
 * SQL Server and Oracle spell this differently, and SQL Server additionally
 * refuses OFFSET without an ORDER BY — so one is supplied when the query has
 * none. `(SELECT NULL)` is the standard way to say "any order"; without it the
 * export fails on the very first page.
 */
export function pageSql(kind, sql, { limit, offset }) {
  const inner = stripTrailer(sql);
  if (!inner) throw new Error('There is no statement to export.');
  // A bad page size used to clamp to 1, which silently produced a one-row
  // export instead of an error. Refusing is the only honest answer.
  const n = Math.floor(Number(limit));
  const off = Math.floor(Number(offset) || 0);
  if (!Number.isFinite(n) || n < 1) throw new Error(`"${limit}" is not a valid page size.`);
  if (!Number.isFinite(off) || off < 0) throw new Error(`"${offset}" is not a valid offset.`);

  switch (kind) {
    case 'mssql':
      return `SELECT * FROM (${inner}) AS _q ORDER BY (SELECT NULL) OFFSET ${off} ROWS FETCH NEXT ${n} ROWS ONLY`;
    case 'oracle':
      // Oracle 12c+. The older ROWNUM form is not emitted, because a wrong
      // guess about the version produces silently wrong pages rather than an
      // error, and every supported Oracle has OFFSET/FETCH.
      return `SELECT * FROM (${inner}) _q OFFSET ${off} ROWS FETCH NEXT ${n} ROWS ONLY`;
    default:
      return `SELECT * FROM (${inner}) AS _q ${pageClause(kind, n, off)}`;
  }
}

/** Formats the exporter can write. */
export const FORMATS = ['csv', 'tsv', 'json', 'ndjson', 'sql'];

export function contentTypeFor(format) {
  switch (format) {
    case 'json': return 'application/json; charset=utf-8';
    case 'ndjson': return 'application/x-ndjson; charset=utf-8';
    case 'sql': return 'application/sql; charset=utf-8';
    case 'tsv': return 'text/tab-separated-values; charset=utf-8';
    default: return 'text/csv; charset=utf-8';
  }
}

/** One field, quoted for a delimited file. */
export function csvField(value, delimiter = ',') {
  if (value === null || value === undefined) return '';
  let s = value;
  if (s instanceof Date) s = s.toISOString();
  else if (typeof s === 'object') s = JSON.stringify(s);
  else s = String(s);
  // Quote when the value contains the delimiter, a quote or a line break —
  // otherwise the row silently gains a column when it is read back.
  if (s.includes(delimiter) || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** A SQL literal for an INSERT-statement export. */
export function sqlLiteral(value, kind) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'boolean') return kind === 'mssql' ? String(+value) : value ? 'TRUE' : 'FALSE';
  if (value instanceof Date) return `'${value.toISOString()}'`;
  if (['mysql', 'sqlite', 'snowflake'].includes(kind) && Buffer.isBuffer(value)) return `X'${value.toString('hex')}'`;
  if (kind === 'mssql' && Buffer.isBuffer(value)) return `0x${value.toString('hex')}`;
  if (kind === 'postgres' && Buffer.isBuffer(value)) return `'\\x${value.toString('hex')}'`;
  if (kind === 'bigquery' && Buffer.isBuffer(value)) return `FROM_BASE64('${value.toString('base64')}')`;
  let s = typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (['mysql', 'snowflake', 'bigquery', 'databricks'].includes(kind)) s = s.replace(/\\/g, '\\\\');   // a backslash escapes there
  // These two do not read '' as a quote, and BigQuery ends a string at the end of its line.
  if (kind === 'bigquery' || kind === 'databricks') return `'${s.replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
  return `${nPrefix(kind, s)}'${s.replace(/'/g, "''")}'`;
}

/**
 * A writer that turns pages of rows into text.
 *
 * Stateful on purpose: JSON needs an opening bracket, a comma between every
 * pair of rows and a closing bracket, and none of that can be decided from one
 * page alone.
 */
export function makeWriter(format, { fields = [], table = 'exported', kind } = {}) {
  const quote = ['mysql', 'bigquery', 'databricks'].includes(kind) ? '`' : '"';
  const ident = (n) => kind === 'mssql' ? `[${String(n).replaceAll(']', ']]')}]` : quote + (kind === 'bigquery' ? String(n).replace(/[\\`]/g, '\\$&') : String(n).replaceAll(quote, quote + quote)) + quote;
  const cols = [...fields];
  let started = false;
  let headerDone = false;
  let count = 0;
  const delimiter = format === 'tsv' ? '\t' : ',';
  const delimited = format === 'csv' || format === 'tsv';
  const headerLine = () => cols.map((c) => csvField(c, delimiter)).join(delimiter) + '\n';

  return {
    /**
     * Text to emit before the first page.
     *
     * The header can only be written here when the driver reported the column
     * names. Several do not, and emitting an empty header line then would leave
     * every column unnamed — so in that case it is deferred to the first page,
     * the earliest point the names are actually known.
     */
    head() {
      if (format === 'json') return '[';
      if (delimited && cols.length) { headerDone = true; return headerLine(); }
      return '';
    },

    /** Text for one page of rows. */
    chunk(rows) {
      if (!rows?.length) return '';
      let prefix = '';
      // The first page decides the columns when the driver reported none.
      if (!cols.length) cols.push(...Object.keys(rows[0]));
      if (delimited && !headerDone) { headerDone = true; prefix = headerLine(); }
      count += rows.length;

      if (format === 'json') {
        const body = rows.map((r) => JSON.stringify(r)).join(',\n');
        const out = started ? ',\n' + body : body;
        started = true;
        return out;
      }
      if (format === 'ndjson') {
        return rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
      }
      if (format === 'sql') {
        const colList = cols.map(ident).join(', ');
        return rows.map((r) =>
          `INSERT INTO ${ident(table)} (${colList}) VALUES (${cols.map((c) => sqlLiteral(r[c], kind)).join(', ')});`,
        ).join('\n') + '\n';
      }
      return prefix + rows.map((r) => cols.map((c) => csvField(r[c], delimiter)).join(delimiter)).join('\n') + '\n';
    },

    /** Text to emit after the last page. */
    tail() {
      return format === 'json' ? (started ? '\n]\n' : ']\n') : '';
    },

    get rows() { return count; },
    get columns() { return cols; },
  };
}

/** A safe download filename. */
export function fileNameFor(base, format) {
  const clean = String(base || 'export')
    // Anything that could steer a path or upset a header is dropped: this value
    // goes into Content-Disposition, where a quote or newline is an injection.
    .replace(/[^\w.-]+/g, '_')
    .replace(/^[._]+/, '')
    .slice(0, 80) || 'export';
  return `${clean}.${FORMATS.includes(format) ? format : 'csv'}`;
}
