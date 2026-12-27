// X2: SQLCipher files — opened with their key by every driver path, and
// encrypted, re-keyed and decrypted without ever risking the original.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { changeSqliteKey, openSqlite, sqliteFileKind } from '../server/sqliteCipher.js';
import { executeQuery, executeTransaction, introspectSchema, testConnection } from '../server/drivers.js';

const KEY = "it's — a 'key'";
let dir;
const make = (name, { page = 4096, wal = false } = {}) => {
  const f = join(dir, name);
  const db = new Database(f);
  db.pragma(`page_size=${page}`);
  if (wal) db.pragma('journal_mode=WAL');
  db.exec("CREATE TABLE parts (id INTEGER PRIMARY KEY, name TEXT); INSERT INTO parts VALUES (3,'bolt'),(9,'Ø5');");
  db.pragma('user_version=7');
  db.close();
  return f;
};
before(() => { dir = mkdtempSync(join(tmpdir(), 'plc-cipher-')); process.env.ALLOW_DB_WRITES = '1'; });
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

for (const opts of [{}, { page: 1024 }, { wal: true }]) {
  test(`encrypt, change key, decrypt keeps every row (${JSON.stringify(opts)})`, async () => {
    const f = make(`round-${opts.page || 0}-${!!opts.wal}.db`, opts);
    const rows = async (key) => { const db = await openSqlite(f, key, { readonly: true }); try { return [db.prepare('SELECT * FROM parts').all(), db.pragma('user_version', { simple: true }), db.pragma('journal_mode', { simple: true })]; } finally { db.close(); } };
    const original = await rows('');
    await changeSqliteKey(f, '', KEY);
    assert.equal(sqliteFileKind(f), 'other');
    assert.ok(!readFileSync(f).includes('bolt'), 'no plaintext is left in the file');
    assert.deepEqual(await rows(KEY), original);
    await assert.rejects(rows('wrong'), /key is wrong/);
    await assert.rejects(rows(''), /encrypted/);
    await changeSqliteKey(f, KEY, 'second');
    await assert.rejects(rows(KEY), /key is wrong/);
    assert.deepEqual(await rows('second'), original);
    await changeSqliteKey(f, 'second', '');
    assert.equal(sqliteFileKind(f), 'plain');
    assert.deepEqual(await rows(''), original);
  });
}

test('every way the app opens SQLite uses the key', async () => {
  const f = make('drivers.db');
  await changeSqliteKey(f, '', KEY);
  const conn = { type: 'sqlite', filepath: f, password: KEY };
  assert.equal((await testConnection(conn)).success, true);
  const bad = await testConnection({ ...conn, password: '' });
  assert.equal(bad.success, false);
  assert.equal(bad.diagnostics.code, 'ENCRYPTED');
  assert.equal((await executeQuery(conn, 'SELECT name FROM parts WHERE id=3', {})).rows.length, 1);
  assert.equal((await executeTransaction(conn, [{ sql: 'UPDATE parts SET name=? WHERE id=3', params: ['nut'] }])).success, true);
  const model = await introspectSchema(conn);
  assert.ok(JSON.stringify(model).includes('parts'));
  assert.equal(sqliteFileKind(f), 'other', 'still encrypted after a write');
});

test('a failure leaves the original untouched and no copy behind', async () => {
  const f = make('busy.db', { wal: true });
  const held = new Database(f);
  held.exec("INSERT INTO parts VALUES (10,'held')");
  await assert.rejects(changeSqliteKey(f, '', KEY), /open/);
  assert.equal(held.prepare('SELECT count(*) n FROM parts').get().n, 3);
  held.close();
  assert.equal(sqliteFileKind(f), 'plain');
  const junk = join(dir, 'junk.db');
  writeFileSync(junk, 'not a database at all, just text');
  await assert.rejects(changeSqliteKey(junk, 'x', 'y'), /key is wrong/);
  assert.equal(readFileSync(junk, 'utf8'), 'not a database at all, just text');
  await assert.rejects(changeSqliteKey(f, '', ''), /not encrypted/);
  assert.deepEqual(readdirSync(dir).filter((n) => n.includes('rekey')), []);
});

test('a key left on a connection to a plain file is ignored', async () => {
  const f = make('stale.db');
  assert.equal((await executeQuery({ type: 'sqlite', filepath: f, password: 'old' }, 'SELECT 1', {})).success, true);
  assert.equal(sqliteFileKind(f), 'plain');
});
