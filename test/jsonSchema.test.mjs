import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toJSONSchema, toOpenAPISchemas } from '../src/utils/formats/jsonSchema.js';

const measurements = [
  { id: 'users' },
  { id: 'orders', objType: 'table' },
  { id: 'active_users', objType: 'view', viewSql: 'SELECT * FROM users' },
];
const rows = [
  { sub: 'users', key: 'id', dtype: 'i32', pk: true, nn: true },        // bigint → integer
  { sub: 'users', key: 'email', dtype: 'u16', nn: true },               // int → integer
  { sub: 'users', key: 'score', itype: 'float' },                       // float → number
  { sub: 'users', key: 'active', dtype: 'bit0' },                       // bit → boolean
  { sub: 'orders', key: 'id', dtype: 'i32', pk: true, nn: true },
  { sub: 'active_users', key: 'id', dtype: 'i32' },                     // view column, must be ignored
];

test('toJSONSchema: valid JSON with $defs entry per table (views skipped)', () => {
  const doc = JSON.parse(toJSONSchema(measurements, rows));
  assert.equal(doc.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.ok(doc.title);
  assert.deepEqual(Object.keys(doc.$defs).sort(), ['orders', 'users']);
});

test('toJSONSchema: NOT NULL columns land in required[], nullable ones do not', () => {
  const doc = JSON.parse(toJSONSchema(measurements, rows));
  const users = doc.$defs.users;
  assert.deepEqual(users.required.sort(), ['email', 'id']);
  assert.ok(!users.required.includes('score'));
});

test('toJSONSchema: base types map correctly', () => {
  const props = JSON.parse(toJSONSchema(measurements, rows)).$defs.users.properties;
  assert.equal(props.id.type, 'integer');    // bigint
  assert.equal(props.email.type, 'integer'); // int
  assert.equal(props.score.type, 'number');  // float
  assert.equal(props.active.type, 'boolean'); // bit
});

test('toJSONSchema: primary key columns are required even without explicit NOT NULL', () => {
  const doc = JSON.parse(toJSONSchema(
    [{ id: 't' }],
    [{ sub: 't', key: 'id', dtype: 'i32', pk: true }], // pk but no nn
  ));
  assert.deepEqual(doc.$defs.t.required, ['id']);
});

test('toJSONSchema: no crash on empty schema or column-less/absent-FK tables', () => {
  assert.deepEqual(JSON.parse(toJSONSchema([], [])).$defs, {});
  assert.deepEqual(JSON.parse(toJSONSchema(null, null)).$defs, {});
  const doc = JSON.parse(toJSONSchema(
    [{ id: 'empty' }],
    [{ sub: 'empty', key: '', dtype: 'i32' }], // falsy key → dropped, leaves no columns
  ));
  assert.deepEqual(doc.$defs.empty, { type: 'object', properties: {} });
});

test('toOpenAPISchemas: valid JSON with same schemas under components.schemas', () => {
  const doc = JSON.parse(toOpenAPISchemas(measurements, rows));
  assert.match(doc.openapi, /^3\./);
  assert.deepEqual(Object.keys(doc.components.schemas).sort(), ['orders', 'users']);
  assert.equal(doc.components.schemas.users.properties.score.type, 'number');
});
