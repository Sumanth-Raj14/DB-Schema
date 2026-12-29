// The read-only check told which engine it is reading for. A known engine's
// lexing replaces the every-quirk second reading, which removes refusals of
// ordinary reads (SQL Server's backslash paths) — but a profile that switched
// off a quirk its engine HAS would approve a write, so every misreading the
// quirk causes is re-run under each engine that has it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readOnlyStatement, LEXING } from '../src/utils/readOnlySql.js';

const ok = (sql, kind) => readOnlyStatement(sql, { kind }).ok;

/* ── reads that only the every-quirk reading refused ───────────────────── */

const TSQL_BACKSLASH = [
  "SELECT REPLACE(path, '\\', '/') FROM files",
  "SELECT * FROM files WHERE name LIKE 'a\\_%' ESCAPE '\\'",
  "SELECT 'C:\\Temp\\' AS dir",
];

test('a query in brackets is judged by the word inside them', () => {
  for (const kind of ['mssql', 'mysql', 'duckdb', undefined]) {
    for (const sql of ['(SELECT 1) UNION ALL (SELECT 2)', ' ( (SELECT 1) )', '(WITH a AS (SELECT 1) SELECT * FROM a)']) assert.equal(ok(sql, kind), true, sql);
    for (const sql of ['(DELETE FROM t)', '(SELECT 1); DELETE FROM t', '(SELECT 1) DELETE FROM t', '(WITH a AS (DELETE FROM t RETURNING *) SELECT * FROM a)', '(SELECT * INTO b FROM t)', '((', '(PRAGMA user_version = 3)', '(DROP TABLE t)']) assert.equal(ok(sql, kind), false, sql);
  }
});

test('SQL Server and SQLite read backslash literals as the plain characters they are', () => {
  for (const sql of TSQL_BACKSLASH) {
    assert.equal(ok(sql, 'mssql'), true, sql);
    assert.equal(ok(sql, 'sqlite'), true, sql);
    assert.equal(ok(sql, 'oracle'), true, sql);
    assert.equal(ok(sql), false, `unknown engine stays strict: ${sql}`);
  }
});

test('a closing bracket inside a string is not an identifier on engines without [names]', () => {
  const sql = "SELECT ARRAY['x]'] AS a";
  assert.equal(ok(sql, 'postgres'), true);
  assert.equal(ok(sql, 'duckdb'), true);
  assert.equal(ok(sql, 'mssql'), false, 'SQL Server does read [ as a name');
  assert.equal(ok(sql), false);
});

test('SHOW CREATE prints a definition and is a read', () => {
  assert.equal(ok('SHOW CREATE TABLE orders', 'mysql'), true);
  assert.equal(ok('SHOW CREATE VIEW v'), true);
  assert.equal(ok('SHOW CREATE TABLE orders; DROP TABLE orders', 'mysql'), false);
  assert.equal(ok('SHOW TABLES CREATE TABLE x (a int)', 'mysql'), false, 'only a leading SHOW CREATE is exempt');
});

/* ── every engine still refuses the misreadings its own lexing causes ──── */

const MISREAD = {
  backslash: "SELECT '\\'' DELETE FROM t --'",
  eString: "SELECT E'\\''; DELETE FROM t; SELECT 1 --'",
  brackets: "SELECT 1 AS [a'] DELETE FROM t SELECT [']",
  nest: "SELECT 1 /* /* */ ' */ DELETE FROM t --'",
  hash: "SELECT 1 #'\n; DELETE FROM t; SELECT 1 #'",
  // MySQL: --x is minus minus x, so the statement goes on past it.
  dashSpace: 'SELECT 1 --x ; DELETE FROM t',
};
const HAS = {
  backslash: (l) => l.backslash === 'all',
  eString: (l) => l.backslash !== 'none',
  brackets: (l) => l.brackets,
  nest: (l) => l.nest,
  hash: (l) => l.hash,
  dashSpace: (l) => l.dashSpace,
};

for (const [quirk, sql] of Object.entries(MISREAD)) {
  test(`refused on every engine with the ${quirk} quirk, and when the engine is unknown`, () => {
    assert.equal(ok(sql), false, 'unknown engine');
    assert.equal(ok(sql, 'odbc'), false, 'ODBC: engine unknown');
    for (const [kind, lex] of Object.entries(LEXING)) {
      if (HAS[quirk](lex)) assert.equal(ok(sql, kind), false, `${kind}: ${sql}`);
    }
  });
}

test('the profiles switch a quirk off only for engines that lack it', () => {
  // Guards the table itself: each line is a fact about the engine.
  assert.equal(LEXING.mysql.backslash, 'all', 'MySQL escapes unless NO_BACKSLASH_ESCAPES, a server setting');
  assert.equal(LEXING.postgres.backslash, 'all', 'standard_conforming_strings=off is a server setting');
  assert.equal(LEXING.mysql.hash && LEXING.mysql.dashSpace, true);
  assert.equal(LEXING.mssql.brackets && LEXING.mssql.nest && LEXING.sqlite.brackets, true);
  assert.equal(LEXING.duckdb.nest && LEXING.postgres.nest, true);
});

