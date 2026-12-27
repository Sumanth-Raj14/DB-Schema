// SQL inspections. These catch mistakes that are still VALID SQL, so nothing
// else in the stack will complain about them — which is exactly why they need
// catching. The masking tests matter most: a check that fires on a keyword
// inside a comment or a string is worse than no check, because people learn to
// ignore it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  inspectSql, maskLiterals, splitStatements, tableRefs, nearest, editDistance,
  applyFix, summarize,
} from '../src/utils/sqlInspect.js';

const ids = (sql, opts) => inspectSql(sql, opts).map((f) => f.id);

test('UPDATE without WHERE is an error', () => {
  const f = inspectSql('UPDATE customers SET active = 0');
  assert.equal(f[0].id, 'no-where');
  assert.equal(f[0].severity, 'error');
});

test('DELETE without WHERE is an error, WITH one is fine', () => {
  assert.ok(ids('DELETE FROM orders').includes('no-where'));
  assert.ok(!ids('DELETE FROM orders WHERE id = 1').includes('no-where'));
});

test('the no-WHERE quick-fix makes the intent explicit', () => {
  const f = inspectSql('UPDATE t SET a = 1')[0];
  const fixed = applyFix('UPDATE t SET a = 1', f);
  assert.match(fixed, /WHERE 1=1/);
  assert.ok(!ids(fixed).includes('no-where'), 'the fixed statement must not re-report');
});

test('a WHERE inside a COMMENT does not count as a WHERE', () => {
  // This is the failure mode that makes linters untrustworthy.
  const f = ids('UPDATE t SET a = 1 -- where id = 5');
  assert.ok(f.includes('no-where'), 'a commented-out WHERE is not a WHERE');
});

test('a keyword inside a STRING is not a keyword', () => {
  const f = ids("SELECT * FROM t WHERE note = 'please update where needed'");
  assert.ok(!f.includes('no-where'));
});

test('maskLiterals blanks comments and strings but preserves length', () => {
  const sql = "SELECT 'abc' -- note\nFROM t";
  const masked = maskLiterals(sql);
  assert.equal(masked.length, sql.length, 'offsets must stay valid');
  assert.ok(!masked.includes('abc'));
  assert.ok(!masked.includes('note'));
  assert.ok(masked.includes('SELECT'));
  assert.ok(masked.includes('FROM'));
  assert.equal(masked.split('\n').length, 2, 'newlines must survive so line numbers hold');
});

test('maskLiterals handles an escaped quote inside a literal', () => {
  const masked = maskLiterals("SELECT 'it''s here' , x");
  assert.ok(!masked.includes('here'), 'the literal did not end early');
  assert.ok(masked.includes(', x'), 'the code after the literal survived');
});

test('maskLiterals survives an unterminated string without hanging', () => {
  const masked = maskLiterals("SELECT 'oops");
  assert.equal(masked.length, "SELECT 'oops".length);
});

test('= NULL is flagged as an error and fixed to IS NULL', () => {
  const f = inspectSql('SELECT * FROM t WHERE deleted_at = NULL');
  const nullFinding = f.find((x) => x.id === 'equals-null');
  assert.ok(nullFinding);
  assert.equal(nullFinding.severity, 'error');
  const fixed = applyFix('SELECT * FROM t WHERE deleted_at = NULL', nullFinding);
  assert.match(fixed, /IS NULL/i);
  assert.ok(!ids(fixed).includes('equals-null'));
});

test('<> NULL becomes IS NOT NULL, not IS NULL', () => {
  const sql = 'SELECT * FROM t WHERE x <> NULL';
  const f = inspectSql(sql).find((x) => x.id === 'equals-null');
  assert.match(applyFix(sql, f), /IS NOT NULL/i);
});

test('an accidental cross join is flagged', () => {
  assert.ok(ids('SELECT * FROM a, b').includes('cross-join'));
  assert.ok(!ids('SELECT * FROM a, b WHERE a.id = b.a_id').includes('cross-join'),
    'a join condition means it is deliberate');
  assert.ok(!ids('SELECT * FROM a JOIN b ON a.id = b.a_id').includes('cross-join'));
});

test('SELECT * is info, not a warning', () => {
  const f = inspectSql('SELECT * FROM t WHERE id = 1').find((x) => x.id === 'select-star');
  assert.equal(f.severity, 'info', 'it is fine while exploring — nagging would train people to ignore it');
});

