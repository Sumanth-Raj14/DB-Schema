// Streaming export of a result set too large to hold in memory.
//
// Two things here are correctness rather than formatting: the paging wrapper
// must not change what the user's query means, and the writer must produce a
// valid document when the pages are concatenated — a JSON array assembled from
// three chunks is the case that breaks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  stripTrailer, pageSql, FORMATS, contentTypeFor, csvField, sqlLiteral,
  makeWriter, fileNameFor,
} from '../server/exportStream.js';

/* ── paging ────────────────────────────────────────────────────────────── */

test('the query is wrapped, not appended to', () => {
  // Appending LIMIT to a query that already has one changes what it returns.
  // As a subquery the original keeps its meaning.
  assert.equal(
    pageSql('postgres', 'SELECT * FROM t LIMIT 5', { limit: 1000, offset: 0 }),
    'SELECT * FROM (SELECT * FROM t LIMIT 5) AS _q LIMIT 1000 OFFSET 0',
  );
});

test('a trailing semicolon is removed before wrapping', () => {
  // `(SELECT 1;) AS _q` is a syntax error on every engine.
  assert.equal(stripTrailer('SELECT 1;  '), 'SELECT 1');
  assert.ok(!pageSql('postgres', 'SELECT 1;', { limit: 10, offset: 0 }).includes(';)'));
});

test('SQL Server gets OFFSET/FETCH and the ORDER BY it insists on', () => {
  // SQL Server refuses OFFSET without ORDER BY, so the export would fail on the
  // very first page without this.
  const sql = pageSql('mssql', 'SELECT * FROM t', { limit: 100, offset: 200 });
  assert.equal(sql, 'SELECT * FROM (SELECT * FROM t) AS _q ORDER BY (SELECT NULL) OFFSET 200 ROWS FETCH NEXT 100 ROWS ONLY');
});

test('Oracle uses OFFSET/FETCH without the AS keyword', () => {
  // `... ) AS _q` is a syntax error in Oracle.
  const sql = pageSql('oracle', 'SELECT * FROM t', { limit: 50, offset: 0 });
  assert.ok(!sql.includes('AS _q'));
  assert.match(sql, /FETCH NEXT 50 ROWS ONLY$/);
});

test('the page numbers are integers, never interpolated text', () => {
  // limit and offset go straight into the statement, so they are the one
  // injection point in this module.
  // A non-numeric page size used to clamp to 1 and quietly export a single row.
  assert.throws(() => pageSql('postgres', 'SELECT 1', { limit: '10; DROP TABLE t', offset: 0 }), /not a valid page size/);
  assert.throws(() => pageSql('postgres', 'SELECT 1', { limit: -4, offset: 0 }), /not a valid page size/);
  assert.throws(() => pageSql('postgres', 'SELECT 1', { limit: 10, offset: -9 }), /not a valid offset/);
  assert.match(pageSql('postgres', 'SELECT 1', { limit: 5.9, offset: 3.9 }), /LIMIT 5 OFFSET 3$/);
  assert.match(pageSql('postgres', 'SELECT 1', { limit: '250', offset: '500' }), /LIMIT 250 OFFSET 500$/);
});

test('an empty statement is refused', () => {
  assert.throws(() => pageSql('postgres', '   ', { limit: 1, offset: 0 }), /no statement/);
  assert.throws(() => pageSql('postgres', ';', { limit: 1, offset: 0 }), /no statement/);
});

/* ── field encoding ────────────────────────────────────────────────────── */

test('a value containing the delimiter is quoted', () => {
  // Without this the row silently gains a column when it is read back.
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('a\tb', '\t'), '"a\tb"');
  assert.equal(csvField('a,b', '\t'), 'a,b', 'a comma is ordinary in a TSV');
});

test('quotes and newlines are handled', () => {
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('line1\nline2'), '"line1\nline2"');
  assert.equal(csvField('cr\rhere'), '"cr\rhere"');
});

test('NULL is empty, not the word null', () => {
  // "null" is indistinguishable from a genuine value of that text.
  assert.equal(csvField(null), '');
  assert.equal(csvField(undefined), '');
  assert.equal(csvField(''), '');
  assert.equal(csvField(0), '0', 'zero is a value');
  assert.equal(csvField(false), 'false');
});

test('dates and objects get a stable representation', () => {
  assert.equal(csvField(new Date('2026-01-02T03:04:05Z')), '2026-01-02T03:04:05.000Z');
  // A JSON blob contains double quotes, so correct CSV wraps and doubles them.
  assert.equal(csvField({ a: 1 }), '"{""a"":1}"');
});

