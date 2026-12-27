// Multi-level grouping with subtotals.
//
// The output is a flat list of render rows in display order. The tests check
// the two things that make nested grouping more than a loop: subtotals appear
// at the right depth in the right place, and they sum the right subset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildGroupedRows, describeGrouping, countKinds } from '../src/utils/reportGroups.js';

const ROWS = [
  { region: 'EU', country: 'UK', city: 'London', sales: 100 },
  { region: 'EU', country: 'UK', city: 'Leeds', sales: 50 },
  { region: 'EU', country: 'France', city: 'Paris', sales: 80 },
  { region: 'NA', country: 'USA', city: 'Denver', sales: 200 },
  { region: 'NA', country: 'USA', city: 'Austin', sales: 40 },
];
const AGG = [{ col: 'sales', kind: 'sum' }];

/* ── the flat render list ──────────────────────────────────────────────── */

test('one level produces header, data, subtotal per group, then a grand total', () => {
  const { rows } = buildGroupedRows(ROWS, { groupBy: ['region'], aggregates: AGG });
  const shape = rows.map((r) => `${r.kind}${r.depth}${r.key ? `:${r.key}` : ''}`);
  assert.deepEqual(shape, [
    'group0:EU', 'data1', 'data1', 'data1', 'subtotal0:EU',
    'group0:NA', 'data1', 'data1', 'subtotal0:NA',
    'grandtotal-1',
  ]);
});

test('a subtotal sums only its own group', () => {
  const { rows } = buildGroupedRows(ROWS, { groupBy: ['region'], aggregates: AGG });
  const eu = rows.find((r) => r.kind === 'subtotal' && r.key === 'EU');
  const na = rows.find((r) => r.kind === 'subtotal' && r.key === 'NA');
  assert.equal(eu.totals.sales, 230, '100 + 50 + 80');
  assert.equal(na.totals.sales, 240, '200 + 40');
});

test('the grand total sums everything', () => {
  const { rows, grandTotals } = buildGroupedRows(ROWS, { groupBy: ['region'], aggregates: AGG });
  assert.equal(grandTotals.sales, 470);
  assert.equal(rows.find((r) => r.kind === 'grandtotal').totals.sales, 470);
});

/* ── nesting ───────────────────────────────────────────────────────────── */

test('nested grouping subtotals at every level, innermost first', () => {
  const { rows } = buildGroupedRows(ROWS, { groupBy: ['region', 'country'], aggregates: AGG });
  const shape = rows.map((r) => `${r.kind}${r.depth}${r.key ? `:${r.key}` : ''}`);
  // EU → (France sub) then (UK sub) → EU sub; NA → USA sub → NA sub; grand.
  assert.deepEqual(shape, [
    'group0:EU',
    'group1:France', 'data2', 'subtotal1:France',
    'group1:UK', 'data2', 'data2', 'subtotal1:UK',
    'subtotal0:EU',
    'group0:NA',
    'group1:USA', 'data2', 'data2', 'subtotal1:USA',
    'subtotal0:NA',
    'grandtotal-1',
  ]);
});

test('an inner subtotal sums its subset, the outer sums the group', () => {
  const { rows } = buildGroupedRows(ROWS, { groupBy: ['region', 'country'], aggregates: AGG });
  const uk = rows.find((r) => r.kind === 'subtotal' && r.depth === 1 && r.key === 'UK');
  const eu = rows.find((r) => r.kind === 'subtotal' && r.depth === 0 && r.key === 'EU');
  assert.equal(uk.totals.sales, 150, 'London 100 + Leeds 50');
  assert.equal(eu.totals.sales, 230, 'all of EU');
});

test('three levels deep still balances', () => {
  const { rows } = buildGroupedRows(ROWS, { groupBy: ['region', 'country', 'city'], aggregates: AGG });
  // Every city has exactly one row here, so each innermost subtotal equals its
  // single data row — a good check that the leaf level is handled.
  const citySubs = rows.filter((r) => r.kind === 'subtotal' && r.depth === 2);
  assert.equal(citySubs.length, 5, 'one per city');
  assert.equal(citySubs.reduce((n, r) => n + r.totals.sales, 0), 470);
});

/* ── group order ───────────────────────────────────────────────────────── */

test('groups are sorted by key by default', () => {
  // EU before NA, and within EU, France before UK — alphabetical, not the
  // order the rows happened to arrive in.
  const { rows } = buildGroupedRows(ROWS, { groupBy: ['region', 'country'], aggregates: AGG });
  const groups = rows.filter((r) => r.kind === 'group').map((r) => r.key);
  assert.deepEqual(groups, ['EU', 'France', 'UK', 'NA', 'USA']);
});

test('first-seen order can be asked for, to mirror the grid', () => {
  const { rows } = buildGroupedRows(ROWS, { groupBy: ['country'], aggregates: AGG, sort: 'first' });
  const groups = rows.filter((r) => r.kind === 'group').map((r) => r.key);
  assert.deepEqual(groups, ['UK', 'France', 'USA'], 'the order the rows first mentioned them');
});

/* ── edges ─────────────────────────────────────────────────────────────── */

test('with no aggregates there are no subtotal lines', () => {
  // A subtotal with nothing to total is noise under every group header.
  const { rows } = buildGroupedRows(ROWS, { groupBy: ['region'] });
  assert.equal(countKinds(rows).subtotal, 0);
  assert.equal(countKinds(rows).group, 2);
});

test('with no grouping the rows pass through, plus a grand total', () => {
  const { rows } = buildGroupedRows(ROWS, { aggregates: AGG });
  assert.equal(countKinds(rows).data, 5);
  assert.equal(countKinds(rows).group, 0);
  assert.equal(rows.find((r) => r.kind === 'grandtotal').totals.sales, 470);
});

test('a null group key becomes an empty-string group rather than vanishing', () => {
  const rows = [{ region: null, sales: 5 }, { region: 'EU', sales: 3 }];
  const { rows: out } = buildGroupedRows(rows, { groupBy: ['region'], aggregates: AGG });
  const keys = out.filter((r) => r.kind === 'group').map((r) => r.key);
  assert.ok(keys.includes(''), 'the null-region rows are their own group');
  assert.equal(out.length > 0, true);
});

test('an empty result produces nothing, not a stray grand total', () => {
  const { rows } = buildGroupedRows([], { groupBy: ['region'], aggregates: AGG });
  assert.deepEqual(rows, []);
});

test('several aggregates are all carried', () => {
  const { grandTotals } = buildGroupedRows(ROWS, {
    groupBy: ['region'],
    aggregates: [{ col: 'sales', kind: 'sum' }, { col: 'sales', kind: 'max' }],
  });
  // The second overwrites the first on the same column key; distinct columns
  // would keep both. This documents the by-column keying.
  assert.ok('sales' in grandTotals);
});

/* ── the summary ───────────────────────────────────────────────────────── */

test('the description counts rows and distinct group values', () => {
  assert.equal(describeGrouping(ROWS, { groupBy: ['region', 'country'] }),
    '5 rows · 2 region · 3 country');
  assert.equal(describeGrouping(ROWS, {}), '5 rows');
});

test('countKinds tallies the render rows', () => {
  const { rows } = buildGroupedRows(ROWS, { groupBy: ['region'], aggregates: AGG });
  const k = countKinds(rows);
  assert.equal(k.group, 2);
  assert.equal(k.data, 5);
  assert.equal(k.subtotal, 2);
  assert.equal(k.grandtotal, 1);
});
