import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rowsToHtml, rowsToInsertSql, sqlLiteral } from '../src/utils/rowExport.js';

// B29. The grid exported CSV, JSON, Excel, XML and Parquet. Valentina also
// exports the visible rows as HTML and as SQL. The SQL one is the dangerous
// half: a quote that is not escaped turns exported data into executable syntax.

const COLS = ['id', 'name', 'note'];
const ROWS = [
  { id: 1, name: "O'Brien", note: null },
  { id: 2, name: '<script>', note: 'line1\nline2' },
];

/* ── SQL ───────────────────────────────────────────────────────────────────── */

test('a quote in the data is escaped, not left to close the literal', () => {
  const sql = rowsToInsertSql(['name'], [{ name: "O'Brien" }]);
  assert.match(sql, /'O''Brien'/);
  assert.ok(!/'O'Brien'/.test(sql.replace(/''/g, '\u0000')), 'the raw quote must not survive');
});

test("an injection attempt is data, not syntax", () => {
  const nasty = "x'); DROP TABLE users; --";
  const sql = rowsToInsertSql(['a'], [{ a: nasty }]);
  // Exactly one statement: the payload is inside one quoted literal.
  assert.equal(sql.split(';').filter((s) => /INSERT/i.test(s)).length, 1);
  assert.match(sql, /'x''\); DROP TABLE users; --'/);
});

test('NULL is NULL, not an empty string', () => {
  const sql = rowsToInsertSql(['a'], [{ a: null }, { a: '' }]);
  assert.match(sql, /VALUES \(NULL\)/);
  assert.match(sql, /VALUES \(''\)/);
});

test('identifiers are quoted per dialect', () => {
  assert.match(rowsToInsertSql(['a'], [{ a: 1 }], { table: 'o', dialect: 'postgresql' }), /"o" \("a"\)/);
  assert.match(rowsToInsertSql(['a'], [{ a: 1 }], { table: 'o', dialect: 'mysql' }), /`o` \(`a`\)/);
  assert.match(rowsToInsertSql(['a'], [{ a: 1 }], { table: 'o', dialect: 'mssql' }), /\[o\] \(\[a\]\)/);
});

test('a quote inside an identifier cannot break out either', () => {
  assert.match(rowsToInsertSql(['we"ird'], [{ 'we"ird': 1 }]), /"we""ird"/);
  assert.match(rowsToInsertSql(['we`ird'], [{ 'we`ird': 1 }], { dialect: 'mysql' }), /`we``ird`/);
});

test('the schema is included when given', () => {
  assert.match(rowsToInsertSql(['a'], [{ a: 1 }], { schema: 'public', table: 'o' }), /"public"\."o"/);
  // Assert on the INSERT line, not the whole file: the header comment has its
  // own full stops, so a naive "contains a dot" check passes for free.
  const noSchema = rowsToInsertSql(['a'], [{ a: 1 }], { table: 'o' })
    .split('\n').find((l) => l.startsWith('INSERT'));
  assert.equal(noSchema, 'INSERT INTO "o" ("a") VALUES (1);');
});

test('literals by type', () => {
  assert.equal(sqlLiteral(42), '42');
  assert.equal(sqlLiteral(4.5), '4.5');
  assert.equal(sqlLiteral(10n), '10');
  assert.equal(sqlLiteral(null), 'NULL');
  assert.equal(sqlLiteral(undefined), 'NULL');
  assert.equal(sqlLiteral(NaN), 'NULL', 'NaN has no SQL spelling');
  assert.equal(sqlLiteral(Infinity), 'NULL');
  assert.equal(sqlLiteral(true), 'TRUE');
  assert.equal(sqlLiteral(true, 'mssql'), '1', 'SQL Server has no boolean literal');
  assert.equal(sqlLiteral(new Date('2020-01-02T03:04:05Z')), "'2020-01-02T03:04:05.000Z'");
  assert.equal(sqlLiteral({ a: 1 }), '\'{"a":1}\'');
});

test('the header says how many rows and warns about MySQL backslashes', () => {
  const sql = rowsToInsertSql(COLS, ROWS, { table: 'orders' });
  assert.match(sql, /-- 2 rows from orders/);
  assert.match(sql, /NO_BACKSLASH_ESCAPES/);
});

test('exporting no columns is an error, not an empty file that looks fine', () => {
  assert.throws(() => rowsToInsertSql([], [{ a: 1 }]), /no columns/i);
});

test('zero rows produces a valid file with no INSERTs', () => {
  const sql = rowsToInsertSql(['a'], []);
  assert.match(sql, /-- 0 rows/);
  assert.ok(!/INSERT/.test(sql));
});

/* ── HTML ──────────────────────────────────────────────────────────────────── */

test('HTML escapes the characters that would become markup', () => {
  const html = rowsToHtml(COLS, ROWS);
  assert.match(html, /&lt;script&gt;/);
  assert.ok(!html.includes('<script>'), 'an unescaped tag would execute when opened');
});

test('HTML marks NULL rather than showing an empty cell', () => {
  const html = rowsToHtml(['a'], [{ a: null }, { a: '' }]);
  assert.match(html, /class="n">NULL</);
  assert.match(html, /<td><\/td>/, 'an empty string stays an empty cell');
});

test('HTML is standalone, because the file gets mailed on its own', () => {
  const html = rowsToHtml(COLS, ROWS, { title: 'Orders' });
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<style>/, 'styling must travel with the file');
  assert.match(html, /<title>Orders<\/title>/);
  assert.match(html, /2 rows/);
});

test('a title containing markup cannot break out of the title element', () => {
  const html = rowsToHtml(['a'], [], { title: '</title><script>x()</script>' });
  assert.ok(!html.includes('<script>x()'), 'the title must be escaped too');
});

test('every column appears as a header, in order', () => {
  const html = rowsToHtml(COLS, ROWS);
  const heads = [...html.matchAll(/<th>([^<]*)<\/th>/g)].map((m) => m[1]);
  assert.deepEqual(heads, COLS);
});
