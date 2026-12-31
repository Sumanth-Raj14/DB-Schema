// Read-only for the two actions SQLite does not have: writing a table or column
// comment, and ending another session. A real server without ALLOW_DB_WRITES, a
// throwaway PostgreSQL (never one of the user's), and the database read back
// afterwards. A server WITH the switch on is the positive control.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { freePort, startServer } from './helpers/gateServer.mjs';
import { reapEmbeddedPostgres } from './helpers/reapEmbeddedPostgres.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ro-actions-'));
let server; let db; let bystander; let pid; let off; let on;
const ids = {};

const comments = async () => (await db.query(
  "SELECT obj_description('t'::regclass) AS tbl, col_description('t'::regclass, 2) AS col")).rows[0];
const alive = async () => (await db.query('SELECT count(*)::int AS n FROM pg_stat_activity WHERE pid = $1', [pid])).rows[0].n === 1;

before(async () => {
  const port = await freePort();
  server = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'], databaseDir: join(dir, 'data'),
    user: 'v', password: 'v', port, persistent: true, onLog: () => {}, onError: () => {},
  });
  await server.initialise();
  await server.start();
  const at = { host: '127.0.0.1', port, user: 'v', password: 'v', database: 'postgres' };
  db = new pg.Client(at);
  await db.connect();
  await db.query("CREATE TABLE t (id int, v text); COMMENT ON TABLE t IS 'table'; COMMENT ON COLUMN t.v IS 'column'");
  bystander = new pg.Client(at);
  bystander.on('error', () => {}); // the positive control ends it
  await bystander.connect();
  pid = (await bystander.query('SELECT pg_backend_pid() AS p')).rows[0].p;

  off = await startServer({ appDb: join(dir, 'off.db'), writes: false });
  on = await startServer({ appDb: join(dir, 'on.db'), writes: true });
  for (const [name, app] of [['off', off], ['on', on]]) {
    await app.call('POST', '/connections', { name, type: 'postgresql', host: '127.0.0.1', port, username: 'v', password: 'v', database: 'postgres' });
    ids[name] = (await app.call('GET', '/connections')).json.connections.find((c) => c.name === name).id;
  }
});

after(async () => {
  off?.stop(); on?.stop();
  await bystander?.end().catch(() => {});
  await db?.end().catch(() => {});
  await server?.stop().catch(() => {});
  reapEmbeddedPostgres();
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* released a moment later on Windows */ }
});

const actions = (connectionId) => [
  ['/schema/comment', { connectionId, table: 'public.t', comment: 'new table' }],
  ['/schema/comment', { connectionId, table: 'public.t', column: 'v', comment: 'new column' }],
  ['/admin/kill', { connectionId, pid }],
];

test('writes OFF: comments and ending a session are refused', async () => {
  for (const [path, body] of actions(ids.off)) {
    const r = await off.call('POST', path, body);
    assert.equal(r.json?.success, false, `${path}: ${r.text.slice(0, 200)}`);
    assert.match(r.json.error, /ALLOW_DB_WRITES/, 'refused by the read-only gate, not by some other failure');
  }
  assert.deepEqual(await comments(), { tbl: 'table', col: 'column' });
  assert.equal(await alive(), true);
});

test('writes ON (positive control): the same calls take effect', async () => {
  for (const [path, body] of actions(ids.on)) {
    const r = await on.call('POST', path, body);
    assert.equal(r.json?.success, true, `${path}: ${r.text.slice(0, 200)}`);
  }
  assert.deepEqual(await comments(), { tbl: 'new table', col: 'new column' });
  for (let i = 0; i < 50 && await alive(); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await alive(), false);
});
