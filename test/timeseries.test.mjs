// The time-series engines without a server: which language a text is in, what
// read-only refuses, and how each kind of answer becomes rows. The answers are
// ones real servers gave (see scripts/verify-timeseries.mjs, which asks them).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { testConnection, introspectSchema, executeQuery, cancelQuery, browseTable } from '../server/drivers.js';
import { influxLanguage, influxQlReadOnly, fluxReadOnly, influxRows, fluxRows, promRows, timeRange } from '../server/drivers/timeseries.js';
import { matches, likePattern } from '../server/rowFilter.js';
import { readOnlyStatement } from '../server/writeGate.js';
import { peekQuery } from '../src/utils/peekQuery.js';

/** A stand-in server on a free port; `answer(url, body)` returns what to send, or never does. */
const servers = [];
after(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));
async function standIn(type, answer, more = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      seen.push({ method: req.method, url, body, headers: req.headers });
      const a = answer(url, body, req);
      if (a === undefined) return;
      res.writeHead(a.status ?? 200, a.headers ?? {});
      res.end(typeof a.json === 'string' ? a.json : JSON.stringify(a.json));
    });
  });
  servers.push(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { conn: { type, host: '127.0.0.1', port: server.address().port, ...more }, seen };
}

test('T6 the language of an InfluxDB text is recognised', () => {
  const cases = [
    ['SELECT * FROM cpu', 1, 'influxql'], ['SELECT * FROM cpu', 3, 'sql'], ['SHOW MEASUREMENTS', 3, 'influxql'],
    ['SELECT mean(v) FROM cpu GROUP BY time(1m)', 3, 'influxql'], ['SHOW TABLES', 3, 'sql'],
    ['SELECT v FROM cpu WHERE time > now() - 1h', 3, 'influxql'], ["SELECT v FROM cpu WHERE time > now() - INTERVAL '1h'", 3, 'sql'], ['/* InfluxQL */ SELECT max(v) FROM cpu', 3, 'influxql'], ['SELECT last(v) FROM cpu', 3, 'influxql'], ['SELECT first_value(v) OVER () FROM cpu1h', 3, 'sql'],
    ['from(bucket: "a") |> range(start: 0)', 2, 'flux'], ['import "math"\nmath.pi', 2, 'flux'], ['buckets()', 2, 'flux'],
    ['data = from(bucket: "a")\ndata |> count()', 2, 'flux'],
    ['INSERT cpu value=1', 1, 'line'], ["SELECT * FROM cpu WHERE note = 'a |> b'", 1, 'influxql'],
  ];
  for (const [text, major, lang] of cases) assert.equal(influxLanguage(text, major), lang, `${text} on ${major}`);
});

test('T6 read-only lets reads through and refuses what writes', () => {
  for (const q of ['SELECT * FROM cpu', '-- note\nSHOW DATABASES;', 'EXPLAIN SELECT v FROM cpu', "SELECT * FROM cpu WHERE host =~ /it's/"]) assert.equal(influxQlReadOnly(q), null, q);
  for (const q of ['DROP MEASUREMENT cpu', 'SELECT * INTO b FROM a', 'SHOW DATABASES; DROP DATABASE a', "SELECT * FROM a WHERE x =~ /'/ ; DROP DATABASE a --'", 'CREATE DATABASE x', '']) assert.ok(influxQlReadOnly(q), q);
  for (const q of ['from(bucket: "a") |> range(start: 0)', 'import "strings"\nfrom(bucket:"a")', 'x = {to: 1}\nx.to']) assert.equal(fluxReadOnly(q), null, q);
  for (const q of ['from(bucket:"a") |> to(bucket:"b")', 'f = to\nf()', 'import "http"', 'import h "http/requests"', 'import "sql"', 'import\n"http"']) assert.ok(fluxReadOnly(q), q);
});

test('T6 read-only knows what QuestDB and GreptimeDB can change from inside a SELECT', () => {
  for (const kind of ['questdb', 'postgres']) {
    assert.ok(readOnlyStatement('SELECT avg(x) FROM t', { kind }).ok);
    assert.equal(readOnlyStatement('SELECT reload_config()', { kind }).ok, false);
  }
  assert.ok(readOnlyStatement("TQL EVAL (0, 10, '5s') up", { kind: 'postgres' }).ok);
});

