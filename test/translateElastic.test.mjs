import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translateAny } from '../server/translateOther.js';

// Rows are compared on real servers by scripts/verify-translate-other.mjs elasticsearch.
// This covers what needs no server: the shape of the answer, and what is refused or said.

const ES = { language: 'elasticsearch' }, PG = { dialect: 'postgresql' };
const columns = [['id', 'int', 'faults', 'required'], ['machine_id', 'int', 'faults'], ['code', 'text', 'faults'], ['minutes', 'int', 'faults'], ['happened', 'timestamp', 'faults']];
const to = (sql, given = { columns }) => { const r = translateAny(sql, PG, ES, given); return r.success ? { ...r, body: JSON.parse(r.sql) } : r; };
const from = (body, given = { columns }) => { const r = translateAny(typeof body === 'string' ? body : JSON.stringify(body), ES, PG, given); return { ...r, sql: r.sql?.replace(/\s+/g, ' ') }; };

test('SQL to a search: NOT leaves out rows without a value, as SQL does', () => {
  const { body, hints } = to("SELECT id FROM faults WHERE code <> 'E10' AND happened > '2026-02-28' ORDER BY minutes DESC LIMIT 5");
  assert.equal(body.index, 'faults'); assert.equal(body.size, 5); assert.deepEqual(body._source, ['id']);
  assert.deepEqual(body.query.bool.must_not, { term: { 'code.keyword': 'E10' } });
  // A day by itself would mean the end of it.
  assert.deepEqual(body.query.bool.filter, [{ exists: { field: 'code' } }, { range: { happened: { gt: '2026-02-28T00:00:00.000Z' } } }]);
  assert.deepEqual(body.sort, [{ minutes: { order: 'desc', missing: '_first' } }]);
  assert.match(hints.join(), /code\.keyword/);
});

test('SQL to a search: the columns of the app for a query with groups', () => {
  const { body, fields } = to('SELECT code, count(*) AS n, sum(minutes) AS s FROM faults GROUP BY code HAVING count(*) > 1 ORDER BY n DESC');
  assert.deepEqual(fields, ['key.code', 'doc_count', 's.value']);
  const names = Object.keys(body.aggs.groups.aggs);
  assert.ok(names.indexOf('having') < names.indexOf('sorted'), 'groups are left out before they are cut');
});

test('SQL to a search: two totals with the same name in a calculation stay apart', () => {
  const { body } = to("SELECT 100.0 * sum(CASE WHEN code = 'E10' THEN 1 ELSE 0 END) / count(*) AS pct FROM faults GROUP BY machine_id");
  const paths = Object.values(body.aggs.groups.aggs.pct.bucket_script.buckets_path);
  assert.equal(new Set(paths).size, 2);
});

test('SQL to a search: a number of unknown type keeps its fraction, and the most rows are said', () => {
  const { body, hints } = to('SELECT id, coalesce(minutes, 0) AS m FROM faults', {});
  assert.equal(body.aggs.rows.composite.sources[1].m.terms.value_type, 'double');
  assert.match(hints.join(), /at most 10000 rows; raise "size" for more, up to 65535/);
});

test('SQL to a search: what Elasticsearch has no place for is named', () => {
  for (const [sql, said] of [
    ['SELECT 1 FROM faults f JOIN machines m ON m.id = f.machine_id', /a JOIN/], ['SELECT id FROM faults UNION SELECT id FROM work', /UNION/],
    ['SELECT id, sum(minutes) OVER (ORDER BY id) FROM faults', /window functions/], ['SELECT id FROM faults WHERE minutes > (SELECT avg(minutes) FROM faults)', /subquery/],
  ]) { const r = to(sql); assert.equal(r.success, false, sql); assert.match(r.error, said); }
});

test('a search to SQL: must_not finds the documents without the field', () => {
  assert.equal(from({ index: 'faults', size: 5, query: { bool: { must_not: { term: { 'code.keyword': "it's" } } } } }).sql, "SELECT * FROM faults WHERE code <> 'it''s' OR code IS NULL LIMIT 5");
  assert.equal(from({ index: 'faults', size: 5, query: { bool: { must_not: { term: { id: 3 } } } } }).sql, 'SELECT * FROM faults WHERE id <> 3 LIMIT 5');
  // More conditions asked for than there are: nothing is found.
  assert.equal(from({ index: 'faults', size: 5, query: { bool: { should: [{ term: { id: 3 } }], minimum_should_match: 2 } } }).sql, 'SELECT * FROM faults WHERE 1 = 0 LIMIT 5');
});

test('a search to SQL: dates end where Elasticsearch ends them', () => {
  const where = (range) => from({ index: 'faults', size: 1, query: { range: { happened: range } } }).sql.match(/WHERE (.*) LIMIT/)[1];
  assert.equal(where({ gt: '2026-02-28' }), "happened >= DATE '2026-03-01'");
  assert.equal(where({ gte: '2026-01', lte: '2026-02' }), "happened >= DATE '2026-01-01' AND happened < DATE '2026-02-02'");
  assert.equal(where({ gte: '2026-01-31||+1M' }), "happened >= DATE '2026-02-28'");
  assert.equal(where({ gte: '2026-03-04||/w' }), "happened >= DATE '2026-03-02'");
  assert.equal(where({ gte: 'now-7d/d', lt: 'now/d' }), "happened >= CURRENT_DATE - INTERVAL '7 days' AND happened < CURRENT_DATE");
  assert.equal(where({ lte: 'now-1d/d' }), 'happened < CURRENT_DATE');
});

test('a search to SQL: groups, their size and the steps after them', () => {
  const by = { terms: { field: 'machine_id', size: 3 }, aggs: { total: { sum: { field: 'minutes' } }, much: { bucket_selector: { buckets_path: { t: 'total', n: '_count' }, script: 'params.t / params.n > 5' } } } };
  assert.equal(from({ index: 'faults', size: 0, aggs: { machine: by } }).sql, 'SELECT * FROM (SELECT machine_id AS machine, COUNT(*) AS doc_count, COALESCE(SUM(minutes), 0) AS total FROM faults WHERE machine_id IS NOT NULL GROUP BY machine_id ORDER BY doc_count DESC, machine LIMIT 3) AS t WHERE total * 1.0 / NULLIF(doc_count, 0) > 5 ORDER BY doc_count DESC, machine');
});

test('a search to SQL: full text and empty steps are said, and what has no place is named', () => {
  assert.match(from({ index: 'faults', query: { match: { code: 'late pump' } } }).notes.join(), /whole words in code/);
  assert.match(from({ index: 'faults', size: 0, aggs: { d: { date_histogram: { field: 'happened', calendar_interval: 'day' } } } }).notes.join(), /empty steps/);
  for (const [body, said] of [
    ['GET /faults/_search', /name of an index/], ['{"index":"faults",}', /not valid JSON/], [{ index: 'a,b' }, /several indexes/], [{ index: 'faults', query: { fuzzy: { code: 'E1' } } }, /similar words/],
    [{ index: 'faults', size: 0, aggs: { a: { terms: { field: 'code' } }, b: { terms: { field: 'id' } } } }, /side by side \(a, b\)/], [{ index: 'faults', knn: {} }, /"knn"/],
  ]) { const r = from(body); assert.equal(r.success, false, JSON.stringify(body)); assert.match(r.error, said); }
});
