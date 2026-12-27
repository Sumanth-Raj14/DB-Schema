import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffSchemas } from '../src/utils/schemaDiff.js';
import { toFlyway, toLiquibaseYaml, toLiquibaseXml } from '../src/utils/migrationExport.js';

const diff = () => diffSchemas(
  { measurements: [{ id: 'users' }], rows: [{ sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true }] },
  { measurements: [{ id: 'users' }, { id: 'orders' }], rows: [
    { sub: 'users', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
    { sub: 'orders', key: 'id', dtype: 'i32', itype: 'integer', pk: true, nn: true },
  ] }
);

test('toFlyway: produces V and U scripts with sane filenames', () => {
  const files = toFlyway(diff(), 'postgresql', { version: '3', description: 'Add Orders' });
  assert.equal(files.length, 2);
  assert.equal(files[0].filename, 'V3__add_orders.sql');
  assert.equal(files[1].filename, 'U3__add_orders.sql');
  assert.match(files[0].content, /CREATE TABLE orders/);
  assert.match(files[1].content, /DROP TABLE orders/);
});

test('toLiquibaseYaml: valid changelog with rollback block', () => {
  const f = toLiquibaseYaml(diff(), 'postgresql', { changeSetId: '7' });
  assert.equal(f.filename, 'changelog-7.yaml');
  assert.match(f.content, /databaseChangeLog:/);
  assert.match(f.content, /id: "7"/);
  assert.match(f.content, /dbms: postgresql/);
  assert.match(f.content, /rollback:/);
  assert.match(f.content, /CREATE TABLE orders/);
});

test('toLiquibaseXml: escapes and wraps in changeSet + rollback', () => {
  const f = toLiquibaseXml(diff(), 'mysql', { changeSetId: '2' });
  assert.equal(f.filename, 'changelog-2.xml');
  assert.match(f.content, /<databaseChangeLog/);
  assert.match(f.content, /<changeSet id="2"/);
  assert.match(f.content, /<rollback>/);
});
