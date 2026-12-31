import express, { Router } from 'express';
import { conflictTail, buildUpdateStatements, buildMssqlInserts, withNumbers, checkMode } from '../upsertSql.js';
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
import { makeBinder, pageClause, LITERAL_LIMIT } from '../bind.js';
import { questdbPage } from '../drivers/pgTimeseries.js';
import { getDb } from '../db.js';
import { executeQuery, executeTransaction, resolveKind, openTxnSession, txnEnd, txnExec, txnRead, introspectSchema, mongoOp, browseTable, withConn } from '../drivers.js';
import { writesAllowed } from '../writeGate.js';
import { NOT_SQL } from '../../src/utils/engineCatalog.js';
import { MAX_CELL_FILE_MB } from '../../src/utils/cellTypes.js';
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
const NO_EDITS = { success: false, error: 'Rows of this database cannot be edited in this grid. Use the SQL editor, in the language of the database.' };
const runMutation = async (sessionId, target, sql, params, numberedTable) => {
  const kind = resolveKind(target.type);
  if (NOT_SQL.has(kind)) return NO_EDITS;
  const run = (text) => (sessionId
    ? txnExec(sessionId, text, params)
    : executeQuery(target, text, { readOnly: false, params }));
  if (kind !== 'mssql') return run(sql);
  // Asked for, because the count and the number that arrive by themselves include a trigger's.
  const asked = `${sql}; SELECT @@ROWCOUNT AS n, CAST(SCOPE_IDENTITY() AS bigint) AS id`;
  const r = await run(numberedTable ? withNumbers(numberedTable, asked) : asked);
  if (r.success) { const { n, id } = r.rows[0]; Object.assign(r, { affected: n, rowCount: n, insertId: id }); }
  return r;
};

/**
 * put(column, value, bind): the SQL that stands for a value being written.
 *
 * MySQL has to be told the column's type for two kinds of value. A text goes
 * into BIT as its bytes, so '6' is stored as 54. And a time written with a T and
 * a Z, as a copy from PostgreSQL has it, is refused.
 *
 * QuestDB reads the 1 that SQLite and MySQL have for yes as no.
 */
async function valueWriter(kind, target, schema, table) {
  if (kind === 'questdb') {
    const r = await executeQuery(target, `SELECT "column" AS c FROM table_columns('${String(table).replaceAll("'", "''")}') WHERE type = 'BOOLEAN'`, { readOnly: true });
    const yesNo = new Set((r.rows || []).map((x) => x.c));
    return (col, v, bind) => bind(yesNo.has(col) && v != null ? /^(1|t|true|y|yes)$/i.test(v) : v);
  }
  if (kind === 'mssql') {
    // SQL Server numbers these itself unless told otherwise, one table at a time.
    const r = await executeQuery(target, 'SELECT name, is_identity AS numbered, TYPE_NAME(system_type_id) AS type FROM sys.columns WHERE object_id = OBJECT_ID(@p0)', { readOnly: true, params: [qualifiedTable(kind, schema, table)] });
    const known = new Map((r.rows || []).map((x) => [x.name.toLowerCase(), x]));
    const put = (col, v, bind) => {
      if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d/.test(v)) return bind(v);
      // PostgreSQL writes +00 where this server wants +00:00.
      const at = bind(/[ T][\d:.]+[+-]\d\d$/.test(v) ? `${v}:00` : v);
      // The old types refuse a text with more than three decimals.
      return /^(small)?datetime$/.test(known.get(String(col).toLowerCase())?.type) ? `CAST(${at} AS datetimeoffset)` : at;
    };
    put.numbered = (columns) => columns.some((c) => known.get(String(c).toLowerCase())?.numbered);
    return put;
  }
  if (kind !== 'mysql') return (_col, v, bind) => bind(v);
  const r = await executeQuery(target,
    'SELECT column_name AS c, data_type AS t FROM information_schema.columns WHERE table_schema = COALESCE(?, DATABASE()) AND table_name = ?',
    { readOnly: true, params: [schema || null, table] });
  const types = new Map((r.rows || []).map((x) => [String(x.c).toLowerCase(), String(x.t).toLowerCase()]));
  return (col, v, bind) => {
    const type = types.get(String(col).toLowerCase());
    if (type === 'bit' && !Buffer.isBuffer(v)) return `CAST(${bind(v)} AS UNSIGNED)`;
    const iso = v instanceof Date ? v.toISOString() : v;
    if (/^(date|datetime|timestamp)$/.test(type) && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(iso)) {
      const utc = bind(iso.slice(0, -1).replace('T', ' '));
      // A TIMESTAMP is a moment, read in the session's zone. The others keep UTC.
      return type === 'timestamp' ? `CONVERT_TZ(${utc}, '+00:00', @@session.time_zone)` : utc;
    }
    return bind(v);
  };
}

