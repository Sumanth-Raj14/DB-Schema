// Session monitor, dashboard, blocking and dependencies for Redis and Oracle, over
// the app's own routes. Both servers are stand-ins (test/helpers): no real Oracle
// has seen these statements.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { startRespServer } from './helpers/respServer.mjs';
import { oracle } from './helpers/oracleStandIn.mjs';

registerHooks({
  resolve: (specifier, context, next) => (specifier === 'oracledb'
    ? { url: new URL('./helpers/oracleStandIn.mjs', import.meta.url).href, shortCircuit: true }
    : next(specifier, context)),
});

const dir = mkdtempSync(join(tmpdir(), 'monitor-ro-'));
process.env.DB_PATH = join(dir, 'app.db');
delete process.env.ALLOW_DB_WRITES;

const clients = [
  { id: 1, addr: '127.0.0.1:1', name: '', db: 0, idle: 0, flags: 'N', cmd: 'client|list' },   // the one asking
  { id: 7, addr: '127.0.0.1:7', name: 'worker', db: 0, idle: 12, flags: 'b', cmd: 'blpop', user: 'default' },
  { id: 8, addr: '127.0.0.1:8', name: '', db: 2, idle: 3, flags: 'N', cmd: 'get' },
];
let http;
let redis;
let post;
let kv;
let ora;

