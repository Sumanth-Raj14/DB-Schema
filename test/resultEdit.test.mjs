// Deciding when a query result may be edited in place.
//
// Every test here is really about REFUSING. Letting someone edit a joined or
// aggregated result means writing to a table they did not name, and that is the
// failure mode that loses data — so the refusals carry more weight than the
// happy path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  resultEditability, singleSourceTable, hasAggregatesOrExpressions, pkFor, editableColumns,
} from '../src/utils/resultEdit.js';

const TABLES = [
  {
    name: 'orders', schema: 'public', type: 'TABLE',
    primaryKey: ['id'],
    columns: [{ name: 'id' }, { name: 'total' }, { name: 'customer_id' }],
  },
  {
    name: 'logs', schema: 'public', type: 'TABLE',
    primaryKey: [],                              // no key at all
    columns: [{ name: 'msg' }],
  },
  {
    name: 'composite', schema: 'public', type: 'TABLE',
    primaryKey: ['a', 'b'],
    columns: [{ name: 'a' }, { name: 'b' }, { name: 'v' }],
  },
  { name: 'v_orders', schema: 'public', type: 'VIEW', primaryKey: ['id'], columns: [{ name: 'id' }] },
];

/* ── source detection ──────────────────────────────────────────────────── */

test('a plain SELECT names one table', () => {
  assert.deepEqual(singleSourceTable('SELECT * FROM orders'), { schema: null, name: 'orders' });
  assert.deepEqual(singleSourceTable('SELECT * FROM public.orders'), { schema: 'public', name: 'orders' });
});

test('quoted and bracketed identifiers are unwrapped', () => {
  assert.deepEqual(singleSourceTable('SELECT * FROM "public"."orders"'), { schema: 'public', name: 'orders' });
  assert.deepEqual(singleSourceTable('SELECT * FROM [orders]'), { schema: null, name: 'orders' });
});

test('a join has no single source', () => {
  assert.equal(singleSourceTable('SELECT * FROM a JOIN b ON a.id = b.a_id'), null);
  assert.equal(singleSourceTable('SELECT * FROM a LEFT JOIN b ON 1=1'), null);
});

test('an old-style comma join has no single source', () => {
  assert.equal(singleSourceTable('SELECT * FROM a, b WHERE a.id = b.a_id'), null);
});

test('a comma AFTER the from clause is not a join', () => {
  // "ORDER BY a, b" must not be mistaken for a second table.
  assert.deepEqual(singleSourceTable('SELECT * FROM orders ORDER BY id, total'),
    { schema: null, name: 'orders' });
});

test('unions, CTEs and subqueries have no single source', () => {
  assert.equal(singleSourceTable('SELECT * FROM a UNION SELECT * FROM b'), null);
  assert.equal(singleSourceTable('WITH x AS (SELECT 1) SELECT * FROM x'), null);
  assert.equal(singleSourceTable('SELECT * FROM (SELECT * FROM a) t'), null);
});

test('a non-SELECT has no single source', () => {
  assert.equal(singleSourceTable('UPDATE orders SET total = 1'), null);
  assert.equal(singleSourceTable(''), null);
});

/* ── computed columns ──────────────────────────────────────────────────── */

test('SELECT * and a plain column list are not computed', () => {
  assert.equal(hasAggregatesOrExpressions('SELECT * FROM t'), false);
  assert.equal(hasAggregatesOrExpressions('SELECT id, total FROM t'), false);
});

test('an aggregate or expression is detected', () => {
  assert.equal(hasAggregatesOrExpressions('SELECT count(*) FROM t'), true);
  assert.equal(hasAggregatesOrExpressions('SELECT total * 2 FROM t'), true);
  assert.equal(hasAggregatesOrExpressions("SELECT a || b FROM t"), true);
  assert.equal(hasAggregatesOrExpressions('SELECT upper(name) FROM t'), true);
});

/* ── the decision ──────────────────────────────────────────────────────── */

test('SELECT * from a keyed table is editable', () => {
  const r = resultEditability('SELECT * FROM orders', ['id', 'total', 'customer_id'], TABLES);
  assert.equal(r.editable, true);
  assert.equal(r.table, 'orders');
  assert.deepEqual(r.pkCols, ['id']);
});

test('a column list including the key is editable', () => {
  const r = resultEditability('SELECT id, total FROM orders', ['id', 'total'], TABLES);
  assert.equal(r.editable, true);
});

test('WITHOUT the key in the results it is refused, and the message says what to add', () => {
  const r = resultEditability('SELECT total FROM orders', ['total'], TABLES);
  assert.equal(r.editable, false);
  assert.match(r.reason, /Add id/);
});

test('a table with no primary key is refused', () => {
  const r = resultEditability('SELECT * FROM logs', ['msg'], TABLES);
  assert.equal(r.editable, false);
  assert.match(r.reason, /no primary key/);
});

test('a view is refused, and says why', () => {
  // A view may not be updatable, and finding out by trying loses the edit.
  const r = resultEditability('SELECT * FROM v_orders', ['id'], TABLES);
  assert.equal(r.editable, false);
  assert.match(r.reason, /view/i);
});

test('a join is refused', () => {
  const r = resultEditability('SELECT a.x FROM orders a JOIN logs b ON 1=1', ['x'], TABLES);
  assert.equal(r.editable, false);
  assert.match(r.reason, /one table/);
});

test('an aggregate is refused', () => {
  const r = resultEditability('SELECT count(*) FROM orders', ['count'], TABLES);
  assert.equal(r.editable, false);
  assert.match(r.reason, /computed/);
});

test('an unknown table is refused', () => {
  const r = resultEditability('SELECT * FROM nowhere', ['x'], TABLES);
  assert.equal(r.editable, false);
  assert.match(r.reason, /not a table/);
});

test('a composite key must be fully present', () => {
  const both = resultEditability('SELECT a, b, v FROM composite', ['a', 'b', 'v'], TABLES);
  assert.equal(both.editable, true);
  const partial = resultEditability('SELECT a, v FROM composite', ['a', 'v'], TABLES);
  assert.equal(partial.editable, false);
  assert.match(partial.reason, /\bb\b/);
});

test('key matching is case-insensitive', () => {
  const r = resultEditability('SELECT * FROM ORDERS', ['ID', 'TOTAL'], TABLES);
  assert.equal(r.editable, true);
});

/* ── row addressing ────────────────────────────────────────────────────── */

test('pkFor extracts the key values', () => {
  assert.deepEqual(pkFor({ id: 7, total: 5 }, ['id']), { id: 7 });
  assert.deepEqual(pkFor({ a: 1, b: 2, v: 3 }, ['a', 'b']), { a: 1, b: 2 });
});

test('pkFor is case-insensitive about the column name', () => {
  assert.deepEqual(pkFor({ ID: 7 }, ['id']), { id: 7 });
});

test('pkFor refuses a row whose key is NULL or absent', () => {
  // A NULL key cannot address a row, and guessing would update the wrong one.
  assert.equal(pkFor({ id: null }, ['id']), null);
  assert.equal(pkFor({ total: 5 }, ['id']), null);
});

test('the key columns themselves are not editable', () => {
  // Editing a key in place would silently move the row.
  assert.deepEqual(editableColumns(['id', 'total', 'note'], ['id']), ['total', 'note']);
  assert.deepEqual(editableColumns(['A', 'B', 'v'], ['a', 'b']), ['v']);
});
