// Session monitor and dashboard beyond the SQL servers. DuckDB and SQLite are
// real files here; MongoDB is proven against a real mongod by `npm run verify:mongo`.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { isOpId, mongoMetrics, mongoSessions } from '../server/mongoMonitor.js';

const dir = mkdtempSync(join(tmpdir(), 'monitor-'));
process.env.DB_PATH = join(dir, 'app.db');
delete process.env.ALLOW_DB_WRITES;
let http;
let post;
let duck;

before(async () => {
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const file = join(dir, 'shop.duckdb');
  const instance = await DuckDBInstance.create(file);
  const c = await instance.connect();
  await c.run('CREATE TABLE a (id INTEGER); CREATE TABLE b (id INTEGER); CREATE VIEW v AS SELECT * FROM a');
  await c.run('INSERT INTO a SELECT * FROM range(1000); CHECKPOINT');
  c.closeSync();
  instance.closeSync();

  const app = express();
  app.use(express.json());
  app.use('/connections', (await import('../server/routes/connections.js')).default);
  app.use('/admin', (await import('../server/routes/admin.js')).default);
  await new Promise((r) => { http = app.listen(0, '127.0.0.1', r); });
  post = async (path, body) => (await fetch(`http://127.0.0.1:${http.address().port}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  const made = await post('/connections', { name: 'duck', type: 'duckdb', filepath: file });
  duck = made.connection?.id ?? made.id;
});
after(async () => {
  http?.closeAllConnections();
  http?.close();
  (await import('../server/db.js')).getDb().close();
  rmSync(dir, { recursive: true, force: true });
});

test('DuckDB: the dashboard has version, size and table count', async () => {
  const r = await post('/admin/metrics', { connectionId: duck });
  assert.equal(r.success, true, r.error);
  assert.equal(r.metrics.tableCount, 2);
  assert.ok(r.metrics.dbSizeBytes > 0, `size ${r.metrics.dbSizeBytes}`);
  assert.match(r.metrics.version, /^v\d/);
  assert.equal(r.metrics.sessions, null);
});

test('DuckDB: a file has no sessions, which is not an error', async () => {
  assert.deepEqual(await post('/admin/sessions', { connectionId: duck }), { success: true, sessions: [] });
  assert.match((await post('/admin/kill', { connectionId: duck, pid: 1 })).error, /no server sessions/);
});

test('MongoDB: ending an operation is a write, refused while the app is read-only', async () => {
  const made = await post('/connections', { name: 'mongo', type: 'mongodb', host: '127.0.0.1', port: 1, database: 'x' });
  const r = await post('/admin/kill', { connectionId: made.connection?.id ?? made.id, pid: 12 });
  assert.equal(r.success, false);
  assert.match(r.error, /read-only/i);
});

// The shapes below are a real mongod's (8.2), cut down.
const ops = [
  { opid: 1, desc: 'JournalFlusher', active: true },                                       // the server's own
  { opid: 2, client: '127.0.0.1:1', active: true, command: { hello: 1 } },                 // a driver's heartbeat
  { opid: 3, client: '127.0.0.1:2', active: true, command: { aggregate: 1, pipeline: [{ $currentOp: {} }] } }, // this question
  { opid: 4, client: '127.0.0.1:3', appName: 'shell', active: true, waitingForLock: true, ns: 'shop.orders', microsecs_running: '2500000', effectiveUsers: [{ user: 'ann' }], command: { insert: 'orders', lsid: {}, $db: 'shop' } },
  { client: '127.0.0.1:4', active: false, transaction: {}, type: 'idleSession' },
];
const ask = async (command) => {
  if (command.aggregate) return { cursor: { firstBatch: ops } };
  if (command.buildInfo) return { version: '8.2.6' };
  if (command.listCollections) return { cursor: { firstBatch: [{ name: 'orders', type: 'collection' }, { name: 'system.views', type: 'collection' }, { name: 'recent', type: 'view' }] } };
  if (command.dbStats) return { storageSize: 100, indexSize: 50, collections: 2 };
  throw new Error('not authorized on admin');
};

test('MongoDB: only what clients run is listed', async () => {
  const sessions = await mongoSessions(ask);
  assert.deepEqual(sessions.map((s) => [s.pid, s.state]), [[4, 'waiting for lock'], [null, 'idle in transaction']]);
  assert.deepEqual(sessions[0], { pid: 4, user: 'ann', database: 'shop', state: 'waiting for lock', query: '{"insert":"orders"}', duration: 2.5, application: 'shell' });
});

test('MongoDB: a command that is refused loses its own number only; views are not collections', async () => {
  const m = await mongoMetrics(ask, 'shop');
  assert.equal(m.sessions, null);       // serverStatus was refused
  assert.equal(m.dbSizeBytes, 150);
  assert.equal(m.tableCount, 1);
  assert.equal(m.longestQuerySec, 2.5);
});

test('MongoDB: a sign-in without the privilege is told which role it needs', async () => {
  await assert.rejects(mongoSessions(async () => { throw new Error('not authorized on admin to execute command {}'); }), /clusterMonitor/);
  assert.deepEqual([isOpId(12), isOpId('shard01:44'), isOpId('1; x'), isOpId(null)], [true, true, false, false]);
});
