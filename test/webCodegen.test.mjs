import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toGraphQL, toZod, toDrizzle } from '../src/utils/formats/webCodegen.js';

const measurements = [
  { id: 'users' },
  { id: 'orders', objType: 'table' },
  { id: 'active_users', objType: 'view' },
];
const rows = [
  { sub: 'users', key: 'id', dtype: 'i32', pk: true, nn: true },   // bigint, pk, not null
  { sub: 'users', key: 'score', itype: 'float', nn: true },        // float, not null
  { sub: 'users', key: 'age', dtype: 'i16' },                      // int, nullable
  { sub: 'users', key: 'active', dtype: 'bit', nn: true },         // boolean, not null
  { sub: 'orders', key: 'id', dtype: 'i32', pk: true, nn: true },
  { sub: 'orders', key: 'user_id', dtype: 'i16', fk: 'users(id)', nn: true },
  { sub: 'active_users', key: 'id', dtype: 'i16' },                // skipped (view)
];

test('toGraphQL: types, scalar mapping, ! on NOT NULL, skips views', () => {
  const s = toGraphQL(measurements, rows);
  assert.match(s, /type Users \{/);
  assert.match(s, /id: Int!/);       // ! on a NOT NULL column
  assert.match(s, /score: Float!/);
  assert.match(s, /age: Int$/m);     // nullable -> no !
  assert.match(s, /active: Boolean!/);
  assert.match(s, /user_id: Int!/);  // FK kept as its scalar type
  assert.doesNotMatch(s, /type ActiveUsers/);
  assert.match(s, /# skipped view: active_users/);
});

test('toZod: object schema, .nullable() on nullable col, z.infer', () => {
  const s = toZod(measurements, rows);
  assert.match(s, /import \{ z \} from 'zod';/);
  assert.match(s, /export const UsersSchema = z\.object\(/);
  assert.match(s, /id: z\.number\(\),/);
  assert.match(s, /age: z\.number\(\)\.nullable\(\),/); // nullable
  assert.match(s, /active: z\.boolean\(\),/);
  assert.match(s, /export type Users = z\.infer<typeof UsersSchema>;/);
  assert.doesNotMatch(s, /ActiveUsers/);
});

test('toDrizzle: pgTable, column fns, .primaryKey()/.notNull()', () => {
  const s = toDrizzle(measurements, rows);
  assert.match(s, /import \{ pgTable, integer, bigint, doublePrecision, boolean, text \} from 'drizzle-orm\/pg-core';/);
  assert.match(s, /export const users = pgTable\('users', \{/);
  assert.match(s, /id: bigint\('id', \{ mode: 'number' \}\)\.primaryKey\(\)\.notNull\(\),/);
  assert.match(s, /score: doublePrecision\('score'\)\.notNull\(\),/);
  assert.match(s, /age: integer\('age'\),/);        // nullable -> no chain
  assert.match(s, /active: boolean\('active'\)\.notNull\(\),/);
  assert.doesNotMatch(s, /pgTable\('active_users'/); // view not emitted as a table
  assert.match(s, /\/\/ skipped view: active_users/);
});

test('empty schema does not crash', () => {
  assert.doesNotThrow(() => toGraphQL([], []));
  assert.doesNotThrow(() => toZod(undefined, undefined));
  assert.doesNotThrow(() => toDrizzle([], undefined));
});

test('zero-column table: GraphQL skips (empty type is invalid SDL), Zod/Drizzle emit valid empty container', () => {
  const m = [{ id: 'empty' }];
  assert.doesNotMatch(toGraphQL(m, []), /type Empty \{\s*\}/); // no empty-braces type
  assert.match(toGraphQL(m, []), /# skipped empty table: empty/);
  // z.object({}) and pgTable('empty', {}) are both valid empty containers.
  assert.match(toZod(m, []), /z\.object\(\{\s*\}\)/);
  assert.match(toDrizzle(m, []), /pgTable\('empty', \{\s*\}\)/);
});

test('edge identifiers: digit-leading sanitized, spaces/quotes escaped, output stays valid', () => {
  const m = [{ id: '9tbl' }];
  const r = [
    { sub: '9tbl', key: '1st col', nn: true },
    { sub: '9tbl', key: "o'brien", nn: false },
  ];
  const gql = toGraphQL(m, r);
  // GraphQL Names cannot start with a digit — both type and field must be prefixed.
  assert.doesNotMatch(gql, /^\s+[0-9]/m);
  assert.match(gql, /_1st_col: Int!/);
  assert.match(gql, /o_brien: Int$/m);

  const zod = toZod(m, r);
  // Object keys must be valid identifiers — assert the emitted object literal actually parses.
  const zobj = /z\.object\(([\s\S]*?)\);/.exec(zod)[1].replace(/z\.\w+\(\)(\.\w+\(\))?/g, '0');
  assert.doesNotThrow(() => eval('(' + zobj + ')'), 'zod object literal parses');
  assert.match(zod, /_1st_col: /);

  const dz = toDrizzle(m, r);
  assert.match(dz, /_1st_col: integer\('1st col'\)\.notNull\(\),/); // real name kept in string literal
  assert.match(dz, /o_brien: integer\('o\\'brien'\),/);            // single quote escaped
  // The pgTable object body must be a valid JS object literal.
  const dobj = /pgTable\('9tbl', (\{[\s\S]*?\})\);/.exec(dz)[1]
    .replace(/(integer|bigint|doublePrecision|boolean|text)\([^)]*\)(\.\w+\(\))*/g, '0');
  assert.doesNotThrow(() => eval('(' + dobj + ')'), 'drizzle object literal parses');
});
