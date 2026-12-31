/**
 * lockChain.js — who is blocking whom.
 *
 * The admin panel could already list locks and kill a session. Neither helps
 * with the actual question during an incident, which is never "what locks
 * exist" — it is **which one session do I kill to free everybody else**.
 *
 * A flat lock list cannot answer that, because blocking is transitive: C waits
 * on B, B waits on A, and killing C or B achieves nothing. Only A is worth
 * touching, and A does not look special in a lock list — it is not waiting for
 * anything, so it may not appear at all.
 *
 * So this builds the wait-for graph and reports its roots. Two properties do
 * the real work:
 *
 *   - a session can be blocked by SEVERAL others at once, so this is a graph
 *     and not a list of pairs;
 *   - the graph can contain a CYCLE, which is a deadlock. Walking it naively
 *     never terminates, so every traversal here is bounded by a seen-set.
 *
 * Pure: edges in, chains out. The route does the querying and the killing.
 */

/** The query that lists blocked→blocker edges, per engine. */
export function blockingSql(kind) {
  switch (kind) {
    case 'postgres':
      // pg_blocking_pids is the only reliable way: working it out from pg_locks
      // by hand misses lock types and gets tuple locks wrong.
      return `SELECT a.pid,
                     a.usename AS username,
                     a.datname AS database,
                     a.state,
                     a.wait_event_type,
                     a.wait_event,
                     EXTRACT(EPOCH FROM (now() - a.xact_start))::int AS txn_seconds,
                     EXTRACT(EPOCH FROM (now() - a.state_change))::int AS state_seconds,
                     a.query,
                     pg_blocking_pids(a.pid) AS blocked_by
                FROM pg_stat_activity a
               WHERE a.backend_type = 'client backend'
                 AND a.pid <> pg_backend_pid()`;
    case 'mysql':
      // MySQL 8. The route asks again with 'mariadb' when this view is missing.
      return `SELECT r.trx_mysql_thread_id AS pid,
                     p.user AS username,
                     p.db AS \`database\`,
                     'waiting' AS state,
                     'lock' AS wait_event_type,
                     l.lock_type AS wait_event,
                     TIMESTAMPDIFF(SECOND, r.trx_started, NOW()) AS txn_seconds,
                     TIMESTAMPDIFF(SECOND, r.trx_wait_started, NOW()) AS state_seconds,
                     r.trx_query AS query,
                     CAST(b.trx_mysql_thread_id AS CHAR) AS blocked_by
                FROM performance_schema.data_lock_waits w
                JOIN performance_schema.data_locks l ON l.engine_lock_id = w.requesting_engine_lock_id
                JOIN information_schema.innodb_trx r ON r.trx_id = w.requesting_engine_transaction_id
                JOIN information_schema.innodb_trx b ON b.trx_id = w.blocking_engine_transaction_id
                LEFT JOIN information_schema.processlist p ON p.id = r.trx_mysql_thread_id`;
    case 'mariadb':   // and MySQL 5.7
      return `SELECT r.trx_mysql_thread_id AS pid,
                     p.user AS username,
                     p.db AS \`database\`,
                     'waiting' AS state,
                     'lock' AS wait_event_type,
                     l.lock_type AS wait_event,
                     TIMESTAMPDIFF(SECOND, r.trx_started, NOW()) AS txn_seconds,
                     TIMESTAMPDIFF(SECOND, r.trx_wait_started, NOW()) AS state_seconds,
                     r.trx_query AS query,
                     CAST(b.trx_mysql_thread_id AS CHAR) AS blocked_by
                FROM information_schema.innodb_lock_waits w
                JOIN information_schema.innodb_locks l ON l.lock_id = w.requested_lock_id
                JOIN information_schema.innodb_trx r ON r.trx_id = w.requesting_trx_id
                JOIN information_schema.innodb_trx b ON b.trx_id = w.blocking_trx_id
                LEFT JOIN information_schema.processlist p ON p.id = r.trx_mysql_thread_id`;
    case 'mssql':
      // The one that blocks is often doing nothing, so it has a session and no request.
      return `SELECT s.session_id AS pid,
                     s.login_name AS username,
                     DB_NAME(s.database_id) AS [database],
                     COALESCE(r.status, s.status) AS state,
                     r.wait_type AS wait_event_type,
                     r.last_wait_type AS wait_event,
                     r.total_elapsed_time / 1000 AS txn_seconds,
                     r.wait_time / 1000 AS state_seconds,
                     t.text AS query,
                     CAST(NULLIF(r.blocking_session_id, 0) AS varchar(20)) AS blocked_by
                FROM sys.dm_exec_sessions s
                LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
                LEFT JOIN sys.dm_exec_connections c ON c.session_id = s.session_id
                OUTER APPLY sys.dm_exec_sql_text(COALESCE(r.sql_handle, c.most_recent_sql_handle)) t
               WHERE s.is_user_process = 1
                 AND (r.session_id IS NOT NULL OR s.session_id IN (SELECT blocking_session_id FROM sys.dm_exec_requests))`;
    case 'oracle':
      // Quoted: Oracle upper-cases a bare name, and the chain read none of the rows.
      return `SELECT s.sid AS "pid",
                     s.username AS "username",
                     s.schemaname AS "database",
                     LOWER(s.status) AS "state",
                     s.wait_class AS "wait_event_type",
                     s.event AS "wait_event",
                     ROUND((SYSDATE - t.start_date) * 86400) AS "txn_seconds",
                     s.seconds_in_wait AS "state_seconds",
                     q.sql_text AS "query",
                     TO_CHAR(s.blocking_session) AS "blocked_by"
                FROM v$session s
                LEFT JOIN v$transaction t ON t.addr = s.taddr
                LEFT JOIN v$sql q ON q.sql_id = s.sql_id AND q.child_number = s.sql_child_number
               WHERE s.type = 'USER'`;
    default:
      return null;
  }
}

