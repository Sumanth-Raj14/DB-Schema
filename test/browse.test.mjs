// The data grid on engines without SQL: the parts that need no server.
// scripts/verify-nosql.mjs checks the same against real ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { matches, sortRows } from '../server/rowFilter.js';
import { BROWSE, cypherBrowse, esBrowseBody, execElasticsearch, flatten, introspectElasticsearch, testElasticsearch } from '../server/drivers/nosql.js';
import { esColumns } from '../server/esColumns.js';
import { inferMongoSchema } from '../server/introspectMongo.js';
import { freePort } from './helpers/gateServer.mjs';

const page = { filters: [], terms: [], limit: 10, offset: 0 };
const f = (col, op, value) => ({ col, op, value });

test('a filter compares numbers as numbers and text as text', () => {
  const row = { n: 40, big: '9007199254740993', s: 'Bob (b)', empty: '', none: null, ok: true };
  const yes = [f('n', '=', '40'), f('n', '=', '40.0'), f('n', '<', '300'), f('n', '>=', '40'), f('big', '>', '5'), f('big', '=', '9007199254740993'), f('s', 'LIKE', '%(B)'), f('s', 'LIKE', 'b_b%'),
    f('s', '>', 'Ann'), f('empty', 'IS NOT NULL'), f('empty', '=', ''), f('none', 'IS NULL'), f('missing', 'IS NULL'), f('ok', '=', 'true'), f('n', '!=', '4')];
  const no = [f('n', '=', ''), f('n', '=', '4'), f('n', '<', '5'), f('n', '<', 'x'), f('big', '=', '9007199254740992'), f('s', 'LIKE', '%.*%'), f('none', '!=', 'x'), f('missing', '=', ''), f('missing', '<', '1'), f('empty', 'IS NULL')];
  for (const x of yes) assert.ok(matches(row, x), JSON.stringify(x));
  for (const x of no) assert.ok(!matches(row, x), JSON.stringify(x));
});

test('rows sort by number where all are numbers, with missing values lowest', () => {
  const by = (list, dir = 'ASC') => sortRows(list.map((v) => ({ v })), [{ col: 'v', dir }]).map((r) => r.v);
  assert.deepEqual(by([300, '40', null, 5]), [null, 5, '40', 300]);
  assert.deepEqual(by([300, '40', null, 5], 'DESC'), [300, '40', 5, null]);
  assert.deepEqual(by(['b', '10', '9']), ['10', '9', 'b']);
  assert.deepEqual(by([1, 'NaN', '-Inf', '+Inf']), ['NaN', '-Inf', 1, '+Inf']);
  assert.deepEqual(sortRows([{ a: 1, b: 2 }, { a: 1, b: 1 }, { a: 0, b: 3 }], [{ col: 'a', dir: 'DESC' }, { col: 'b', dir: 'ASC' }]).map((r) => r.b), [1, 2, 3]);
});

const MAPPING = {
  name: { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 10 } } }, body: { type: 'text' }, qty: { type: 'integer' }, at: { type: 'date' },
  who: { properties: { city: { type: 'keyword' } } }, items: { properties: { sku: { type: 'keyword' } } }, parts: { type: 'nested', properties: { no: { type: 'integer' } } }, spot: { type: 'geo_point' }, other: { type: 'alias', path: 'qty' },
};

test('an Elasticsearch mapping gives the columns that the rows have', () => {
  const columns = esColumns(MAPPING);
  assert.deepEqual(columns.map((c) => c.name), ['name', 'body', 'qty', 'at', 'who.city', 'items.sku', 'parts', 'spot']);
  assert.match(columns.find((c) => c.name === 'who.city').rawType, /text/, 'the grid offers "contains" for it');
  const doc = { name: 'x', who: { city: 'Van' }, items: [{ sku: 'a' }, {}, { sku: 'b' }], parts: [{ no: 1 }], spot: { lat: 1, lon: 2 }, at: null };
  assert.deepEqual(flatten(doc, new Set(columns.map((c) => c.name))),
    { name: 'x', 'who.city': 'Van', 'items.sku': '["a",null,"b"]', parts: '[{"no":1}]', spot: '{"lat":1,"lon":2}', at: null });
});

test('a grid page is an Elasticsearch search', () => {
  const body = (filters, terms = []) => esBrowseBody(MAPPING, { ...page, filters, terms });
  const only = (filter) => body([filter]).query.bool.filter[0];
  assert.deepEqual([body([]).sort, body([]).track_total_hits, body([]).size], [['_doc'], true, 10]);
  assert.deepEqual(only(f('name', '=', 'Ann')), { match_phrase: { 'name.keyword': 'Ann' } });
  assert.deepEqual(only(f('name', '=', 'longer than ten')), { match_phrase: { name: 'longer than ten' } }, 'the exact form leaves out long text');
  assert.deepEqual(only(f('qty', '<', '5')), { range: { qty: { lt: '5' } } });
  assert.equal(only(f('who.city', 'LIKE', '%a*b%')).wildcard['who.city'].value, '*a\\*b*');
  const day = only(f('at', 'LIKE', '%2026-01-02%')).range.at;
  assert.ok(day.gte.startsWith('2026-01-02') && day.lt.startsWith('2026-01-03'), JSON.stringify(day));
  assert.deepEqual(body([f('qty', '!=', '5')]).query.bool, { filter: [{ exists: { field: 'qty' } }], must_not: [{ match_phrase: { qty: '5' } }] });
  assert.deepEqual(body([f('qty', 'IS NULL')]).query.bool, { filter: [], must_not: [{ exists: { field: 'qty' } }] });
  assert.deepEqual(only(f('_id', '=', 'a/1')), { ids: { values: ['a/1'] } });
  assert.deepEqual(body([], [{ col: 'name', dir: 'DESC' }]).sort, [{ 'name.keyword': { order: 'desc' } }]);
  assert.throws(() => body([], [{ col: 'body', dir: 'ASC' }]), /cannot be sorted/);
  assert.throws(() => body([f('parts', '=', '1')]), /cannot be searched/);
});

