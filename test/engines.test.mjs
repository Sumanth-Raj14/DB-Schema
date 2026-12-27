import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENGINES, ENGINE_LABELS, defaultPortFor, isFileBased } from '../src/utils/engines.js';

test('engine list includes the wire-compatible additions', () => {
  const types = ENGINES.map(e => e.type);
  for (const t of ['postgresql', 'mysql', 'mariadb', 'mssql', 'sqlite', 'cockroachdb', 'yugabytedb', 'timescaledb', 'redshift', 'aurora-postgresql', 'aurora-mysql', 'synapse']) {
    assert.ok(types.includes(t), `missing engine ${t}`);
  }
});

test('defaultPortFor returns engine ports', () => {
  assert.equal(defaultPortFor('postgresql'), 5432);
  assert.equal(defaultPortFor('cockroachdb'), 26257);
  assert.equal(defaultPortFor('redshift'), 5439);
  assert.equal(defaultPortFor('sqlite'), 0);
  assert.equal(defaultPortFor('unknown'), 0);
});

test('isFileBased only for sqlite', () => {
  assert.equal(isFileBased('sqlite'), true);
  assert.equal(isFileBased('postgresql'), false);
});

test('ENGINE_LABELS maps types to display names', () => {
  assert.equal(ENGINE_LABELS.cockroachdb, 'CockroachDB');
  assert.equal(ENGINE_LABELS['aurora-mysql'], 'Aurora (MySQL)');
});
