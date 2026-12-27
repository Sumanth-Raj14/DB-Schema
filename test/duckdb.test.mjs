// DuckDB driver: exercised against a throwaway database file, never a real one.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rmSync, existsSync } from 'node:fs';
import { testDuckdb, execDuckdb, introspectDuckdb, duckdbFile } from '../server/drivers/duckdb.js';
import { ENGINES } from '../server/drivers.js';

const FILE = join(tmpdir(), `plc-duck-${process.pid}.duckdb`);
const conn = { type: 'duckdb', filepath: FILE };

after(() => { for (const f of [FILE, `${FILE}.wal`]) { if (existsSync(f)) { try { rmSync(f); } catch { /* locked */ } } } });

test('duckdb is a registered engine and resolves its file', () => {
  assert.equal(ENGINES.duckdb.kind, 'duckdb');
  assert.equal(duckdbFile({ filepath: '/x/y.duckdb' }), '/x/y.duckdb');
  assert.equal(duckdbFile({}), ':memory:', 'a blank path is a scratch in-memory database');
});

test('a missing file is a failed test, not a silently created database', async () => {
  const res = await testDuckdb({ type: 'duckdb', filepath: join(tmpdir(), 'plc-duck-nope.duckdb') });
  assert.equal(res.success, false);
  assert.match(res.error, /not found/i);
  assert.equal(existsSync(join(tmpdir(), 'plc-duck-nope.duckdb')), false);
});

test('DDL, DML and rich types round-trip through exec', async () => {
  const ddl = await execDuckdb(conn, `
    CREATE TABLE dept(id INTEGER PRIMARY KEY, nm VARCHAR UNIQUE);
    CREATE TABLE emp(id INTEGER PRIMARY KEY, dept_id INTEGER REFERENCES dept(id),
                     sal DECIMAL(9,2) DEFAULT 0 CHECK(sal >= 0), nm VARCHAR NOT NULL);
    CREATE INDEX ix_emp_nm ON emp(nm);
    CREATE VIEW v_emp AS SELECT id, nm FROM emp;
  `, false);
  assert.equal(ddl.success, true, ddl.error);

  const ins = await execDuckdb(conn, 'INSERT INTO dept VALUES (?, ?)', false, [1, 'Ops']);
  assert.equal(ins.success, true, ins.error);
  assert.equal(ins.affected, 1);

  const sel = await execDuckdb(conn, "SELECT 9223372036854775807::BIGINT AS big, DATE '2020-01-02' AS d, [1,2] AS lst");
  assert.equal(sel.success, true, sel.error);
  assert.deepEqual(sel.fields, ['big', 'd', 'lst']);
  // The whole point of the JSON conversion: a BIGINT must not arrive as a
  // BigInt that throws the moment the response is serialized.
  assert.doesNotThrow(() => JSON.stringify(sel.rows));
  assert.equal(sel.rows[0].big, '9223372036854775807');
  assert.equal(sel.rows[0].d, '2020-01-02');

  const bad = await execDuckdb(conn, 'SELECT * FROM no_such_table');
  assert.equal(bad.success, false);
  assert.match(bad.error, /no_such_table/);
});

test('introspection reports columns, keys, index, check and view', async () => {
  const res = await introspectDuckdb(conn);
  assert.equal(res.success, true, res.error);
  assert.equal(res.engine, 'duckdb');
  assert.deepEqual(res.schemas, ['main']);

  const emp = res.tables.find(t => t.name === 'emp');
  assert.deepEqual(emp.columns.map(c => c.name), ['id', 'dept_id', 'sal', 'nm']);
  assert.deepEqual(emp.primaryKey, ['id']);
  assert.equal(emp.columns.find(c => c.name === 'nm').nullable, false);
  assert.equal(emp.foreignKeys[0].refTable, 'dept');
  assert.deepEqual(emp.foreignKeys[0].columns, ['dept_id']);
  assert.equal(emp.columns.find(c => c.name === 'dept_id').isFk, true);
  assert.ok(emp.indices.some(i => i.name === 'ix_emp_nm' && i.columns.includes('nm')));
  assert.ok(emp.checks.some(c => /sal/.test(c.expression)));

  const dept = res.tables.find(t => t.name === 'dept');
  assert.ok(dept.uniques.some(u => u.columns.includes('nm')));
  assert.equal(dept.rowCount, 1);

  const view = res.tables.find(t => t.name === 'v_emp');
  assert.equal(view.type, 'VIEW');
  assert.match(view.definition, /CREATE VIEW/i);
});

test('connecting works, and re-opening the same file does not hit the single-instance lock', async () => {
  assert.equal((await testDuckdb(conn)).success, true);
  assert.equal((await testDuckdb(conn)).success, true);
});
