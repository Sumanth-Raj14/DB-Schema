import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapSqlType, normalizeIntrospection, computeDrift, compareIntrospections } from '../src/utils/introspectNormalize.js';
import { diffSchemas } from '../src/utils/schemaDiff.js';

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
