import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createErrorLog, summarize, MAX_SQL_CHARS, MAX_ERROR_CHARS } from '../src/utils/errorLog.js';

const fail = (log, sql, message, extra = {}) => log.record({ sql, error: new Error(message), ...extra });

test('oldest entries are evicted once the ring is full', () => {
  const log = createErrorLog({ limit: 3 });
  for (let i = 1; i <= 5; i++) fail(log, `SELECT ${i}`, `boom ${i}`);
  const entries = log.entries();
  assert.equal(entries.length, 3);
  assert.deepEqual(entries.map((e) => e.sql), ['SELECT 5', 'SELECT 4', 'SELECT 3']);
});

test('a limit of zero or less still keeps one entry rather than losing the recorded one', () => {
  const log = createErrorLog({ limit: 0 });
  const entry = fail(log, 'SELECT 1', 'boom');
  assert.deepEqual(log.entries(), [entry]);
});

test('consecutive identical failures collapse into one entry with a count', () => {
  const log = createErrorLog();
  for (let i = 0; i < 500; i++) fail(log, 'INSERT INTO t VALUES (1)', 'duplicate key');
  const entries = log.entries();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].count, 500);
});

test('a collapsed run occupies one ring slot, so a failing loop cannot evict other errors', () => {
  const log = createErrorLog({ limit: 2 });
  fail(log, 'SELECT a', 'first');
  for (let i = 0; i < 100; i++) fail(log, 'SELECT b', 'looping');
  assert.deepEqual(log.entries().map((e) => e.sql), ['SELECT b', 'SELECT a']);
});

test('a different error in between starts a new entry instead of collapsing', () => {
  const log = createErrorLog();
  fail(log, 'SELECT a', 'boom');
  fail(log, 'SELECT a', 'something else');
  fail(log, 'SELECT a', 'boom');
  const entries = log.entries();
  assert.equal(entries.length, 3);
  assert.deepEqual(entries.map((e) => e.count), [1, 1, 1]);
});

test('the same error on a different statement does not collapse', () => {
  const log = createErrorLog();
  fail(log, 'SELECT a', 'syntax error');
  fail(log, 'SELECT b', 'syntax error');
  assert.equal(log.entries().length, 2);
});

test('collapsing returns a new object so a memoised consumer sees the count change', () => {
  const log = createErrorLog();
  const first = fail(log, 'SELECT a', 'boom');
  const second = fail(log, 'SELECT a', 'boom');
  assert.notEqual(first, second);
  assert.equal(first.count, 1);
  assert.equal(second.count, 2);
});

test('every entry gets a distinct id', () => {
  const log = createErrorLog();
  fail(log, 'SELECT a', 'boom');
  fail(log, 'SELECT b', 'boom');
  const ids = log.entries().map((e) => e.id);
  assert.equal(new Set(ids).size, 2);
});

test('oversized sql and error text are truncated before they are stored', () => {
  const log = createErrorLog();
  const entry = log.record({ sql: 'x'.repeat(MAX_SQL_CHARS * 3), error: 'y'.repeat(MAX_ERROR_CHARS * 3) });
  assert.equal(entry.sql.length, MAX_SQL_CHARS + 1); // + the ellipsis marker
  assert.equal(entry.error.length, MAX_ERROR_CHARS + 1);
  assert.ok(entry.sql.endsWith('…'));
});

test('a string error, an Error and a driver object are all recorded the same way', () => {
  const log = createErrorLog();
  log.record({ sql: 'a', error: 'plain string' });
  log.record({ sql: 'b', error: new Error('an Error') });
  log.record({ sql: 'c', error: { message: 'driver said no', code: '23505' } });
  assert.deepEqual(log.entries().map((e) => e.error), ['driver said no', 'an Error', 'plain string']);
  assert.equal(log.entries()[0].code, '23505');
});

test('subscribers are notified after a record, a collapse and a clear', () => {
  const log = createErrorLog();
  let calls = 0;
  log.subscribe(() => { calls++; });
  fail(log, 'SELECT a', 'boom');
  assert.equal(calls, 1);
  fail(log, 'SELECT a', 'boom');       // collapses, but the count changed
  assert.equal(calls, 2);
  log.clear();
  assert.equal(calls, 3);
});

test('subscribers see the new entry when they are called, not the previous state', () => {
  const log = createErrorLog();
  let seen = null;
  log.subscribe(() => { seen = log.entries(); });
  fail(log, 'SELECT a', 'boom');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].sql, 'SELECT a');
});

test('unsubscribing stops further notifications without affecting other subscribers', () => {
  const log = createErrorLog();
  let a = 0;
  let b = 0;
  const off = log.subscribe(() => { a++; });
  log.subscribe(() => { b++; });
  off();
  fail(log, 'SELECT a', 'boom');
  assert.equal(a, 0);
  assert.equal(b, 1);
});

test('clear empties the log', () => {
  const log = createErrorLog();
  fail(log, 'SELECT a', 'boom');
  fail(log, 'SELECT b', 'boom');
  log.clear();
  assert.deepEqual(log.entries(), []);
});

test('clear resets the duplicate collapsing, so the next failure is a fresh entry', () => {
  const log = createErrorLog();
  fail(log, 'SELECT a', 'boom');
  log.clear();
  const entry = fail(log, 'SELECT a', 'boom');
  assert.equal(entry.count, 1);
});

test('entries() hands back a copy, so a caller cannot corrupt the ring', () => {
  const log = createErrorLog();
  fail(log, 'SELECT a', 'boom');
  log.entries().push({ id: 'fake' });
  assert.equal(log.entries().length, 1);
});

test('summarize counts collapsed repeats, not visible rows', () => {
  const log = createErrorLog();
  for (let i = 0; i < 500; i++) log.record({ sql: 'INSERT INTO t VALUES (1)', error: { message: 'dup', code: '23505' } });
  log.record({ sql: 'SELECT bad', error: { message: 'syntax', code: '42601' } });
  const s = summarize(log.entries());
  assert.equal(s.total, 501);
  assert.deepEqual(s.byCode, { '23505': 500, '42601': 1 });
  assert.equal(s.distinctStatements, 2);
});

test('summarize buckets errors with no code under "unknown" and dedupes statements', () => {
  const log = createErrorLog();
  fail(log, 'SELECT a', 'boom');
  fail(log, 'SELECT a', 'different boom');
  const s = summarize(log.entries());
  assert.deepEqual(s.byCode, { unknown: 2 });
  assert.equal(s.distinctStatements, 1);
});

test('summarize of an empty log is zeroed, not undefined', () => {
  assert.deepEqual(summarize([]), { total: 0, byCode: {}, distinctStatements: 0 });
  assert.deepEqual(summarize(), { total: 0, byCode: {}, distinctStatements: 0 });
});
