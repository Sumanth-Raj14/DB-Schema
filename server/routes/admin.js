import { Router } from 'express';
import { blockingSql, analyseLocks, summarise } from '../lockChain.js';
import { reportsFor, reportSql, explainFailure } from '../perfReports.js';
import { dependencySql, buildGraph, impactOf, requiresOf, describeImpact, textMentions } from '../dependencies.js';
import { incomingReferences } from '../../src/utils/references.js';
import { getDb } from '../db.js';
import { pgObjectQueries, mapPgObjects } from '../introspectPg.js';
import { ENGINES, executeQuery, introspectSchema, mssqlErrorLog, onMongo, onRedis, readServerInfo, resolveKind } from '../drivers.js';
import { isOpId, mongoKill, mongoMetrics, mongoSessions } from '../mongoMonitor.js';
import { redisKill, redisMetrics, redisSessions } from '../redisMonitor.js';
import { readOnlyRefusal, writesAllowed } from '../writeGate.js';
import { viewsOf } from '../serverInfo.js';
import { quoteIdent } from './data.js';
import { decryptConnSecrets } from '../crypto.js';
import { classifyConnectionError } from '../connectionErrors.js';

const router = Router();

// Resolve a saved connection (secrets decrypted) — mirrors data.js/query.js.
function loadConnection(connectionId) {
  const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(connectionId);
  if (conn) decryptConnSecrets(conn);
  return conn;
}

// Send a driver failure with classified diagnostics (same shape as data.js).
function sendFailure(res, conn, result) {
  const diagnostics = result.diagnostics || classifyConnectionError(result.error, conn);
  return res.status(200).json({ success: false, error: result.error, diagnostics });
}

// A stable "engine doesn't support this" envelope for single-user SQLite etc.
function unsupported(res, message) {
  return res.status(200).json({
    success: false,
    error: message,
    diagnostics: { code: 'UNSUPPORTED', title: 'Not supported for this engine', detail: message, hints: [message] },
  });
}

// Normalize any driver value (string/bigint/number) to a finite number or null.
const toNum = (v) => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const toStr = (v) => (v == null ? null : String(v));

