// Saving a script again overwrites it: the route must keep what it overwrote.
// A throwaway app store, never data/connections.db.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'script-version-'));
process.env.DB_PATH = join(dir, 'app.db');

const express = (await import('express')).default;
const { getDb } = await import('../server/db.js');
const scripts = (await import('../server/routes/scripts.js')).default;

const server = express().use(express.json()).use('/scripts', scripts).listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
after(() => { server.close(); getDb().close(); rmSync(dir, { recursive: true, force: true }); });

const call = async (method, path, body) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/scripts${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  return res.json();
};

test('an update changes the script in place and keeps the earlier text as a version', async () => {
  const { id } = await call('POST', '', { name: 'Revenue', sql: 'SELECT 1' });
  assert.equal((await call('PUT', `/${id}`, { sql: 'SELECT 2' })).success, true);
  assert.equal((await call('PUT', `/${id}`, { sql: 'SELECT 3' })).success, true);

  const rows = getDb().prepare('SELECT name, sql FROM saved_scripts').all();
  assert.deepEqual(rows, [{ name: 'Revenue', sql: 'SELECT 3' }]);
  const kept = getDb().prepare('SELECT sql FROM script_history WHERE script_id=? ORDER BY id').all(id);
  assert.deepEqual(kept.map((v) => v.sql), ['SELECT 1', 'SELECT 2']);
});
