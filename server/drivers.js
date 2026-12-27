import { randomUUID } from 'crypto';
import { classifyConnectionError } from './connectionErrors.js';
import { schemaName } from './lazyModel.js';
import { mapPostgresCatalog, mapCatalog } from './introspectPg.js';
import { inferMongoSchema } from './introspectMongo.js';
import { resolveConnEnv } from './connEnv.js';
import { sshEnabled, openTunnel } from './sshTunnel.js';
import { proxyEnabled, openProxyTunnel } from './proxyTunnel.js';
import { acquirePool, poolKey } from './pool.js';
import { readFileSync } from 'node:fs';
import { openSqlite } from './sqliteCipher.js';
import { sslOptions, allowsPlaintextFallback } from './sslConfig.js';
import { writesAllowed, readOnlyRefusal, readOnlyStatement, statementCount, sessionSafe } from './writeGate.js';
import { CATALOG } from '../src/utils/engineCatalog.js';

/**
 * Resolve env-vars, then run `fn` with the connection — through an SSH tunnel
 * when one is configured (host/port rewritten to the local forwarded endpoint,
 * tunnel always closed afterward). Non-SSH connections run `fn` directly.
 */
async function withConn(rawConn, fn) {
  const conn = resolveConnEnv(rawConn);
  // SSH wins when both are configured: a bastion is the outer hop, and the
  // proxy would then be dialled from the wrong side of the network anyway.
  const viaSsh = sshEnabled(conn);
  const open = viaSsh ? openTunnel : (proxyEnabled(conn) ? openProxyTunnel : null);
  if (!open) return fn(conn);
  let tunnel;
  try { tunnel = await open(conn); }
  catch (err) {
    // Name the hop that failed. Without this the classifier reads the error as
    // the database refusing the connection and tells you to check a server that
    // was never reached — the bastion or proxy is what is unreachable.
    const hop = viaSsh
      ? `SSH tunnel via ${conn.sshHost ?? conn.ssh_host}`
      : `${String(conn.proxyType ?? conn.proxy_type).toUpperCase()} proxy at ${conn.proxyHost ?? conn.proxy_host}:${conn.proxyPort ?? conn.proxy_port}`;
    return {
      success: false,
      error: `${hop}: ${err.message}`,
      diagnostics: {
        code: viaSsh ? 'SSH_TUNNEL_FAILED' : 'PROXY_FAILED',
        title: `Could not reach the ${viaSsh ? 'SSH bastion' : 'proxy'}`,
        detail: err.message,
        hints: [
          `The database itself was never contacted — ${hop} failed first.`,
          'Check the host, port and credentials of that hop.',
          viaSsh ? 'Confirm the bastion accepts your key or password.' : 'Confirm the proxy allows CONNECT to this host and port.',
        ],
      },
    };
  }
  try { return await fn({ ...conn, host: tunnel.host, port: tunnel.port }); }
  finally { tunnel.close(); }
}

let mysql2, tedious;

// Resolve connection timeout (ms) from the saved connection, with a floor/ceiling.
function timeoutMs(conn, fallback = 5000) {
  const s = Number(conn.timeout);
  if (!Number.isFinite(s) || s <= 0) return fallback;
  return Math.min(Math.max(s * 1000, 1000), 120000);
}

// Connections may arrive as raw DB rows (snake_case) or client bodies
// (camelCase); sslConfig.js accepts both, so TLS works regardless of source.

/**
 * SSL config for libpq-style drivers (pg). Returns false when TLS is off.
 *
 * Delegates to sslConfig.js, which distinguishes require (encrypted, NOT
 * authenticated) from verify-ca (chain only) from verify-full (chain and
 * hostname) — three different guarantees the old boolean pair could not
 * express. Certificate files are read here because that is the I/O boundary.
 */
function pgSsl(conn) {
  return sslOptions('postgres', conn, (path) => readFileSync(path));
}

/** The same, shaped for mysql2 (undefined rather than false when off). */
function mysqlSsl(conn) {
  return sslOptions('mysql', conn, (path) => readFileSync(path)) || undefined;
}

/** The same, shaped for tedious — which nests the options and inverts the flag. */
function mssqlSsl(conn) {
  return sslOptions('mssql', conn, (path) => readFileSync(path))
    || { encrypt: false, trustServerCertificate: true };
}

// libpq-style sslmode=prefer: when SSL is requested but the server rejects the
// SSL handshake outright, retry once in plaintext instead of failing — matches
// the default behavior of psql and DBeaver. Only triggers on the specific
// "server does not support SSL" refusal, never on certificate errors.
// MySQL twin of pgConnectPrefer: retry plaintext when the server has no SSL.
async function mysqlConnectPrefer(mysql, cfg) {
  try {
    return await mysql.createConnection(cfg);
  } catch (err) {
    const mayFallBack = cfg.__allowPlaintext !== false;
    if (cfg.ssl && mayFallBack && (err.code === 'HANDSHAKE_NO_SSL_SUPPORT' || /does not support (ssl|secure)/i.test(err.message || ''))) {
      return await mysql.createConnection({ ...cfg, ssl: undefined });
    }
    throw err;
  }
}

async function pgConnectPrefer(pg, cfg) {
  const client = new pg.Client(cfg);
  try {
    await client.connect();
    return client;
  } catch (err) {
    // Falling back is `prefer` behaviour. Under require/verify-* the whole
    // point is that plaintext is unacceptable, so a server without TLS must be
    // an error — silently downgrading would defeat the setting entirely.
    const mayFallBack = cfg.__allowPlaintext !== false;
    if (cfg.ssl && mayFallBack && /does not support ssl/i.test(err.message || '')) {
      const fallback = new pg.Client({ ...cfg, ssl: false });
      await fallback.connect();
      return fallback;
    }
    throw err;
  }
}

// Resolve the SSL setting a POOL should use: pools can't retry per-connection,
// so probe once (sslmode=prefer semantics) and downgrade to plaintext if the
// server rejects SSL. Other errors keep SSL so the pool surfaces the real cause.
async function pgEffectiveSsl(pg, cfg) {
  if (!cfg.ssl) return false;
  const probe = new pg.Client(cfg);
  try { await probe.connect(); await probe.end(); return cfg.ssl; }
  catch (err) { return /does not support ssl/i.test(err.message || '') ? false : cfg.ssl; }
}

async function mysqlEffectiveSsl(mysql, cfg) {
  if (!cfg.ssl) return undefined;
  try { const c = await mysql.createConnection(cfg); await c.end(); return cfg.ssl; }
  catch (err) {
    return (err.code === 'HANDSHAKE_NO_SSL_SUPPORT' || /does not support (ssl|secure)/i.test(err.message || '')) ? undefined : cfg.ssl;
  }
}

// Engine → underlying wire driver. Many engines speak the Postgres or MySQL wire
// protocol (or T-SQL), so one driver serves several engines. `kind` selects the
// connect/exec/introspect implementation; `dialect` selects export DDL generation.
//
// Built from src/utils/engineCatalog.js so this map and the connection picker
// cannot disagree: an engine the UI offers but this map does not know would
// fall through resolveKind() to its own type and fail with an opaque error.
export const ENGINES = Object.fromEntries(CATALOG.map((e) => [e.type, {
  kind: e.kind,
  dialect: e.dialect,
  label: e.label,
  defaultPort: e.port,
  ...(e.driver ? { driver: e.driver } : {}),
  ...(e.jdbcUrl ? { jdbcUrl: e.jdbcUrl } : {}),
  ...(e.jdbcDriver ? { jdbcDriver: e.jdbcDriver } : {}),
  ...(e.driverId ? { driverId: e.driverId } : {}),
}]));


export function resolveKind(type) {
  return (ENGINES[type] && ENGINES[type].kind) || type;
}

/**
 * A date or a timestamp without a zone is text on a calendar, not an instant.
 * Read as a JavaScript Date it moves by the server's own offset — east of
 * Greenwich, to the day before. MySQL's half of this is dateStrings below.
 */
async function loadPg() {
  const { default: pg } = await import('pg');
  for (const oid of [1082, 1114]) pg.types.setTypeParser(oid, (text) => text);
  return pg;
}

async function lazyLoadMysql() {
  if (!mysql2) mysql2 = await import('mysql2/promise');
  return mysql2.default || mysql2;
}

async function lazyLoadTedious() {
  if (!tedious) tedious = await import('tedious');
  return tedious;
}

// An empty path makes better-sqlite3 open an anonymous temp DB, which then dies
// with the nonsense "In-memory/temporary databases cannot be readonly" (or
// silently creates a temp DB on writes). Reject it up front with a clear error.
function sqliteFile(conn) {
  const p = String(conn.filepath || '').trim();
  if (!p) throw new Error('No database file selected — choose a .db/.sqlite file');
  return p;
}

// A SQLite connection has no server password; that field holds the file's
// encryption key, used only when the file is encrypted.
const openSqliteConn = async (conn, options) => openSqlite(sqliteFile(conn), conn.password, options);

let oracledbMod, mongoMod;
async function lazyLoadOracle() {
  if (!oracledbMod) oracledbMod = await import('oracledb');
  return oracledbMod.default || oracledbMod;
}
async function lazyLoadMongo() {
  if (!mongoMod) mongoMod = await import('mongodb');
  return mongoMod;
}

export async function testConnection(conn) {
  const result = await withConn(conn, runTest);
  // Attach actionable diagnostics so the UI never shows a bare driver string.
  if (!result.success && !result.diagnostics) result.diagnostics = classifyConnectionError(result.error, conn);
  return result;
}

function runTest(conn) {
  switch (resolveKind(conn.type)) {
    case 'postgres': return testPostgres(conn);
    case 'mysql':    return testMysql(conn);
    case 'mssql':    return testMssql(conn);
    case 'sqlite':   return testSqlite(conn);
    case 'odbc':     return import('./drivers/odbc.js').then((m) => m.testOdbc(conn));
    case 'jdbc':     return import('./drivers/jdbc.js').then((m) => m.testJdbc(conn));
    case 'duckdb':   return import('./drivers/duckdb.js').then((m) => m.testDuckdb(conn));
    case 'oracle':   return testOracle(conn);
    case 'mongodb':  return testMongo(conn);
    case 'redis':    return import('./drivers/nosql.js').then((m) => m.testRedis(conn));
    case 'elasticsearch': return import('./drivers/nosql.js').then((m) => m.testElasticsearch(conn));
    case 'cassandra': return import('./drivers/nosql.js').then((m) => m.testCassandra(conn));
    case 'neo4j':    return import('./drivers/nosql.js').then((m) => m.testNeo4j(conn));
    // Cloud warehouses live in their own modules, lazy-imported so drivers.js has
    // no load-time dependency on their (optional) SDK packages.
    case 'snowflake':  return import('./drivers/snowflake.js').then((m) => m.testSnowflake(conn));
    case 'bigquery':   return import('./drivers/bigquery.js').then((m) => m.testBigQuery(conn));
    case 'databricks': return import('./drivers/databricks.js').then((m) => m.testDatabricks(conn));
    default:         return { success: false, error: `Unknown database type: ${conn.type}` };
  }
}

