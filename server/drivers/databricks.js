/**
 * Databricks SQL warehouses, through the SQL Statement Execution API over HTTPS.
 *
 * Not the @databricks/sql package: npm audit reports high-severity problems in
 * it that no newer version for this Node release fixes, and this API is a few requests.
 * The price: SQL warehouses only (no all-purpose clusters), and at most 25 MiB in one answer.
 *
 * Connection fields:
 *   host       the workspace's address (dbc-….cloud.databricks.com, adb-….azuredatabricks.net)
 *   password   a personal access token, or an OAuth access token
 *   subsystem  the warehouse's HTTP path (/sql/1.0/warehouses/…) or just its id
 *   database   the catalog. Blank uses the workspace's default.
 *   driver_props  { schema }, optional
 *
 * Tested against a local stand-in for the API (test/warehouses.test.mjs), never
 * against Databricks itself.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { getJson } from './timeseries.js';
import { mapCatalog } from '../introspectPg.js';
import { readOnlyStatement } from '../writeGate.js';
import { parseDriverProps } from '../sessionSettings.js';

const API = '/api/2.0/sql/statements';

const chosenSchema = (conn) => parseDriverProps(conn.driver_props ?? conn.driverProps, 'databricks').props.schema || undefined;
// For reading the catalog, where names are written in full: the chosen schema may not be in this one.
const anySchema = (conn) => ({ ...conn, driver_props: '', driverProps: '' });

function target(conn) {
  const given = String(conn.host ?? '').trim();
  if (!given) throw new Error('Give the address of the workspace in the Server hostname field.');
  const url = new URL(/^https?:\/\//i.test(given) ? given : `https://${given}`);
  const warehouse = /^(?:\/?sql\/1\.0\/(?:warehouses|endpoints)\/)?([0-9a-z]+)\/?$/i.exec((conn.subsystem ?? '').trim())?.[1];
  if (!warehouse) {
    throw new Error('Give the HTTP path of a SQL warehouse, /sql/1.0/warehouses/…, in the HTTP path field. All-purpose clusters are not supported.');
  }
  // The token never travels in the clear, except to a program on this computer.
  const clear = url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
  return { warehouse, at: { ...conn, host: url.hostname, port: url.port || conn.port || 443, ssl_mode: clear ? 'disable' : 'verify-full' } };
}

// Databricks' own comments, strings (both quotes, a backslash escapes, except in r'…') and names.
// Comments nest, which a pattern cannot follow: one that holds another is not matched, and is refused below.
const QUOTED = /--(?:\\\n|[^\r\n])*|\/\*(?:(?!\/\*)[\s\S])*?\*\/|\b[rR]'[^']*'|\b[rR]"[^"]*"|'(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*"|`(?:``|[^`])*`/g;
const QUOTED_OR_MARK = new RegExp(`${QUOTED.source}|\\?(?!::)`, 'g');   // ?:: is the try-cast operator

const typeOf = (v) => (typeof v === 'number' ? (Number.isInteger(v) ? 'BIGINT' : 'DOUBLE') : typeof v === 'boolean' ? 'BOOLEAN' : 'STRING');
const textOf = (v) => (v instanceof Date ? v.toISOString() : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Every value arrives as text. Whole numbers a JS number cannot hold stay text. */
function convert(type, v) {
  if (v === null || v === undefined) return null;
  if (type === 'BOOLEAN') return v === 'true';
  if (/^(BYTE|SHORT|INT|LONG)$/.test(type)) return Number.isSafeInteger(Number(v)) ? Number(v) : v;
  if (/^(FLOAT|DOUBLE)$/.test(type)) return Number.isFinite(Number(v)) ? Number(v) : v;
  return v;
}

