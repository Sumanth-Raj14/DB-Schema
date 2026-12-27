import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapPostgresCatalog, normPgAction } from '../server/introspectPg.js';
import { buildRelationalSchema, computeRelationships } from '../src/utils/relationalModel.js';

// Representative catalog rows spanning two schemas (public + sales), a view,
// a composite FK, a composite PK, a unique constraint, and a sequence.
const sets = {
  tables: [
    { schema: 'public', name: 'customers', kind: 'table', rowcount: 1200 },
    { schema: 'public', name: 'active_customers', kind: 'view', rowcount: 0 },
    { schema: 'sales', name: 'orders', kind: 'table', rowcount: 50000 },
    { schema: 'sales', name: 'order_items', kind: 'table', rowcount: 90000 },
    { schema: 'sales', name: 'mv_revenue', kind: 'matview', rowcount: 12 },
  ],
  columns: [
    { schema: 'public', table: 'customers', name: 'id', data_type: 'integer', udt_name: 'int4', is_nullable: 'NO', column_default: "nextval('customers_id_seq')", ordinal: 1 },
    { schema: 'public', table: 'customers', name: 'email', data_type: 'character varying', udt_name: 'varchar', is_nullable: 'NO', char_max_length: 255, ordinal: 2 },
    { schema: 'sales', table: 'orders', name: 'id', data_type: 'integer', udt_name: 'int4', is_nullable: 'NO', ordinal: 1 },
    { schema: 'sales', table: 'orders', name: 'customer_id', data_type: 'integer', udt_name: 'int4', is_nullable: 'NO', ordinal: 2 },
    { schema: 'sales', table: 'order_items', name: 'order_id', data_type: 'integer', udt_name: 'int4', is_nullable: 'NO', ordinal: 1 },
    { schema: 'sales', table: 'order_items', name: 'product_id', data_type: 'integer', udt_name: 'int4', is_nullable: 'NO', ordinal: 2 },
  ],
  pks: [
    { schema: 'public', table: 'customers', column: 'id' },
    { schema: 'sales', table: 'orders', column: 'id' },
    { schema: 'sales', table: 'order_items', column: 'order_id' },
    { schema: 'sales', table: 'order_items', column: 'product_id' },
  ],
  fks: [
    { constraint: 'orders_customer_fk', schema: 'sales', table: 'orders', column: 'customer_id', ref_schema: 'public', ref_table: 'customers', ref_column: 'id', ordinal: 1, on_delete: 'CASCADE', on_update: 'NO ACTION' },
    { constraint: 'oi_order_fk', schema: 'sales', table: 'order_items', column: 'order_id', ref_schema: 'sales', ref_table: 'orders', ref_column: 'id', ordinal: 1, on_delete: 'CASCADE', on_update: 'NO ACTION' },
  ],
  uniques: [
    { constraint: 'customers_email_key', schema: 'public', table: 'customers', column: 'email' },
  ],
  indexes: [
    { schema: 'sales', table: 'orders', name: 'idx_orders_customer', column: 'customer_id', is_unique: false, is_primary: false, ordinal: 1 },
  ],
  sequences: [
    { schema: 'public', name: 'customers_id_seq' },
  ],
  enums: [
    { schema: 'public', name: 'order_status', label: 'pending', ord: 1 },
    { schema: 'public', name: 'order_status', label: 'paid', ord: 2 },
    { schema: 'public', name: 'order_status', label: 'shipped', ord: 3 },
  ],
};

test('normPgAction collapses NO ACTION to null, upper-cases the rest', () => {
  assert.equal(normPgAction('NO ACTION'), null);
  assert.equal(normPgAction('cascade'), 'CASCADE');
  assert.equal(normPgAction(null), null);
});

test('mapPostgresCatalog discovers all non-system schemas', () => {
  const out = mapPostgresCatalog(sets);
  assert.deepEqual(out.schemas, ['public', 'sales']);
  assert.equal(out.tables.length, 5);
});

test('mapPostgresCatalog classifies tables, views and materialized views', () => {
  const out = mapPostgresCatalog(sets);
  const byName = Object.fromEntries(out.tables.map((t) => [t.name, t]));
  assert.equal(byName.customers.type, 'BASE TABLE');
  assert.equal(byName.active_customers.type, 'VIEW');
  assert.equal(byName.mv_revenue.type, 'MATERIALIZED VIEW');
  assert.equal(byName.customers.rowCount, 1200);
});

test('mapPostgresCatalog captures PKs, FKs with cascade rules, uniques, autoincrement', () => {
  const out = mapPostgresCatalog(sets);
  const orders = out.tables.find((t) => t.name === 'orders');
  const fk = orders.foreignKeys[0];
  assert.equal(fk.refSchema, 'public');
  assert.equal(fk.refTable, 'customers');
  assert.equal(fk.onDelete, 'CASCADE');
  assert.equal(fk.onUpdate, null);

  const oi = out.tables.find((t) => t.name === 'order_items');
  assert.deepEqual(oi.primaryKey.sort(), ['order_id', 'product_id']); // composite PK

  const customers = out.tables.find((t) => t.name === 'customers');
  assert.ok(customers.uniques.some((u) => u.columns.includes('email')));
  assert.equal(customers.columns.find((c) => c.name === 'id').isAutoIncrement, true);
  assert.equal(customers.columns.find((c) => c.name === 'email').isUnique, true);
});

test('mapPostgresCatalog groups enum labels in sort order', () => {
  const out = mapPostgresCatalog(sets);
  const en = out.enums.find((e) => e.name === 'order_status');
  assert.ok(en);
  assert.deepEqual(en.values, ['pending', 'paid', 'shipped']);
  assert.equal(en.schema, 'public');
});

test('enums flow into the model schema namespace', () => {
  const model = buildRelationalSchema({ ...mapPostgresCatalog(sets), engine: 'postgresql', database: 'shop', routines: [], extensions: [{ name: 'uuid-ossp', version: '1.1' }] }, { engine: 'postgresql' });
  const pub = model.schemas.find((s) => s.name === 'public');
  assert.ok(pub.enums.some((e) => e.name === 'order_status'));
  assert.deepEqual(model.extensions, [{ name: 'uuid-ossp', version: '1.1' }]);
});

test('cross-schema FK resolves into a relationship edge end-to-end', () => {
  const raw = { ...mapPostgresCatalog(sets), engine: 'postgresql', database: 'shop', routines: [] };
  const model = buildRelationalSchema(raw, { engine: 'postgresql' });
  // Two schemas become two namespaces in the tree.
  assert.deepEqual(model.schemas.map((s) => s.name), ['public', 'sales']);
  const edges = computeRelationships(model);
  const cross = edges.find((e) => e.fromTable === 'orders' && e.toTable === 'customers');
  assert.ok(cross, 'sales.orders → public.customers edge resolved across schemas');
  assert.equal(cross.fromSchema, 'sales');
  assert.equal(cross.toSchema, 'public');
  assert.equal(cross.onDelete, 'CASCADE');
});
