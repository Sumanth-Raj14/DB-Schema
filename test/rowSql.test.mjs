// Generating INSERT / UPDATE / DELETE / MERGE from a selected row.
//
// The failure mode here is not an error — it is a statement that runs and
// stores something other than what was on screen. So most of these tests are
// about literals: NULL, booleans, dates, bytes and the values that have no SQL
// representation at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  quoteId, qualify, literal, insertStatement, insertStatements,
  updateStatement, deleteStatement, mergeStatement, statementFor, statementsFor,
} from '../src/utils/rowSql.js';

const ROW = { id: 7, name: "O'Brien", active: true, note: null, qty: 42 };
const PG = { kind: 'postgres', schema: 'public', table: 'people', keyColumns: ['id'] };

/* ── literals ──────────────────────────────────────────────────────────── */

test('NULL is the keyword, never the word null in quotes', () => {
  // 'null' as text is indistinguishable from a genuine value of that string.
  assert.equal(literal('postgres', null), 'NULL');
  assert.equal(literal('postgres', undefined), 'NULL');
  assert.notEqual(literal('postgres', null), "'null'");
  assert.equal(literal('postgres', 'null'), "'null'", 'the literal string is still quoted');
});

test('a quote inside a value is doubled, not escaped with a backslash', () => {
  assert.equal(literal('postgres', "O'Brien"), "'O''Brien'");
  assert.equal(literal('postgres', "'; DROP TABLE t; --"), "'''; DROP TABLE t; --'");
});

test('booleans follow what the engine actually accepts', () => {
  // TRUE/FALSE is not valid in every SQL Server context; 1/0 always is.
  assert.equal(literal('postgres', true), 'TRUE');
  assert.equal(literal('mysql', true), '1');
  assert.equal(literal('mssql', false), '0');
  assert.equal(literal('sqlite', true), '1');
});

test('numbers with no SQL representation become NULL rather than a syntax error', () => {
  assert.equal(literal('postgres', 42), '42');
  assert.equal(literal('postgres', -1.5), '-1.5');
  assert.equal(literal('postgres', 0), '0', 'zero is a value, not absence');
  assert.equal(literal('postgres', NaN), 'NULL');
  assert.equal(literal('postgres', Infinity), 'NULL');
});

test('a bigint keeps its precision', () => {
  // Going through Number would lose digits past 2^53.
  assert.equal(literal('postgres', 9007199254740993n), '9007199254740993');
});

test('a date becomes a quoted ISO string, not [object Date]', () => {
  assert.equal(literal('postgres', new Date('2026-03-04T05:06:07Z')), "'2026-03-04T05:06:07.000Z'");
  assert.equal(literal('postgres', new Date('nonsense')), 'NULL', 'an invalid date is not a value');
});

test('bytes become the hex literal each engine understands', () => {
  const b = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
  assert.equal(literal('postgres', b), "'\\xdeadbeef'::bytea");
  assert.equal(literal('mysql', b), '0xdeadbeef');
  assert.equal(literal('mssql', b), '0xdeadbeef');
  assert.equal(literal('sqlite', b), "X'deadbeef'");
});

test('a Buffer serialised through JSON is still recognised as bytes', () => {
  // A row that crossed the HTTP boundary arrives as {type:'Buffer', data:[…]}.
  assert.equal(literal('sqlite', { type: 'Buffer', data: [1, 255] }), "X'01ff'");
});

test('an object column is re-serialised as JSON text', () => {
  assert.equal(literal('postgres', { a: 1 }), `'{"a":1}'`);
  assert.equal(literal('postgres', [1, 2]), "'[1,2]'");
  // A quote inside the JSON still has to be doubled.
  assert.equal(literal('postgres', { a: "it's" }), `'{"a":"it''s"}'`);
});

/* ── identifiers ───────────────────────────────────────────────────────── */

test('identifiers are quoted per engine and cannot escape', () => {
  assert.equal(quoteId('postgres', 'a"b'), '"a""b"');
  assert.equal(quoteId('mysql', 'a`b'), '`a``b`');
  assert.equal(quoteId('mssql', 'a]b'), '[a]]b]');
  assert.equal(qualify('postgres', 'public', 't'), '"public"."t"');
  assert.equal(qualify('postgres', null, 't'), '"t"');
});

/* ── INSERT ────────────────────────────────────────────────────────────── */

test('INSERT lists the columns and their values in the same order', () => {
  const sql = insertStatement(ROW, { ...PG, multiline: false });
  assert.equal(sql,
    `INSERT INTO "public"."people" ("id", "name", "active", "note", "qty") `
    + `VALUES (7, 'O''Brien', TRUE, NULL, 42);`);
});

test('an explicit column list restricts and reorders', () => {
  const sql = insertStatement(ROW, { ...PG, columns: ['name', 'id'], multiline: false });
  assert.match(sql, /\("name", "id"\) VALUES \('O''Brien', 7\)/);
});

test('several rows become one multi-row INSERT', () => {
  const sql = insertStatements([{ id: 1 }, { id: 2 }], { ...PG });
  assert.match(sql, /VALUES \(1\),\n {2}\(2\);/);
});

test('the column list is the UNION of all rows, not the first row', () => {
  // Taking the first row's keys would shift every value in the second row into
  // the wrong column when a key is missing.
  const sql = insertStatements([{ a: 1 }, { a: 2, b: 3 }], { ...PG });
  assert.match(sql, /\("a", "b"\)/);
  assert.match(sql, /\(1, NULL\)/, 'the missing value becomes NULL, not a shift');
  assert.match(sql, /\(2, 3\)/);
});

