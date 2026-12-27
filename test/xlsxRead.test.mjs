// Reading .xlsx with no dependency.
//
// The fixture (test/fixtures/sample.xlsx) is a REAL zip written by Python's
// zipfile — an implementation entirely independent of the reader here. Testing
// against a file this module produced itself would prove only that it agrees
// with itself. Regenerate with: python scripts/make-xlsx-fixture.py
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  xlsxSupported, readZipEntries, readZipEntry, colIndex,
  parseSharedStrings, parseSheet, readWorkbook, gridToRows,
} from '../src/utils/xlsxRead.js';

const here = dirname(fileURLToPath(import.meta.url));
const bytes = readFileSync(join(here, 'fixtures', 'sample.xlsx'));
// Slice to the exact bytes: a Node Buffer can be a view into a larger pool, and
// passing its whole .buffer would hand the reader unrelated memory.
const book = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

test('the platform can inflate', () => {
  assert.equal(xlsxSupported(), true, 'DecompressionStream is required');
});

/* ── the ZIP container ─────────────────────────────────────────────────── */

test('the central directory lists every part', () => {
  const names = readZipEntries(book).map((e) => e.name).sort();
  assert.deepEqual(names, [
    '[Content_Types].xml', 'xl/sharedStrings.xml', 'xl/workbook.xml',
    'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml',
  ]);
});

test('both stored and deflated entries are read', async () => {
  // The fixture stores [Content_Types].xml and deflates the rest on purpose:
  // a reader that handles only method 8 fails on real files from some writers.
  const entries = readZipEntries(book);
  const stored = entries.find((e) => e.name === '[Content_Types].xml');
  const deflated = entries.find((e) => e.name === 'xl/workbook.xml');
  assert.equal(stored.method, 0);
  assert.equal(deflated.method, 8);
  assert.match(await readZipEntry(book, stored), /<Types/);
  assert.match(await readZipEntry(book, deflated), /<sheets>/);
});

test('a file that is not a zip is refused with a readable message', () => {
  const notZip = new TextEncoder().encode('id,name\n1,Ada\n').buffer;
  assert.throws(() => readZipEntries(notZip), /not a valid \.xlsx/);
});

/* ── column references ─────────────────────────────────────────────────── */

test('column letters convert to indices past Z', () => {
  assert.equal(colIndex('A1'), 0);
  assert.equal(colIndex('Z9'), 25);
  assert.equal(colIndex('AA1'), 26);
  assert.equal(colIndex('AB1'), 27);
  assert.equal(colIndex('BA1'), 52);
  assert.equal(colIndex('a1'), 0, 'case-insensitive');
});

/* ── the workbook ──────────────────────────────────────────────────────── */

test('sheet names come from the workbook, in order', async () => {
  const { sheets } = await readWorkbook(book);
  assert.deepEqual(sheets.map((s) => s.name), ['People', 'Totals']);
});

test('a shared-string cell resolves to its text, not its index', async () => {
  // The classic bug: t="s" holds an INDEX. Reading <v> as the value turns every
  // text column into small integers.
  const { sheets } = await readWorkbook(book);
  const grid = sheets[0].grid;
  assert.deepEqual(grid[0], ['name', 'qty', 'note']);
  assert.equal(grid[1][0], 'Ada');
});

test('entities in a shared string are decoded', async () => {
  const { sheets } = await readWorkbook(book);
  assert.equal(sheets[0].grid[1][2], 'R&D café');
});

test('a string split into formatting runs is joined', async () => {
  // Excel splits <si> into <r> runs when part of a cell is styled differently;
  // reading only the first <t> would truncate the value.
  const { sheets } = await readWorkbook(book);
  assert.equal(sheets[0].grid[2][2], 'mixed runs');
});

test('an inline string is read from the cell itself', async () => {
  const { sheets } = await readWorkbook(book);
  assert.equal(sheets[0].grid[2][0], 'Grace');
});

test('an omitted blank cell does not shift the row left', async () => {
  // Row 3 of the fixture jumps A3 → C3 with no B3. Appending in document order
  // would put "mixed runs" in column B and lose the alignment of every row.
  const { sheets } = await readWorkbook(book);
  assert.deepEqual(sheets[0].grid[2], ['Grace', '', 'mixed runs']);
});

test('a number stays a number-looking string and a boolean is spelled out', async () => {
  const { sheets } = await readWorkbook(book);
  assert.equal(sheets[0].grid[1][1], '42');
  assert.equal(sheets[0].grid[3][0], 'TRUE');
});

