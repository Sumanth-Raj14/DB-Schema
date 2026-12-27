// X5: dumps kept on the server can be listed, filtered, restored and deleted.
// A real server and a real SQLite file, both thrown away afterwards.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import { needsAdmin } from '../server/auth.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3218;
const dir = mkdtempSync(join(tmpdir(), 'plc-dumps-'));
const target = join(dir, 'shop.db');
let srv; let id;
const j = async (path, options = {}) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, { headers: { 'Content-Type': 'application/json' }, ...options });
  return { status: r.status, body: await r.json() };
};
const save = (sql, q) => j(`/backup/dumps?${new URLSearchParams({ connectionId: id, ...q })}`, { method: 'POST', body: sql, headers: { 'Content-Type': 'text/plain' } });

before(async () => {
  new Database(target).exec('CREATE TABLE seed (x)').close();
  srv = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB_PATH: join(dir, 'app.db'), REQUIRE_AUTH: '', API_TOKEN: '', ALLOW_DB_WRITES: '1' },
  });
  for (let i = 0; i < 300; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/health`)).ok) break; } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  id = (await j('/connections', { method: 'POST', body: JSON.stringify({ name: 'Shop', type: 'sqlite', filepath: target }) })).body.id;
});
after(async () => {
  if (srv) { const gone = new Promise((r) => srv.once('exit', r)); srv.kill(); await gone; }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a dump is stored, listed, filtered, and restored from the server copy', async () => {
  // Past the 10 MB limit on JSON bodies, and not ASCII only.
  const sql = `CREATE TABLE parts (name TEXT);\nINSERT INTO parts VALUES ('Schraube Ø5 — 螺丝');\n-- ${'x'.repeat(11 * 1024 * 1024)}\n`;
  const a = await save(sql, { name: 'nightly.sql', database: 'main', incomplete: 'main.log' });
  assert.equal(a.status, 200, a.body.error);
  assert.equal(a.body.dump.bytes, Buffer.byteLength(sql));
  assert.equal(a.body.dump.incomplete, 'main.log', 'a partial dump stays marked as one');
  await save('SELECT 1;', { name: '100%_done.sql' });

  const names = async (q) => (await j(`/backup/dumps?${new URLSearchParams(q)}`)).body.dumps.map((d) => d.name);
  assert.deepEqual(await names({ connectionId: id }), ['100%_done.sql', 'nightly.sql'], 'newest first');
  assert.deepEqual(await names({ q: 'NIGHT' }), ['nightly.sql']);
  assert.deepEqual(await names({ q: '%' }), ['100%_done.sql'], 'a wildcard is searched for, not obeyed');
  assert.deepEqual(await names({ connectionId: id + 1 }), []);

  const back = await j(`/backup/dumps/${a.body.dump.id}`);
  assert.equal(back.body.sql, sql);

  const body = { connectionId: id, dumpId: a.body.dump.id };
  const refused = await j('/backup/restore', { method: 'POST', body: JSON.stringify(body) });
  assert.equal(refused.body.code, 'CONFIRM_REQUIRED', 'the typed name still guards it');
  const done = await j('/backup/restore', { method: 'POST', body: JSON.stringify({ ...body, confirm: 'Shop' }) });
  assert.equal(done.body.success, true, done.body.error);
  const db = new Database(target, { readonly: true });
  assert.equal(db.prepare('SELECT name FROM parts').get().name, 'Schraube Ø5 — 螺丝');
  db.close();
});

test('deleting removes the row and the file; an unknown, empty or unowned dump is refused', async () => {
  const { body } = await save('SELECT 2;', { name: 'gone.sql' });
  const file = join(dir, 'dumps', `${body.dump.id}.sql.gz`);
  assert.ok(existsSync(file));
  assert.equal((await j(`/backup/dumps/${body.dump.id}`, { method: 'DELETE' })).status, 200);
  assert.equal(existsSync(file), false);
  assert.equal((await j(`/backup/dumps/${body.dump.id}`)).status, 404);
  assert.equal((await j('/backup/restore', { method: 'POST', body: JSON.stringify({ connectionId: id, dumpId: 999, confirm: 'Shop' }) })).status, 404);
  assert.equal((await save('  ', {})).status, 400);
  assert.equal((await j('/backup/dumps?connectionId=999', { method: 'POST', body: 'x', headers: { 'Content-Type': 'text/plain' } })).status, 404);
  assert.ok(readdirSync(join(dir, 'dumps')).every((f) => /^\d+\.sql\.gz$/.test(f)), 'no temporary file is left');
});

test('on a shared server deleting a stored dump is for administrators; saving and listing are not', () => {
  assert.equal(needsAdmin('DELETE', '/api/backup/dumps/3'), true);
  assert.equal(needsAdmin('POST', '/api/backup/dumps'), false);
  assert.equal(needsAdmin('GET', '/api/backup/dumps'), false);
  assert.equal(needsAdmin('POST', '/api/backup/restore'), true);
});
