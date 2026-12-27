import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDBML } from '../src/utils/diagramImport.js';
import { exportDBML } from '../src/utils/diagramExport.js';

test('parseDBML: parses tables, columns, settings, and Ref relationships', () => {
  const dbml = `
Table users {
  id integer [pk, increment]
  email varchar [unique, not null]
}
Table orders {
  id integer [pk]
  user_id integer
}
Ref: orders.user_id > users.id
`;
  const tables = parseDBML(dbml);
  assert.equal(tables.length, 2);
  const users = tables.find(t => t.name === 'users');
  const id = users.columns.find(c => c.key === 'id');
  assert.equal(id.pk, true);
  assert.equal(id.ai, true);
  const email = users.columns.find(c => c.key === 'email');
  assert.equal(email.uq, true);
  assert.equal(email.nn, true);
  const orders = tables.find(t => t.name === 'orders');
  assert.equal(orders.columns.find(c => c.key === 'user_id').fk, 'users.id');
});

test('parseDBML round-trips exportDBML output', () => {
  const measurements = [{ id: 'users' }, { id: 'orders' }];
  const rows = [
    { sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, ai: true },
    { sub: 'orders', key: 'id', dtype: 'i32', itype: 'integer', pk: true },
    { sub: 'orders', key: 'user_id', dtype: 'i32', itype: 'integer', fk: 'users.id' },
  ];
  const tables = parseDBML(exportDBML(measurements, rows));
  assert.deepEqual(tables.map(t => t.name).sort(), ['orders', 'users']);
  const fk = tables.find(t => t.name === 'orders').columns.find(c => c.key === 'user_id').fk;
  assert.equal(fk, 'users.id');
});

test('parseDBML: empty/garbage input yields no tables', () => {
  assert.equal(parseDBML('not dbml at all').length, 0);
  assert.equal(parseDBML('').length, 0);
});
