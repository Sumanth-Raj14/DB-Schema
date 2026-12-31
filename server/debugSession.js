/**
 * debugSession.js — step through a SQL script one statement at a time.
 *
 * What this is NOT: a PL/pgSQL line stepper (that is plDebug.js, PostgreSQL only). Line-level debugging of a stored
 * procedure needs an engine-side debug protocol — `pldbgapi` on Postgres,
 * DBMS_DEBUG_JDWP on Oracle, the (now removed) T-SQL debugger on SQL Server —
 * each of which must be installed on the server and none of which is portable.
 * Claiming to have that would be a lie.
 *
 * What this IS, and what people reach for far more often: run a migration or a
 * data-fix script under a transaction, one statement at a time, look at the
 * database between steps, and roll the whole thing back if the third statement
 * does something you did not expect. Breakpoints, watches, step, run-to-end,
 * abort. Everything happens inside one transaction that is rolled back unless
 * you explicitly commit — so a debugging session cannot leave a mess behind.
 *
 * Server notices (RAISE NOTICE, PRINT, dbms_output) are captured per step,
 * because that is how procedure internals are actually debugged in practice.
 */
import { splitStatements } from '../src/utils/sqlInspect.js';
import { callerId, ownSession } from './sessionOwner.js';

const sessions = new Map();
let nextId = 1;

/** How long an abandoned session may hold a transaction open. */
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Prepare a debug session. Nothing runs yet.
 *
 * @param {object} conn        the connection definition
 * @param {string} sql         the script
 * @param {object} deps        { openTxnSession, txnExec, txnEnd }
 * @param {object} [opts]      { breakpoints: number[] }
 */
export async function startSession(conn, sql, deps, opts = {}) {
  const statements = splitStatements(String(sql ?? ''))
    // Filter on the MASKED text: a chunk that is only a comment still has
    // non-empty raw text, and stepping through a bare comment is nonsense.
    // Indexes are assigned after filtering so they stay contiguous.
    .filter((s) => s.masked.trim())
    .map((s, i) => ({
      index: i,
      sql: s.text.trim(),
      line: String(sql).slice(0, s.offset).split('\n').length,
    }));

  if (!statements.length) {
    const err = new Error('There is nothing to step through — the script is empty.');
    err.code = 'EMPTY_SCRIPT';
    throw err;
  }

  const txn = await deps.openTxnSession(conn);
  if (!txn?.success) {
    throw new Error(txn?.error || 'Could not open a transaction for the debug session.');
  }

  const id = String(nextId++);
  const session = {
    id,
    owner: callerId(),
    txnId: txn.sessionId,
    statements,
    cursor: 0,                                   // the NEXT statement to run
    breakpoints: new Set((opts.breakpoints || []).map(Number)),
    watches: [],
    history: [],
    state: 'ready',                              // ready | paused | finished | ended
    startedAt: Date.now(),
    touchedAt: Date.now(),
    deps,
  };
  sessions.set(id, session);
  return publicView(session);
}

export function getSession(id) {
  const s = ownSession(sessions.get(String(id)));
  if (!s) return null;
  s.touchedAt = Date.now();
  return s;
}

/** Everything the client needs, minus the internals it must not hold. */
function publicView(s) {
  return {
    success: true,
    id: s.id,
    state: s.state,
    cursor: s.cursor,
    total: s.statements.length,
    statements: s.statements.map((st) => ({
      index: st.index,
      line: st.line,
      // The full text can be huge (a seed script); the client shows a preview
      // and already has the script itself.
      preview: st.sql.length > 160 ? `${st.sql.slice(0, 160)}…` : st.sql,
      breakpoint: s.breakpoints.has(st.index),
    })),
    watches: s.watches,
    history: s.history,
    next: s.cursor < s.statements.length ? s.statements[s.cursor].index : null,
  };
}

/** Run the next statement. */
export async function step(id) {
  const s = getSession(id);
  if (!s) return { success: false, error: 'That debug session has ended.' };
  if (s.state === 'ended') return { success: false, error: 'That debug session has ended.' };
  if (s.cursor >= s.statements.length) {
    s.state = 'finished';
    return { ...publicView(s), done: true };
  }

  const stmt = s.statements[s.cursor];
  const started = Date.now();
  const r = await s.deps.txnExec(s.txnId, stmt.sql);

  const entry = {
    index: stmt.index,
    line: stmt.line,
    sql: stmt.sql.length > 300 ? `${stmt.sql.slice(0, 300)}…` : stmt.sql,
    ms: Date.now() - started,
    success: !!r?.success,
    error: r?.success ? null : (r?.error || 'The statement failed.'),
    rowCount: r?.rows?.length ?? r?.rowCount ?? r?.affected ?? null,
    rows: r?.success ? (r.rows || []).slice(0, 50) : [],
    fields: r?.fields || [],
    notices: r?.notices || [],
  };
  s.history.push(entry);

  // A failed statement stops the run. Continuing would execute the rest
  // against a half-applied state, which is how a debugging session turns into
  // an incident.
  if (!entry.success) {
    s.state = 'paused';
    return { ...publicView(s), lastStep: entry, failed: true };
  }

  s.cursor++;
  s.state = s.cursor >= s.statements.length ? 'finished' : 'paused';

  // Watches are re-evaluated after every step: that is the point of a watch.
  await refreshWatches(s);

  return { ...publicView(s), lastStep: entry, done: s.state === 'finished' };
}

