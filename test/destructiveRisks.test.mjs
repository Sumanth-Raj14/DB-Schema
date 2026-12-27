import { test } from 'node:test';
import assert from 'node:assert/strict';
import { destructiveRisks, describeRisks, DESTRUCTIVE_IDS, inspectSql } from '../src/utils/sqlInspect.js';

// The inspections existed and were advisory: the panel said "DELETE with no
// WHERE" while the statement ran anyway. These pin what now stops the Run
// button — and, just as importantly, what must never stop it.

const ids = (sql) => destructiveRisks(sql).map((f) => f.id);

test('an UPDATE or DELETE with no WHERE is caught', () => {
  assert.deepEqual(ids('DELETE FROM orders'), ['no-where']);
  assert.deepEqual(ids('UPDATE orders SET paid = true'), ['no-where']);
  assert.deepEqual(ids('delete from orders'), ['no-where'], 'keywords are case-insensitive');
});

test('the same statement with a WHERE is not', () => {
  assert.deepEqual(ids('DELETE FROM orders WHERE id = 1'), []);
  assert.deepEqual(ids('UPDATE orders SET paid = true WHERE id = 1'), []);
  assert.deepEqual(ids('DELETE FROM orders WHERE 1=1'), [], 'an explicit "yes, every row" is allowed through');
});

test('DROP and TRUNCATE are caught', () => {
  assert.deepEqual(ids('DROP TABLE orders'), ['drop-object']);
  assert.deepEqual(ids('DROP DATABASE shop'), ['drop-object']);
  assert.deepEqual(ids('TRUNCATE orders'), ['truncate']);
});

test('every statement in a script is reported, not just the first', () => {
  assert.deepEqual(
    ids('SELECT 1; DELETE FROM a; SELECT 2; TRUNCATE b;'),
    ['no-where', 'truncate'],
  );
});

test('style inspections never interrupt a run', () => {
  // A confirmation shown on every run is a confirmation nobody reads, so these
  // stay in the panel and out of the Run path.
  for (const sql of [
    'SELECT * FROM orders',
    "SELECT a FROM t WHERE name LIKE '%x'",
    'SELECT a FROM t ORDER BY a',
    'SELECT a FROM t WHERE x = NULL',
    'SELECT a FROM t, u',
  ]) {
    assert.deepEqual(destructiveRisks(sql), [], sql);
    assert.ok(inspectSql(sql).length > 0, `${sql} should still be inspected`);
  }
});

test('a risk inside a comment or a string is not a risk', () => {
  // The whole reason inspectSql masks literals; if this regresses, every script
  // with a "-- delete from x" note in it starts prompting.
  assert.deepEqual(ids('-- DELETE FROM orders\nSELECT 1'), []);
  assert.deepEqual(ids('/* TRUNCATE orders */ SELECT 1'), []);
  assert.deepEqual(ids("SELECT 'DROP TABLE orders' AS note"), []);
});

test('empty and whitespace input never prompts', () => {
  for (const sql of ['', '   ', '\n\n', null, undefined]) {
    assert.deepEqual(destructiveRisks(sql), []);
  }
});

test('the destructive set is exactly these three', () => {
  // Widening this silently is how the confirmation becomes noise.
  assert.deepEqual([...DESTRUCTIVE_IDS].sort(), ['drop-object', 'no-where', 'truncate']);
});

test('describeRisks names the statement, not just the rule', () => {
  const text = describeRisks(destructiveRisks('DELETE FROM customer_orders'));
  assert.match(text, /no WHERE/i);
  assert.match(text, /customer_orders/, 'the user must see WHICH statement');
  assert.deepEqual(describeRisks([]), '');
  assert.deepEqual(describeRisks(null), '');
});
