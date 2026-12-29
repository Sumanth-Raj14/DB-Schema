import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { CATALOG } from '../src/utils/engineCatalog.js';
import { dialectOf } from '../src/utils/translateDialects.js';
import { buildTranslateMessages, readTranslation } from '../src/utils/aiSql.js';
import { hasRules, translate } from '../server/translate.js';
import queryRouter from '../server/routes/query.js';

// Rows are compared on real databases by scripts/verify-translate.mjs. This
// covers what needs no server: every engine, the engines that cannot be
// started, the route and the AI prompt.

const PLAIN = [
  "SELECT m.name, COUNT(*) AS n FROM machines m JOIN faults f ON f.machine_id = m.id WHERE m.line = 'L1' GROUP BY m.name ORDER BY n DESC LIMIT 5",
  "SELECT id, COALESCE(line, '-') || ' ' || name AS tag FROM machines WHERE installed > CURRENT_DATE - INTERVAL '7 days'",
  "SELECT to_char(happened, 'YYYY-MM') AS m, date_trunc('month', happened), extract(epoch FROM happened) FROM faults",
  'INSERT INTO work (id, v) VALUES (1, 2) ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v',
  'CREATE TABLE t (id SERIAL PRIMARY KEY, name VARCHAR(20))',
];

test('every engine in the catalogue has a dialect or a written form', () => {
  const forms = CATALOG.filter((e) => dialectOf(e.type).form).map((e) => e.type);
  assert.equal(CATALOG.filter((e) => !dialectOf(e.type).form && !dialectOf(e.type).dialect).length, 0);
  assert.equal(forms.length, 22, 'engines without SQL');
  assert.deepEqual(['mssql', 'azuresql', 'mariadb', 'supabase', 'oracle-atp', 'starburst', 'db2'].map((t) => dialectOf(t).dialect), ['tsql', 'tsql', 'mysql', 'postgresql', 'oracle', 'trino', 'generic']);
  assert.equal(dialectOf('no such engine'), undefined);
});

test('translating to and from every SQL engine works and never shows our own placeholders', () => {
  for (const dialect of new Set(CATALOG.map((e) => dialectOf(e.type).dialect).filter(Boolean))) {
    for (const sql of PLAIN) {
      const there = translate(sql, 'postgresql', dialect);
      if (there.success) assert.doesNotMatch(there.sql, /XQ_|XQA\d/i, `${dialect}: ${sql}`);
      else assert.ok(there.error.length <= 300, `${dialect}: ${there.error}`);
      const back = translate(PLAIN[0], dialect, 'mysql');
      assert.ok(back.success, `${dialect} → mysql: ${back.error}`);
      assert.doesNotMatch(back.sql, /XQ_|XQA\d/i);
    }
    assert.ok(translate(PLAIN[0], 'postgresql', dialect).success, `the plainest query for ${dialect}`);
  }
});

test('Oracle and the warehouses, which are checked here by their words only', () => {
  const q = "SELECT to_char(a, 'YYYY-MM-DD') FROM t WHERE b ILIKE 'x%' LIMIT 3";
  const to = (d, sql = q) => { const r = translate(sql, 'postgresql', d); assert.ok(r.success, r.error); return r.sql; };
  assert.equal(to('oracle'), "SELECT TO_CHAR(a, 'YYYY-MM-DD') FROM t WHERE LOWER(b) LIKE LOWER('x%') FETCH FIRST 3 ROWS ONLY");
  assert.equal(to('bigquery'), "SELECT FORMAT_DATETIME('%Y-%m-%d', CAST(a AS DATETIME)) FROM t WHERE LOWER(b) LIKE LOWER('x%') LIMIT 3");
  assert.equal(to('snowflake', "SELECT a + interval '1 month' FROM t"), 'SELECT DATEADD(MONTH, 1, a) FROM t');
  assert.equal(to('trino', "SELECT string_agg(a, ',' ORDER BY b) FROM t"), "SELECT ARRAY_JOIN(ARRAY_AGG(a ORDER BY b), ',') FROM t");
  assert.equal(to('oracle', 'SELECT 1'), 'SELECT 1 FROM DUAL');
  assert.ok(['oracle', 'bigquery', 'tidb', 'athena'].every(hasRules));
  assert.ok(!['vertica', 'generic', 'teradata'].some(hasRules));
});

test('differences that would go unnoticed are fixed or named', () => {
  const t = (sql, from, to, tables) => translate(sql, from, to, tables);
  assert.equal(t(String.raw`SELECT id FROM t WHERE a LIKE 'x\_%'`, 'mysql', 'mssql').sql, String.raw`SELECT id FROM t WHERE a LIKE 'x\_%' ESCAPE '\'`);
  assert.match(t("SELECT id FROM t WHERE a LIKE '[ab]%'", 'mssql', 'postgresql').sql, /a ~\* '\^\[ab\]'/);
  assert.match(t('SELECT max(a, 10) FROM t', 'sqlite', 'postgresql').sql, /CASE WHEN a IS NOT NULL THEN GREATEST\(a, 10\) END/);
  assert.match(t('SELECT a / b FROM t', 'postgresql', 'mysql', { columns: { a: 'int', b: 'integer' } }).sql, /TRUNCATE\(a \/ b, 0\)/);
  assert.match(t('SELECT a / b FROM t', 'postgresql', 'mysql').notes.join(), /drops the fraction/);
  assert.match(t('SELECT * EXCLUDE (a) FROM t', 'duckdb', 'mysql').notes.join(), /EXCEPT/);
  assert.match(t('SELECT ADD_MONTHS(a, 1) FROM t', 'oracle', 'mysql').notes.join(), /end of the month/);
  assert.match(t(`SELECT ${'('.repeat(600)}1${')'.repeat(600)}`, 'postgresql', 'mysql').error, /too long or too deeply nested/);
});