/** Run until a breakpoint, a failure, or the end. */
export async function run(id, maxSteps = 1000) {
  const s = getSession(id);
  if (!s) return { success: false, error: 'That debug session has ended.' };

  let steps = 0;
  while (s.cursor < s.statements.length && steps < maxSteps) {
    const r = await step(id);
    steps++;
    if (r.failed) return { ...r, stoppedBecause: 'error' };
    // Stop BEFORE the statement carrying the breakpoint, so the user can look
    // at the state that statement is about to change.
    if (s.cursor < s.statements.length && s.breakpoints.has(s.statements[s.cursor].index)) {
      return { ...publicView(s), stoppedBecause: 'breakpoint', lastStep: r.lastStep };
    }
  }
  return { ...publicView(s), stoppedBecause: s.cursor >= s.statements.length ? 'end' : 'limit' };
}

export function setBreakpoint(id, index, on = true) {
  const s = getSession(id);
  if (!s) return { success: false, error: 'That debug session has ended.' };
  const i = Number(index);
  if (on) s.breakpoints.add(i); else s.breakpoints.delete(i);
  return publicView(s);
}

/**
 * A watch is a read-only expression re-run after every step.
 * Rejected if it is not a SELECT: a watch that changes data would make the
 * debugger itself the cause of the bug.
 */
export function addWatch(id, expression) {
  const s = getSession(id);
  if (!s) return { success: false, error: 'That debug session has ended.' };
  const expr = String(expression ?? '').trim();
  if (!expr) return { success: false, error: 'A watch needs an expression.' };
  if (!/^\s*(select|with)\b/i.test(expr)) {
    return {
      success: false,
      error: 'A watch has to be a SELECT — anything else would change the data you are inspecting.',
    };
  }
  s.watches.push({ id: s.watches.length + 1, expression: expr, value: null, error: null });
  return publicView(s);
}

export function removeWatch(id, watchId) {
  const s = getSession(id);
  if (!s) return { success: false, error: 'That debug session has ended.' };
  s.watches = s.watches.filter((w) => w.id !== Number(watchId));
  return publicView(s);
}

async function refreshWatches(s) {
  for (const w of s.watches) {
    try {
      const r = await s.deps.txnExec(s.txnId, w.expression);
      if (r?.success) {
        const rows = r.rows || [];
        // One row, one column is the common case ("SELECT count(*) …") and
        // reads best as a scalar rather than a table.
        if (rows.length === 1 && Object.keys(rows[0]).length === 1) {
          w.value = Object.values(rows[0])[0];
        } else {
          w.value = rows.slice(0, 10);
        }
        w.error = null;
      } else {
        w.value = null;
        w.error = r?.error || 'The watch failed.';
      }
    } catch (err) {
      w.value = null;
      w.error = err.message;
    }
  }
}

/**
 * End the session.
 *
 * Default is rollback. A debugger that commits by default would make "let me
 * see what this does" a destructive act.
 */
export async function endSession(id, action = 'rollback') {
  const s = ownSession(sessions.get(String(id)));
  if (!s) return { success: false, error: 'That debug session has already ended.' };
  let result;
  try {
    result = await s.deps.txnEnd(s.txnId, action === 'commit' ? 'commit' : 'rollback');
  } catch (err) {
    result = { success: false, error: err.message };
  }
  s.state = 'ended';
  sessions.delete(String(id));
  return {
    success: result?.success !== false,
    action: action === 'commit' ? 'committed' : 'rolled back',
    statementsRun: s.cursor,
    error: result?.success === false ? result.error : undefined,
  };
}

/**
 * Roll back and forget any session left open too long.
 *
 * An abandoned debug session holds a transaction, and an open transaction holds
 * locks — on Postgres it also blocks vacuum. Nobody remembers to close a tab.
 */
export async function reapIdle(now = Date.now(), timeout = IDLE_TIMEOUT_MS) {
  const reaped = [];
  for (const [id, s] of [...sessions]) {
    if (now - s.touchedAt < timeout) continue;
    reaped.push(id);
    try { await s.deps.txnEnd(s.txnId, 'rollback'); } catch { /* the connection may already be gone */ }
    sessions.delete(id);
  }
  return reaped;
}

export function listSessions() {
  return [...sessions.values()].filter(ownSession).map((s) => ({
    id: s.id,
    state: s.state,
    cursor: s.cursor,
    total: s.statements.length,
    ageMs: Date.now() - s.startedAt,
  }));
}

/** Test seam: drop every session without touching a database. */
export function _reset() {
  sessions.clear();
  nextId = 1;
}