test('no rows produces nothing rather than a broken statement', () => {
  assert.equal(insertStatements([], PG), '');
  assert.throws(() => insertStatement({}, PG), /no columns/);
});

/* ── UPDATE and DELETE ─────────────────────────────────────────────────── */

test('UPDATE keys on the identity and never sets the key', () => {
  const sql = updateStatement(ROW, { ...PG, multiline: false });
  assert.match(sql, /UPDATE "public"\."people"/);
  assert.match(sql, /WHERE "id" = 7;$/);
  // Checked against the SET clause ALONE: a pattern spanning the whole
  // statement also matches the "id" = 7 in the WHERE, and would never fail.
  const setClause = sql.slice(sql.indexOf('SET '), sql.indexOf('WHERE'));
  assert.ok(!setClause.includes('"id"'), 'the key must not be in the SET list');
  assert.match(sql, /"note" = NULL/);
});

test('an UPDATE with no key is REFUSED, not emitted without a WHERE', () => {
  // Handing someone a statement that rewrites the whole table is worse than
  // handing them nothing.
  assert.throws(() => updateStatement(ROW, { ...PG, keyColumns: [] }),
    /needs a key column, or it would rewrite every row/);
  // A key that is not among the row's columns is not a key either.
  assert.throws(() => updateStatement(ROW, { ...PG, keyColumns: ['nope'] }), /needs a key column/);
});

test('a DELETE with no key is refused for the same reason', () => {
  assert.throws(() => deleteStatement(ROW, { ...PG, keyColumns: [] }), /would empty the table/);
  assert.equal(deleteStatement(ROW, PG), 'DELETE FROM "public"."people" WHERE "id" = 7;');
});

test('a NULL key becomes IS NULL, because = NULL matches nothing', () => {
  // `WHERE k = NULL` is never true, so the statement would silently affect no
  // rows and look like it worked.
  const sql = deleteStatement({ k: null, v: 1 }, { ...PG, keyColumns: ['k'] });
  assert.match(sql, /WHERE "k" IS NULL;/);
});

test('a composite key ANDs its parts', () => {
  const sql = deleteStatement({ a: 1, b: 'x', v: 2 }, { ...PG, keyColumns: ['a', 'b'] });
  assert.match(sql, /WHERE "a" = 1 AND "b" = 'x';/);
});

test('an update where every column is a key is refused', () => {
  assert.throws(() => updateStatement({ a: 1 }, { ...PG, keyColumns: ['a'] }), /nothing to set/);
});

/* ── MERGE, in whatever the engine calls it ────────────────────────────── */

test('Postgres and SQLite get ON CONFLICT, not a MERGE', () => {
  // MERGE where ON CONFLICT exists is valid but needlessly unreadable.
  const sql = mergeStatement(ROW, PG);
  assert.match(sql, /ON CONFLICT \("id"\) DO UPDATE SET/);
  assert.ok(!sql.includes('MERGE'));
  assert.match(mergeStatement(ROW, { ...PG, kind: 'sqlite' }), /ON CONFLICT/);
});

test('MySQL gets its own clause', () => {
  const sql = mergeStatement(ROW, { ...PG, kind: 'mysql' });
  assert.match(sql, /ON DUPLICATE KEY UPDATE `name` = VALUES\(`name`\)/);
});

test('SQL Server and Oracle get a real MERGE, terminated with a semicolon', () => {
  // An unterminated MERGE is a syntax error on SQL Server — one of the classic
  // mistakes with the statement.
  const ms = mergeStatement(ROW, { ...PG, kind: 'mssql' });
  assert.match(ms, /^MERGE INTO \[public\]\.\[people\] AS tgt/);
  assert.match(ms, /WHEN NOT MATCHED THEN INSERT/);
  assert.ok(ms.trimEnd().endsWith(';'));
  // Oracle needs a FROM dual on the inline source.
  assert.match(mergeStatement(ROW, { ...PG, kind: 'oracle' }), /FROM dual/);
});

test('a key-only merge degrades to DO NOTHING rather than an empty SET', () => {
  assert.match(mergeStatement({ id: 1 }, PG), /DO NOTHING;/);
});

test('a merge needs a key', () => {
  assert.throws(() => mergeStatement(ROW, { ...PG, keyColumns: [] }), /needs a key column/);
});

/* ── the dispatcher ────────────────────────────────────────────────────── */

test('statementFor picks the right builder', () => {
  assert.match(statementFor('insert', ROW, PG), /^INSERT/);
  assert.match(statementFor('update', ROW, PG), /^UPDATE/);
  assert.match(statementFor('delete', ROW, PG), /^DELETE/);
  assert.match(statementFor('merge', ROW, PG), /^INSERT/);
  assert.throws(() => statementFor('drop', ROW, PG), /Unknown statement type/);
});

test('several rows batch for INSERT and repeat for the others', () => {
  // UPDATE and DELETE cannot be batched into one statement, so they become one
  // statement per row rather than one wrong statement.
  const rows = [{ id: 1, v: 'a' }, { id: 2, v: 'b' }];
  assert.equal((statementsFor('insert', rows, PG).match(/INSERT/g) || []).length, 1);
  assert.equal((statementsFor('update', rows, PG).match(/UPDATE/g) || []).length, 2);
  assert.equal((statementsFor('delete', rows, PG).match(/DELETE/g) || []).length, 2);
});

test('asking for a statement with no row selected says so', () => {
  assert.throws(() => statementFor('update', [], PG), /No row selected/);
  assert.throws(() => statementFor('update', null, PG), /No row selected/);
});
