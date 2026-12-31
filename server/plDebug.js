/**
 * plDebug.js — step line by line through a PostgreSQL PL/pgSQL function or procedure.
 *
 * The server's pldbgapi debugger needs two connections: the TARGET runs the call and
 * stops inside it, the PROXY attaches to it and says "step" or "continue". The function
 * really runs, so the target holds it in a transaction that is rolled back unless the
 * user chose to keep the changes.
 *
 * Nothing may be left holding a lock. A session that is stopped, abandoned or failed has
 * its target backend terminated AND both sockets dropped: terminating alone does not wake
 * a backend paused in the debugger on Windows (it waits in select()), and dropping the
 * socket alone does not stop one that is busy running a statement.
 */
import { openDebugClient } from './drivers.js';
import { callerId, ownSession } from './sessionOwner.js';
import { canDebugRoutines } from '../src/utils/routineDebug.js';

const sessions = new Map();
let nextId = 1;

/** How long a paused function may sit (holding its locks) before it is rolled back. */
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
/** How long the call may take to reach its first line. */
const ATTACH_TIMEOUT_MS = 20_000;
const MOVES = { into: 'pldbg_step_into', over: 'pldbg_step_over', continue: 'pldbg_continue' };

const HOWTO = 'To enable stepping: install the pldebugger package on the database server, add '
  + 'plugin_debugger to shared_preload_libraries in postgresql.conf, restart the server, '
  + 'and run CREATE EXTENSION pldbgapi; in this database.';
const ENDED = { success: false, code: 'ENDED', error: 'That debug session has ended.' };

const fail = (error, code) => Object.assign(new Error(error), { code });
const ident = (s) => `"${String(s).replace(/"/g, '""')}"`;
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });
const aborted = (signal) => new Promise((resolve) => {
  if (signal?.aborted) resolve({ aborted: true });
  else signal?.addEventListener('abort', () => resolve({ aborted: true }), { once: true });
});

async function connect(conn) {
  if (!canDebugRoutines(conn.type)) throw fail('Stepping through a function is available for PostgreSQL only.', 'UNSUPPORTED');
  const c = await openDebugClient(conn);
  if (!c.success) throw fail(c.error, c.code);
  return c;
}

/** The schema pldbgapi was installed in, quoted, to qualify its functions with. */
async function extensionSchema(client) {
  const r = await client.query(`SELECT quote_ident(n.nspname) AS s FROM pg_extension e
    JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pldbgapi'`);
  if (!r.rows.length) throw fail(`This database does not have the function debugger. ${HOWTO}`, 'NO_DEBUGGER');
  return r.rows[0].s;
}

/** Every overload of schema.name, with why it cannot be stepped through, if it cannot. */
async function overloads(client, schema, name) {
  const { rows } = await client.query(`SELECT p.oid, p.prokind, l.lanname, p.prosrc,
      p.prorettype IN ('pg_catalog.trigger'::regtype, 'pg_catalog.event_trigger'::regtype) AS is_trigger,
      pg_get_function_arguments(p.oid) AS signature, p.pronargs, p.pronargdefaults,
      p.proargmodes::text[] AS modes,
      ARRAY(SELECT quote_ident(a.n) FROM unnest(p.proargnames) WITH ORDINALITY a(n, i) ORDER BY a.i) AS names
    FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
    WHERE s.nspname = $1 AND p.proname = $2 ORDER BY p.oid`, [schema, name]);
  if (!rows.length) throw fail('That function no longer exists. Refresh the schema.', 'NOT_FOUND');
  return rows.map((r) => {
    const kind = r.prokind === 'p' ? 'procedure' : 'function';
    // What a caller writes: the input parameters, and for a procedure a place for OUT ones too.
    const passed = (r.modes || Array(r.pronargs).fill('i'))
      .map((mode, i) => ({ mode, name: r.names?.[i] }))
      .filter((a) => (kind === 'procedure' ? a.mode !== 't' : ['i', 'b', 'v'].includes(a.mode)));
    return {
      oid: r.oid,
      kind,
      signature: r.signature,
      // Parameters with a default are left out; add them to override.
      template: passed.slice(0, passed.length - r.pronargdefaults)
        .map((a) => (a.name && a.name !== '""' ? `${a.name} => NULL` : 'NULL')).join(', '),
      source: r.prosrc,
      plpgsql: r.lanname === 'plpgsql',
      reason: r.lanname !== 'plpgsql' ? `Only PL/pgSQL can be stepped through; this is written in ${r.lanname}.`
        : r.is_trigger ? 'A trigger function cannot be called directly, so it cannot be started here.' : null,
    };
  });
}

