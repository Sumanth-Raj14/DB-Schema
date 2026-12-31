import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapSqlType, normalizeIntrospection, computeDrift, compareIntrospections } from '../src/utils/introspectNormalize.js';
import { diffSchemas, generateMigration } from '../src/utils/schemaDiff.js';

test('mapSqlType: maps SQL types to model dtype/itype (bigint is wide, smallint is i16)', () => {
  assert.deepEqual(mapSqlType('bigint'), { dtype: 'i32', itype: 'integer' });
  assert.deepEqual(mapSqlType('smallint'), { dtype: 'i16', itype: 'integer' });
  assert.deepEqual(mapSqlType('double precision'), { dtype: 'f32', itype: 'float' });
  assert.deepEqual(mapSqlType('boolean'), { dtype: 'bit0', itype: 'integer' });
  assert.deepEqual(mapSqlType('varchar'), { dtype: 'u16', itype: 'integer' });
});

test('normalizeIntrospection: tags VIEW objects as objType:view', () => {
  const api = { tables: [
    { name: 'users', type: 'BASE TABLE', columns: [{ name: 'id', type: 'bigint', nullable: false, isPk: true }] },
    { name: 'v_active', type: 'VIEW', columns: [{ name: 'id', type: 'bigint', nullable: true }] },
  ] };
  const { measurements } = normalizeIntrospection(api);
  assert.equal(measurements.find(m => m.id === 'users').objType, 'table');
  assert.equal(measurements.find(m => m.id === 'v_active').objType, 'view');
});

test('computeDrift: reports inSync when live matches model', () => {
  const live = { tables: [{ name: 'users', columns: [
    { name: 'id', type: 'bigint', nullable: false, isPk: true },
    { name: 'email', type: 'varchar', nullable: true },
  ], primaryKey: ['id'], foreignKeys: [] }] };
  const model = { measurements: [{ id: 'users' }], rows: [
    { sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'users', key: 'email', dtype: 'u16', itype: 'integer', nn: false },
  ] };
  assert.equal(computeDrift(diffSchemas, model, live).inSync, true);
});

test('normalizeIntrospection: maps routines to definition objects (procedure/function/trigger)', () => {
  const api = { tables: [], routines: [
    { name: 'sp_active', type: 'PROCEDURE', definition: 'CREATE PROCEDURE sp_active() ...' },
    { name: 'fn_total', type: 'FUNCTION', definition: 'CREATE FUNCTION fn_total() ...' },
    { name: 'trg_audit', type: 'TRIGGER', definition: 'CREATE TRIGGER trg_audit ...' },
  ] };
  const { measurements } = normalizeIntrospection(api);
  assert.equal(measurements.find(m => m.id === 'sp_active').objType, 'procedure');
  assert.equal(measurements.find(m => m.id === 'fn_total').objType, 'function');
  assert.equal(measurements.find(m => m.id === 'trg_audit').objType, 'trigger');
  assert.match(measurements.find(m => m.id === 'trg_audit').viewSql, /CREATE TRIGGER/);
});

test('compareIntrospections: diffs two live DBs (A→B change-set)', () => {
  const a = { tables: [{ name: 'users', columns: [{ name: 'id', type: 'bigint', nullable: false, isPk: true }], primaryKey: ['id'], foreignKeys: [] }] };
  const b = { tables: [
    { name: 'users', columns: [{ name: 'id', type: 'bigint', nullable: false, isPk: true }, { name: 'email', type: 'varchar', nullable: true }], primaryKey: ['id'], foreignKeys: [] },
    { name: 'orders', columns: [{ name: 'id', type: 'bigint', nullable: false, isPk: true }], primaryKey: ['id'], foreignKeys: [] },
  ] };
  const { identical, diff } = compareIntrospections(diffSchemas, a, b);
  assert.equal(identical, false);
  assert.ok(diff.addedTables.some(t => t.table.id === 'orders'));
  assert.ok(diff.changedTables.some(t => t.table.id === 'users' && t.addedFields.some(f => f.key === 'email')));
});

test('compareIntrospections: identical DBs report identical', () => {
  const a = { tables: [{ name: 't', columns: [{ name: 'id', type: 'integer', nullable: false, isPk: true }], primaryKey: ['id'], foreignKeys: [] }] };
  assert.equal(compareIntrospections(diffSchemas, a, a).identical, true);
});

