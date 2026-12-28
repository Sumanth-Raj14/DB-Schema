/**
 * What is written for SQL Server, without one. scripts/verify-mssql.mjs runs it
 * against a real server.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitScript } from '../src/utils/splitScript.js';
import { nPrefix } from '../src/utils/rowSql.js';
import { generateSqlDump } from '../src/utils/sqlDumpExport.js';
import { mapType, mapDefault } from '../src/utils/typeMap.js';
import { countable } from '../server/exportStream.js';
import { buildMssqlInserts, withNumbers } from '../server/upsertSql.js';
import { createRoleSql, dropRoleSql, setPasswordSql } from '../server/dbRoles.js';

const split = (sql) => splitScript(sql, 'mssql');

test('a script is split at GO, and GO 3 repeats', () => {
  assert.deepEqual(split('SELECT 1; SELECT 2\nGO\nSELECT 3\ngo 3\n'), ['SELECT 1; SELECT 2', 'SELECT 3', 'SELECT 3', 'SELECT 3']);
});

test('GO inside a text, a comment or a name is not a separator', () => {
  for (const s of ["SELECT '\nGO\n'", '/*\nGO\n*/ SELECT 1', 'SELECT 1 AS [\nGO\n]']) assert.deepEqual(split(s), [s]);
});

test('without GO, statements that belong together stay together', () => {
  assert.deepEqual(split('SELECT 1; SELECT 2;'), ['SELECT 1', 'SELECT 2']);
  for (const s of ['DECLARE @a int = 1; SELECT @a', 'CREATE PROCEDURE p AS SELECT 1; SELECT 2', 'SELECT 1 AS a INTO #t; SELECT * FROM #t', 'SELECT 1; IF 1 = 1 SELECT 2; ELSE SELECT 3']) assert.deepEqual(split(s), [s]);
  assert.equal(split('BEGIN TRANSACTION; DELETE FROM t; COMMIT').length, 3);
});

test('text outside ASCII is marked as Unicode, for SQL Server only', () => {
  assert.deepEqual([nPrefix('mssql', '日本'), nPrefix('mssql', 'plain'), nPrefix('postgres', '日本')], ['N', '', '']);
});

test('a sorted query can be counted, and only that one is changed', () => {
  assert.equal(countable('SELECT a FROM t ORDER BY a'), 'SELECT a FROM t ORDER BY a OFFSET 0 ROWS');
  for (const s of ['SELECT a FROM t', 'SELECT TOP 5 a FROM t ORDER BY a', 'SELECT a FROM t ORDER BY a OFFSET 5 ROWS', 'SELECT ROW_NUMBER() OVER (ORDER BY a) AS n FROM t', "SELECT 'ORDER BY' AS a"]) assert.equal(countable(s), s);
});

const build = (rows, extra = {}) => buildMssqlInserts({ from: '[t]', columns: ['id', 'v'], rows, keyColumns: ['id'], put: (_c, v, bind) => bind(v), mode: 'insert', cap: 1000, ...extra });

test('rows share one list while each column keeps its type', () => {
  const [{ sql, params }] = build([[1, 'a'], [2, null], [3, 'b'], ['9007199254740993', 'c']]);
  assert.equal(sql.match(/INSERT INTO/g).length, 2, sql);
  assert.match(sql, /VALUES \(@p0, @p1\), \(@p2, NULL\), \(@p3, @p4\);\nINSERT/);
  assert.deepEqual(params, [1, 'a', 2, 3, 'b', '9007199254740993', 'c']);
});

test('no list is longer than 1,000 rows, and no statement has too many values', () => {
  const many = buildMssqlInserts({ from: '[t]', columns: ['v'], rows: Array(2500).fill([1]), keyColumns: [], put: (_c, v, bind) => bind(v), mode: 'insert', cap: 2000 });
  assert.deepEqual(many.map((s) => [s.count, s.params.length, s.sql.match(/INSERT INTO/g).length]), [[2000, 2000, 2], [500, 500, 1]]);
});

test('rows already there are updated or left', () => {
  assert.match(build([[1, 'a']], { mode: 'upsert' })[0].sql, /UPDATE \[t\] WITH \(UPDLOCK, SERIALIZABLE\) SET \[v\] = @p0 WHERE \[id\] = @p1; IF @@ROWCOUNT = 0 INSERT INTO \[t\]/);
  assert.match(build([[1, 'a']], { mode: 'skip' })[0].sql, /IF NOT EXISTS \(SELECT 1 FROM \[t\] WITH \(UPDLOCK, SERIALIZABLE\) WHERE \[id\] = @p0\) INSERT INTO/);
});

test('writing the numbers of a numbered table is switched on, and off again', () => {
  assert.match(withNumbers('[t]', 'INSERT 1'), /^SET IDENTITY_INSERT \[t\] ON;\s*INSERT 1;?\s*SET IDENTITY_INSERT \[t\] OFF/);
});

test('a dump: one batch each, a unique constraint stays one, a computed column has no type', () => {
  const dump = generateSqlDump({
    engine: 'mssql',
    database: 'd',
    schemas: ['dbo', 'sales'].map((schema) => ({ name: schema, tables: [{
      schema, name: 'kid', kind: 'table', primaryKey: ['id'], foreignKeys: [], checks: [],
      columns: [{ name: 'id', type: 'int', nullable: false, isPk: true }, { name: 'code', type: 'varchar(5)', nullable: true }, { name: 'twice', type: 'int', nullable: true, generated: 'AS ([id]*2) PERSISTED' }],
      indexes: [], uniques: [{ name: 'uq_code', columns: ['code'] }],
    }] })),
  }, { 'sales.kid': [{ id: 1, code: '日', twice: 2 }] });
  assert.match(dump, /IF SCHEMA_ID\('sales'\) IS NULL EXEC \('CREATE SCHEMA \[sales\]'\);\nGO/);
  assert.match(dump, /ALTER TABLE \[sales\]\.\[kid\] ADD CONSTRAINT \[uq_code\] UNIQUE \(\[code\]\);\nGO/);
  assert.match(dump, /\[twice\] AS \(\[id\]\*2\) PERSISTED/);
  assert.match(dump, /INSERT INTO \[sales\]\.\[kid\] \(\[id\], \[code\]\) VALUES[\s\S]*N'日'/);
  assert.ok(splitScript(dump, 'mssql').length > 6);
});

test('types and defaults to and from SQL Server', () => {
  assert.equal(mapType('nvarchar(max)', 'postgres').type.toLowerCase(), 'text');
  assert.equal(mapDefault('((1))', 'postgres').value, '1');
  assert.equal(mapDefault("(N'x')", 'postgres').value, "'x'");
});

test('a user gets a login, unless the database keeps the passwords itself', () => {
  assert.equal(createRoleSql('mssql', { name: 'a', password: "p'日" }), "CREATE LOGIN [a] WITH PASSWORD = N'p''日'; CREATE USER [a] FOR LOGIN [a]");
  assert.equal(createRoleSql('mssql', { name: 'a', password: 'p', contained: true }), "CREATE USER [a] WITH PASSWORD = 'p'");
  assert.equal(createRoleSql('mssql', { name: 'a', canLogin: false }), 'CREATE ROLE [a]');
  assert.match(setPasswordSql('mssql', 'a', 'p'), /^ALTER LOGIN/);
  assert.match(setPasswordSql('mssql', 'a', 'p', { contained: true }), /^ALTER USER/);
  assert.match(dropRoleSql('mssql', 'a'), /DROP ROLE \[a\] ELSE DROP USER \[a\]/);
});