test('an E-string escape is recognised only where E is its own token', () => {
  // DuckDB: E'\'' is one quote character, so the DELETE is live code.
  assert.equal(ok("SELECT E'\\'' ; DELETE FROM t --'", 'duckdb'), false);
  // date'…' is a typed literal, not an E-string: the backslash is plain.
  assert.equal(ok("SELECT date'2020-01-01', 'C:\\' AS d", 'duckdb'), true);
});

/* ── built-ins that change the server, and names that only look like them ─ */

test('server-changing built-ins are refused', () => {
  for (const sql of [
    'SELECT pg_reload_conf()', 'SELECT pg_rotate_logfile()', 'SELECT pg_switch_wal()',
    "SELECT pg_notify('jobs', 'go')", 'SELECT pg_stat_reset()', "SELECT pg_stat_reset_shared('bgwriter')",
    'SELECT pg_stat_statements_reset()', "SELECT pg_create_restore_point('x')",
    "SELECT pg_drop_replication_slot('s')", "SELECT pg_create_logical_replication_slot('s', 'p')",
    "SELECT SYSTEM$CANCEL_QUERY('01a')", 'SELECT SYSTEM$ABORT_SESSION(42)', "SELECT SYSTEM$PIPE_FORCE_RESUME('p')",
    'SELECT dbms_sql.open_cursor FROM dual',
    "SELECT * FROM dblink('host=x', 'select 1') AS t(a int)", "SELECT dblink_exec ('x', 'y')",
    'SELECT "dblink_exec"(1)',
  ]) {
    assert.equal(ok(sql), false, sql);
  }
});

test('reads that share a prefix with those built-ins are not refused', () => {
  for (const sql of [
    'SELECT dblink_host, dblinks FROM servers',
    'SELECT pg_stat_get_db_stat_reset_time(1)',
    "SELECT SYSTEM$CLUSTERING_INFORMATION('orders')",
    'SELECT nextval_due FROM schedule',
  ]) {
    assert.equal(ok(sql), true, sql);
  }
});

test("Oracle q-quoting is refused: neither reading knows where q'[ … ]' ends", () => {
  assert.equal(ok("SELECT q'[it's]' FROM dual", 'oracle'), false);
  assert.equal(ok("SELECT nq'{x}' FROM dual"), false);
  assert.equal(ok("SELECT * FROM t WHERE seq = 'a'", 'oracle'), true, 'a name ending in q is not q-quoting');
  for (const kind of ['oracle', 'postgres', 'mysql', undefined]) {
    assert.equal(ok("SELECT q'[a]' || 'b' FROM dual", kind), false);
    assert.equal(ok("SELECT 'Q', Nq'!a!' FROM dual", kind), false, 'one after a harmless text');
    assert.equal(ok("SELECT 'a\\', q'[b]' FROM dual", kind), false, 'one after a text the readings disagree on');
  }
});

test('TRUNCATE() cuts off decimals; TRUNCATE empties a table', () => {
  for (const sql of ['SELECT TRUNCATE(speed, 0) FROM t', 'SELECT truncate (a / b, 2) AS x FROM t']) assert.equal(ok(sql, 'mysql'), true, sql);
  for (const sql of ['TRUNCATE TABLE t', 'TRUNCATE t', 'SELECT 1 TRUNCATE TABLE t', 'WITH a AS (SELECT 1) TRUNCATE t', 'TRUNCATE(t)']) for (const kind of ['mysql', 'mssql', 'postgres', undefined]) assert.equal(ok(sql, kind), false, sql);
});

test('a text that ends in q is not q-quoting', () => {
  for (const kind of ['oracle', 'postgres', 'duckdb', 'mysql', undefined]) {
    assert.equal(ok("SELECT to_char(d, 'YYYY-\"Q\"Q') FROM t", kind), true, String(kind));
    assert.equal(ok("SELECT 'Q', 'FAQ q' FROM t -- q'", kind), true, String(kind));
  }
  assert.equal(ok("SELECT 'Q'; DROP TABLE t"), false);
});

/* ── the server's driver layer checks with the connection's own engine ──── */

test('executeQuery reads with the engine of the connection (throwaway DuckDB file)', async () => {
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { rmSync, existsSync } = await import('node:fs');
  const { executeQuery } = await import('../server/drivers.js');
  const { execDuckdb } = await import('../server/drivers/duckdb.js');
  const file = join(tmpdir(), `plc-ro-kind-${process.pid}.duckdb`);
  const conn = { type: 'duckdb', filepath: file };
  try {
    assert.equal((await execDuckdb(conn, 'CREATE TABLE t (a INTEGER); INSERT INTO t VALUES (1)', false)).success, true);
    const read = await executeQuery(conn, "SELECT ARRAY['x]'] AS a");
    assert.equal(read.success, true, read.error);
    const hidden = await executeQuery(conn, "SELECT E'\\'' ; DELETE FROM t --'");
    assert.equal(hidden.code, 'READ_ONLY', 'the DELETE an E-string hides is still refused');
    const rows = await execDuckdb(conn, 'SELECT count(*) AS n FROM t', true);
    assert.equal(Number(rows.rows[0].n), 1, 'the table is untouched');
  } finally {
    for (const f of [file, `${file}.wal`]) if (existsSync(f)) { try { rmSync(f); } catch { /* locked */ } }
  }
});
