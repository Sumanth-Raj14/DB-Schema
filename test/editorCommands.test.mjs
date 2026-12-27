import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  textToRun, moveLine, moveStatement, replaceInRange, lineStart,
  unquoteCode, looksLikeCodeString, isDdl, fuzzyScore, rankCompletions,
  insertSetTable, qualifyTable, defaultSchemaOptions,
} from '../src/utils/editorCommands.js';

/* ── B8: run only what is selected ───────────────────────────────────────── */

const SCRIPT = "SELECT 1;\nDELETE FROM orders;\nSELECT 2;";

test('with no selection, Run still runs the whole script', () => {
  assert.equal(textToRun(SCRIPT, { from: 4, to: 4 }), SCRIPT);
  assert.equal(textToRun(SCRIPT), SCRIPT);
});

test('the failure: a selected statement must not drag the rest of the script with it', () => {
  const from = SCRIPT.indexOf('SELECT 2');
  const picked = textToRun(SCRIPT, { from, to: from + 'SELECT 2'.length });
  assert.equal(picked, 'SELECT 2');
  assert.ok(!picked.includes('DELETE'), 'the DELETE above the selection must not run');
});

test('a backwards selection runs the same text as a forwards one', () => {
  const from = SCRIPT.indexOf('SELECT 2');
  const to = from + 8;
  assert.equal(textToRun(SCRIPT, { from: to, to: from }), textToRun(SCRIPT, { from, to }));
});

test('a selection of only whitespace or comments falls back to the script', () => {
  const doc = 'SELECT 1;\n-- just a note\n';
  const from = doc.indexOf('--');
  assert.equal(textToRun(doc, { from, to: doc.length }), doc.trim());
});

test('lineStart puts the caret at the right offset after a move', () => {
  assert.equal(lineStart('a\nbb\nc', 0), 0);
  assert.equal(lineStart('a\nbb\nc', 1), 2);
  assert.equal(lineStart('a\nbb\nc', 2), 5);
});

/* ── B8: moving lines and statements ─────────────────────────────────────── */

test('moveLine swaps with its neighbour and reports where the line went', () => {
  const r = moveLine('a\nb\nc', 2, -1);
  assert.equal(r.doc, 'a\nc\nb');
  assert.equal(r.newLineIndex, 1);
  assert.equal(moveLine('a\nb\nc', 0, 1).doc, 'b\na\nc');
});

test('moveLine at the edges changes nothing rather than dropping a line', () => {
  assert.deepEqual(moveLine('a\nb', 0, -1), { doc: 'a\nb', newLineIndex: 0 });
  assert.deepEqual(moveLine('a\nb', 1, 1), { doc: 'a\nb', newLineIndex: 1 });
});

test('moveStatement moves the whole statement, semicolons staying put', () => {
  const doc = 'SELECT 1;\nSELECT 2;';
  const r = moveStatement(doc, 0, 1);
  assert.equal(r.doc, 'SELECT 2;\nSELECT 1;');
  // the caret follows the statement it was in
  assert.equal(r.doc.slice(r.newOffset, r.newOffset + 8), 'SELECT 1');
});

test('moveStatement is not confused by a semicolon inside a string literal', () => {
  const doc = "SELECT 'a;b';\nSELECT 2;";
  const r = moveStatement(doc, 0, 1);
  assert.equal(r.doc, "SELECT 2;\nSELECT 'a;b';");
});

test('moveStatement at the ends of the script is a no-op', () => {
  const doc = 'SELECT 1;\nSELECT 2;';
  assert.deepEqual(moveStatement(doc, 0, -1), { doc, newOffset: 0 });
  assert.deepEqual(moveStatement('SELECT 1;', 2, 1), { doc: 'SELECT 1;', newOffset: 2 });
});

test('moving a multi-line statement up keeps both bodies intact', () => {
  const doc = 'SELECT 1;\nSELECT a,\n  b\nFROM t;';
  const r = moveStatement(doc, doc.indexOf('FROM t'), -1);
  assert.equal(r.doc, 'SELECT a,\n  b\nFROM t;\nSELECT 1;');
});

/* ── B8: replace within the selection ────────────────────────────────────── */

test('a replacement never escapes the selected range', () => {
  const doc = 'SELECT a FROM t1;\nSELECT a FROM t2;';
  const range = { from: 0, to: doc.indexOf('\n') };
  const r = replaceInRange(doc, range, 'a', 'b');
  assert.equal(r.count, 1);
  assert.equal(r.doc, 'SELECT b FROM t1;\nSELECT a FROM t2;');
});