test('T6 InfluxQL series become rows, with their tags and measurement', () => {
  assert.deepEqual(influxRows([{ name: 'cpu', tags: { host: 'a' }, columns: ['time', 'mean'], values: [['t1', 1], ['t2', null]] }]).rows,
    [{ host: 'a', time: 't1', mean: 1 }, { host: 'a', time: 't2', mean: null }]);
  const two = influxRows([{ name: 'cpu', columns: ['v'], values: [[1]] }, { name: 'mem', columns: ['w'], values: [[2]] }]);
  assert.deepEqual(two.rows, [{ measurement: 'cpu', v: 1 }, { measurement: 'mem', w: 2 }]);
  assert.deepEqual(two.fields, ['measurement', 'v', 'w']);
  assert.deepEqual(influxRows([]).rows, []);
});

const CSV = `#datatype,string,long,dateTime:RFC3339,long,string,boolean\r
#group,false,false,false,false,true,false\r
#default,_result,,,,,\r
,result,table,_time,_value,site,ok\r
,,0,2026-01-01T00:00:00.123456789Z,9007199254740993,a,true\r
,,0,2026-01-01T00:00:01Z,2,"b,c",false\r
\r
#datatype,string,long,double,string\r
#group,false,false,false,true\r
#default,_result,,,\r
,result,table,_value,note\r
,,1,1.5,\r
`;
test('T6 Flux tables become rows with their types, big integers exact', () => {
  const r = fluxRows(CSV);
  assert.deepEqual(r.rows[0], { table: 0, _time: '2026-01-01T00:00:00.123456789Z', _value: '9007199254740993', site: 'a', ok: true });
  assert.deepEqual(r.rows[1], { table: 0, _time: '2026-01-01T00:00:01Z', _value: 2, site: 'b,c', ok: false });
  assert.deepEqual(r.rows[2], { table: 1, _value: 1.5, note: null });
  assert.throws(() => fluxRows('#datatype,string,string\r\n#group,true,true\r\n#default,,\r\n,error,reference\r\n,not found,1\r\n'), /not found/);
});

test('T6 PromQL answers of every shape become rows', () => {
  assert.deepEqual(promRows({ resultType: 'scalar', result: [1, '+Inf'] }).rows, [{ time: '1970-01-01T00:00:01.000Z', value: '+Inf' }]);
  assert.deepEqual(promRows({ resultType: 'string', result: [1, '12'] }).rows[0].value, '12');
  const v = promRows({ resultType: 'vector', result: [{ metric: { __name__: 'up', job: 'a', time: 'x' }, value: [1.5, '2.5'] }] });
  assert.deepEqual(v.rows, [{ time: '1970-01-01T00:00:01.500Z', metric: 'up', job: 'a', label_time: 'x', value: 2.5 }]);
  assert.equal(v.fields.at(-1), 'value');
  assert.equal(promRows({ resultType: 'matrix', result: [{ metric: {}, values: [[1, '1'], [2, 'NaN']] }] }).rows[1].value, 'NaN');
});

test('T6 the text typed under a time column names a range', () => {
  assert.deepEqual(timeRange('2026-12'), ['2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z']);
  assert.deepEqual(timeRange('2026-02-28 23:59'), ['2026-02-28T23:59:00.000Z', '2026-03-01T00:00:00.000Z']);
  assert.throws(() => timeRange('yesterday'), /Type a time/);
});

test('T6 a filter done here answers as the database would', () => {
  const row = { n: 5, s: 'Boiler (a)', none: null };
  assert.ok(matches(row, { col: 'n', op: '>', value: '4.5' }) && !matches(row, { col: 'n', op: '=', value: '50' }));
  assert.ok(matches(row, { col: 's', op: 'LIKE', value: '%(A%' }) && matches(row, { col: 'none', op: 'IS NULL' }));
  assert.ok(new RegExp(likePattern('a_c%')).test('abcd') && !new RegExp(likePattern('a.c')).test('abc'));
});