async function testPostgres(conn) {
  try {
    const pg = await loadPg();
    const client = await pgConnectPrefer(pg, {
      host: conn.host, port: conn.port,
      database: conn.database, user: conn.username, password: conn.password ?? '',
      connectionTimeoutMillis: timeoutMs(conn, 5000),
      ssl: pgSsl(conn),
    });
    await client.end();
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function testMysql(conn) {
  try {
    const mysql = await lazyLoadMysql();
    const connection = await mysqlConnectPrefer(mysql, {
      host: conn.host, port: conn.port,
      database: conn.database, user: conn.username, password: conn.password ?? '',
      connectTimeout: timeoutMs(conn, 5000),
      ssl: mysqlSsl(conn),
    });
    await connection.end();
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function testMssql(conn) {
  try {
    const { Connection, Request } = await lazyLoadTedious();
    return new Promise((resolve) => {
      const config = {
        server: conn.host,
        authentication: {
          type: 'default',
          options: { userName: conn.username, password: conn.password ?? '' }
        },
        options: {
          database: conn.database,
          port: conn.port,
          // Fail-fast: a TEST should answer in seconds. tedious retries
          // transient connect failures 3× by default (~4 × connectTimeout),
          // which is how a dead host used to take ~19s to report.
          connectTimeout: timeoutMs(conn, 8000),
          requestTimeout: timeoutMs(conn, 8000),
          maxRetriesOnTransientErrors: 0,
          ...mssqlSsl(conn),
        }
      };
      const connection = new Connection(config);
      connection.on('connect', (err) => {
        if (err) { connection.close(); resolve({ success: false, error: err.message }); }
        else { connection.close(); resolve({ success: true }); }
      });
      connection.connect();
    });
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function testSqlite(conn) {
  try {
    // readonly also means "never create": a missing file surfaces SQLITE_CANTOPEN
    // ("unable to open database file") → classified FILE_NOT_FOUND.
    const db = await openSqliteConn(conn, { readonly: true, timeout: 5000 });
    db.close();
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/* ================================================================
 * Query cancellation — cancelToken → live cancel handle.
 * executeQuery registers a placeholder BEFORE running (so engines without
 * cancellation report "unsupported" instead of "unknown token"); engine execs
 * overwrite it with a real handle once they hold a live connection (same-token
 * re-registration just overwrites). ALWAYS unregistered in executeQuery's
 * finally so the registry can't leak, even on throw.
 * sqlite: better-sqlite3 runs statements synchronously in-process, so a running
 * statement cannot be interrupted from JS — local-file queries are already
 * bounded by the row cap, so the placeholder (unsupported) handle stands.
 * ================================================================ */
const activeQueries = new Map(); // cancelToken → { cancel: async fn, engine }

export function registerCancel(token, engine, cancel) {
  if (token) activeQueries.set(token, { engine, cancel });
}

export async function cancelQuery(token) {
  const entry = activeQueries.get(token);
  // Unknown or already-finished token: nothing to touch, and NOT an error.
  if (!entry) return { cancelled: false };
  try {
    const r = await entry.cancel();
    if (r && r.unsupported) return { cancelled: false, reason: `Cancellation is not supported for ${entry.engine} queries.` };
    return { cancelled: true };
  } catch (err) {
    return { cancelled: false, reason: err.message };
  }
}

export async function executeQuery(conn, sql, opts = {}) {
  // THE write gate for single statements. Every write to a user database that
  // is not a transaction comes through here with readOnly:false; refusing here
  // — before a connection or tunnel is opened — is what makes "read-only
  // unless ALLOW_DB_WRITES=1" true for every route, including ones not yet written.
  if (opts.readOnly === false && !writesAllowed()) return readOnlyRefusal('This statement');
  const started = Date.now();
  const token = opts.cancelToken;
  if (token) registerCancel(token, resolveKind(conn.type), () => ({ unsupported: true }));
  let result;
  try {
    result = await withConn(conn, (c) => runExec(c, sql, opts));
  } finally {
    if (token) activeQueries.delete(token);
  }
  // Wall-clock timing of the whole execution (connect + run). Attached to both
  // success and failure results unless a driver already reported its own `ms`.
  if (result && typeof result === 'object' && result.ms == null) result.ms = Date.now() - started;
  // Classify failures so the UI can show actionable diagnostics, not raw text.
  // Cancellations are user-initiated, not faults — no diagnostics for those.
  if (!result.success && !result.cancelled && !result.diagnostics) result.diagnostics = classifyConnectionError(result.error, conn);
  return result;
}

// Run an ordered list of parameterized statements `[{sql, params}]` atomically in
// ONE transaction (single connection): all commit or all roll back. Used by the
// data-transfer path so a truncate + chunked load can't half-destroy the target.
// pg/mysql/sqlite are supported; mssql/oracle return {unsupported:true} so the
// caller can fall back to the non-atomic path.
async function pgTransaction(conn, statements) {
  const pg = await loadPg();
  const cfg = { host: conn.host, port: conn.port, database: conn.database, user: conn.username, password: conn.password ?? '', connectionTimeoutMillis: timeoutMs(conn, 10000), ssl: pgSsl(conn) };
  const client = await pgConnectPrefer(pg, cfg);
  try {
    await client.query('BEGIN');
    let affected = 0;
    for (const s of statements) { const r = await client.query(s.sql, s.params || []); affected += r.rowCount || 0; }
    await client.query('COMMIT');
    return { success: true, affected };
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* connection already broken */ }
    return { success: false, error: err.message };
  } finally { await client.end(); }
}

async function mysqlTransaction(conn, statements) {
  const mysql = await lazyLoadMysql();
  const connection = await mysqlConnectPrefer(mysql, { host: conn.host, port: conn.port, database: conn.database, user: conn.username, password: conn.password ?? '', connectTimeout: timeoutMs(conn, 10000), ssl: mysqlSsl(conn), multipleStatements: false });
  try {
    await connection.beginTransaction();
    let affected = 0;
    for (const s of statements) { const [r] = await connection.query(s.sql, s.params || []); affected += (r && r.affectedRows) || 0; }
    await connection.commit();
    return { success: true, affected };
  } catch (err) {
    try { await connection.rollback(); } catch { /* noop */ }
    return { success: false, error: err.message };
  } finally { await connection.end(); }
}

async function sqliteTransaction(conn, statements) {
  // Open inside the try: sqliteFile() throws on an empty path, and that must
  // return a classified {success:false} result (executeTransaction attaches
  // FILE_NOT_FOUND diagnostics), not reject through withConn as a bare 500.
  let db;
  try {
    db = await openSqliteConn(conn);
    const run = db.transaction((stmts) => {
      let affected = 0;
      for (const s of stmts) { const info = db.prepare(s.sql).run(...(s.params || [])); affected += info.changes || 0; }
      return affected;
    });
    const affected = run(statements); // better-sqlite3 auto-rolls-back on throw
    return { success: true, affected };
  } catch (err) {
    return { success: false, error: err.message };
  } finally { if (db) db.close(); }
}

export async function executeTransaction(rawConn, statements) {
  if (!writesAllowed()) return readOnlyRefusal('This transaction');
  const result = await withConn(rawConn, async (conn) => {
    switch (resolveKind(conn.type)) {
      case 'postgres': return pgTransaction(conn, statements);
      case 'mysql':    return mysqlTransaction(conn, statements);
      case 'sqlite':   return sqliteTransaction(conn, statements);
      default:         return { success: false, unsupported: true };
    }
  });
  if (result && !result.success && !result.unsupported && !result.diagnostics) {
    result.diagnostics = classifyConnectionError(result.error, rawConn);
  }
  return result;
}

/* ================================================================
 * Manual-commit transaction sessions (DataGrip's "transaction mode").
 * A session holds a DEDICATED connection — never a pooled one, since release()
 * would hand a mid-transaction connection to the next caller — open and
 * IN TRANSACTION across HTTP requests until COMMIT/ROLLBACK.
 * Same discipline as the activeQueries registry above: every entry is removed in
 * a finally, and an idle timer ROLLS BACK abandoned sessions so a forgotten tab
 * can't hold row locks forever. Unknown/expired ids answer NO_SESSION, never throw.
 * Engines: pg / mysql / sqlite. Everything else is refused before acquiring.
 * ================================================================ */
const TXN_IDLE_MS = Math.max(Number(process.env.TXN_IDLE_MS) || 300000, 10000);
const TXN_KINDS = new Set(['postgres', 'mysql', 'sqlite']);
const sessions = new Map(); // sessionId → { kind, client, tunnel, opened, lastUsed, timer, busy }

const noSession = () => ({ success: false, code: 'NO_SESSION', error: 'Transaction session not found or already ended — start a new transaction.' });

// Resolve env-vars and open an SSH tunnel that OUTLIVES the call (withConn closes
// its tunnel in a finally, which would kill a long-lived session's route).
async function openTxnHandle(rawConn) {
  const conn = resolveConnEnv(rawConn);
  if (!sshEnabled(conn)) return { conn, tunnel: null };
  const tunnel = await openTunnel(conn);
  return { conn: { ...conn, host: tunnel.host, port: tunnel.port }, tunnel };
}

// Release whatever was acquired. Never throws — used on the failure path too.
async function closeTxnHandle(kind, client, tunnel) {
  try {
    if (!client) { /* nothing acquired */ }
    else if (kind === 'sqlite') client.close();
    else await client.end();
  } catch { /* connection already gone */ }
  try { if (tunnel) tunnel.close(); } catch { /* noop */ }
}

// (Re)arm the idle rollback. Called on open and after every statement — AFTER,
// so the deadline measures idle time, not the runtime of a long statement.
function armTxnIdle(sessionId, entry) {
  clearTimeout(entry.timer);
  entry.lastUsed = Date.now();
  entry.timer = setTimeout(() => {
    // A statement in flight is not an idle session: rolling back here would
    // discard acknowledged work and yank the connection out from under it.
    if (entry.busy) return armTxnIdle(sessionId, entry);
    txnEnd(sessionId, 'rollback').catch(() => { /* already gone */ });
  }, TXN_IDLE_MS);
  entry.timer.unref?.(); // an idle session must never keep the process alive
}

export async function openTxnSession(rawConn, { readOnly = false } = {}) {
  const kind = resolveKind(rawConn.type);
  // A writable session can commit anything, so it needs the write switch. A
  // read-only one (export snapshots, plans, the debugger with writes off) is
  // opened READ ONLY at the engine, so the database itself refuses a write.
  if (!readOnly && !writesAllowed()) return readOnlyRefusal('A writable transaction');
  if (!TXN_KINDS.has(kind)) {
    return { success: false, unsupported: true, code: 'UNSUPPORTED', error: `Manual-commit transactions are not supported for ${rawConn.type} — PostgreSQL, MySQL/MariaDB and SQLite only.` };
  }
  let client = null, tunnel = null;
  try {
    const handle = await openTxnHandle(rawConn);
    tunnel = handle.tunnel;
    const conn = handle.conn;
    // A PARKED connection can die with no query pending (idle_in_transaction_session_timeout,
    // pg_terminate_backend, restart, NAT reap). pg and mysql2 both emit 'error' on the
    // connection in that case, and an unhandled 'error' THROWS — killing the whole server.
    // Keyed on the client, not the id, so it also covers the window before the entry exists
    // (the error can arrive during BEGIN). Swallowing is the point: the transaction is already
    // gone server-side, so just drop the corpse and let the next /exec answer NO_SESSION.
    const reap = () => {
      for (const [id, e] of sessions) if (e.client === client) { clearTimeout(e.timer); sessions.delete(id); }
      closeTxnHandle(kind, client, tunnel).catch(() => { /* already gone */ });
    };
    if (kind === 'postgres') {
      const pg = await loadPg();
      client = await pgConnectPrefer(pg, {
        host: conn.host, port: conn.port,
        database: conn.database, user: conn.username, password: conn.password ?? '',
        connectionTimeoutMillis: timeoutMs(conn, 10000), ssl: pgSsl(conn),
      });
      client.on('error', reap);
      await client.query(readOnly ? 'BEGIN TRANSACTION READ ONLY' : 'BEGIN');
    } else if (kind === 'mysql') {
      const mysql = await lazyLoadMysql();
      client = await mysqlConnectPrefer(mysql, {
        host: conn.host, port: conn.port,
        database: conn.database, user: conn.username, password: conn.password ?? '',
        connectTimeout: timeoutMs(conn, 10000),
        ssl: mysqlSsl(conn),
      });
      client.on('error', reap); // same corpse-drop as pg: a parked mysql socket can die too
      if (readOnly) await client.query('START TRANSACTION READ ONLY');
      else await client.beginTransaction();
    } else {
      // Writable only when the session may commit; a read-only session opens the
      // file with SQLITE_OPEN_READONLY, so no statement in it can write.
      client = await openSqliteConn(conn, { timeout: 10000, readonly: readOnly, fileMustExist: readOnly });
      // ponytail: BEGIN IMMEDIATE takes RESERVED up front, so the busy_timeout above
      // applies HERE instead of at the first write. Plain (deferred) BEGIN defers the
      // lock to the shared→reserved upgrade, the one acquisition SQLite refuses to run
      // the busy handler for: a browse-then-edit session dies with an instant
      // SQLITE_BUSY and loses every statement already run in it. Ceiling: one write
      // session blocks other sqlite writers on that file until end/idle timeout —
      // correct for manual-commit mode; upgrade path is WAL + per-table locking.
      client.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
    }
    const sessionId = randomUUID();
    const entry = { kind, client, tunnel, readOnly, opened: Date.now(), lastUsed: Date.now(), timer: null, busy: false };
    sessions.set(sessionId, entry);
    armTxnIdle(sessionId, entry);
    return { success: true, sessionId, kind, readOnly, idleTimeoutMs: TXN_IDLE_MS };
  } catch (err) {
    await closeTxnHandle(kind, client, tunnel);
    return { success: false, error: err.message, diagnostics: classifyConnectionError(err.message, rawConn) };
  }
}

// Run one statement inside the open session. A failed statement leaves the
// session OPEN (pg marks it aborted) — the client decides commit vs rollback.
export async function txnExec(sessionId, sql, params = []) {
  const entry = sessions.get(sessionId);
  if (!entry) return noSession();
  if (entry.readOnly) {
    // A read-only session's guarantee is only as good as the transaction that
    // carries it: the moment the script's own COMMIT/END runs, PostgreSQL and
    // MySQL start a fresh, writable transaction. So a read-only session runs
    // exactly one statement per call, and never a transaction-control or
    // session-setting statement — the review's central finding.
    if (statementCount(sql) !== 1) {
      return { success: false, code: 'READ_ONLY', error: 'A read-only session runs one statement at a time.' };
    }
    // (Not readOnlyStatement: these engines enforce read-only INSIDE the
    // transaction themselves; only leaving the transaction needed closing.)
    const safe = sessionSafe(sql);
    if (!safe.ok) return { success: false, code: 'READ_ONLY', error: safe.reason };
  }
  armTxnIdle(sessionId, entry);
  entry.busy = true; // running != idle; the timer must not reap this session mid-statement
  const bind = Array.isArray(params) ? params : [];
  try {
    if (entry.kind === 'postgres') {
      // Extended protocol for a read-only session: it carries exactly one
      // statement, so the text cannot end the transaction and start another.
      const r = entry.readOnly
        ? await entry.client.query({ text: sql, values: bind, queryMode: 'extended' })
        : await entry.client.query(sql, bind);
      return { success: true, rows: r.rows || [], fields: r.fields?.map((f) => f.name) || [], affected: r.rowCount ?? 0 };
    }
    if (entry.kind === 'mysql') {
      // query(), not execute(): the prepared-statement protocol rejects some DDL.
      const [rows, fields] = await entry.client.query(sql, bind);
      const r = mysqlResult(rows, fields);
      return { success: true, rows: r.rows, fields: r.fields, affected: r.rowCount, insertId: r.insertId };
    }
    const r = sqliteRunStmt(entry.client, sql, bind);
    return { success: true, rows: r.rows, fields: r.fields, affected: r.rowCount };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    entry.busy = false;
    // Re-arm from the END of the statement (armTxnIdle refreshes lastUsed). Identity
    // guard: txnEnd/reap may have dropped this session while the statement ran —
    // re-arming then would leave a live timer pointing at a dead entry.
    if (sessions.get(sessionId) === entry) armTxnIdle(sessionId, entry);
  }
}

// COMMIT or ROLLBACK, then always free the connection + tunnel and drop the
// entry — a failed COMMIT must not strand an open connection.
export async function txnEnd(sessionId, action = 'commit') {
  const entry = sessions.get(sessionId);
  if (!entry) return noSession();
  const commit = action !== 'rollback';
  sessions.delete(sessionId);   // delete first: a concurrent end can't double-close
  clearTimeout(entry.timer);
  try {
    if (entry.kind === 'postgres') await entry.client.query(commit ? 'COMMIT' : 'ROLLBACK');
    else if (entry.kind === 'mysql') await (commit ? entry.client.commit() : entry.client.rollback());
    else if (entry.client.inTransaction) entry.client.exec(commit ? 'COMMIT' : 'ROLLBACK');
    return { success: true, action: commit ? 'commit' : 'rollback' };
  } catch (err) {
    return { success: false, action: commit ? 'commit' : 'rollback', error: err.message };
  } finally {
    await closeTxnHandle(entry.kind, entry.client, entry.tunnel);
  }
}

// Enumerate all databases visible on the server, like DBeaver's navigator.
// A connection's `database` field only scopes introspection; this lets the UI
// offer the rest of the server. SQLite is single-file, so it reports itself.
const MYSQL_SYS_DBS = new Set(['information_schema', 'performance_schema', 'mysql', 'sys']);
export async function listDatabases(rawConn) {
  const result = await withConn(rawConn, async (conn) => {
    switch (resolveKind(conn.type)) {
      case 'postgres': {
        // Need *some* database to connect to; 'postgres' is the maintenance DB.
        const r = await execPostgres({ ...conn, database: conn.database || 'postgres' },
          `SELECT datname AS name FROM pg_database WHERE datistemplate = false AND datallowconn ORDER BY datname`, true);
        return r.success ? { success: true, databases: r.rows.map((x) => x.name) } : r;
      }
      case 'mysql': {
        const r = await execMysql({ ...conn, database: undefined }, 'SHOW DATABASES', true);
        if (!r.success) return r;
        const names = r.rows.map((x) => x.Database ?? Object.values(x)[0]).filter((n) => !MYSQL_SYS_DBS.has(n));
        return { success: true, databases: names };
      }
      case 'mssql': {
        const r = await execMssql(conn, 'SELECT name FROM sys.databases WHERE database_id > 4 ORDER BY name', true);
        return r.success ? { success: true, databases: r.rows.map((x) => x.name) } : r;
      }
      case 'sqlite':
        return { success: true, databases: ['main'] };
      default:
        return { success: false, error: `Listing databases is not supported for ${conn.type}.` };
    }
  });
  if (!result.success && !result.diagnostics) result.diagnostics = classifyConnectionError(result.error, rawConn);
  return result;
}

/**
 * Engines whose read-only mode is not enforced BY THE ENGINE: the driver either
 * ignores readOnly (DuckDB, ODBC, JDBC, the warehouses) or only disables
 * autocommit (Oracle, where DDL commits implicitly anyway). For them, read-only
 * means one statement that is plainly a read.
 */
const NO_NATIVE_READ_ONLY = new Set(['duckdb', 'odbc', 'jdbc', 'snowflake', 'bigquery', 'databricks', 'oracle',
  // mssql: readOnly there is only a transaction the driver rolls back, which
  // does not undo a statement that committed itself, and T-SQL needs no
  // separator between statements.
  'mssql']);

function runExec(conn, sql, opts = {}) {
  const readOnly = opts.readOnly !== false; // default to read-only
  if (readOnly && NO_NATIVE_READ_ONLY.has(resolveKind(conn.type))) {
    // The engine's own lexing, so its ordinary literals are not refused for
    // another engine's quirks; ODBC and JDBC stay on the every-quirk reading.
    const check = readOnlyStatement(sql, { kind: resolveKind(conn.type) });
    if (!check.ok) return Promise.resolve({ success: false, code: 'READ_ONLY', error: check.reason });
  }
  // Positional bind values for parameterized statements (DML/filters). The
  // caller (data.js) builds dialect-correct placeholders; the driver only binds.
  const params = Array.isArray(opts.params) ? opts.params : [];
  switch (resolveKind(conn.type)) {
    case 'postgres': return execPostgres(conn, sql, readOnly, params, opts.cancelToken);
    case 'mysql':    return execMysql(conn, sql, readOnly, params, opts.cancelToken);
    case 'mssql':    return execMssql(conn, sql, readOnly, params, opts.cancelToken);
    case 'sqlite':   return execSqlite(conn, sql, readOnly, params);
    case 'odbc':     return import('./drivers/odbc.js').then((m) => m.execOdbc(conn, sql, readOnly, params));
    case 'jdbc':     return import('./drivers/jdbc.js').then((m) => m.execJdbc(conn, sql, readOnly, params));
    case 'duckdb':   return import('./drivers/duckdb.js').then((m) => m.execDuckdb(conn, sql, readOnly, params, opts.cancelToken, registerCancel));
    case 'oracle':   return execOracle(conn, sql, readOnly, params, opts.cancelToken);
    case 'mongodb':  return execMongo(conn, sql, readOnly);
    case 'redis':    return import('./drivers/nosql.js').then((m) => m.execRedis(conn, sql, readOnly));
    case 'elasticsearch': return import('./drivers/nosql.js').then((m) => m.execElasticsearch(conn, sql, readOnly));
    case 'cassandra': return import('./drivers/nosql.js').then((m) => m.execCassandra(conn, sql, readOnly));
    case 'neo4j':    return import('./drivers/nosql.js').then((m) => m.execNeo4j(conn, sql, readOnly));
    case 'snowflake':  return import('./drivers/snowflake.js').then((m) => m.execSnowflake(conn, sql, readOnly, params));
    case 'bigquery':   return import('./drivers/bigquery.js').then((m) => m.execBigQuery(conn, sql, readOnly, params));
    case 'databricks': return import('./drivers/databricks.js').then((m) => m.execDatabricks(conn, sql, readOnly, params));
    default:         return { success: false, error: `Unknown database type: ${conn.type}` };
  }
}

/**
 * Run a connection's init SQL on a session that has just been opened.
 *
 * It runs on the SAME session as the query — that is the whole point, since a
 * `SET search_path` on a different connection does nothing. A failure is
 * surfaced rather than swallowed: silently continuing means the query runs with
 * the wrong search_path, role or timeout and the results look fine but are not.
 */
async function runInitSql(conn, run) {
  const { validateInitSql } = await import('./sessionSettings.js');
  const check = validateInitSql(conn?.init_sql ?? conn?.initSql);
  if (!check.statements.length) return null;
  if (!check.ok) return check.error;
  for (const stmt of check.statements) {
    try {
      await run(stmt);
    } catch (e) {
      return `Init SQL failed on "${stmt.slice(0, 60)}": ${e.message}`;
    }
  }
  return null;
}

/** The driver-config additions a connection's saved settings contribute. */
async function sessionExtras(conn, kind) {
  const { sessionConfig } = await import('./sessionSettings.js');
  try { return sessionConfig(conn, kind).config; } catch { return {}; }
}

/**
 * The effective password for a connection.
 *
 * Normally the stored password. When the connection is set to AWS IAM auth, it
 * is instead a freshly-minted RDS auth token — a SigV4-presigned string that is
 * valid for 15 minutes, so it is generated per connection, never stored. The
 * AWS credentials come from the connection or, if absent there, from the
 * standard environment variables, which is how most deployments supply them.
 *
 * NOTE: the SigV4 SIGNING is verified against AWS's published test vectors
 * (see test/awsSigV4.test.mjs). The RDS handshake itself is not exercised here
 * — that needs a real RDS endpoint — so this path is built and unit-verified,
 * not live-verified end to end.
 */
async function resolveAuth(conn) {
  if ((conn.auth_mode ?? conn.authMode) !== 'aws-iam') return { password: conn.password ?? '' };
  const { rdsAuthToken } = await import('./awsSigV4.js');
  const token = rdsAuthToken({
    host: conn.host,
    port: conn.port || 5432,
    username: conn.username,
    region: conn.aws_region || conn.awsRegion || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION,
    accessKeyId: conn.aws_access_key_id || conn.awsAccessKeyId || process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: conn.aws_secret_access_key || conn.awsSecretAccessKey || process.env.AWS_SECRET_ACCESS_KEY,
    sessionToken: conn.aws_session_token || process.env.AWS_SESSION_TOKEN,
    date: new Date(),
  });
  // The RDS token replaces the password; IAM connections are also TLS-required
  // by AWS, so a caller that forgot to set SSL still gets an encrypted channel.
  return { password: token, requireSsl: true };
}

/**
 * How one statement is sent to PostgreSQL.
 *
 * The simple protocol (a bare string) accepts a whole SCRIPT in one message, so
 * text sent as a "read" can carry a COMMIT and then a write. The extended
 * protocol carries exactly one statement, so every read-only query uses it —
 * the session's default_transaction_read_only then cannot be stepped around.
 */
function pgQuery(sql, params, readOnly) {
  if (params.length) return { text: sql, values: params };
  return readOnly ? { text: sql, queryMode: 'extended' } : sql;
}

async function execPostgres(conn, sql, readOnly = true, params = [], cancelToken) {
  try {
    const pg = await loadPg();
    const auth = await resolveAuth(conn);
    const cfg = {
      host: conn.host, port: conn.port,
      database: conn.database, user: conn.username, password: auth.password,
      connectionTimeoutMillis: timeoutMs(conn, 10000),
      ssl: pgSsl(conn),
      // Read by pgConnectPrefer: under require/verify-* a server without TLS is
      // an error, not a reason to quietly reconnect in plaintext.
      __allowPlaintext: allowsPlaintextFallback(conn),
      // Enforce read-only at the session level so a guard bypass can't write.
      ...(readOnly ? { options: '-c default_transaction_read_only=on' } : {}),
    };
    // Saved driver properties and keep-alive, merged last. That is safe only
    // because the allow-list refuses `options` — otherwise a saved property
    // could undo the read-only session set just above.
    Object.assign(cfg, await sessionExtras(conn, 'postgres'));
    // Cancel handle: pg_cancel_backend(pid) from a short-lived second connection.
    const armCancel = (client) => {
      const pid = client.processID;
      if (!cancelToken || !pid) return;
      registerCancel(cancelToken, 'postgres', async () => {
        const killer = await pgConnectPrefer(pg, cfg);
        try { await killer.query('SELECT pg_cancel_backend($1)', [pid]); }
        finally { await killer.end(); }
      });
    };
    // Opt-in pooling: a cached pg.Pool reconnects dropped clients automatically.
    if (conn.pooled) {
      const pool = await acquirePool(`pg:${poolKey(conn)}:${readOnly}`,
        async () => new pg.Pool({ ...cfg, ssl: await pgEffectiveSsl(pg, cfg), max: 5, idleTimeoutMillis: 30000 }),
        { onEvict: (p) => p.end() });
      const client = await pool.connect();
      try {
        armCancel(client);
        const initErr = await runInitSql(conn, (stmt) => client.query(stmt));
        if (initErr) return { success: false, error: initErr };
        const result = await client.query(pgQuery(sql, params, readOnly));
        return { success: true, rows: result.rows, fields: result.fields?.map(f => f.name) || [], rowCount: result.rowCount };
      } finally { client.release(); }
    }
    const client = await pgConnectPrefer(pg, cfg);
    try {
      armCancel(client);
      const initErr = await runInitSql(conn, (stmt) => client.query(stmt));
      if (initErr) return { success: false, error: initErr };
      const result = await client.query(pgQuery(sql, params, readOnly));
      return { success: true, rows: result.rows, fields: result.fields?.map(f => f.name) || [], rowCount: result.rowCount };
    } finally {
      await client.end();
    }
  } catch (err) {
    // 57014 = 'canceling statement due to user request' → calm cancelled result.
    if (/57014|canceling statement/i.test(`${err.code || ''} ${err.message || ''}`)) {
      return { success: false, error: 'Query cancelled', cancelled: true };
    }
    return { success: false, error: err.message };
  }
}

// Normalize a mysql2 execute() result into the shared shape. SELECT yields an
// array of row objects; DML yields a ResultSetHeader carrying affectedRows/insertId.
function mysqlResult(rows, fields) {
  if (Array.isArray(rows)) {
    return { success: true, rows, fields: fields ? fields.map(f => f.name) : [], rowCount: rows.length };
  }
  return { success: true, rows: [], fields: [], rowCount: rows?.affectedRows ?? 0, insertId: rows?.insertId };
}

async function execMysql(conn, sql, readOnly = true, params = [], cancelToken) {
  try {
    const mysql = await lazyLoadMysql();
    const auth = await resolveAuth(conn);
    const cfg = {
      host: conn.host, port: conn.port,
      database: conn.database, user: conn.username, password: auth.password,
      connectTimeout: timeoutMs(conn, 10000),
      dateStrings: ['DATE', 'DATETIME'],
      ssl: sslOptions('mysql', conn, (path) => readFileSync(path)) || undefined,
      __allowPlaintext: allowsPlaintextFallback(conn),
    };
    Object.assign(cfg, await sessionExtras(conn, 'mysql'));
    // Cancel handle: KILL QUERY <threadId> from a short-lived second connection.
    // threadId comes from the driver, but coerce + validate before interpolating.
    const armCancel = (c) => {
      const threadId = Number(c.threadId ?? c.connection?.threadId);
      if (!cancelToken || !Number.isInteger(threadId) || threadId <= 0) return;
      registerCancel(cancelToken, 'mysql', async () => {
        const killer = await mysqlConnectPrefer(mysql, cfg);
        try { await killer.query(`KILL QUERY ${threadId}`); }
        finally { await killer.end(); }
      });
    };
    // Opt-in pooling: a cached mysql2 pool reconnects dropped clients.
    if (conn.pooled) {
      const pool = await acquirePool(`mysql:${poolKey(conn)}:${readOnly}`,
        async () => mysql.createPool({ ...cfg, ssl: await mysqlEffectiveSsl(mysql, cfg), connectionLimit: 5, idleTimeout: 30000 }),
        { onEvict: (p) => p.end() });
      const c = await pool.getConnection();
      try {
        armCancel(c);
        if (readOnly) await c.query('SET SESSION TRANSACTION READ ONLY');
        const initErr = await runInitSql(conn, (stmt) => c.query(stmt));
        if (initErr) return { success: false, error: initErr };
        const [rows, fields] = await c.execute(sql, params);
        return mysqlResult(rows, fields);
      } finally { c.release(); }
    }
    const connection = await mysqlConnectPrefer(mysql, cfg);
    try {
      armCancel(connection);
      // Enforce read-only at the session level (defense in depth).
      if (readOnly) await connection.query('SET SESSION TRANSACTION READ ONLY');
      const initErr = await runInitSql(conn, (stmt) => connection.query(stmt));
      if (initErr) return { success: false, error: initErr };
      const [rows, fields] = await connection.execute(sql, params);
      return mysqlResult(rows, fields);
    } finally {
      await connection.end();
    }
  } catch (err) {
    if (/ER_QUERY_INTERRUPTED|query execution was interrupted/i.test(`${err.code || ''} ${err.message || ''}`)) {
      return { success: false, error: 'Query cancelled', cancelled: true };
    }
    return { success: false, error: err.message };
  }
}

// Infer the tedious TYPE for a positional bind value. data.js passes plain JS
// values (like the other drivers); the driver picks the wire type since TYPES is
// only available here. Names are assigned by index (p0, p1, ...) to match the
// `@pN` placeholders data.js emits.
function tediousTypeFor(TYPES, value) {
  if (value === null || value === undefined) return TYPES.NVarChar;
  if (typeof value === 'boolean') return TYPES.Bit;
  if (typeof value === 'bigint') return TYPES.BigInt;
  if (typeof value === 'number') {
    if (Number.isInteger(value)) return (value >= -2147483648 && value <= 2147483647) ? TYPES.Int : TYPES.BigInt;
    return TYPES.Float;
  }
  if (value instanceof Date) return TYPES.DateTime2;
  if (Buffer.isBuffer(value)) return TYPES.VarBinary;
  return TYPES.NVarChar;
}

async function execMssql(conn, sql, readOnly = true, params = [], cancelToken) {
  try {
    const { Connection, Request, TYPES } = await lazyLoadTedious();
    return new Promise((resolve) => {
      const config = {
        server: conn.host,
        authentication: {
          type: 'default',
          options: { userName: conn.username, password: conn.password ?? '' }
        },
        options: {
          database: conn.database,
          port: conn.port,
          connectTimeout: timeoutMs(conn, 10000),
          ...mssqlSsl(conn),
          requestTimeout: 30000,
        }
      };
      const connection = new Connection(config);
      const rows = [];
      const fields = [];
      connection.on('connect', (err) => {
        if (err) return resolve({ success: false, error: err.message });
        // Cancel handle: tedious cancels the connection's active request.
        if (cancelToken) registerCancel(cancelToken, 'mssql', () => connection.cancel());
        // tedious reports the affected/returned row count as the 2nd callback arg.
        const request = new Request(sql, (err, rowCount) => {
          const affected = rowCount ?? rows.length;
          // In read-only mode the statement runs inside a transaction we always
          // roll back, so any write that slips past the guard is discarded.
          const finish = () => { connection.close(); };
          if (err) {
            // ECANCEL / 'Canceled' = user-requested cancellation, not a fault.
            const failure = (err.code === 'ECANCEL' || /\bcancell?ed\b/i.test(err.message || ''))
              ? { success: false, error: 'Query cancelled', cancelled: true }
              : { success: false, error: err.message };
            if (readOnly) return connection.rollbackTransaction(() => { finish(); resolve(failure); });
            finish(); return resolve(failure);
          }
          if (readOnly) return connection.rollbackTransaction(() => { finish(); resolve({ success: true, rows, fields, rowCount: affected }); });
          finish(); resolve({ success: true, rows, fields, rowCount: affected });
        });
        // Bind positional params by convention name p{index} to match @pN placeholders.
        params.forEach((val, i) => request.addParameter(`p${i}`, tediousTypeFor(TYPES, val), val));
        request.on('row', (columns) => {
          const row = {};
          columns.forEach(col => { row[col.metadata.colName] = col.value; });
          rows.push(row);
        });
        request.on('columnMetadata', (columns) => {
          columns.forEach(col => { if (!fields.includes(col.colName)) fields.push(col.colName); });
        });
        if (readOnly) {
          connection.beginTransaction((txErr) => {
            if (txErr) { connection.close(); return resolve({ success: false, error: txErr.message }); }
            connection.execSql(request);
          });
        } else {
          connection.execSql(request);
        }
      });
      connection.connect();
    });
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// better-sqlite3 only binds numbers/strings/bigints/buffers/null, so coerce the
// JS values JSON hands us (booleans, Dates) into supported forms before binding.
function sqliteBind(value) {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value instanceof Date) return value.toISOString();
  return value;
}

// Run ONE statement against an already-open better-sqlite3 handle. Shared by the
// one-shot exec path (opens/closes per call) and the manual-commit session path
// (handle stays open across requests), so both classify reader/writer alike.
function sqliteRunStmt(db, sql, params = []) {
  const stmt = db.prepare(sql);
  const bind = params.map(sqliteBind);
  const upper = sql.trim().toUpperCase();
  // A statement with RETURNING produces rows even though it's a write, so
  // route by "does this statement return data" (stmt.reader) when available,
  // falling back to the leading-keyword heuristic.
  const returnsRows = typeof stmt.reader === 'boolean'
    ? stmt.reader
    : (upper.startsWith('SELECT') || upper.startsWith('PRAGMA') || upper.startsWith('EXPLAIN') || upper.startsWith('WITH'));
  if (returnsRows) {
    const rows = stmt.all(...bind);
    return { success: true, rows, fields: stmt.columns().map(c => c.name), rowCount: rows.length };
  }
  const result = stmt.run(...bind);
  // rowCount reflects rows affected (changes), not the wrapper row count.
  return {
    success: true,
    rows: [{ changes: result.changes, lastInsertRowid: result.lastInsertRowid }],
    fields: ['changes', 'lastInsertRowid'],
    rowCount: result.changes,
  };
}

async function execSqlite(conn, sql, readOnly = true, params = []) {
  try {
    const db = await openSqliteConn(conn, { readonly: readOnly, timeout: 10000 });
    try {
      return sqliteRunStmt(db, sql, params);
    } finally {
      db.close();
    }
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Read a database's structure.
 *
 * @param {object} conn
 * @param {{level?: 'outline'|'detail', schemas?: string[]}} opts
 *   `outline` lists schemas and object NAMES only — one cheap query, for a
 *   database too large to load whole. `schemas` restricts a detail read to
 *   named schemas. Omit both for the old behaviour: everything, eagerly.
 */
export async function introspectSchema(conn, opts = {}) {
  const result = await withConn(conn, (c) => runIntrospect(c, opts));
  if (!result.success && !result.diagnostics) result.diagnostics = classifyConnectionError(result.error, conn);
  // Only Postgres can read part of a catalogue. Every other engine always
  // returns the whole thing, so say so: without it the client takes a complete
  // model for a partial one and offers to load schemas it already has.
  if (result.success && result.partial === undefined) {
    result.level = 'full';
    result.partial = false;
    result.loadedSchemas = (result.schemas || []).map(schemaName);
  }
  return result;
}

function runIntrospect(conn, opts = {}) {
  switch (resolveKind(conn.type)) {
    case 'postgres': return introspectPostgres(conn, opts);
    case 'mysql':    return introspectMysql(conn);
    case 'mssql':    return introspectMssql(conn);
    case 'sqlite':   return introspectSqlite(conn);
    case 'odbc':     return import('./drivers/odbc.js').then((m) => m.introspectOdbc(conn));
    case 'jdbc':     return import('./drivers/jdbc.js').then((m) => m.introspectJdbc(conn));
    case 'duckdb':   return import('./drivers/duckdb.js').then((m) => m.introspectDuckdb(conn));
    case 'oracle':   return introspectOracle(conn);
    case 'mongodb':  return introspectMongo(conn);
    case 'redis':    return import('./drivers/nosql.js').then((m) => m.introspectRedis(conn));
    case 'elasticsearch': return import('./drivers/nosql.js').then((m) => m.introspectElasticsearch(conn));
    case 'cassandra': return import('./drivers/nosql.js').then((m) => m.introspectCassandra(conn));
    case 'neo4j':    return import('./drivers/nosql.js').then((m) => m.introspectNeo4j(conn));
    // Cloud warehouses: connection + SQL execution work once the SDK is installed,
    // but structured introspection isn't wired yet — query INFORMATION_SCHEMA from
    // the SQL Editor instead. Kept explicit so it degrades clearly, not as a crash.
    case 'snowflake':
    case 'bigquery':
    case 'databricks':
      return { success: false, error: `Schema introspection for ${conn.type} is not yet wired — use the SQL Editor to query INFORMATION_SCHEMA. Connection + query activate once the ${(ENGINES[conn.type] || {}).driver} SDK is installed (see SETUP.md).` };
    default:         return { success: false, error: `Unknown database type: ${conn.type}` };
  }
}

// All schemas except Postgres internals.
const PG_SYS = `('pg_catalog','information_schema')`;
// Alias-qualified: queries that join pg_namespace more than once (e.g. FK
// owning schema + referenced schema) would otherwise hit "nspname is ambiguous".
const pgNotSys = (a) => `${a}.nspname NOT IN ${PG_SYS} AND ${a}.nspname NOT LIKE 'pg\\_temp%' AND ${a}.nspname NOT LIKE 'pg\\_toast%'`;

/**
 * A SQL list of schema names, or null when there is no restriction.
 *
 * Quoted as literals because these come from the client. A name containing a
 * NUL is dropped rather than escaped: some client libraries truncate the
 * statement there, which would silently widen the filter.
 */
function pgSchemaList(schemas) {
  const names = (schemas || []).map((x) => String(x)).filter((x) => x.trim() && !x.includes('\0'));
  if (!names.length) return null;
  return `(${names.map((n) => `'${n.replace(/'/g, "''")}'`).join(', ')})`;
}

/**
 * Read a PostgreSQL catalogue.
 *
 * `opts.level === 'outline'` returns schemas and object NAMES only, in one
 * query — the cheap first look at a database with thousands of tables.
 * `opts.schemas` restricts a full read to named schemas, which is how the rest
 * is then loaded a piece at a time.
 */
async function introspectPostgres(conn, opts = {}) {
  try {
    const pg = await loadPg();
    const client = await pgConnectPrefer(pg, {
      host: conn.host, port: conn.port,
      database: conn.database, user: conn.username, password: conn.password ?? '',
      connectionTimeoutMillis: timeoutMs(conn, 10000),
      ssl: pgSsl(conn),
    });
    try {

    const q = (sql) => client.query(sql).then((r) => r.rows);

    // A schema restriction, threaded through every query below via `notSys`
    // rather than pasted into each one — a query that forgot it would quietly
    // return the whole database and undo the point of loading in pieces.
    const only = pgSchemaList(opts.schemas);
    const notSys = (a) => `${pgNotSys(a)}${only ? ` AND ${a}.nspname IN ${only}` : ''}`;
    // information_schema views expose the schema as a plain column, not through
    // pg_namespace, so they need the same restriction spelled differently.
    const isFilter = (col) => `${col} NOT IN ${PG_SYS}${only ? ` AND ${col} IN ${only}` : ''}`;

    // ── outline: names only, one query ───────────────────────────────────
    // Deliberately does NOT fetch view definitions or comments: on a database
    // with thousands of views, pg_get_viewdef alone is most of the cost.
    if (opts.level === 'outline') {
      const rows = await q(`SELECT n.nspname AS schema, c.relname AS name,
           CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'matview' ELSE 'table' END AS kind,
           CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS rowcount
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('r','p','v','m') AND ${notSys('n')}
         ORDER BY n.nspname, c.relname`);
      // Every schema, including empty ones: a schema with no tables yet still
      // has to appear, or it cannot be selected to create one in.
      const schemaRows = await q(`SELECT nspname AS name FROM pg_namespace n
         WHERE ${notSys('n')} ORDER BY nspname`);
      return {
        success: true, engine: 'postgresql', database: conn.database,
        level: 'outline', partial: true, loadedSchemas: [],
        schemas: schemaRows.map((r) => r.name),
        defaultSchema: 'public',
        tables: rows.map((r) => ({
          schema: r.schema, name: r.name, kind: r.kind,
          rowCount: r.rowcount === null ? null : Number(r.rowcount),
          columns: null,        // null, not [] — "not loaded" is not "no columns"
        })),
        routines: [], sequences: [], enums: [], extensions: [],
        outlineCounts: { total: rows.length, schemas: schemaRows.length },
      };
    }

    // Set-based catalog queries across ALL user schemas (no N+1, no 'public' lock-in).
    const [tables, columns, pks, fks, uniques, indexes, sequences, enumRows, extensions, checks, columnComments] = await Promise.all([
      q(`SELECT n.nspname AS schema, c.relname AS name,
           CASE c.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'matview' ELSE 'table' END AS kind,
           CASE WHEN c.reltuples < 0 THEN NULL ELSE c.reltuples::bigint END AS rowcount,
           CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid, true) END AS definition,
           obj_description(c.oid, 'pg_class') AS comment
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('r','p','v','m') AND ${notSys('n')}
         ORDER BY n.nspname, c.relname`),
      q(`SELECT table_schema AS schema, table_name AS "table", column_name AS name,
           data_type, udt_name, is_nullable, column_default, is_identity,
           character_maximum_length AS char_max_length, numeric_precision, numeric_scale,
           ordinal_position AS ordinal
         FROM information_schema.columns
         WHERE ${isFilter('table_schema')}
         ORDER BY table_schema, table_name, ordinal_position`),
      q(`SELECT ns.nspname AS schema, cl.relname AS "table", att.attname AS column
         FROM pg_constraint con
         JOIN pg_class cl ON cl.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = cl.relnamespace
         JOIN LATERAL unnest(con.conkey) AS k(attnum) ON true
         JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
         WHERE con.contype = 'p' AND ${notSys('ns')}`),
      q(`SELECT con.conname AS constraint, ns.nspname AS schema, cl.relname AS "table",
           att.attname AS column, ord.n AS ordinal,
           rns.nspname AS ref_schema, rcl.relname AS ref_table, ratt.attname AS ref_column,
           CASE con.confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' WHEN 'r' THEN 'RESTRICT' ELSE 'NO ACTION' END AS on_delete,
           CASE con.confupdtype WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' WHEN 'r' THEN 'RESTRICT' ELSE 'NO ACTION' END AS on_update
         FROM pg_constraint con
         JOIN pg_class cl ON cl.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = cl.relnamespace
         JOIN pg_class rcl ON rcl.oid = con.confrelid
         JOIN pg_namespace rns ON rns.oid = rcl.relnamespace
         JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS ord("local", ref, n) ON true
         JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ord."local"
         JOIN pg_attribute ratt ON ratt.attrelid = con.confrelid AND ratt.attnum = ord.ref
         WHERE con.contype = 'f' AND ${notSys('ns')}`),
      q(`SELECT con.conname AS constraint, ns.nspname AS schema, cl.relname AS "table", att.attname AS column
         FROM pg_constraint con
         JOIN pg_class cl ON cl.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = cl.relnamespace
         JOIN LATERAL unnest(con.conkey) AS k(attnum) ON true
         JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.attnum
         WHERE con.contype = 'u' AND ${notSys('ns')}`),
      q(`SELECT ns.nspname AS schema, t.relname AS "table", i.relname AS name,
           att.attname AS column, ix.indisunique AS is_unique, ix.indisprimary AS is_primary, k.n AS ordinal
         FROM pg_index ix
         JOIN pg_class i ON i.oid = ix.indexrelid
         JOIN pg_class t ON t.oid = ix.indrelid
         JOIN pg_namespace ns ON ns.oid = t.relnamespace
         JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, n) ON true
         JOIN pg_attribute att ON att.attrelid = t.oid AND att.attnum = k.attnum
         WHERE ${notSys('ns')} AND k.attnum <> 0`),
      q(`SELECT sequence_schema AS schema, sequence_name AS name FROM information_schema.sequences
         WHERE ${isFilter('sequence_schema')}`),
      q(`SELECT n.nspname AS schema, t.typname AS name, e.enumlabel AS label, e.enumsortorder AS ord
         FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
         JOIN pg_namespace n ON n.oid = t.typnamespace
         WHERE ${notSys('n')}`),
      q(`SELECT extname AS name, extversion AS version FROM pg_extension`).catch(() => []),
      // CHECK constraints (contype='c') with their reconstructed definition.
      q(`SELECT con.conname AS name, ns.nspname AS schema, cl.relname AS "table",
           pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
         JOIN pg_class cl ON cl.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = cl.relnamespace
         WHERE con.contype = 'c' AND ${notSys('ns')}`).catch(() => []),
      // Per-column comments (pg_description on a table oid with a positive subid).
      q(`SELECT n.nspname AS schema, cl.relname AS "table", att.attname AS column, d.description AS comment
         FROM pg_description d
         JOIN pg_class cl ON cl.oid = d.objoid
         JOIN pg_namespace n ON n.oid = cl.relnamespace
         JOIN pg_attribute att ON att.attrelid = d.objoid AND att.attnum = d.objsubid
         WHERE d.objsubid > 0 AND ${notSys('n')}`).catch(() => []),
    ]);

    const mapped = mapPostgresCatalog({ tables, columns, pks, fks, uniques, indexes, sequences, enums: enumRows, checks, columnComments });

    // Routines (procedures/functions) + triggers across all schemas — best-effort.
    const routines = [];
    try {
      const procs = await q(`SELECT routine_schema AS schema, routine_name AS name, routine_type AS type, routine_definition AS def
        FROM information_schema.routines WHERE ${isFilter('specific_schema')}`);
      procs.forEach(r => routines.push({ schema: r.schema, name: r.name, type: r.type, definition: r.def || '' }));
      const trigs = await q(`SELECT trigger_schema AS schema, trigger_name AS name, action_timing AS timing,
        event_manipulation AS evt, event_object_table AS tbl, action_statement AS stmt
        FROM information_schema.triggers WHERE ${isFilter('trigger_schema')}`);
      trigs.forEach(r => routines.push({ schema: r.schema, name: r.name, type: 'TRIGGER', definition: `CREATE TRIGGER ${r.name} ${r.timing} ${r.evt} ON ${r.tbl} FOR EACH ROW ${r.stmt}` }));
    } catch { /* routine introspection unsupported/insufficient grants */ }

    return {
      success: true, engine: 'postgresql', database: conn.database,
      schemas: mapped.schemas, defaultSchema: 'public',
      tables: mapped.tables, sequences: mapped.sequences, enums: mapped.enums,
      extensions: extensions || [], routines,
      // Which schemas this result actually covers. Without it a caller cannot
      // tell a restricted read from a database that only has those schemas.
      level: opts.schemas?.length ? 'detail' : 'full',
      loadedSchemas: opts.schemas?.length ? [...opts.schemas] : mapped.schemas,
      partial: !!opts.schemas?.length,
    };
    } finally {
      await client.end();
    }
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function introspectMysql(conn) {
  try {
    const mysql = await lazyLoadMysql();
    const connection = await mysqlConnectPrefer(mysql, {
      host: conn.host, port: conn.port,
      database: conn.database, user: conn.username, password: conn.password ?? '',
      connectTimeout: timeoutMs(conn, 10000),
      ssl: mysqlSsl(conn),
    });
    try {

    const [tables] = await connection.execute(
      `SELECT table_name, table_type, table_rows, table_comment FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name`,
      [conn.database]
    );

    // View definitions (set-based, one round-trip) keyed by view name.
    const viewDefs = new Map();
    try {
      const [vrows] = await connection.execute(
        `SELECT table_name, view_definition FROM information_schema.views WHERE table_schema = ?`, [conn.database]);
      for (const v of vrows) viewDefs.set(v.table_name, v.view_definition || null);
    } catch { /* views schema unavailable */ }

    // CHECK constraints (MySQL 8.0.16+/MariaDB 10.2+). check_constraints has no
    // table name, so join table_constraints to attribute each check to its table.
    const checksByTable = new Map();
    try {
      const [crows] = await connection.execute(
        `SELECT tc.table_name AS table_name, cc.constraint_name AS name, cc.check_clause AS check_clause
         FROM information_schema.check_constraints cc
         JOIN information_schema.table_constraints tc
           ON tc.constraint_schema = cc.constraint_schema AND tc.constraint_name = cc.constraint_name
         WHERE cc.constraint_schema = ?`, [conn.database]);
      for (const c of crows) {
        if (!checksByTable.has(c.table_name)) checksByTable.set(c.table_name, []);
        checksByTable.get(c.table_name).push({ name: c.name, definition: c.check_clause || '' });
      }
    } catch { /* CHECK constraints unsupported on this server version */ }

    const result = [];
    for (const t of tables) {
      const [cols] = await connection.execute(
        `SELECT column_name, data_type, is_nullable, column_default, character_maximum_length,
          numeric_precision, numeric_scale, column_key, extra, ordinal_position, column_comment
         FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`,
        [conn.database, t.table_name]
      );

      // Foreign keys with ON DELETE/UPDATE rules and composite grouping.
      const [fkRows] = await connection.execute(
        `SELECT kcu.constraint_name, kcu.ordinal_position, kcu.column_name,
            kcu.referenced_table_schema, kcu.referenced_table_name, kcu.referenced_column_name,
            rc.delete_rule, rc.update_rule
         FROM information_schema.key_column_usage kcu
         JOIN information_schema.referential_constraints rc
           ON rc.constraint_schema = kcu.table_schema AND rc.constraint_name = kcu.constraint_name
         WHERE kcu.table_schema = ? AND kcu.table_name = ? AND kcu.referenced_table_name IS NOT NULL
         ORDER BY kcu.constraint_name, kcu.ordinal_position`,
        [conn.database, t.table_name]
      );
      const fkGroups = new Map();
      for (const f of fkRows) {
        if (!fkGroups.has(f.constraint_name)) fkGroups.set(f.constraint_name, { name: f.constraint_name, refSchema: f.referenced_table_schema, refTable: f.referenced_table_name, onDelete: normRule(f.delete_rule), onUpdate: normRule(f.update_rule), columns: [], refColumns: [] });
        const g = fkGroups.get(f.constraint_name);
        g.columns.push(f.column_name); g.refColumns.push(f.referenced_column_name);
      }
      const foreignKeys = [...fkGroups.values()].map(g => ({ ...g, column: g.columns[0], refColumn: g.refColumns[0] }));
      const fkColSet = new Set(foreignKeys.flatMap(g => g.columns));

      const [indexRows] = await connection.execute(`SHOW INDEX FROM \`${t.table_name}\``);
      const idxGroups = new Map();
      for (const i of indexRows) {
        if (!idxGroups.has(i.Key_name)) idxGroups.set(i.Key_name, { name: i.Key_name, unique: !i.Non_unique, primary: i.Key_name === 'PRIMARY', cols: [] });
        idxGroups.get(i.Key_name).cols.push({ col: i.Column_name, seq: i.Seq_in_index });
      }
      const indices = [...idxGroups.values()].map(g => ({ name: g.name, unique: g.unique, primary: g.primary, columns: g.cols.sort((a, b) => a.seq - b.seq).map(c => c.col) }));
      const uniques = indices.filter(ix => ix.unique && !ix.primary).map(ix => ({ name: ix.name, columns: ix.columns }));
      const uqColSet = new Set(uniques.flatMap(u => u.columns));

      result.push({
        name: t.table_name,
        schema: conn.database,
        type: t.table_type,
        rowCount: t.table_rows != null ? Number(t.table_rows) : null,
        comment: t.table_comment || null,
        definition: /view/i.test(String(t.table_type || '')) ? (viewDefs.get(t.table_name) ?? null) : null,
        checks: checksByTable.get(t.table_name) || [],
        columns: cols.map(c => ({
          name: c.column_name,
          type: c.data_type,
          rawType: c.data_type,
          nullable: c.is_nullable === 'YES',
          default: c.column_default,
          maxLength: c.character_maximum_length,
          precision: c.numeric_precision,
          scale: c.numeric_scale,
          ordinal: c.ordinal_position,
          isPk: c.column_key === 'PRI',
          isFk: fkColSet.has(c.column_name),
          isUnique: uqColSet.has(c.column_name),
          isAutoIncrement: /auto_increment/i.test(String(c.extra || '')),
          comment: c.column_comment || null,
        })),
        primaryKey: cols.filter(c => c.column_key === 'PRI').map(c => c.column_name),
        foreignKeys,
        indices,
        uniques,
      });
    }

    // Routines (procedures/functions) + triggers — best-effort.
    const routines = [];
    try {
      const [procs] = await connection.execute(
        `SELECT routine_name AS name, routine_type AS type, routine_definition AS def FROM information_schema.routines WHERE routine_schema = ?`, [conn.database]);
      procs.forEach(r => routines.push({ schema: conn.database, name: r.name, type: r.type, definition: r.def || '' }));
      const [trigs] = await connection.execute(
        `SELECT trigger_name AS name, action_timing AS timing, event_manipulation AS evt, event_object_table AS tbl, action_statement AS stmt FROM information_schema.triggers WHERE trigger_schema = ?`, [conn.database]);
      trigs.forEach(r => routines.push({ schema: conn.database, name: r.name, type: 'TRIGGER', definition: `CREATE TRIGGER ${r.name} ${r.timing} ${r.evt} ON ${r.tbl} FOR EACH ROW ${r.stmt}` }));
    } catch { /* insufficient grants / unsupported */ }

    return { success: true, engine: 'mysql', tables: result, routines, schemas: [conn.database], defaultSchema: conn.database, database: conn.database };
    } finally {
      await connection.end();
    }
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function introspectMssql(conn) {
  try {
    const { Connection, Request } = await lazyLoadTedious();
    return new Promise((resolve) => {
      const config = {
        server: conn.host,
        authentication: {
          type: 'default',
          options: { userName: conn.username, password: conn.password ?? '' }
        },
        options: {
          database: conn.database,
          port: conn.port,
          connectTimeout: timeoutMs(conn, 10000),
          ...mssqlSsl(conn),
          requestTimeout: 30000,
        }
      };
      const connection = new Connection(config);

      connection.on('connect', (err) => {
        if (err) return resolve({ success: false, error: err.message });

        // params: array of { name, type, value } bound via request.addParameter,
        // so object names never get concatenated into the SQL text.
        const runQuery = (sql, params = []) => {
          return new Promise((res, rej) => {
            const rows = [];
            const request = new Request(sql, (err) => {
              if (err) rej(err); else res(rows);
            });
            for (const p of params) request.addParameter(p.name, p.type, p.value);
            request.on('row', (columns) => {
              const row = {};
              columns.forEach(col => { row[col.metadata.colName] = col.value; });
              rows.push(row);
            });
            connection.execSql(request);
          });
        };

        // Set-based catalog queries across ALL schemas (no per-table N+1).
        Promise.all([
          runQuery(`
            SELECT s.name AS [schema], t.name AS name, 'table' AS kind,
              (SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id=t.object_id AND p.index_id IN (0,1)) AS rowcount,
              CAST(NULL AS nvarchar(max)) AS definition,
              CAST((SELECT value FROM sys.extended_properties WHERE major_id=t.object_id AND minor_id=0 AND class=1 AND name='MS_Description') AS nvarchar(max)) AS comment
            FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id
            UNION ALL
            SELECT s.name, v.name, 'view', NULL,
              CAST(OBJECT_DEFINITION(v.object_id) AS nvarchar(max)),
              CAST((SELECT value FROM sys.extended_properties WHERE major_id=v.object_id AND minor_id=0 AND class=1 AND name='MS_Description') AS nvarchar(max))
            FROM sys.views v JOIN sys.schemas s ON s.schema_id=v.schema_id`),
          runQuery(`
            SELECT sch.name AS [schema], o.name AS [table], c.name AS name, ty.name AS data_type, ty.name AS udt_name,
              CASE WHEN c.is_nullable=1 THEN 'YES' ELSE 'NO' END AS is_nullable,
              dc.definition AS column_default, c.max_length AS char_max_length,
              c.precision AS numeric_precision, c.scale AS numeric_scale, c.column_id AS ordinal,
              c.is_identity,
              CAST(ep.value AS nvarchar(max)) AS comment
            FROM sys.columns c
            JOIN sys.objects o ON o.object_id=c.object_id AND o.type IN ('U','V')
            JOIN sys.schemas sch ON sch.schema_id=o.schema_id
            JOIN sys.types ty ON ty.user_type_id=c.user_type_id
            LEFT JOIN sys.default_constraints dc ON dc.object_id=c.default_object_id
            LEFT JOIN sys.extended_properties ep ON ep.major_id=c.object_id AND ep.minor_id=c.column_id AND ep.class=1 AND ep.name='MS_Description'`),
          runQuery(`
            SELECT sch.name AS [schema], t.name AS [table], col.name AS [column]
            FROM sys.key_constraints kc
            JOIN sys.tables t ON t.object_id=kc.parent_object_id
            JOIN sys.schemas sch ON sch.schema_id=t.schema_id
            JOIN sys.index_columns ic ON ic.object_id=kc.parent_object_id AND ic.index_id=kc.unique_index_id
            JOIN sys.columns col ON col.object_id=ic.object_id AND col.column_id=ic.column_id
            WHERE kc.type='PK'`),
          runQuery(`
            SELECT fk.name AS [constraint], sch.name AS [schema], t.name AS [table], pc.name AS [column],
              fkc.constraint_column_id AS ordinal, rsch.name AS ref_schema, rt.name AS ref_table, rc.name AS ref_column,
              REPLACE(fk.delete_referential_action_desc,'_',' ') AS on_delete,
              REPLACE(fk.update_referential_action_desc,'_',' ') AS on_update
            FROM sys.foreign_keys fk
            JOIN sys.tables t ON t.object_id=fk.parent_object_id
            JOIN sys.schemas sch ON sch.schema_id=t.schema_id
            JOIN sys.tables rt ON rt.object_id=fk.referenced_object_id
            JOIN sys.schemas rsch ON rsch.schema_id=rt.schema_id
            JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id=fk.object_id
            JOIN sys.columns pc ON pc.object_id=fkc.parent_object_id AND pc.column_id=fkc.parent_column_id
            JOIN sys.columns rc ON rc.object_id=fkc.referenced_object_id AND rc.column_id=fkc.referenced_column_id`),
          runQuery(`
            SELECT kc.name AS [constraint], sch.name AS [schema], t.name AS [table], col.name AS [column]
            FROM sys.key_constraints kc
            JOIN sys.tables t ON t.object_id=kc.parent_object_id
            JOIN sys.schemas sch ON sch.schema_id=t.schema_id
            JOIN sys.index_columns ic ON ic.object_id=kc.parent_object_id AND ic.index_id=kc.unique_index_id
            JOIN sys.columns col ON col.object_id=ic.object_id AND col.column_id=ic.column_id
            WHERE kc.type='UQ'`),
          runQuery(`
            SELECT sch.name AS [schema], t.name AS [table], i.name AS name, col.name AS [column],
              i.is_unique, i.is_primary_key AS is_primary, ic.key_ordinal AS ordinal
            FROM sys.indexes i
            JOIN sys.tables t ON t.object_id=i.object_id
            JOIN sys.schemas sch ON sch.schema_id=t.schema_id
            JOIN sys.index_columns ic ON ic.object_id=i.object_id AND ic.index_id=i.index_id
            JOIN sys.columns col ON col.object_id=ic.object_id AND col.column_id=ic.column_id
            WHERE i.name IS NOT NULL AND ic.is_included_column=0`),
          runQuery(`
            SELECT sch.name AS [schema], t.name AS [table], cc.name AS name, cc.definition AS definition
            FROM sys.check_constraints cc
            JOIN sys.tables t ON t.object_id=cc.parent_object_id
            JOIN sys.schemas sch ON sch.schema_id=t.schema_id`),
        ]).then(async ([tablesR, columnsR, pks, fks, uniques, indexes, checks]) => {
          // Mark identity columns as autoincrement before mapping.
          columnsR.forEach(c => { if (c.is_identity) c.column_default = (c.column_default || '') + ' IDENTITY nextval'; });
          const mapped = mapCatalog({ tables: tablesR, columns: columnsR, pks, fks, uniques, indexes, checks });

          const routines = [];
          try {
            const procs = await runQuery(`SELECT s.name AS [schema], o.name AS name,
              CASE o.type WHEN 'P' THEN 'PROCEDURE' WHEN 'FN' THEN 'FUNCTION' WHEN 'IF' THEN 'FUNCTION' WHEN 'TF' THEN 'FUNCTION' WHEN 'TR' THEN 'TRIGGER' END AS type,
              OBJECT_DEFINITION(o.object_id) AS def
              FROM sys.objects o JOIN sys.schemas s ON s.schema_id=o.schema_id
              WHERE o.type IN ('P','FN','IF','TF','TR')`);
            procs.forEach(r => routines.push({ schema: r.schema, name: r.name, type: r.type, definition: r.def || '' }));
          } catch { /* insufficient grants */ }

          connection.close();
          resolve({
            success: true, engine: 'mssql', database: conn.database,
            schemas: mapped.schemas, defaultSchema: 'dbo',
            tables: mapped.tables, sequences: mapped.sequences, routines,
          });
        }).catch((e) => {
          connection.close();
          resolve({ success: false, error: e.message });
        });
      });
      connection.connect();
    });
  } catch (err) {
    return { success: false, error: err.message };
  }
}

// Quote a SQLite identifier with SQL double-quote escaping ("" doubles quotes).
const sqliteIdent = (name) => '"' + String(name).replaceAll('"', '""') + '"';

async function introspectSqlite(conn, opts = {}) {
  try {
    const db = await openSqliteConn(conn, { readonly: true, timeout: 10000 });
    try {
    const wantRowCounts = opts.rowCounts !== false;

    const tables = db.prepare(`SELECT name, type, sql FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name`).all();
    const result = [];

    for (const t of tables) {
      const tableInfo = db.prepare(`PRAGMA table_info(${sqliteIdent(t.name)})`).all();
      const rawFks = db.prepare(`PRAGMA foreign_key_list(${sqliteIdent(t.name)})`).all();
      const indexList = db.prepare(`PRAGMA index_list(${sqliteIdent(t.name)})`).all();
      const ddl = t.sql || '';

      // SQLite reports composite FKs as multiple rows sharing an `id`; group them.
      const fkGroups = new Map();
      for (const f of rawFks) {
        if (!fkGroups.has(f.id)) fkGroups.set(f.id, { refTable: f.table, onDelete: f.on_delete, onUpdate: f.on_update, columns: [], refColumns: [] });
        const g = fkGroups.get(f.id);
        g.columns.push(f.from);
        g.refColumns.push(f.to);
      }
      const foreignKeys = [...fkGroups.values()].map((g, i) => ({
        name: `fk_${t.name}_${i}`,
        column: g.columns[0], refColumn: g.refColumns[0], // legacy single-column fields
        columns: g.columns, refTable: g.refTable, refColumns: g.refColumns,
        onDelete: normRule(g.onDelete), onUpdate: normRule(g.onUpdate),
      }));
      const fkColSet = new Set(foreignKeys.flatMap(f => f.columns));

      const indices = [];
      const uniques = [];
      for (const idx of indexList) {
        const idxInfo = db.prepare(`PRAGMA index_info(${sqliteIdent(idx.name)})`).all();
        const columns = idxInfo.map(i => i.name);
        indices.push({ name: idx.name, unique: !!idx.unique, columns, primary: idx.origin === 'pk' });
        // origin 'u' = UNIQUE constraint, 'pk' = primary key, 'c' = CREATE INDEX.
        if (idx.unique && idx.origin === 'u') uniques.push({ name: idx.name, columns });
      }

      // A single INTEGER PRIMARY KEY column is an alias for rowid and is
      // auto-incrementing; AUTOINCREMENT keyword forces strict monotonicity.
      const pkCols = tableInfo.filter(c => c.pk);

      let rowCount = null;
      if (wantRowCounts && t.type === 'table') {
        try { rowCount = db.prepare(`SELECT COUNT(*) AS n FROM ${sqliteIdent(t.name)}`).get().n; } catch { /* view/virtual */ }
      }

      result.push({
        name: t.name,
        schema: 'main',
        type: t.type.toUpperCase(),
        definition: t.type === 'view' ? ddl : null,
        checks: parseSqliteChecks(ddl),
        rowCount,
        columns: tableInfo.map(c => ({
          name: c.name,
          type: c.type || 'BLOB',
          rawType: c.type || 'BLOB',
          nullable: !c.notnull,
          default: c.dflt_value,
          isPk: !!c.pk,
          isFk: fkColSet.has(c.name),
          // A single INTEGER PRIMARY KEY is a rowid alias and auto-increment-like
          // even without the AUTOINCREMENT keyword, so it is deliberately always
          // flagged (the old `hasAutoinc || true` reduced to this).
          isAutoIncrement: !!c.pk && pkCols.length === 1 && /int/i.test(c.type || ''),
          ordinal: c.cid,
        })),
        primaryKey: pkCols.sort((a, b) => a.pk - b.pk).map(c => c.name),
        foreignKeys,
        indices,
        uniques,
      });
    }

    // SQLite has triggers (no stored procedures/functions); sql is stored verbatim.
    const routines = [];
    try {
      db.prepare(`SELECT name, sql FROM sqlite_master WHERE type='trigger' AND name NOT LIKE 'sqlite_%'`).all()
        .forEach(t => routines.push({ name: t.name, type: 'TRIGGER', definition: t.sql || '' }));
    } catch { /* none */ }

    return { success: true, engine: 'sqlite', tables: result, routines, schemas: ['main'], defaultSchema: 'main', database: conn.filepath.split(/[/\\]/).pop() };
    } finally {
      db.close();
    }
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/** Normalize a referential action; SQLite reports 'NO ACTION' for the default. */
function normRule(rule) {
  if (!rule || /no action/i.test(rule)) return null;
  return rule.toUpperCase();
}

/**
 * Best-effort extraction of CHECK constraints from a SQLite CREATE TABLE DDL.
 * SQLite has no catalog view for checks, so we scan the stored SQL for each
 * `[CONSTRAINT name] CHECK ( … )` and balance parentheses to capture the whole
 * expression. Handles both table-level and column-level checks.
 */
function parseSqliteChecks(ddl) {
  const s = String(ddl || '');
  const out = [];
  const re = /(?:CONSTRAINT\s+(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|(\w+))\s+)?CHECK\s*\(/gi;
  let m;
  while ((m = re.exec(s))) {
    const name = m[1] || m[2] || m[3] || m[4] || null;
    let depth = 1, i = re.lastIndex;
    for (; i < s.length && depth > 0; i++) {
      const ch = s[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
    }
    out.push({ name, definition: `CHECK (${s.slice(re.lastIndex, i - 1).trim()})` });
    re.lastIndex = i;
  }
  return out;
}

/* ================================================================
 * Oracle — implemented via lazy-loaded `oracledb`. If the package isn't
 * installed the lazy import throws "Cannot find package", which the error
 * classifier turns into a DRIVER_MISSING diagnostic. The catalog queries map
 * into the same row shapes as Postgres/SQL Server, so the verified `mapCatalog`
 * does the model assembly. LIVE PATH UNVERIFIED here (no Oracle server).
 * ================================================================ */
async function oracleConnect(conn) {
  const oracledb = await lazyLoadOracle();
  oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
  // oracledb's Easy Connect parser is strict (NJS-515 on any stray character,
  // including invisible whitespace/CR from form input or a Windows harness), so
  // coerce + trim every part and never emit an empty service name.
  const host = String(conn.host ?? 'localhost').trim() || 'localhost';
  const port = String(conn.port ?? '').trim() || '1521';
  const service = String(conn.database ?? '').trim() || 'XEPDB1';
  const explicit = conn.connectString && String(conn.connectString).trim();
  return oracledb.getConnection({
    user: conn.username, password: conn.password ?? '',
    connectString: explicit || `${host}:${port}/${service}`,
  });
}

async function testOracle(conn) {
  try {
    const c = await oracleConnect(conn);
    await c.close();
    return { success: true };
  } catch (err) { return { success: false, error: err.message }; }
}

async function execOracle(conn, sql, readOnly = true, params = [], cancelToken) {
  try {
    const c = await oracleConnect(conn);
    // Cancel handle: oracledb's break() aborts the in-flight execute (ORA-01013).
    if (cancelToken && typeof c.break === 'function') {
      registerCancel(cancelToken, 'oracle', () => c.break());
    }
    try {
      const r = await c.execute(sql, params, { autoCommit: !readOnly });
      const rows = r.rows || [];
      const fields = (r.metaData || []).map((m) => m.name);
      return { success: true, rows, fields, rowCount: r.rowsAffected ?? rows.length };
    } finally { await c.close(); }
  } catch (err) {
    if (/ORA-01013|user requested cancel/i.test(err.message || '')) {
      return { success: false, error: 'Query cancelled', cancelled: true };
    }
    return { success: false, error: err.message };
  }
}

async function introspectOracle(conn) {
  let c;
  try {
    c = await oracleConnect(conn);
  } catch (err) { return { success: false, error: err.message }; }
  try {
    const q = (sql) => c.execute(sql).then((r) => r.rows || []);
    const schema = (conn.username || '').toUpperCase();
    // USER_* views = the connected user's own objects (permission-safe, single schema).
    const [tabs, views, columns, pks, fks, uniques, indexes, sequences] = await Promise.all([
      q(`SELECT table_name AS "name", num_rows AS "rowcount" FROM user_tables`),
      q(`SELECT view_name AS "name" FROM user_views`),
      q(`SELECT table_name AS "table", column_name AS "name", data_type AS "data_type", data_type AS "udt_name",
            CASE nullable WHEN 'Y' THEN 'YES' ELSE 'NO' END AS "is_nullable", data_default AS "column_default",
            char_length AS "char_max_length", data_precision AS "numeric_precision", data_scale AS "numeric_scale",
            column_id AS "ordinal"
          FROM user_tab_columns`),
      q(`SELECT cc.table_name AS "table", cc.column_name AS "column"
          FROM user_constraints uc JOIN user_cons_columns cc ON cc.constraint_name = uc.constraint_name
          WHERE uc.constraint_type = 'P'`),
      q(`SELECT uc.constraint_name AS "constraint", cc.table_name AS "table", cc.column_name AS "column", cc.position AS "ordinal",
            rcc.table_name AS "ref_table", rcc.column_name AS "ref_column", uc.delete_rule AS "on_delete"
          FROM user_constraints uc
          JOIN user_cons_columns cc ON cc.constraint_name = uc.constraint_name
          JOIN user_cons_columns rcc ON rcc.constraint_name = uc.r_constraint_name AND rcc.position = cc.position
          WHERE uc.constraint_type = 'R'`),
      q(`SELECT uc.constraint_name AS "constraint", cc.table_name AS "table", cc.column_name AS "column"
          FROM user_constraints uc JOIN user_cons_columns cc ON cc.constraint_name = uc.constraint_name
          WHERE uc.constraint_type = 'U'`),
      q(`SELECT i.table_name AS "table", i.index_name AS "name", ic.column_name AS "column", ic.column_position AS "ordinal",
            CASE i.uniqueness WHEN 'UNIQUE' THEN 1 ELSE 0 END AS "is_unique", 0 AS "is_primary"
          FROM user_indexes i JOIN user_ind_columns ic ON ic.index_name = i.index_name`),
      q(`SELECT sequence_name AS "name" FROM user_sequences`),
    ]);

    const tag = (rows, kind) => rows.map((r) => ({ ...r, schema, kind }));
    const mapped = mapCatalog({
      tables: [...tag(tabs, 'table'), ...tag(views, 'view')],
      columns: columns.map((r) => ({ ...r, schema })),
      pks: pks.map((r) => ({ ...r, schema })),
      fks: fks.map((r) => ({ ...r, schema, ref_schema: schema, on_update: null })),
      uniques: uniques.map((r) => ({ ...r, schema })),
      indexes: indexes.map((r) => ({ ...r, schema })),
      sequences: sequences.map((r) => ({ ...r, schema })),
    });
    return { success: true, engine: 'oracle', database: conn.database || schema, schemas: mapped.schemas, defaultSchema: schema, tables: mapped.tables, sequences: mapped.sequences, routines: [] };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    try { await c.close(); } catch { /* already closed */ }
  }
}

/* ================================================================
 * MongoDB — metadata only, via lazy-loaded `mongodb`. Collections become
 * tables; fields are inferred from a document sample (see introspectMongo.js).
 * LIVE PATH UNVERIFIED here (no Mongo server). DRIVER_MISSING when absent.
 * ================================================================ */
function mongoUrl(conn) {
  if (conn.connectString) return conn.connectString;
  const auth = conn.username ? `${encodeURIComponent(conn.username)}:${encodeURIComponent(conn.password || '')}@` : '';
  return `mongodb://${auth}${conn.host}:${conn.port || 27017}/${conn.database || ''}`;
}

async function testMongo(conn) {
  try {
    const { MongoClient } = await lazyLoadMongo();
    // Fail-fast: bound both server selection and the raw socket connect, so a
    // TEST against a dead host reports in ~5s instead of the driver's 30s default.
    const client = new MongoClient(mongoUrl(conn), {
      serverSelectionTimeoutMS: timeoutMs(conn, 5000),
      connectTimeoutMS: timeoutMs(conn, 8000),
    });
    await client.connect();
    await client.db(conn.database).command({ ping: 1 });
    await client.close();
    return { success: true };
  } catch (err) { return { success: false, error: err.message }; }
}

/**
 * MongoDB query execution. Mongo has no SQL, so the editor accepts a command
 * document or shell-style shorthand; see server/drivers/mongoQuery.js for why
 * neither path evaluates the input.
 */
async function execMongo(conn, text, readOnly = true) {
  try {
    const { parseMongoQuery, runMongoCommand, fieldsOf } = await import('./drivers/mongoQuery.js');
    const cmd = parseMongoQuery(text); // throws with a teaching message on bad input
    const { MongoClient } = await lazyLoadMongo();
    const client = new MongoClient(mongoUrl(conn), { serverSelectionTimeoutMS: timeoutMs(conn, 10000) });
    await client.connect();
    try {
      const { rows, affected } = await runMongoCommand(client.db(conn.database), cmd, readOnly);
      return { success: true, rows, fields: fieldsOf(rows), affected, rowCount: rows.length };
    } finally { await client.close(); }
  } catch (err) {
    const out = { success: false, error: err.message };
    if (err.code === 'READ_ONLY') out.diagnostics = { code: 'READ_ONLY' };
    return out;
  }
}

/**
 * Run one of the MongoDB "depth" operations — apply a validator, run a built
 * aggregation pipeline, or apply a nested-field update. The command documents
 * come from server/mongoTools.js (pure and unit-tested); this just supplies the
 * live connection, reusing the same mongoUrl/lazyLoad path as execMongo.
 */
export async function mongoOp(conn, req = {}) {
  if ((req.op === 'applyValidator' || req.op === 'update') && !writesAllowed()) {
    return readOnlyRefusal(req.op === 'update' ? 'This update' : 'Applying a validator');
  }
  const tools = await import('./mongoTools.js');
  const mod = await lazyLoadMongo();
  const { MongoClient } = mod;
  // Filters, stage specs and edit values arrive as Extended JSON. Without this
  // a filter {"_id":{"$oid":"…"}} is a nested object that matches nothing, and
  // a plain {"_id":"65f…"} is a string that never equals an ObjectId — so no
  // document in an ordinary collection could be selected at all.
  const ejson = (v) => (v === undefined || v === null || typeof v !== 'object'
    ? v
    : mod.BSON.EJSON.deserialize(v, { relaxed: true }));
  const client = new MongoClient(mongoUrl(conn), { serverSelectionTimeoutMS: timeoutMs(conn, 10000) });
  try {
    await client.connect();
    const db = client.db(conn.database);
    req = {
      ...req,
      filter: ejson(req.filter),
      stages: (req.stages || []).map((s) => ({ ...s, spec: ejson(s?.spec) })),
      edits: (req.edits || []).map((e) => ({ ...e, value: ejson(e?.value) })),
    };
    switch (req.op) {
      case 'applyValidator': {
        const validator = tools.buildJsonSchema(req.fields || [], { additionalProperties: req.additionalProperties !== false });
        // createCollection when it does not exist yet, else collMod.
        const exists = (await db.listCollections({ name: req.collection }).toArray()).length > 0;
        if (exists) await db.command(tools.collModValidator(req.collection, validator, { level: req.level }));
        else await db.createCollection(req.collection, { validator, validationAction: 'error' });
        return { success: true, validator };
      }
      case 'aggregate': {
        const pipeline = tools.cappedPipeline(req.stages || [], req.cap || 1000);
        const rows = await db.collection(req.collection).aggregate(pipeline).toArray();
        return { success: true, rows, pipeline };
      }
      case 'update': {
        const update = tools.buildUpdates(req.edits || []);
        if (!Object.keys(update).length) return { success: false, error: 'No field edits were supplied.' };
        const r = await db.collection(req.collection).updateOne(req.filter || {}, update);
        return { success: true, matched: r.matchedCount, modified: r.modifiedCount, update };
      }
      default:
        return { success: false, error: `Unknown Mongo operation "${req.op}".` };
    }
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    await client.close().catch(() => {});
  }
}

async function introspectMongo(conn) {
  try {
    const { MongoClient } = await lazyLoadMongo();
    const client = new MongoClient(mongoUrl(conn), { serverSelectionTimeoutMS: timeoutMs(conn, 10000) });
    await client.connect();
    try {
      const db = client.db(conn.database);
      const colls = await db.listCollections().toArray();
      const out = [];
      for (const ci of colls) {
        const coll = db.collection(ci.name);
        const samples = await coll.find({}).limit(25).toArray();
        let count = null;
        try { count = await coll.estimatedDocumentCount(); } catch { /* permission */ }
        // Indexes were not being read at all, so a collection with a unique
        // index looked identical to one with none in the tree and the ERD.
        let indexes = [];
        try { indexes = await coll.indexes(); } catch { /* permission, or a view */ }
        out.push({ name: ci.name, count, samples, indexes });
      }
      return { success: true, ...inferMongoSchema(out, conn.database || 'mongo') };
    } finally { await client.close(); }
  } catch (err) { return { success: false, error: err.message }; }
}
