// The write switch, and the read-only statement check used where the engine
// cannot enforce read-only by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writesAllowed, readOnlyRefusal, readOnlyStatement, statementCount, sessionSafe } from '../server/writeGate.js';

test('writes are allowed only when ALLOW_DB_WRITES is exactly "1"', () => {
  assert.equal(writesAllowed({}), false);
  assert.equal(writesAllowed({ ALLOW_DB_WRITES: '1' }), true);
  for (const v of ['0', 'true', 'yes', '', ' 1']) assert.equal(writesAllowed({ ALLOW_DB_WRITES: v }), false, v);
});

test('the refusal carries a code the UI can recognise', () => {
  const r = readOnlyRefusal('This statement');
  assert.equal(r.success, false);
  assert.equal(r.code, 'READ_ONLY');
  assert.match(r.error, /ALLOW_DB_WRITES=1/);
});

test('plain reads pass', () => {
  for (const sql of [
    'SELECT 1', 'select * from t where a = 1;', 'WITH x AS (SELECT 1) SELECT * FROM x',
    'SHOW TABLES', 'DESCRIBE t', 'EXPLAIN SELECT 1', 'VALUES (1)',
    "SELECT replace(name, 'a', 'b') FROM t",      // an everyday function, not a write
    "SELECT 'DROP TABLE t' AS note",                // a keyword inside a literal is data
    'SELECT 1 -- DELETE FROM t',                    // …and inside a comment
    'SELECT updated_at, deleted FROM t',            // word boundaries: column names are fine
  ]) {
    assert.equal(readOnlyStatement(sql).ok, true, sql);
  }
});

test('writes and write-shaped statements are refused', () => {
  for (const sql of [
    'INSERT INTO t VALUES (1)', 'UPDATE t SET a = 1', 'DELETE FROM t', 'DROP TABLE t',
    'CREATE TABLE t (a int)', 'TRUNCATE t', 'MERGE INTO t USING s ON 1=1 WHEN MATCHED THEN DELETE',
    'COPY INTO t FROM @stage', 'PUT file://x @stage', 'UNDROP TABLE t', 'OPTIMIZE t', 'CALL p()',
    'SELECT * INTO new_t FROM t',
    'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d',
  ]) {
    assert.equal(readOnlyStatement(sql).ok, false, sql);
  }
});

test('more than one statement is refused even when each would be a read', () => {
  const r = readOnlyStatement('SELECT 1; SELECT 2');
  assert.equal(r.ok, false);
  assert.match(r.reason, /one statement/);
  assert.equal(readOnlyStatement('SELECT 1;').ok, true, 'a trailing semicolon is still one statement');
});

test('an empty script is refused rather than treated as harmless', () => {
  assert.equal(readOnlyStatement('').ok, false);
  assert.equal(readOnlyStatement('  -- nothing\n').ok, false);
});

test('statementCount ignores separators inside literals and comments', () => {
  assert.equal(statementCount('SELECT 1'), 1);
  assert.equal(statementCount("SELECT ';' AS a"), 1);
  assert.equal(statementCount('SELECT 1 /* ; */'), 1);
  assert.equal(statementCount('SELECT 1; SELECT 2'), 2);
  assert.equal(statementCount('SELECT 1;;'), 1);
});

/* ── the second round: what the adversarial review found ───────────────── */

test('transaction control and session settings are refused in a read-only context', () => {
  // The review's central finding: a read-only TRANSACTION stops protecting
  // anything the moment the script commits it, because the next statement runs
  // in a fresh, writable one.
  for (const sql of [
    'COMMIT', 'commit;', 'END', 'ROLLBACK', 'BEGIN', 'START TRANSACTION',
    'SAVEPOINT s1', 'RELEASE SAVEPOINT s1', 'ABORT', 'DISCARD ALL', 'RESET ALL',
    'SET default_transaction_read_only = off', 'SET SESSION TRANSACTION READ WRITE',
    'USE other_db', 'GRANT SELECT ON t TO u', 'LOCK TABLE t',
  ]) {
    assert.equal(sessionSafe(sql).ok, false, sql);
  }
});

test('a plain read, and the export\'s own isolation level, stay allowed', () => {
  assert.equal(sessionSafe('SELECT 1').ok, true);
  assert.equal(sessionSafe('SELECT * FROM t WHERE v = 1').ok, true);
  // exportStream sets this INSIDE its own READ ONLY transaction.
  assert.equal(sessionSafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ').ok, true);
  // …but it may not make that transaction writable.
  assert.equal(sessionSafe('SET TRANSACTION READ WRITE').ok, false);
});

test('PRAGMA is not a read: it changes SQLite session state', () => {
  assert.equal(readOnlyStatement('PRAGMA journal_mode = WAL').ok, false);
  assert.equal(readOnlyStatement('PRAGMA query_only = 0').ok, false);
});

test('a write is caught after ANY read verb, not only SELECT and WITH', () => {
  // T-SQL needs no separator between statements, so statementCount sees one.
  assert.equal(readOnlyStatement('SELECT 1 DELETE FROM t').ok, false);
  assert.equal(readOnlyStatement('SHOW TABLES DROP TABLE t').ok, false);
  assert.equal(readOnlyStatement('EXPLAIN UPDATE t SET v = 1').ok, false);
});

test('text this checker cannot read exactly is refused, not guessed at', () => {
  // A dollar-quoted body has its own quoting rules; guessing wrong means a write.
  assert.equal(readOnlyStatement("SELECT $$ ; DELETE FROM t ; $$").ok, false);
  assert.equal(readOnlyStatement('SELECT $tag$ x $tag$').ok, false);
});

test('better literal masking must not loosen the dollar-quote refusal', () => {
  // Regression guard. maskLiterals learned about dollar-quoting so that a
  // PL/pgSQL body stops being split into fragments. That blanked the "$$" out
  // of the masked string, and this refusal — which read the masked string —
  // silently stopped firing. It reads the raw statement text now.
  for (const sql of [
    'SELECT $$ ; DELETE FROM t ; $$',
    'SELECT $tag$ x $tag$',
    'CREATE FUNCTION f() AS $$ BEGIN DELETE FROM t; END $$ LANGUAGE plpgsql',
    '  select  $$a$$  ',
  ]) {
    assert.equal(readOnlyStatement(sql).ok, false, sql);
  }
  // A positional parameter is not a dollar quote and must still be allowed.
  assert.equal(readOnlyStatement('SELECT * FROM t WHERE a = $1').ok, true);
});