test('computeDrift: detects a missing table as drift', () => {
  const live = { tables: [{ name: 'users', columns: [{ name: 'id', type: 'bigint', nullable: false, isPk: true }], primaryKey: ['id'], foreignKeys: [] }] };
  const model = { measurements: [{ id: 'users' }, { id: 'orders' }], rows: [
    { sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'orders', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
  ] };
  const drift = computeDrift(diffSchemas, model, live);
  assert.equal(drift.inSync, false);
  assert.ok(drift.diff.addedTables.some(t => t.table.id === 'orders'));
});

// A compare script that creates a table or adds a column keeps the server's own type and default,
// because a text column written as INT is data loss. Another dialect gets the model's mapping.
const LIVE_B = { tables: [{ name: 'n', columns: [
  { name: 'id', type: 'integer', nullable: false, isPk: true, default: "nextval('n_id_seq'::regclass)" },
  { name: 'body', type: 'text', nullable: true, default: "'it''s'" },
  { name: 'created', type: 'timestamp without time zone', nullable: false, default: 'now()' },
] }] };

test('compare script: a new table keeps the server type and default in the same dialect', () => {
  const sql = generateMigration(compareIntrospections(diffSchemas, { tables: [] }, LIVE_B, 'postgresql', 'postgresql').diff, 'postgresql');
  assert.match(sql, /CREATE TABLE n \(/);
  assert.match(sql, /\n {4}id serial PRIMARY KEY,/, sql); // a serial default becomes a serial type, with its own sequence
  assert.match(sql, /\n {4}body text DEFAULT 'it''s',/, sql);
  assert.match(sql, /\n {4}created timestamp without time zone NOT NULL DEFAULT now\(\)\n/, sql);
  assert.doesNotMatch(sql, /WARNING/, sql);
});

test('compare script: a new column keeps the server type and default in the same dialect', () => {
  const before = { tables: [{ name: 'n', columns: [LIVE_B.tables[0].columns[0]] }] };
  const sql = generateMigration(compareIntrospections(diffSchemas, before, LIVE_B, 'postgresql', 'postgresql').diff, 'postgresql');
  assert.ok(sql.includes("ALTER TABLE n ADD COLUMN body text DEFAULT 'it''s';"), sql);
});

test('compare script: another dialect keeps the server type and says where it came from', () => {
  const sql = generateMigration(compareIntrospections(diffSchemas, { tables: [] }, LIVE_B, 'postgresql', 'postgresql').diff, 'mssql');
  assert.match(sql, /-- WARNING: column types and defaults were read from postgresql; check them for mssql before running/, sql);
  assert.match(sql, /\n {4}body text /, sql);
});

test('compare script: a MySQL column in a new table keeps its collation and comment', () => {
  const my = { tables: [{ name: 'n', columns: [{ name: 'title', type: 'varchar(50)', nullable: false, default: "'x'", collation: 'utf8mb4_bin', comment: "it's" }] }] };
  const sql = generateMigration(compareIntrospections(diffSchemas, { tables: [] }, my, 'mysql', 'mysql').diff, 'mysql');
  assert.ok(sql.includes("title varchar(50) COLLATE utf8mb4_bin NOT NULL DEFAULT 'x' COMMENT 'it''s'"), sql);
});

test('compare script: PostgreSQL arrays, numeric precision, identity and generated columns keep their definitions', () => {
  const col = (o) => ({ nullable: true, default: null, ...o });
  const pgB = { tables: [{ name: 'p', columns: [
    col({ name: 'tags', type: 'ARRAY', rawType: '_text' }),
    col({ name: 'amt', type: 'numeric', precision: 10, scale: 2 }),
    col({ name: 'mood', type: 'USER-DEFINED', rawType: 'mood' }),
    col({ name: 'id', type: 'integer', nullable: false, isPk: true, isIdentity: true }),
    col({ name: 'dbl', type: 'integer', generated: 'GENERATED ALWAYS AS ((1 * 2)) STORED' }),
  ] }] };
  const sql = generateMigration(compareIntrospections(diffSchemas, { tables: [] }, pgB, 'postgresql', 'postgresql').diff, 'postgresql');
  assert.match(sql, /\n {4}tags text\[\],/, sql);
  assert.match(sql, /\n {4}amt numeric\(10,2\),/, sql);
  assert.match(sql, /\n {4}mood mood,/, sql);
  assert.match(sql, /\n {4}id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,/, sql);
  assert.match(sql, /\n {4}dbl integer GENERATED ALWAYS AS \(\(1 \* 2\)\) STORED\n/, sql);
});