test('ORDER BY without LIMIT is flagged and fixable', () => {
  const sql = 'SELECT id FROM t ORDER BY id';
  const f = inspectSql(sql).find((x) => x.id === 'order-without-limit');
  assert.ok(f);
  assert.match(applyFix(sql, f), /LIMIT 100/);
  assert.ok(!ids('SELECT id FROM t ORDER BY id LIMIT 10').includes('order-without-limit'));
});

test('a leading-wildcard LIKE is flagged', () => {
  assert.ok(ids("SELECT * FROM t WHERE name LIKE '%smith'").includes('leading-wildcard'));
  assert.ok(!ids("SELECT * FROM t WHERE name LIKE 'smith%'").includes('leading-wildcard'),
    'a trailing wildcard can still use an index');
});

test('DROP and TRUNCATE are called out', () => {
  assert.ok(ids('DROP TABLE customers').includes('drop-object'));
  assert.ok(ids('TRUNCATE TABLE customers').includes('truncate'));
});

test('statements are split and reported separately', () => {
  const f = inspectSql('DELETE FROM a;\nUPDATE b SET x = 1');
  assert.equal(f.filter((x) => x.id === 'no-where').length, 2);
  assert.notEqual(f[0].line, f[1].line, 'each should report on its own line');
});

test('a semicolon inside a string does not split a statement', () => {
  const parts = splitStatements("SELECT 'a;b' FROM t");
  assert.equal(parts.length, 1);
});

test('line numbers point at the right line', () => {
  const sql = 'SELECT 1;\n\n\nDELETE FROM t';
  const f = inspectSql(sql).find((x) => x.id === 'no-where');
  assert.equal(f.line, 4);
});

test('tableRefs finds names after FROM / JOIN / UPDATE / INTO', () => {
  const refs = tableRefs('SELECT * FROM orders JOIN customers ON x INSERT INTO logs UPDATE stock');
  const names = refs.map((r) => r.name);
  for (const n of ['orders', 'customers', 'logs', 'stock']) assert.ok(names.includes(n), `missed ${n}`);
});

test('tableRefs takes the table half of schema.table', () => {
  const refs = tableRefs('SELECT * FROM shop.orders');
  assert.equal(refs[0].name, 'orders');
  assert.equal(refs[0].qualified, true);
});

test('an unknown table is flagged, and a near miss is suggested', () => {
  const model = { tables: [{ name: 'customers', columns: [{ name: 'id' }] }] };
  const f = inspectSql('SELECT * FROM customer', { model });
  const unknown = f.find((x) => x.id === 'unknown-table');
  assert.ok(unknown, 'should flag the typo');
  assert.match(unknown.why, /customers/);
  assert.equal(applyFix('SELECT * FROM customer', unknown), 'SELECT * FROM customers');
});

test('a known table is not flagged, and case does not matter', () => {
  const model = { tables: [{ name: 'Customers', columns: [] }] };
  assert.ok(!ids('SELECT * FROM customers', { model }).includes('unknown-table'));
});

test('without a model, no schema-aware checks run at all', () => {
  // Better silent than wrong: with no schema, every table looks unknown.
  assert.ok(!ids('SELECT * FROM anything_at_all').includes('unknown-table'));
});

test('a wildly wrong name gets no bogus suggestion', () => {
  assert.equal(nearest('zzzzzzzz', ['customers', 'orders']), null);
  assert.equal(nearest('custmers', ['customers', 'orders']), 'customers');
});

test('editDistance is symmetric and zero for equal strings', () => {
  assert.equal(editDistance('abc', 'abc'), 0);
  assert.equal(editDistance('abc', 'abd'), 1);
  assert.equal(editDistance('kitten', 'sitting'), editDistance('sitting', 'kitten'));
});

test('findings are ordered worst-first', () => {
  const f = inspectSql('SELECT * FROM a, b; DELETE FROM c');
  assert.equal(f[0].severity, 'error', 'the data-losing one must be first');
});

test('summarize counts by severity', () => {
  const s = summarize(inspectSql('DELETE FROM a; SELECT * FROM b'));
  assert.equal(s.error, 1);
  assert.ok(s.info >= 1);
});

test('empty or whitespace input produces nothing', () => {
  assert.deepEqual(inspectSql(''), []);
  assert.deepEqual(inspectSql('   \n  '), []);
  assert.deepEqual(inspectSql(null), []);
});

test('every finding carries enough to render it', () => {
  for (const f of inspectSql('UPDATE t SET a=1; SELECT * FROM x, y')) {
    assert.ok(f.id && f.severity && f.message, 'missing core fields');
    assert.ok(f.why?.length > 20, `${f.id} should explain WHY, not just what`);
    assert.equal(typeof f.line, 'number');
    assert.equal(typeof f.offset, 'number');
  }
});
