import { Router } from 'express';
import { conflictTail, buildUpdateStatements, checkMode } from '../upsertSql.js';
import { planTransfer } from '../../src/utils/transferPlan.js';
// Whitelisted filter operators (NULL checks take no value/placeholder). Shared
// with the grid so the row count a user confirms for a filtered bulk update is
// counted from the same whitelist the WHERE clause is built from.
import { VALUE_OPS, NULL_OPS } from '../../src/utils/bulkScope.js';
import { coerceRow } from '../../src/utils/typeMap.js';
import { createTableDDL } from '../../src/utils/ddlGenerate.js';
// Re-exported: several routes import it from here, and moving it out of this
// file was about breaking an import cycle, not about changing its home.
export { makeBinder } from '../bind.js';
import { makeBinder } from '../bind.js';
import { getDb } from '../db.js';
import { executeQuery, executeTransaction, resolveKind, txnExec, introspectSchema, mongoOp } from '../drivers.js';
import { redisTypeOp } from '../drivers/nosql.js';
import { decryptConnSecrets } from '../crypto.js';
import { classifyConnectionError } from '../connectionErrors.js';

const router = Router();

// ── Connection loading ──────────────────────────────────────────────────────
export function loadConnection(connectionId) {
  const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(connectionId);
  if (conn) decryptConnSecrets(conn);
  return conn;
}

// Retarget to a sibling database on the same server without editing the saved
// connection (mirrors /api/schema and /api/query).
export const withDatabase = (conn, database) => (database ? { ...conn, database } : conn);

// Run one mutation either standalone or INSIDE an open manual-commit session.
// The SQL and params are built identically either way, so transaction mode
// reuses the same dialect-safe, parameterized statements as autocommit mode —
// nothing is re-implemented as string SQL on the client.
const runMutation = (sessionId, target, sql, params) =>
  (sessionId
    ? txnExec(sessionId, sql, params)
    : executeQuery(target, sql, { readOnly: false, params }));

// txnExec reports `affected` directly; executeQuery needs per-engine normalizing.
const affectedOf = (sessionId, kind, result) =>
  (sessionId ? (result.affected ?? 0) : affectedFrom(kind, result));

// ── Dialect-correct, injection-safe identifier quoting ──────────────────────
// Values are ALWAYS parameterized; only object names are quoted here, and every
// dialect's own quote char is doubled/escaped so a crafted name can't break out.
export function quoteIdent(kind, name) {
  const s = String(name ?? '');
  switch (kind) {
    case 'mysql':  return '`' + s.replaceAll('`', '``') + '`';
    case 'mssql':  return '[' + s.replaceAll(']', ']]') + ']';
    default:       return '"' + s.replaceAll('"', '""') + '"'; // postgres, sqlite, oracle
  }
}

// schema.table (both quoted) when a schema is supplied, else just the table.
export function qualifiedTable(kind, schema, table) {
  const t = quoteIdent(kind, table);
  return schema ? `${quoteIdent(kind, schema)}.${t}` : t;
}

// Positional placeholder + accumulating param list. Placeholders differ per
// dialect ($1.. pg, ? mysql/sqlite, @pN mssql); the driver binds by position.

// Build a parameterized WHERE fragment from a filters array. Returns '' when no
// usable filters. Column names are quoted; values are bound.
// Exported so the "" case — the one that turns a filtered UPDATE into a
// whole-table UPDATE — can be tested without standing up a server.
export function buildWhere(kind, bind, filters) {
  if (!Array.isArray(filters) || filters.length === 0) return '';
  const clauses = [];
  for (const f of filters) {
    if (!f || !f.col) continue;
    // Symbolic ops (=, !=, <, >, <=, >=) are unaffected by uppercasing; LIKE/IS
    // NULL/IS NOT NULL normalize cleanly. Whitelisted only — never interpolated.
    const op = String(f.op || '=').toUpperCase();
    const col = quoteIdent(kind, f.col);
    if (NULL_OPS.has(op)) {
      clauses.push(`${col} ${op}`);
    } else if (VALUE_OPS.has(op)) {
      clauses.push(`${col} ${op} ${bind(f.value)}`);
    }
    // Unknown operators are silently dropped rather than interpolated.
  }
  return clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
}

const toInt = (v, dflt) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? n : dflt;
};

// Uniform affected-row count across drivers.
function affectedFrom(kind, result) {
  if (kind === 'sqlite') return result.rows?.[0]?.changes ?? result.rowCount ?? 0;
  // DuckDB reports writes as rowsChanged, which the driver surfaces as `affected`.
  if (kind === 'duckdb') return result.affected ?? 0;
  return result.rowCount ?? 0;
}

