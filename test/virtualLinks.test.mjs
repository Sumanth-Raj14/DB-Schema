import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeVfks,
  mergeWithReal,
  linksFor,
  joinCondition,
} from '../src/utils/virtualLinks.js';

/* A two-table model in relationalModel.js shape. `orders.customer_id` really is
   a database-level FK; `orders.shipper_code` is not. */
const model = () => [
  {
    name: 'orders',
    schema: 'public',
    columns: [{ name: 'id' }, { name: 'customer_id' }, { name: 'shipper_code' }],
    foreignKeys: [{
      name: 'orders_customer_fk',
      columns: ['customer_id'],
      refSchema: 'public',
      refTable: 'customers',
      refColumns: ['id'],
      onDelete: 'CASCADE',
      onUpdate: null,
    }],
  },
  { name: 'customers', schema: 'public', columns: [{ name: 'id' }], foreignKeys: [] },
];

const row = (id, ft, fc, tt, tc) => ({
  id, connection_id: 1, database: 'app',
  from_table: ft, from_column: fc, to_table: tt, to_column: tc,
});

test('normalizeVfks maps the server row shape and drops half-filled rows', () => {
  const out = normalizeVfks([
    row(7, ' orders ', 'shipper_code', 'shippers', 'code'),
    row(8, 'orders', '', 'shippers', 'code'),
    null,
  ]);
  assert.deepEqual(out, [{ id: 7, fromTable: 'orders', fromColumn: 'shipper_code', toTable: 'shippers', toColumn: 'code' }]);
});

test('normalizeVfks is idempotent on already-normalized links', () => {
  const once = normalizeVfks([row(1, 'a', 'b', 'c', 'd')]);
  assert.deepEqual(normalizeVfks(once), once);
});

test('a virtual link duplicating a real one does not produce a second relationship', () => {
  // The user drew on the ERD the same relationship the database already enforces.
  const merged = mergeWithReal(model(), normalizeVfks([row(1, 'orders', 'customer_id', 'customers', 'id')]));
  const orders = merged.find((t) => t.name === 'orders');
  assert.equal(orders.foreignKeys.length, 1);
  assert.equal(orders.foreignKeys[0].virtual, false);
  // The enforced constraint survives intact — its cascade rule is not lost to a
  // virtual entry that knows nothing about it.
  assert.equal(orders.foreignKeys[0].onDelete, 'CASCADE');
});

test('a virtual link to a table that no longer exists is dropped', () => {
  const merged = mergeWithReal(model(), normalizeVfks([row(2, 'orders', 'shipper_code', 'shippers', 'code')]));
  const orders = merged.find((t) => t.name === 'orders');
  assert.equal(orders.foreignKeys.length, 1);
  assert.equal(orders.foreignKeys.every((fk) => fk.refTable === 'customers'), true);
});

test('dropDangling:false keeps a link whose target is outside the given model', () => {
  // The data editor holds only the open table, so it has nothing to check against.
  const merged = mergeWithReal([model()[0]], normalizeVfks([row(2, 'orders', 'shipper_code', 'shippers', 'code')]), { dropDangling: false });
  const virt = merged[0].foreignKeys.filter((fk) => fk.virtual);
  assert.equal(virt.length, 1);
  assert.equal(virt[0].refTable, 'shippers');
  assert.equal(virt[0].refSchema, null); // unknown — the target is not in the model
});

test('duplicate virtual links collapse to one', () => {
  const merged = mergeWithReal(model(), normalizeVfks([
    row(3, 'orders', 'shipper_code', 'customers', 'id'),
    row(4, 'orders', 'shipper_code', 'customers', 'id'),
  ]));
  assert.equal(merged.find((t) => t.name === 'orders').foreignKeys.filter((fk) => fk.virtual).length, 1);
});

test('a virtual link from an unknown table is dropped', () => {
  const merged = mergeWithReal(model(), normalizeVfks([row(5, 'ghosts', 'x', 'customers', 'id')]));
  assert.equal(merged.length, 2);
  assert.equal(merged.flatMap((t) => t.foreignKeys).filter((fk) => fk.virtual).length, 0);
});

test('merging does not mutate the model it was given', () => {
  const m = model();
  mergeWithReal(m, normalizeVfks([row(6, 'orders', 'id', 'customers', 'id')]));
  assert.equal(m[0].foreignKeys.length, 1);
  assert.equal('virtual' in m[0].foreignKeys[0], false);
});

test('linksFor reports outgoing and incoming links, tagged', () => {
  const merged = mergeWithReal(model(), normalizeVfks([row(9, 'customers', 'id', 'orders', 'id')]));
  const orders = linksFor('orders', merged);
  assert.equal(orders.outgoing.length, 1);
  assert.equal(orders.outgoing[0].toTable, 'customers');
  assert.equal(orders.outgoing[0].virtual, false);
  assert.equal(orders.outgoing[0].toSchema, 'public');
  assert.equal(orders.incoming.length, 1);
  assert.equal(orders.incoming[0].virtual, true);
  assert.equal(orders.incoming[0].fromTable, 'customers');
});

test('linksFor accepts a table object and an unknown table', () => {
  const merged = mergeWithReal(model(), []);
  assert.equal(linksFor(merged[0], merged).outgoing.length, 1);
  assert.deepEqual(linksFor('nope', merged), { outgoing: [], incoming: [] });
});

test('a self-referencing virtual link is outgoing, not incoming', () => {
  const merged = mergeWithReal(model(), normalizeVfks([row(10, 'orders', 'id', 'orders', 'id')]));
  const l = linksFor('orders', merged);
  assert.equal(l.outgoing.filter((x) => x.virtual).length, 1);
  assert.equal(l.incoming.length, 0);
});

test('joinCondition quotes by wire protocol, not by product name', () => {
  const link = { fromTable: 'orders', fromColumn: 'shipper_code', toTable: 'shippers', toColumn: 'code' };
  assert.equal(joinCondition(link, 'mariadb'), '`orders`.`shipper_code` = `shippers`.`code`');
  assert.equal(joinCondition(link, 'synapse'), '[orders].[shipper_code] = [shippers].[code]');
  assert.equal(joinCondition(link, 'redshift'), '"orders"."shipper_code" = "shippers"."code"');
  assert.equal(joinCondition(link, undefined), '"orders"."shipper_code" = "shippers"."code"');
});

test('joinCondition escapes an identifier that carries the quote character', () => {
  // Without escaping this closes the quote early and the rest becomes syntax.
  const link = { fromTable: 'we"ird', fromColumn: 'a', toTable: 't', toColumn: 'b' };
  assert.equal(joinCondition(link, 'postgresql'), '"we""ird"."a" = "t"."b"');
});
