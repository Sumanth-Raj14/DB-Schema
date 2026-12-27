import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromQuickDBD } from '../src/utils/formats/fromQuickDBD.js';

const schema = `
# online store  <- comment line, ignored
users
----
id int PK AUTOINCREMENT
email varchar(120) UNIQUE NULLABLE
created_at datetime default=now  # inline comment tail

orders
----
id int PK
user_id int FK >- users.id
total decimal(10,2)
`;

test('fromQuickDBD: 2-table happy path with PK/FK/>- relationship', () => {
  const { measurements, rows } = fromQuickDBD(schema);

  assert.deepEqual(measurements.map((m) => m.id).sort(), ['orders', 'users']);
  assert.ok(measurements.every((m) => m.objType === 'table'));
  assert.equal(rows.length, 6); // round-trip sanity: 3 + 3 columns

  const id = rows.find((r) => r.sub === 'users' && r.key === 'id');
  assert.equal(id.pk, true);
  assert.equal(id.nn, true); // PK => NOT NULL
  assert.equal(id.ai, true);
  assert.equal(id.dtype, 'i32');

  const userId = rows.find((r) => r.sub === 'orders' && r.key === 'user_id');
  assert.equal(userId.fk, 'users(id)'); // fk in fromDBML's "table(col)" format

  const total = rows.find((r) => r.sub === 'orders' && r.key === 'total');
  assert.equal(total.itype, 'float');
  assert.equal(total.nn, false); // QuickDBD default: nullable
});

test('fromQuickDBD: UNIQUE / NULLABLE / default parsing', () => {
  const { rows } = fromQuickDBD(schema);
  const email = rows.find((r) => r.key === 'email');
  assert.equal(email.uq, true);
  assert.equal(email.nn, false);
  const created = rows.find((r) => r.key === 'created_at');
  assert.equal(created.def, 'now'); // inline # tail stripped before default
});

test('fromQuickDBD: -< puts the FK on the MANY side', () => {
  const { rows } = fromQuickDBD(`
users
----
id int PK -< orders.user_id

orders
----
id int PK
user_id int
`);
  const userId = rows.find((r) => r.sub === 'orders' && r.key === 'user_id');
  assert.equal(userId.fk, 'users(id)');
  const usersId = rows.find((r) => r.sub === 'users' && r.key === 'id');
  assert.equal(usersId.fk, undefined); // the ONE side carries no fk
});

test('fromQuickDBD: many-to-many produces a note, not an fk', () => {
  const { rows, notes } = fromQuickDBD(`
students
----
id int PK >-< courses.id

courses
----
id int PK
`);
  assert.ok(rows.every((r) => !r.fk));
  assert.ok(notes.some((n) => /many-to-many/.test(n)));
});

test('fromQuickDBD: malformed input returns notes without throwing', () => {
  const junk = `
%%% not a table
empty_table
----

??? garbage line
`;
  const out = fromQuickDBD(junk);
  assert.deepEqual(out.measurements, []); // empty table skipped
  assert.ok(out.notes.some((n) => /empty_table/.test(n)));
  assert.deepEqual(fromQuickDBD(null).measurements, []);
  assert.deepEqual(fromQuickDBD('').rows, []);
});

test('fromQuickDBD: CRLF input — comments stripped, no modifiers fabricated', () => {
  const { rows } = fromQuickDBD('users\r\n----\r\nflag int # legacy PK - users.id\r\n');
  const flag = rows.find((r) => r.key === 'flag');
  assert.equal(flag.pk, false);
  assert.equal(flag.nn, false);
  assert.equal(flag.fk, undefined);
});

test('fromQuickDBD: unknown modifiers ignored, typeless column tolerated', () => {
  const { rows } = fromQuickDBD(`
things
----
id PK
name varchar(40) WOBBLE INDEX
`);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].pk, true); // 'PK' not eaten as a type
  assert.equal(rows[1].uq, false);
});