test("a formula yields its cached value, not the formula text", async () => {
  // Evaluating formulas would mean implementing Excel; the cached value is what
  // Excel last calculated and is the honest thing to import.
  const { sheets } = await readWorkbook(book);
  assert.equal(sheets[0].grid[3][1], '2');
  assert.equal(sheets[0].grid[3][2], 'calc');
});

test('a second sheet is read too', async () => {
  const { sheets } = await readWorkbook(book);
  assert.deepEqual(sheets[1].grid, [['99']]);
});

/* ── shared strings and sheets in isolation ────────────────────────────── */

test('parseSharedStrings on an absent table returns nothing', () => {
  assert.deepEqual(parseSharedStrings(''), []);
  assert.deepEqual(parseSharedStrings('<sst></sst>'), []);
});

test('a shared-string index outside the table becomes empty, not the index', () => {
  // A raw index would look like real data in the imported column.
  const xml = '<worksheet><sheetData><row><c r="A1" t="s"><v>99</v></c></row></sheetData></worksheet>';
  assert.deepEqual(parseSheet(xml, ['only']), [['']]);
});

test('a sheet with no data yields no rows', () => {
  assert.deepEqual(parseSheet('<worksheet><sheetData/></worksheet>'), []);
  assert.deepEqual(parseSheet('<worksheet/>'), []);
});

/* ── grid → rows ───────────────────────────────────────────────────────── */

test('the first row becomes the columns', () => {
  const { columns, rows } = gridToRows([['id', 'name'], ['1', 'Ada'], ['2', 'Grace']]);
  assert.deepEqual(columns, ['id', 'name']);
  assert.deepEqual(rows, [{ id: '1', name: 'Ada' }, { id: '2', name: 'Grace' }]);
});

test('a duplicate header is suffixed rather than silently overwriting', () => {
  // Two columns with the same key would collapse into one in the row object,
  // and the imported table would quietly be missing a column.
  const { columns, rows } = gridToRows([['a', 'a', 'a'], ['1', '2', '3']]);
  assert.deepEqual(columns, ['a', 'a_2', 'a_3']);
  assert.deepEqual(rows[0], { a: '1', a_2: '2', a_3: '3' });
});

test('a blank header gets a positional name', () => {
  const { columns } = gridToRows([['id', '', 'name'], ['1', 'x', 'Ada']]);
  assert.deepEqual(columns, ['id', 'column_2', 'name']);
});

test('headerRow:false keeps every row as data', () => {
  const { columns, rows } = gridToRows([['1', 'Ada']], { headerRow: false });
  assert.deepEqual(columns, ['column_1', 'column_2']);
  assert.equal(rows.length, 1);
});

test('short rows are padded so every row has every column', () => {
  const { rows } = gridToRows([['a', 'b', 'c'], ['1']]);
  assert.deepEqual(rows[0], { a: '1', b: '', c: '' });
});

test('entirely blank rows are dropped', () => {
  // Trailing empty rows are extremely common in hand-edited spreadsheets and
  // would import as rows of NULLs.
  const { rows } = gridToRows([['a'], ['1'], ['  '], ['']]);
  assert.equal(rows.length, 1);
});

test('an empty grid yields nothing', () => {
  assert.deepEqual(gridToRows([]), { columns: [], rows: [] });
  assert.deepEqual(gridToRows(null), { columns: [], rows: [] });
});

/* ── end to end ────────────────────────────────────────────────────────── */

test('the fixture reads end to end into rows', async () => {
  const { sheets } = await readWorkbook(book);
  const { columns, rows } = gridToRows(sheets[0].grid);
  assert.deepEqual(columns, ['name', 'qty', 'note']);
  assert.deepEqual(rows, [
    { name: 'Ada', qty: '42', note: 'R&D café' },
    { name: 'Grace', qty: '', note: 'mixed runs' },
    { name: 'TRUE', qty: '2', note: 'calc' },
  ]);
});

test('a sheet far taller than the engine call-stack limit still converts', () => {
  // Math.max(...widths) throws RangeError somewhere past ~120k rows.
  const grid = [['a', 'b'], ...Array.from({ length: 200000 }, (_, i) => [i, i + 1])];
  const out = gridToRows(grid);
  assert.deepEqual(out.columns, ['a', 'b']);
  assert.equal(out.rows.length, 200000);
});
