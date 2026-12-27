/**
 * pool.js — opt-in connection pooling + auto-reconnect.
 *
 * A small keyed registry caches one pool per logical connection. pg.Pool and
 * mysql2 pools transparently reconnect dropped clients, so enabling pooling
 * (conn.pooled) gives auto-reconnect for free. Idle pools are evicted and
 * closed. The registry + key are pure/unit-tested; the actual pg/mysql pool
 * objects are created lazily (live path unverified without those servers).
 *
 * Default behavior is unchanged: callers only use this when conn.pooled is set,
 * so the verified per-request path stays the default.
 */

const registry = new Map(); // key → { value, idleTimer }

/** Stable pool key from non-secret connection identity. */
export function poolKey(conn) {
  return [conn.type, conn.host, conn.port, conn.database, conn.username].join('|');
}

/**
 * Get (or lazily create) a cached pool for `key`. Resets an idle-eviction timer
 * on each use; on eviction the pool is removed and `onEvict` (e.g. pool.end) runs.
 */
export async function acquirePool(key, factory, opts = {}) {
  const idleMs = opts.idleMs ?? 300000;
  let entry = registry.get(key);
  if (!entry) {
    entry = { value: await factory(), onEvict: opts.onEvict };
    registry.set(key, entry);
  }
  clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    registry.delete(key);
    try { entry.onEvict?.(entry.value); } catch { /* noop */ }
  }, idleMs);
  if (entry.idleTimer.unref) entry.idleTimer.unref(); // don't keep the process alive
  return entry.value;
}

/** Number of live pools (for diagnostics/tests). */
export function poolCount() { return registry.size; }

/** Close + clear all pools (used on shutdown and in tests). */
export function clearPools() {
  for (const entry of registry.values()) {
    clearTimeout(entry.idleTimer);
    try { entry.onEvict?.(entry.value); } catch { /* noop */ }
  }
  registry.clear();
}
