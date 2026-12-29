import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toDBML, fromDBML } from '../src/utils/formats/dbml.js';
import { exportDBML } from '../src/utils/diagramExport.js';

const measurements = [
  { id: 'users', objType: 'table' },
  { id: 'orders', objType: 'table' },
];
const rows = [
  { sub: 'users', key: 'id', dtype: 'i32', pk: true, nn: true },
  { sub: 'users', key: 'email', dtype: 'u16', uq: true, nn: true },
  { sub: 'orders', key: 'id', dtype: 'i32', pk: true },
  { sub: 'orders', key: 'user_id', dtype: 'i32', fk: 'users(id)' },
];

test('toDBML: Table blocks + Ref line for a 2-table schema with a FK', () => {
  const dbml = toDBML(measurements, rows);
  assert.match(dbml, /Table users \{/);
  assert.match(dbml, /Table orders \{/);
  assert.match(dbml, /id bigint \[pk\]/);
  assert.match(dbml, /email int \[not null, unique\]/);
  assert.match(dbml, /Ref: orders\.user_id > users\.id/);
});

test('fromDBML: parses a small DBML string into the model', () => {
  const src = `
Table users {
  id bigint [pk]
  email int [not null, unique]
}
Table orders {
  id bigint [pk]
  user_id bigint
}
Ref: orders.user_id > users.id
`;
  const { measurements: ms, rows: rs } = fromDBML(src);
  assert.deepEqual(ms.map((m) => m.id).sort(), ['orders', 'users']);
  assert.ok(ms.every((m) => m.objType === 'table'));

  const uid = rs.find((r) => r.sub === 'users' && r.key === 'id');
  assert.equal(uid.pk, true);
  assert.equal(uid.dtype, 'u32'); // bigint -> u32

  const email = rs.find((r) => r.sub === 'users' && r.key === 'email');
  assert.equal(email.nn, true);
  assert.equal(email.uq, true);
  assert.equal(email.dtype, 'i32'); // int -> i32

  const fkCol = rs.find((r) => r.sub === 'orders' && r.key === 'user_id');
  assert.equal(fkCol.fk, 'users(id)');
});

test('fromDBML: inline `ref: > table.col` on a column', () => {
  const { rows: rs } = fromDBML(`Table orders { id int [pk]\n user_id int [not null, ref: > users.id] }`);
  const fkCol = rs.find((r) => r.key === 'user_id');
  assert.equal(fkCol.fk, 'users(id)');
  assert.equal(fkCol.nn, true);
});

test('round-trip: fromDBML(toDBML(model)) keeps tables, columns, PKs, and FK', () => {
  const { measurements: ms, rows: rs } = fromDBML(toDBML(measurements, rows));

  assert.deepEqual(ms.map((m) => m.id).sort(), ['orders', 'users']);

  const cols = (t) => rs.filter((r) => r.sub === t).map((r) => r.key).sort();
  assert.deepEqual(cols('users'), ['email', 'id']);
  assert.deepEqual(cols('orders'), ['id', 'user_id']);

  const pks = rs.filter((r) => r.pk).map((r) => `${r.sub}.${r.key}`).sort();
  assert.deepEqual(pks, ['orders.id', 'users.id']);

  const fkCol = rs.find((r) => r.sub === 'orders' && r.key === 'user_id');
  assert.equal(fkCol.fk, 'users(id)');
});

test('views/routines emit a comment, not a Table block', () => {
  const dbml = toDBML(
    [{ id: 'active_users', objType: 'view' }, { id: 'do_thing', objType: 'procedure' }],
    [],
  );
  assert.match(dbml, /\/\/ view: active_users/);
  assert.match(dbml, /\/\/ procedure: do_thing/);
  assert.ok(!/Table active_users/.test(dbml));
});

test('fromDBML: increment, a schema in front of the names, and table settings', () => {
  const { measurements: ms, rows: rs } = fromDBML(`
Table shop.users as U [headercolor: #fff] {
  id integer [pk, increment]
}
Table "shop"."orders" {
  id integer [pk]
  user_id integer
  owner_id integer [ref: > shop.users.id]
}
Ref: shop.orders.user_id > shop.users.id
`);
  assert.deepEqual(ms.map((m) => m.id), ['users', 'orders']);
  assert.equal(rs.find((r) => r.sub === 'users').ai, true);
  assert.deepEqual(rs.filter((r) => r.fk).map((r) => [r.key, r.fk]), [['user_id', 'users(id)'], ['owner_id', 'users(id)']]);
});

test('fromDBML: reads what the diagram exports, and nothing from other text', () => {
  const dbml = exportDBML([{ id: 'users' }, { id: 'orders' }], [
    { sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, ai: true },
    { sub: 'orders', key: 'user_id', dtype: 'i32', itype: 'integer', fk: 'users.id' },
  ]);
  const { measurements: ms, rows: rs } = fromDBML(dbml);
  assert.deepEqual(ms.map((m) => m.id).sort(), ['orders', 'users']);
  assert.equal(rs.find((r) => r.key === 'user_id').fk, 'users(id)');
  assert.deepEqual(fromDBML('not dbml at all'), { measurements: [], rows: [] });
});
