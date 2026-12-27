import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTree, flattenTree, filterTree, allExpandableIds } from '../src/utils/schemaTree.js';

const model = {
  engine: 'sqlite', database: 'shop',
  schemas: [{
    name: 'main',
    tables: [
      { schema: 'main', name: 'orders', rowCount: 5, columns: [{ name: 'id', type: 'INTEGER', isPk: true, nullable: false }, { name: 'customer_id', type: 'INTEGER', isFk: true, nullable: false }], indexes: [{ name: 'idx_o', unique: false, columns: ['customer_id'] }], foreignKeys: [{ name: 'fk0', columns: ['customer_id'], refTable: 'customers', refColumns: ['id'], onDelete: 'CASCADE' }] },
      { schema: 'main', name: 'customers', rowCount: 2, columns: [{ name: 'id', type: 'INTEGER', isPk: true, nullable: false }], indexes: [], foreignKeys: [] },
    ],
    views: [{ schema: 'main', name: 'v_orders', columns: [{ name: 'id', type: 'INTEGER', nullable: true }] }],
    routines: [{ name: 'trg_x', type: 'trigger' }],
    sequences: [],
  }],
};

test('buildTree nests server → database → schema → groups → objects', () => {
  const roots = buildTree(model, 'Sample Shop');
  assert.equal(roots[0].type, 'server');
  const db = roots[0].children[0];
  assert.equal(db.type, 'database');
  const schema = db.children[0];
  assert.equal(schema.label, 'main');
  const groupLabels = schema.children.map((g) => g.label);
  assert.deepEqual(groupLabels, ['Tables', 'Views', 'Triggers']);
});

test('table children are lazy (thunk) and include columns + index/fk groups', () => {
  const roots = buildTree(model);
  const tablesGroup = roots[0].children[0].children[0].children[0]; // schema→Tables
  const orders = tablesGroup.children.find((n) => n.label === 'orders');
  assert.equal(typeof orders.children, 'function'); // lazy
  const kids = orders.children();
  assert.ok(kids.some((k) => k.type === 'column' && k.label === 'id'));
  assert.ok(kids.some((k) => k.type === 'group' && k.label === 'Indexes'));
  const fkGroup = kids.find((k) => k.label === 'Foreign Keys');
  assert.match(fkGroup.children[0].label, /customer_id → customers\(id\)/);
});

test('flattenTree only descends expanded nodes', () => {
  const roots = buildTree(model);
  const collapsed = flattenTree(roots, new Set());
  assert.equal(collapsed.length, 1); // just the server row
  const expanded = new Set(allExpandableIds(roots));
  const full = flattenTree(roots, expanded);
  assert.ok(full.length > 10);
  assert.ok(full.some((r) => r.node.label === 'orders'));
  assert.ok(full.some((r) => r.node.type === 'column' && r.node.label === 'customer_id'));
});

test('filterTree keeps only matching paths, auto-expanded', () => {
  const roots = buildTree(model);
  const rows = filterTree(roots, 'customers');
  const labels = rows.map((r) => r.node.label);
  assert.ok(labels.includes('customers'));
  assert.ok(!labels.includes('v_orders')); // non-matching sibling dropped
  // ancestors of the match are retained
  assert.ok(labels.includes('main') && labels.includes('shop'));
});

test('filterTree returns null for empty query', () => {
  assert.equal(filterTree(buildTree(model), '   '), null);
});