let server; let base;
before(async () => {
  const app = express().use(express.json({ limit: '10mb' })).use('/q', queryRouter);
  await new Promise((ok) => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}/q/translate`;
});
after(() => server.close());
const post = async (body) => { const r = await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };

test('the route translates, says how far the result was tested, and refuses the rest', async () => {
  const sql = 'SELECT a FROM t LIMIT 2';
  assert.deepEqual(await post({ sql, from: 'postgresql', to: 'mssql' }), { status: 200, success: true, sql: 'SELECT TOP 2 a FROM t', notes: [], hints: [], level: 'ran' });
  assert.equal((await post({ sql, from: 'mysql', to: 'oracle' })).level, 'rules');
  assert.equal((await post({ sql, from: 'mysql', to: 'vertica' })).level, 'syntax');
  assert.equal((await post({ sql, from: 'db2', to: 'firebird' })).level, 'syntax', 'the same general SQL is not the same SQL');
  assert.deepEqual([(await post({ sql, from: 'postgresql', to: 'neon' })).level, (await post({ sql, from: 'postgresql', to: 'neon' })).sql], ['same', sql]);
  assert.match((await post({ sql: 'SELECT a / b FROM t', from: 'postgresql', to: 'mysql', columns: [['a', 'int'], ['b', 'int'], 'junk', [1, 2]] })).sql, /TRUNCATE\(a \/ b, 0\)/);
  assert.equal((await post({ sql, from: 'postgresql', to: 'no such engine' })).status, 400);
  assert.deepEqual((await post({ sql: 'up == 0', from: 'prometheus', to: 'graphite' })).success, false);
  assert.equal((await post({ sql: 'MATCH (t:t) WHERE t.a > 1 RETURN t.a AS a', from: 'neo4j', to: 'mssql' })).sql, 'SELECT t.a FROM t WHERE t.a > 1');
  const mongo = await post({ sql, from: 'mysql', to: 'mongodb', columns: [['a', 'int', 't', 'required']] });
  assert.deepEqual([mongo.success, mongo.sql], [true, 'db.t.aggregate([ { "$limit": 2 }, { "$project": { "_id": 0, "a": 1 } } ])']);
  assert.deepEqual((await post({ sql: 'db.t.find({a: {$gt: 1}}, {_id: 0, a: 1}).limit(2)', from: 'mongodb', to: 'mssql' })).sql, 'SELECT TOP 2 a FROM t WHERE a > 1');
  assert.equal((await post({ sql: 'db.t.find()', from: 'mongodb', to: 'cosmosdb' })).level, 'same');
  assert.equal((await post({ sql: 'db.t.find()', from: 'mongodb', to: 'vertica' })).level, 'syntax');
  const no = await post({ sql: 'db.t.deleteMany({})', from: 'mongodb', to: 'mysql' });
  assert.deepEqual([no.status, no.success, no.error], [200, false, 'Not translated from MongoDB to SQL: deleteMany (only queries that read are translated).']);
  assert.equal((await post({ sql, from: 'postgresql', to: { a: 1 } })).status, 400);
  assert.equal((await post({ sql: ' ', from: 'postgresql', to: 'mysql' })).status, 400);
  assert.equal((await post({ sql: 'x'.repeat(100_001), from: 'postgresql', to: 'mysql' })).status, 413);
  const bad = await post({ sql: 'not sql at all (', from: 'postgresql', to: 'mysql' });
  assert.deepEqual([bad.status, bad.success, typeof bad.error], [200, false, 'string']);
});

test('without SQL on one side the assistant is told both forms, and its reply is read', () => {
  const { system, messages } = buildTranslateMessages({ sql: 'SELECT 1', from: { label: 'PostgreSQL' }, to: { label: 'MongoDB', form: dialectOf('mongodb').form }, schemaText: 't (a int)' });
  assert.match(system, /Source: PostgreSQL SQL\./); assert.match(system, /Target: MongoDB, written as one MongoDB shell-style call/); assert.match(system, /t \(a int\)/);
  assert.match(messages[0].content, /SELECT 1/);
  assert.deepEqual(readTranslation('```js\ndb.t.find({"a": 1})\n```\n- No joins here.\n- Assumed `a` is a number.'), { sql: 'db.t.find({"a": 1})', notes: ['No joins here.', 'Assumed `a` is a number.'] });
  assert.deepEqual(readTranslation('I cannot do that.'), { sql: '', notes: [] });
});
