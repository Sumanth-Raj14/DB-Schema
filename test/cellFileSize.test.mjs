// A file larger than the 10 MB JSON limit allows can be stored in a column; only the two routes
// that save one row take a larger body, only after sign-in, and only up to a stated size.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import { freePort, startApp } from './helpers/gateServer.mjs';
import { MAX_CELL_FILE_MB } from '../src/utils/cellTypes.js';

const PORT = await freePort();
const LOCKED = await freePort();
const dir = mkdtempSync(join(tmpdir(), 'plc-cell-'));
const target = join(dir, 'files.db');
const servers = [];
let id;
const post = async (path, body, port = PORT) => {
  const r = await fetch(`http://127.0.0.1:${port}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
};
const file = (mb) => ({ type: 'Buffer', base64: Buffer.alloc(mb * 1024 * 1024, 7).toString('base64') });
const stored = (key) => {
  const db = new Database(target, { readonly: true });
  try { return db.prepare('SELECT length(body) AS n FROM doc WHERE id=?').get(key)?.n; } finally { db.close(); }
};

before(async () => {
  new Database(target).exec('CREATE TABLE doc (id INTEGER PRIMARY KEY, body BLOB)').close();
  servers.push(await startApp({ PORT, DB_PATH: join(dir, 'app.db'), REQUIRE_AUTH: '', API_TOKEN: '', WEB_MODE: '', ALLOW_DB_WRITES: '1' }));
  servers.push(await startApp({ PORT: LOCKED, DB_PATH: join(dir, 'locked.db'), REQUIRE_AUTH: '1', API_TOKEN: '', WEB_MODE: '' }));
  id = (await post('/connections', { name: 'Files', type: 'sqlite', filepath: target })).body.id;
});
after(async () => {
  for (const s of servers) { const gone = new Promise((r) => s.once('exit', r)); s.kill(); await gone; }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a file of the stated size is inserted and updated', async () => {
  const base = { connectionId: id, table: 'doc' };
  const made = await post('/data/insert', { ...base, values: { id: 1, body: file(MAX_CELL_FILE_MB) } });
  assert.equal(made.body.success, true, made.body.error);
  assert.equal(stored(1), MAX_CELL_FILE_MB * 1024 * 1024);
  const changed = await post('/data/update', { ...base, pk: { id: 1 }, changes: { body: file(12) } });
  assert.equal(changed.body.success, true, changed.body.error);
  assert.equal(stored(1), 12 * 1024 * 1024);
});

test('a row past the limit is refused with the maximum named', async () => {
  const r = await post('/data/update', { connectionId: id, table: 'doc', pk: { id: 1 }, changes: { body: file(MAX_CELL_FILE_MB + 8) } });
  assert.equal(r.status, 413);
  assert.ok(r.body.error.includes(`${MAX_CELL_FILE_MB} MB`), r.body.error);
});

test('every other route keeps the 10 MB limit', async () => {
  const r = await post('/data/bulk-insert', { connectionId: id, table: 'doc', columns: ['body'], rows: [[file(9)]] });
  assert.equal(r.status, 413);
});

test('the larger body is read only after sign-in', async () => {
  const r = await post('/data/insert', { connectionId: id, table: 'doc', values: { body: file(MAX_CELL_FILE_MB + 8) } }, LOCKED);
  assert.equal(r.status, 401, 'refused for who is asking, not for the size of what was sent');
});