// Strict integer pid — inlined into KILL statements (which don't take binds
// portably), so it must be validated to stay injection-safe.
function pidInt(v) {
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

// One program opens the file; there is no server that other sessions could be on.
const FILE_KINDS = new Set(['sqlite', 'duckdb']);

// Per-engine "active sessions" SQL. Every dialect is aliased to the same shape:
// pid, user, database, state, query, duration, application.
const SESSIONS_SQL = {
  postgres: `
    SELECT pid, usename AS "user", datname AS "database", state,
      query, EXTRACT(EPOCH FROM (now() - query_start)) AS duration,
      application_name AS application
    FROM pg_stat_activity
    WHERE pid <> pg_backend_pid()`,
  mysql: 'SHOW FULL PROCESSLIST',
  mssql: `
    SELECT s.session_id AS pid, s.login_name AS [user], DB_NAME(s.database_id) AS [database],
      COALESCE(r.status, s.status) AS state, t.text AS query,
      r.total_elapsed_time / 1000.0 AS duration, s.program_name AS application
    FROM sys.dm_exec_sessions s
    LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
    LEFT JOIN sys.dm_exec_connections c ON c.session_id = s.session_id
    OUTER APPLY sys.dm_exec_sql_text(COALESCE(r.sql_handle, c.most_recent_sql_handle)) t
    WHERE s.is_user_process = 1 AND s.session_id <> @@SPID`,
  // Oracle upper-cases a name that is not quoted. Ending a session takes its sid and its serial number.
  oracle: `
    SELECT s.sid || ',' || s.serial# AS "pid", s.username AS "user", s.schemaname AS "database",
      CASE WHEN s.blocking_session IS NOT NULL THEN 'waiting for a lock'
           WHEN s.status = 'INACTIVE' THEN 'idle' ELSE LOWER(s.status) END AS "state",
      q.sql_text AS "query", s.last_call_et AS "duration", s.program AS "application"
    FROM v$session s
    LEFT JOIN v$sql q ON q.sql_id = s.sql_id AND q.child_number = s.sql_child_number
    WHERE s.type = 'USER' AND s.sid <> SYS_CONTEXT('USERENV', 'SID')`,
};

// Oracle answers for a V$ view it will not show as if there were no such view.
const readFailure = (kind, result) => (kind === 'oracle' && /ORA-(00942|01031)/.test(result.error || '')
  ? { ...result, error: `${result.error} (Reading what other sessions do needs the SELECT_CATALOG_ROLE role.)` }
  : result);

// Map a raw driver row into the normalized session shape per engine.
function normalizeSession(kind, r) {
  if (kind === 'mysql') {
    // SHOW FULL PROCESSLIST columns: Id, User, Host, db, Command, Time, State, Info.
    return {
      pid: r.Id ?? r.id ?? null,
      user: r.User ?? r.user ?? null,
      database: r.db ?? null,
      state: r.State || r.Command || null,
      query: r.Info ?? null,
      duration: toNum(r.Time),
      application: r.Host ?? null,
    };
  }
  // The others already alias to the target column names.
  return {
    pid: r.pid ?? null,
    user: r.user ?? null,
    database: r.database ?? null,
    state: r.state ?? null,
    query: r.query ?? null,
    duration: toNum(r.duration),
    application: r.application ?? null,
  };
}

// ── POST /sessions — list active server sessions/queries ────────────────────
router.post('/sessions', async (req, res) => {
  try {
    const { connectionId } = req.body;
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);

    // A file database has no server, so no sessions to enumerate.
    if (FILE_KINDS.has(kind)) return res.json({ success: true, sessions: [] });
    if (kind === 'mongodb') {
      const r = await onMongo(conn, async (ask) => ({ sessions: await mongoSessions(ask) }));
      return r.success ? res.json(r) : sendFailure(res, conn, r);
    }

    if (kind === 'redis') {
      const r = await onRedis(conn, async (ask) => ({ sessions: await redisSessions(ask) }));
      return r.success ? res.json(r) : sendFailure(res, conn, r);
    }

    const sql = SESSIONS_SQL[kind];
    if (!sql) return unsupported(res, `Listing active sessions is not supported for ${conn.type}.`);

    const result = await executeQuery(conn, sql, { readOnly: true });
    if (!result.success) return sendFailure(res, conn, readFailure(kind, result));

    const sessions = (result.rows || []).map((r) => normalizeSession(kind, r));
    res.json({ success: true, sessions });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /kill — terminate a session by pid ─────────────────────────────────
router.post('/kill', async (req, res) => {
  try {
    const { connectionId, pid } = req.body;
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);

    if (FILE_KINDS.has(kind)) return unsupported(res, 'A file database has no server sessions to end.');
    if (kind === 'mongodb') {
      if (!isOpId(pid)) return res.status(400).json({ success: false, error: 'pid must be an operation id' });
      if (!writesAllowed()) return res.json(readOnlyRefusal('Ending an operation'));
      const r = await onMongo(conn, (ask) => mongoKill(ask, pid));
      return r.success ? res.json(r) : sendFailure(res, conn, r);
    }

    if (kind === 'oracle') {
      const found = /^(\d+)(?:,(\d+))?$/.exec(String(pid));
      if (!found) return res.status(400).json({ success: false, error: 'pid must be a session id, or "sid,serial"' });
      if (!writesAllowed()) return res.json(readOnlyRefusal('Ending a session'));
      let [, sid, serial] = found;
      if (!serial) {   // the blocking chain knows a session by its sid alone
        const r = await executeQuery(conn, `SELECT serial# AS "serial" FROM v$session WHERE sid = ${Number(sid)}`, { readOnly: true });
        if (!r.success) return sendFailure(res, conn, readFailure(kind, r));
        serial = r.rows?.[0]?.serial;
        if (serial == null) return res.json({ success: false, error: 'That session has already ended.' });
      }
      const r = await executeQuery(conn, `ALTER SYSTEM KILL SESSION '${Number(sid)},${Number(serial)}' IMMEDIATE`, { readOnly: false });
      // ORA-00031: marked to be ended, which happens as soon as it can.
      return r.success || /ORA-00031/.test(r.error) ? res.json({ success: true }) : sendFailure(res, conn, r);
    }

    const id = pidInt(pid);
    if (id === null) return res.status(400).json({ success: false, error: 'pid must be an integer' });

    if (kind === 'redis') {
      if (!writesAllowed()) return res.json(readOnlyRefusal('Ending a client connection'));
      const r = await onRedis(conn, (ask) => redisKill(ask, id));
      return r.success ? res.json(r) : sendFailure(res, conn, r);
    }

    let sql;
    let params = [];
    if (kind === 'postgres') {
      // pg_terminate_backend binds cleanly; parameterize the pid.
      sql = 'SELECT pg_terminate_backend($1)';
      params = [id];
    } else if (kind === 'mysql') {
      // KILL/administrative commands aren't portable in the prepared protocol,
      // so inline the validated integer pid (injection-safe by construction).
      sql = `KILL ${id}`;
    } else if (kind === 'mssql') {
      sql = `KILL ${id}`;
    } else {
      return unsupported(res, `Killing sessions is not supported for ${conn.type}.`);
    }

    const result = await executeQuery(conn, sql, { readOnly: false, params });
    if (!result.success) return sendFailure(res, conn, result);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /blocking — the wait-for graph, not a flat lock list.
 *
 * The lock list already available answers "what locks exist". This answers the
 * question people actually have during an incident: which ONE session is worth
 * killing, given that blocking is transitive.
 */
router.post('/blocking', async (req, res) => {
  try {
    const { connectionId, database } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    const sql = blockingSql(kind);
    if (!sql) return unsupported(res, `${conn.type} does not expose a blocking chain.`);

    const target = database ? { ...conn, database } : conn;
    let result = await executeQuery(target, sql, { readOnly: true });
    // MariaDB and MySQL 5.7 keep the waits in information_schema.
    if (!result.success && kind === 'mysql') result = await executeQuery(target, blockingSql('mariadb'), { readOnly: true });
    if (!result.success) return sendFailure(res, target, readFailure(kind, result));

    const analysis = analyseLocks(result.rows || []);
    res.json({ success: true, kind, ...analysis, summary: summarise(analysis) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /dependencies — the dependency graph, and the impact of dropping one
 * object.
 *
 * Returns the whole edge list once rather than per object: the graph is small
 * (thousands of edges on a large schema) and the client asks "what breaks if I
 * drop X" repeatedly while browsing, which would otherwise be a round trip each
 * time.
 */
router.post('/dependencies', async (req, res) => {
  try {
    const { connectionId, database, schema, name } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    const q = dependencySql(kind);
    // No such thing to look for, which is an answer rather than a failure.
    if (kind === 'redis') {
      return res.json({ success: true, kind, edges: [], partial: false, referencedBy: [],
        summary: 'Redis has no views, foreign keys or anything else that points at a key, so nothing depends on it.' });
    }
    // With no object named there is only the catalogue to list.
    if (!q && !name) return unsupported(res, `${conn.type} has no dependency catalogue.`);

    const target = database ? { ...conn, database } : conn;
    let edges = [];
    let partial = !q;
    if (q) {
      const result = await executeQuery(target, q.sql, { readOnly: true, params: q.params });
      if (result.success) edges = result.rows || [];
      // MySQL's VIEW_TABLE_USAGE is 8.0.13+. On an older server the answer is
      // partial rather than absent, and saying so beats an empty graph that
      // looks like "nothing depends on anything".
      else if (q.optional) partial = true;
      else return sendFailure(res, target, result);
    }

    const payload = { success: true, kind, edges, partial };
    if (partial) payload.note = 'This server has no view-dependency catalogue.';
    // When one object is named, answer the actual question as well.
    if (name) {
      const graph = buildGraph(edges);
      const impact = impactOf(graph, schema, name);
      payload.impact = impact;
      payload.requires = requiresOf(graph, schema, name);
      payload.summary = describeImpact(impact);

      // Foreign keys are in no catalogue above, and are read from the schema.
      // Direct ones only: dropping a table does not break what points at its referrers.
      // ponytail: reads the whole schema per question; ask for one table's keys if that is slow.
      const model = await introspectSchema(target, { rowCounts: false });
      if (model.success) {
        const at = schema || model.defaultSchema;
        const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
        payload.referencedBy = incomingReferences(model, name, at)
          .filter((r) => !(same(r.table, name) && same(r.schema, at)));
        if (partial) payload.mentionedBy = textMentions(model, name);
      } else {
        payload.unchecked = true;
      }
    }
    res.json(payload);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** GET /reports?connectionId= — which performance reports this engine has. */
router.get('/reports', (req, res) => {
  const conn = loadConnection(req.query.connectionId);
  if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
  const kind = resolveKind(conn.type);
  res.json({ success: true, kind, reports: reportsFor(kind) });
});

/** POST /report { connectionId, report } — run one of them. */
router.post('/report', async (req, res) => {
  try {
    const { connectionId, report, database } = req.body || {};
    if (!connectionId || !report) return res.status(400).json({ success: false, error: 'connectionId and report are required' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    const def = reportSql(kind, report);
    if (!def) {
      return res.status(400).json({
        success: false, error: `No report "${report}" for ${conn.type}.`,
        reports: reportsFor(kind),
      });
    }
    const target = database ? { ...conn, database } : conn;
    const result = await executeQuery(target, def.sql, { readOnly: true });
    if (!result.success) {
      // A missing extension is a server-configuration fact, not a failure of
      // this app — the message says which one and how to add it.
      return res.json({ success: false, error: explainFailure(def, result.error), needs: def.needs || null });
    }
    res.json({
      success: true, report, label: def.label,
      rows: result.rows || [], fields: result.fields || [],
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /catalog { connectionId, kind?, database? } — one tab of the Server info
 * window; without `kind`, the first. What an engine can show, and the queries
 * for it, are in serverInfo.js. The list of tabs comes with a failure too: one
 * tab that this sign-in may not read says nothing about the others.
 */
router.post('/catalog', async (req, res) => {
  try {
    const { connectionId, kind: asked, database } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const views = viewsOf(resolveKind(conn.type));
    if (!views.length) return unsupported(res, `Server info is not available for ${conn.type}.`);
    const kind = asked ?? views[0];
    if (!views.includes(kind)) return res.status(400).json({ success: false, error: `Unknown catalog view: ${kind}`, views });

    const result = await readServerInfo(database ? { ...conn, database } : conn, kind);
    res.json({ ...result, kind, views });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /metrics — one server-health snapshot for the dashboard ─────────────
// Every field is nullable; each stat runs in its own guarded query so a
// permission-denied system view nulls that field instead of sinking the whole
// snapshot. All queries are FIXED strings run read-only (no injection surface).

// One read-only stat query → rows, or null on ANY failure.
async function statRows(conn, sql) {
  try {
    const r = await executeQuery(conn, sql, { readOnly: true });
    return r.success ? (r.rows || []) : null;
  } catch {
    return null;
  }
}
// First row of a stat query, or null.
async function statRow(conn, sql) {
  const rows = await statRows(conn, sql);
  return (rows && rows[0]) || null;
}

const VERSION_SQL = {
  postgres: 'SELECT version() AS v',
  mysql: 'SELECT VERSION() AS v',
  sqlite: 'SELECT sqlite_version() AS v',
  duckdb: 'SELECT version() AS v',
  mssql: 'SELECT @@VERSION AS v',
  oracle: 'SELECT product || \' \' || version AS "v" FROM product_component_version WHERE ROWNUM = 1',
};

async function pgMetrics(conn, scoped) {
  // The connection already targets the requested database, so current_database()
  // scoping needs no user input inlined.
  const where = scoped ? 'WHERE datname = current_database()' : '';
  const [sess, stat, size, locks, longest, tables] = await Promise.all([
    statRow(conn, `SELECT count(*)::int AS total,
        count(*) FILTER (WHERE state = 'active')::int AS active,
        count(*) FILTER (WHERE state = 'idle')::int AS idle
      FROM pg_stat_activity ${where}`),
    statRow(conn, `SELECT sum(xact_commit) AS commits, sum(xact_rollback) AS rollbacks,
        sum(blks_hit) AS hits, sum(blks_read) AS reads
      FROM pg_stat_database ${where}`),
    statRow(conn, 'SELECT pg_database_size(current_database()) AS v'),
    statRow(conn, 'SELECT count(*)::int AS v FROM pg_locks'),
    statRow(conn, `SELECT max(extract(epoch FROM now() - query_start)) AS v
      FROM pg_stat_activity WHERE state = 'active' AND pid <> pg_backend_pid()`),
    statRow(conn, `SELECT count(*)::int AS v FROM information_schema.tables
      WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')`),
  ]);
  const hits = toNum(stat && stat.hits);
  const reads = toNum(stat && stat.reads);
  return {
    sessions: sess ? { total: toNum(sess.total), active: toNum(sess.active), idle: toNum(sess.idle) } : null,
    xact: stat ? { commits: toNum(stat.commits), rollbacks: toNum(stat.rollbacks) } : null,
    cacheHitPct: hits != null && reads != null && hits + reads > 0 ? (hits / (hits + reads)) * 100 : null,
    dbSizeBytes: toNum(size && size.v),
    locks: toNum(locks && locks.v),
    longestQuerySec: toNum(longest && longest.v),
    tableCount: toNum(tables && tables.v),
  };
}

async function mysqlMetrics(conn) {
  const [statusRows, sizeRow, longest] = await Promise.all([
    statRows(conn, 'SHOW GLOBAL STATUS'),
    // DATABASE() scoping: the connection already targets the requested database.
    statRow(conn, `SELECT SUM(data_length + index_length) AS size,
        SUM(CASE WHEN table_type = 'BASE TABLE' THEN 1 ELSE 0 END) AS tables
      FROM information_schema.tables
      WHERE (DATABASE() IS NULL OR table_schema = DATABASE())
        AND table_schema NOT IN ('information_schema', 'performance_schema', 'mysql', 'sys')`),
    statRow(conn, "SELECT MAX(time) AS v FROM information_schema.processlist WHERE command <> 'Sleep'"),
  ]);
  let s = null;
  if (statusRows) {
    s = {};
    for (const r of statusRows) s[r.Variable_name ?? r.variable_name ?? r.VARIABLE_NAME] = r.Value ?? r.value ?? r.VALUE;
  }
  const total = toNum(s && s.Threads_connected);
  const active = toNum(s && s.Threads_running);
  const reqs = toNum(s && s.Innodb_buffer_pool_read_requests);
  const missed = toNum(s && s.Innodb_buffer_pool_reads);
  return {
    sessions: total != null ? { total, active, idle: active != null ? total - active : null } : null,
    xact: s ? { commits: toNum(s.Com_commit), rollbacks: toNum(s.Com_rollback) } : null,
    cacheHitPct: reqs != null && missed != null && reqs > 0 ? ((reqs - missed) / reqs) * 100 : null,
    dbSizeBytes: toNum(sizeRow && sizeRow.size),
    locks: null,
    longestQuerySec: toNum(longest && longest.v),
    tableCount: toNum(sizeRow && sizeRow.tables),
  };
}

async function sqliteMetrics(conn) {
  const [size, tables] = await Promise.all([
    statRow(conn, 'SELECT page_count * page_size AS v FROM pragma_page_count(), pragma_page_size()'),
    statRow(conn, "SELECT count(*) AS v FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"),
  ]);
  return {
    sessions: null, xact: null, cacheHitPct: null, locks: null, longestQuerySec: null,
    dbSizeBytes: toNum(size && size.v),
    tableCount: toNum(tables && tables.v),
  };
}

async function mssqlMetrics(conn) {
  const [sess, size, tables] = await Promise.all([
    // COUNT(DISTINCT r.session_id) ignores NULLs → sessions with a live request.
    statRow(conn, `SELECT COUNT(*) AS total, COUNT(DISTINCT r.session_id) AS active
      FROM sys.dm_exec_sessions s
      LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
      WHERE s.is_user_process = 1`),
    statRow(conn, 'SELECT SUM(CAST(size AS BIGINT)) * 8192 AS v FROM sys.master_files WHERE database_id = DB_ID()'),
    statRow(conn, "SELECT COUNT(*) AS v FROM information_schema.tables WHERE table_type = 'BASE TABLE'"),
  ]);
  const total = toNum(sess && sess.total);
  const active = toNum(sess && sess.active);
  return {
    sessions: total != null ? { total, active, idle: active != null ? total - active : null } : null,
    xact: null, cacheHitPct: null, locks: null, longestQuerySec: null,
    dbSizeBytes: toNum(size && size.v),
    tableCount: toNum(tables && tables.v),
  };
}

async function duckdbMetrics(conn) {
  const [size, tables] = await Promise.all([
    statRow(conn, 'SELECT SUM(block_size * total_blocks) AS v FROM pragma_database_size()'),
    statRow(conn, 'SELECT count(*) AS v FROM duckdb_tables() WHERE NOT internal'),
  ]);
  return {
    sessions: null, xact: null, cacheHitPct: null, locks: null, longestQuerySec: null,
    dbSizeBytes: toNum(size && size.v),
    tableCount: toNum(tables && tables.v),
  };
}

async function oracleMetrics(conn) {
  const [sess, stats, size, locks, longest, tables] = await Promise.all([
    statRow(conn, `SELECT COUNT(*) AS "total", SUM(CASE WHEN status = 'ACTIVE' THEN 1 ELSE 0 END) AS "active",
        SUM(CASE WHEN status = 'INACTIVE' THEN 1 ELSE 0 END) AS "idle"
      FROM v$session WHERE type = 'USER'`),
    statRow(conn, `SELECT SUM(CASE name WHEN 'user commits' THEN value END) AS "commits",
        SUM(CASE name WHEN 'user rollbacks' THEN value END) AS "rollbacks",
        SUM(CASE name WHEN 'session logical reads' THEN value END) AS "logical",
        SUM(CASE name WHEN 'physical reads cache' THEN value END) AS "physical"
      FROM v$sysstat`),
    // ponytail: this user's own segments and tables, as the tree lists them; dba_data_files for the whole database.
    statRow(conn, 'SELECT SUM(bytes) AS "v" FROM user_segments'),
    statRow(conn, 'SELECT COUNT(*) AS "v" FROM v$lock WHERE type IN (\'TM\', \'TX\')'),
    statRow(conn, `SELECT MAX(last_call_et) AS "v" FROM v$session
      WHERE status = 'ACTIVE' AND type = 'USER' AND sid <> SYS_CONTEXT('USERENV', 'SID')`),
    statRow(conn, 'SELECT COUNT(*) AS "v" FROM user_tables'),
  ]);
  const logical = toNum(stats?.logical);
  const physical = toNum(stats?.physical);
  return {
    sessions: sess ? { total: toNum(sess.total), active: toNum(sess.active), idle: toNum(sess.idle) } : null,
    xact: stats ? { commits: toNum(stats.commits), rollbacks: toNum(stats.rollbacks) } : null,
    cacheHitPct: logical > 0 && physical != null ? Math.max(0, ((logical - physical) / logical) * 100) : null,
    dbSizeBytes: toNum(size?.v),
    locks: toNum(locks?.v),
    longestQuerySec: toNum(longest?.v),
    tableCount: toNum(tables?.v),
  };
}

const METRIC_COLLECTORS = { postgres: pgMetrics, mysql: mysqlMetrics, sqlite: sqliteMetrics, mssql: mssqlMetrics, duckdb: duckdbMetrics, oracle: oracleMetrics };

router.post('/metrics', async (req, res) => {
  try {
    const { connectionId, database } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    if (kind === 'mongodb') {
      // dbStats reads one database: the one asked for, else the connection's own.
      const r = await onMongo(conn, async (ask) => ({ metrics: await mongoMetrics(ask, database || conn.database) }));
      return r.success ? res.json({ ...r, engine: kind, ts: Date.now() }) : sendFailure(res, conn, r);
    }
    if (kind === 'redis') {
      const r = await onRedis(conn, async (ask) => ({ metrics: await redisMetrics(ask) }));
      return r.success ? res.json({ ...r, engine: kind, ts: Date.now() }) : sendFailure(res, conn, r);
    }
    const collect = METRIC_COLLECTORS[kind];
    if (!collect) {
      return res.status(200).json({ success: false, code: 'UNSUPPORTED', error: `${conn.type} metrics are not supported yet` });
    }
    // `database` optionally retargets a sibling database on the same server.
    const target = database ? { ...conn, database } : conn;

    // Probe with the version query first: a dead server surfaces one classified
    // failure instead of a success envelope full of nulls.
    const probe = await executeQuery(target, VERSION_SQL[kind], { readOnly: true });
    if (!probe.success) return sendFailure(res, conn, probe);

    const metrics = await collect(target, Boolean(database));
    metrics.version = toStr(probe.rows && probe.rows[0] && probe.rows[0].v);
    res.json({ success: true, engine: kind, ts: Date.now(), metrics });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /maintenance — VACUUM / ANALYZE / OPTIMIZE / REINDEX ────────────────
// Each allowed action maps to a HARD-CODED SQL template — the action string is
// never interpolated. Table names are DATA: always quoted via quoteIdent.
// `t` is the pre-quoted table identifier (or null when none was given).
const MAINTENANCE = {
  postgres: {
    vacuum:           { sql: (t) => `VACUUM${t ? ` ${t}` : ''}` },
    'vacuum-analyze': { sql: (t) => `VACUUM ANALYZE${t ? ` ${t}` : ''}` },
    analyze:          { sql: (t) => `ANALYZE${t ? ` ${t}` : ''}` },
    'reindex-table':  { sql: (t) => `REINDEX TABLE ${t}`, tableRequired: true },
  },
  mysql: {
    analyze:  { sql: (t) => `ANALYZE TABLE ${t}`, tableRequired: true },
    optimize: { sql: (t) => `OPTIMIZE TABLE ${t}`, tableRequired: true },
  },
  mssql: {
    analyze:         { sql: (t) => `UPDATE STATISTICS ${t}`, tableRequired: true },
    'reindex-table': { sql: (t) => `ALTER INDEX ALL ON ${t} REBUILD`, tableRequired: true },
  },
  sqlite: {
    vacuum:  { sql: () => 'VACUUM' },
    analyze: { sql: () => 'ANALYZE' },
    reindex: { sql: () => 'REINDEX' },
  },
};

router.post('/maintenance', async (req, res) => {
  try {
    // Write-mode gate FIRST — before any connection is even loaded.
    if (process.env.ALLOW_DB_WRITES !== '1') {
      return res.status(403).json({
        success: false,
        code: 'READ_ONLY',
        error: 'Maintenance requires the server in write mode — restart with ALLOW_DB_WRITES=1.',
      });
    }
    const { connectionId, database, action, table, schema } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });

    const kind = resolveKind(conn.type);
    const actions = MAINTENANCE[kind];
    if (!actions) {
      const label = (ENGINES[conn.type] && ENGINES[conn.type].label) || conn.type;
      return res.status(200).json({ success: false, code: 'UNSUPPORTED', error: `${label} maintenance is not supported yet` });
    }
    // hasOwnProperty guard: prototype keys ('constructor'…) must not pass the whitelist.
    const spec = Object.prototype.hasOwnProperty.call(actions, action) ? actions[action] : null;
    if (!spec) {
      return res.status(400).json({
        success: false,
        error: `Unknown maintenance action: ${action}. Allowed: ${Object.keys(actions).join(', ')}`,
      });
    }
    if (spec.tableRequired && !table) {
      return res.status(400).json({ success: false, error: `Action '${action}' requires a table` });
    }

    // Schema-qualify when the caller knows it, so `public.users` and
    // `audit.users` are addressed exactly rather than resolved by search_path.
    // Both parts are DATA — each is quoted separately, never concatenated raw.
    const qualified = table
      ? (schema ? `${quoteIdent(kind, schema)}.${quoteIdent(kind, table)}` : quoteIdent(kind, table))
      : null;
    const sql = spec.sql(qualified);
    // `database` optionally retargets a sibling database on the same server.
    const target = database ? { ...conn, database } : conn;

    const started = Date.now();
    // Plain single-statement exec — never wrapped in a transaction (VACUUM forbids one).
    const result = await executeQuery(target, sql, { readOnly: false });
    const ms = Date.now() - started;
    if (!result.success) return sendFailure(res, conn, result);

    // mysql ANALYZE/OPTIMIZE return a result table — surface its Msg_text values.
    const detail = (result.rows || []).map((r) => toStr(r.Msg_text ?? r.msg_text)).filter(Boolean).join('; ');
    res.json({ success: true, action, ms, ...(detail ? { detail } : {}) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /diagnose ─ check a database for corruption ──────────────────────
// Deliberately NOT behind ALLOW_DB_WRITES: every statement here only reads, and
// needing write mode to ask "is this file corrupt?" is backwards. The SQL is
// hard-coded per check; nothing from the request reaches it.
const DIAGNOSTICS = {
  sqlite: [
    { id: 'integrity', label: 'Integrity check', sql: 'PRAGMA integrity_check',
      ok: (rows) => rows.length === 1 && String(Object.values(rows[0])[0]).toLowerCase() === 'ok' },
    { id: 'foreign-keys', label: 'Foreign key check', sql: 'PRAGMA foreign_key_check',
      ok: (rows) => rows.length === 0 },
    { id: 'size', label: 'Pages', sql: 'PRAGMA page_count', ok: () => true, info: true },
    { id: 'free', label: 'Free pages', sql: 'PRAGMA freelist_count', ok: () => true, info: true },
  ],
};

router.post('/diagnose', async (req, res) => {
  try {
    const { connectionId, database } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });

    const kind = resolveKind(conn.type);
    const checks = DIAGNOSTICS[kind];
    if (!checks) {
      const label = (ENGINES[conn.type] && ENGINES[conn.type].label) || conn.type;
      return res.status(200).json({ success: false, code: 'UNSUPPORTED', error: `${label} has no diagnostics yet` });
    }

    const target = database ? { ...conn, database } : conn;
    const started = Date.now();
    const results = [];
    for (const c of checks) {
      const r = await executeQuery(target, c.sql, { readOnly: true });
      if (!r.success) {
        results.push({ id: c.id, label: c.label, ok: false, detail: r.error });
        continue;
      }
      const rows = r.rows || [];
      results.push({
        id: c.id,
        label: c.label,
        ok: c.ok(rows),
        info: !!c.info,
        // One value for a counter, the offending rows for a failed check.
        detail: c.info || !rows.length
          ? String(rows.length ? Object.values(rows[0])[0] : '')
          : rows.slice(0, 20).map((row) => Object.values(row).join(' ')).join('\n'),
        rowCount: rows.length,
      });
    }

    const problems = results.filter((r) => !r.info && !r.ok);
    res.json({
      success: true,
      ms: Date.now() - started,
      healthy: problems.length === 0,
      results,
      summary: problems.length
        ? `${problems.length} check${problems.length === 1 ? '' : 's'} failed: ${problems.map((p) => p.label).join(', ')}`
        : 'No problems found.',
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /logs ─ read the server's own log ──────────────────────────────────
// Read-only by design, so this works with the server in its default locked-down
// mode. The SQL is hard-coded per engine and nothing from the request is
// interpolated into it.
//
// SQL Server gives its log only through a stored procedure, and EXEC does not
// pass the read-only check. The check stays as it is: `read` is a function of
// the driver with that one statement in it.
export const LOG_SOURCES = {
  postgres: [
    {
      id: 'current',
      label: 'Current log file',
      // pg_read_file is superuser-or-pg_read_server_files only; the failure is
      // reported as-is so the user learns it is a permission problem, not a bug.
      sql: "SELECT pg_read_file(pg_current_logfile(), 0, 200000) AS line",
      split: true,
      needs: 'pg_read_server_files (or superuser), and logging_collector = on',
    },
  ],
  mysql: [
    {
      id: 'general',
      label: 'General log',
      sql: 'SELECT event_time, user_host, command_type, CONVERT(argument USING utf8mb4) AS argument'
        + ' FROM mysql.general_log ORDER BY event_time DESC LIMIT 500',
      needs: "log_output = 'TABLE' and general_log = ON",
    },
    {
      id: 'slow',
      label: 'Slow query log',
      sql: 'SELECT start_time, user_host, query_time, rows_examined,'
        + ' CONVERT(sql_text USING utf8mb4) AS sql_text'
        + ' FROM mysql.slow_log ORDER BY start_time DESC LIMIT 500',
      needs: "log_output = 'TABLE' and slow_query_log = ON",
    },
  ],
  mssql: [
    {
      id: 'errorlog',
      label: 'Error log',
      read: mssqlErrorLog,
      needs: 'membership of securityadmin, or VIEW ANY ERROR LOG from SQL Server 2022 on. Azure SQL Database has no error log',
    },
  ],
};

router.post('/logs', async (req, res) => {
  try {
    const { connectionId, database, source } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });

    const kind = resolveKind(conn.type);
    const sources = LOG_SOURCES[kind];
    if (!sources) {
      const label = (ENGINES[conn.type] && ENGINES[conn.type].label) || conn.type;
      return unsupported(res, `${label} has no log source this tool can read.`);
    }

    // No source named: tell the caller what it may ask for, rather than guessing.
    if (!source) {
      return res.json({ success: true, sources: sources.map((x) => ({ id: x.id, label: x.label, needs: x.needs })) });
    }

    const spec = Object.prototype.hasOwnProperty.call(
      Object.fromEntries(sources.map((x) => [x.id, x])), source,
    ) ? sources.find((x) => x.id === source) : null;
    if (!spec) {
      return res.status(400).json({
        success: false,
        error: `Unknown log source "${source}". Allowed: ${sources.map((x) => x.id).join(', ')}`,
      });
    }

    const target = database ? { ...conn, database } : conn;
    const started = Date.now();
    const r = spec.read ? await spec.read(target) : await executeQuery(target, spec.sql, { readOnly: true });
    if (!r.success) {
      // A permission failure here is the normal case, not an exception. Say what
      // the account needs so the next step is obvious.
      return res.status(200).json({
        success: false,
        error: r.error,
        needs: spec.needs,
        diagnostics: r.diagnostics || null,
      });
    }

    const rows = r.rows || [];
    // pg returns the whole file in one cell; split it so the UI can page it.
    const lines = spec.split && rows.length
      ? String(Object.values(rows[0])[0] ?? '').split(/\r?\n/).filter(Boolean)
      : null;

    res.json({
      success: true,
      source: spec.id,
      label: spec.label,
      ms: Date.now() - started,
      ...(lines ? { lines, truncated: lines.length >= 1 && String(Object.values(rows[0])[0] ?? '').length >= 200000 }
        : { rows, fields: r.fields || [] }),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// -- POST /pg-objects - PostgreSQL schema objects beyond tables --------------
// Domains, user-defined types, LISTEN channels, functions/procedures and
// generated columns. Read-only: every query is a SELECT that passes the write
// gate, so this works with the server locked down.
//
// Its own route, not part of introspectSchema: five more catalogue queries on
// every schema load would slow the common path to serve the rare one.
router.post('/pg-objects', async (req, res) => {
  try {
    const { connectionId, database } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    if (resolveKind(conn.type) !== 'postgres') {
      const label = (ENGINES[conn.type] && ENGINES[conn.type].label) || conn.type;
      return unsupported(res, `${label} is not PostgreSQL; these objects are Postgres-specific.`);
    }

    const target = database ? { ...conn, database } : conn;

    // server_version_num decides which queries this server can answer at all;
    // pgObjectQueries returns null for a kind the version predates.
    const ver = await executeQuery(target, 'SELECT current_setting(\'server_version_num\') AS v', { readOnly: true });
    const versionNum = ver.success ? Number(ver.rows?.[0]?.v) || 0 : 0;
    const queries = pgObjectQueries(versionNum);

    const started = Date.now();
    const raw = {};
    const skipped = [];
    for (const [kind, sql] of Object.entries(queries)) {
      if (!sql) { skipped.push(kind); continue; }
      const r = await executeQuery(target, sql, { readOnly: true });
      // One unavailable catalogue must not lose the other four: a restricted
      // role can read pg_type and still be refused pg_proc.
      if (r.success) raw[kind] = r.rows || [];
      else skipped.push(kind);
    }

    res.json({
      success: true,
      serverVersionNum: versionNum,
      ms: Date.now() - started,
      objects: mapPgObjects(raw),
      ...(skipped.length ? { unavailable: skipped } : {}),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