/** What can be stepped through under this name. Runs nothing. */
export async function describeRoutine(conn, { schema, name }) {
  let c;
  try {
    c = await connect(conn);
    await extensionSchema(c.client);
    return { success: true, candidates: await overloads(c.client, schema, name) };
  } catch (err) {
    return { success: false, error: err.message, code: err.code };
  } finally {
    await c?.close();
  }
}

/**
 * Drop both connections and forget the session. With the call still unfinished, its
 * backend is terminated first and waited for, so the locks are gone when this returns.
 */
async function teardown(s) {
  if (s.closed) return s.closing;
  s.closed = true;
  sessions.delete(s.id);
  s.closing = (async () => {
    const { pid } = s;
    let control = null;
    if (s.running && pid) {
      control = await openDebugClient(s.conn).catch(() => null);
      await control?.client?.query('SELECT pg_terminate_backend($1)', [pid]).catch(() => {});
    }
    // Target first: a proxy waiting for a next stop only returns once the target is gone.
    await s.target?.close();
    await s.proxy?.close();
    if (control?.success) {
      for (let i = 0; i < 100; i++) {
        const r = await control.client.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [pid]).catch(() => null);
        if (!r?.rows.length) break;
        await sleep(30);
      }
      await control.close();
    }
  })();
  return s.closing;
}

/** Where the function is stopped: the stack, the source of the innermost frame, its variables. */
async function pausedView(s) {
  const q = (sql, ...args) => s.proxy.client.query(sql, [s.dbg, ...args]).then((r) => r.rows);
  const stack = await q(`SELECT level, targetname AS name, func, linenumber AS line, args
    FROM ${s.ext}.pldbg_get_stack($1) ORDER BY level`);
  const top = stack[0];
  if (!s.sources.has(top.func)) {
    const [r] = await q(`SELECT ${s.ext}.pldbg_get_source($1, $2) AS src`, top.func);
    s.sources.set(top.func, r.src);
  }
  const variables = await q(`SELECT name, CASE varclass WHEN 'A' THEN 'argument' ELSE 'local' END AS kind,
    format_type(dtype, NULL) AS type, value FROM ${s.ext}.pldbg_get_variables($1)`);
  return {
    success: true,
    id: s.id,
    state: 'paused',
    func: top.func,
    line: top.line,
    source: s.sources.get(top.func),
    stack,
    variables,
    breakpoints: [...s.breakpoints].map((k) => { const [func, line] = k.split(':').map(Number); return { func, line }; }),
    notices: s.notices,
  };
}

/** The call returned or raised: commit only a clean run the user asked to keep. */
async function finish(s, outcome) {
  sessions.delete(s.id); // from here a Stop finds nothing: it must not report a commit as undone
  let error = outcome.error?.message || null;
  if (s.inTransaction) {
    const word = s.keep && !error ? 'COMMIT' : 'ROLLBACK';
    try { await s.target.client.query(word); } catch (e) { error ||= e.message; }
  }
  if (outcome.error?.code === '2D000' && !s.keep) {
    error += ' This procedure commits or rolls back inside itself, so it cannot be run and undone. Choose to keep the changes to step through it.';
  }
  await teardown(s);
  return {
    success: true,
    id: s.id,
    state: 'finished',
    kept: s.keep && !error,
    // Without an outer transaction, what a procedure committed before failing stays.
    partial: !s.inTransaction && !!error,
    error,
    rows: (outcome.result?.rows || []).slice(0, 50),
    fields: (outcome.result?.fields || []).map((f) => f.name),
    notices: s.notices,
  };
}

