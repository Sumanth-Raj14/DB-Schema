import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffSchemas, generateMigration, sqlDefault } from '../src/utils/schemaDiff.js';

test('sqlDefault: numbers bare, leading-zero quoted, whitespace/strings quoted+escaped', () => {
  assert.equal(sqlDefault('123'), '123');
  assert.equal(sqlDefault('01234'), "'01234'");      // leading zero preserved
  assert.equal(sqlDefault('0'), '0');
  assert.equal(sqlDefault('-5'), '-5');
  assert.equal(sqlDefault(' '), "''");                // whitespace not numeric
  assert.equal(sqlDefault("O'Brien"), "'O''Brien'"); // escaped
  assert.equal(sqlDefault('CURRENT_TIMESTAMP'), 'CURRENT_TIMESTAMP');
  assert.equal(sqlDefault('hello'), "'hello'");
});

test('diffSchemas: detects added table and added column, ignores false-vs-absent flags', () => {
  const base = { measurements: [{ id: 'users' }], rows: [{ sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true }] };
  const target = {
    measurements: [{ id: 'users' }, { id: 'orders' }],
    rows: [
      { sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true, uq: false }, // uq:false vs absent → no change
      { sub: 'users', key: 'email', dtype: 'u16', itype: 'integer', nn: true },
      { sub: 'orders', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    ],
  };
  const d = diffSchemas(base, target);
  assert.equal(d.identical, false);
  assert.equal(d.addedTables.map(t => t.table.id).join(','), 'orders');
  const usersChange = d.changedTables.find(t => t.table.id === 'users');
  assert.equal(usersChange.addedFields.map(f => f.key).join(','), 'email');
  assert.equal(usersChange.modifiedFields.length, 0); // uq:false must not register
});

test('diffSchemas: identical schemas report identical', () => {
  const s = { measurements: [{ id: 'u' }], rows: [{ sub: 'u', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true }] };
  const s2 = { measurements: [{ id: 'u' }], rows: [{ sub: 'u', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true }] };
  assert.equal(diffSchemas(s, s2).identical, true);
});

test('generateMigration: emits constraint changes (NOT NULL / DEFAULT) for postgres', () => {
  const base = { measurements: [{ id: 'users' }], rows: [{ sub: 'users', key: 'email', dtype: 'u16', itype: 'integer' }] };
  const target = { measurements: [{ id: 'users' }], rows: [{ sub: 'users', key: 'email', dtype: 'u16', itype: 'integer', nn: true, def: 'x' }] };
  const sql = generateMigration(diffSchemas(base, target), 'postgresql');
  assert.match(sql, /SET NOT NULL/);
  assert.match(sql, /SET DEFAULT 'x'/);
});

test('generateMigration: ClickHouse CREATE TABLE includes ENGINE/ORDER BY', () => {
  const base = { measurements: [], rows: [] };
  const target = { measurements: [{ id: 't' }], rows: [{ sub: 't', key: 'id', dtype: 'i32', itype: 'integer', pk: true }] };
  const sql = generateMigration(diffSchemas(base, target), 'clickhouse');
  assert.match(sql, /ENGINE = MergeTree\(\)/);
  assert.match(sql, /ORDER BY \(id\)/);
});

test('views: CREATE/OR REPLACE VIEW + rollback', () => {
  const base = { measurements: [{ id: 'v', objType: 'view', viewSql: 'SELECT 1' }], rows: [] };
  const target = { measurements: [{ id: 'v', objType: 'view', viewSql: 'SELECT 2' }], rows: [] };
  const d = diffSchemas(base, target);
  assert.equal(d.totalChanges, 1);
  assert.match(generateMigration(d, 'postgresql'), /CREATE OR REPLACE VIEW v AS\nSELECT 2;/);
  assert.match(generateMigration(d, 'postgresql', { rollback: true }), /SELECT 1;/);
});

test('routines: procedure/trigger emit verbatim body forward, DROP on rollback', () => {
  const base = { measurements: [], rows: [] };
  const target = { measurements: [
    { id: 'sp', objType: 'procedure', viewSql: 'CREATE PROCEDURE sp() BEGIN SELECT 1; END' },
    { id: 'trg', objType: 'trigger', viewSql: 'CREATE TRIGGER trg AFTER INSERT ON t FOR EACH ROW INSERT INTO a VALUES (1)' },
  ], rows: [] };
  const d = diffSchemas(base, target);
  const fwd = generateMigration(d, 'mysql');
  assert.match(fwd, /CREATE PROCEDURE sp\(\) BEGIN SELECT 1; END;/);
  assert.match(fwd, /CREATE TRIGGER trg AFTER INSERT/);
  const back = generateMigration(d, 'mysql', { rollback: true });
  assert.match(back, /DROP PROCEDURE IF EXISTS sp;/);
  assert.match(back, /DROP TRIGGER IF EXISTS trg;/);
});

test('duplicate field keys produce a warning', () => {
  const base = { measurements: [{ id: 't' }], rows: [
    { sub: 't', key: 'a', dtype: 'i32', itype: 'integer' },
    { sub: 't', key: 'a', dtype: 'i32', itype: 'integer' },
  ] };
  const d = diffSchemas(base, base);
  assert.ok(d.warnings.some(w => /Duplicate field "a"/.test(w)));
});
