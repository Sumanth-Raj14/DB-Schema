// Snowflake, BigQuery and Databricks without an account: the real client code
// (the two SDKs, and our HTTPS code for Databricks) against small local servers
// that answer as each service's documentation describes. This proves what is
// sent and how answers are read. It does not prove that the services accept it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freePort, startServer } from './helpers/gateServer.mjs';

// Nothing here may leave this PC: the SDKs also know addresses of their own.
const outside = [];
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guarded(...args) {
  const [o] = Array.isArray(args[0]) ? args[0] : args;
  const host = typeof o === 'object' ? o.host : typeof args[1] === 'string' ? args[1] : undefined;
  if (host && !['127.0.0.1', 'localhost', '::1'].includes(host)) {
    outside.push(`${host}:${o.port}`);
    throw new Error(`blocked: ${host}:${o.port}`);
  }
  return connect.apply(this, args);
};

/** A local service. `reply(request)` returns the JSON to answer, with its own `httpStatus` if not 200. */
async function standIn(reply) {
  const port = await freePort();
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const r = { method: req.method, url: new URL(req.url, 'http://x'), headers: req.headers, body: text ? JSON.parse(text) : null };
    seen.push(r);
    let answer;
    try { answer = await reply(r); } catch (err) { answer = { httpStatus: 400, error: { code: 400, message: `the test: ${err.message}` }, message: err.message }; }
    const { httpStatus = 200, ...body } = answer;
    res.writeHead(httpStatus, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  return { url: `http://127.0.0.1:${port}`, seen, close: () => { server.closeAllConnections(); server.close(); } };
}

const flat = (sql) => sql.replace(/\s+/g, ' ').trim();

/* ── BigQuery ─────────────────────────────────────────────────────────────── */

const google = { statementType: 'SELECT', asks: [], answer: () => ({}), datasets: [], projects: [] };
let bigquery;
let bq;
const bqConn = { type: 'bigquery', database: 'proj' };
const run = (sql) => bigquery.seen.filter((r) => r.url.pathname.endsWith('/queries') && (!sql || r.body.query === sql)).map((r) => r.body);

/** jobs.insert (dry runs only), jobs.query, jobs.getQueryResults, datasets.list and projects.list. */
function googleReply({ method, url, body }) {
  const done = { jobReference: { projectId: 'proj', jobId: 'j1', location: 'EU' } };
  const page = url.searchParams.get('pageToken');
  if (url.pathname === '/projects/proj/jobs' && method === 'POST') {
    assert.equal(body.configuration.dryRun, true, 'only dry runs are made as jobs');
    return { ...done, status: { state: 'DONE' }, statistics: { query: { statementType: google.statementType, undeclaredQueryParameters: google.asks.map((type) => ({ parameterType: { type } })) } } };
  }
  if (url.pathname === '/projects/proj/queries') return { ...done, jobComplete: true, ...google.answer(body.query, body.formatOptions) };
  if (url.pathname === '/projects/proj/queries/j1') return { ...done, jobComplete: true, ...google.answer(page, Object.fromEntries(url.searchParams)) };
  if (url.pathname === '/projects/proj/datasets') return { datasets: google.datasets.map(([datasetId, location]) => ({ datasetReference: { projectId: 'proj', datasetId }, location })) };
  if (url.pathname === '/projects') return page ? { projects: [{ id: 'alpha' }] } : { projects: [{ id: 'proj' }], nextPageToken: 'a b' };
  return { httpStatus: 404, error: { code: 404, message: `no such path ${url.pathname}` } };
}

/** Rows as BigQuery sends them: { f: [{ v }] }, with the schema beside them. */
const table = (fields, rows) => ({
  schema: { fields: fields.map(([name, type, mode, sub]) => ({ name, type, mode: mode ?? 'NULLABLE', ...(sub ? { fields: sub.map(([n, t]) => ({ name: n, type: t, mode: 'NULLABLE' })) } : {}) })) },
  rows: rows.map((r) => ({ f: r.map((v) => ({ v })) })), totalRows: String(rows.length),
});
/** The same, from plain objects of text: enough for the information schema. */
const objects = (rows) => table(Object.keys(rows[0] ?? { none: 0 }).map((k) => [k, typeof rows[0]?.[k] === 'number' ? 'INTEGER' : 'STRING']), rows.map((r) => Object.values(r).map((v) => (v === null ? null : String(v)))));

/* ── Databricks ───────────────────────────────────────────────────────────── */

const bricks = { answer: () => ({}), pending: 0 };
let databricks;
let dbx;
const dbxConn = () => ({ type: 'databricks', host: databricks.url, subsystem: '/sql/1.0/warehouses/abc123', password: 'dapi-test', database: 'main' });
const statements = () => databricks.seen.filter((r) => r.method === 'POST' && r.url.pathname === '/api/2.0/sql/statements/').map((r) => r.body);

function bricksReply({ method, url, body, headers }) {
  if (headers.authorization !== 'Bearer dapi-test') return { httpStatus: 403, error_code: '403', message: 'Invalid access token.' };
  const path = url.pathname;
  if (path.endsWith('/cancel')) return {};
  if (method === 'GET' && path.includes('/result/chunks/')) return bricks.answer(`chunk ${path.split('/').pop()}`);
  if (method === 'POST') bricks.last = body.statement;
  if (bricks.pending > 0) { bricks.pending--; return { statement_id: 's1', status: { state: 'PENDING' } }; }
  return { statement_id: 's1', status: { state: 'SUCCEEDED' }, ...bricks.answer(bricks.last) };
}

/** columns: [[name, type_name]], rows: arrays of text or null, as JSON_ARRAY has them. */
const inline = (columns, rows, more = {}) => ({ manifest: { schema: { columns: columns.map(([name, type_name], position) => ({ name, type_name, position })) } }, result: { data_array: rows, ...more } });
const inlineObjects = (rows) => inline(Object.keys(rows[0] ?? {}).map((k) => [k, typeof rows[0][k] === 'number' ? 'INT' : 'STRING']), rows.map((r) => Object.values(r).map((v) => (v === null ? null : String(v)))));

/* ── Snowflake ────────────────────────────────────────────────────────────── */

const flakes = { answer: () => ({}) };
let snowflake;
let snow;
const snowConn = () => ({ type: 'snowflake', host: snowflake.url, username: 'me', password: 'right', database: 'SHOP', subsystem: 'WH' });
const queries = () => snowflake.seen.filter((r) => r.url.pathname === '/queries/v1/query-request').map((r) => r.body);

function flakesReply({ url, body }) {
  if (url.pathname === '/session/v1/login-request') {
    if (body.data.PASSWORD !== 'right') return { success: false, code: '390100', message: 'Incorrect username or password was specified.', data: {} };
    return { success: true, data: { token: 't', masterToken: 'm', validityInSeconds: 3600, masterValidityInSeconds: 14400, sessionId: 1, parameters: [] } };
  }
  if (url.pathname === '/queries/v1/query-request') {
    const { fail, columns = [], rows = [], statementTypeId = 0x1000 } = flakes.answer(body.sqlText);
    if (fail) return { success: false, code: '002003', message: fail, data: { sqlState: '42S02', queryId: 'q', type: 'COMPILATION' } };
    return { success: true, data: {
      parameters: Object.entries({ TIMEZONE: 'UTC', BINARY_OUTPUT_FORMAT: 'HEX', ...body.parameters }).map(([name, value]) => ({ name, value })),
      rowtype: columns.map(([name, type, scale = null]) => ({ name, type, scale, precision: null, length: null, nullable: true, database: '', schema: '', table: '' })),
      rowset: rows, total: rows.length, returned: rows.length, queryId: 'q1', statementTypeId, version: 1, queryResultFormat: 'json',
    } };
  }
  return { success: true, data: {} };
}
const flakeObjects = (rows) => ({ columns: Object.keys(rows[0] ?? {}).map((k) => [k, typeof rows[0][k] === 'number' ? 'fixed' : 'text', 0]), rows: rows.map((r) => Object.values(r).map((v) => (v === null ? null : String(v)))) });

before(async () => {
  [bigquery, databricks, snowflake] = await Promise.all([standIn(googleReply), standIn(bricksReply), standIn(flakesReply)]);
  // Google's own switch for a local emulator: no sign-in, and this address instead of theirs.
  process.env.BIGQUERY_EMULATOR_HOST = bigquery.url;
  bq = await import('../server/drivers/bigquery.js');
  dbx = await import('../server/drivers/databricks.js');
  snow = await import('../server/drivers/snowflake.js');
});
after(() => { for (const s of [bigquery, databricks, snowflake]) s?.close(); });

test('BigQuery: values are exact, and plain, on every page', async () => {
  const fields = [['n', 'INTEGER'], ['big', 'INTEGER'], ['price', 'NUMERIC'], ['f', 'FLOAT'], ['ok', 'BOOLEAN'], ['d', 'DATE'], ['dt', 'DATETIME'], ['ts', 'TIMESTAMP'],
    ['b', 'BYTES'], ['j', 'JSON'], ['list', 'INTEGER', 'REPEATED'], ['s', 'RECORD', 'NULLABLE', [['value', 'INTEGER'], ['day', 'DATE']]], ['none', 'STRING']];
  google.answer = (what, format) => {
    // The service sends a timestamp the way each request asks for it.
    const ts = format.timestampOutputFormat === 'ISO8601_STRING' || format['formatOptions.timestampOutputFormat'] === 'ISO8601_STRING' ? '2024-05-06T07:08:09.123456Z' : '1714979289123456';
    const row = (n) => [n, '9007199254740993', '12345678901234567890.123456789', '1.5', 'true', '2024-05-06', '2024-05-06T07:08:09.123456', ts,
      'AP8=', '{"id": 9007199254740993}', [{ v: '1' }, { v: '9007199254740993' }], { f: [{ v: '7' }, { v: '2024-01-02' }] }, null];
    return what === 'next' ? table(fields, [row('2')]) : { ...table(fields, [row('1')]), pageToken: 'next' };
  };
  const r = await bq.execBigQuery(bqConn, 'SELECT * FROM t');
  assert.equal(r.error, undefined);
  assert.equal(r.rowCount, 2);
  assert.deepEqual(r.fields, fields.map((f) => f[0]));
  const [one, two] = r.rows;
  assert.deepEqual({ ...one, b: one.b.toString('hex'), ts: 0 }, {
    n: 1, big: '9007199254740993', price: '12345678901234567890.123456789', f: 1.5, ok: true, d: '2024-05-06', dt: '2024-05-06T07:08:09.123456', ts: 0,
    b: '00ff', j: '{"id": 9007199254740993}', list: [1, '9007199254740993'], s: { value: 7, day: '2024-01-02' }, none: null,
  });
  for (const row of [one, two]) assert.match(row.ts, /^2024-05-06T07:08:09\.1234560*Z$/, 'to the microsecond');
});

test('BigQuery: each ? gets the type BigQuery says it needs', async () => {
  google.asks = ['INT64', 'DATE', 'STRING', 'BOOL'];
  google.answer = () => table([['x', 'STRING']], []);
  const sql = 'SELECT x FROM t WHERE id = ? AND d = ? AND CAST(x AS string) LIKE ? AND ok = ?';
  const r = await bq.execBigQuery(bqConn, sql, true, ['9007199254740993', '2024-01-02', '%a%', null]);
  assert.deepEqual([r.success, r.rows, r.fields], [true, [], ['x']], 'an empty answer still names its columns');
  assert.equal(bigquery.seen.findLast((q) => q.url.pathname.endsWith('/jobs')).body.configuration.query.parameterMode, 'POSITIONAL');
  const [sent] = run(sql);
  assert.deepEqual(sent.queryParameters, [
    { parameterType: { type: 'INT64' }, parameterValue: { value: '9007199254740993' } },
    { parameterType: { type: 'DATE' }, parameterValue: { value: '2024-01-02' } },
    { parameterType: { type: 'STRING' }, parameterValue: { value: '%a%' } },
    { parameterType: { type: 'BOOL' }, parameterValue: { value: null } },
  ]);
  google.asks = ['ARRAY'];
  assert.match((await bq.execBigQuery(bqConn, 'UPDATE t SET a = ? WHERE true', false, ['[1]'])).error, /type ARRAY from here/);
  google.asks = [];
  await bq.execBigQuery(bqConn, 'SELECT ?, ?', true, [5, null]);
  assert.deepEqual(run('SELECT ?, ?')[0].queryParameters.map((p) => p.parameterType.type), ['INT64', 'STRING'], 'without that answer, the type of the value');
});

test('BigQuery: read-only is what BigQuery itself calls a SELECT', async () => {
  google.statementType = 'INSERT';
  const sql = 'SELECT 1 -- as far as this text goes';
  const refused = await bq.execBigQuery(bqConn, sql, true);
  assert.deepEqual([refused.success, refused.code], [false, 'READ_ONLY']);
  assert.equal(run(sql).length, 0, 'and it never ran');
  google.answer = () => ({ numDmlAffectedRows: '3' });
  const write = await bq.execBigQuery(bqConn, 'DELETE FROM t WHERE x = 1', false);
  assert.deepEqual([write.success, write.rowCount], [true, 3]);
  google.statementType = 'SELECT';
});

test('BigQuery: errors, keys and projects', async () => {
  google.answer = () => ({ httpStatus: 400, error: { code: 400, message: 'Unrecognized name: nope at [1:8]', errors: [{ reason: 'invalidQuery', message: 'Unrecognized name: nope at [1:8]' }] } });
  assert.match((await bq.testBigQuery(bqConn)).error, /Unrecognized name: nope/);
  const bad = await bq.testBigQuery({ ...bqConn, password: '{"private_key": "SECRET' });
  assert.equal(bad.error, 'The service-account key is not valid JSON.');
  assert.match((await bq.testBigQuery({ ...bqConn, password: '{"type":"external_account"}' })).error, /must be a service-account key/);
  assert.deepEqual(await bq.listBigQueryProjects(bqConn), { success: true, databases: ['alpha', 'proj'] });
});

test('BigQuery: the tree, one query for each location', async () => {
  google.datasets = [['shop', 'EU'], ['closed', 'EU'], ['logs', 'us-east1']];
  const answers = {
    TABLES: [{ schema: 'shop', name: 'orders', type: 'BASE TABLE', definition: null, comment: '"our \\"orders\\""' }, { schema: 'shop', name: 'lines', type: 'BASE TABLE', definition: null, comment: null },
      { schema: 'shop', name: 'open_orders', type: 'VIEW', definition: 'SELECT 1', comment: null }],
    COLUMNS: [{ schema: 'shop', table: 'orders', name: 'b', data_type: 'STRUCT<x INT64>', is_nullable: 'YES', column_default: 'NULL', ordinal: 2, comment: null },
      { schema: 'shop', table: 'orders', name: 'id', data_type: 'INT64', is_nullable: 'NO', column_default: 'NULL', ordinal: 1, comment: 'the key' },
      { schema: 'shop', table: 'orders', name: 'line', data_type: 'INT64', is_nullable: 'NO', column_default: '7', ordinal: 3, comment: null }],
    KEY_COLUMN_USAGE: [
      { type: 'PRIMARY KEY', constraint: 'orders.pk$', schema: 'shop', table: 'orders', column: 'line', ordinal: 2, position: null },
      { type: 'PRIMARY KEY', constraint: 'orders.pk$', schema: 'shop', table: 'orders', column: 'id', ordinal: 1, position: null },
      // The columns of the foreign key are in another order than those of the key it points at.
      { type: 'FOREIGN KEY', constraint: 'lines.fk$1', schema: 'shop', table: 'lines', column: 'line_no', ordinal: 1, position: 2 },
      { type: 'FOREIGN KEY', constraint: 'lines.fk$1', schema: 'shop', table: 'lines', column: 'order_id', ordinal: 2, position: 1 }],
    CONSTRAINT_COLUMN_USAGE: [{ schema: 'shop', constraint: 'lines.fk$1', ref_schema: 'shop', ref_table: 'orders' }],
    TABLE_STORAGE: [{ schema: 'shop', name: 'orders', total_rows: 42 }],
  };
  google.answer = (sql) => {
    if (sql.includes('`closed`')) return { httpStatus: 403, error: { code: 403, message: 'Access Denied: Dataset proj:closed', errors: [{ reason: 'accessDenied' }] } };
    if (sql.includes('`region-us-east1`')) return { httpStatus: 403, error: { code: 403, message: 'Access Denied', errors: [{ reason: 'accessDenied' }] } };
    return objects(sql.includes('`logs`') ? [] : answers[/INFORMATION_SCHEMA\.(\w+)/.exec(sql)[1]]);
  };
  const before = run().length;
  const m = await bq.introspectBigQuery(bqConn);
  assert.equal(m.error, undefined);
  assert.deepEqual([m.engine, m.database, m.schemas, m.defaultSchema], ['bigquery', 'proj', ['closed', 'logs', 'shop'], 'closed']);
  const [orders, lines, view] = m.tables;
  assert.deepEqual([orders.name, orders.rowCount, orders.comment, orders.primaryKey], ['orders', 42, 'our "orders"', ['id', 'line']]);
  assert.deepEqual(orders.columns.map((c) => [c.name, c.type, c.nullable, c.default, c.comment, c.isPk]),
    [['id', 'INT64', false, null, 'the key', true], ['b', 'STRUCT<x INT64>', true, null, null, false], ['line', 'INT64', false, '7', null, true]]);
  assert.deepEqual([lines.foreignKeys[0].columns, lines.foreignKeys[0].refTable, lines.foreignKeys[0].refColumns], [['line_no', 'order_id'], 'orders', ['line', 'id']]);
  assert.deepEqual([view.type, view.definition], ['VIEW', 'SELECT 1']);
  const sent = run().slice(before);
  const together = sent.find((q) => q.query.includes('`shop`.INFORMATION_SCHEMA.TABLES') && q.query.includes('`closed`'));
  assert.ok(together.query.includes('UNION ALL'), 'both datasets of a location in one query');
  assert.ok(sent.every((q) => q.location === (/us-east1|logs/.test(q.query) ? 'us-east1' : 'EU')), 'each query runs where its data is');
  google.datasets = [['closed', 'EU']];
  assert.match((await bq.introspectBigQuery(bqConn)).error, /Access Denied: Dataset/, 'nothing could be read: that is an error');
});

test('Databricks: values are exact, over all parts of the answer', async () => {
  const columns = [['n', 'INT'], ['big', 'LONG'], ['price', 'DECIMAL'], ['f', 'DOUBLE'], ['nan', 'DOUBLE'], ['ok', 'BOOLEAN'], ['ts', 'TIMESTAMP'], ['list', 'ARRAY'], ['none', 'STRING']];
  const row = (n) => [n, '9007199254740993', '1.50', '1.5', 'NaN', 'false', '2024-05-06T07:08:09.123456Z', '["1","2"]', null];
  bricks.pending = 3;
  bricks.answer = (what) => (what === 'chunk 1' ? { data_array: [row('2')] } : inline(columns, [row('1')], { next_chunk_index: 1, next_chunk_internal_link: '/api/2.0/sql/statements/s1/result/chunks/1?row_offset=1' }));
  const r = await dbx.execDatabricks(dbxConn(), 'SELECT * FROM t');
  assert.equal(r.error, undefined);
  assert.deepEqual([r.rowCount, r.fields], [2, columns.map((c) => c[0])]);
  assert.deepEqual(r.rows[1], { n: 2, big: '9007199254740993', price: '1.50', f: 1.5, nan: 'NaN', ok: false, ts: '2024-05-06T07:08:09.123456Z', list: '["1","2"]', none: null });
  const { warehouse_id, catalog, disposition, format, on_wait_timeout } = statements().at(-1);
  assert.deepEqual([warehouse_id, catalog, disposition, format, on_wait_timeout], ['abc123', 'main', 'INLINE', 'JSON_ARRAY', 'CONTINUE']);
});

test('Databricks: ? becomes a named parameter, but not inside text', async () => {
  bricks.answer = () => inline([['num_affected_rows', 'LONG']], [['4']]);
  const r = await dbx.execDatabricks(dbxConn(), "UPDATE t SET a = ?, b = 'it\\'s ?', `c?` = ? /* ? */ WHERE id = ? -- ?\n AND d = '5'?::INT AND e = r'\\' AND f = ?", false, ['x', null, 5, true]);
  assert.deepEqual([r.success, r.rowCount], [true, 4]);
  const sent = statements().at(-1);
  assert.equal(sent.statement, "UPDATE t SET a = :p0, b = 'it\\'s ?', `c?` = :p1 /* ? */ WHERE id = :p2 -- ?\n AND d = '5'?::INT AND e = r'\\' AND f = :p3");
  assert.deepEqual(sent.parameters, [{ name: 'p0', value: 'x', type: 'STRING' }, { name: 'p1' }, { name: 'p2', value: '5', type: 'BIGINT' }, { name: 'p3', value: 'true', type: 'BOOLEAN' }]);
  assert.match((await dbx.execDatabricks(dbxConn(), 'SELECT ?', true, [1, 2])).error, /1 parameter marks, for 2 values/);
});

test('Databricks: errors, and where the token may go', async () => {
  bricks.answer = () => ({ status: { state: 'FAILED', error: { error_code: 'BAD_REQUEST', message: '[TABLE_OR_VIEW_NOT_FOUND] nope' } } });
  assert.equal((await dbx.execDatabricks(dbxConn(), 'SELECT * FROM nope')).error, '[TABLE_OR_VIEW_NOT_FOUND] nope');
  assert.match((await dbx.testDatabricks({ ...dbxConn(), password: 'wrong' })).error, /authentication failed \(HTTP 403\): Invalid access token/);
  assert.match((await dbx.testDatabricks({ ...dbxConn(), subsystem: '/sql/protocolv1/o/1/cluster' })).error, /HTTP path of a SQL warehouse/);
  const sent = outside.length;
  await dbx.testDatabricks({ ...dbxConn(), host: 'http://dbc-1.cloud.databricks.com' });
  assert.deepEqual(outside.slice(sent), ['dbc-1.cloud.databricks.com:443'], 'http:// is not used for a remote address');
});

test('Databricks: the read-only check reads text as Databricks does', async () => {
  bricks.answer = () => inline([['c', 'STRING']], [['x']]);
  const ok = async (sql) => (await dbx.execDatabricks(dbxConn(), sql)).code;
  const before = statements().length;
  for (const sql of ['DELETE FROM t', 'SELECT 1; DROP TABLE t', 'WITH a AS (SELECT 1) INSERT INTO t SELECT * FROM a', "WITH a AS (SELECT r'\\' AS x) INSERT INTO t SELECT 'b'", 'SELECT 1 -- \r x',
    // Comments nest: the quote is inside one, and what follows is not.
    `WITH a AS (SELECT m["k]"] AS z FROM b) /* /* */ ' */ INSERT INTO t SELECT 1 -- " ' */ -- '`]) {
    assert.equal(await ok(sql), 'READ_ONLY', sql);
  }
  assert.equal(statements().length, before, 'nothing was sent');
  for (const sql of ["SELECT 'delete; drop'", 'SELECT * FROM `insert`', "SELECT 'it\\'s' /* update */", 'SHOW CATALOGS']) assert.equal(await ok(sql), undefined, sql);
});

test('Databricks: the tree and the catalogs', async () => {
  const answers = {
    schemata: [{ name: 'default' }, { name: 'shop' }],
    tables: [{ schema: 'shop', name: 'orders', type: 'MANAGED', comment: 'all', definition: null }, { schema: 'shop', name: 'mv', type: 'MATERIALIZED_VIEW', comment: null, definition: 'SELECT 1' }],
    columns: [{ schema: 'shop', table: 'orders', name: 'id', data_type: 'bigint', is_nullable: 'NO', column_default: null, ordinal: 1, comment: null }, { schema: 'shop', table: 'orders', name: 'parent', data_type: 'decimal(10,2)', is_nullable: 'YES', column_default: null, ordinal: 2, comment: 'up' }],
    key_column_usage: [{ type: 'PRIMARY KEY', constraint: 'pk', schema: 'shop', table: 'orders', column: 'id', ordinal: 1, ref_schema: null, ref_table: null, ref_column: null, on_delete: null, on_update: null },
      { type: 'FOREIGN KEY', constraint: 'fk', schema: 'shop', table: 'orders', column: 'parent', ordinal: 1, ref_schema: 'shop', ref_table: 'orders', ref_column: 'id', on_delete: 'NO ACTION', on_update: 'NO ACTION' }],
  };
  bricks.answer = (sql) => (sql === 'SHOW CATALOGS' ? inline([['catalog', 'STRING']], [['main'], ['odd-one']]) : sql.startsWith('SELECT current_catalog') ? inline([['c', 'STRING']], [['odd`one']])
    : inlineObjects(answers[/information_schema\.(\w+)/.exec(sql)[1]]));
  // The stand-in keeps one statement at a time, so nothing may be pending here.
  const m = await dbx.introspectDatabricks({ ...dbxConn(), database: '' });
  assert.equal(m.error, undefined);
  assert.deepEqual([m.database, m.schemas, m.defaultSchema], ['odd`one', ['default', 'shop'], 'default']);
  assert.ok(statements().at(-1).statement.includes('`odd``one`.information_schema'));
  const orders = m.tables.find((t) => t.name === 'orders');
  assert.deepEqual([orders.type, orders.comment, orders.primaryKey, orders.rowCount], ['BASE TABLE', 'all', ['id'], null]);
  assert.deepEqual(orders.columns.map((c) => [c.name, c.type, c.nullable, c.comment, c.isFk]), [['id', 'bigint', false, null, false], ['parent', 'decimal(10,2)', true, 'up', true]]);
  assert.deepEqual([orders.foreignKeys[0].refColumns, orders.foreignKeys[0].onDelete], [['id'], null]);
  assert.deepEqual(m.tables.find((t) => t.name === 'mv').definition, 'SELECT 1');
  assert.deepEqual(await dbx.listDatabricksCatalogs(dbxConn()), { success: true, databases: ['main', 'odd-one'] });
});

test('Snowflake: values are exact, and NULL is not the word', async () => {
  const columns = [['N', 'fixed', 0], ['BIG', 'fixed', 0], ['PRICE', 'fixed', 2], ['R', 'real'], ['OK', 'boolean'], ['D', 'date'], ['T', 'time', 9], ['NTZ', 'timestamp_ntz', 9], ['LTZ', 'timestamp_ltz', 6], ['TZ', 'timestamp_tz', 9],
    ['V', 'variant'], ['A', 'array'], ['O', 'object'], ['B', 'binary'], ['S', 'text']];
  flakes.answer = () => ({ columns, rows: [
    ['1', '9007199254740993', '1.50', '1.5', '1', '19849', '25689.120000000', '1714979289.123456789', '1714979289.000000', '1714979289.500000000 1560', '{"id": 9007199254740993, "x": NaN}', '[9007199254740993]', '{"a": 1}', '00ff', 'NULL'],
    columns.map(() => null)] });
  const r = await snow.execSnowflake(snowConn(), 'SELECT * FROM t');
  assert.equal(r.error, undefined);
  assert.deepEqual([r.rowCount, r.fields], [2, columns.map((c) => c[0])]);
  assert.deepEqual({ ...r.rows[0], B: r.rows[0].B.toString('hex') }, {
    N: 1, BIG: '9007199254740993', PRICE: '1.50', R: 1.5, OK: true, D: '2024-05-06', T: '07:08:09.12', NTZ: '2024-05-06 07:08:09.123456789', LTZ: '2024-05-06 07:08:09 +00:00', TZ: '2024-05-06 09:08:09.5 +02:00',
    V: '{"id": 9007199254740993, "x": NaN}', A: '[9007199254740993]', O: '{"a": 1}', B: '00ff', S: 'NULL',
  });
  assert.ok(Object.values(r.rows[1]).every((v) => v === null));
  assert.equal(queries().at(-1).parameters.MULTI_STATEMENT_COUNT, 1);
  const login = snowflake.seen.find((q) => q.url.pathname === '/session/v1/login-request');
  assert.deepEqual([login.url.searchParams.get('warehouse'), login.url.searchParams.get('databaseName')], ['WH', 'SHOP']);
});

test('Snowflake: parameters, and the rows a write changed', async () => {
  flakes.answer = () => ({ columns: [['number of rows updated', 'fixed', 0], ['number of multi-joined rows updated', 'fixed', 0]], rows: [['3', '0']], statementTypeId: 0x3200 });
  const r = await snow.execSnowflake(snowConn(), 'UPDATE "T" SET "A" = ?, "B" = ?, "C" = ? WHERE "ID" = ?', false, ['x', null, true, 5]);
  assert.deepEqual([r.success, r.rowCount], [true, 3]);
  assert.deepEqual(queries().at(-1).bindings, { 1: { type: 'TEXT', value: 'x' }, 2: { type: 'TEXT', value: null }, 3: { type: 'BOOLEAN', value: 'true' }, 4: { type: 'FIXED', value: '5' } });
  flakes.answer = () => ({ columns: [['A', 'text']], rows: [] });
  const empty = await snow.execSnowflake(snowConn(), 'SELECT "A" FROM "T"');
  assert.deepEqual([empty.rowCount, empty.fields], [0, ['A']]);
});

test('Snowflake: errors, and where the password may go', async () => {
  assert.match((await snow.testSnowflake({ ...snowConn(), password: 'wrong' })).error, /Incorrect username or password/);
  flakes.answer = () => ({ fail: "Object 'NOPE' does not exist or not authorized." });
  assert.match((await snow.execSnowflake(snowConn(), 'SELECT * FROM nope')).error, /Object 'NOPE' does not exist/);
  flakes.answer = () => ({ columns: [['V', 'text']], rows: [['9.1.0']] });
  assert.deepEqual(await snow.testSnowflake(snowConn()), { success: true, serverVersion: '9.1.0' });
});

test('Snowflake: the read-only check reads text as Snowflake does', async () => {
  flakes.answer = () => ({ columns: [['A', 'text']], rows: [] });
  const code = async (sql) => (await snow.execSnowflake(snowConn(), sql)).code;
  const before = queries().length;
  for (const sql of ['DELETE FROM t', "SELECT 1 // '\n ->> DELETE FROM t // '", 'SHOW TABLES ->> UNDROP TABLE t', 'SELECT 1 ->> COMMENT ON TABLE t IS \'x\'', 'SELECT $$ a $$', 'SELECT 1 // \r x', 'SELECT 1 /* /* */ */']) {
    assert.equal(await code(sql), 'READ_ONLY', sql);
  }
  assert.equal(queries().length, before, 'nothing was sent');
  for (const sql of ['SHOW TABLES ->> SELECT * FROM $1', "SELECT 'https://a/b' AS u", 'SELECT "update" FROM t // drop', "SELECT 'it\\'s; delete'"]) assert.equal(await code(sql), undefined, sql);
});

test('Snowflake: the tree and the databases', async () => {
  const answers = {
    'CURRENT_DATABASE()': [{ database: 'SHOP' }],
    'INFORMATION_SCHEMA.SCHEMATA': [{ name: 'EMPTY' }, { name: 'PUBLIC' }],
    'INFORMATION_SCHEMA.TABLES': [{ schema: 'PUBLIC', name: 'ORDERS', type: 'BASE TABLE', rowcount: 42, comment: 'all', definition: null }, { schema: 'PUBLIC', name: 'V', type: 'VIEW', rowcount: null, comment: null, definition: 'create view V as select 1' }],
    'INFORMATION_SCHEMA.COLUMNS': [
      { schema: 'PUBLIC', table: 'ORDERS', name: 'PARENT', data_type: 'NUMBER', is_nullable: 'YES', column_default: null, char_max_length: null, numeric_precision: 38, numeric_scale: 0, ordinal: 2, is_identity: 'NO', comment: 'up' },
      { schema: 'PUBLIC', table: 'ORDERS', name: 'ID', data_type: 'NUMBER', is_nullable: 'NO', column_default: null, char_max_length: null, numeric_precision: 38, numeric_scale: 0, ordinal: 1, is_identity: 'YES', comment: null }],
    'PRIMARY KEYS': [{ schema_name: 'PUBLIC', table_name: 'ORDERS', column_name: 'ID', key_sequence: 1, constraint_name: 'PK' }],
    'UNIQUE KEYS': [],
    'IMPORTED KEYS': [{ pk_schema_name: 'PUBLIC', pk_table_name: 'ORDERS', pk_column_name: 'ID', fk_schema_name: 'PUBLIC', fk_table_name: 'ORDERS', fk_column_name: 'PARENT', key_sequence: 1, update_rule: 'NO ACTION', delete_rule: 'CASCADE', fk_name: 'FK' }],
    DATABASES: [{ name: 'SHOP' }, { name: 'mixed "Case"' }],
  };
  flakes.answer = (sql) => flakeObjects(answers[Object.keys(answers).find((k) => sql.includes(k))]);
  const m = await snow.introspectSnowflake(snowConn());
  assert.equal(m.error, undefined);
  assert.deepEqual([m.database, m.schemas, m.defaultSchema], ['SHOP', ['EMPTY', 'PUBLIC'], 'PUBLIC']);
  const [orders, view] = m.tables;
  assert.deepEqual([orders.rowCount, orders.comment, orders.primaryKey], [42, 'all', ['ID']]);
  assert.deepEqual(orders.columns.map((c) => [c.name, c.type, c.precision, c.nullable, c.isIdentity, c.comment]), [['ID', 'NUMBER', 38, false, true, null], ['PARENT', 'NUMBER', 38, true, false, 'up']]);
  assert.deepEqual([orders.foreignKeys[0].column, orders.foreignKeys[0].refColumn, orders.foreignKeys[0].onDelete], ['PARENT', 'ID', 'CASCADE']);
  assert.deepEqual([view.type, view.rowCount], ['VIEW', null]);
  assert.deepEqual((await snow.listSnowflakeDatabases(snowConn())).databases, ['SHOP', '"mixed ""Case"""']);
  flakes.answer = (sql) => (sql.includes(' KEYS ') ? { fail: 'syntax error' } : flakeObjects(answers[Object.keys(answers).find((k) => sql.includes(k))]));
  const keyless = await snow.introspectSnowflake({ ...snowConn(), database: '"MyDb"' });
  assert.deepEqual([keyless.tables[0].columns.length, keyless.tables[0].primaryKey, keyless.database], [2, [], '"MyDb"'], 'the tree does not depend on the keys, and the name keeps its quotes');
});

test('Server info: every tab of the three is asked for as their documentation has it', async () => {
  const { readServerInfo } = await import('../server/drivers.js');
  const { viewsOf } = await import('../server/serverInfo.js');
  google.statementType = 'SELECT';
  google.answer = () => objects([{ name: 'a', value: '1' }]);
  bricks.answer = () => inline([['key', 'STRING'], ['value', 'STRING']], [['spark.x', '1'], ['spark.db.password', 'hunter2']]);
  flakes.answer = () => ({ columns: [['key', 'text'], ['value', 'text']], rows: [['TIMEZONE', 'UTC']] });
  for (const [kind, conn, sent] of [
    ['bigquery', { ...bqConn, subsystem: 'EU' }, () => bigquery.seen.at(-1).body.query],
    ['databricks', dbxConn(), () => statements().at(-1).statement],
    ['snowflake', snowConn(), () => queries().at(-1).sqlText],
  ]) {
    for (const view of viewsOf(kind)) {
      const r = await readServerInfo(conn, view);
      assert.ok(r.success && r.rows.length, `${kind} ${view}: ${r.error}`);
      if (kind === 'bigquery' && view !== 'overview') assert.match(sent(), /FROM `region-eu`\.INFORMATION_SCHEMA\.\w+ /);
      if (view === 'settings' && kind === 'databricks') {
        assert.equal(sent(), 'SET -v');
        assert.deepEqual(r.rows, [{ key: 'spark.x', value: '1' }, { key: 'spark.db.password', value: '********' }]);
      }
    }
  }
  assert.match((await readServerInfo({ ...bqConn, subsystem: 'eu`.x' }, 'databases')).error, /is not a BigQuery location/);
});

test('names, filters, pages and exported text are in each dialect', async () => {
  const { quoteIdent, qualifiedTable, buildWhere, makeBinder } = await import('../server/routes/data.js');
  const { pageSql, sqlLiteral, makeWriter } = await import('../server/exportStream.js');
  assert.equal(qualifiedTable('bigquery', 'a-b', 'c`\\'), '`a-b`.`c\\`\\\\`');
  assert.equal(qualifiedTable('databricks', 'a', 'c`d'), '`a`.`c``d`');
  assert.equal(quoteIdent('snowflake', 'a"b'), '"a""b"');
  for (const [kind, where] of [['snowflake', 'CAST("a" AS varchar) LIKE ?'], ['bigquery', 'CAST(`a` AS string) LIKE ?'], ['databricks', 'CAST(`a` AS string) LIKE ?']]) {
    const { bind, params } = makeBinder(kind);
    assert.equal(buildWhere(kind, bind, [{ col: 'a', op: 'LIKE', value: '%x%' }]), ` WHERE ${where}`);
    assert.deepEqual(params, ['%x%']);
    assert.equal(pageSql(kind, 'SELECT 1;', { limit: 10, offset: 20 }), 'SELECT * FROM (SELECT 1) AS _q LIMIT 10 OFFSET 20');
  }
  assert.equal(sqlLiteral("a'\\\n", 'bigquery'), "'a\\'\\\\\\n'");
  assert.equal(sqlLiteral("a'\\", 'databricks'), "'a\\'\\\\'");
  assert.equal(sqlLiteral("a'\\", 'snowflake'), "'a''\\\\'");
  assert.equal(sqlLiteral(Buffer.from('ff', 'hex'), 'snowflake'), "X'ff'");
  assert.equal(makeWriter('sql', { fields: ['a`'], table: 't', kind: 'bigquery' }).chunk([{ 'a`': 1 }]), 'INSERT INTO `t` (`a\\``) VALUES (1);\n');
});

test('through the app: tree, grid, export, and a refused write', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'warehouses-'));
  const app = await startServer({ appDb: join(dir, 'app.db'), writes: false });
  try {
    bricks.answer = (sql) => {
      if (sql.includes('COUNT(*)')) return inline([['total', 'LONG']], [['7']]);
      if (sql.includes('information_schema')) return inline([['name', 'STRING']], []);
      return inline([['id', 'INT']], [['1']]);
    };
    const { type, host, subsystem, password, database } = dbxConn();
    await app.call('POST', '/connections', { name: 'dbx', type, host, port: 443, subsystem, password, database });
    const connectionId = (await app.call('GET', '/connections')).json.connections[0].id;
    const grid = await app.call('POST', '/data/rows', { connectionId, schema: 'shop', table: 'orders', page: 2, pageSize: 50, filters: [{ col: 'id', op: '=', value: '5' }], orderBy: 'id' });
    assert.deepEqual([grid.json.rows, grid.json.total], [[{ id: 1 }], 7]);
    assert.ok(statements().some((s) => flat(s.statement) === 'SELECT * FROM `shop`.`orders` WHERE `id` = :p0 ORDER BY `id` ASC LIMIT 50 OFFSET 100'), statements().slice(-2).map((s) => s.statement).join('\n'));
    assert.equal((await app.call('POST', '/schema/introspect', { connectionId })).json.success, true);
    const list = await app.call('POST', '/schema/databases', { connectionId });
    assert.equal(list.json.success, true, list.text);
    const file = await app.call('GET', `/export/stream?connectionId=${connectionId}&format=sql&table=orders&sql=${encodeURIComponent('SELECT * FROM shop.orders')}`);
    assert.equal(file.text, 'INSERT INTO `orders` (`id`) VALUES (1);\n');
    const sent = statements().length;
    for (const [path, body] of [['/query', { sql: 'DROP TABLE t', allowWrite: true }], ['/data/delete', { schema: 'shop', table: 'orders', pk: { id: 1 } }]]) {
      assert.equal((await app.call('POST', path, { connectionId, ...body })).status, 403, path);
    }
    assert.equal(statements().length, sent);
  } finally {
    app.stop();
    await new Promise((r) => { app.proc.once('exit', r); setTimeout(r, 3000).unref(); });
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test('nothing went anywhere else', () => {
  assert.deepEqual(outside.filter((a) => a !== 'dbc-1.cloud.databricks.com:443'), []);
  assert.equal(existsSync('snowflake.log'), false, 'the Snowflake library writes no log file');
});

/* ── Role, schema, Init SQL and tunnels ───────────────────────────────────── */

const chosen = { driver_props: '{"role":"ANALYST","schema":"Sales"}' };
const logins = () => snowflake.seen.filter((r) => r.url.pathname === '/session/v1/login-request');

test('Snowflake: the chosen role and schema are signed in with, and Init SQL runs before the statement', async () => {
  flakes.answer = () => ({ columns: [['X', 'text']], rows: [['1']] });
  const from = queries().length;
  const r = await snow.execSnowflake({ ...snowConn(), ...chosen, init_sql: 'USE WAREHOUSE BIG;\nSET x = 1;' }, 'SELECT 1');
  assert.equal(r.error, undefined);
  const q = logins().at(-1).url.searchParams;
  assert.deepEqual([q.get('roleName'), q.get('schemaName')], ['ANALYST', 'Sales']);
  assert.deepEqual(queries().slice(from).map((s) => s.sqlText), ['USE WAREHOUSE BIG', 'SET x = 1', 'SELECT 1']);
  await snow.execSnowflake(snowConn(), 'SELECT 1');
  assert.deepEqual([logins().at(-1).url.searchParams.get('roleName'), logins().at(-1).url.searchParams.get('schemaName')], [null, 'PUBLIC']);
});

test('Snowflake: Init SQL is held to session settings, and a failing one stops the query', async () => {
  for (const [init_sql, why] of [['DELETE FROM t', /may only configure/], ['SET x = 1 ->> DELETE FROM t', /may not chain/]]) {
    const from = queries().length;
    assert.match((await snow.execSnowflake({ ...snowConn(), init_sql }, 'SELECT 1')).error, why);
    assert.equal(queries().length, from, 'nothing ran');
  }
  flakes.answer = (sql) => (sql.startsWith('USE ROLE') ? { fail: 'no such role' } : { columns: [['X', 'text']], rows: [['1']] });
  const from = queries().length;
  assert.match((await snow.execSnowflake({ ...snowConn(), init_sql: 'USE ROLE nobody' }, 'SELECT 1')).error, /Init SQL failed on "USE ROLE nobody": no such role/);
  assert.equal(queries().length, from + 1);
});

test('Snowflake: the chosen schema is the one the tree opens on', async () => {
  flakes.answer = (sql) => (sql.includes('SCHEMATA') ? flakeObjects([{ name: 'PUBLIC' }, { name: 'SALES' }])
    : sql.includes('CURRENT_DATABASE') ? flakeObjects([{ database: 'SHOP' }]) : {});
  assert.equal((await snow.introspectSnowflake({ ...snowConn(), ...chosen })).defaultSchema, 'SALES');
  assert.equal((await snow.introspectSnowflake(snowConn())).defaultSchema, 'PUBLIC');
});

test('Databricks: the chosen schema is sent with each statement', async () => {
  bricks.answer = () => inline([['ok', 'INT']], [['1']]);
  await dbx.execDatabricks({ ...dbxConn(), driver_props: '{"schema":"sales"}' }, 'SELECT 1');
  assert.deepEqual([statements().at(-1).catalog, statements().at(-1).schema], ['main', 'sales']);
  await dbx.execDatabricks(dbxConn(), 'SELECT 1');
  assert.equal(statements().at(-1).schema, undefined);
  // The tree names everything in full: another catalog need not have the chosen schema.
  bricks.answer = (sql) => (/schemata/.test(sql) ? inlineObjects([{ name: 'default' }, { name: 'sales' }]) : inline([['name', 'STRING']], []));
  const from = statements().length;
  const tree = await dbx.introspectDatabricks({ ...dbxConn(), driver_props: '{"schema":"Sales"}' });
  assert.equal(tree.defaultSchema, 'sales');
  assert.deepEqual(statements().slice(from).filter((s) => s.schema), []);
});

test('an SSH tunnel or proxy saved on a warehouse connection is not used', async () => {
  const { testConnection } = await import('../server/drivers.js');
  flakes.answer = () => ({ columns: [['V', 'text']], rows: [['9.1']] });
  bricks.answer = () => inline([['ok', 'INT']], [['1']]);
  // Nothing listens on port 1: a connection that went that way would fail.
  for (const hop of [{ ssh_enabled: 1, ssh_host: '127.0.0.1', ssh_port: 1, ssh_user: 'x' }, { proxy_type: 'http', proxy_host: '127.0.0.1', proxy_port: 1 }]) {
    for (const conn of [snowConn(), dbxConn()]) assert.deepEqual([(await testConnection({ ...conn, ...hop })).error], [undefined], conn.type);
  }
});
