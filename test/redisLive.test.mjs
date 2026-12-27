// The Redis driver against a real socket speaking real RESP.
//
// Redis has no Windows build, so the alternative was leaving the command and
// introspection paths untested. The server in test/helpers is a protocol stub —
// it verifies THIS driver, and claims nothing about Redis itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startRespServer } from './helpers/respServer.mjs';

// These fixtures write to a throwaway database through the drivers directly,
// and the drivers refuse writes unless the server's write switch is on.
process.env.ALLOW_DB_WRITES = '1';


let driverPresent = true;
try { await import('redis'); } catch { driverPresent = false; }

const fixture = () => new Map([
  ['user:1', { type: 'hash', value: {} }],
  ['user:2', { type: 'hash', value: {} }],
  ['user:3', { type: 'hash', value: {} }],
  ['session:abc', { type: 'string', value: 'token', ttl: 300 }],
  ['session:def', { type: 'string', value: 'token2', ttl: 60 }],
  ['counter', { type: 'string', value: '42' }],
]);

test('testRedis reports the server version', async (t) => {
  if (!driverPresent) return t.skip('redis package not installed');
  const srv = await startRespServer(fixture(), { version: '7.2.4' });
  try {
    const { testRedis } = await import('../server/drivers/nosql.js');
    const r = await testRedis({ host: '127.0.0.1', port: srv.port });
    assert.equal(r.success, true, r.error);
    assert.equal(r.version, '7.2.4');
    assert.match(r.info, /Redis 7\.2\.4/);
  } finally { await srv.stop(); }
});

test('introspectRedis groups keys by namespace into tables', async (t) => {
  if (!driverPresent) return t.skip('redis package not installed');
  const srv = await startRespServer(fixture());
  try {
    const { introspectRedis } = await import('../server/drivers/nosql.js');
    const r = await introspectRedis({ host: '127.0.0.1', port: srv.port });
    assert.equal(r.success, true, r.error);

    const names = r.tables.map((t2) => t2.name).sort();
    assert.deepEqual(names, ['(root)', 'session', 'user'],
      'keys should group by prefix, with unprefixed keys under (root)');

    const user = r.tables.find((t2) => t2.name === 'user');
    assert.equal(user.rowCount, 3, 'the group should count its keys');
    assert.deepEqual(user.columns.map((c) => c.name), ['key', 'type', 'ttl', 'value']);
    assert.deepEqual(user.primaryKey, ['key']);
    assert.match(user.comment, /3 keys matching user:\*/);
  } finally { await srv.stop(); }
});

test('the biggest namespace is listed first', async (t) => {
  if (!driverPresent) return t.skip('redis package not installed');
  const srv = await startRespServer(fixture());
  try {
    const { introspectRedis } = await import('../server/drivers/nosql.js');
    const r = await introspectRedis({ host: '127.0.0.1', port: srv.port });
    assert.equal(r.tables[0].name, 'user', 'ordering by size puts the useful ones on top');
  } finally { await srv.stop(); }
});

test('the sampled Redis type reaches the value column', async (t) => {
  if (!driverPresent) return t.skip('redis package not installed');
  const srv = await startRespServer(fixture());
  try {
    const { introspectRedis } = await import('../server/drivers/nosql.js');
    const r = await introspectRedis({ host: '127.0.0.1', port: srv.port });
    const user = r.tables.find((t2) => t2.name === 'user');
    assert.equal(user.columns.find((c) => c.name === 'value').type, 'hash');
    const session = r.tables.find((t2) => t2.name === 'session');
    assert.equal(session.columns.find((c) => c.name === 'value').type, 'string');
  } finally { await srv.stop(); }
});

test('SCAN with a pattern returns matching keys', async (t) => {
  if (!driverPresent) return t.skip('redis package not installed');
  const srv = await startRespServer(fixture());
  try {
    const { execRedis } = await import('../server/drivers/nosql.js');
    const r = await execRedis({ host: '127.0.0.1', port: srv.port }, 'SCAN user:*', true);
    assert.equal(r.success, true, r.error);
    assert.equal(r.rows.length, 3);
    assert.deepEqual(r.fields, ['key']);
    assert.ok(r.rows.every((row) => row.key.startsWith('user:')));
  } finally { await srv.stop(); }
});

test('a plain command returns its result', async (t) => {
  if (!driverPresent) return t.skip('redis package not installed');
  const srv = await startRespServer(fixture());
  try {
    const { execRedis } = await import('../server/drivers/nosql.js');
    const r = await execRedis({ host: '127.0.0.1', port: srv.port }, 'GET counter', true);
    assert.equal(r.success, true, r.error);
    assert.equal(r.rows[0].result, '42');
  } finally { await srv.stop(); }
});

test('a write is refused read-only and succeeds when allowed', async (t) => {
  if (!driverPresent) return t.skip('redis package not installed');
  const srv = await startRespServer(fixture());
  try {
    const { execRedis } = await import('../server/drivers/nosql.js');
    const conn = { host: '127.0.0.1', port: srv.port };

    const blocked = await execRedis(conn, 'DEL counter', true);
    assert.equal(blocked.success, false);
    assert.equal(blocked.diagnostics?.code, 'READ_ONLY');
    assert.ok(srv.data.has('counter'), 'the key must still be there');

    const allowed = await execRedis(conn, 'DEL counter', false);
    assert.equal(allowed.success, true, allowed.error);
    assert.equal(srv.data.has('counter'), false, 'the delete should have happened');
  } finally { await srv.stop(); }
});

test('an unreachable server fails quickly instead of hanging', async (t) => {
  if (!driverPresent) return t.skip('redis package not installed');
  // node-redis retries forever by default; without an explicit strategy this
  // never returned at all. Measured before the fix: no result, ever.
  const { testRedis } = await import('../server/drivers/nosql.js');
  const started = Date.now();
  const r = await testRedis({ host: '127.0.0.1', port: 1 });
  const elapsed = Date.now() - started;
  assert.equal(r.success, false);
  assert.ok(elapsed < 15000, `took ${elapsed}ms — it should give up quickly`);
  assert.match(r.error, /Could not reach Redis/);
});
