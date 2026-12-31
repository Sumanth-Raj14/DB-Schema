/**
 * MongoDB's side of the session monitor and the dashboard: admin commands through
 * the official driver. `ask(command, database)` runs one (drivers.js, onMongo).
 */

const num = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));

// A driver asking "are you still there?" is not somebody's work.
const heartbeat = (command = {}) => ['hello', 'isMaster', 'ismaster'].some((k) => command[k] !== undefined);

/** What clients are running now, without the server's own threads and this question. */
async function operations(ask) {
  // ponytail: the first 1000 only; page the cursor if a server is ever busier than that.
  const r = await ask({ aggregate: 1, pipeline: [{ $currentOp: { allUsers: true } }], cursor: { batchSize: 1000 } });
  return r.cursor.firstBatch.filter((o) => o.client && !heartbeat(o.command) && !o.command?.pipeline?.[0]?.$currentOp);
}

/** The command as sent, without the driver's bookkeeping. */
function text(command) {
  const { lsid: _l, $db: _d, $clusterTime: _c, $readPreference: _r, ...rest } = command || {};
  return Object.keys(rest).length ? JSON.stringify(rest) : null;
}

export async function mongoSessions(ask) {
  const listed = await operations(ask).catch((err) => {
    if (!/^not authorized/.test(err.message)) throw err;
    throw new Error('This sign-in may not see the server\'s operations. It needs the clusterMonitor role.');
  });
  return listed.map((o) => ({
    pid: o.opid ?? null,
    user: o.effectiveUsers?.[0]?.user ?? null,
    database: String(o.ns || '').split('.')[0] || null,
    state: o.waitingForLock ? 'waiting for lock' : o.active ? 'active' : o.transaction ? 'idle in transaction' : 'idle',
    query: text(o.command),
    duration: o.microsecs_running == null ? null : num(o.microsecs_running) / 1e6,
    application: o.appName || o.client,
  }));
}

/** An operation id is a number, or "shard:number" through a mongos. */
export const isOpId = (v) => /^([\w.-]+:)?\d+$/.test(String(v ?? ''));

export async function mongoKill(ask, opid) {
  await ask({ killOp: 1, op: /^\d+$/.test(String(opid)) ? Number(opid) : String(opid) });
}

export async function mongoMetrics(ask, database) {
  const { version } = await ask({ buildInfo: 1 });
  // A sign-in without the privilege for one command loses that number only.
  const quiet = (p) => p.catch(() => null);
  const [status, stats, listed, ops] = await Promise.all([
    quiet(ask({ serverStatus: 1 })),
    database ? quiet(ask({ dbStats: 1 }, database)) : null,
    // Not dbStats' count, which includes the collection MongoDB keeps views in.
    database ? quiet(ask({ listCollections: 1, nameOnly: true, authorizedCollections: true, cursor: { batchSize: 10000 } }, database)) : null,
    quiet(operations(ask)),
  ]);
  const total = num(status?.connections?.current);
  const active = num(status?.connections?.active);
  // A single server cannot run multi-document transactions; 0 a second would read as "idle".
  const transactions = status && (status.repl || status.process === 'mongos') ? status.transactions : null;
  const asked = num(status?.wiredTiger?.cache?.['pages requested from the cache']);
  const missed = num(status?.wiredTiger?.cache?.['pages read into cache']);
  const running = (ops || []).filter((o) => o.active).map((o) => num(o.microsecs_running) / 1e6);
  return {
    version: `MongoDB ${version}`,
    sessions: total == null ? null : { total, active, idle: active == null ? null : total - active },
    xact: transactions ? { commits: num(transactions.totalCommitted), rollbacks: num(transactions.totalAborted) } : null,
    cacheHitPct: asked > 0 && missed != null ? Math.max(0, ((asked - missed) / asked) * 100) : null,
    dbSizeBytes: stats ? num(stats.storageSize) + num(stats.indexSize) : null,
    locks: null,
    longestQuerySec: running.length ? Math.max(...running) : null,
    tableCount: listed ? listed.cursor.firstBatch.filter((c) => c.type !== 'view' && !c.name.startsWith('system.')).length : null,
  };
}