test('a greedy regex cannot reach past the end of the range', () => {
  const doc = 'one\ntwo\nthree';
  const r = replaceInRange(doc, { from: 0, to: 3 }, '.*', 'X', { regex: true });
  assert.equal(r.doc, 'X\ntwo\nthree');
  assert.equal(r.count, 1);
});

test('a $ anchor matches the end of the range, not the end of the document', () => {
  const doc = 'aa bb aa';
  const r = replaceInRange(doc, { from: 0, to: 5 }, 'aa$', 'X', { regex: true });
  assert.equal(r.doc, 'aa bb aa', 'nothing to match: the range ends at "bb"');
  assert.equal(r.count, 0);
});

test('literal mode treats the needle as text, not as a pattern', () => {
  const doc = 'price = a.b*c';
  const r = replaceInRange(doc, { from: 0, to: doc.length }, 'a.b*c', 'total');
  assert.equal(r.doc, 'price = total');
  assert.equal(r.count, 1);
});

test('a literal replacement containing $& stays literal', () => {
  const r = replaceInRange('x', { from: 0, to: 1 }, 'x', '$&$1');
  assert.equal(r.doc, '$&$1');
});

test('regex mode expands capture groups', () => {
  const r = replaceInRange('col_a, col_b', { from: 0, to: 12 }, 'col_(\\w)', 't.$1', { regex: true });
  assert.equal(r.doc, 't.a, t.b');
  assert.equal(r.count, 2);
});

test('case sensitivity is honoured in both directions', () => {
  assert.equal(replaceInRange('Order order', { from: 0, to: 11 }, 'order', 'x').count, 2);
  assert.equal(replaceInRange('Order order', { from: 0, to: 11 }, 'order', 'x', { caseSensitive: true }).count, 1);
});

test('a broken regex is reported instead of thrown', () => {
  const r = replaceInRange('abc', { from: 0, to: 3 }, '(', 'x', { regex: true });
  assert.equal(r.count, 0);
  assert.equal(r.doc, 'abc');
  assert.ok(r.error);
});

test('a pattern that can match nothing does not explode the document', () => {
  const r = replaceInRange('abc', { from: 0, to: 3 }, 'z*', 'X', { regex: true });
  assert.equal(r.doc, 'abc');
  assert.equal(r.count, 0);
});

/* ── B26: clean up quotes pasted from code ───────────────────────────────── */

test('the failure this prevents: plain SQL with literals is left alone', () => {
  const sql = "SELECT * FROM users WHERE name = 'o''brien' AND city = 'NY'";
  assert.equal(looksLikeCodeString(sql), false);
  assert.equal(unquoteCode(sql), sql);
});

test('Java concatenation becomes one statement', () => {
  const pasted = 'String sql = "SELECT * FROM users "\n  + "WHERE active = 1";';
  assert.equal(unquoteCode(pasted), 'SELECT * FROM users WHERE active = 1');
});

test('an interpolated value becomes a placeholder, not a hole', () => {
  const pasted = '"SELECT * FROM users WHERE id = " + id + " AND active = 1"';
  assert.equal(unquoteCode(pasted), 'SELECT * FROM users WHERE id = ? AND active = 1');
});

test('a trailing interpolation does not leave a dangling predicate', () => {
  assert.equal(unquoteCode('"SELECT * FROM t WHERE id = " + id;'), 'SELECT * FROM t WHERE id = ?');
});

test('escaped newlines and quotes come back as real characters', () => {
  assert.equal(unquoteCode('"SELECT *\\nFROM \\"order\\""'), 'SELECT *\nFROM "order"');
  assert.equal(unquoteCode('"a\\tb"'), 'a\tb');
});

test('Python triple quotes keep their real line breaks', () => {
  const pasted = 'query = """SELECT id\nFROM users\nWHERE id = 1"""';
  assert.equal(unquoteCode(pasted), 'SELECT id\nFROM users\nWHERE id = 1');
});

test('Python implicit concatenation joins without inventing a placeholder', () => {
  assert.equal(unquoteCode('"SELECT 1 " "FROM dual"'), 'SELECT 1 FROM dual');
});

test('a C# verbatim string keeps its backslashes and un-doubles its quotes', () => {
  assert.equal(unquoteCode('@"SELECT ""order"" FROM c:\\path"'), 'SELECT "order" FROM c:\\path');
});

test('the execute() bind list is not mistaken for an inlined value', () => {
  assert.equal(unquoteCode('cursor.execute("""SELECT 1""", params)'), 'SELECT 1');
});

test('an unterminated literal is left as-is rather than swallowing the paste', () => {
  assert.equal(unquoteCode('"SELECT 1'), '"SELECT 1');
});