// Send a driver failure with classified diagnostics, like the other routes.
function sendFailure(res, conn, result, extra = {}) {
  // A read-only refusal is not a connection problem: keep its code so the UI
  // can say what to do, and no connection diagnostics that would mislead.
  if (result.code === 'READ_ONLY') {
    return res.status(403).json({ success: false, code: 'READ_ONLY', error: result.error, ...extra });
  }
  const diagnostics = result.diagnostics || classifyConnectionError(result.error, conn);
  return res.status(200).json({ success: false, error: result.error, diagnostics, ...extra });
}

// ── Batched, parameterized multi-row INSERT ─────────────────────────────────
// Dialects cap how many bind params one statement may carry (mssql ~2100 and
// ≤1000 rows/VALUES; sqlite SQLITE_MAX_VARIABLE_NUMBER). Keep each statement
// under the cap AND under ~500 rows so no single INSERT is pathologically large.
function paramCap(kind) {
  switch (kind) {
    case 'mssql':  return 2000;
    case 'sqlite': return 900;   // conservative floor across SQLite builds
    default:       return 60000; // postgres, mysql, oracle
  }
}

// Insert `rows` (arrays aligned to `columns`, or objects keyed by column name)
// into a table using chunked multi-row VALUES with placeholders. Every value is
// bound; only identifiers are quoted. Returns {success, inserted} on success, or
// {success:false, result, inserted} carrying the failing driver result so the
// caller can classify+report it (with the partial count). `nullEmpty` maps '' → NULL.
// Build the chunked, parameterized INSERT statements (without executing) so the
// same batches can be run either one-at-a-time or inside a single transaction.
function buildInsertStatements(kind, { schema, table, columns, rows, chunkSize = 500, nullEmpty = false, mode = 'insert', keyColumns = [] }) {
  const from = qualifiedTable(kind, schema, table);
  // "update" is not an INSERT at all — one statement per row, keyed.
  if (mode === 'update') {
    return buildUpdateStatements(kind, { from, columns, rows, keyColumns, nullEmpty });
  }
  const tail = conflictTail(kind, { mode, keyColumns, columns });
  const colList = columns.map((c) => quoteIdent(kind, c)).join(', ');
  const ncols = Math.max(1, columns.length);
  const perStatement = Math.max(1, Math.min(chunkSize, Math.floor(paramCap(kind) / ncols)));
  const statements = [];
  for (let i = 0; i < rows.length; i += perStatement) {
    const batch = rows.slice(i, i + perStatement);
    const { params, bind } = makeBinder(kind);
    const tuples = batch.map((row) => {
      const vals = columns.map((col, ci) => {
        let v = Array.isArray(row) ? row[ci] : row[col];
        if (v === undefined) v = null;
        if (nullEmpty && v === '') v = null;
        return bind(v);
      });
      return `(${vals.join(', ')})`;
    }).join(', ');
    statements.push({ sql: `INSERT INTO ${from} (${colList}) VALUES ${tuples}${tail}`, params, count: batch.length });
  }
  return statements;
}

async function bulkInsertRows(target, kind, opts) {
  const statements = buildInsertStatements(kind, opts);
  let inserted = 0;
  for (const s of statements) {
    const result = await executeQuery(target, s.sql, { readOnly: false, params: s.params });
    if (!result.success) return { success: false, result, inserted };
    inserted += affectedFrom(kind, result) || s.count;
  }
  return { success: true, inserted };
}

