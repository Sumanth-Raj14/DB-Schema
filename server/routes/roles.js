import { Router } from 'express';
import { getDb } from '../db.js';
import { resolveKind, executeQuery } from '../drivers.js';
import { decryptConnSecrets } from '../crypto.js';
import {
  listRolesSql, listGrantsSql, createRoleSql, dropRoleSql, setPasswordSql,
  grantSql, privilegesFor, supportsRoles,
} from '../dbRoles.js';

/**
 * roles.js — administer the accounts INSIDE the database.
 *
 * Distinct from /api/users, which is who may sign in to this workbench. This is
 * the security node every competing tool has and this did not: without it,
 * giving a colleague read access meant leaving the app for a terminal.
 *
 * Every mutating route requires ALLOW_DB_WRITES, exactly like /backup/restore —
 * a GRANT is a write, and a DROP ROLE is a destructive one.
 */
const router = Router();

function loadConnection(id) {
  const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(id);
  if (conn) decryptConnSecrets(conn);
  return conn;
}

/** Resolve a connection and its engine, or send the error and return null. */
function resolve(req, res) {
  const id = req.body?.connectionId || req.query?.connectionId;
  if (!id) { res.status(400).json({ success: false, error: 'connectionId is required' }); return null; }
  const conn = loadConnection(id);
  if (!conn) { res.status(404).json({ success: false, error: 'Connection not found' }); return null; }
  const kind = resolveKind(conn.type);
  if (!supportsRoles(kind)) {
    res.json({ success: false, code: 'UNSUPPORTED', kind, error: `${kind} has no user or role system to administer.` });
    return null;
  }
  return { conn, kind };
}

/** Mutating routes are gated exactly like a restore: a GRANT is a write. */
function writesAllowed(res) {
  if (process.env.ALLOW_DB_WRITES === '1') return true;
  res.status(403).json({
    success: false,
    code: 'READ_ONLY',
    error: 'Changing database users writes to the server. Start with ALLOW_DB_WRITES=1 to allow it.',
  });
  return false;
}

// GET /?connectionId= → the roles/users on the connection
router.get('/', async (req, res) => {
  const ctx = resolve(req, res);
  if (!ctx) return;
  const sql = listRolesSql(ctx.kind);
  const r = await executeQuery(ctx.conn, sql, { readOnly: true });
  if (!r.success) return res.json({ success: false, error: r.error });
  res.json({
    success: true,
    kind: ctx.kind,
    roles: r.rows || [],
    privileges: {
      table: privilegesFor(ctx.kind, 'table'),
      schema: privilegesFor(ctx.kind, 'schema'),
      database: privilegesFor(ctx.kind, 'database'),
    },
  });
});

// GET /grants?connectionId=&role= → what a role may do
router.get('/grants', async (req, res) => {
  const ctx = resolve(req, res);
  if (!ctx) return;
  const sql = listGrantsSql(ctx.kind, req.query.role || null);
  if (!sql) return res.json({ success: true, grants: [], note: `${ctx.kind} does not expose grants this way.` });
  const r = await executeQuery(ctx.conn, sql, { readOnly: true });
  if (!r.success) return res.json({ success: false, error: r.error });
  res.json({ success: true, kind: ctx.kind, grants: r.rows || [] });
});

/** Run one generated statement and answer uniformly. */
async function apply(res, conn, sql, kind) {
  const r = await executeQuery(conn, sql, { readOnly: false });
  if (!r.success) return res.json({ success: false, error: r.error, sql: redact(sql) });
  res.json({ success: true, kind, sql: redact(sql) });
}

/**
 * Echo the statement back so the user can see exactly what ran — with any
 * password removed. Showing the SQL is the point; showing the password in a
 * response body that lands in the browser's network log is not.
 */
function redact(sql) {
  return String(sql)
    .replace(/(PASSWORD\s*=?\s*N?)'(?:[^']|'')*'/gi, "$1'***'")
    .replace(/(IDENTIFIED BY\s+)'(?:[^']|'')*'/gi, "$1'***'");
}

/** Does this SQL Server database keep its own passwords? Azure's always do. */
async function contained({ kind, conn }) {
  if (kind !== 'mssql') return {};
  const r = await executeQuery(conn, "SELECT IIF(SERVERPROPERTY('EngineEdition') = 5, 1, containment) AS c FROM sys.databases WHERE database_id = DB_ID()", { readOnly: true });
  return { contained: !!r.rows?.[0]?.c };
}

// POST /create { connectionId, name, password, canLogin }
router.post('/create', async (req, res) => {
  if (!writesAllowed(res)) return;
  const ctx = resolve(req, res);
  if (!ctx) return;
  try {
    const sql = createRoleSql(ctx.kind, { ...req.body, ...await contained(ctx) });
    await apply(res, ctx.conn, sql, ctx.kind);
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// POST /password { connectionId, name, password }
router.post('/password', async (req, res) => {
  if (!writesAllowed(res)) return;
  const ctx = resolve(req, res);
  if (!ctx) return;
  try {
    const sql = setPasswordSql(ctx.kind, req.body?.name, req.body?.password, await contained(ctx));
    await apply(res, ctx.conn, sql, ctx.kind);
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// POST /drop { connectionId, name, confirm }
router.post('/drop', async (req, res) => {
  if (!writesAllowed(res)) return;
  const ctx = resolve(req, res);
  if (!ctx) return;
  // Dropping a role is not undoable and cascades to owned objects on some
  // engines, so the name has to be typed back — same rule as a restore.
  if (String(req.body?.confirm || '') !== String(req.body?.name || '')) {
    return res.status(400).json({
      success: false, code: 'CONFIRM_REQUIRED',
      error: `To drop "${req.body?.name}", send confirm set to exactly that name.`,
    });
  }
  try {
    await apply(res, ctx.conn, dropRoleSql(ctx.kind, req.body.name), ctx.kind);
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// POST /grant { connectionId, action, privileges[], scope, schema, object, role }
router.post('/grant', async (req, res) => {
  if (!writesAllowed(res)) return;
  const ctx = resolve(req, res);
  if (!ctx) return;
  try {
    const sql = grantSql(ctx.kind, req.body || {});
    await apply(res, ctx.conn, sql, ctx.kind);
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

// POST /preview — build the statement WITHOUT running it.
// Reviewing before executing is how people avoid granting the wrong thing, and
// it needs no write permission because nothing is executed.
router.post('/preview', async (req, res) => {
  const ctx = resolve(req, res);
  if (!ctx) return;
  const { op } = req.body || {};
  try {
    let sql;
    if (op === 'create') sql = createRoleSql(ctx.kind, { ...req.body, ...await contained(ctx) });
    else if (op === 'drop') sql = dropRoleSql(ctx.kind, req.body.name);
    else if (op === 'password') sql = setPasswordSql(ctx.kind, req.body.name, req.body.password, await contained(ctx));
    else sql = grantSql(ctx.kind, req.body);
    res.json({ success: true, kind: ctx.kind, sql: redact(sql) });
  } catch (e) { res.status(400).json({ success: false, error: e.message }); }
});

export default router;
