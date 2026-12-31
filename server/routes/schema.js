import { Router } from 'express';
import { truncateOps, duplicateOps, dropTableOps, renameTableOps, availableOps, isDestructive } from '../tableOps.js';
import { getDb } from '../db.js';
import { ENGINES, executeQuery, introspectSchema, listDatabases, resolveKind, sqliteRebuild } from '../drivers.js';
import { decryptConnSecrets } from '../crypto.js';
import { withDatabase, quoteIdent, qualifiedTable } from './data.js';

const router = Router();

function loadConnection(connectionId) {
  const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(connectionId);
  if (conn) decryptConnSecrets(conn);
  return conn;
}

router.post('/introspect', async (req, res) => {
  try {
    const { connectionId, database, level, schemas } = req.body;
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });

    // Optional override: introspect a different database on the same server
    // (picked from /databases) without editing the saved connection.
    const target = database ? { ...conn, database } : conn;

    // `level: 'outline'` lists names only; `schemas: [...]` reads those schemas
    // in full. Neither is the default — an existing caller that passes neither
    // gets the whole database exactly as before.
    const result = await introspectSchema(target, {
      level: level === 'outline' ? 'outline' : undefined,
      schemas: Array.isArray(schemas) ? schemas.filter((x) => typeof x === 'string') : undefined,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// All databases visible on the connection's server (DBeaver-style navigator).
router.post('/databases', async (req, res) => {
  try {
    const { connectionId } = req.body;
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });

    const result = await listDatabases(conn);
    res.json(result.success ? { ...result, current: conn.database || null } : result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Write a table/column description into the live database (Dataedo-style docs).
// Engines without native comment support return UNSUPPORTED so the UI falls
// back to the local descriptions dictionary instead.
/**
 * POST /table-op — truncate, duplicate, rename or drop a table.
 *
 * The right-click menu every competing tree has. Gated three ways, because two
 * of these destroy data:
 *   - writes must be enabled server-side
 *   - the destructive ones need `confirm` matching the table name
 *   - the statements are returned in the response, so the caller can show
 *     exactly what ran
 */
router.post('/table-op', async (req, res) => {
  try {
    const { connectionId, database, schema, table, op, newName, confirm, cascade, restartIdentity, withData } = req.body || {};
    if (!connectionId || !table || !op) {
      return res.status(400).json({ success: false, error: 'connectionId, table and op are required' });
    }
    if (process.env.ALLOW_DB_WRITES !== '1') {
      return res.status(403).json({
        success: false, code: 'READ_ONLY',
        error: 'This changes the database. Start the server with ALLOW_DB_WRITES=1 to allow it.',
      });
    }
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    if (!availableOps(kind).includes(op)) {
      return res.status(400).json({ success: false, error: `"${op}" is not available for ${conn.type}.` });
    }
    // Emptying or dropping a table is not undoable, so the name has to be typed
    // back — the same rule as a restore.
    if (isDestructive(op) && String(confirm || '') !== String(table)) {
      return res.status(400).json({
        success: false, code: 'CONFIRM_REQUIRED',
        error: `To ${op} "${table}", send confirm set to exactly that name.`,
      });
    }

    const target = database ? { ...conn, database } : conn;
    let columns;
    if (op === 'duplicate' && kind === 'mysql') {
      const r = await executeQuery(target, `SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = COALESCE(?, DATABASE()) AND table_name = ? AND COALESCE(generation_expression, '') = ''
        ORDER BY ordinal_position`, { readOnly: true, params: [schema || null, table] });
      columns = (r.rows || []).map((c) => c.name);
    }

    let plan;
    if (op === 'truncate') plan = truncateOps(kind, { schema, table, cascade, restartIdentity });
    else if (op === 'duplicate') plan = duplicateOps(kind, { schema, table, newName, withData, columns });
    else if (op === 'rename') plan = renameTableOps(kind, { schema, table, newName });
    else plan = dropTableOps(kind, { schema, table, cascade });

    const ran = [];
    for (const sql of plan.statements) {
      const r = await executeQuery(target, sql, { readOnly: false });
      ran.push({ sql, ok: !!r.success, error: r.error || null });
      if (!r.success) {
        return res.json({ success: false, error: r.error, statements: ran, note: plan.note || '' });
      }
    }
    res.json({
      success: true, op, statements: ran,
      note: plan.note || '',
      // Declared so the UI can say "the copy has no indexes" rather than
      // letting the user find out later.
      structureComplete: plan.structureComplete,
      exact: plan.exact,
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

/**
 * POST /sqlite-rebuild — the SQL that changes a default or primary key on SQLite,
 * and, with `apply`, running it. `expected` is what the user was shown.
 */
router.post('/sqlite-rebuild', async (req, res) => {
  try {
    const { connectionId, table, defaults, primaryKey, notNull, apply, expected } = req.body || {};
    if (!connectionId || !table) return res.status(400).json({ success: false, error: 'connectionId and table are required' });
    if (apply && !Array.isArray(expected)) return res.status(400).json({ success: false, error: 'Send expected: the statements that were reviewed.' });
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    if (resolveKind(conn.type) !== 'sqlite') return res.status(400).json({ success: false, error: `${conn.type} does not need a table rebuild.` });
    res.json(await sqliteRebuild(conn, { table, defaults, primaryKey, notNull }, { apply: !!apply, expected }));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/comment', async (req, res) => {
  try {
    const { connectionId, database, table, column, comment } = req.body;
    if (!connectionId || !table) return res.status(400).json({ success: false, error: 'connectionId and table are required' });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });

    const target = withDatabase(conn, database);
    const kind = resolveKind(conn.type);
    const text = comment == null ? '' : String(comment);
    // "schema.table" → [schema, table]; bare names resolve via the engine default.
    const dot = String(table).indexOf('.');
    const [schema, tbl] = dot > 0 ? [table.slice(0, dot), table.slice(dot + 1)] : [null, table];

    if (kind === 'postgres') {
      const qual = qualifiedTable('postgres', schema, tbl);
      const value = text === '' ? 'NULL' : "'" + text.replaceAll("'", "''") + "'";
      const sql = column
        ? `COMMENT ON COLUMN ${qual}.${quoteIdent('postgres', column)} IS ${value}`
        : `COMMENT ON TABLE ${qual} IS ${value}`;
      const result = await executeQuery(target, sql, { readOnly: false });
      return res.json(result.success ? { success: true } : { success: false, error: result.error });
    }

    if (kind === 'mysql') {
      if (column) {
        return res.json({ success: false, code: 'UNSUPPORTED', error: 'MySQL column comments require a full column redefinition — edit the column in the table editor instead.' });
      }
      const value = "'" + text.replaceAll('\\', '\\\\').replaceAll("'", "''") + "'";
      const result = await executeQuery(target, `ALTER TABLE ${qualifiedTable('mysql', schema, tbl)} COMMENT = ${value}`, { readOnly: false });
      return res.json(result.success ? { success: true } : { success: false, error: result.error });
    }

    if (kind === 'mssql') {
      // MS_Description extended properties; proc args are quote-escaped literals.
      const lit = (s) => "N'" + String(s).replaceAll("'", "''") + "'";
      const levels = `@level0type=N'SCHEMA', @level0name=${lit(schema || 'dbo')}, @level1type=N'TABLE', @level1name=${lit(tbl)}`
        + (column ? `, @level2type=N'COLUMN', @level2name=${lit(column)}` : '');
      if (text === '') {
        // Dropping a property that was never set fails — that's already "empty".
        // Any other failure (connection, auth, missing table) must surface.
        const drop = await executeQuery(target, `EXEC sp_dropextendedproperty @name=N'MS_Description', ${levels}`, { readOnly: false });
        if (!drop.success && !/does not exist|cannot be found/i.test(drop.error || '')) {
          return res.json({ success: false, error: drop.error });
        }
        return res.json({ success: true });
      }
      const set = (proc) => executeQuery(target, `EXEC ${proc} @name=N'MS_Description', @value=${lit(text)}, ${levels}`, { readOnly: false });
      const upd = await set('sp_updateextendedproperty');
      if (upd.success) return res.json({ success: true });
      const add = await set('sp_addextendedproperty');
      return res.json(add.success ? { success: true } : { success: false, error: add.error });
    }

    const label = (ENGINES[conn.type] && ENGINES[conn.type].label) || conn.type;
    return res.json({ success: false, code: 'UNSUPPORTED', error: `${label} has no native comments — stored in the local dictionary instead.` });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
