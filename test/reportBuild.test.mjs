// Report building: grouping, totals, labels, barcodes, and the escaping that
// keeps a value from becoming markup in a document people hand around.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReportHtml, aggregate, groupRows, cellText, escapeHtml, reportFileName,
} from '../src/utils/reportBuild.js';

const rows = [
  { region: 'North', product: 'Bolt', qty: 10, price: '1,200.50' },
  { region: 'South', product: 'Gear', qty: 4, price: 300 },
  { region: 'North', product: 'Nut', qty: 6, price: null },
];
const columns = ['region', 'product', 'qty', 'price'];

test('aggregates read numbers, skip blanks, and count only filled cells', () => {
  assert.equal(aggregate('sum', rows, 'qty'), 20);
  assert.equal(aggregate('avg', rows, 'qty'), 6.67);
  assert.equal(aggregate('min', rows, 'qty'), 4);
  assert.equal(aggregate('max', rows, 'qty'), 10);
  // "1,200.50" is a number a person typed, and price has one empty cell.
  assert.equal(aggregate('sum', rows, 'price'), 1500.5);
  assert.equal(aggregate('count', rows, 'price'), 2, 'count is filled cells, not row count');
  assert.equal(aggregate('sum', rows, 'product'), null, 'nothing numeric to add');
  assert.equal(aggregate('', rows, 'qty'), null);
});

test('grouping keeps the order each group first appeared', () => {
  const g = groupRows(rows, 'region');
  assert.deepEqual(g.map((x) => x.key), ['North', 'South']);
  assert.equal(g[0].rows.length, 2);
  assert.deepEqual(groupRows(rows, '').map((x) => x.rows.length), [3], 'no grouping = one block');
});

test('a table report carries every row, a header and the page setup', () => {
  const html = buildReportHtml({ title: 'Sales', columns, rows, stamp: '2026-01-01' });
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<title>Sales<\/title>/);
  assert.match(html, /@page \{ size: A4 portrait;/);
  assert.match(html, /Generated 2026-01-01 &middot; 3 rows &middot; 4 columns/);
  for (const p of ['Bolt', 'Gear', 'Nut']) assert.ok(html.includes(p), `${p} must be in the report`);
  // Self-contained: nothing to fetch when it is printed a week later offline.
  assert.equal(/<script|<link|src=|@import/.test(html), false);
});

test('grouping adds a heading and a subtotal per group, plus one grand total', () => {
  const html = buildReportHtml({
    columns, rows, groupBy: 'region', aggregates: { qty: 'sum' }, stamp: 's',
  });
  assert.match(html, /region: North — 2 rows/);
  assert.match(html, /region: South — 1 row</);
  assert.match(html, /Subtotal \(North\)/);
  assert.match(html, /class="grand"/);
  // North = 10 + 6, South = 4, grand = 20.
  const subtotals = [...html.matchAll(/class="tot"><td>Subtotal[^<]*<\/td>(.*?)<\/tr>/g)]
    .map((m) => (m[1].match(/>(\d+)</) || [])[1]);
  assert.deepEqual(subtotals, ['16', '4']);
  assert.match(html, /class="grand"><td>Total<\/td>.*?>20</);
});

test('without grouping there are no subtotals — only a grand total', () => {
  const html = buildReportHtml({ columns, rows, aggregates: { qty: 'sum' } });
  assert.equal(html.includes('Subtotal'), false);
  assert.match(html, /class="grand"/);
});

test('the labels layout emits one card per row instead of a table', () => {
  const html = buildReportHtml({ layout: 'labels', columns: ['product', 'qty'], rows });
  assert.equal((html.match(/class="label"/g) || []).length, 3);
  assert.equal(html.includes('<table>'), false);
  assert.match(html, /page-break-inside: avoid/, 'a label must not be split across pages');
});

test('a barcode column is rendered through the caller supplied encoder', () => {
  const calls = [];
  const html = buildReportHtml({
    columns: ['product'], rows,
    barcode: { col: 'product', svgFor: (v) => { calls.push(v); return `<svg data-v="${v}"></svg>`; } },
  });
  assert.deepEqual(calls, ['Bolt', 'Gear', 'Nut']);
  assert.match(html, /<th>product<\/th><th>product<\/th>/, 'the barcode gets its own column');
  assert.match(html, /<svg data-v="Bolt">/);
});

test('one unencodable value does not take the whole report down', () => {
  const html = buildReportHtml({
    columns: ['product'], rows,
    barcode: { col: 'product', svgFor: (v) => { if (v === 'Gear') throw new Error('nope'); return '<svg/>'; } },
  });
  assert.match(html, /bcErr/);
  assert.ok(html.includes('Nut'), 'the rows after the bad one still render');
});

test('values are escaped — a cell cannot become markup', () => {
  const html = buildReportHtml({
    title: '<script>alert(1)</script>',
    columns: ['a'],
    rows: [{ a: '<img src=x onerror=alert(1)>' }],
    notes: '</style><b>x',
  });
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('</style><b>'), false);
  assert.match(html, /&lt;img src=x/);
});

test('helpers behave at the edges', () => {
  assert.equal(cellText(null), '');
  assert.equal(cellText({ a: 1 }), '{"a":1}');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(reportFileName('Q1 / Sales: 2026'), 'Q1_Sales_2026.html');
  assert.equal(reportFileName(''), 'report.html');
  // No columns is a legitimate (if empty) report, not a crash.
  assert.match(buildReportHtml({ columns: [], rows: [] }), /0 rows/);
});

test('landscape and other page sizes reach the print CSS', () => {
  const html = buildReportHtml({ page: { size: 'Letter', orientation: 'landscape' } });
  assert.match(html, /@page \{ size: Letter landscape;/);
  // An unknown size falls back rather than emitting invalid CSS.
  assert.match(buildReportHtml({ page: { size: 'Tabloid' } }), /size: A4 portrait/);
});

test('min and max survive a column far larger than the engine call-stack limit', () => {
  // Math.min(...nums) throws RangeError somewhere past ~120k arguments.
  const rows = Array.from({ length: 300000 }, (_, i) => ({ v: i % 1000 === 7 ? -5 : i }));
  assert.equal(aggregate('min', rows, 'v'), -5);
  assert.equal(aggregate('max', rows, 'v'), 299999);
});
