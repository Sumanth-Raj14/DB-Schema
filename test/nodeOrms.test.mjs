import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toSequelize, toTypeORM, toKnexMigration } from '../src/utils/formats/nodeOrms.js';

const measurements = [
  { id: 'users' },
  { id: 'orders', objType: 'table' },
  { id: 'active_users', objType: 'view' },
];
const rows = [
  { sub: 'users', key: 'id', dtype: 'i32', pk: true, nn: true }, // bigint, pk
  { sub: 'users', key: 'score', itype: 'float', nn: true },      // float
  { sub: 'users', key: 'age', dtype: 'i16' },                    // int, nullable
  { sub: 'users', key: 'active', dtype: 'bit', nn: true },       // boolean
  { sub: 'users', key: 'email', dtype: 'text', uq: true },       // base int (contract), unique
  { sub: 'orders', key: 'id', dtype: 'i32', pk: true, nn: true },
  { sub: 'orders', key: 'user_id', dtype: 'i16', fk: 'users(id)', nn: true },
  { sub: 'active_users', key: 'id', dtype: 'i16' }, // skipped (view)
];

test('toSequelize: define, DataTypes, type map, flags, skips views', () => {
  const s = toSequelize(measurements, rows);
  assert.ok(s.includes('sequelize.define('));
  assert.ok(s.includes('DataTypes.'));
  assert.match(s, /const { DataTypes } = require\('sequelize'\);/);
  assert.match(s, /const Users = sequelize\.define\('users', \{/);
  assert.match(s, /id: \{ type: DataTypes\.BIGINT, primaryKey: true, allowNull: false \}/);
  assert.match(s, /score: \{ type: DataTypes\.DOUBLE, allowNull: false \}/);
  assert.match(s, /age: \{ type: DataTypes\.INTEGER, allowNull: true \}/);
  assert.match(s, /active: \{ type: DataTypes\.BOOLEAN, allowNull: false \}/);
  assert.match(s, /email: \{ type: DataTypes\.INTEGER, allowNull: true, unique: true \}/);
  assert.match(s, /\/\/ skipped view: active_users/);
  assert.doesNotMatch(s, /ActiveUsers/);
});

test('toTypeORM: entity, column decorators, type map, nullability', () => {
  const s = toTypeORM(measurements, rows);
  assert.ok(s.includes('@Entity('));
  assert.ok(s.includes('@Column'));
  assert.match(s, /import { Entity, Column, PrimaryColumn } from 'typeorm';/);
  assert.match(s, /@Entity\('users'\)\nexport class Users \{/);
  assert.match(s, /@PrimaryColumn\(\)\n {2}id: number;/);
  assert.match(s, /@Column\(\{ type: 'double precision', nullable: false \}\)\n {2}score: number;/);
  assert.match(s, /@Column\(\{ type: 'int', nullable: true \}\)\n {2}age: number;/);
  assert.match(s, /@Column\(\{ type: 'boolean', nullable: false \}\)\n {2}active: boolean;/);
  assert.match(s, /@Column\(\{ type: 'int', nullable: true \}\)\n {2}email: number;/);
  assert.doesNotMatch(s, /ActiveUsers/);
});

test('toKnexMigration: createTable, up/down, method map, chained flags', () => {
  const s = toKnexMigration(measurements, rows);
  assert.ok(s.includes('createTable('));
  assert.ok(s.includes('exports.up'));
  assert.match(s, /exports\.up = function \(knex\) \{/);
  assert.match(s, /return knex\.schema/);
  assert.match(s, /\.createTable\('users', \(t\) => \{/);
  assert.match(s, /t\.bigInteger\('id'\)\.primary\(\)\.notNullable\(\);/);
  assert.match(s, /t\.double\('score'\)\.notNullable\(\);/);
  assert.match(s, /t\.integer\('age'\);/);
  assert.match(s, /t\.boolean\('active'\)\.notNullable\(\);/);
  assert.match(s, /t\.integer\('email'\)\.unique\(\);/);
  assert.match(s, /exports\.down = function \(knex\) \{/);
  // down drops in reverse creation order
  assert.match(s, /\.dropTableIfExists\('orders'\)\n {4}\.dropTableIfExists\('users'\);/);
  assert.match(s, /\/\/ skipped view: active_users/);
});

test('string literals with quotes are escaped in every format', () => {
  const m = [{ id: "user's" }];
  const r = [{ sub: "user's", key: "o'clock", dtype: 'i32', pk: true, nn: true }];
  assert.match(toSequelize(m, r), /sequelize\.define\('user\\'s'/);
  assert.match(toTypeORM(m, r), /@Entity\('user\\'s'\)/);
  assert.match(toKnexMigration(m, r), /createTable\('user\\'s'/);
  assert.match(toKnexMigration(m, r), /\.bigInteger\('o\\'clock'\)/);
});

test('line terminators in names stay valid single-quoted literals', () => {
  const m = [{ id: 'a\nb' }];
  const r = [{ sub: 'a\nb', key: 'c\rd', dtype: 'i16' }];
  // A raw newline inside '...' is a SyntaxError; must be escaped as \n / \r.
  assert.match(toSequelize(m, r), /sequelize\.define\('a\\nb'/);
  assert.match(toKnexMigration(m, r), /createTable\('a\\nb'/);
  assert.match(toKnexMigration(m, r), /\.integer\('c\\rd'\)/); // knex escapes column names
  assert.match(toTypeORM(m, r), /@Entity\('a\\nb'\)/);
  // The whole Sequelize output must parse as JS (no stray line break in a literal).
  assert.doesNotThrow(() => new Function(toSequelize(m, r).replace(/require\([^)]*\)/, '{}')));
});

test('empty schema and zero-column / FK-to-absent tables do not crash', () => {
  assert.doesNotThrow(() => toSequelize([], []));
  assert.doesNotThrow(() => toTypeORM(undefined, undefined));
  const s = toKnexMigration([{ id: 'empty' }], []);
  assert.match(s, /\.createTable\('empty', \(t\) => \{\n {4}\}\);/);
  // FK pointing at a table that isn't in the schema must not throw.
  assert.doesNotThrow(() =>
    toSequelize([{ id: 't' }], [{ sub: 't', key: 'ref', dtype: 'i16', fk: 'ghost(id)' }]),
  );
});
