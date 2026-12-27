import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSchemaResponse, buildSchemaGenMessages } from '../src/utils/aiSchema.js';

test('parseSchemaResponse: parses a clean JSON reply into measurements/rows', () => {
  const reply = JSON.stringify({
    tables: [
      { name: 'users', columns: [{ name: 'id', type: 'integer', pk: true }, { name: 'email', type: 'varchar', nn: true, uq: true }] },
      { name: 'orders', columns: [{ name: 'id', type: 'bigint', pk: true }, { name: 'user_id', type: 'integer', fk: 'users.id' }] },
    ],
  });
  const { measurements, rows } = parseSchemaResponse(reply);
  assert.deepEqual(measurements.map(m => m.id).sort(), ['orders', 'users']);
  const email = rows.find(r => r.sub === 'users' && r.key === 'email');
  assert.equal(email.uq, true);
  assert.equal(email.nn, true);
  assert.equal(rows.find(r => r.key === 'user_id').fk, 'users.id');
  // bigint maps to the wide integer path
  assert.equal(rows.find(r => r.sub === 'orders' && r.key === 'id').dtype, 'i32');
});

test('parseSchemaResponse: tolerates markdown-fenced JSON and surrounding prose', () => {
  const reply = 'Here is your schema:\n```json\n{"tables":[{"name":"t","columns":[{"name":"id","type":"integer","pk":true}]}]}\n```\nEnjoy!';
  const { measurements } = parseSchemaResponse(reply);
  assert.equal(measurements[0].id, 't');
});

test('parseSchemaResponse: sanitizes table/column names to identifiers', () => {
  const reply = JSON.stringify({ tables: [{ name: 'Order Items!', columns: [{ name: 'Line Total', type: 'decimal' }] }] });
  const { measurements, rows } = parseSchemaResponse(reply);
  assert.equal(measurements[0].id, 'order_items');
  assert.equal(rows[0].key, 'line_total');
  assert.equal(rows[0].itype, 'float'); // decimal → float
});

test('parseSchemaResponse: throws on empty / invalid responses', () => {
  assert.throws(() => parseSchemaResponse('no json here'));
  assert.throws(() => parseSchemaResponse('{"tables":[]}'));
});

test('buildSchemaGenMessages wraps the description', () => {
  const msgs = buildSchemaGenMessages('a CRM');
  assert.equal(msgs[0].role, 'user');
  assert.match(msgs[0].content, /CRM/);
});
