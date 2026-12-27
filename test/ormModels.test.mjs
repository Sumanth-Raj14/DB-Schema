import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toPrisma, toTypeScript, toSQLAlchemy, toDjango, baseType } from '../src/utils/formats/ormModels.js';

const measurements = [
  { id: 'users' },
  { id: 'orders', objType: 'table' },
  { id: 'active_users', objType: 'view' },
];
const rows = [
  { sub: 'users', key: 'id', dtype: 'i32', pk: true, nn: true, ai: true }, // bigint
  { sub: 'users', key: 'score', itype: 'float', nn: true },                // float
  { sub: 'users', key: 'age', dtype: 'i16' },                              // int, nullable
  { sub: 'users', key: 'active', dtype: 'bit', def: 'true', nn: true },    // boolean
  { sub: 'orders', key: 'id', dtype: 'i32', pk: true, nn: true },
  { sub: 'orders', key: 'user_id', dtype: 'i16', fk: 'users(id)', nn: true },
  { sub: 'active_users', key: 'id', dtype: 'i16' }, // should be skipped (view)
];

test('baseType maps per the shared contract', () => {
  assert.equal(baseType({ itype: 'float' }), 'float');
  assert.equal(baseType({ dtype: 'bit' }), 'boolean');
  assert.equal(baseType({ dtype: 'i32' }), 'bigint');
  assert.equal(baseType({ dtype: 'u32' }), 'bigint');
  assert.equal(baseType({ dtype: 'int' }), 'int');
});

test('toPrisma: models, @id, types, relations, skips views', () => {
  const s = toPrisma(measurements, rows);
  assert.match(s, /model Users \{/);
  assert.match(s, /@id/);
  assert.match(s, /id BigInt @id @default\(autoincrement\(\)\)/);
  assert.match(s, /score Float/);
  assert.match(s, /age Int\?/); // nullable
  assert.match(s, /active Boolean @default\(true\)/);
  assert.match(s, /user_id Int/);
  assert.match(s, /users Users @relation\(fields: \[user_id\], references: \[id\]\)/);
  assert.doesNotMatch(s, /model ActiveUsers/);
  assert.match(s, /\/\/ skipped view: active_users/);
});

test('toTypeScript: interfaces with mapped types and optional nullables', () => {
  const s = toTypeScript(measurements, rows);
  assert.match(s, /export interface Users \{/);
  assert.match(s, /id: number;/);
  assert.match(s, /score: number;/);
  assert.match(s, /age\?: number;/);
  assert.match(s, /active: boolean;/);
  assert.doesNotMatch(s, /interface ActiveUsers/);
});

test('toSQLAlchemy: Base header, class, Column, FK, nullable', () => {
  const s = toSQLAlchemy(measurements, rows);
  assert.match(s, /from sqlalchemy import Column/);
  assert.match(s, /Base = declarative_base\(\)/);
  assert.match(s, /class Users\(Base\):/);
  assert.match(s, /__tablename__ = 'users'/);
  assert.match(s, /id = Column\(BigInteger, primary_key=True, nullable=False\)/);
  assert.match(s, /score = Column\(Float, nullable=False\)/);
  assert.match(s, /age = Column\(Integer, nullable=True\)/);
  assert.match(s, /user_id = Column\(Integer, ForeignKey\('users\.id'\), nullable=False\)/);
  assert.doesNotMatch(s, /class ActiveUsers/);
});

test('toSQLAlchemy: single quotes in names are escaped (valid Python)', () => {
  const s = toSQLAlchemy(
    [{ id: "user's" }],
    [{ sub: "user's", key: 'id', dtype: 'i32', pk: true, nn: true, fk: "ref's(id)" }],
  );
  assert.match(s, /__tablename__ = 'user\\'s'/);
  assert.match(s, /ForeignKey\('ref\\'s\.id'\)/);
  assert.doesNotMatch(s, /'user's'/); // no bare unescaped quote
});

test('toDjango: models.Model, fields, FK with on_delete', () => {
  const s = toDjango(measurements, rows);
  assert.match(s, /from django\.db import models/);
  assert.match(s, /class Users\(models\.Model\):/);
  assert.match(s, /score = models\.FloatField\(\)/);
  assert.match(s, /age = models\.IntegerField\(null=True, blank=True\)/);
  assert.match(s, /active = models\.BooleanField\(default=True\)/); // valid Python literal, not `true`
  assert.match(s, /user_id = models\.ForeignKey\('Users', on_delete=models\.CASCADE\)/);
  assert.doesNotMatch(s, /class ActiveUsers/);
});
