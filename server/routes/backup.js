import express, { Router } from 'express';
import { spawn } from 'child_process';
import { getDb } from '../db.js';
import { resolveKind, executeQuery, openTxnSession, txnExec, txnEnd } from '../drivers.js';
import { decryptConnSecrets } from '../crypto.js';
import { saveDump, listDumps, readDump, deleteDump, MAX_DUMP_BYTES } from '../dumpStore.js';

// Native backup via the database vendor's own dump tool (pg_dump / mysqldump).
// These produce a fully-fidelity dump but require the binary to be installed on
// the server's PATH. When it isn't, the app's portable in-JS SQL backup
// (sqlDumpExport.js) is the substitute — this route says so clearly instead of
// failing opaquely.
const router = Router();

function loadConnection(id) {
  const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(id);
  if (conn) decryptConnSecrets(conn);
  return conn;
}

// Spawn a dump tool and capture stdout. Secrets go through the environment
// (PGPASSWORD / MYSQL_PWD), never argv. Args are a fixed array — no shell, so no
// injection. Caps captured output so a huge dump can't exhaust memory.
const MAX_BYTES = 64 * 1024 * 1024; // 64 MB safety cap for an in-memory response
function runTool(tool, args, env) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(tool, args, { env: { ...process.env, ...env } });
    } catch (e) {
      resolve({ ok: false, code: 'TOOL_MISSING', error: e.message });
      return;
    }
    const out = [];
    let bytes = 0;
    let stderr = '';
    let truncated = false;
    child.on('error', (e) => {
      // ENOENT → binary not on PATH.
      resolve({ ok: false, code: e.code === 'ENOENT' ? 'TOOL_MISSING' : 'SPAWN_ERROR', error: e.message });
    });
    child.stdout.on('data', (d) => {
      bytes += d.length;
      if (bytes <= MAX_BYTES) out.push(d); else truncated = true;
    });
    child.stderr.on('data', (d) => { stderr += d.toString(); });
    child.on('close', (code) => {
      if (code === 0) resolve({ ok: true, dump: Buffer.concat(out).toString('utf8'), bytes, truncated });
      else resolve({ ok: false, code: 'DUMP_FAILED', error: stderr.trim() || `exited with code ${code}` });
    });
  });
}

// POST /native { connectionId } → { success, tool, dump, bytes } | classified failure
router.post('/native', async (req, res) => {
  try {
    const { connectionId } = req.body || {};
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });

    const kind = resolveKind(conn.type);
    let tool; let args; let env = {};
    if (kind === 'postgres') {
      tool = 'pg_dump';
      args = ['-h', String(conn.host || 'localhost'), '-p', String(conn.port || 5432),
        '-U', String(conn.username || ''), '-d', String(conn.database || ''), '-F', 'p', '--no-owner', '--no-privileges'];
      env = { PGPASSWORD: conn.password || '' };
    } else if (kind === 'mysql') {
      tool = 'mysqldump';
      args = ['-h', String(conn.host || 'localhost'), '-P', String(conn.port || 3306),
        '-u', String(conn.username || ''), String(conn.database || '')];
      env = { MYSQL_PWD: conn.password || '' };
    } else {
      return res.json({
        success: false,
        error: `Native dump is only available for PostgreSQL (pg_dump) and MySQL (mysqldump). For ${conn.type}, use the in-app SQL backup (Backup › SQL dump).`,
        diagnostics: { code: 'UNSUPPORTED', title: 'No native dump tool for this engine', detail: `${conn.type} has no bundled dump tool`, hints: ['Use the in-app SQL-dump backup instead.'] },
      });
    }

    const result = await runTool(tool, args, env);
    if (result.ok) {
      return res.json({ success: true, tool, dump: result.dump, bytes: result.bytes, truncated: !!result.truncated });
    }
    if (result.code === 'TOOL_MISSING') {
      return res.json({
        success: false,
        error: `${tool} is not installed on the server's PATH.`,
        diagnostics: {
          code: 'TOOL_MISSING',
          title: `${tool} not found`,
          detail: result.error,
          hints: [
            `Install the ${kind === 'postgres' ? 'PostgreSQL client tools (pg_dump)' : 'MySQL client tools (mysqldump)'} and ensure ${tool} is on PATH.`,
            'Or use the in-app portable SQL-dump backup (Backup › SQL dump), which needs no external binary.',
          ],
        },
      });
    }
    return res.json({ success: false, error: result.error, diagnostics: { code: result.code, title: 'Native dump failed', detail: result.error, hints: ['Check the connection credentials and that the database is reachable.'] } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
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
