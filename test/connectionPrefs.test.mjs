import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

// Minimal localStorage shim for the pure-prefs module (runs under node).
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const prefs = await import('../src/utils/connectionPrefs.js');

beforeEach(() => store.clear());

test('favorites toggle on and off and persist', () => {
  assert.equal(prefs.loadFavorites().has(3), false);
  prefs.toggleFavorite(3);
  assert.equal(prefs.loadFavorites().has(3), true);
  assert.deepEqual([...prefs.loadFavorites()], [3]);
  prefs.toggleFavorite(3);
  assert.equal(prefs.loadFavorites().has(3), false);
});

test('recent list is most-recent-first, de-duped, capped at 8', () => {
  for (let i = 1; i <= 10; i++) prefs.pushRecent(i);
  const r = prefs.loadRecent();
  assert.equal(r.length, 8);
  assert.equal(r[0], 10);
  prefs.pushRecent(3); // moves 3 to front, no duplicate
  const r2 = prefs.loadRecent();
  assert.equal(r2[0], 3);
  assert.equal(r2.filter((x) => x === 3).length, 1);
});

test('pruneMissing drops ids without a saved connection', () => {
  prefs.toggleFavorite(1); prefs.toggleFavorite(2);
  prefs.pushRecent(1); prefs.pushRecent(2);
  prefs.pruneMissing([2]);
  assert.deepEqual([...prefs.loadFavorites()], [2]);
  assert.deepEqual(prefs.loadRecent(), [2]);
});
