import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toEFCore, toActiveRecord, toEcto, toAlembic } from '../src/utils/formats/polyglotOrms.js';

const measurements = [
  { id: 'users' },
  { id: 'orders', objType: 'table' },
  { id: 'active_users', objType: 'view' },
];
const rows = [
  { sub: 'users', key: 'id', dtype: 'i32', pk: true, nn: true }, // bigint
  { sub: 'users', key: 'score', itype: 'float', nn: true },      // float
  { sub: 'users', key: 'age', dtype: 'i16' },                    // int, nullable
  { sub: 'users', key: 'active', dtype: 'bit', nn: true },       // boolean
  { sub: 'users', key: 'name', dtype: 'str' },                   // contract has no string base -> int, nullable
  { sub: 'orders', key: 'id', dtype: 'i32', pk: true, nn: true },
  { sub: 'orders', key: 'user_id', dtype: 'i16', fk: 'users(id)', nn: true },
  { sub: 'active_users', key: 'id', dtype: 'i16' }, // skipped (view)
];

test('toEFCore: classes, [Key], C# types, nullable value types, DbContext, skips views', () => {
  const s = toEFCore(measurements, rows);
  assert.match(s, /public class Users/);
  assert.match(s, /\[Key\]\n\s*public long id/);
  assert.match(s, /public double score/);
  assert.match(s, /public int\? age/);   // nullable value type gets '?'
  assert.match(s, /public bool active/); // not-null value type: no '?'
  assert.match(s, /public class AppDbContext : DbContext/);
  assert.match(s, /DbSet<Users> Users/);
  assert.match(s, /DbSet<Orders> Orders/);
  assert.doesNotMatch(s, /class ActiveUsers/);
  assert.match(s, /\/\/ skipped view: active_users/);
});

test('toActiveRecord: schema define, create_table, types, null:false, FKs, skips views', () => {
  const s = toActiveRecord(measurements, rows);
  assert.match(s, /ActiveRecord::Schema\.define do/);
  assert.match(s, /create_table 'users' do \|t\|/);
  assert.match(s, /t\.bigint 'id', null: false/);
  assert.match(s, /t\.float 'score', null: false/);
  assert.match(s, /t\.integer 'age'$/m); // nullable -> no null: false
  assert.match(s, /t\.boolean 'active', null: false/);
  assert.match(s, /add_foreign_key 'orders', 'users'/);
  assert.doesNotMatch(s, /create_table 'active_users'/);
});

test('toEcto: defmodule, use Ecto.Schema, schema block, fields, skips views', () => {
  const s = toEcto(measurements, rows);
  assert.match(s, /defmodule Users do/);
  assert.match(s, /use Ecto\.Schema/);
  // @primary_key false must precede schema, else an `id` column clashes with Ecto's auto :id (compile error)
  assert.match(s, /@primary_key false\n\s*schema "users" do/);
  assert.match(s, /field :score, :float/);
  assert.match(s, /field :age, :integer/);
  assert.match(s, /field :active, :boolean/);
  assert.doesNotMatch(s, /defmodule ActiveUsers/);
});

test('toAlembic: header, upgrade/downgrade, create_table, Column, FK, drop', () => {
  const s = toAlembic(measurements, rows);
  assert.match(s, /from alembic import op/);
  assert.match(s, /import sqlalchemy as sa/);
  assert.match(s, /def upgrade\(\):/);
  assert.match(s, /op\.create_table\('users',/);
  assert.match(s, /sa\.Column\('id', sa\.BigInteger\(\), primary_key=True, nullable=False\)/);
  assert.match(s, /sa\.Column\('user_id', sa\.Integer\(\), sa\.ForeignKey\('users\.id'\), nullable=False\)/);
  assert.match(s, /def downgrade\(\):/);
  assert.match(s, /op\.drop_table\('users'\)/);
});

test('single quotes in names are escaped (valid Ruby/Python literals)', () => {
  const m = [{ id: "user's" }];
  const r = [{ sub: "user's", key: 'id', dtype: 'i32', pk: true, nn: true, fk: "ref's(id)" }];
  const rb = toActiveRecord(m, r);
  assert.match(rb, /create_table 'user\\'s'/);
  assert.match(rb, /add_foreign_key 'user\\'s', 'ref\\'s'/);
  const py = toAlembic(m, r);
  assert.match(py, /op\.create_table\('user\\'s'/);
  assert.match(py, /sa\.ForeignKey\('ref\\'s\.id'\)/);
});

test('empty schema and zero-column table do not crash and stay valid', () => {
  assert.doesNotThrow(() => toEFCore([], []));
  assert.doesNotThrow(() => toEcto([], []));
  const emptyAl = toAlembic([], []);
  assert.match(emptyAl, /def upgrade\(\):\n {4}pass/);
  assert.match(emptyAl, /def downgrade\(\):\n {4}pass/);
  const zeroCol = toAlembic([{ id: 't' }], []);
  assert.match(zeroCol, /op\.create_table\('t'\)/);
});