test('T6 opening a table writes a query in the language of its database', () => {
  const t = { schema: 'autogen', name: 'cpu' };
  assert.equal(peekQuery('influxdb', t), 'SELECT * FROM "autogen"."cpu" ORDER BY time DESC LIMIT 100');
  assert.equal(peekQuery('prometheus', { schema: 'metrics', name: 'job:up:sum' }), 'job:up:sum');
  assert.equal(peekQuery('prometheus', { name: 'boiler.temp' }), '{__name__="boiler.temp"}');
  assert.equal(peekQuery('questdb', { schema: 'public', name: 'trades' }), 'SELECT * FROM "trades" LIMIT -100;');
  assert.equal(peekQuery('mssql', { schema: 'sales', name: 'order' }, 'dbo'), 'SELECT TOP 100 * FROM [sales].[order];');
  assert.equal(peekQuery('oracle', { name: 'ORDERS' }), 'SELECT * FROM "ORDERS" FETCH FIRST 100 ROWS ONLY');
  assert.equal(peekQuery('mysql', { schema: 'shop', name: 'a`b' }), 'SELECT * FROM `shop`.`a``b` LIMIT 100;');
  assert.equal(peekQuery('postgres', { schema: 'sales', name: 'Orders' }), 'SELECT * FROM "sales"."Orders" LIMIT 100;');
  assert.equal(peekQuery('mongodb', { name: 'my-coll' }), '{"find": "my-coll", "limit": 100}');
  assert.equal(peekQuery('redis', { name: 'user' }), 'SCAN user:*');
  assert.equal(peekQuery('neo4j', { name: 'Person' }), 'MATCH (n:`Person`) RETURN n LIMIT 100');
});

test('T6 OpenTSDB: structure, samples and queries', async () => {
  const at = Math.floor(Date.now() / 1000) - 60;
  const { conn, seen } = await standIn('opentsdb', (url) => ({
    '/api/version': { json: { version: '2.4.1' } },
    '/api/suggest': { json: ['sys.cpu'] },
    '/api/search/lookup': { json: { results: [{ metric: 'sys.cpu', tags: { host: 'a' } }] } },
    '/api/query': { json: [{ metric: 'sys.cpu', tags: { host: 'a' }, dps: { [at]: 1, [`${at}500`]: 2.5 } }] },
  }[url.pathname]));
  assert.equal((await testConnection(conn)).success, true);
  const s = await introspectSchema(conn);
  assert.deepEqual(s.tables[0].columns.map((c) => c.name), ['time', 'host', 'value']);
  const page = await browseTable(conn, { table: 'sys.cpu', schema: 'metrics', filters: [{ col: 'host', op: '=', value: 'a' }], terms: [], limit: 1, offset: 0 });
  assert.deepEqual(page.rows, [{ time: new Date(at * 1000 + 500).toISOString(), host: 'a', value: 2.5 }]);
  assert.equal(seen.at(-1).url.searchParams.get('m'), 'none:sys.cpu');
  assert.equal((await executeQuery(conn, 'start=1h-ago&m=sum:sys.cpu{host=*}')).rows.length, 2);
  assert.equal(seen.at(-1).url.searchParams.get('m'), 'sum:sys.cpu{host=*}');
  assert.equal((await executeQuery(conn, '{"start":1,"queries":[],"delete":true}')).code, 'READ_ONLY');
});

test('T6 Graphite: structure, samples and targets', async () => {
  const at = Math.floor(Date.now() / 1000) - 60;
  const { conn, seen } = await standIn('graphite', (url) => ({
    '/metrics/find': { json: [{ text: 'a', leaf: 0 }] },
    '/metrics/index.json': { json: ['a.b', 'a.c'] },
    '/render': { json: [{ target: 'a.b', datapoints: [[1, at], [null, at + 10], [3, at + 20]] }] },
  }[url.pathname]));
  assert.equal((await testConnection(conn)).success, true);
  assert.deepEqual((await introspectSchema(conn)).tables.map((t) => t.name), ['a.b', 'a.c']);
  const page = await browseTable(conn, { table: 'a.b', schema: 'metrics', filters: [], terms: [], limit: 10, offset: 0 });
  assert.deepEqual(page.rows.map((r) => r.value), [3, 1], 'newest first, without the empty points');
  assert.equal(seen.some((s) => s.url.pathname === '/metrics/find' && s.url.searchParams.has('format')), false, 'Graphite refuses format=json here');
  // A filter on the time shortens the look back.
  const from = async (value) => { await browseTable(conn, { table: 'a.b', schema: 'metrics', filters: [{ col: 'time', op: '>', value }], terms: [{ col: 'value', dir: 'ASC' }], limit: 10, offset: 0 }); return -parseInt(seen.at(-1).url.searchParams.get('from'), 10); };
  assert.ok(Math.abs(await from(new Date(Date.now() - 7200000).toISOString().slice(0, 19)) - 7200) < 5);
  assert.equal(await from('10:30'), 3650 * 86400);
  const r = await executeQuery(conn, 'averageSeries(a.*)\na.b');
  assert.deepEqual(r.fields, ['time', 'series', 'value']);
  assert.deepEqual(new URLSearchParams(seen.at(-1).body).getAll('target'), ['averageSeries(a.*)', 'a.b']);
  await executeQuery(conn, 'target=a.b&from=-7d');
  assert.equal(new URLSearchParams(seen.at(-1).body).get('from'), '-7d');
});

