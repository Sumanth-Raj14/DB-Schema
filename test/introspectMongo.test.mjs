import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferMongoSchema } from '../server/introspectMongo.js';
import { buildRelationalSchema } from '../src/utils/relationalModel.js';

const collections = [
  { name: 'users', count: 1000, samples: [
    { _id: 1, email: 'a@x.com', age: 30, active: true },
    { _id: 2, email: 'b@x.com', age: 25 },           // no `active` → nullable
    { _id: 3, email: 'c@x.com', age: 40, active: false, tags: ['x'] },
  ] },
  { name: 'logs', count: 5, samples: [{ _id: 1, msg: 'hi', at: new Date() }] },
];

test('inferMongoSchema turns collections into tables with inferred columns', () => {
  const schema = inferMongoSchema(collections, 'appdb');
  assert.equal(schema.engine, 'mongodb');
  assert.deepEqual(schema.schemas, ['appdb']);
  const users = schema.tables.find((t) => t.name === 'users');
  assert.deepEqual(users.primaryKey, ['_id']);
  const email = users.columns.find((c) => c.name === 'email');
  assert.deepEqual([email.rawType, email.type], ['string', 'text']);
  const active = users.columns.find((c) => c.name === 'active');
  assert.equal(active.nullable, true);
  assert.equal(email.nullable, true);   // three documents do not prove that it is always there
  assert.equal(active.type, 'boolean');
  const tags = users.columns.find((c) => c.name === 'tags');
  assert.deepEqual([tags.rawType, tags.type], ['array', 'json']);
  assert.equal(users.rowCount, 1000);
});

test('inferred mongo schema flows through buildRelationalSchema', () => {
  const raw = inferMongoSchema(collections, 'appdb');
  const model = buildRelationalSchema(raw, { engine: 'mongodb' });
  const ns = model.schemas.find((s) => s.name === 'appdb');
  assert.ok(ns.tables.some((t) => t.name === 'users'));
  assert.ok(ns.tables.some((t) => t.name === 'logs'));
});

test('handles empty collection list', () => {
  const schema = inferMongoSchema([], 'empty');
  assert.deepEqual(schema.tables, []);
});
