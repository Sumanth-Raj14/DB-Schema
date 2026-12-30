// On a shared server a debugger session and a manual-commit transaction belong to the user
// who started them: to anyone else, an administrator included, they do not exist.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { freePort, startApp, startServer, makeUserDb, snapshot } from './helpers/gateServer.mjs';
import { openTxnSession, txnExec, txnEnd } from '../server/drivers.js';
import { startSession, step, reapIdle } from '../server/debugSession.js';
import { asCaller } from '../server/sessionOwner.js';

const PORT = await freePort();
const stamp = `${process.pid}-${Date.now()}`;
const file = (name) => join(tmpdir(), `plc-owner-${name}-${stamp}.db`);
// One file per open transaction: SQLite lets only one of them write a file at a time.
const APP_DB = file('app');
const DEBUG_DB = file('debug');
const TXN_DB = file('txn');
const SWEEP_DB = file('sweep');
const DESK_APP_DB = file('desk-app');
const DESK_DB = file('desk');
let srv; let debugConn; let txnConn; let ann; const others = {};

const call = async (token, path, body, method = body ? 'POST' : 'GET') => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

before(async () => {
  for (const f of [DEBUG_DB, TXN_DB, SWEEP_DB, DESK_DB]) makeUserDb(f);
  srv = await startApp({ PORT, DB_PATH: APP_DB, REQUIRE_AUTH: '1', API_TOKEN: '', ALLOW_DB_WRITES: '1' });
  const owner = (await call(null, '/auth/register', { username: 'own', password: 'password123' })).body.token;
  for (const [username, role] of [['ann', 'editor'], ['bob', 'editor'], ['adm', 'admin'], ['vi', 'viewer']]) {
    await call(owner, '/users', { username, password: 'password123', role });
    others[username] = (await call(null, '/auth/login', { username, password: 'password123' })).body.token;
  }
  ann = others.ann;
  delete others.ann;
  others.own = owner;
  debugConn = (await call(owner, '/connections', { name: 'd', type: 'sqlite', filepath: DEBUG_DB })).body.id;
  txnConn = (await call(owner, '/connections', { name: 't', type: 'sqlite', filepath: TXN_DB })).body.id;
});
after(() => {
  srv?.kill();
  for (const f of [APP_DB, DEBUG_DB, TXN_DB, SWEEP_DB, DESK_APP_DB, DESK_DB]) {
    for (const x of [f, `${f}-wal`, `${f}-shm`]) if (existsSync(x)) { try { rmSync(x); } catch { /* locked */ } }
  }
});

test('a debugger session does not exist for anyone but its user', async () => {
  const start = await call(ann, '/debug/start', {
    connectionId: debugConn, sql: "INSERT INTO t (v) VALUES ('one'); INSERT INTO t (v) VALUES ('two')",
  });
  assert.equal(start.body.success, true, JSON.stringify(start.body));
  const { id } = start.body;
  await call(ann, `/debug/${id}/watch`, { expression: 'SELECT count(*) FROM t' });
  const before = (await call(ann, `/debug/${id}`)).body;

  // Every way there is to name a session: [method, path after the id, body].
  const asks = [
    ['GET', ''],
    ['POST', '/step', {}],
    ['POST', '/run', {}],
    ['POST', '/breakpoint', { index: 1 }],
    ['POST', '/watch', { expression: 'SELECT v FROM t' }],
    ['DELETE', '/watch/1'],
    ['POST', '/end', { action: 'commit' }],
  ];
  for (const [who, token] of Object.entries(others)) {
    // A viewer's writes are refused before they reach a session.
    for (const [method, tail, body] of who === 'vi' ? asks.slice(0, 1) : asks) {
      const theirs = await call(token, `/debug/${id}${tail}`, body, method);
      const none = await call(token, `/debug/999999${tail}`, body, method);
      assert.deepEqual(theirs, none, `${who} ${method} ${tail}`);
    }
    assert.deepEqual((await call(token, '/debug')).body.sessions, [], `${who} list`);
  }

  assert.deepEqual((await call(ann, `/debug/${id}`)).body, before);
  assert.equal((await call(ann, '/debug')).body.sessions.length, 1);
  const stepped = await call(ann, `/debug/${id}/step`, {});
  assert.equal(stepped.body.cursor, 1, JSON.stringify(stepped.body));
  assert.equal(stepped.body.watches.length, 1);
  assert.equal(stepped.body.statements[1].breakpoint, false);
  assert.equal((await call(ann, `/debug/${id}/end`, { action: 'rollback' })).body.success, true);
});

