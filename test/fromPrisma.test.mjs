import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromPrisma } from '../src/utils/formats/fromPrisma.js';

const schema = `
model User {
  id    Int     @id @default(autoincrement())
  email String  @unique
  name  String?
  posts Post[]
}

model Post {
  id       Int    @id @default(autoincrement())
  title    String
  author   User   @relation(fields: [authorId], references: [id])
  authorId Int
}
`;

test('fromPrisma: parses a 2-model schema with an author relation', () => {
  const { measurements, rows } = fromPrisma(schema);

  assert.deepEqual(measurements.map((m) => m.id).sort(), ['post', 'user']);
  assert.ok(measurements.every((m) => m.objType === 'table'));

  const authorId = rows.find((r) => r.sub === 'post' && r.key === 'authorId');
  assert.equal(authorId.fk, 'user(id)'); // scalar FK column carries the ref
  assert.equal(authorId.nn, true); // Int (no ?) => NOT NULL
  assert.equal(authorId.dtype, 'i32'); // Int -> i32 (matches fromDBML)
  assert.equal(authorId.itype, 'integer');

  const userId = rows.find((r) => r.sub === 'user' && r.key === 'id');
  assert.equal(userId.pk, true);
  assert.equal(userId.def, 'autoincrement()'); // bare token kept

  const name = rows.find((r) => r.sub === 'user' && r.key === 'name');
  assert.equal(name.nn, false); // optional field

  const email = rows.find((r) => r.sub === 'user' && r.key === 'email');
  assert.equal(email.uq, true);

  // relation navigation fields are not emitted as columns
  assert.equal(rows.find((r) => r.key === 'author'), undefined);
  assert.equal(rows.find((r) => r.key === 'posts'), undefined);
});

test('fromPrisma: reverse type mapping matches fromDBML', () => {
  const { rows } = fromPrisma(`
model T {
  a Int
  b BigInt
  c Float
  d Boolean
  e String
  f DateTime
}`);
  const t = (k) => rows.find((r) => r.key === k);
  assert.deepEqual({ dtype: t('a').dtype, itype: t('a').itype }, { dtype: 'i32', itype: 'integer' });
  assert.deepEqual({ dtype: t('b').dtype, itype: t('b').itype }, { dtype: 'u32', itype: 'integer' });
  assert.deepEqual({ dtype: t('c').dtype, itype: t('c').itype }, { dtype: 'i32', itype: 'float' });
  assert.deepEqual({ dtype: t('d').dtype, itype: t('d').itype }, { dtype: 'bit', itype: 'integer' });
  // string/datetime collapse to the register-centric default
  assert.equal(t('e').dtype, 'i32');
  assert.equal(t('f').dtype, 'i32');
});

test('fromPrisma: no crash on empty / malformed input', () => {
  for (const bad of ['', null, undefined, '{not valid json', 'model Empty {\n}']) {
    const out = fromPrisma(bad);
    assert.ok(Array.isArray(out.measurements) && Array.isArray(out.rows));
  }
  // empty schema and invalid text yield no tables
  assert.deepEqual(fromPrisma('').measurements, []);
  assert.deepEqual(fromPrisma('{not valid json').rows, []);
  // a model with no fields is a table with zero columns, not a crash
  assert.deepEqual(fromPrisma('model Empty {\n}').measurements, [{ id: 'empty', objType: 'table' }]);
  assert.deepEqual(fromPrisma('model Empty {\n}').rows, []);
});

test('fromPrisma: relation with no fields[] emits no FK and does not crash', () => {
  // both sides are pure navigation fields (no @relation fields/references)
  const { rows } = fromPrisma(`
model A {
  id Int @id
  b  B
}
model B {
  id Int @id
  a  A
}`);
  assert.equal(rows.filter((r) => r.fk).length, 0); // no scalar FK produced
  assert.equal(rows.find((r) => r.key === 'b'), undefined); // nav fields dropped
  assert.equal(rows.find((r) => r.key === 'a'), undefined);
});
