/**
 * liveTools.js — tools that stay open on one saved connection.
 *
 * Mounted under /api/connections, so what auth.js says about changing a
 * connection (administrators only, once sign-in is on) applies to every POST
 * and PUT here without a check of its own.
 */
import { Router } from 'express';
import { getDb } from '../db.js';
import { decryptConnSecrets } from '../crypto.js';
import { resolveKind, withConn, resolveAuth } from '../drivers.js';
import { writesAllowed, readOnlyRefusal } from '../writeGate.js';
import { programFor, isLocalRequest, consoleCommand, startConsole, typeInto, CONSOLE_LIMITS } from '../cliConsole.js';
import { watchRedis } from '../drivers/nosql.js';
import { authEnabled, canAdmin } from '../auth.js';
import { recordAudit } from '../audit.js';
import { liveStream } from '../liveStream.js';

const router = Router();

const MINUTE = 60_000;
export const WATCH_LIMITS = { idleMs: 10 * MINUTE, maxMs: 30 * MINUTE, most: 4 };
let watching = 0;
let consoles = 0;

const load = (id) => {
  const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(id);
  if (conn) decryptConnSecrets(conn);
  return conn;
};
const mayChange = (req) => !authEnabled() || canAdmin(req.user?.role);
const fail = (res, status, error, code) => res.status(status).json({ success: false, error, ...(code && { code }) });

// What to offer on screen for this connection, to the person asking.
router.get('/:id/tools', (req, res) => {
  const conn = load(req.params.id);
  if (!conn) return fail(res, 404, 'Connection not found');
  const program = programFor(conn);
  res.json({
    success: true,
    redisWatch: mayChange(req) && resolveKind(conn.type) === 'redis',
    console: program && isLocalRequest(req) ? { program, allowed: !!conn.console_allowed, writes: writesAllowed() } : null,
  });
});

const NOT_LOCAL = 'The command-line console runs only when the app runs on your own computer, not in web or network mode.';
/** The connection, or null after saying why this request gets no console. */
function consoleConn(req, res) {
  if (!isLocalRequest(req)) return void fail(res, 403, NOT_LOCAL, 'NOT_LOCAL');
  const conn = load(req.params.id);
  if (!conn) return void fail(res, 404, 'Connection not found');
  if (!programFor(conn)) return void fail(res, 400, 'There is a command-line console for PostgreSQL, MySQL and SQL Server connections.');
  return conn;
}

router.put('/:id/console-allow', (req, res) => {
  const conn = consoleConn(req, res);
  if (!conn) return;
  const allow = req.body?.allow === true;
  if (allow && !writesAllowed()) return res.status(403).json(readOnlyRefusal('The console'));
  getDb().prepare('UPDATE connections SET console_allowed=? WHERE id=?').run(allow ? 1 : 0, conn.id);
  res.json({ success: true, allowed: allow });
});

/** As above, and both the app and the connection allow writing. */
function writingConsole(req, res) {
  const conn = consoleConn(req, res);
  if (!conn) return;
  if (!writesAllowed()) return void res.status(403).json(readOnlyRefusal('The console'));
  if (!conn.console_allowed) return void fail(res, 403, 'The command-line console is not allowed for this connection.', 'NOT_ALLOWED');
  return conn;
}

// The program's output, one JSON event per line, until it exits or the request is closed.
router.post('/:id/console', async (req, res) => {
  const conn = writingConsole(req, res);
  if (!conn) return;
  if (consoles >= CONSOLE_LIMITS.most) return fail(res, 429, 'Too many consoles are open. Close one and try again.');
  consoles += 1;
  recordAudit({ action: `CONSOLE ${programFor(conn)} on connection ${conn.id}`, status: 200 });
  const stream = liveStream(req, res, CONSOLE_LIMITS);
  try {
    // Inside withConn, so an SSH tunnel or proxy stays open as long as the program runs.
    const failed = await withConn(conn, async (c) => {
      const { password } = await resolveAuth(c);
      startConsole(conn.id, consoleCommand(c, typeof password === 'function' ? password() : password), stream);
      await stream.stopped;
    });
    stream.end(failed?.success === false ? { type: 'error', error: failed.error } : undefined);
  } catch (err) {
    stream.end({ type: 'error', error: err.message });
  } finally {
    consoles -= 1;
  }
});

router.post('/:id/console/:session/input', (req, res) => {
  const conn = writingConsole(req, res);
  if (!conn) return;
  const { text } = req.body || {};
  if (typeof text !== 'string' || text.length > 100_000) return fail(res, 400, 'text is required, up to 100,000 characters');
  if (!typeInto(conn.id, req.params.session, text)) return fail(res, 404, 'That console is no longer running.');
  res.json({ success: true });
});

// { mode: 'channels' | 'commands', pattern } → one JSON event per line until the request is closed.
router.post('/:id/redis-watch', async (req, res) => {
  const conn = load(req.params.id);
  if (!conn) return fail(res, 404, 'Connection not found');
  if (resolveKind(conn.type) !== 'redis') return fail(res, 400, 'This operation is for Redis connections.');
  const mode = req.body?.mode === 'commands' ? 'commands' : 'channels';
  if (watching >= WATCH_LIMITS.most) return fail(res, 429, 'Too many watches are running. Stop one and try again.');
  watching += 1;
  // A watch stays open, so it is recorded when it starts rather than when it ends.
  recordAudit({ actor: req.user?.username, action: `WATCH redis ${mode} on connection ${conn.id}`, status: 200 });
  const stream = liveStream(req, res, WATCH_LIMITS);
  try {
    const failed = await withConn(conn, (c) => watchRedis(c, { mode, pattern: req.body?.pattern }, stream.send, stream.stopped));
    stream.end(failed?.success === false ? { type: 'error', error: failed.error } : undefined);
  } catch (err) {
    stream.end({ type: 'error', error: err.message });
  } finally {
    watching -= 1;
  }
});

export default router;
