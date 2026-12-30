import { Buffer } from 'node:buffer';

/**
 * bind.js — parameter placeholders, per engine.
 *
 * Lives on its own rather than in routes/data.js because upsertSql.js needs it
 * too, and importing it from there made the two modules import each other. An
 * ESM cycle between them happens to work today (the function is only called at
 * request time, long after both modules have finished evaluating) but it is the
 * kind of thing that breaks silently when one of them grows a top-level use.
 */

// Bytes as a binary cell holds them: what JSON makes of a Buffer, or the same in base64.
const asBytes = (v) => {
  if (v?.type !== 'Buffer' || Object.keys(v).length !== 2) return v;
  if (Array.isArray(v.data)) return Buffer.from(v.data);
  return typeof v.base64 === 'string' ? Buffer.from(v.base64, 'base64') : v;
};
const TAKES_BYTES = new Set(['sqlite', 'postgres', 'mysql', 'mssql', 'oracle', 'bigquery']);

/**
 * A fresh parameter list and a `bind(value)` that appends to it and returns the
 * placeholder that engine expects.
 *
 * The placeholder is positional on every engine, so the ORDER of bind() calls
 * has to match the order the values appear in the statement.
 */
export function makeBinder(kind) {
  const params = [];
  const bind = (value) => {
    // A parameter has a type, and text cannot go into a binary column even when it is NULL.
    if (kind === 'mssql' && value == null) return 'NULL';
    const i = params.length;
    const bytes = asBytes(value);
    // The others would store some text in place of what the browser sent. (Bytes that a copy
    // read from another database are already bytes, and go on as they always did.)
    if (bytes !== value && !TAKES_BYTES.has(kind)) throw new Error(`A binary value cannot be written to ${kind} from here.`);
    params.push(bytes);
    switch (kind) {
      case 'questdb':
      case 'postgres': return `$${i + 1}`;
      case 'mssql':    return `@p${i}`;
      default:         return '?'; // mysql, sqlite, oracle, the warehouses
    }
  };
  return { params, bind };
}

/**
 * Engines whose LIMIT is written into the statement. MySQL 8 refuses a bound
 * number there, Snowflake's documentation asks for constants, and QuestDB's takes
 * a range. (Limit and offset are always checked integers.)
 */
export const LITERAL_LIMIT = new Set(['questdb', 'mysql', 'snowflake', 'bigquery', 'databricks']);

/** One page of a SELECT. QuestDB has no OFFSET: its LIMIT takes a range of rows. */
export const pageClause = (kind, limit, offset) => (kind === 'questdb'
  ? `LIMIT ${offset},${offset + limit}`
  : `LIMIT ${limit} OFFSET ${offset}`);