const stoppedView = (s) => ({
  success: true, id: s.id, state: 'stopped', kept: false, partial: !s.inTransaction, notices: s.notices,
});

/**
 * Call the routine and stop at its first statement.
 *
 * @param {object} conn  the connection definition
 * @param {object} req   { schema, name, oid, args, keep }: `args` is the SQL between the parentheses
 * @param {AbortSignal} [signal]  aborted when whoever asked has gone away
 */
export async function startRoutine(conn, { schema, name, oid, args = '', keep = false }, signal) {
  const s = {
    id: String(nextId++), owner: callerId(), conn, keep: keep === true, notices: [], breakpoints: new Set(),
    sources: new Map(), busy: true, closed: false, running: false, inTransaction: false, touchedAt: Date.now(),
  };
  sessions.set(s.id, s);
  try {
    s.target = await connect(conn);
    s.proxy = await connect(conn);
    const T = s.target.client;
    const P = s.proxy.client;
    s.ext = await extensionSchema(T);
    // Asked of the server: behind a pooler the driver's own process id is made up.
    s.pid = (await T.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
    const all = await overloads(T, schema, name);
    const routine = all.find((r) => r.oid === Number(oid)) || (all.length === 1 ? all[0] : null);
    if (!routine) throw fail('Choose which overload to step through.', 'NOT_FOUND');
    if (routine.reason) throw fail(routine.reason, 'UNSUPPORTED');

    // A paused function is a running statement: no server timeout may cut it off.
    for (const client of [T, P]) {
      await client.query(`SELECT set_config(name, '0', false) FROM pg_settings
        WHERE name IN ('statement_timeout', 'idle_session_timeout')`);
    }
    await T.query('SET client_min_messages = notice'); // the debugger announces itself in a notice
    let announce;
    const port = new Promise((resolve) => { announce = resolve; });
    T.on('notice', (n) => {
      const m = /^PLDBGBREAK:(\d+)/.exec(n.message);
      if (m) announce({ port: Number(m[1]) });
      else if (s.notices.length < 200) s.notices.push(`${n.severity}: ${n.message}`);
    });
    // The arguments may resolve to another overload, so each one that can stop is armed.
    for (const r of [routine, ...all.filter((x) => x !== routine && x.plpgsql)]) {
      try { await T.query(`SELECT ${s.ext}.pldbg_oid_debug($1)`, [r.oid]); } catch (e) {
        if (r === routine) throw e;
      }
    }
    // A procedure that keeps its changes runs bare, so that it may COMMIT inside itself.
    s.inTransaction = !(s.keep && routine.kind === 'procedure');
    if (s.inTransaction) await T.query('BEGIN');

    const target = `${ident(schema)}.${ident(name)}(${String(args)})`;
    s.running = true;
    // The extended protocol takes one statement only, so the arguments cannot add another.
    s.call = T.query({ text: routine.kind === 'procedure' ? `CALL ${target}` : `SELECT * FROM ${target}`, queryMode: 'extended' })
      .then((result) => ({ result }), (error) => ({ error }))
      .finally(() => { s.running = false; });

    const gone = aborted(signal);
    const late = sleep(ATTACH_TIMEOUT_MS).then(() => ({ late: true }));
    const first = await Promise.race([port, s.call, late, gone]);
    if (first.result) {
      // It ran to the end without stopping.
      const view = await finish(s, first);
      return { ...view, error: `The debugger did not stop inside the function. ${HOWTO}` };
    }
    if (first.error) throw first.error;
    if (!first.port) throw fail(`The debugger did not answer. ${HOWTO}`, 'NO_DEBUGGER');

    s.dbg = (await P.query(`SELECT ${s.ext}.pldbg_attach_to_port($1) AS s`, [first.port])).rows[0].s;
    const stop = await Promise.race([
      P.query(`SELECT * FROM ${s.ext}.pldbg_wait_for_breakpoint($1)`, [s.dbg]).then(() => ({ stopped: true })),
      s.call, late, gone,
    ]);
    if (!stop.stopped) throw stop.error || fail(`The debugger did not answer. ${HOWTO}`, 'NO_DEBUGGER');
    return await pausedView(s);
  } catch (err) {
    await teardown(s);
    return { success: false, error: err.message, code: err.code };
  } finally {
    s.busy = false;
    s.touchedAt = Date.now();
  }
}

/** Step into, step over, or continue. Resolves at the next stop, or when the call ends. */
export async function moveRoutine(id, how, signal) {
  const s = ownSession(sessions.get(String(id)));
  if (!s) return ENDED;
  if (!Object.hasOwn(MOVES, how)) return { success: false, error: 'Unknown step.' };
  if (s.busy) return { success: false, code: 'BUSY', error: 'The function is still running. Wait for it to stop, or press Stop.' };
  s.busy = true;
  try {
    const step = s.proxy.client.query(`SELECT * FROM ${s.ext}.${MOVES[how]}($1)`, [s.dbg])
      .then(() => ({ stopped: true }), (lost) => ({ lost }));
    let first = await Promise.race([step, s.call, aborted(signal)]);
    if (s.closed) { await s.closing; return stoppedView(s); }
    // The proxy can notice a dead target just before the call itself reports why.
    if (first.lost) first = await Promise.race([s.call, sleep(1000).then(() => first)]);
    if (first.stopped) return await pausedView(s);
    if (first.result || first.error) return await finish(s, first);
    await teardown(s);
    return first.lost ? { success: false, error: `The debug session was lost: ${first.lost.message}` } : stoppedView(s);
  } catch (err) {
    const wasStopped = s.closed;
    await teardown(s);
    return wasStopped ? stoppedView(s) : { success: false, error: `The debug session was lost: ${err.message}` };
  } finally {
    s.busy = false;
    s.touchedAt = Date.now();
  }
}

export async function setRoutineBreakpoint(id, func, line, on = true) {
  const s = ownSession(sessions.get(String(id)));
  if (!s) return ENDED;
  if (s.busy) return { success: false, code: 'BUSY', error: 'The function is still running. Wait for it to stop, or press Stop.' };
  s.busy = true;
  try {
    const fn = on ? 'pldbg_set_breakpoint' : 'pldbg_drop_breakpoint';
    await s.proxy.client.query(`SELECT ${s.ext}.${fn}($1, $2, $3)`, [s.dbg, Number(func), Number(line)]);
    const key = `${Number(func)}:${Number(line)}`;
    if (on) s.breakpoints.add(key); else s.breakpoints.delete(key);
    return await pausedView(s);
  } catch (err) {
    await teardown(s);
    return { success: false, error: `The debug session was lost: ${err.message}` };
  } finally {
    s.busy = false;
    s.touchedAt = Date.now();
  }
}

/** Give up, whether the function is paused or running. Always rolls back. */
export async function stopRoutine(id) {
  const s = ownSession(sessions.get(String(id)));
  if (!s) return ENDED;
  await teardown(s);
  return stoppedView(s);
}

/** Roll back paused sessions nobody has touched. A running one is watched by its own request. */
export async function reapIdleRoutines(now = Date.now(), timeout = IDLE_TIMEOUT_MS) {
  const reaped = [];
  for (const [id, s] of [...sessions]) {
    if (s.busy || now - s.touchedAt < timeout) continue;
    reaped.push(id);
    await teardown(s).catch(() => {});
  }
  return reaped;
}