/** Run one statement to its end. @returns {{ rows: object[], fields: string[] }} */
async function run(conn, statement, params = [], patience = Infinity) {
  const { at, warehouse } = target(conn);
  const call = (method, path, body) => getJson(at, {
    method, path, headers: { Authorization: `Bearer ${conn.password ?? ''}`, 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  // The API knows named parameters only.
  let marks = 0;
  const text = params.length ? statement.replace(QUOTED_OR_MARK, (m) => (m === '?' ? `:p${marks++}` : m)) : statement;
  if (params.length !== marks) throw new Error(`The statement has ${marks} parameter marks, for ${params.length} values.`);

  const started = Date.now();
  let r = await call('POST', `${API}/`, {
    warehouse_id: warehouse, statement: text, catalog: conn.database || undefined, schema: chosenSchema(conn),
    parameters: params.map((v, i) => (v === null || v === undefined ? { name: `p${i}` } : { name: `p${i}`, value: textOf(v), type: typeOf(v) })),
    disposition: 'INLINE', format: 'JSON_ARRAY', wait_timeout: '10s', on_wait_timeout: 'CONTINUE',
  });
  // A stopped warehouse starts by itself, which can take minutes.
  for (let wait = 100; ['PENDING', 'RUNNING'].includes(r.status?.state); wait = Math.min(wait * 2, 2000)) {
    if (Date.now() - started > patience) {
      await call('POST', `${API}/${r.statement_id}/cancel`, {}).catch(() => {});
      throw new Error('The SQL warehouse accepted the token, and is still starting. Try again in a few minutes.');
    }
    await sleep(wait);
    r = await call('GET', `${API}/${r.statement_id}`);
  }
  if (r.status?.state !== 'SUCCEEDED') throw new Error(r.status?.error?.message || `The statement ended as ${r.status?.state || 'unknown'}.`);

  const columns = r.manifest?.schema?.columns ?? [];
  const rows = [];
  for (let part = r.result; part; part = part.next_chunk_internal_link ? await call('GET', part.next_chunk_internal_link) : null) {
    for (const row of part.data_array ?? []) rows.push(Object.fromEntries(columns.map((c, i) => [c.name, convert(c.type_name, row[i])])));
  }
  return { rows, fields: columns.map((c) => c.name) };
}

export async function testDatabricks(conn) {
  try {
    await run(conn, 'SELECT 1 AS ok', [], 45_000);
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function execDatabricks(conn, sql, readOnly = true, params = []) {
  const started = Date.now();
  if (readOnly) {
    // The shared check reads the text of any engine. This one reads it as
    // Databricks does: with its strings, names and comments out of the way.
    const bare = sql.replace(QUOTED, ' ');
    // A mark that is left belongs to a comment inside a comment, or is never closed.
    const check = /\r(?!\n)/.test(sql) || /['"`]|\/\*|\*\//.test(bare)
      ? { ok: false, reason: 'A comment inside a comment, an open quote or a lone carriage return cannot be checked while the server is read-only.' }
      : readOnlyStatement(bare, { kind: 'databricks' });
    if (!check.ok) return { success: false, code: 'READ_ONLY', error: check.reason };
  }
  try {
    const { rows, fields } = await run(conn, sql, params);
    // A write answers with one row that counts the rows it changed.
    const changed = readOnly ? null : rows[0]?.num_affected_rows;
    return { success: true, rows, fields, rowCount: changed ?? rows.length, ms: Date.now() - started };
  } catch (err) {
    return { success: false, error: err.message, ms: Date.now() - started };
  }
}

/** For the Server info window (serverInfo.js), whose texts are fixed: the read-only check takes `SET -v`, a list, for a change. */
export const ASK = { databricks: (conn, fn) => fn((text) => run(conn, text)) };

export async function listDatabricksCatalogs(conn) {
  try {
    const { rows, fields } = await run(anySchema(conn), 'SHOW CATALOGS');
    return { success: true, databases: rows.map((r) => r[fields[0]]) };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function introspectDatabricks(conn) {
  try {
    const all = async (sql) => (await run(anySchema(conn), sql)).rows;
    const catalog = conn.database || (await all('SELECT current_catalog() AS c'))[0].c;
    const from = `\`${catalog.replaceAll('`', '``')}\`.information_schema`;
    const [schemas, tables, columns, keys] = await Promise.all([
      all(`SELECT schema_name AS name FROM ${from}.schemata WHERE schema_name <> 'information_schema' ORDER BY schema_name`),
      all(`SELECT t.table_schema AS \`schema\`, t.table_name AS name, t.table_type AS type, t.comment, v.view_definition AS definition
FROM ${from}.tables t
LEFT JOIN ${from}.views v ON v.table_schema = t.table_schema AND v.table_name = t.table_name
WHERE t.table_schema <> 'information_schema'`),
      // Positions count from 0 here, and from 1 in every other engine.
      all(`SELECT table_schema AS \`schema\`, table_name AS \`table\`, column_name AS name, full_data_type AS data_type, is_nullable, column_default, ordinal_position + 1 AS ordinal, comment
FROM ${from}.columns
WHERE table_schema <> 'information_schema'`),
      all(`SELECT t.constraint_type AS type, k.constraint_name AS \`constraint\`, k.table_schema AS \`schema\`, k.table_name AS \`table\`, k.column_name AS \`column\`, k.ordinal_position AS ordinal,
  p.table_schema AS ref_schema, p.table_name AS ref_table, p.column_name AS ref_column, r.delete_rule AS on_delete, r.update_rule AS on_update
FROM ${from}.key_column_usage k
JOIN ${from}.table_constraints t ON t.constraint_schema = k.constraint_schema AND t.constraint_name = k.constraint_name
LEFT JOIN ${from}.referential_constraints r ON r.constraint_schema = k.constraint_schema AND r.constraint_name = k.constraint_name
LEFT JOIN ${from}.key_column_usage p ON p.constraint_schema = r.unique_constraint_schema AND p.constraint_name = r.unique_constraint_name AND p.ordinal_position = k.position_in_unique_constraint
ORDER BY k.ordinal_position`).catch(() => []),   // a tree without keys is better than none
    ]);
    const mapped = mapCatalog({
      tables: tables.map((t) => ({ ...t, kind: t.type === 'MATERIALIZED_VIEW' ? 'matview' : /VIEW/.test(t.type) ? 'view' : 'table' })),
      columns,
      pks: keys.filter((k) => k.type === 'PRIMARY KEY'),
      uniques: keys.filter((k) => k.type === 'UNIQUE'),
      // A key into another catalog has no row for its other end here.
      fks: keys.filter((k) => k.type === 'FOREIGN KEY' && k.ref_column),
    });
    const names = schemas.map((s) => s.name);
    return {
      success: true, engine: 'databricks', database: catalog, ...mapped,
      schemas: names, routines: [],
      defaultSchema: names.find((n) => n.toLowerCase() === (chosenSchema(conn) || 'default').toLowerCase()) ?? names[0],
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}
