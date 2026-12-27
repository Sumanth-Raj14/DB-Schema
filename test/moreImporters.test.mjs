import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromGraphQL, fromProtobuf, fromAvro } from '../src/utils/formats/moreImporters.js';
import { toGraphQL } from '../src/utils/formats/webCodegen.js';
import { toProtobuf, toAvro } from '../src/utils/formats/dataFormats.js';

// 2-table model: user(id pk, name), post(id pk, title, user_id -> user(id))
const measurements = [
  { id: 'user', objType: 'table' },
  { id: 'post', objType: 'table' },
];
const rows = [
  { sub: 'user', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
  { sub: 'user', key: 'name', dtype: 'i32', itype: 'integer' },
  { sub: 'post', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
  { sub: 'post', key: 'title', dtype: 'i32', itype: 'integer' },
  { sub: 'post', key: 'user_id', dtype: 'i32', itype: 'integer', fk: 'user(id)' },
];

// Assert every source column reappears under its (lowercased) table.
function assertColumnsRecovered(back) {
  assert.deepEqual(back.measurements.map((m) => m.id).sort(), ['post', 'user']);
  assert.ok(back.measurements.every((m) => m.objType === 'table'));
  // invariant: every row.sub matches a measurement id
  const ids = new Set(back.measurements.map((m) => m.id));
  assert.ok(back.rows.every((r) => ids.has(r.sub)), 'orphaned column');
  for (const r of rows) {
    const got = back.rows.find((x) => x.sub === r.sub && x.key === r.key);
    assert.ok(got, `missing ${r.sub}.${r.key}`);
  }
}

test('fromGraphQL round-trips tables + columns (scalar export carries no FK)', () => {
  const back = fromGraphQL(toGraphQL(measurements, rows));
  assertColumnsRecovered(back);
  // toGraphQL emits `user_id: Int` (scalar), so the FK is not present after the trip
  const fk = back.rows.find((r) => r.sub === 'post' && r.key === 'user_id');
  assert.equal(fk.fk, undefined);
  // `!` maps to nn; absent `!` maps to nullable
  assert.equal(back.rows.find((r) => r.sub === 'user' && r.key === 'id').nn, true);
  assert.equal(back.rows.find((r) => r.sub === 'user' && r.key === 'name').nn, false);
});

test('fromGraphQL recovers FK from an object-typed field', () => {
  const sdl = `
    type User { id: ID! name: String }
    type Post { id: ID! author: User! }
  `;
  const { measurements: ms, rows: rs } = fromGraphQL(sdl);
  assert.deepEqual(ms.map((m) => m.id).sort(), ['post', 'user']);
  const author = rs.find((r) => r.sub === 'post' && r.key === 'author');
  assert.equal(author.fk, 'user(id)'); // object nav field kept as column + FK
  assert.equal(author.nn, true); // trailing '!'
});

test('fromGraphQL reverse type mapping', () => {
  const { rows: rs } = fromGraphQL('type T { a: Int b: BigInt c: Float d: Boolean e: String }');
  const t = (k) => rs.find((r) => r.key === k);
  assert.deepEqual({ d: t('a').dtype, i: t('a').itype }, { d: 'i32', i: 'integer' });
  assert.deepEqual({ d: t('b').dtype, i: t('b').itype }, { d: 'u32', i: 'integer' });
  assert.deepEqual({ d: t('c').dtype, i: t('c').itype }, { d: 'i32', i: 'float' });
  assert.equal(t('d').dtype, 'bit');
  assert.equal(t('e').dtype, 'i32'); // string -> best-effort i32
});

test('fromGraphQL ignores input/enum/interface blocks', () => {
  const { measurements: ms } = fromGraphQL('enum E { A B } input In { x: Int } interface I { y: Int } type Real { z: Int }');
  assert.deepEqual(ms.map((m) => m.id), ['real']);
});

test('fromProtobuf round-trips tables + columns, carries no FK, nn always false', () => {
  const back = fromProtobuf(toProtobuf(measurements, rows));
  assertColumnsRecovered(back);
  assert.ok(back.rows.every((r) => r.nn === false)); // proto3 has no nullability
  assert.ok(back.rows.every((r) => r.fk === undefined)); // proto carries no FK
});

test('fromProtobuf reverse type mapping and repeated skip', () => {
  const proto = 'syntax = "proto3";\nmessage T {\n  int32 a = 1;\n  int64 b = 2;\n  double c = 3;\n  bool d = 4;\n  string e = 5;\n  repeated string tags = 6;\n}';
  const { rows: rs } = fromProtobuf(proto);
  const t = (k) => rs.find((r) => r.key === k);
  assert.equal(t('a').dtype, 'i32');
  assert.equal(t('b').dtype, 'u32');
  assert.deepEqual({ d: t('c').dtype, i: t('c').itype }, { d: 'i32', i: 'float' });
  assert.equal(t('d').dtype, 'bit');
  assert.equal(t('e').dtype, 'i32');
  assert.equal(t('tags'), undefined); // repeated field skipped
});

test('fromAvro round-trips tables + columns, carries no FK', () => {
  const back = fromAvro(toAvro(measurements, rows));
  assertColumnsRecovered(back);
  assert.ok(back.rows.every((r) => r.fk === undefined)); // avro carries no FK
});

test('fromAvro union nullability and single-record input', () => {
  const rec = {
    type: 'record',
    name: 'User',
    fields: [
      { name: 'id', type: 'int' },
      { name: 'age', type: 'long' },
      { name: 'score', type: 'double' },
      { name: 'active', type: 'boolean' },
      { name: 'nick', type: ['null', 'string'], default: null },
    ],
  };
  const { measurements: ms, rows: rs } = fromAvro(JSON.stringify(rec));
  assert.deepEqual(ms.map((m) => m.id), ['user']); // single record accepted
  const t = (k) => rs.find((r) => r.key === k);
  assert.equal(t('id').dtype, 'i32');
  assert.equal(t('age').dtype, 'u32');
  assert.equal(t('score').itype, 'float');
  assert.equal(t('active').dtype, 'bit');
  assert.equal(t('id').nn, true); // plain type => NOT NULL
  assert.equal(t('nick').nn, false); // ["null", T] => nullable
});

test('malformed input returns the empty model without throwing', () => {
  for (const bad of ['', null, undefined, '{not json', 'garbage }{[', '   ']) {
    for (const fn of [fromGraphQL, fromProtobuf, fromAvro]) {
      const out = fn(bad);
      assert.deepEqual(out, { measurements: [], rows: [] });
    }
  }
});