/**
 * Normalise the `blocked_by` column, which every engine spells differently.
 *
 * Postgres returns a real array (possibly empty), the others a single id or
 * NULL, and some drivers hand an array back as the string "{123,456}".
 */
export function parseBlockers(value) {
  if (value === null || value === undefined || value === '') return [];
  if (Array.isArray(value)) return value.map(Number).filter(Number.isFinite);
  const s = String(value).trim();
  if (s === '{}' || s === '0') return [];
  // A Postgres array that arrived as text.
  const inner = /^\{(.*)\}$/.exec(s);
  const parts = (inner ? inner[1] : s).split(',');
  return parts.map((x) => Number(String(x).trim())).filter((n) => Number.isFinite(n) && n !== 0);
}

/**
 * Build the wait-for graph and work out who is worth killing.
 *
 * @param {Array} rows  one per session, with pid and blocked_by
 * @returns {{sessions, blocked, roots, deadlocks, anyBlocking}}
 *   `roots` are sessions that block others and are NOT themselves blocked —
 *   the ones where killing actually frees something.
 */
export function analyseLocks(rows) {
  const sessions = new Map();
  for (const r of rows || []) {
    // Number(null) and Number('') are both 0, which is finite — so a row with a
    // missing pid used to become a phantom "session 0" that every real blocker
    // then appeared to be holding up. No engine uses 0 as a session id.
    const raw = r.pid;
    if (raw === null || raw === undefined || raw === '') continue;
    const pid = Number(raw);
    if (!Number.isFinite(pid) || pid === 0) continue;
    const blockers = parseBlockers(r.blocked_by ?? r.blockedBy);
    // A session can appear more than once when the engine reports one row per
    // lock wait; merge rather than letting the last row win.
    const prev = sessions.get(pid);
    if (prev) {
      for (const b of blockers) if (!prev.blockedBy.includes(b)) prev.blockedBy.push(b);
      continue;
    }
    sessions.set(pid, {
      pid,
      username: r.username ?? null,
      database: r.database ?? null,
      state: r.state ?? null,
      waitEvent: r.wait_event ?? r.waitEvent ?? null,
      waitEventType: r.wait_event_type ?? r.waitEventType ?? null,
      txnSeconds: Number(r.txn_seconds ?? r.txnSeconds ?? 0) || 0,
      stateSeconds: Number(r.state_seconds ?? r.stateSeconds ?? 0) || 0,
      query: r.query ?? null,
      blockedBy: blockers,
    });
  }

  // A blocker may not appear as a row of its own — an idle-in-transaction
  // session holding a lock is often not "waiting" for anything and so is
  // absent from a waits-only view. It still has to exist in the graph, or the
  // chain stops one short of the session that actually needs killing.
  for (const s of [...sessions.values()]) {
    for (const b of s.blockedBy) {
      if (!sessions.has(b)) {
        sessions.set(b, {
          pid: b, username: null, database: null, state: 'unknown',
          waitEvent: null, waitEventType: null, txnSeconds: 0, stateSeconds: 0,
          query: null, blockedBy: [], inferred: true,
        });
      }
    }
  }

  // Who does each session block?
  const blocks = new Map();
  for (const s of sessions.values()) {
    for (const b of s.blockedBy) {
      if (!blocks.has(b)) blocks.set(b, []);
      blocks.get(b).push(s.pid);
    }
  }
  for (const s of sessions.values()) s.blocking = blocks.get(s.pid) || [];

  const blocked = [...sessions.values()].filter((s) => s.blockedBy.length);
  const deadlocks = findCycles(sessions);
  const inCycle = new Set(deadlocks.flat());

  // A root blocks somebody and is not itself blocked. A session inside a cycle
  // is blocked by definition, so it is never a root — it is reported as a
  // deadlock instead, because killing "the root" is not the remedy there.
  const roots = [...sessions.values()]
    .filter((s) => s.blocking.length && !s.blockedBy.length && !inCycle.has(s.pid))
    .map((s) => ({ ...s, waitingBehind: descendants(sessions, s.pid).length }))
    .sort((a, b) => b.waitingBehind - a.waitingBehind || b.txnSeconds - a.txnSeconds);

  return {
    sessions: [...sessions.values()],
    blocked,
    roots,
    deadlocks,
    anyBlocking: blocked.length > 0,
  };
}

