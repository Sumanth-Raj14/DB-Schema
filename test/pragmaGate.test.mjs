import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readOnlyStatement, readOnlyPragma } from '../server/writeGate.js';

// PRAGMA is not a read verb — most of it sets session state — but refusing all
// of it meant "is this database corrupt?" required the server in WRITE mode,
// which is backwards. The allow-list is names, not shape, because the shape
// rule would be wrong in the most dangerous direction.

const allowed = (sql) => readOnlyStatement(sql).ok;

test('the named diagnostics and counters are reads', () => {
  for (const sql of [
    'PRAGMA integrity_check',
    'PRAGMA quick_check',
    'PRAGMA foreign_key_check',
    'PRAGMA page_count',
    'PRAGMA freelist_count',
    'PRAGMA page_size',
  ]) assert.equal(allowed(sql), true, sql);
});

test('schema-qualified and argument forms still read', () => {
  assert.equal(allowed('PRAGMA main.integrity_check'), true);
  assert.equal(allowed('PRAGMA quick_check(4)'), true);
  assert.equal(allowed('  pragma   integrity_check  ;  '), true, 'case and spacing do not matter');
});

test('PRAGMAs that WRITE are refused even in no-argument form', () => {
  // The whole reason this is an allow-list: these look exactly like queries.
  // PRAGMA optimize runs ANALYZE; wal_checkpoint and incremental_vacuum write
  // the database file. A "no equals sign means it is a read" rule lets all
  // three through.
  for (const sql of [
    'PRAGMA optimize',
    'PRAGMA wal_checkpoint',
    'PRAGMA wal_checkpoint(TRUNCATE)',
    'PRAGMA incremental_vacuum',
    'PRAGMA shrink_memory',
    'PRAGMA secure_delete',
  ]) assert.equal(allowed(sql), false, sql);
});

test('any assignment form is refused', () => {
  for (const sql of [
    'PRAGMA journal_mode = WAL',
    'PRAGMA query_only=0',
    'PRAGMA integrity_check = 1',
    'PRAGMA main.journal_mode=DELETE',
  ]) assert.equal(allowed(sql), false, sql);
});

test('a diagnostic cannot smuggle a second statement', () => {
  assert.equal(allowed('PRAGMA integrity_check; DROP TABLE orders'), false);
  assert.equal(allowed('PRAGMA integrity_check;DELETE FROM orders'), false);
});

test('trailing text after the pragma does not parse as a pragma', () => {
  assert.equal(readOnlyPragma('PRAGMA integrity_check DROP TABLE t'), false);
  assert.equal(readOnlyPragma('PRAGMA integrity_check--x'), false);
  assert.equal(readOnlyPragma('NOT A PRAGMA'), false);
  assert.equal(readOnlyPragma(''), false);
});

test('an unknown pragma is refused, not guessed at', () => {
  assert.equal(allowed('PRAGMA some_future_pragma'), false);
  assert.equal(allowed('PRAGMA table_info(orders)'), false, 'not on the list yet — refuse rather than assume');
});

test('the rest of the read-only gate is unchanged', () => {
  assert.equal(allowed('SELECT 1'), true);
  assert.equal(allowed('DELETE FROM orders'), false);
  assert.equal(allowed('UPDATE orders SET a=1'), false);
  assert.equal(allowed('SELECT 1; SELECT 2'), false, 'one statement at a time');
});