/** What a copy INTO such a database is answered with, or null. */
const cannotCopyInto = (kind) => (NOT_SQL.has(kind)
  ? 'Rows cannot be copied into this database from here. They can be copied out of it.' : null);

// The first `limit` rows of a source that no SELECT can read.
const readSource = (target, schema, table, limit) => browseTable(target, { schema, table, filters: [], terms: [], oldestFirst: true, limit, offset: 0 });

// txnExec reports `affected` directly; executeQuery needs per-engine normalizing.
const affectedOf = (sessionId, kind, result) =>
  (sessionId ? (result.affected ?? 0) : affectedFrom(kind, result));

// ── Dialect-correct, injection-safe identifier quoting ──────────────────────
// Values are ALWAYS parameterized; only object names are quoted here, and every
// dialect's own quote char is doubled/escaped so a crafted name can't break out.
export function quoteIdent(kind, name) {
  const s = String(name ?? '');
  switch (kind) {
    case 'databricks':
    case 'mysql':  return '`' + s.replaceAll('`', '``') + '`';
    case 'bigquery': return '`' + s.replace(/[\\`]/g, '\\$&') + '`';   // a backslash escapes there, and nothing is doubled
    case 'mssql':  return '[' + s.replaceAll(']', ']]') + ']';
    default:       return '"' + s.replaceAll('"', '""') + '"'; // postgres, sqlite, oracle, snowflake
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
    // These engines have no LIKE for a date, a UUID or JSON, and the grid sends
    // one for each of them. On a text column the cast changes nothing.
    const as = { postgres: 'text', duckdb: 'text', questdb: 'varchar', snowflake: 'varchar', bigquery: 'string', databricks: 'string' }[kind];
    if (op === 'LIKE' && as) {
      clauses.push(`CAST(${col} AS ${as}) LIKE ${bind(f.value)}`);
    } else if (NULL_OPS.has(op)) {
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
    case 'mssql':  return 1000;   // 2100 are allowed, but take twice as long to prepare
    case 'sqlite': return 900;   // conservative floor across SQLite builds
    case 'bigquery': return 10000;
    case 'databricks': return 250;   // no limit is documented, so keep it low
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
function buildInsertStatements(kind, { schema, table, columns, rows, chunkSize = 500, nullEmpty = false, mode = 'insert', keyColumns = [], put }) {
  const from = qualifiedTable(kind, schema, table);
  // "update" is not an INSERT at all — one statement per row, keyed.
  if (mode === 'update') {
    return buildUpdateStatements(kind, { from, columns, rows, keyColumns, nullEmpty, put });
  }
  if (kind === 'mssql') {
    return buildMssqlInserts({ from, columns, rows, keyColumns, nullEmpty, put, mode, cap: paramCap(kind), numbered: put.numbered?.(columns) });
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
        return put(col, v, bind);
      });
      return `(${vals.join(', ')})`;
    }).join(', ');
    statements.push({ sql: `INSERT INTO ${from} (${colList}) VALUES ${tuples}${tail}`, params, count: batch.length });
  }
  return statements;
}

async function bulkInsertRows(target, kind, opts) {
  if (NOT_SQL.has(kind)) return { success: false, result: NO_EDITS, inserted: 0 };
  if (kind === 'mssql') target = { ...target, pooled: 1 };   // not a new sign-in for every batch
  const put = opts.put ?? await valueWriter(kind, target, opts.schema, opts.table);
  const statements = buildInsertStatements(kind, { ...opts, put });
  let inserted = 0;
  for (const s of statements) {
    const result = await executeQuery(target, s.sql, { readOnly: false, params: s.params });
    if (!result.success) return { success: false, result, inserted };
    // SQL Server also counts the rows a trigger wrote.
    inserted += (kind !== 'mssql' && affectedFrom(kind, result)) || s.count;
  }
  return { success: true, inserted };
}

// ── POST /snapshot — one connection that sees one moment, for a backup ───────
// /rows reads through it when given its id. Engines without one say so, and the
// backup then reads as it did and warns about tables with no key.
router.post('/snapshot', async (req, res) => {
  try {
    const { connectionId, database } = req.body || {};
    const conn = connectionId && loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    res.json(await openTxnSession(withDatabase(conn, database), { snapshot: true }));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/snapshot-end', async (req, res) => {
  try { res.json(await txnEnd(String(req.body?.sessionId || ''), 'rollback')); }
  catch (err) { res.status(500).json({ success: false, error: err.message }); }
});

// ── POST /rows — paginated / sorted / filtered browse ───────────────────────
router.post('/rows', async (req, res) => {
  try {
    const { connectionId, database, schema, table, orderBy, orderDir, orderList, filters, snapshot } = req.body;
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

    // ORDER BY: quote every column (injection-safe) + whitelist each direction.
    //
    // `orderList` is the multi-column form — "by country, then by name within
    // it" — which one orderBy cannot express. `orderBy` stays supported so
    // saved layouts and older callers keep working.
    let order = '';
    const terms = Array.isArray(orderList) && orderList.length
      ? orderList
      : (orderBy ? [{ col: orderBy, dir: orderDir }] : []);
    // Cap the depth: an unbounded list is a way to make the server build an
    // arbitrarily large statement.
    const sorted = terms.filter((t) => t && t.col).slice(0, 8)
      .map((t) => ({ col: String(t.col), dir: String(t.dir || '').toUpperCase() === 'DESC' ? 'DESC' : 'ASC' }));
    // `tieBreak` is the table's key: rows that sort alike would otherwise change places
    // between two pages, and one is read twice while another is never read.
    const ties = [...new Set((Array.isArray(req.body.tieBreak) ? req.body.tieBreak : []).slice(0, 16).map(String))]
      .filter((c) => c && !sorted.some((t) => t.col === c)).map((col) => ({ col, dir: 'ASC' }));
    const all = [...sorted, ...ties];
    if (all.length) order = ` ORDER BY ${all.map((t) => `${quoteIdent(kind, t.col)} ${t.dir}`).join(', ')}`;

    if (NOT_SQL.has(kind)) {
      const usable = (Array.isArray(filters) ? filters : []).filter((f) => f?.col)
        .map((f) => ({ col: String(f.col), op: String(f.op || '=').toUpperCase(), value: f.value }))
        .filter((f) => VALUE_OPS.has(f.op) || NULL_OPS.has(f.op));
      const r = await browseTable(target, { schema, table, filters: usable, terms: sorted, limit: pageSize, offset });
      return r.success ? res.json({ ...r, page, pageSize }) : sendFailure(res, target, r);
    }
    const where = buildWhere(kind, bind, filters);

    // Paging clause is dialect-specific. Limit/offset are validated integers.
    const read = (text, values) => (snapshot
      ? txnExec(String(snapshot), text, values)
      : executeQuery(target, text, { readOnly: true, params: values }));
    // A table with no key: pages of an unsorted read can repeat or skip rows, so one statement
    // is read once through, a page at a time.
    if (snapshot && req.body.whole && !params.length) {
      // No more rows than the backup will take: what is left unread has to be read or dropped.
      const cap = toInt(req.body.cap, 0);
      const part = await txnRead(String(snapshot), `SELECT * FROM ${from}${Number.isSafeInteger(cap) && cap > 0 ? ` LIMIT ${cap}` : ''}`, pageSize, page);
      return part.success ? res.json({ success: true, rows: part.rows, page, pageSize }) : sendFailure(res, target, part);
    }
    let sql;
    if (kind === 'mssql') {
      // OFFSET/FETCH requires an ORDER BY; supply a stable no-op when none given.
      const ord = order || ' ORDER BY (SELECT NULL)';
      sql = `SELECT * FROM ${from}${where}${ord} OFFSET ${bind(offset)} ROWS FETCH NEXT ${bind(pageSize)} ROWS ONLY`;
    } else if (kind === 'questdb') {
      const cols = await executeQuery(target, `SELECT * FROM table_columns('${String(table).replace(/'/g, "''")}')`, { readOnly: true });
      if (!cols.success) return sendFailure(res, target, cols);
      const { timeColumn, wrap } = questdbPage(cols.rows);
      // Newest first unless the user sorted: that is the end people look at.
      const ord = order || (timeColumn ? ` ORDER BY ${quoteIdent(kind, timeColumn)} DESC` : '');
      sql = wrap(`SELECT * FROM ${from}${where}${ord} ${pageClause(kind, pageSize, offset)}`);
    } else if (LITERAL_LIMIT.has(kind)) {
      sql = `SELECT * FROM ${from}${where}${order} ${pageClause(kind, pageSize, offset)}`;
    } else {
      sql = `SELECT * FROM ${from}${where}${order} LIMIT ${bind(pageSize)} OFFSET ${bind(offset)}`;
    }

    const result = await read(sql, params);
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

// The body of a row being saved. A file in a cell travels as base64 (4 characters for 3 bytes),
// beside the rest of the row. server/index.js leaves these two bodies unread until here.
const parseRow = express.json({ limit: Math.ceil(MAX_CELL_FILE_MB * 1.4) + 'mb' });
const rowBody = (req, res, next) => parseRow(req, res, (err) => (err?.status === 413
  ? res.status(413).json({ success: false, error: `This row is too large to save. A file in a cell may be at most ${MAX_CELL_FILE_MB} MB.` })
  : next(err)));

// ── POST /update — parameterized UPDATE by primary key ──────────────────────
router.post('/update', rowBody, async (req, res) => {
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
    const put = await valueWriter(kind, target, schema, table);
    const setClause = changeCols.map((c) => `${quoteIdent(kind, c)} = ${put(c, changes[c], bind)}`).join(', ');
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
router.post('/insert', rowBody, async (req, res) => {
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
    const put = await valueWriter(kind, target, schema, table);
    const valList = cols.map((c) => put(c, values[c], bind)).join(', ');
    const returning = kind === 'postgres' ? ' RETURNING *' : '';
    const sql = `INSERT INTO ${from} (${colList}) VALUES (${valList})${returning}`;

    const result = await runMutation(sessionId, target, sql, params, put.numbered?.(cols) && from);
    if (!result.success) return sendFailure(res, target, result);
    const out = { success: true, affected: affectedOf(sessionId, kind, result), ms: result.ms };
    if (kind === 'postgres' && result.rows?.[0]) out.row = result.rows[0];
    if (kind === 'sqlite' && result.rows?.[0]?.lastInsertRowid != null) out.insertId = result.rows[0].lastInsertRowid;
    if ((kind === 'mysql' || kind === 'mssql') && result.insertId != null) out.insertId = result.insertId;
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

    if (cannotCopyInto(tgtKind)) return res.status(400).json({ success: false, error: cannotCopyInto(tgtKind) });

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
      sourceEngine: srcKind,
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
    const dialect = { postgres: 'postgresql', mysql: 'mysql', mssql: 'mssql', oracle: 'oracle', sqlite: 'sqlite', questdb: 'questdb' }[tgtKind] || 'postgresql';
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
        const read = NOT_SQL.has(srcKind) ? await readSource(srcTarget, step.schema, step.table, cap + 1)
          : await executeQuery(srcTarget, `SELECT ${sel} FROM ${from}`, { readOnly: true });
        if (!read.success) { results.push({ ...rowsCopied, error: read.error }); break; }
        // Coerced, not just projected: a jsonb column arrives as a parsed
        // object and an array column as a JavaScript array, neither of which
        // most drivers can bind.
        const rows = (read.rows || []).slice(0, cap)
          .map((r) => coerceRow(cols.map((c) => r[c]), tgtKind));
        if (rows.length) {
          const put = await valueWriter(tgtKind, tgtTarget, outSchema, step.table);
          const stmts = buildInsertStatements(tgtKind, { schema: outSchema, table: step.table, columns: cols, rows, put });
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

    if (cannotCopyInto(tgtKind)) return res.status(400).json({ success: false, error: cannotCopyInto(tgtKind) });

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
    // What no SELECT can read is read once, from the start.
    const orderCols = NOT_SQL.has(srcKind) ? [] : await transferOrderColumns(srcTarget, sourceSchema, sourceTable, probeCeiling);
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
        sql = `SELECT ${colSel} FROM ${srcFrom}${orderSql} ${LITERAL_LIMIT.has(srcKind) ? pageClause(srcKind, want, offset) : `LIMIT ${bind(want)} OFFSET ${bind(offset)}`}`;
      }
      return { sql, params };
    };

    // Optional truncate (TRUNCATE, or DELETE on SQLite which has none, and on
    // MySQL, whose TRUNCATE commits by itself and cannot be rolled back). It rides
    // inside the FIRST page's transaction so a failure there cannot leave the
    // target emptied and unfilled — the guarantee the single-shot version gave.
    const tgtFrom = qualifiedTable(tgtKind, targetSchema, targetTable);
    const truncStmt = truncate
      ? { sql: tgtKind === 'sqlite' || tgtKind === 'mysql' ? `DELETE FROM ${tgtFrom}` : `TRUNCATE TABLE ${tgtFrom}`, params: [] }
      : null;

    const put = await valueWriter(tgtKind, tgtTarget, targetSchema, targetTable);
    // Write one page atomically. Each batch is all-or-nothing; across pages it
    // cannot be, which is the honest cost of being able to move a table larger
    // than memory, and why `atomic` below is false as soon as there are two.
    const writePage = async (rows, withTruncate) => {
      const stmts = [
        ...(withTruncate && truncStmt ? [truncStmt] : []),
        ...buildInsertStatements(tgtKind, { schema: targetSchema, table: targetTable, columns: tgtCols, rows, put }),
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
      const out = await bulkInsertRows(tgtTarget, tgtKind, { schema: targetSchema, table: targetTable, columns: tgtCols, rows, put });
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
      // No key to page by, so this is the one read of the whole copy.
      const readRes = NOT_SQL.has(srcKind) ? await readSource(srcTarget, sourceSchema, sourceTable, want)
        : await executeQuery(srcTarget, q.sql, { readOnly: true, params: q.params });
      // A failure after page 1 has already committed rows; report the partial
      // count rather than implying nothing moved.
      if (!readRes.success) return sendFailure(res, srcTarget, readRes, pages ? { copied, pages } : {});

      // Rows come back keyed by the source column name; project into arrays.
      const batch = (readRes.rows || []).map((r) => srcCols.map((c) => r[c]))
        // These have true and false, objects and lists, which most drivers cannot bind.
        .map((row) => (NOT_SQL.has(srcKind) ? coerceRow(row, tgtKind) : row));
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
    if (isWrite && !writesAllowed()) {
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
    if (isWrite && !writesAllowed()) {
      return res.status(403).json({ success: false, code: 'READ_ONLY', error: 'This writes to the database. Start with ALLOW_DB_WRITES=1 to allow it.' });
    }
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    if (resolveKind(conn.type) !== 'redis') return res.status(400).json({ success: false, error: 'This operation is for Redis connections.' });
    // withConn opens the connection's SSH tunnel or proxy, as the watch does.
    res.json(await withConn(conn, (c) => redisTypeOp(c, req.body, !isWrite)));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
