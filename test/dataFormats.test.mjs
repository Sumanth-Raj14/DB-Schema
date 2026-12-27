import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toAvro, toProtobuf, toMarkdownDict } from '../src/utils/formats/dataFormats.js';

const measurements = [
  { id: 'users' },
  { id: 'orders', objType: 'table' },
  { id: 'active_users', objType: 'view' },
];
const rows = [
  { sub: 'users', key: 'id', dtype: 'i32', pk: true, nn: true }, // bigint, not null
  { sub: 'users', key: 'score', itype: 'float', nn: true },      // float, not null
  { sub: 'users', key: 'age', dtype: 'i16' },                    // int, nullable
  { sub: 'users', key: 'active', dtype: 'bit', nn: true },       // boolean
  { sub: 'orders', key: 'id', dtype: 'i32', pk: true, nn: true },
  { sub: 'orders', key: 'user_id', dtype: 'i16', fk: 'users(id)', nn: true, uq: true },
  { sub: 'active_users', key: 'id', dtype: 'i16' }, // skipped (view)
];

test('toAvro: valid JSON with record + fields, nullable is a union', () => {
  const parsed = JSON.parse(toAvro(measurements, rows));
  assert.ok(Array.isArray(parsed));
  const users = parsed.find((r) => r.name === 'Users');
  assert.equal(users.type, 'record');
  assert.ok(users.fields.length > 0);
  // types mapped per contract
  assert.deepEqual(users.fields.find((f) => f.name === 'id').type, 'long');
  assert.equal(users.fields.find((f) => f.name === 'score').type, 'double');
  assert.equal(users.fields.find((f) => f.name === 'active').type, 'boolean');
  // nullable column → ["null", <type>] union with default null
  const age = users.fields.find((f) => f.name === 'age');
  assert.deepEqual(age.type, ['null', 'int']);
  assert.equal(age.default, null);
  // views skipped
  assert.equal(parsed.find((r) => r.name === 'ActiveUsers'), undefined);
});

test('toProtobuf: proto3 header, message, incrementing field numbers, skips views', () => {
  const s = toProtobuf(measurements, rows);
  assert.match(s, /syntax = "proto3"/);
  assert.match(s, /message Users \{/);
  assert.match(s, /int64 id = 1;/);
  assert.match(s, /double score = 2;/);
  assert.match(s, /int32 age = 3;/);
  assert.match(s, /bool active = 4;/);
  assert.match(s, /int32 user_id = 2;/); // per-message numbering restarts
  assert.doesNotMatch(s, /message ActiveUsers/);
  assert.match(s, /\/\/ skipped view: active_users/);
});

test('toMarkdownDict: headings, table header, FK, escapes pipes, lists views', () => {
  const s = toMarkdownDict(measurements, rows);
  assert.match(s, /## users/);
  assert.match(s, /\| Column \| Type \| PK \| Not Null \| Unique \| FK \|/);
  assert.match(s, /\| user_id \| int \|\s+\| Yes \| Yes \| users\(id\) \|/);
  assert.match(s, /## active_users/);
  assert.match(s, /_view — not a table_/); // view listed with a note
  // pipe in a value is escaped
  const piped = toMarkdownDict([{ id: 'a|b' }], [{ sub: 'a|b', key: 'c|d', dtype: 'int' }]);
  assert.match(piped, /## a\\\|b/);
  assert.match(piped, /\| c\\\|d \|/);
});

test('empty schema and skip-only input do not crash', () => {
  assert.doesNotThrow(() => JSON.parse(toAvro([], [])));
  assert.equal(toAvro([], []), '[]');
  assert.doesNotThrow(() => toProtobuf(undefined, undefined));
  assert.doesNotThrow(() => toMarkdownDict([{ id: 'v', objType: 'view' }], []));
  assert.match(toProtobuf([], []), /syntax = "proto3"/);
});
