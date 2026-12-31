import { Router } from 'express';
import { getDb } from '../db.js';
import { decryptConnSecrets } from '../crypto.js';
import { openTxnSession, txnExec, txnEnd } from '../drivers.js';
import { writesAllowed } from '../writeGate.js';
import {
  startSession, step, run, setBreakpoint, addWatch, removeWatch,
  endSession, getSession, listSessions, reapIdle,
} from '../debugSession.js';
import {
  describeRoutine, startRoutine, moveRoutine, setRoutineBreakpoint, stopRoutine, reapIdleRoutines,
} from '../plDebug.js';

// Script debugger: step through a script inside a transaction that is rolled
// back unless the user explicitly commits (server/debugSession.js). The /routine
// routes step inside one PostgreSQL function, line by line (server/plDebug.js).
const router = Router();

// With writes off the debug session is READ ONLY: stepping through reads works,
// and the database itself refuses a write, so "commit" can change nothing.
const deps = {
  openTxnSession: (conn) => openTxnSession(conn, { readOnly: !writesAllowed() }),
  txnExec,
  txnEnd,
};

function connectionFor(id) {
  const row = getDb().prepare('SELECT * FROM connections WHERE id = ?').get(id);
  if (!row) return null;
  decryptConnSecrets(row);
  return row;
}

// An abandoned session holds a transaction open, which holds locks. Sweep on a
// timer rather than only on request, because the request may never come.
const sweeper = setInterval(() => {
  reapIdle().catch(() => {});
  reapIdleRoutines().catch(() => {});
}, 60_000);
if (typeof sweeper.unref === 'function') sweeper.unref();

const routineConnection = (body) => {
  const conn = connectionFor(Number(body?.connectionId));
  return conn && { ...conn, database: body.database || conn.database };
};
const GONE = { success: false, error: 'That connection no longer exists.' };

// A function that is running when the browser goes away would hold its locks for as
// long as it runs, so a request that is dropped before its answer ends the session.
function dropped(res) {
  const controller = new AbortController();
  res.on('close', () => { if (!res.writableEnded) controller.abort(); });
  return controller.signal;
}

router.post('/routine/info', async (req, res) => {
  const conn = routineConnection(req.body);
  if (!conn) return res.status(404).json(GONE);
  res.json(await describeRoutine(conn, req.body));
});

router.post('/routine/start', async (req, res) => {
  const signal = dropped(res);
  const conn = routineConnection(req.body);
  if (!conn) return res.status(404).json(GONE);
  res.json(await startRoutine(conn, req.body, signal));
});

router.post('/routine/:id/step', async (req, res) => {
  res.json(await moveRoutine(req.params.id, req.body?.how, dropped(res)));
});

router.post('/routine/:id/breakpoint', async (req, res) => {
  const { func, line, on } = req.body || {};
  res.json(await setRoutineBreakpoint(req.params.id, func, line, on !== false));
});

router.post('/routine/:id/stop', async (req, res) => {
  res.json(await stopRoutine(req.params.id));
});

router.post('/start', async (req, res) => {
  const { connectionId, sql, breakpoints, database } = req.body || {};
  const conn = connectionFor(Number(connectionId));
  if (!conn) return res.status(404).json({ success: false, error: 'That connection no longer exists.' });
  try {
    const view = await startSession(
      { ...conn, database: database || conn.database },
      sql,
      deps,
      { breakpoints },
    );
    res.json(view);
  } catch (err) {
    res.status(400).json({ success: false, error: err.message, code: err.code });
  }
});

router.post('/:id/step', async (req, res) => {
  res.json(await step(req.params.id));
});

router.post('/:id/run', async (req, res) => {
  res.json(await run(req.params.id));
});

router.post('/:id/breakpoint', (req, res) => {
  const { index, on } = req.body || {};
  res.json(setBreakpoint(req.params.id, index, on !== false));
});

router.post('/:id/watch', (req, res) => {
  res.json(addWatch(req.params.id, req.body?.expression));
});

router.delete('/:id/watch/:watchId', (req, res) => {
  res.json(removeWatch(req.params.id, req.params.watchId));
});

router.get('/:id', (req, res) => {
  const s = getSession(req.params.id);
  if (!s) return res.status(404).json({ success: false, error: 'That debug session has ended.' });
  // Re-use step()'s view without running anything: step with no advance is not
  // a thing, so expose the shape via a zero-width call.
  res.json({ success: true, id: s.id, state: s.state, cursor: s.cursor, total: s.statements.length });
});

router.post('/:id/end', async (req, res) => {
  res.json(await endSession(req.params.id, req.body?.action));
});

router.get('/', (_req, res) => {
  res.json({ success: true, sessions: listSessions() });
});

export default router;