test('T6 OpenTSDB: a server without its index of tags still names them', async () => {
  const { conn, seen } = await standIn('opentsdb', (url) => ({
    '/api/suggest': { json: ['sys.cpu'] },
    '/api/search/lookup': { json: { results: [] } },
    '/api/query': { json: [{ metric: 'sys.cpu', tags: { dc: 'x' }, aggregateTags: ['host'], dps: {} }] },
  }[url.pathname]));
  assert.deepEqual((await introspectSchema(conn)).tables[0].columns.map((x) => x.name), ['time', 'dc', 'host', 'value']);
  assert.equal(seen.at(-1).url.searchParams.get('m'), 'sum:1h-avg:sys.cpu');
});

test('T6 Graphite: a longer look back is coarser, and does not replace the fine samples', async () => {
  const now = Math.floor(Date.now() / 1000);
  // As its archives answer: every sample for an hour, then averages, where the
  // last minutes are still empty.
  const { conn } = await standIn('graphite', (url) => {
    const fine = url.searchParams.get('from') === '-3600s';
    return { json: [{ target: 'a.b', datapoints: fine ? [[1, now - 120], [2, now - 60]] : [[9, now - 9000], [null, now - 120], [7, now - 60]] }] };
  });
  const page = (more) => browseTable(conn, { table: 'a.b', schema: 'metrics', filters: [], terms: [], limit: 2, offset: 0, ...more });
  assert.deepEqual((await page({ offset: 2 })).rows.map((r) => r.value), [9], 'the second page');
  assert.equal((await page({ offset: 2 })).total, 3);
  assert.deepEqual((await page({ terms: [{ col: 'time', dir: 'ASC' }] })).rows.map((r) => r.value), [9, 1], 'oldest first');
});

test('T6 sign-in goes out as each server expects it', async () => {
  const prom = await standIn('mimir', () => ({ json: { status: 'success', data: { resultType: 'scalar', result: [1, '1'] } } }), { database: '/prometheus/' });
  const sent = async (more) => { await testConnection({ ...prom.conn, ...more }); return prom.seen.at(-1); };
  assert.equal((await sent({})).url.pathname, '/prometheus/api/v1/query');
  assert.equal((await sent({ username: 'u', password: 'p' })).headers.authorization, `Basic ${Buffer.from('u:p').toString('base64')}`);
  assert.equal((await sent({ password: 'tok' })).headers.authorization, 'Bearer tok');
  assert.equal((await sent({ username: 'team' })).headers['x-scope-orgid'], 'team');

  const influx = (version) => standIn('influxdb', (url) => ({ headers: { 'X-Influxdb-Version': version }, json: url.pathname === '/ping' ? '' : { results: [{ series: [{ columns: ['name'], values: [['plant'], ['_internal']] }] }] } }), { username: 'u', password: 'p', database: 'plant' });
  const one = await influx('1.8.10');
  assert.equal((await testConnection(one.conn)).success, true);
  assert.match(one.seen.at(-1).headers.authorization, /^Basic /);
  const two = await influx('v2.7.11');
  assert.equal((await testConnection(two.conn)).success, true);
  assert.equal(two.seen.at(-1).headers.authorization, 'Token p');
});

test('T6 a wrong port, a refusal and an HTML page are each said in words', async () => {
  const web = await standIn('prometheus', () => ({ json: '<html>nginx</html>', headers: { 'Content-Type': 'text/html' } }));
  assert.match((await testConnection(web.conn)).error, /port right/);
  const other = await standIn('influxdb', () => ({ json: 'hello' }));
  assert.match((await testConnection(other.conn)).error, /does not answer as InfluxDB/);
  const no = await standIn('prometheus', () => ({ status: 401, json: 'no entry' }));
  assert.match((await testConnection(no.conn)).error, /authentication failed .*no entry/);
  const silent = await standIn('prometheus', () => undefined, { timeout: 1 });
  assert.match((await testConnection(silent.conn)).error, /ETIMEDOUT/);
});

test('T6 a running query can be cancelled', async () => {
  const { conn, seen } = await standIn('prometheus', () => undefined);
  const running = executeQuery(conn, 'up', { cancelToken: 'ts-cancel' });
  while (!seen.length) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await cancelQuery('ts-cancel')).cancelled, true);
  assert.equal((await running).cancelled, true);
});