test('SQL literals quote correctly by type', () => {
  assert.equal(sqlLiteral(null), 'NULL');
  assert.equal(sqlLiteral(42), '42');
  assert.equal(sqlLiteral(true), 'TRUE');
  assert.equal(sqlLiteral("O'Brien"), "'O''Brien'");
  assert.equal(sqlLiteral(new Date('2026-01-02T00:00:00Z')), "'2026-01-02T00:00:00.000Z'");
  // NaN and Infinity are not valid SQL numbers.
  assert.equal(sqlLiteral(NaN), 'NULL');
  assert.equal(sqlLiteral(Infinity), 'NULL');
});

/* ── the writer, across pages ──────────────────────────────────────────── */

const PAGE1 = [{ id: 1, name: 'Ada' }, { id: 2, name: 'Grace' }];
const PAGE2 = [{ id: 3, name: 'Alan, Jr' }];

/** Concatenate what the writer would actually emit. */
function render(format, pages, opts) {
  const w = makeWriter(format, opts);
  let out = w.head();
  for (const p of pages) out += w.chunk(p);
  return out + w.tail();
}

test('CSV writes the header once and quotes what needs it', () => {
  assert.equal(render('csv', [PAGE1, PAGE2], { fields: ['id', 'name'] }),
    'id,name\n1,Ada\n2,Grace\n3,"Alan, Jr"\n');
});

test('TSV uses tabs', () => {
  assert.equal(render('tsv', [PAGE1], { fields: ['id', 'name'] }), 'id\tname\n1\tAda\n2\tGrace\n');
});

test('a JSON array assembled from several pages is valid JSON', () => {
  // The comma between the last row of one page and the first of the next
  // cannot be decided from either page alone — this is the case that breaks.
  const text = render('json', [PAGE1, PAGE2], { fields: ['id', 'name'] });
  assert.deepEqual(JSON.parse(text), [...PAGE1, ...PAGE2]);
});

test('a JSON export of nothing is still valid JSON', () => {
  assert.deepEqual(JSON.parse(render('json', [], {})), []);
  assert.deepEqual(JSON.parse(render('json', [[]], {})), []);
});

test('NDJSON is one object per line, every line parseable', () => {
  const text = render('ndjson', [PAGE1, PAGE2], {});
  const lines = text.trim().split('\n');
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map((l) => JSON.parse(l)), [...PAGE1, ...PAGE2]);
});

test('SQL export writes one INSERT per row with quoted identifiers', () => {
  const text = render('sql', [PAGE2], { fields: ['id', 'name'], table: 'my"table' });
  assert.equal(text, `INSERT INTO "my""table" ("id", "name") VALUES (3, 'Alan, Jr');\n`);
});

test('the columns are taken from the first row when the driver reported none', () => {
  // Some drivers return no field metadata; the header would otherwise be blank
  // and every column unnamed.
  const text = render('csv', [PAGE1], { fields: [] });
  assert.equal(text.split('\n')[0], 'id,name');
});

test('a column missing from a later row becomes empty, not undefined', () => {
  const text = render('csv', [[{ id: 1, name: 'Ada' }], [{ id: 2 }]], { fields: ['id', 'name'] });
  assert.equal(text, 'id,name\n1,Ada\n2,\n');
});

test('a CSV export with no rows is just the header', () => {
  assert.equal(render('csv', [], { fields: ['id'] }), 'id\n');
  assert.equal(render('csv', [[]], { fields: ['id'] }), 'id\n');
});

test('the writer counts what it wrote', () => {
  const w = makeWriter('csv', { fields: ['id'] });
  w.head(); w.chunk(PAGE1); w.chunk(PAGE2);
  assert.equal(w.rows, 3);
});

/* ── the response ──────────────────────────────────────────────────────── */

test('each format declares its own content type', () => {
  assert.match(contentTypeFor('csv'), /^text\/csv/);
  assert.match(contentTypeFor('tsv'), /tab-separated/);
  assert.match(contentTypeFor('json'), /^application\/json/);
  assert.match(contentTypeFor('ndjson'), /x-ndjson/);
  assert.equal(contentTypeFor('nonsense'), contentTypeFor('csv'), 'an unknown format falls back');
});

test('the filename cannot steer a path or break the header', () => {
  // This value goes into Content-Disposition, where a quote or a newline is an
  // injection and a slash is a path traversal.
  assert.equal(fileNameFor('../../etc/passwd', 'csv'), 'etc_passwd.csv');
  assert.equal(fileNameFor('a"b\nc', 'csv'), 'a_b_c.csv');
  assert.equal(fileNameFor('', 'json'), 'export.json');
  assert.equal(fileNameFor('....', 'csv'), 'export.csv');
  assert.equal(fileNameFor('orders', 'evil'), 'orders.csv', 'an unknown format falls back');
  assert.ok(fileNameFor('x'.repeat(500), 'csv').length <= 84);
});

test('the format list is what the writer actually handles', () => {
  for (const f of FORMATS) {
    assert.doesNotThrow(() => render(f, [PAGE1], { fields: ['id', 'name'] }), f);
  }
});