/* ── B24: DDL detection ──────────────────────────────────────────────────── */

test('isDdl catches every shape-changing verb', () => {
  for (const sql of ['CREATE TABLE t (id int)', 'drop table t', 'ALTER TABLE t ADD c int', 'TRUNCATE TABLE t']) {
    assert.equal(isDdl(sql), true, sql);
  }
});

test('isDdl ignores DML and anything inside a comment or a literal', () => {
  assert.equal(isDdl('SELECT 1'), false);
  assert.equal(isDdl('UPDATE t SET a = 1 WHERE id = 2'), false);
  assert.equal(isDdl('-- drop table t\nSELECT 1'), false);
  assert.equal(isDdl("SELECT 'CREATE TABLE t'"), false);
});

test('isDdl sees DDL anywhere in a script, not only first', () => {
  assert.equal(isDdl('SELECT 1;\nCREATE INDEX ix ON t(a);'), true);
});

/* ── B35: completion ranking ─────────────────────────────────────────────── */

test('an acronym finds the snake_case name it stands for', () => {
  assert.ok(fuzzyScore('sfu', 'select_from_users') !== null);
  assert.equal(fuzzyScore('sfu', 'customers'), null);
});

test('word starts outrank letters buried mid-word', () => {
  assert.ok(fuzzyScore('sfu', 'select_from_users') > fuzzyScore('sfu', 'stuff_unused'));
});

test('an exact name beats a longer one that merely contains it', () => {
  assert.ok(fuzzyScore('id', 'id') > fuzzyScore('id', 'identity_hash'));
});

test('empty input matches everything neutrally', () => {
  assert.equal(fuzzyScore('', 'anything'), 0);
});

test('the failure: a table named "order" is not buried under the keyword', () => {
  const ranked = rankCompletions('order', [
    { label: 'order', detail: 'table' },
    { label: 'order_items', detail: 'table' },
  ]);
  assert.equal(ranked[0].label, 'order');
  // and every identifier scores above the boost lang-sql gives keywords (-1)
  assert.ok(ranked.every((o) => o.score > -1));
});

test('non-matching candidates are dropped, not just ranked last', () => {
  const ranked = rankCompletions('zzz', [{ label: 'users' }, { label: 'zzz_log' }]);
  assert.deepEqual(ranked.map((o) => o.label), ['zzz_log']);
});

/* ── B35: columns for INSERT … SET ───────────────────────────────────────── */

test('INSERT … SET offers the columns of the table being inserted into', () => {
  const doc = 'INSERT INTO users SET name = 1, ';
  assert.equal(insertSetTable(doc, doc.length), 'users');
  assert.equal(insertSetTable('INSERT INTO app.users SET ', 26), 'users');
});

test('INSERT … VALUES is not an INSERT … SET', () => {
  const doc = 'INSERT INTO settlements (a, b) VALUES (';
  assert.equal(insertSetTable(doc, doc.length), null);
});

test('a finished INSERT does not leak into the next statement', () => {
  const doc = 'INSERT INTO users SET a = 1;\nSELECT ';
  assert.equal(insertSetTable(doc, doc.length), null);
});

test('the latest INSERT wins when a script has several', () => {
  const doc = 'INSERT INTO a SET x = 1;\nINSERT INTO b SET ';
  assert.equal(insertSetTable(doc, doc.length), 'b');
});

/* ── B24: the default-schema menu ────────────────────────────────────────── */

test('the menu is keyed on the wire protocol, never on an engine name', () => {
  assert.deepEqual(defaultSchemaOptions('mysql', { databases: ['app', 'app_test'] }), ['app', 'app_test']);
  assert.deepEqual(
    defaultSchemaOptions('mssql', { tables: [{ schema: 'sales' }, { schema: 'dbo' }, { schema: 'dbo' }] }),
    ['dbo', 'sales'],
  );
  // Postgres has schemas too, but its search_path is a server-side setting; the
  // menu is only offered where this client can honour it.
  assert.deepEqual(defaultSchemaOptions('postgres', { tables: [{ schema: 'public' }] }), []);
  assert.deepEqual(defaultSchemaOptions(undefined, {}), []);
});

test('a table outside the default schema is qualified, one inside it is not', () => {
  assert.equal(qualifyTable({ schema: 'dbo', name: 'users' }, 'dbo'), 'users');
  assert.equal(qualifyTable({ schema: 'sales', name: 'orders' }, 'dbo'), 'sales.orders');
  // No default chosen: behave exactly as before, bare.
  assert.equal(qualifyTable({ schema: 'sales', name: 'orders' }, null), 'orders');
});