// ── POST /rows — paginated / sorted / filtered browse ───────────────────────
router.post('/rows', async (req, res) => {
  try {
    const { connectionId, database, schema, table, orderBy, orderDir, orderList, filters } = req.body;
    if (!connectionId || !table) return res.status(400).json({ success: false, error: 'connectionId and table are required' });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    const target = withDatabase(conn, database);

    const page = Math.max(0, toInt(req.body.page, 0));
    const pageSize = Math.min(1000, Math.max(1, toInt(req.body.pageSize, 100)));
    const offset = page * pageSize;

    const from = qualifiedTable(kind, schema, table);
    const { params, bind } = makeBinder(kind);
    const where = buildWhere(kind, bind, filters);

    // ORDER BY: quote every column (injection-safe) + whitelist each direction.
    //
    // `orderList` is the multi-column form — "by country, then by name within
    // it" — which one orderBy cannot express. `orderBy` stays supported so
    // saved layouts and older callers keep working.
    let order = '';
    const terms = Array.isArray(orderList) && orderList.length
      ? orderList
      : (orderBy ? [{ col: orderBy, dir: orderDir }] : []);
    if (terms.length) {
      const parts = terms
        .filter((t) => t && t.col)
        // Cap the depth: an unbounded list is a way to make the server build an
        // arbitrarily large statement.
        .slice(0, 8)
        .map((t) => {
          const dir = String(t.dir || '').toUpperCase() === 'DESC' ? 'DESC' : 'ASC';
          return `${quoteIdent(kind, t.col)} ${dir}`;
        });
      if (parts.length) order = ` ORDER BY ${parts.join(', ')}`;
    }

    // Paging clause is dialect-specific. Limit/offset are validated integers.
    let sql;
    if (kind === 'mssql') {
      // OFFSET/FETCH requires an ORDER BY; supply a stable no-op when none given.
      const ord = order || ' ORDER BY (SELECT NULL)';
      sql = `SELECT * FROM ${from}${where}${ord} OFFSET ${bind(offset)} ROWS FETCH NEXT ${bind(pageSize)} ROWS ONLY`;
    } else {
      sql = `SELECT * FROM ${from}${where}${order} LIMIT ${bind(pageSize)} OFFSET ${bind(offset)}`;
    }

    const result = await executeQuery(target, sql, { readOnly: true, params });
    if (!result.success) return sendFailure(res, target, result);

    // Best-effort total (a COUNT with the same filters); never fails the request.
    // It is a second full query — on a large or unindexed table, a scan — and it is
    // serialised ahead of the response, so a client that appends chunks (continuous
    // scroll) sends `withCount: false` on every page after the first. Default is on:
    // callers that don't know about the flag keep the old behaviour.
    let total;
    if (req.body.withCount !== false) {
      try {
        const cb = makeBinder(kind);
        const cWhere = buildWhere(kind, cb.bind, filters);
        const cRes = await executeQuery(target, `SELECT COUNT(*) AS total FROM ${from}${cWhere}`, { readOnly: true, params: cb.params });
        if (cRes.success && cRes.rows?.[0]) total = Number(Object.values(cRes.rows[0])[0]);
      } catch { /* count is optional */ }
    }

    res.json({ success: true, rows: result.rows, fields: result.fields, page, pageSize, total, ms: result.ms });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /update — parameterized UPDATE by primary key ──────────────────────
router.post('/update', async (req, res) => {
  try {
    const { connectionId, database, schema, table, pk, changes, sessionId, scope, filters } = req.body;
    if (!connectionId || !table) return res.status(400).json({ success: false, error: 'connectionId and table are required' });

    // `scope: 'filtered'` updates every row matching the grid's filters instead
    // of one row by key. It is an explicit opt-in and lives on this route rather
    // than a route of its own so the grid can reach it: the UI calls the server
    // through api.updateRow, which spreads its opts — a separate path would need
    // a method added to src/utils/api.js.
    const filteredScope = scope === 'filtered';
    const pkCols = pk && typeof pk === 'object' ? Object.keys(pk) : [];
    const changeCols = changes && typeof changes === 'object' ? Object.keys(changes) : [];
    if (!filteredScope && pkCols.length === 0) return res.status(400).json({ success: false, error: 'A non-empty primary key is required to update a row' });
    if (changeCols.length === 0) return res.status(400).json({ success: false, error: 'No changes supplied' });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    const target = withDatabase(conn, database);

    const from = qualifiedTable(kind, schema, table);
    const { params, bind } = makeBinder(kind);
    const setClause = changeCols.map((c) => `${quoteIdent(kind, c)} = ${bind(changes[c])}`).join(', ');
    let whereClause;
    if (filteredScope) {
      // Same guard as the other write routes in this file.
      if (process.env.ALLOW_DB_WRITES !== '1') {
        return res.status(403).json({ success: false, code: 'READ_ONLY', error: 'This writes to the database. Start with ALLOW_DB_WRITES=1 to allow it.' });
      }
      // Built by buildWhere — the SAME code the browse SELECT uses, never from
      // caller text, every value bound. buildWhere DROPS filters it does not
      // recognise, so a filters array of unknown operators yields '' and the
      // UPDATE would hit every row in the table. Checking the BUILT clause,
      // not filters.length, is what makes that impossible.
      const where = buildWhere(kind, bind, filters);
      if (!where) {
        return res.status(400).json({
          success: false,
          error: 'A filtered update needs at least one usable filter. Refusing to update every row in the table.',
        });
      }
      whereClause = where.replace(/^ WHERE /, '');
    } else {
      whereClause = pkCols.map((c) => `${quoteIdent(kind, c)} = ${bind(pk[c])}`).join(' AND ');
    }
    // SET is bound before WHERE, which is the order the placeholders appear in.
    const sql = `UPDATE ${from} SET ${setClause} WHERE ${whereClause}`;

    const result = await runMutation(sessionId, target, sql, params);
    if (!result.success) return sendFailure(res, target, result);
    res.json({ success: true, affected: affectedOf(sessionId, kind, result), ms: result.ms });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /insert — parameterized INSERT (RETURNING * on Postgres) ───────────
router.post('/insert', async (req, res) => {
  try {
    const { connectionId, database, schema, table, values, sessionId } = req.body;
    if (!connectionId || !table) return res.status(400).json({ success: false, error: 'connectionId and table are required' });

    const cols = values && typeof values === 'object' ? Object.keys(values) : [];
    if (cols.length === 0) return res.status(400).json({ success: false, error: 'No values supplied for insert' });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    const target = withDatabase(conn, database);

    const from = qualifiedTable(kind, schema, table);
    const { params, bind } = makeBinder(kind);
    const colList = cols.map((c) => quoteIdent(kind, c)).join(', ');
    const valList = cols.map((c) => bind(values[c])).join(', ');
    const returning = kind === 'postgres' ? ' RETURNING *' : '';
    const sql = `INSERT INTO ${from} (${colList}) VALUES (${valList})${returning}`;

    const result = await runMutation(sessionId, target, sql, params);
    if (!result.success) return sendFailure(res, target, result);
    const out = { success: true, affected: affectedOf(sessionId, kind, result), ms: result.ms };
    if (kind === 'postgres' && result.rows?.[0]) out.row = result.rows[0];
    if (kind === 'sqlite' && result.rows?.[0]?.lastInsertRowid != null) out.insertId = result.rows[0].lastInsertRowid;
    if (kind === 'mysql' && result.insertId != null) out.insertId = result.insertId;
    res.json(out);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /delete — parameterized DELETE by primary key ──────────────────────
router.post('/delete', async (req, res) => {
  try {
    const { connectionId, database, schema, table, pk, sessionId } = req.body;
    if (!connectionId || !table) return res.status(400).json({ success: false, error: 'connectionId and table are required' });

    const pkCols = pk && typeof pk === 'object' ? Object.keys(pk) : [];
    if (pkCols.length === 0) return res.status(400).json({ success: false, error: 'A non-empty primary key is required to delete a row' });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    const target = withDatabase(conn, database);

    const from = qualifiedTable(kind, schema, table);
    const { params, bind } = makeBinder(kind);
    const whereClause = pkCols.map((c) => `${quoteIdent(kind, c)} = ${bind(pk[c])}`).join(' AND ');
    const sql = `DELETE FROM ${from} WHERE ${whereClause}`;

    const result = await runMutation(sessionId, target, sql, params);
    if (!result.success) return sendFailure(res, target, result);
    res.json({ success: true, affected: affectedOf(sessionId, kind, result), ms: result.ms });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /bulk-insert — batched parameterized multi-row INSERT ──────────────
router.post('/bulk-insert', async (req, res) => {
  try {
    const { connectionId, database, schema, table, columns, rows, nullEmpty, mode = 'insert', keyColumns = [] } = req.body;
    if (!connectionId || !table) return res.status(400).json({ success: false, error: 'connectionId and table are required' });
    if (!Array.isArray(columns) || columns.length === 0) return res.status(400).json({ success: false, error: 'columns must be a non-empty array' });
    if (!Array.isArray(rows)) return res.status(400).json({ success: false, error: 'rows must be an array' });
    if (rows.length === 0) return res.json({ success: true, inserted: 0 });

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    const target = withDatabase(conn, database);

    // Checked before anything runs: a mode the engine cannot do, or a key that
    // is not among the imported columns, should be one clear message rather
    // than a database error on the first batch.
    const check = checkMode(kind, { mode, keyColumns, columns });
    if (!check.ok) return res.status(400).json({ success: false, error: check.error });

    const out = await bulkInsertRows(target, kind, {
      schema, table, columns, rows, nullEmpty: !!nullEmpty, mode, keyColumns,
    });
    if (!out.success) return sendFailure(res, target, out.result, { inserted: out.inserted });
    res.json({ success: true, inserted: out.inserted, mode, warning: check.warning || undefined });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── POST /transfer — copy mapped columns from a source table to a target ────
// Both connections are resolved from the app DB by id (secrets decrypted). Reads
// the mapped source columns (optional LIMIT, capped) and bulk-inserts into the
// target's mapped columns. Optionally truncates the target first.
/**
 * POST /transfer-schema — copy MANY tables, creating them at the target.
 *
 * The single-table transfer above needs the target to exist already, so moving
 * a schema meant creating forty tables by hand first. This plans the whole
 * thing — dependency order, cross-engine type conversion, what to do about
 * tables that already exist — and can return the plan without running it.
 *
 * `preview: true` is the default-safe path: nothing is written, and the caller
 * gets the order, the conversions that lose meaning, and the warnings.
 */
router.post('/transfer-schema', async (req, res) => {
  try {
    const {
      sourceConnectionId, sourceDatabase, targetConnectionId, targetDatabase, targetSchema = null,
      tables, onExisting = 'skip', includeData = true, preview = false, rowLimit,
    } = req.body || {};

    if (!sourceConnectionId || !targetConnectionId) {
      return res.status(400).json({ success: false, error: 'sourceConnectionId and targetConnectionId are required' });
    }
    if (!preview && process.env.ALLOW_DB_WRITES !== '1') {
      return res.status(403).json({
        success: false, code: 'READ_ONLY',
        error: 'Transferring writes to the target. Start the server with ALLOW_DB_WRITES=1 to allow it.',
      });
    }

    const srcConn = loadConnection(sourceConnectionId);
    if (!srcConn) return res.status(404).json({ success: false, error: 'Source connection not found' });
    const tgtConn = loadConnection(targetConnectionId);
    if (!tgtConn) return res.status(404).json({ success: false, error: 'Target connection not found' });

    const srcKind = resolveKind(srcConn.type);
    const tgtKind = resolveKind(tgtConn.type);
    const srcTarget = withDatabase(srcConn, sourceDatabase);
    const tgtTarget = withDatabase(tgtConn, targetDatabase);

    // Read both ends. The target is read to find out what is already there —
    // the plan cannot decide about conflicts without knowing.
    const srcModel = await introspectSchema(srcTarget);
    if (!srcModel.success) return sendFailure(res, srcTarget, srcModel);
    const tgtModel = await introspectSchema(tgtTarget);

    const wanted = Array.isArray(tables) && tables.length
      ? new Set(tables.map((t) => String(t).toLowerCase()))
      : null;
    const chosen = (srcModel.tables || []).filter((t) => {
      if (String(t.kind || t.type || 'table').toLowerCase().includes('view')) return false;
      return !wanted || wanted.has(String(t.name).toLowerCase());
    });
    if (!chosen.length) return res.status(400).json({ success: false, error: 'No tables matched.' });

    const plan = planTransfer(chosen, {
      targetEngine: tgtKind,
      targetSchema,
      // Compared by NAME unless a target schema was named. The source schema
      // is not the target's: a PostgreSQL table in `public` copied into SQLite
      // lands in `main`, so keying the comparison on the source schema found
      // nothing and the second run tried to create everything again.
      existing: targetSchema
        ? (tgtModel.tables || []).map((t) => ({ schema: t.schema, name: t.name }))
        : (tgtModel.tables || []).map((t) => t.name),
      onExisting,
      includeData,
    });

    if (preview) return res.json({ success: true, preview: true, ...plan });

    // ── run it ──────────────────────────────────────────────────────────
    const dialect = { postgres: 'postgresql', mysql: 'mysql', mssql: 'mssql', oracle: 'oracle', sqlite: 'sqlite' }[tgtKind] || 'postgresql';
    const cap = Math.min(Number(rowLimit) || TRANSFER_CAP, TRANSFER_CAP);
    const results = [];

    // Where the tables land. The SOURCE schema is deliberately not carried
    // over as a fallback: a PostgreSQL table in `public` copied to SQLite
    // became `"public"."customers"`, and SQLite has no schemas — "unknown
    // database public". Qualify only when the caller said where to put it;
    // otherwise the target's own default schema is the right answer.
    const outSchema = targetSchema || null;

    for (const step of plan.steps) {
      if (step.action === 'skip') { results.push({ table: step.table, skipped: true, reason: step.reason }); continue; }
      const from = qualifiedTable(srcKind, step.schema, step.table);
      const to = qualifiedTable(tgtKind, outSchema, step.table);
      const rowsCopied = { table: step.table, created: false, copied: 0 };

      if (step.dropFirst) {
        const d = await executeQuery(tgtTarget, `DROP TABLE IF EXISTS ${to}`, { readOnly: false });
        if (!d.success) { results.push({ ...rowsCopied, error: d.error }); break; }
      }
      if (step.createTable) {
        // The foreign keys are deliberately NOT part of this DDL: a constraint
        // created now rejects the rows a later table has not supplied yet.
        const ddl = createTableDDL(
          { ...step.definition, schema: outSchema },
          dialect,
          { multi: !!outSchema },
        );
        const c = await executeQuery(tgtTarget, ddl.replace(/;\s*$/, ''), { readOnly: false });
        if (!c.success) { results.push({ ...rowsCopied, error: c.error, ddl }); break; }
        rowsCopied.created = true;
      }
      if (step.truncateFirst) {
        const stmt = tgtKind === 'sqlite' ? `DELETE FROM ${to}` : `TRUNCATE TABLE ${to}`;
        const tr = await executeQuery(tgtTarget, stmt, { readOnly: false });
        if (!tr.success) { results.push({ ...rowsCopied, error: tr.error }); break; }
      }

      if (step.copyData) {
        const cols = (step.definition.columns || []).map((c) => c.name);
        const sel = cols.map((c) => quoteIdent(srcKind, c)).join(', ');
        const read = await executeQuery(srcTarget, `SELECT ${sel} FROM ${from}`, { readOnly: true });
        if (!read.success) { results.push({ ...rowsCopied, error: read.error }); break; }
        // Coerced, not just projected: a jsonb column arrives as a parsed
        // object and an array column as a JavaScript array, neither of which
        // most drivers can bind.
        const rows = (read.rows || []).slice(0, cap)
          .map((r) => coerceRow(cols.map((c) => r[c]), tgtKind));
        if (rows.length) {
          const stmts = buildInsertStatements(tgtKind, { schema: outSchema, table: step.table, columns: cols, rows });
          let failed = null;
          for (const st of stmts) {
            const w = await executeQuery(tgtTarget, st.sql, { readOnly: false, params: st.params });
            if (!w.success) { failed = w.error; break; }
            rowsCopied.copied += st.count;
          }
          if (failed) { results.push({ ...rowsCopied, error: failed }); break; }
        }
        rowsCopied.capped = (read.rows || []).length > cap;
      }
      results.push(rowsCopied);
    }

    const failedAt = results.find((r) => r.error);
    res.json({
      success: !failedAt,
      error: failedAt ? `${failedAt.table}: ${failedAt.error}` : undefined,
      results,
      warnings: plan.warnings,
      losses: plan.losses,
      summary: plan.summary,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// One unpaged read: all of it is held in memory at once, so it stays modest.
const TRANSFER_CAP = 100000;
// Rows per page once the read is paged. Only one page is in memory at a time.
const TRANSFER_PAGE = 20000;
// Hard safety ceiling for a paged transfer. Paging removes the memory limit, not
// the need for a limit: a mistargeted transfer should stop somewhere, and when it
// stops here the response says so (capped:true) instead of pretending it finished.
const TRANSFER_MAX = 5000000;

/**
 * Columns to ORDER BY while paging the source — its primary key, or [] when it
 * has none or the catalogue cannot be read.
 *
 * [] means "do not page": see the comment at the read loop for why ordering by
 * something non-unique is worse than copying fewer rows.
 *
 * The catalogue read is skipped when one page covers the whole request, so an
 * ordinary small transfer does not pay for an introspection it cannot use.
 */
/**
 * How far the read may go and how it is sliced, given what the caller asked for
 * and whether the source can be ordered deterministically.
 *
 * Pure, and exported, because this is where paging goes wrong: `paged` false
 * means one capped read, and `ourCeiling` is what keeps `capped:true` honest —
 * a caller who asked for 50 rows and got 50 was not capped by us.
 */
export function transferPaging(requested, orderCols) {
  const paged = (orderCols || []).length > 0;
  const maxRows = paged ? TRANSFER_MAX : TRANSFER_CAP;
  const ceiling = requested > 0 ? Math.min(requested, maxRows) : maxRows;
  return {
    paged,
    ceiling,
    pageSize: paged ? Math.min(TRANSFER_PAGE, ceiling) : ceiling,
    ourCeiling: !(requested > 0 && requested <= maxRows),
  };
}

async function transferOrderColumns(srcTarget, schema, table, ceiling) {
  if (ceiling <= TRANSFER_PAGE) return [];
  const model = await introspectSchema(srcTarget, schema ? { schemas: [schema] } : {});
  if (!model.success) return [];
  const t = (model.tables || []).find((x) => String(x.name) === String(table)
    && (!schema || String(x.schema ?? '') === String(schema)));
  return Array.isArray(t?.primaryKey) ? t.primaryKey.filter(Boolean) : [];
}

router.post('/transfer', async (req, res) => {
  try {
    const {
      sourceConnectionId, sourceDatabase, sourceSchema, sourceTable,
      targetConnectionId, targetDatabase, targetSchema, targetTable,
      columnMap, truncate, limit,
    } = req.body;

    if (!sourceConnectionId || !sourceTable) return res.status(400).json({ success: false, error: 'sourceConnectionId and sourceTable are required' });
    if (!targetConnectionId || !targetTable) return res.status(400).json({ success: false, error: 'targetConnectionId and targetTable are required' });
    const srcCols = columnMap && typeof columnMap === 'object' ? Object.keys(columnMap) : [];
    if (srcCols.length === 0) return res.status(400).json({ success: false, error: 'columnMap must map at least one source column to a target column' });
    const tgtCols = srcCols.map((c) => columnMap[c]);

    const srcConn = loadConnection(sourceConnectionId);
    if (!srcConn) return res.status(404).json({ success: false, error: 'Source connection not found' });
    const tgtConn = loadConnection(targetConnectionId);
    if (!tgtConn) return res.status(404).json({ success: false, error: 'Target connection not found' });

    const srcKind = resolveKind(srcConn.type);
    const tgtKind = resolveKind(tgtConn.type);
    const srcTarget = withDatabase(srcConn, sourceDatabase);
    const tgtTarget = withDatabase(tgtConn, targetDatabase);

    const requested = toInt(limit, 0);

    // ── How far the read may go, and whether it can be paged ────────────────
    // LIMIT/OFFSET across separate statements is only stable under a
    // DETERMINISTIC ORDER BY. Without one the engine is free to return a
    // different order for page 2, which both repeats and skips rows — a copy
    // that is silently wrong, which is far worse than a copy that is short.
    //
    // So paging is conditional on the source having a primary key to order by.
    // WITH NO PRIMARY KEY nothing is paged: one read, capped at TRANSFER_CAP,
    // capped:true reported — exactly the old behaviour. Ordering by the mapped
    // columns instead would not help; they are not unique, and ties between
    // pages are the same duplicate/skip bug.
    const probeCeiling = requested > 0 ? Math.min(requested, TRANSFER_MAX) : TRANSFER_MAX;
    const orderCols = await transferOrderColumns(srcTarget, sourceSchema, sourceTable, probeCeiling);
    const { paged, ceiling, pageSize, ourCeiling } = transferPaging(requested, orderCols);

    const colSel = srcCols.map((c) => quoteIdent(srcKind, c)).join(', ');
    const srcFrom = qualifiedTable(srcKind, sourceSchema, sourceTable);
    const orderSql = paged
      ? ` ORDER BY ${orderCols.map((c) => quoteIdent(srcKind, c)).join(', ')}`
      : '';

    // Parameterized, dialect-aware paging over the quoted source columns. The
    // unpaged shapes are left exactly as they were — no ORDER BY, no OFFSET —
    // so an engine that only ever took the old statement still gets it.
    const pageSelect = (want, offset) => {
      const { params, bind } = makeBinder(srcKind);
      let sql;
      if (srcKind === 'mssql') {
        sql = paged
          ? `SELECT ${colSel} FROM ${srcFrom}${orderSql} OFFSET ${bind(offset)} ROWS FETCH NEXT ${bind(want)} ROWS ONLY`
          : `SELECT TOP (${bind(want)}) ${colSel} FROM ${srcFrom}`;
      } else if (srcKind === 'oracle') {
        sql = paged
          ? `SELECT ${colSel} FROM ${srcFrom}${orderSql} OFFSET ${bind(offset)} ROWS FETCH FIRST ${bind(want)} ROWS ONLY`
          : `SELECT ${colSel} FROM ${srcFrom} FETCH FIRST ${bind(want)} ROWS ONLY`;
      } else {
        sql = `SELECT ${colSel} FROM ${srcFrom}${orderSql} LIMIT ${bind(want)} OFFSET ${bind(offset)}`;
      }
      return { sql, params };
    };

    // Optional truncate (TRUNCATE, or DELETE on SQLite which has none). It rides
    // inside the FIRST page's transaction so a failure there cannot leave the
    // target emptied and unfilled — the guarantee the single-shot version gave.
    const tgtFrom = qualifiedTable(tgtKind, targetSchema, targetTable);
    const truncStmt = truncate
      ? { sql: tgtKind === 'sqlite' ? `DELETE FROM ${tgtFrom}` : `TRUNCATE TABLE ${tgtFrom}`, params: [] }
      : null;

    // Write one page atomically. Each batch is all-or-nothing; across pages it
    // cannot be, which is the honest cost of being able to move a table larger
    // than memory, and why `atomic` below is false as soon as there are two.
    const writePage = async (rows, withTruncate) => {
      const stmts = [
        ...(withTruncate && truncStmt ? [truncStmt] : []),
        ...buildInsertStatements(tgtKind, { schema: targetSchema, table: targetTable, columns: tgtCols, rows }),
      ];
      if (stmts.length === 0) return { ok: true, inserted: 0, atomic: true };

      const tx = await executeTransaction(tgtTarget, stmts);
      if (tx && !tx.unsupported) {
        return tx.success
          ? { ok: true, inserted: rows.length, atomic: true }
          : { ok: false, result: tx, inserted: 0, atomic: true };
      }
      // Non-atomic fallback (mssql/oracle have no cross-statement txn here).
      if (withTruncate && truncStmt) {
        const truncRes = await executeQuery(tgtTarget, truncStmt.sql, { readOnly: false });
        if (!truncRes.success) return { ok: false, result: truncRes, inserted: 0, atomic: false };
      }
      if (rows.length === 0) return { ok: true, inserted: 0, atomic: false };
      const out = await bulkInsertRows(tgtTarget, tgtKind, { schema: targetSchema, table: targetTable, columns: tgtCols, rows });
      return out.success
        ? { ok: true, inserted: out.inserted, atomic: false }
        : { ok: false, result: out.result, inserted: out.inserted, atomic: false };
    };

    // ── Read a page, write it, repeat ───────────────────────────────────────
    let read = 0, copied = 0, pages = 0, batchAtomic = true, hitCeiling = false;
    for (;;) {
      const want = Math.min(pageSize, ceiling - read);
      if (want <= 0) { hitCeiling = true; break; }

      const q = pageSelect(want, read);
      const readRes = await executeQuery(srcTarget, q.sql, { readOnly: true, params: q.params });
      // A failure after page 1 has already committed rows; report the partial
      // count rather than implying nothing moved.
      if (!readRes.success) return sendFailure(res, srcTarget, readRes, pages ? { copied, pages } : {});

      // Rows come back keyed by the source column name; project into arrays.
      const batch = (readRes.rows || []).map((r) => srcCols.map((c) => r[c]));
      // Page 0 always runs, even empty: that is what honours `truncate` on an
      // empty source.
      const w = await writePage(batch, pages === 0);
      pages++;
      copied += w.inserted;
      if (!w.atomic) batchAtomic = false;
      if (!w.ok) return sendFailure(res, tgtTarget, w.result, { copied, pages, atomic: false });

      read += batch.length;
      if (batch.length < want) break; // short page = end of the source
    }

    res.json({
      success: true,
      copied,
      capped: hitCeiling && ourCeiling,
      // True only when the whole transfer was one transaction. Two pages means
      // two, and the UI warns about exactly that.
      atomic: batchAtomic && pages <= 1,
      pages,
      // Null when the source had no primary key, i.e. why it could not be paged.
      orderedBy: paged ? orderCols : null,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /mongo — MongoDB depth operations (validator / aggregate / nested edit).
 *
 * A write op needs ALLOW_DB_WRITES, exactly like the SQL mutations; a read-only
 * aggregate does not. The command documents are built and validated server-side
 * by mongoTools, so a bad stage or a $-prefixed field path is refused before it
 * reaches the database.
 */
router.post('/mongo', async (req, res) => {
  try {
    const { connectionId, database, op } = req.body || {};
    if (!connectionId || !op) return res.status(400).json({ success: false, error: 'connectionId and op are required' });
    const isWrite = op === 'applyValidator' || op === 'update';
    if (isWrite && process.env.ALLOW_DB_WRITES !== '1') {
      return res.status(403).json({ success: false, code: 'READ_ONLY', error: 'This writes to the database. Start with ALLOW_DB_WRITES=1 to allow it.' });
    }
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    if (resolveKind(conn.type) !== 'mongodb') return res.status(400).json({ success: false, error: 'This operation is for MongoDB connections.' });
    const target = withDatabase(conn, database);
    const out = await mongoOp(target, req.body);
    res.json(out);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /redis — per-type key editor. op: keys | read | edit | ttl | slowlog.
// edit/ttl write, so they need ALLOW_DB_WRITES=1 like every other write.
router.post('/redis', async (req, res) => {
  try {
    const { connectionId, op } = req.body || {};
    if (!connectionId || !op) return res.status(400).json({ success: false, error: 'connectionId and op are required' });
    const isWrite = op === 'edit' || op === 'ttl';
    if (isWrite && process.env.ALLOW_DB_WRITES !== '1') {
      return res.status(403).json({ success: false, code: 'READ_ONLY', error: 'This writes to the database. Start with ALLOW_DB_WRITES=1 to allow it.' });
    }
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    if (resolveKind(conn.type) !== 'redis') return res.status(400).json({ success: false, error: 'This operation is for Redis connections.' });
    res.json(await redisTypeOp(conn, req.body, !isWrite));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
