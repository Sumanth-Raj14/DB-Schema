import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { executeQuery } from '../server/drivers.js';

// A real SQLite file, created and deleted here. Never the user's database.
// The point of this suite is that a diagnostic runs WITHOUT write mode: if the
// gate regresses, "is this file corrupt?" starts demanding ALLOW_DB_WRITES=1.

let dir; let good; let bad; let prevWrites;

before(() => {
  prevWrites = process.env.ALLOW_DB_WRITES;
  dir = mkdtempSync(join(tmpdir(), 'diagnose-'));
  good = join(dir, 'good.db');
  bad = join(dir, 'corrupt.db');

  const db = new Database(good);
  db.exec(`
    CREATE TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id));
    INSERT INTO parent (id) VALUES (1), (2);
    INSERT INTO child (id, parent_id) VALUES (1, 1);
  `);
  db.close();

  // A child row pointing at a parent that does not exist. Written with foreign
  // keys off, which is exactly how real databases end up in this state.
  const db2 = new Database(bad);
  db2.exec(`
    PRAGMA foreign_keys = OFF;
    CREATE TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent(id));
    INSERT INTO child (id, parent_id) VALUES (1, 999);
  `);
  db2.close();
});

after(() => {
  if (prevWrites === undefined) delete process.env.ALLOW_DB_WRITES;
  else process.env.ALLOW_DB_WRITES = prevWrites;
  rmSync(dir, { recursive: true, force: true });
});

const conn = (path) => ({ type: 'sqlite', filepath: path });

test('integrity_check runs with the server READ-ONLY', async () => {
  delete process.env.ALLOW_DB_WRITES;                    // the default, locked-down mode
  const r = await executeQuery(conn(good), 'PRAGMA integrity_check', { readOnly: true });
  assert.equal(r.success, true, r.error);
  assert.equal(String(Object.values(r.rows[0])[0]).toLowerCase(), 'ok');
});

test('foreign_key_check finds the broken reference', async () => {
  delete process.env.ALLOW_DB_WRITES;
  const clean = await executeQuery(conn(good), 'PRAGMA foreign_key_check', { readOnly: true });
  assert.equal(clean.success, true, clean.error);
  assert.equal(clean.rows.length, 0, 'the healthy database has no orphans');

  const broken = await executeQuery(conn(bad), 'PRAGMA foreign_key_check', { readOnly: true });
  assert.equal(broken.success, true, broken.error);
  assert.ok(broken.rows.length > 0, 'the orphaned child row must be reported');
});

test('the page counters read', async () => {
  delete process.env.ALLOW_DB_WRITES;
  for (const sql of ['PRAGMA page_count', 'PRAGMA freelist_count', 'PRAGMA page_size']) {
    const r = await executeQuery(conn(good), sql, { readOnly: true });
    assert.equal(r.success, true, `${sql}: ${r.error}`);
    assert.ok(Number(Object.values(r.rows[0])[0]) >= 0, sql);
  }
});

test('a writing PRAGMA cannot change the file in read-only mode', async () => {
  // SQLite is not in NO_NATIVE_READ_ONLY: its connection is opened readonly and
  // SQLite itself enforces that, so these are not refused by our text check —
  // they are refused, or made no-ops, by the engine. Asserting "returns an
  // error" would therefore be testing the wrong thing. The property that
  // actually matters is that the bytes on disk do not move.
  delete process.env.ALLOW_DB_WRITES;
  const before = readFileSync(good);
  for (const sql of ['PRAGMA optimize', 'PRAGMA wal_checkpoint', 'PRAGMA journal_mode = WAL']) {
    await executeQuery(conn(good), sql, { readOnly: true });
  }
  assert.deepEqual(readFileSync(good), before, 'a write PRAGMA must not have touched the file');
});

test('on an engine without native read-only, the text check does refuse them', async () => {
  // DuckDB, ODBC, JDBC, Oracle and SQL Server go through readOnlyStatement
  // instead, which is where the PRAGMA allow-list earns its keep. Checked
  // directly against the gate, with no DuckDB file needed.
  const { readOnlyStatement } = await import('../server/writeGate.js');
  assert.equal(readOnlyStatement('PRAGMA optimize').ok, false);
  assert.equal(readOnlyStatement('PRAGMA wal_checkpoint').ok, false);
  assert.equal(readOnlyStatement('PRAGMA integrity_check').ok, true);
});

test('a diagnostic cannot be used to smuggle a write', async () => {
  delete process.env.ALLOW_DB_WRITES;
  const before = readFileSync(good);
  const r = await executeQuery(conn(good), 'PRAGMA integrity_check; DELETE FROM parent', { readOnly: true });
  assert.equal(r.success, false);
  assert.deepEqual(readFileSync(good), before);
  // And the rows really are still there.
  const check = await executeQuery(conn(good), 'SELECT COUNT(*) AS n FROM parent', { readOnly: true });
  assert.equal(Number(Object.values(check.rows[0])[0]), 2);
});

test('writing to a scratch file still works when write mode is on', async () => {
  // The negative control: if writes were broken generally, the test above would
  // pass for the wrong reason.
  process.env.ALLOW_DB_WRITES = '1';
  const scratch = join(dir, 'scratch.db');
  writeFileSync(scratch, '');
  const made = await executeQuery(conn(scratch), 'CREATE TABLE t (a INTEGER)', { readOnly: false });
  assert.equal(made.success, true, made.error);
});
