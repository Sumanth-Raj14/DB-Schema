import { test } from 'node:test';
import assert from 'node:assert/strict';
import { READ, WRITE, translateAny } from '../server/translateOther.js';
import { CATALOG } from '../src/utils/engineCatalog.js';
import { canTranslate, dialectOf } from '../src/utils/translateDialects.js';
import { parseMongoQuery, runMongoCommand, shellToJson } from '../server/drivers/mongoQuery.js';

// Rows are compared on real servers by scripts/verify-translate-other.mjs.

const columns = [['id', 'int', 't', 'required'], ['a', 'int', 't'], ['s', 'text', 't'], ['d', 'timestamp', 't'], ['id', 'int', 'u', 'required'], ['t_id', 'int', 'u'], ['n', 'int', 'u']];
const to = (sql, from = 'postgresql') => translateAny(sql, dialectOf(from), dialectOf('mongodb'), { columns });
const back = (text, target = 'postgresql', given = { columns }) => translateAny(text, dialectOf('mongodb'), dialectOf(target), given);
const pipeline = (r) => { assert.ok(r.success, r.error); return parseMongoQuery(r.sql).pipeline; };

test('the languages said to be built are the ones the server has', () => {
  const said = (what) => [...new Set(CATALOG.map((e) => dialectOf(e.type)).filter((d) => d[what]).map((d) => d.language))].sort();
  assert.deepEqual(said('writes'), Object.keys(WRITE).sort());
  assert.deepEqual(said('reads'), Object.keys(READ).sort());
  assert.ok(canTranslate(dialectOf('oracle'), dialectOf('mongodb')) && canTranslate(dialectOf('mongodb'), dialectOf('sqlite')));
  assert.ok(!canTranslate(dialectOf('oracle'), dialectOf('redis')) && !canTranslate(undefined, dialectOf('mysql')));
});

test('a condition never finds rows without a value by accident', () => {
  // NULL <> 1 is not true in SQL; { $ne: 1 } finds documents without the field.
  assert.deepEqual(pipeline(to('SELECT id FROM t WHERE a <> 1'))[0], { $match: { a: { $nin: [1, null] } } });
  assert.deepEqual(pipeline(to('SELECT id FROM t WHERE NOT (a > 1)'))[0], { $match: { a: { $lte: 1 } } }, 'which no NULL passes');
  assert.match(back('db.t.find({a: {$ne: 1}})').sql, /WHERE \(a <> 1 OR a IS NULL\)/);
  assert.match(back('db.t.find({id: {$ne: 1}})').sql, /WHERE id <> 1$/);
  assert.match(back('db.t.find({a: {$nin: [1, null]}})').sql, /a NOT IN \(1\) AND a IS NOT NULL/);
});

test('a sum of nothing, a rounded half and the order of NULLs', () => {
  assert.match(back('db.t.aggregate([{$group: {_id: "$a", n: {$sum: "$id"}}}, {$sort: {_id: -1}}])').sql, /COALESCE\(SUM\(id\), 0\) AS n FROM t GROUP BY a ORDER BY a DESC NULLS LAST/);
  assert.match(to('SELECT round(a / 2.0) AS r FROM t').sql, /\$trunc/);
  assert.match(to('SELECT sum(a) AS n FROM t GROUP BY s').sql, /n_count/, 'SUM of only NULLs is NULL, not 0');
});

test('from another SQL dialect and into one', () => {
  assert.equal(to('SELECT TOP 1 a FROM t', 'mssql').sql, 'db.t.aggregate([ { "$limit": 1 }, { "$project": { "_id": 0, "a": 1 } } ])');
  assert.equal(back('db.t.countDocuments({s: /^x/i})', 'mysql').sql, "SELECT COUNT(*) AS count FROM t WHERE LOWER(s) LIKE LOWER('x%')");
  assert.ok(back('db.t.find({s: /^x/})', 'sqlite').hints.includes('LIKE ignores upper and lower case in SQLite; in MongoDB it does not.'));
});