before(async () => {
  redis = await startRespServer(new Map(), { clients });
  const app = express();
  app.use(express.json());
  app.use('/connections', (await import('../server/routes/connections.js')).default);
  app.use('/admin', (await import('../server/routes/admin.js')).default);
  await new Promise((r) => { http = app.listen(0, '127.0.0.1', r); });
  post = async (path, body) => (await fetch(`http://127.0.0.1:${http.address().port}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  const save = async (body) => { const made = await post('/connections', body); return made.connection?.id ?? made.id; };
  kv = await save({ name: 'kv', type: 'redis', host: '127.0.0.1', port: redis.port });
  ora = await save({ name: 'ora', type: 'oracle', host: '127.0.0.1', port: 1521, database: 'XEPDB1', username: 'app', password: 'x' });
});
after(async () => {
  http?.closeAllConnections();
  http?.close();
  await redis?.stop();
  (await import('../server/db.js')).getDb().close();
  rmSync(dir, { recursive: true, force: true });
});

test('Redis: the clients are listed, without the one asking', async () => {
  const r = await post('/admin/sessions', { connectionId: kv });
  assert.equal(r.success, true, r.error);
  assert.deepEqual(r.sessions, [
    { pid: 7, user: 'default', database: '0', state: 'waiting', query: 'blpop', duration: 12, application: 'worker' },
    { pid: 8, user: null, database: '2', state: 'idle', query: 'get', duration: 3, application: '127.0.0.1:8' },
  ]);
});

test('Redis: ending a client is a write, and says when it had already gone', async () => {
  assert.match((await post('/admin/kill', { connectionId: kv, pid: 8 })).error, /read-only/i);
  assert.equal(clients.length, 3);
  process.env.ALLOW_DB_WRITES = '1';
  try {
    assert.equal((await post('/admin/kill', { connectionId: kv, pid: 8 })).success, true);
    assert.deepEqual(clients.map((c) => c.id), [1, 7]);
    assert.match((await post('/admin/kill', { connectionId: kv, pid: 8 })).error, /already gone/);
  } finally { delete process.env.ALLOW_DB_WRITES; }
});

test('Redis: the dashboard reads INFO, and there is nothing to depend on a key', async () => {
  const { metrics } = await post('/admin/metrics', { connectionId: kv });
  assert.deepEqual([metrics.sessions.total, metrics.dbSizeBytes, metrics.cacheHitPct, metrics.locks, metrics.xact.commits], [2, 1048576, 75, null, 100]);
  assert.match(metrics.version, /^Redis \d/);
  const d = await post('/admin/dependencies', { connectionId: kv, name: 'user' });
  assert.equal(d.success, true);
  assert.match(d.summary, /nothing depends on it/);
});

test('Oracle: sessions carry the sid and serial number that ending one takes', async () => {
  oracle.answers = [[/v\$session s\s+LEFT JOIN v\$sql/, [['12,345', 'APP', 'APP', 'waiting for a lock', 'update t', 9, 'sqlplus']]]];
  const r = await post('/admin/sessions', { connectionId: ora });
  assert.equal(r.success, true, r.error);
  assert.deepEqual(r.sessions, [{ pid: '12,345', user: 'APP', database: 'APP', state: 'waiting for a lock', query: 'update t', duration: 9, application: 'sqlplus' }]);
});

test('Oracle: a sign-in without the catalogue role is told so', async () => {
  oracle.fail = (sql) => (/v\$session/.test(sql) ? 'ORA-00942: table or view does not exist' : null);
  try {
    assert.match((await post('/admin/sessions', { connectionId: ora })).error, /SELECT_CATALOG_ROLE/);
  } finally { oracle.fail = () => null; }
});

test('Oracle: ending a session is a write; a sid alone has its serial number looked up', async () => {
  oracle.ran = [];
  assert.match((await post('/admin/kill', { connectionId: ora, pid: '12,345' })).error, /read-only/i);
  assert.deepEqual(oracle.ran, []);
  process.env.ALLOW_DB_WRITES = '1';
  try {
    oracle.answers = [[/SELECT serial#/, [[678]]]];
    assert.equal((await post('/admin/kill', { connectionId: ora, pid: '12,345' })).success, true);
    assert.equal((await post('/admin/kill', { connectionId: ora, pid: 40 })).success, true);
    assert.deepEqual(oracle.ran.filter((s) => s.startsWith('ALTER')), [
      "ALTER SYSTEM KILL SESSION '12,345' IMMEDIATE", "ALTER SYSTEM KILL SESSION '40,678' IMMEDIATE",
    ]);
    assert.equal((await post('/admin/kill', { connectionId: ora, pid: '1; x' })).success, false);
  } finally { delete process.env.ALLOW_DB_WRITES; }
});

test('Oracle: the blocking chain reads its rows', async () => {
  oracle.answers = [[/blocking_session\) AS/, [
    [10, 'APP', 'APP', 'inactive', 'Idle', 'SQL*Net message from client', 60, 60, null, null],
    [11, 'APP', 'APP', 'active', 'Application', 'enq: TX - row lock contention', 5, 5, 'update t', '10'],
  ]]];
  const r = await post('/admin/blocking', { connectionId: ora });
  assert.equal(r.success, true, r.error);
  assert.deepEqual(r.roots.map((s) => [s.pid, s.waitingBehind, s.txnSeconds]), [[10, 1, 60]]);
});

test('Oracle: what depends on a table is read from all_dependencies', async () => {
  oracle.answers = [[/all_dependencies/, [['APP', 'V_ORDERS', 'VIEW', 'APP', 'ORDERS', 'TABLE']]]];
  const r = await post('/admin/dependencies', { connectionId: ora, schema: 'APP', name: 'ORDERS' });
  assert.equal(r.success, true, r.error);
  assert.match(JSON.stringify(r.impact), /V_ORDERS/);
});

test('Oracle: the dashboard has sessions, counters, cache, size, locks and tables', async () => {
  oracle.answers = [
    [/product_component_version/, [['Oracle Database 21c 21.0']]],
    [/COUNT\(\*\) AS "total"/, [[5, 1, 4]]],
    [/v\$sysstat/, [[30, 2, 1000, 50]]],
    [/user_segments/, [[4096]]],
    [/v\$lock/, [[3]]],
    [/MAX\(last_call_et\)/, [[17]]],
    [/user_tables/, [[9]]],
  ];
  const r = await post('/admin/metrics', { connectionId: ora });
  assert.equal(r.success, true, r.error);
  assert.deepEqual(r.metrics, {
    sessions: { total: 5, active: 1, idle: 4 }, xact: { commits: 30, rollbacks: 2 }, cacheHitPct: 95,
    dbSizeBytes: 4096, locks: 3, longestQuerySec: 17, tableCount: 9, version: 'Oracle Database 21c 21.0',
  });
});
