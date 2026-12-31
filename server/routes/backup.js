import express, { Router } from 'express';
import { execFile, spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { getDb } from '../db.js';
import { resolveKind, executeQuery, openTxnSession, txnExec, txnEnd, withConn, resolveAuth } from '../drivers.js';
import { dumpCommand, olderDumpTool } from '../cliConsole.js';
import { resolveConnEnv } from '../connEnv.js';
import { decryptConnSecrets } from '../crypto.js';
import { saveDump, listDumps, readDump, deleteDump, MAX_DUMP_BYTES } from '../dumpStore.js';

// Native backup via the database vendor's own dump tool (pg_dump / mysqldump).
// These produce a full-fidelity dump but need the program on the server computer.
// When it isn't there, the app's portable in-JS SQL backup (sqlDumpExport.js) is
// the substitute.
const router = Router();

function loadConnection(id) {
  const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(id);
  if (conn) decryptConnSecrets(conn);
  return conn;
}

// What `tool --version` prints; null when the program is not there.
const toolVersion = (command, env) => new Promise((resolve) => {
  execFile(command, ['--version'], { env, windowsHide: true, timeout: 10_000 },
    (err, stdout) => resolve(err?.code === 'ENOENT' ? null : String(stdout)));
});

/**
 * Run the dump program into `file`. Secrets go through the environment (PGPASSWORD / MYSQL_PWD),
 * never argv, and the arguments are a list with no shell. Resolves to what went wrong, or null.
 * The dump is written to disk, so its size is not limited by memory and a failure is known
 * before anything is sent.
 */
async function runDump({ command, args, env }, file, res) {
  const child = spawn(command, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const stop = () => child.kill();
  res.once('close', stop);   // the window was closed: nobody is waiting for it
  let stderr = '';
  child.stderr.on('data', (d) => { if (stderr.length < 4000) stderr += d; });
  const ended = new Promise((resolve) => {
    child.once('error', (e) => resolve(e.message));
    child.once('close', (code) => resolve(code === 0 ? null : stderr.trim() || `exited with code ${code}`));
  });
  try {
    const [failed] = await Promise.all([ended, pipeline(child.stdout, createWriteStream(file, { mode: 0o600 }))]);
    return failed;
  } finally {
    res.off('close', stop);
    child.kill();
  }
}

const refused = (code, error) => ({ success: false, error, diagnostics: { code, title: 'Native dump failed', detail: error, hints: [] } });

// POST /native { connectionId, database? } → the dump as application/sql, or { success:false, error }
router.post('/native', async (req, res) => {
  let dir;
  try {
    const { connectionId, database } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const saved = loadConnection(connectionId);
    if (!saved) return res.status(404).json({ success: false, error: 'Connection not found' });
    const conn = resolveConnEnv(database ? { ...saved, database } : saved);

    const kind = resolveKind(conn.type);
    if (kind !== 'postgres' && kind !== 'mysql') {
      return res.json(refused('UNSUPPORTED', `Native dump is only available for PostgreSQL (pg_dump) and MySQL (mysqldump). For ${conn.type}, use the in-app SQL backup (Backup \u203a SQL dump).`));
    }
    if (!conn.database) return res.json(refused('NO_DATABASE', 'Choose a database to dump.'));

    const program = kind === 'postgres' ? 'pg_dump' : 'mysqldump';
    const setting = `${program.toUpperCase()}_PATH`;
    const version = await toolVersion(process.env[setting] || program);
    if (version === null) {
      return res.json(refused('TOOL_MISSING', `The ${program} program was not found on the computer this app's server runs on. Install the ${kind === 'postgres' ? 'PostgreSQL' : 'MySQL'} client tools and add their folder to PATH, or set ${setting} to the full path of ${program}, then restart the app.`));
    }
    // Asked before the tunnel below is opened: executeQuery opens one of its own.
    const asked = await executeQuery(conn, kind === 'postgres' ? 'SHOW server_version' : 'SELECT VERSION() AS server_version');
    const older = asked.success ? olderDumpTool(program, version, String(asked.rows[0]?.server_version ?? '')) : null;
    if (older && kind === 'postgres') {
      return res.json(refused('TOOL_OLDER', `pg_dump here is version ${older.tool} and the database server is version ${older.server}. pg_dump cannot dump a newer server: install the PostgreSQL ${older.server} client tools, or set PG_DUMP_PATH to their pg_dump.`));
    }

    dir = await mkdtemp(join(tmpdir(), 'plc-dump-'));
    const file = join(dir, 'dump.sql');
    // The same SSH tunnel or proxy, and the same sign-in, as every other use of the connection.
    const out = await withConn(conn, async (c) => {
      const { password } = await resolveAuth(c);
      const secret = typeof password === 'function' ? password() : password;
      let failed = await runDump(dumpCommand(c, secret), file, res);
      // Some dump programs read the environment in the Windows code page, not as UTF-8.
      if (failed && process.platform === 'win32' && /[^\x20-\x7e]/.test(secret) && /password authentication failed|access denied/i.test(failed)) {
        failed += ` The password has characters outside plain ASCII, which ${program} on Windows may not read as the server stored them.`;
      }
      return failed ? refused('DUMP_FAILED', failed) : { success: true };
    });
    if (!out.success) return res.json(out);

    res.set('Content-Type', 'application/sql; charset=utf-8');
    if (older) {
      res.set('X-Dump-Tool-Older', `${older.tool}/${older.server}`);
      res.set('Access-Control-Expose-Headers', 'X-Dump-Tool-Older');
    }
    await pipeline(createReadStream(file), res);
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ success: false, error: err.message });
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

// ── dumps kept on the server ──────────────────────────────────────────
const failed = (res, err) => res.status(err.status || 500).json({ success: false, error: err.message });

router.get('/dumps', (req, res) => {
  try { res.json({ success: true, dumps: listDumps({ connectionId: req.query.connectionId, q: req.query.q || '' }) }); }
  catch (err) { failed(res, err); }
});

// The SQL is the body itself, not JSON, so a large dump is not escaped and
// parsed twice and is not held to the 10 MB limit on JSON requests.
router.post('/dumps', express.text({ type: 'text/plain', limit: MAX_DUMP_BYTES }), async (req, res) => {
  try {
    const conn = getDb().prepare('SELECT id, name, type FROM connections WHERE id=?').get(req.query.connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    if (typeof req.body !== 'string') return res.status(400).json({ success: false, error: 'Send the SQL as text/plain.' });
    const dump = await saveDump({ conn, database: req.query.database || '', name: req.query.name || '', sql: req.body, incomplete: req.query.incomplete || '', user: req.user?.username || '' });
    res.json({ success: true, dump });
  } catch (err) { failed(res, err); }
});

router.get('/dumps/:id', async (req, res) => {
  try {
    const sql = await readDump(req.params.id);
    if (sql === null) return res.status(404).json({ success: false, error: 'Dump not found' });
    res.json({ success: true, sql });
  } catch (err) { failed(res, err); }
});

router.delete('/dumps/:id', async (req, res) => {
  try {
    if (!await deleteDump(req.params.id)) return res.status(404).json({ success: false, error: 'Dump not found' });
    res.json({ success: true });
  } catch (err) { failed(res, err); }
});

// A statement that a MySQL transaction can take back.
const MYSQL_UNDOABLE = /^(?:\s|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*(?!!|M!)[\s\S]*?\*\/)*(?:insert|update|delete|replace|set\s+(?:names|foreign_key_checks|unique_checks|sql_mode|time_zone))\b/i;

/**
 * POST /restore — run a .sql dump against a connection.
 *
 * The counterpart to /native: the app could produce a dump and never load one
 * back, so a backup was only half a feature.
 *
 * Deliberately strict, because this is the most destructive thing the product
 * can do:
 *   - writes must be enabled server-side (ALLOW_DB_WRITES), same as any write
 *   - the caller must pass `confirm` matching the connection name
 *   - it runs inside ONE transaction where the engine supports it, so a dump
 *     that fails half way leaves nothing behind. MySQL does not: it commits at
 *     every CREATE, ALTER and DROP
 *   - it stops at the first error by default; continuing past one is opt-in
 */
router.post('/restore', async (req, res) => {
  const { connectionId, dumpId, database, confirm, continueOnError } = req.body || {};
  if (!connectionId || !(req.body.sql || dumpId)) {
    return res.status(400).json({ success: false, error: 'connectionId and sql (or dumpId) are required' });
  }
  if (process.env.ALLOW_DB_WRITES !== '1') {
    return res.status(403).json({
      success: false,
      code: 'READ_ONLY',
      error: 'Restoring writes to the database. Start the server with ALLOW_DB_WRITES=1 to allow it.',
    });
  }

  const conn = loadConnection(connectionId);
  if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });

  // Typing the name is the last line of defence against restoring over the
  // wrong database — the mistake nobody recovers from quickly.
  if (String(confirm || '') !== String(conn.name)) {
    return res.status(400).json({
      success: false,
      code: 'CONFIRM_REQUIRED',
      error: `To restore into "${conn.name}", send confirm set to exactly that name.`,
    });
  }

  const target = database ? { ...conn, database } : conn;

  try {
    // A stored dump is read here, so what runs is exactly what was stored.
    const sql = dumpId ? await readDump(dumpId) : req.body.sql;
    if (sql === null) return res.status(404).json({ success: false, error: 'Dump not found' });
    const kind = resolveKind(conn.type);
    const mysql = kind === 'mysql';
    const { splitScript } = await import('../../src/utils/splitScript.js');
    const statements = splitScript(sql, kind);

    if (!statements.length) {
      return res.json({ success: false, error: 'That file contains no SQL statements.' });
    }

    // A transaction is used ONLY for the all-or-nothing path. "Continue past
    // errors" and "all or nothing" are contradictory intents, and on Postgres
    // they are also incompatible in fact: one failed statement aborts the whole
    // transaction, so every statement after it fails with "current transaction
    // is aborted" and the commit applies nothing. Measured, not assumed.
    // MySQL gets one session either way: a dump switches foreign key checks off
    // for the statements after it. Undoing is claimed only for a file of rows,
    // because CREATE, ALTER, LOCK TABLES and the like commit by themselves.
    // ponytail: MyISAM rows are not undone either; ask for the engine if that is ever used.
    // SQL Server needs the one connection as well (SET IDENTITY_INSERT), without the transaction.
    const mssql = kind === 'mssql';
    const opened = continueOnError && !mysql && !mssql ? null : await openTxnSession(target, { autocommit: mssql && continueOnError });
    const inSession = !!opened?.success;
    const transactional = inSession && !(mssql && continueOnError) && !(mysql && (continueOnError || !statements.every((s) => MYSQL_UNDOABLE.test(s))));
    const sid = opened?.sessionId;

    const results = [];
    let failed = null;
    const started = Date.now();

    for (let i = 0; i < statements.length; i++) {
      const stmt = statements[i];
      const r = inSession
        ? await txnExec(sid, stmt)
        : await executeQuery(target, stmt, { readOnly: false });

      results.push({
        index: i,
        sql: stmt.length > 120 ? `${stmt.slice(0, 120)}…` : stmt,
        success: !!r?.success,
        error: r?.success ? null : (r?.error || 'failed'),
        affected: r?.affected ?? r?.rowCount ?? null,
      });

      if (!r?.success) {
        failed = { index: i, error: r?.error };
        if (!continueOnError) break;
      }
    }

    if (transactional) {
      // Roll back the whole thing on any failure, unless the caller explicitly
      // chose to push through — a half-restored database is the worst outcome.
      const action = failed && !continueOnError ? 'rollback' : 'commit';
      await txnEnd(sid, action).catch(() => {});
      return res.json({
        success: !failed,
        transactional: true,
        action,
        statements: statements.length,
        ran: results.length,
        ms: Date.now() - started,
        failedAt: failed?.index ?? null,
        error: failed?.error ?? null,
        results: results.slice(-50),
      });
    }

    if (inSession) await txnEnd(sid, failed && !continueOnError ? 'rollback' : 'commit').catch(() => {});
    res.json({
      success: !failed,
      transactional: false,
      note: continueOnError
        ? 'Ran without a transaction because you chose to continue past errors: statements that '
          + 'succeeded are applied, and the ones that failed are listed below.'
        : 'This engine could not wrap the restore in a transaction, so any statements that '
          + 'succeeded before a failure have already been applied.',
      statements: statements.length,
      ran: results.length,
      ms: Date.now() - started,
      failedAt: failed?.index ?? null,
      error: failed?.error ?? null,
      results: results.slice(-50),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