test('from MySQL, what is said names MongoDB and not the step in the middle', () => {
  assert.deepEqual(to("SELECT id FROM t WHERE s = 'x'", 'mysql').hints, ['MySQL ignores upper and lower case when it compares text; MongoDB does not. Where the case differs in the data, compare LOWER(…) on both sides.']);
  assert.match(to('SELECT a DIV 2 AS h FROM t', 'mysql').sql, /"h": { "\$trunc": \[ { "\$divide": \[ "\$a", 2 \] }, 0 \] }/);
});

test('a missing field is not the default of LAG, and halves are rounded as decimals', () => {
  assert.match(to('SELECT id, LAG(a, 1, 0) OVER (ORDER BY id) AS p FROM t').sql, /"output": { "\$ifNull": \[ "\$a", null \] }, "by": -1, "default": 0/);
  const r = to('SELECT ROUND(a / 8.0, 2) AS r FROM t');
  assert.match(r.sql, /"\$toDecimal"/);
  assert.match(back(r.sql).sql, /^SELECT ROUND\(CAST\(.*AS NUMERIC\), 2\) AS r FROM t$/);
});

test('MongoDB ways to say what SQL says with a window or an ordered list', () => {
  assert.match(back('db.t.aggregate([{$group: {_id: "$a", all: {$push: "$id"}, m: {$avg: "$id"}}}, {$unwind: "$all"}, {$project: {_id: 0, id: "$all", m: 1}}])').sql, /AVG\(id\) OVER \(PARTITION BY a\)/);
  assert.match(back('db.t.aggregate([{$group: {_id: "$a", x: {$top: {sortBy: {d: -1}, output: "$s"}}}}])', 'mysql').sql, /^SELECT a AS _id, .* FROM t GROUP BY a$/);
  assert.equal(back('db.t.findOne({id: 3})').sql, 'SELECT * FROM t WHERE id = 3 LIMIT 1');
});

test('joins become $lookup and come back', () => {
  const r = to('SELECT t.id, u.n FROM t JOIN u ON u.t_id = t.id ORDER BY t.id, u.id');
  assert.deepEqual(pipeline(r)[0], { $lookup: { from: 'u', localField: 'id', foreignField: 't_id', as: 'u' } });
  assert.equal(back(r.sql).sql, 'SELECT t.id, u.n FROM t JOIN u ON u.t_id = t.id ORDER BY t.id, u.id');
});

test('what is not translated is refused by name', () => {
  for (const [r, why] of [
    [to('SELECT md5(s) AS x FROM t'), /to MongoDB: the function MD5\.$/], [to('DELETE FROM t'), /only queries that read/], [to('SELECT (('), /./],
    [back('db.t.aggregate([{$out: "x"}])'), /\$out, which writes/], [back('db.t.aggregate([{$facet: {a: []}}])'), /\$facet/], [back('db.t.find({$where: "1"})'), /\$where/], [back('SELECT 1'), /./],
  ]) { assert.equal(r.success, false); assert.match(r.error, why); }
});

test('shell syntax is read, not run', () => {
  assert.deepEqual(JSON.parse(shellToJson("{a: 'it\\'s', $or: [{b: /x\\/y/i}, {c: ISODate('2026-01-02')},], /* c */ d: NumberInt(3)} // end")), { a: "it's", $or: [{ b: { $regex: 'x\\/y', $options: 'i' } }, { c: { $date: '2026-01-02T00:00:00.000Z' } }], d: { $numberInt: '3' } });
  for (const bad of ['db.t.find({a: process.exit()})', 'db.t.find({a: (() => 1)()})', 'db.t.find({a: b})']) assert.throws(() => parseMongoQuery(bad), undefined, bad);
  assert.throws(() => parseMongoQuery('db.t.find({}).forEach(x)'), /forEach/);
});

test('a pipeline without a collection, and explain()', async () => {
  const cmd = parseMongoQuery('db.aggregate([{"$documents": [{"a": 1}]}])');
  assert.deepEqual([cmd.op, cmd.collection], ['aggregate', undefined]);
  const asked = []; const cursor = { limit: () => cursor, explain: async (how) => { asked.push(how); return { queryPlanner: {} }; } };
  const r = await runMongoCommand({ collection: () => ({ find: () => cursor }) }, parseMongoQuery('db.t.find({}).explain("executionStats")'));
  assert.deepEqual([asked, r.rows], [['executionStats'], [{ queryPlanner: {} }]]);
});
