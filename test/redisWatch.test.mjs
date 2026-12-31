// Watching Redis channels and commands: through the route, against the protocol stand-in.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { freePort, startApp } from './helpers/gateServer.mjs';
import { startRespServer } from './helpers/respServer.mjs';
import { watchRedis } from '../server/drivers/nosql.js';
import { liveStream, MAX_BACKLOG } from '../server/liveStream.js';

const PORT = await freePort();
const DB_PATH = join(tmpdir(), `plc-watch-${process.pid}-${Date.now()}.db`);
let srv; let redis; let owner; let editor; let id;

const call = async (token, path, body) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const open = async (token, body) => {
  const abort = new AbortController();
  const res = await fetch(`http://127.0.0.1:${PORT}/api/connections/${id}/redis-watch`, {
    method: 'POST', body: JSON.stringify(body), signal: abort.signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
  });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const until = async (pattern) => {
    while (!pattern.test(text)) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    return text.trim().split('\n').map((l) => JSON.parse(l));
  };
  return { res, until, close: () => abort.abort() };
};
const soon = async (check) => {
  for (let i = 0; i < 100 && !check(); i += 1) await new Promise((r) => setTimeout(r, 30));
  assert.ok(check());
};

before(async () => {
  redis = await startRespServer();
  srv = await startApp({ PORT, DB_PATH, REQUIRE_AUTH: '1', API_TOKEN: '', ALLOW_DB_WRITES: '' });
  owner = (await call(null, '/auth/register', { username: 'own', password: 'password123' })).body.token;
  await call(owner, '/users', { username: 'ed', password: 'password123', role: 'editor' });
  editor = (await call(null, '/auth/login', { username: 'ed', password: 'password123' })).body.token;
  id = (await call(owner, '/connections', { name: 'r', type: 'redis', host: '127.0.0.1', port: redis.port })).body.id;
});
after(async () => {
  srv?.kill();
  await redis?.stop();
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) if (existsSync(f)) { try { rmSync(f); } catch { /* locked */ } }
});

test('channels that match the pattern arrive, and closing the request ends the watch', async () => {
  const watch = await open(owner, { mode: 'channels', pattern: 'news.*' });
  await watch.until(/"ready"/);
  redis.publish('other', 'no');
  redis.publish('news.sport', 'won');
  const events = await watch.until(/won/);
  assert.deepEqual(events.filter((e) => e.type === 'line'), [{ type: 'line', channel: 'news.sport', text: 'won' }]);
  assert.equal(redis.watchers(), 1);
  watch.close();
  await soon(() => redis.watchers() === 0);
});

test('the command view shows other clients’ commands, cut to length and with passwords hidden', async () => {
  const watch = await open(owner, { mode: 'commands' });
  await watch.until(/"ready"/);
  const { createClient } = await import('redis');
  const other = createClient({ RESP: 2, socket: { host: '127.0.0.1', port: redis.port } });
  await other.connect();
  await other.sendCommand(['AUTH', 'hunter2']);
  await other.sendCommand(['SET', 'big', 'x'.repeat(100_000)]);
  const events = await watch.until(/\\"big\\"/);
  other.destroy();
  watch.close();
  const lines = events.filter((e) => e.type === 'line').map((e) => e.text);
  assert.ok(lines.some((l) => l.endsWith('"AUTH" (hidden)')), lines.join('\n').slice(0, 500));
  assert.ok(!lines.join().includes('hunter2'));
  assert.ok(lines.every((l) => l.length < 4100));
  await soon(() => redis.watchers() === 0);
});

test('only someone who may change the connection is offered or given a watch', async () => {
  assert.equal((await call(owner, `/connections/${id}/tools`)).body.redisWatch, true);
  assert.equal((await call(editor, `/connections/${id}/tools`)).body.redisWatch, false);
  assert.equal((await call(editor, `/connections/${id}/redis-watch`, { mode: 'commands' })).status, 403);
  assert.equal(redis.watchers(), 0);
});

test('an idle watch ends by itself and lets go of the server', async () => {
  const sent = [];
  const res = { writeHead() {}, flushHeaders() {}, on() {}, end() { sent.push('closed'); }, write(t) { sent.push(t); }, writableLength: 0 };
  const stream = liveStream({}, res, { idleMs: 80, maxMs: 5000 });
  await watchRedis({ host: '127.0.0.1', port: redis.port }, { mode: 'channels' }, stream.send, stream.stopped);
  assert.match(sent.join(''), /"reason":"idle"/);
  assert.equal(sent.at(-1), 'closed');
  await soon(() => redis.watchers() === 0);
});

test('a reader that falls behind loses lines and is told, rather than the server keeping them', () => {
  const sent = [];
  const res = { writeHead() {}, flushHeaders() {}, on() {}, end() {}, write(t) { sent.push(JSON.parse(t)); }, writableLength: MAX_BACKLOG + 1 };
  const stream = liveStream({}, res, { idleMs: 5000, maxMs: 5000 });
  stream.send({ type: 'line', text: 'a' });
  stream.send({ type: 'line', text: 'b' });
  assert.equal(sent.length, 0);
  res.writableLength = 0;
  stream.send({ type: 'line', text: 'c' });
  assert.deepEqual(sent, [{ type: 'dropped', count: 2 }, { type: 'line', text: 'c' }]);
  stream.end();
});
