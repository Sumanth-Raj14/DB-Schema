// Calculated fields and multi-level grouping wired into the report builder.
//
// The engines are tested in depth elsewhere (calcExpr, reportGroups). These
// tests check the INTEGRATION: that a calculated column reaches the rendered
// document, that multi-level grouping produces nested subtotals in the HTML,
// and — the thing most likely to regress — that the old single-group path is
// untouched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCalculated, buildReportHtml } from '../src/utils/reportBuild.js';

const ROWS = [
  { region: 'EU', country: 'UK', sales: 100 },
  { region: 'EU', country: 'FR', sales: 80 },
  { region: 'NA', country: 'US', sales: 200 },
];
const COLS = ['region', 'country', 'sales'];

/* ── calculated fields ─────────────────────────────────────────────────── */

test('a calculated field is added to every row and to the column list', () => {
  const { rows, columns } = applyCalculated(ROWS, COLS, [{ name: 'tax', expr: 'round(sales * 0.2, 2)' }]);
  assert.deepEqual(columns, ['region', 'country', 'sales', 'tax']);
  assert.deepEqual(rows.map((r) => r.tax), [20, 16, 40]);
  // The source rows are not mutated.
  assert.equal(ROWS[0].tax, undefined);
});

test('a field can reference an earlier calculated field is NOT assumed', () => {
  // Each field is compiled against the ORIGINAL row, so ordering between two
  // calculated fields does not create a hidden dependency to get wrong.
  const { rows } = applyCalculated(ROWS, COLS, [
    { name: 'a', expr: 'sales * 2' },
    { name: 'b', expr: 'sales * 3' },
  ]);
  assert.deepEqual(rows.map((r) => [r.a, r.b]), [[200, 300], [160, 240], [400, 600]]);
});

test('runtime parameters feed the expressions', () => {
  const { rows } = applyCalculated(ROWS, COLS,
    [{ name: 'big', expr: 'sales > :cut' }], { cut: 90 });
  assert.deepEqual(rows.map((r) => r.big), [true, false, true]);
});

test('a broken field is reported, not thrown, and does not stop the others', () => {
  const { rows, columns, errors } = applyCalculated(ROWS, COLS, [
    { name: 'ok', expr: 'sales + 1' },
    { name: 'bad', expr: 'sales * ' },
  ]);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].name, 'bad');
  assert.ok(columns.includes('ok'));
  assert.ok(!columns.includes('bad'), 'the broken field adds no column');
  assert.equal(rows[0].ok, 101);
});

test('a per-row evaluation failure becomes a blank cell, not a crash', () => {
  // substr on a null is fine (→ ''), but force a divide that yields null.
  const { rows } = applyCalculated([{ n: 0 }, { n: 4 }], ['n'], [{ name: 'inv', expr: '100 / n' }]);
  assert.equal(rows[0].inv, null, 'division by zero → null, per calcExpr');
  assert.equal(rows[1].inv, 25);
});

test('no calculated fields leaves the rows and columns exactly as given', () => {
  const r = applyCalculated(ROWS, COLS, []);
  assert.equal(r.rows, ROWS);
  assert.equal(r.columns, COLS);
  assert.deepEqual(r.errors, []);
});

/* ── the calculated column reaches the document ────────────────────────── */

test('a calculated column renders in the report', () => {
  const { rows, columns } = applyCalculated(ROWS, COLS, [{ name: 'tax', expr: 'sales * 0.2' }]);
  const html = buildReportHtml({ title: 'T', columns, rows });
  assert.match(html, /<th>tax<\/th>/);
  assert.match(html, />20<\/td>/);
});

/* ── multi-level grouping ──────────────────────────────────────────────── */

test('an array groupBy of 2+ produces nested subtotals and a grand total', () => {
  const html = buildReportHtml({
    title: 'T', columns: COLS, rows: ROWS,
    groupBy: ['region', 'country'], aggregates: { sales: 'sum' },
  });
  assert.match(html, /class="grand"/, 'grand total present');
  assert.match(html, /Subtotal \(UK\)/, 'inner subtotal by country');
  assert.match(html, /Subtotal \(EU\)/, 'outer subtotal by region');
  // The nested header is indented.
  assert.match(html, /&nbsp;/);
  assert.match(html, /grouped by region › country/, 'the meta line names both levels');
});

test('a single-element array groupBy behaves like the old string form', () => {
  const asArray = buildReportHtml({ title: 'T', columns: COLS, rows: ROWS, groupBy: ['region'], aggregates: { sales: 'sum' } });
  const asString = buildReportHtml({ title: 'T', columns: COLS, rows: ROWS, groupBy: 'region', aggregates: { sales: 'sum' } });
  // Same grouping content (the meta join for one level is just the name).
  assert.match(asArray, /region: EU/);
  assert.match(asString, /region: EU/);
  assert.match(asArray, /Subtotal \(EU\)/);
});

test('the old single-string grouping path is unchanged', () => {
  // The regression guard: everything that worked before multi-level existed
  // must still work identically.
  const html = buildReportHtml({ title: 'T', columns: COLS, rows: ROWS, groupBy: 'region', aggregates: { sales: 'sum' } });
  assert.match(html, /class="grp"/);
  assert.match(html, /region: EU/);
  assert.match(html, /class="tot"/, 'subtotal row');
  assert.match(html, /class="grand"/);
  assert.match(html, /grouped by region/);
});

test('no grouping still renders a plain table', () => {
  const html = buildReportHtml({ title: 'T', columns: COLS, rows: ROWS });
  assert.match(html, /<table>/);
  assert.ok(!html.includes('class="grp"'));
});
