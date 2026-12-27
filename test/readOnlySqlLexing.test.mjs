// The read-only check is lexical, so it is only as good as its agreement with
// the engine about where strings, identifiers and comments end. maskLiterals
// models quote doubling only; these tests cover the quoting forms it does not
// (backslash escapes, [brackets], nested and # comments) and the rule that any
// disagreement between the two readings is a refusal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readOnlyStatement, maskLiteralsStrict } from '../src/utils/readOnlySql.js';
import { readOnlyStatement as serverGate } from '../server/writeGate.js';
import { splitStatements } from '../src/utils/sqlInspect.js';

const refused = (sql) => readOnlyStatement(sql).ok === false;
const standardCount = (sql) => splitStatements(sql).filter((s) => s.masked.trim()).length;

test('the server gate and the browser check are the same function', () => {
  assert.equal(serverGate, readOnlyStatement);
});

/* ── the gap: text the doubling-only reading sees as ONE harmless read ───── */

// Each case is chosen so that maskLiterals counts exactly one statement and
// sees no write — the old gate approved all of them — while an engine with
// the other quoting rule sees a write.
const MISREAD = {
  'backslash-escaped quote (MySQL, PostgreSQL E-strings)': "SELECT '\\'' DELETE FROM t --'",
  'backslash-escaped quote before a separator': "SELECT E'\\''; DELETE FROM t; SELECT 1 --'",
  'quote inside a T-SQL bracketed identifier': "SELECT 1 AS [a'] DELETE FROM t SELECT [']",
  'nested block comment (SQL Server, PostgreSQL)': "SELECT 1 /* /* */ ' */ DELETE FROM t --'",
  'MySQL # comment hiding a quote': "SELECT 1 #'\n; DELETE FROM t; SELECT 1 #'",
};

for (const [name, sql] of Object.entries(MISREAD)) {
  test(`refused when readings disagree: ${name}`, () => {
    assert.equal(standardCount(sql), 1, 'precondition: the doubling-only reading sees one statement');
    const r = readOnlyStatement(sql);
    assert.equal(r.ok, false, sql);
    assert.match(r.reason, /reads differently/, 'the reason names the ambiguity, not a generic failure');
  });
}

/* ── unterminated text under either reading ─────────────────────────────── */

test('an unterminated quote, bracket or comment is refused', () => {
  for (const sql of ["SELECT 'abc", 'SELECT "abc', 'SELECT [abc', 'SELECT 1 /* open', "SELECT 'a''"]) {
    assert.equal(refused(sql), true, sql);
  }
});

test('a quote closed only under the doubling reading is refused, with a reason', () => {
  // `'C:\'` is complete to SQL Server and open to MySQL.
  const r = readOnlyStatement("SELECT 'C:\\' AS dir");
  assert.equal(r.ok, false);
  assert.match(r.reason, /never closed/);
  assert.match(r.reason, /CHAR\(92\)/, 'the reason says how to remove the ambiguity');
});

test('a nested comment left open under the nesting reading is refused', () => {
  assert.equal(refused('SELECT 1 /* a /* b */'), true);
});

test('the strict masker keeps offsets and reports what is left open', () => {
  const sql = "SELECT [a]]b], 'x\\'y' FROM t";
  const { masked, unterminated } = maskLiteralsStrict(sql);
  assert.equal(masked.length, sql.length);
  assert.equal(unterminated, false);
  assert.equal(masked.trim().replace(/\s+/g, ' '), 'SELECT , FROM t');
  assert.equal(maskLiteralsStrict('SELECT [a').unterminated, true);
});

/* ── ordinary reads keep working ────────────────────────────────────────── */

test('ordinary reads with brackets, quotes and doubled quotes are approved', () => {
  for (const sql of [
    "SELECT [Order Id], [Name] FROM [dbo].[Orders] WHERE [Name] = 'O''Brien'",
    'SELECT [a]]b] FROM [t]',                         // ]] is the escape inside brackets
    'SELECT "a""b" FROM t',
    "SELECT 'it''s' AS s",
    "SELECT 'C:\\Temp\\x.txt' AS path",              // backslashes that close the same either way
    'SELECT * FROM #orders WHERE [id] = 1',           // a T-SQL temp table
    'SELECT arr[1], ARRAY[1, 2] FROM t',              // PostgreSQL subscripts
    "SELECT data #> '{a,b}' FROM t",                  // a PostgreSQL JSON operator
    'SELECT 1 /* outer /* inner */ still comment */', // balanced nesting
    'SELECT `col` FROM `db`.`t`',
    'SELECT * FROM t WHERE a = $1',
    'SELECT 1;',
  ]) {
    const r = readOnlyStatement(sql);
    assert.equal(r.ok, true, `${sql}: ${r.reason}`);
  }
});

/* ── functions with side effects, even inside a SELECT ──────────────────── */

test('built-in functions that change state are refused by name', () => {
  for (const sql of [
    "SELECT nextval('s')",
    "SELECT setval('s', 1)",
    "SELECT pg_catalog.setval('s', 1)",
    'SELECT seq.NEXTVAL FROM dual',
    'SELECT NEXT VALUE FOR dbo.seq',
    "SELECT set_config('search_path', 'x', false)",
    'SELECT pg_terminate_backend(42)',
    'SELECT pg_cancel_backend(42)',
    "SELECT * FROM dblink('remote', 'SELECT 1') AS x(a int)",
    "SELECT dblink_exec('remote', 'SELECT 1')",
    "SELECT * FROM OPENQUERY(remote, 'SELECT 1')",
    "SELECT * FROM OPENROWSET('provider', 'conn', 'SELECT 1')",
    "SELECT lo_import('/tmp/f')",
    "SELECT lo_export(1, '/tmp/f')",
    'SELECT lo_unlink(1)',
    "SELECT \"setval\"('s', 1)",                      // a quoted name is the same function
  ]) {
    assert.equal(refused(sql), true, sql);
  }
});

test('those names as data, in comments, or as part of other words are still reads', () => {
  for (const sql of [
    "SELECT 'nextval' AS word",
    "SELECT column_default FROM information_schema.columns WHERE column_default LIKE 'nextval(%'",
    'SELECT 1 -- setval later',
    "SELECT currval('s')",
    'SELECT nextval_count FROM t',
  ]) {
    const r = readOnlyStatement(sql);
    assert.equal(r.ok, true, `${sql}: ${r.reason}`);
  }
});

/* ── text whose meaning this checker cannot see ─────────────────────────── */

test('MySQL executable comments and unicode-escaped names are refused', () => {
  assert.equal(refused('SELECT 1 /*! , 2 */'), true);
  assert.equal(refused('SELECT 1 /*M! , 2 */'), true);
  assert.equal(refused('SELECT U&"\\0073etval"(\'s\', 1)'), true);
  assert.equal(readOnlyStatement('SELECT 1 /*+ an optimizer hint */').ok, true, 'an ordinary hint is just a comment');
});