test('a manual-commit transaction does not exist for anyone but its user', async () => {
  const { sessionId } = (await call(ann, '/txn/begin', { connectionId: txnConn })).body;
  assert.ok(sessionId);
  const mine = await call(ann, '/data/insert', { connectionId: txnConn, table: 't', values: { v: 'ann' }, sessionId });
  assert.equal(mine.body.success, true, JSON.stringify(mine.body));

  const row = { connectionId: txnConn, table: 't', pk: { id: 1 } };
  const asks = [
    ['/txn/exec', { sql: "UPDATE t SET v = 'x'" }],
    ['/data/update', { ...row, changes: { v: 'x' } }],
    ['/data/insert', { connectionId: txnConn, table: 't', values: { v: 'x' } }],
    ['/data/delete', row],
    ['/txn/end', { action: 'rollback' }],
    ['/txn/end', { action: 'commit' }],
  ];
  for (const who of ['bob', 'adm', 'own']) {
    for (const [path, body] of asks) {
      const theirs = await call(others[who], path, { ...body, sessionId });
      const none = await call(others[who], path, { ...body, sessionId: 'no-such-session' });
      assert.deepEqual(theirs, none, `${who} ${path}`);
    }
  }

  const rows = await call(ann, '/txn/exec', { sessionId, sql: 'SELECT v FROM t ORDER BY id' });
  assert.deepEqual(rows.body.rows?.map((r) => r.v), ['a', 'b', 'c', 'ann'], JSON.stringify(rows.body));
  assert.equal((await call(ann, '/txn/end', { sessionId, action: 'commit' })).body.success, true);
});

test('the idle sweep, which is nobody, still rolls an abandoned session back', async () => {
  const before = snapshot(SWEEP_DB);
  const writes = process.env.ALLOW_DB_WRITES;
  process.env.ALLOW_DB_WRITES = '1';
  try {
    let txnId;
    const deps = {
      openTxnSession: async (conn) => { const t = await openTxnSession(conn); txnId = t.sessionId; return t; },
      txnExec,
      txnEnd,
    };
    await asCaller(7, async () => {
      const { id } = await startSession({ type: 'sqlite', filepath: SWEEP_DB }, "INSERT INTO t (v) VALUES ('left')", deps);
      assert.equal((await step(id)).lastStep.success, true);
    });
    assert.equal((await reapIdle(Date.now() + 3_600_000)).length, 1);
    assert.equal((await txnExec(txnId, 'SELECT 1')).code, 'NO_SESSION');
    assert.equal(snapshot(SWEEP_DB), before);
  } finally {
    if (writes === undefined) delete process.env.ALLOW_DB_WRITES; else process.env.ALLOW_DB_WRITES = writes;
  }
});

test('without sign-in, sessions work as they did', async () => {
  const desk = await startServer({ appDb: DESK_APP_DB, writes: true });
  try {
    const connectionId = await desk.addSqlite('s', DESK_DB);
    const { id } = (await desk.call('POST', '/debug/start', { connectionId, sql: 'SELECT 1' })).json;
    assert.equal((await desk.call('GET', '/debug')).json.sessions.length, 1);
    assert.equal((await desk.call('POST', `/debug/${id}/step`, {})).json.lastStep.success, true);
    assert.equal((await desk.call('POST', `/debug/${id}/end`, {})).json.success, true);
    const { sessionId } = (await desk.call('POST', '/txn/begin', { connectionId })).json;
    assert.equal((await desk.call('POST', '/txn/exec', { sessionId, sql: 'SELECT 1' })).json.success, true);
    assert.equal((await desk.call('POST', '/txn/end', { sessionId, action: 'commit' })).json.success, true);
  } finally {
    desk.stop();
  }
});

test('a running query is cancelled only by whoever started it', async () => {
  const { registerCancel, cancelQuery } = await import('../server/drivers.js');
  const { asCaller } = await import('../server/sessionOwner.js');
  let stopped = 0;
  asCaller(1, () => registerCancel('owner-check', 'postgres', async () => { stopped += 1; }));
  assert.deepEqual(await asCaller(2, () => cancelQuery('owner-check')), { cancelled: false });
  assert.equal(stopped, 0);
  assert.deepEqual(await asCaller(1, () => cancelQuery('owner-check')), { cancelled: true });
  assert.equal(stopped, 1);
});
