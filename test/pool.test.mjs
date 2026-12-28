import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { poolKey, acquirePool, poolCount, clearPools } from '../server/pool.js';

afterEach(() => clearPools());

test('poolKey is stable, changes with whatever a pool is opened with, and never shows the password', () => {
  const conn = { type: 'postgresql', host: 'h', port: 5432, database: 'd', username: 'u', password: 'secret' };
  const a = poolKey(conn);
  assert.equal(a, poolKey({ ...conn }));
  for (const other of [{ host: 'h2' }, { password: 'different' }, { ssl_mode: 'verify-full' }, { driver_props: '{"a":1}' }]) assert.notEqual(a, poolKey({ ...conn, ...other }));
  assert.equal(a.includes('secret'), false);
});

test('acquirePool reuses one pool per key, distinct per key', async () => {
  let made = 0;
  const factory = () => { made += 1; return { id: made }; };
  const p1 = await acquirePool('k1', factory);
  const p2 = await acquirePool('k1', factory);
  const p3 = await acquirePool('k2', factory);
  assert.equal(p1, p2);          // same key → same pool
  assert.equal(made, 2);         // factory ran once per distinct key
  assert.notEqual(p1, p3);
  assert.equal(poolCount(), 2);
});

test('idle eviction closes and drops the pool', async () => {
  let evicted = null;
  await acquirePool('k', () => ({ id: 1 }), { idleMs: 20, onEvict: (v) => { evicted = v; } });
  assert.equal(poolCount(), 1);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(poolCount(), 0);
  assert.deepEqual(evicted, { id: 1 });
});

test('two requests at once share one pool, and a failed one is not kept', async () => {
  let made = 0;
  const [a, b] = await Promise.all([1, 2].map(() => acquirePool('same', async () => ({ n: ++made }))));
  assert.equal(a, b);
  await assert.rejects(acquirePool('bad', async () => { throw new Error('no'); }), /no/);
  assert.deepEqual(await acquirePool('bad', async () => ({ ok: 1 })), { ok: 1 });
});

test('clearPools closes everything', async () => {
  const closed = [];
  await acquirePool('a', () => ({ n: 'a' }), { onEvict: (v) => closed.push(v.n) });
  await acquirePool('b', () => ({ n: 'b' }), { onEvict: (v) => closed.push(v.n) });
  clearPools();
  assert.equal(poolCount(), 0);
  assert.deepEqual(closed.sort(), ['a', 'b']);
});