test('a grid page is Cypher with its values as parameters', () => {
  const q = cypherBrowse({ table: 'Odd`Label', ...page, filters: [f('a`b', '=', "x' OR 1=1"), f('n', '>', '5'), f('s', 'LIKE', '%a.b%'), f('s', 'IS NULL')], terms: [{ col: 'n', dir: 'DESC' }], offset: 20 });
  assert.match(q.rows, /^MATCH \(n:`Odd``Label`\) WHERE /);
  assert.match(q.rows, /n\.`a``b`/);
  assert.match(q.rows, /n\.`s` IS NULL RETURN properties\(n\) AS p ORDER BY n\.`n` DESC SKIP 20 LIMIT 10$/);
  assert.ok(!q.rows.includes('OR 1=1') && !q.count.includes('ORDER BY'));
  assert.deepEqual(q.params, { p0: "x' OR 1=1", p1: '5', n1: 5, p2: '(?is)^.*a\\.b.*$' });
});

test('MongoDB columns keep their own type and get one that a copy can hold', () => {
  const [table] = inferMongoSchema([{ name: 't', samples: [{ _id: 1, a: 1, b: 'x', c: null, d: 1.5 }, { _id: 2, a: 1.5, b: 2, d: 2.5 }] }]).tables;
  assert.deepEqual(table.columns.map((c) => [c.name, c.rawType, c.type]), [['_id', 'int', 'bigint'], ['a', 'int | double', 'numeric'], ['b', 'string | int', 'text'], ['c', 'unknown', 'text'], ['d', 'double', 'double precision']]);
});

/** Answers like Elasticsearch, and remembers what it was asked. */
async function standIn(answers) {
  const asked = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => {
      asked.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body: body && JSON.parse(body) });
      const [status, json] = answers(req, body) || [404, { error: { root_cause: [{ reason: `no such index [${req.url}]` }] }, status: 404 }];
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json));
    });
  });
  const port = await freePort();
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  return { asked, conn: { host: '127.0.0.1', port }, stop: () => new Promise((done) => { server.close(done); server.closeAllConnections(); }) };
}

test('Elasticsearch is asked over HTTP, with a search and nothing else', async () => {
  const hit = (n) => ({ _id: `${n}`, _score: 1, _source: { qty: n } });
  const s = await standIn((req) => {
    if (req.url === '/') return [200, { cluster_name: 'c', version: { number: '3.4.0', distribution: 'opensearch' } }];
    if (req.url === '/a%2Fb/_mapping') return [200, { 'a/b': { mappings: { properties: MAPPING } } }];
    if (req.url === '/_mapping') return [200, { x: { mappings: { properties: MAPPING } }, y: { mappings: { properties: { qty: { type: 'long' } } } }, '.own': { mappings: {} } }];
    if (req.url === '/_stats/docs') return [200, { indices: { x: { primaries: { docs: { count: 9 } } }, y: { primaries: { docs: { count: 2 } } } } }];
    if (req.url.startsWith('/a%2Fb/_search') || req.url.startsWith('/_search?')) return [200, { hits: { total: { value: 2 }, hits: [hit(1), hit(2)] } }];
    return null;
  });
  try {
    assert.equal((await testElasticsearch(s.conn)).info, 'OpenSearch 3.4.0 (c)');
    await testElasticsearch({ ...s.conn, username: 'u', password: 'p' });
    await testElasticsearch({ ...s.conn, password: 'key==' });
    assert.deepEqual(s.asked.map((a) => a.auth), [undefined, `Basic ${btoa('u:p')}`, 'ApiKey key==']);

    const { tables } = await introspectElasticsearch(s.conn);
    assert.deepEqual(tables.map((t) => [t.name, t.rowCount]), [['x', null], ['y', 2]], 'without its own indices, and without a wrong count');

    s.asked.length = 0;
    const r = await BROWSE.elasticsearch(s.conn, { ...page, table: 'a/b' });
    assert.deepEqual([r.rows, r.total], [[{ _id: '1', qty: 1 }, { _id: '2', qty: 2 }], 2]);
    assert.equal(s.asked.at(-1).type, 'application/json');
    const q = await execElasticsearch(s.conn, '{"size":1,"query":{"match":{"name":"DELETE"}}}');
    assert.equal(q.rows.length, 2);
    assert.ok(s.asked.every((a) => /\/_(mapping|search)/.test(a.url)), JSON.stringify(s.asked));
    assert.match((await execElasticsearch(s.conn, 'gone')).error, /no such index/);
    assert.equal((await execElasticsearch(s.conn, 'DELETE /a')).code, 'READ_ONLY');
    assert.equal((await execElasticsearch(s.conn, '{"index":"a/_delete_by_query"}')).success, false);
    assert.equal(s.asked.at(-1).url.split('?')[0], '/a%2F_delete_by_query/_search', 'an index name cannot leave its place in the address');
  } finally { await s.stop(); }
});
