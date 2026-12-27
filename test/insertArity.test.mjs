import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectSql, splitTopLevel, readGroup } from '../src/utils/sqlInspect.js';

// B27. The engine rejects a mismatched INSERT, but only after a round trip and
// with a message naming a position rather than the two counts.
//
// The risk here is a FALSE warning. The inspector panel is only useful while
// people trust it, so every "correct SQL is not flagged" case below matters
// more than the positive ones.

const arity = (sql) => inspectSql(sql).filter((f) => f.id === 'insert-arity').map((f) => f.message);

test('a mismatch is reported with both counts', () => {
  assert.deepEqual(arity('INSERT INTO t (a,b,c) VALUES (1,2)'), ['INSERT lists 3 columns but 2 values.']);
  assert.deepEqual(arity('INSERT INTO t (a) VALUES (1,2)'), ['INSERT lists 1 column but 2 values.']);
});

test('a matching INSERT is never flagged', () => {
  for (const sql of [
    'INSERT INTO t (a,b) VALUES (1,2)',
    'INSERT INTO sch.t (a, b, c) VALUES (1, 2, 3)',
    'insert into t (a) values (1)',
  ]) assert.deepEqual(arity(sql), [], sql);
});

test('a comma inside a string literal is not a separator', () => {
  // The literal is masked to blanks before counting, so an empty-looking part
  // is still a value. Dropping it reported "2 columns but 1 value" on correct SQL.
  assert.deepEqual(arity("INSERT INTO t (a,b) VALUES ('x,y',2)"), []);
  assert.deepEqual(arity("INSERT INTO t (a,b,c) VALUES ('x,y','p,q',3)"), []);
});

test('a comma inside a function call is not a separator', () => {
  assert.deepEqual(arity('INSERT INTO t (a,b) VALUES (COALESCE(1,2), 3)'), []);
  assert.deepEqual(arity('INSERT INTO t (a,b) VALUES (GREATEST(1,2,3), CONCAT(4,5))'), []);
  assert.deepEqual(arity('INSERT INTO t (a,b,c) VALUES (COALESCE(1,2), 3)'),
    ['INSERT lists 3 columns but 2 values.']);
});

test('forms with no VALUES list are left alone', () => {
  for (const sql of [
    'INSERT INTO t SELECT * FROM u',
    'INSERT INTO t (a,b) SELECT x, y FROM u',
    'INSERT INTO t DEFAULT VALUES',
  ]) assert.deepEqual(arity(sql), [], sql);
});

test('a commented-out INSERT is not inspected', () => {
  assert.deepEqual(arity('-- INSERT INTO t (a,b,c) VALUES (1,2)'), []);
});

test('it is an error, so it stops the Run button like the other destructive checks', async () => {
  const [finding] = inspectSql('INSERT INTO t (a,b,c) VALUES (1,2)').filter((f) => f.id === 'insert-arity');
  assert.equal(finding.severity, 'error');
  // ...but it is NOT destructive, so it must not add a confirmation dialog.
  const { destructiveRisks } = await import('../src/utils/sqlInspect.js');
  assert.deepEqual(destructiveRisks('INSERT INTO t (a,b,c) VALUES (1,2)'), []);
});

/* ── the helpers, directly ─────────────────────────────────────────────────── */

test('splitTopLevel ignores commas nested in parentheses', () => {
  assert.deepEqual(splitTopLevel('a, b, c'), ['a', 'b', 'c']);
  assert.deepEqual(splitTopLevel('f(1,2), g(3)'), ['f(1,2)', 'g(3)']);
  assert.deepEqual(splitTopLevel(''), []);
  assert.deepEqual(splitTopLevel('   '), []);
});

test('splitTopLevel keeps an empty part, because a masked literal is still a value', () => {
  assert.deepEqual(splitTopLevel('   , 2'), ['', '2']);
  assert.equal(splitTopLevel('   , 2').length, 2);
});

test('readGroup returns a balanced group', () => {
  assert.equal(readGroup('(a, b)', 0), 'a, b');
  assert.equal(readGroup('x (a, f(b, c)) y', 2), 'a, f(b, c)');
  assert.equal(readGroup('no paren here', 0), '');
  assert.equal(readGroup('(unterminated', 0), 'unterminated');
});