/**
 * Every session waiting behind `pid`, directly or indirectly.
 * Bounded by a seen-set: the graph can be cyclic.
 */
export function descendants(sessions, pid) {
  const out = [];
  const seen = new Set([pid]);
  const queue = [pid];
  while (queue.length) {
    const cur = queue.shift();
    for (const child of sessions.get(cur)?.blocking || []) {
      if (seen.has(child)) continue;
      seen.add(child);
      out.push(child);
      queue.push(child);
    }
  }
  return out;
}

/**
 * The chain from a blocked session up to whatever is ultimately holding it.
 * Returns the path, and says whether it ended in a cycle rather than a root.
 */
export function chainFor(sessions, pid) {
  const path = [];
  const seen = new Set();
  let cur = pid;
  for (;;) {
    if (seen.has(cur)) return { path, cyclic: true };
    seen.add(cur);
    path.push(cur);
    const next = sessions.get(cur)?.blockedBy?.[0];
    if (next === undefined) return { path, cyclic: false };
    cur = next;
  }
}

/**
 * Cycles in the wait-for graph — deadlocks.
 *
 * Reported rather than silently tolerated: a deadlock is a different problem
 * from a long-running blocker, and the engine will usually break it by killing
 * a victim itself. Telling the user "these three are in a cycle" is far more
 * use than nominating one of them as the culprit.
 */
export function findCycles(sessions) {
  const cycles = [];
  const seenCycle = new Set();
  const state = new Map();   // pid → 1 visiting, 2 done

  const walk = (pid, stack) => {
    const st = state.get(pid);
    if (st === 2) return;
    if (st === 1) {
      const at = stack.indexOf(pid);
      if (at !== -1) {
        const cycle = stack.slice(at);
        // Same cycle, different entry point: key on the sorted members so it is
        // reported once rather than once per participant.
        const key = [...cycle].sort((a, b) => a - b).join(',');
        if (!seenCycle.has(key)) { seenCycle.add(key); cycles.push(cycle); }
      }
      return;
    }
    state.set(pid, 1);
    stack.push(pid);
    for (const next of sessions.get(pid)?.blockedBy || []) walk(next, stack);
    stack.pop();
    state.set(pid, 2);
  };

  for (const pid of sessions.keys()) walk(pid, []);
  return cycles;
}

/** A one-line summary for the panel header. */
export function summarise(analysis) {
  if (!analysis.anyBlocking) return 'Nothing is blocked.';
  const n = analysis.blocked.length;
  const bits = [`${n} session${n === 1 ? '' : 's'} blocked`];
  if (analysis.roots.length) {
    const worst = analysis.roots[0];
    bits.push(`${analysis.roots.length} root blocker${analysis.roots.length === 1 ? '' : 's'}`);
    if (worst.waitingBehind) bits.push(`worst holds up ${worst.waitingBehind}`);
  }
  if (analysis.deadlocks.length) bits.push(`${analysis.deadlocks.length} deadlock cycle${analysis.deadlocks.length === 1 ? '' : 's'}`);
  return bits.join(' · ');
}
