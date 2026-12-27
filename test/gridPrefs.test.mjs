// Saved filters + named column layouts. localStorage is stubbed so these stay
// pure node tests (the UI-level tests live under test/ui/).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const {
  tableKey, loadFilters, saveFilter, deleteFilter,
  loadLayouts, saveLayout, deleteLayout, applyLayout,
} = await import('../src/utils/gridPrefs.js');

const SCOPE = tableKey(1, 'public', 'orders');
const cols = ['id', 'customer', 'total', 'created'].map((name) => ({ name }));

beforeEach(() => store.clear());

test('scope keys separate tables, schemas and connections', () => {
  assert.notEqual(tableKey(1, 'public', 'orders'), tableKey(2, 'public', 'orders'));
  assert.notEqual(tableKey(1, 'public', 'orders'), tableKey(1, 'sales', 'orders'));
  assert.equal(tableKey(1, 'public', 'orders'), tableKey(1, 'public', 'orders'));
});

test('a filter set round-trips with its sort, and blanks are dropped', () => {
  saveFilter(SCOPE, 'open', { customer: 'acme', total: '', created: null }, { col: 'created', dir: 'DESC' });
  const [f] = loadFilters(SCOPE);
  assert.equal(f.name, 'open');
  assert.deepEqual(f.filters, { customer: 'acme' });
  assert.deepEqual(f.sort, { col: 'created', dir: 'DESC' });
});

test('saving the same name replaces rather than duplicating', () => {
  saveFilter(SCOPE, 'open', { customer: 'a' });
  saveFilter(SCOPE, 'OPEN', { customer: 'b' });
  const list = loadFilters(SCOPE);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].filters, { customer: 'b' });
});

test('a blank name is refused, and delete removes just that one', () => {
  saveFilter(SCOPE, '  ', { customer: 'x' });
  assert.equal(loadFilters(SCOPE).length, 0);
  saveFilter(SCOPE, 'a', { customer: '1' });
  saveFilter(SCOPE, 'b', { customer: '2' });
  deleteFilter(SCOPE, 'a');
  assert.deepEqual(loadFilters(SCOPE).map((f) => f.name), ['b']);
});

test('one table\'s saved filters do not leak into another', () => {
  saveFilter(SCOPE, 'open', { customer: 'acme' });
  assert.equal(loadFilters(tableKey(1, 'public', 'invoices')).length, 0);
});

test('layouts round-trip and reorder + hide columns', () => {
  saveLayout(SCOPE, 'compact', { order: ['total', 'id'], hidden: ['created'] });
  const [l] = loadLayouts(SCOPE);
  assert.deepEqual(applyLayout(cols, l).map((c) => c.name), ['total', 'id', 'customer']);
});

test('a column the layout has never seen still appears', () => {
  const l = { order: ['id', 'total'], hidden: [] };
  const withNew = [...cols, { name: 'discount' }];
  const out = applyLayout(withNew, l).map((c) => c.name);
  assert.deepEqual(out.slice(0, 2), ['id', 'total']);
  assert.ok(out.includes('discount'), 'a new column must not vanish behind a stale layout');
  assert.equal(out.length, withNew.length);
});

test('a layout naming columns that no longer exist is harmless', () => {
  assert.deepEqual(
    applyLayout(cols, { order: ['gone', 'total'], hidden: ['alsogone'] }).map((c) => c.name),
    ['total', 'id', 'customer', 'created'],
  );
});

test('hiding every column falls back to showing them all', () => {
  assert.equal(applyLayout(cols, { hidden: cols.map((c) => c.name) }).length, cols.length);
});

test('no layout means the natural order, unchanged', () => {
  assert.deepEqual(applyLayout(cols, null), cols);
});

test('deleting the last entry clears the table out of storage', () => {
  saveLayout(SCOPE, 'only', { order: ['id'], hidden: [] });
  deleteLayout(SCOPE, 'only');
  assert.deepEqual(loadLayouts(SCOPE), []);
});
