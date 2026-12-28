/**
 * verify-form-views.mjs — a form that edits a view on a real PostgreSQL: this
 * script's own server, on a free port, deleted afterwards.
 *
 *   node scripts/verify-form-views.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { FormSession } from '../src/utils/formSession.js';
import { normalizeForm } from '../src/utils/formModel.js';
import { startServer } from '../test/helpers/gateServer.mjs';

const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const dir = mkdtempSync(join(tmpdir(), 'pgv-'));
const login = { host: '127.0.0.1', port, user: 'v', password: 'v', database: 'postgres' };
// persistent: the package's own clean-up gives up at once while Windows still holds
// a file, so the folder is removed below, with retries.
const db = new EmbeddedPostgres({ postgresFlags: ['-c', 'io_method=sync'], databaseDir: join(dir, 'pg'), user: 'v', password: 'v', port, persistent: true, onLog: () => {}, onError: () => {} });
let server; let client; let ok = false;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (!ok) process.exitCode = 1; });
try {
  await db.initialise();
  await db.start();
  client = new pg.Client(login);
  await client.connect();
  await client.query("CREATE TABLE t (id int PRIMARY KEY, v text, day date, at timestamp, ok bool); INSERT INTO t VALUES (1,'a','2026-01-02','2026-01-02 00:30',true),(2,'b',null,null,false); CREATE VIEW w AS SELECT * FROM t WHERE id > 0");
  server = await startServer({ port: 3233, appDb: join(dir, 'app.db'), writes: true });
  await server.call('POST', '/connections', { name: 'pg', type: 'postgresql', ...login, username: 'v' });
  const { connections } = (await server.call('GET', '/connections')).json;
  const post = (path) => async (connectionId, o) => (await server.call('POST', path, { connectionId, ...o })).json;
  const api = { fetchRows: post('/data/rows'), updateRow: post('/data/update'), insertRow: post('/data/insert'), deleteRow: post('/data/delete'), executeQuery: async (id, sql, o) => (await server.call('POST', '/query', { connectionId: id, sql, params: o.params })).json };
  const f = new FormSession({ connections, api, def: normalizeForm({ source: { connection: 'pg', kind: 'view', schema: 'public', table: 'w', keyColumns: ['id'], orderBy: 'id' } }) });
  await f.load();
  // Calendar values stay on their day whatever the time zone of this computer.
  assert.deepEqual([f.record.day, f.record.at], ['2026-01-02', '2026-01-02 00:30:00']);
  f.setValue('v', 'x'); f.setValue('ok', false); f.setValue('day', '2026-03-04');
  assert.equal(await f.save(), true, f.error);
  f.startNew(); f.setValue('id', 3); f.setValue('v', 'n');
  assert.equal(await f.save(), true, f.error);
  const rows = async () => (await client.query('SELECT id, v, day::text, ok FROM t ORDER BY id')).rows;
  assert.deepEqual((await rows())[0], { id: 1, v: 'x', day: '2026-03-04', ok: false });
  await f.go(0);
  assert.equal(await f.remove(), true, f.error);
  assert.deepEqual((await rows()).map((r) => r.id), [2, 3]);
  await f.setSource({ kind: 'query', sql: 'SELECT * FROM t WHERE id >= :n' });
  assert.match(f.error, /needs a value for :n/);
  f.parameters = { n: 3 };
  await f.load();
  assert.equal(f.total, 1);
  ok = true;
} finally {
  await client?.end();
  server?.stop();
  await db.stop();
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 }); }
  catch (e) { console.log(`left behind: ${dir} (${e.code})`); }
}
if (ok) console.log('FORM VIEWS OK');
process.exit(ok ? 0 : 1);
