// Reverse foreign-key navigation: what points AT this table.
// Forward navigation existed; this is the direction people actually use —
// "show me this customer's orders".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  incomingReferences, childFilterFor, describeReference, groupByTable,
} from '../src/utils/references.js';

const MODEL = {
  schemas: [{
    name: 'public',
    views: [],
    tables: [
      { name: 'customers', schema: 'public', primaryKey: ['id'], foreignKeys: [] },
      {
        name: 'orders', schema: 'public', primaryKey: ['id'],
        foreignKeys: [{ name: 'fk_o_c', columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }],
      },
      {
        name: 'invoices', schema: 'public', primaryKey: ['id'],
        foreignKeys: [
          // Two different ways in to the same parent.
          { name: 'fk_i_bill', columns: ['bill_to'], refTable: 'customers', refColumns: ['id'] },
          { name: 'fk_i_ship', columns: ['ship_to'], refTable: 'customers', refColumns: ['id'] },
        ],
      },
      {
        name: 'line_items', schema: 'public', primaryKey: ['id'],
        foreignKeys: [{ name: 'fk_li_o', columns: ['order_id'], refTable: 'orders', refColumns: ['id'] }],
      },
      {
        name: 'shipments', schema: 'public', primaryKey: ['id'],
        // A composite reference — cannot be followed by a one-column filter.
        foreignKeys: [{ name: 'fk_s', columns: ['a', 'b'], refTable: 'orders', refColumns: ['x', 'y'] }],
      },
    ],
  }],
};

test('finds the tables that reference a parent', () => {
  const refs = incomingReferences(MODEL, 'customers');
  assert.deepEqual(refs.map((r) => `${r.table}.${r.columns[0]}`).sort(),
    ['invoices.bill_to', 'invoices.ship_to', 'orders.customer_id']);
});

test('a table with no incoming references returns none', () => {
  assert.deepEqual(incomingReferences(MODEL, 'line_items'), []);
});

test('matching is case-insensitive', () => {
  assert.equal(incomingReferences(MODEL, 'CUSTOMERS').length, 3);
});

test('the order is stable, so the menu does not reshuffle', () => {
  const a = incomingReferences(MODEL, 'customers').map(describeReference);
  const b = incomingReferences(MODEL, 'customers').map(describeReference);
  assert.deepEqual(a, b);
  assert.deepEqual(a, ['invoices.bill_to', 'invoices.ship_to', 'orders.customer_id']);
});

test('a flat {tables:[...]} model works too', () => {
  const flat = { tables: MODEL.schemas[0].tables };
  assert.equal(incomingReferences(flat, 'orders').length, 2);
});

test('a schema-qualified reference respects the schema', () => {
  const twoSchemas = {
    tables: [
      { name: 'a', schema: 'x', foreignKeys: [{ columns: ['t_id'], refTable: 't', refSchema: 'x', refColumns: ['id'] }] },
      { name: 'b', schema: 'y', foreignKeys: [{ columns: ['t_id'], refTable: 't', refSchema: 'y', refColumns: ['id'] }] },
    ],
  };
  // Two different tables named "t" must not both claim the reference.
  assert.deepEqual(incomingReferences(twoSchemas, 't', 'x').map((r) => r.table), ['a']);
  assert.deepEqual(incomingReferences(twoSchemas, 't', 'y').map((r) => r.table), ['b']);
});

test('a virtual (user-declared) reference is included and marked', () => {
  const m = {
    tables: [{
      name: 'notes', schema: 'public',
      foreignKeys: [{ columns: ['cust'], refTable: 'customers', refColumns: ['id'], virtual: true }],
    }],
  };
  const [r] = incomingReferences(m, 'customers');
  assert.equal(r.viaVirtual, true);
  assert.match(describeReference(r), /virtual/);
});

test('an empty or malformed model does not throw', () => {
  assert.deepEqual(incomingReferences(null, 'x'), []);
  assert.deepEqual(incomingReferences({}, 'x'), []);
  assert.deepEqual(incomingReferences({ schemas: [{ tables: [{ name: 'a' }] }] }, 'x'), []);
});

/* ── following a reference ─────────────────────────────────────────────── */

test('childFilterFor builds the filter for a parent row', () => {
  const [ref] = incomingReferences(MODEL, 'customers').filter((r) => r.table === 'orders');
  assert.deepEqual(childFilterFor(ref, { id: 42, name: 'Ada' }),
    { col: 'customer_id', value: 42, schema: 'public' });
});

test('childFilterFor is case-insensitive about the parent column', () => {
  const [ref] = incomingReferences(MODEL, 'customers').filter((r) => r.table === 'orders');
  assert.equal(childFilterFor(ref, { ID: 7 }).value, 7);
});

test('a NULL parent key is refused', () => {
  // It matches nothing by definition, so the link would open an empty grid and
  // look broken.
  const [ref] = incomingReferences(MODEL, 'customers').filter((r) => r.table === 'orders');
  assert.equal(childFilterFor(ref, { id: null }), null);
  assert.equal(childFilterFor(ref, { name: 'no id here' }), null);
});

test('a composite reference is refused rather than half-applied', () => {
  // The grid filter addresses one column; filtering on half a key would show
  // rows that do not belong to this parent.
  const [ref] = incomingReferences(MODEL, 'orders').filter((r) => r.table === 'shipments');
  assert.equal(childFilterFor(ref, { x: 1, y: 2 }), null);
});

test('childFilterFor handles missing input', () => {
  assert.equal(childFilterFor(null, {}), null);
  assert.equal(childFilterFor({ columns: ['a'], refColumns: ['b'] }, null), null);
});

/* ── grouping ──────────────────────────────────────────────────────────── */

test('groupByTable collapses several FKs to one child table', () => {
  const groups = groupByTable(incomingReferences(MODEL, 'customers'));
  assert.equal(groups.length, 2, 'invoices appears once despite two foreign keys');
  const invoices = groups.find((g) => g.table === 'invoices');
  assert.equal(invoices.refs.length, 2);
});

test('groupByTable keeps same-named tables in different schemas apart', () => {
  const refs = [
    { table: 't', schema: 'x', columns: ['a'], refColumns: ['id'] },
    { table: 't', schema: 'y', columns: ['a'], refColumns: ['id'] },
  ];
  assert.equal(groupByTable(refs).length, 2);
});

test('groupByTable handles nothing', () => {
  assert.deepEqual(groupByTable([]), []);
  assert.deepEqual(groupByTable(null), []);
});
