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

import { createHash } from 'node:crypto';

const registry = new Map(); // key → { value, idleTimer }

/**
 * Stable pool key. A pool signs in once, so another password, a stricter SSL
 * mode or other driver settings must not be served by one opened without them;
 * they are in the key as a digest, never as themselves.
 */
export function poolKey(conn) {
  const rest = createHash('sha256').update(JSON.stringify([conn.password, conn.ssl, conn.ssl_mode, conn.ssl_reject_unauthorized,
    conn.ssl_ca, conn.ssl_cert, conn.ssl_key, conn.ssl_key_password, conn.ssl_server_name, conn.keep_alive ?? conn.keepAlive, conn.driver_props ?? conn.driverProps, conn.auth_mode ?? conn.authMode,
    conn.aws_region ?? conn.awsRegion, conn.aws_access_key_id ?? conn.awsAccessKeyId, conn.aws_secret_access_key ?? conn.awsSecretAccessKey])).digest('hex');
  // The id keeps one saved connection's pool apart, so deleting it closes that one only.
  return [conn.id, conn.type, conn.host, conn.port, conn.database, conn.username, rest].join('|');
}

/**
 * Get (or lazily create) a cached pool for `key`. Resets an idle-eviction timer
 * on each use; on eviction the pool is removed and `onEvict` (e.g. pool.end) runs.
 */
export async function acquirePool(key, factory, opts = {}) {
  const idleMs = opts.idleMs ?? 300000;
  let entry = registry.get(key);
  if (!entry) {
    // Registered before it is ready: two requests at once must share one pool.
    entry = { onEvict: opts.onEvict, owner: opts.owner };
    entry.making = Promise.resolve().then(factory).then((value) => { entry.value = value; });
    registry.set(key, entry);
  }
  try { await entry.making; }
  catch (err) { if (registry.get(key) === entry) registry.delete(key); throw err; }
  // Closed while it was opening: a timer now would close it a second time.
  if (registry.get(key) !== entry) return entry.value;
  clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    registry.delete(key);
    try { entry.onEvict?.(entry.value); } catch { /* noop */ }
  }, idleMs);
  if (entry.idleTimer.unref) entry.idleTimer.unref(); // don't keep the process alive
  return entry.value;
}

/** Close the pools of a saved connection that was deleted or changed. */
export function closePools(owner) {
  for (const [key, entry] of registry) {
    if (String(entry.owner) !== String(owner)) continue;
    registry.delete(key);
    clearTimeout(entry.idleTimer);
    // It may still be opening.
    entry.making.then(() => entry.onEvict?.(entry.value)).catch(() => {});
  }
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
