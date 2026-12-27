import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { poolKey, acquirePool, poolCount, clearPools } from '../server/pool.js';

afterEach(() => clearPools());

test('poolKey is stable and excludes the password', () => {
  const a = poolKey({ type: 'postgresql', host: 'h', port: 5432, database: 'd', username: 'u', password: 'secret' });
  const b = poolKey({ type: 'postgresql', host: 'h', port: 5432, database: 'd', username: 'u', password: 'different' });
  assert.equal(a, b);
  assert.notEqual(a, poolKey({ type: 'postgresql', host: 'h2', port: 5432, database: 'd', username: 'u' }));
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

test('clearPools closes everything', async () => {
  const closed = [];
  await acquirePool('a', () => ({ n: 'a' }), { onEvict: (v) => closed.push(v.n) });
  await acquirePool('b', () => ({ n: 'b' }), { onEvict: (v) => closed.push(v.n) });
  clearPools();
  assert.equal(poolCount(), 0);
  assert.deepEqual(closed.sort(), ['a', 'b']);
});
