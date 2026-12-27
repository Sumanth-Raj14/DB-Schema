// api.js request(): a caller's own headers must not throw away the session.
//
// Found by driving the UI with REQUIRE_AUTH=1: request() merged the caller's
// headers into one object and then spread the caller's options AFTER it — and
// those options still held `headers`, which replaced the merged object. Every
// call that passed a header (git commit, version diff, the debugger controls,
// the JDBC URL builder, practice import) went out with no Authorization and got
// a 401. With auth off — the desktop default — it was invisible.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
beforeEach(() => {
  calls.length = 0;
  const store = new Map([['bbf_auth_token', 'tok-123']]);
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) };
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  };
});
afterEach(() => { delete globalThis.localStorage; delete globalThis.fetch; });

const { api } = await import('../src/utils/api.js');
const headersOf = (i = 0) => calls[i].init.headers;

test('a call that passes its own headers still sends the session token', async () => {
  await api.gitCommit({ name: 'r', sql: 'SELECT 1' });
  assert.equal(headersOf().Authorization, 'Bearer tok-123');
  assert.equal(headersOf()['Content-Type'], 'application/json');
  assert.equal(calls[0].init.method, 'POST');
});

test('every header-passing call keeps the token', async () => {
  await api.scriptDiff({ fromSql: 'a', toSql: 'b' });
  await api.debugEnd(7, 'rollback');
  await api.buildDriverUrl('h2', { host: 'x' });
  for (let i = 0; i < calls.length; i++) assert.equal(headersOf(i).Authorization, 'Bearer tok-123', calls[i].url);
});

test('a caller can still override the content type', async () => {
  await api.practiceImport(new ArrayBuffer(4));
  assert.equal(headersOf()['Content-Type'], 'application/octet-stream');
  assert.equal(headersOf().Authorization, 'Bearer tok-123');
});

test('calls without custom headers are unchanged', async () => {
  await api.getConnections();
  assert.equal(headersOf().Authorization, 'Bearer tok-123');
  assert.equal(headersOf()['Content-Type'], 'application/json');
});

test('no token, no Authorization header at all', async () => {
  globalThis.localStorage.removeItem('bbf_auth_token');
  await api.gitCommit({ name: 'r', sql: '' });
  assert.equal('Authorization' in headersOf(), false);
});
