/**
 * writeGate.js — the ONE switch that decides whether the server may change a
 * user's database.
 *
 * The product promise is "read-only unless the server is started with
 * ALLOW_DB_WRITES=1". It used to be kept route by route, and a route that
 * forgot the check simply wrote. The check now lives at the driver layer —
 * executeQuery, executeTransaction, openTxnSession, mongoOp, redisTypeOp all
 * consult this module — so a route cannot forget it: there is no other way to
 * reach a user database.
 *
 * Out of scope on purpose: the app's own store (server/db.js) and the learning
 * sandboxes (/api/learn, /api/sandbox, /api/practice), which use their own
 * SQLite handles and never touch a user's database.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { splitStatements } from '../src/utils/sqlInspect.js';

// The read-only statement check lives in src/ so browser code (the report
// scripts) runs the very same decision; re-exported for existing callers.
export { readOnlyStatement, readOnlyPragma, READ_ONLY_PRAGMAS } from '../src/utils/readOnlySql.js';

// Set around a viewer's request: read-only, however the server was started.
const readingOnly = new AsyncLocalStorage();
export const asReadOnly = (fn) => readingOnly.run(true, fn);

/** May the request at hand change user databases? Read at call time, not import time. */
export function writesAllowed(env = process.env) {
  return env.ALLOW_DB_WRITES === '1' && !readingOnly.getStore();
}

/** The refusal every write path returns, so the UI can recognise it by code. */
export function readOnlyRefusal(what = 'This') {
  return {
    success: false,
    code: 'READ_ONLY',
    error: `${what} changes the database, and this server is read-only. Start it with ALLOW_DB_WRITES=1 to allow changes.`,
  };
}

/** Statements that end or reshape a transaction or session. */
const SESSION_VERBS = new Set(['BEGIN', 'START', 'COMMIT', 'ROLLBACK', 'END', 'ABORT', 'SAVEPOINT', 'RELEASE',
  'PREPARE', 'DISCARD', 'RESET', 'SET', 'USE', 'GRANT', 'REVOKE', 'LOCK',
  // PRAGMA sets SQLite session state (query_only, journal_mode), so it belongs
  // here and not on the read list.
  'PRAGMA']);

/**
 * In a read-only context, may this single statement run? Transaction control
 * and session-setting statements are refused: they are how a read-only
 * transaction or session would stop being read-only. `SET TRANSACTION …` is the
 * one exception, used by the export to choose an isolation level inside its own
 * READ ONLY transaction — and it cannot turn that transaction writable, because
 * the access mode is refused explicitly.
 */
export function sessionSafe(sql) {
  const statements = splitStatements(String(sql ?? '')).filter((s) => s.masked.trim());
  for (const st of statements) {
    const m = st.masked.trim();
    const verb = (m.match(/^[A-Za-z]+/) || [''])[0].toUpperCase();
    if (!SESSION_VERBS.has(verb)) continue;
    if (verb === 'SET' && /^SET\s+TRANSACTION\s+ISOLATION\s+LEVEL\s+[A-Z ]+$/i.test(m) && !/\bREAD\s+WRITE\b/i.test(m)) continue;
    return { ok: false, reason: `${verb} is not allowed while the server is read-only.` };
  }
  return { ok: true };
}
/** How many statements a script contains (comments and string literals ignored). */
export function statementCount(sql) {
  return splitStatements(String(sql ?? '')).filter((s) => s.masked.trim()).length;
}
