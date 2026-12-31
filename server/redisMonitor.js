/**
 * Redis's side of the session monitor and the dashboard: CLIENT LIST, CLIENT KILL
 * and INFO. `ask(...words)` sends one command (drivers.js, onRedis).
 */

const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

/** `id=3 addr=… flags=N cmd=get` → an object. No value holds a space. */
const fields = (line) => Object.fromEntries(line.trim().split(' ').map((pair) => {
  const at = pair.indexOf('=');
  return [pair.slice(0, at), pair.slice(at + 1)];
}));

/** The clients connected now, without the one asking. */
export async function redisSessions(ask) {
  const own = String(await ask('CLIENT', 'ID'));
  return String(await ask('CLIENT', 'LIST')).split('\n').filter((l) => l.trim()).map(fields)
    .filter((c) => c.id !== own)
    .map((c) => {
      const flags = c.flags || '';
      return {
        pid: num(c.id),
        user: c.user || null,
        database: c.db ?? null,
        state: flags.includes('b') ? 'waiting' : flags.includes('x') ? 'in MULTI'
          : num(c.sub) > 0 || num(c.psub) > 0 ? 'subscribed' : num(c.idle) > 0 ? 'idle' : 'active',
        // Redis keeps the name of the last command only, never its arguments.
        query: c.cmd && c.cmd !== 'NULL' ? c.cmd : null,
        duration: num(c.idle),
        application: c.name || c['lib-name'] || c.addr || null,
      };
    });
}

/** End one client's connection. */
export async function redisKill(ask, id) {
  if (!Number(await ask('CLIENT', 'KILL', 'ID', String(id)))) throw new Error('That client has already gone.');
}

export async function redisMetrics(ask) {
  const info = Object.fromEntries(String(await ask('INFO')).split(/\r?\n/)
    .filter((l) => l.includes(':')).map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1)]));
  const hits = num(info.keyspace_hits);
  const misses = num(info.keyspace_misses);
  const clients = num(info.connected_clients);
  return {
    version: info.valkey_version ? `Valkey ${info.valkey_version}` : `Redis ${info.redis_version || 'unknown'}`,
    sessions: clients == null ? null : { total: clients - 1, active: null, idle: null },   // not this question
    // Redis has no transactions to count, so the rate is of commands.
    xact: { commits: num(info.total_commands_processed), rollbacks: null },
    cacheHitPct: hits != null && misses != null && hits + misses > 0 ? (hits / (hits + misses)) * 100 : null,
    dbSizeBytes: num(info.used_memory),
    locks: null,
    longestQuerySec: null,
    tableCount: null,
  };
}
