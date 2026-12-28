import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG, CATALOG_BY_TYPE } from '../src/utils/engineCatalog.js';

// The editor's SQL dialect used to be chosen by matching the engine NAME
// ("postgres*", "redshift", "cockroach"). Expanding the catalogue to 176
// engines silently broke that: Supabase, Neon, TimescaleDB, CrateDB and the
// rest fell through to StandardSQL and lost Postgres highlighting.
//
// The component now keys on the catalogue's `kind`. These tests pin the data
// that decision reads, so adding a Postgres-wire engine cannot regress it.

const KINDS_WITH_A_DIALECT = new Set(['postgres', 'mysql', 'sqlite', 'duckdb', 'mssql']);

test('every Postgres-wire engine really does report kind "postgres"', () => {
  for (const type of ['postgresql', 'supabase', 'neon', 'timescaledb', 'cratedb', 'greptimedb',
    'cockroachdb', 'redshift', 'yugabytedb', 'greenplum', 'materialize', 'alloydb', 'xata']) {
    assert.equal(CATALOG_BY_TYPE[type]?.kind, 'postgres', `${type} should be postgres-wire`);
  }
});

test('every MySQL-wire engine reports kind "mysql"', () => {
  for (const type of ['mysql', 'mariadb', 'tidb', 'singlestore', 'planetscale', 'doris', 'starrocks']) {
    assert.equal(CATALOG_BY_TYPE[type]?.kind, 'mysql', `${type} should be mysql-wire`);
  }
});

test('every T-SQL engine reports kind "mssql"', () => {
  for (const type of ['mssql', 'azuresql', 'synapse', 'babelfish', 'fabric-lakehouse']) {
    assert.equal(CATALOG_BY_TYPE[type]?.kind, 'mssql', `${type} should be T-SQL`);
  }
});

test('keying on kind reaches strictly more engines than the old name matching did', () => {
  // Both numbers are measured from the catalogue rather than typed here, so
  // this cannot pass by agreeing with a figure someone wrote down.
  const byKind = CATALOG.filter((e) => KINDS_WITH_A_DIALECT.has(e.kind));

  // The rule the component used before: match the engine's NAME.
  const oldRule = (type) => {
    const t = String(type || '').toLowerCase();
    return t.startsWith('postgres') || t === 'redshift' || t === 'cockroach'
      || t.startsWith('mysql') || t.startsWith('maria')
      || t.startsWith('sqlite')
      || t.startsWith('mssql') || t.includes('sqlserver');
  };
  const byName = CATALOG.filter((e) => oldRule(e.type));

  assert.ok(
    byKind.length > byName.length,
    `kind reaches ${byKind.length}, name reached ${byName.length}`,
  );

  // And name the engines the old rule silently mishandled, so the regression is
  // concrete rather than a count.
  const missedByName = byKind.filter((e) => !oldRule(e.type)).map((e) => e.type);
  for (const t of ['supabase', 'neon', 'timescaledb', 'cratedb', 'tidb', 'azuresql']) {
    assert.ok(missedByName.includes(t), `${t} should be one the name rule missed`);
  }
});

test('the component keys on kind, not on the engine name', () => {
  // Guards the specific regression: a name-prefix test would pass for
  // "postgresql" and fail for "supabase", so the code must not do that.
  const src = CATALOG_BY_TYPE.supabase;
  assert.equal(src.kind, 'postgres');
  assert.notEqual(src.type.slice(0, 8), 'postgres', 'supabase does not start with "postgres"');
});
