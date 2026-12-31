import { Router } from 'express';
import { getDb } from '../db.js';
import { executeQuery, cancelQuery, resolveKind, openTxnSession, txnExec, txnEnd, explainMssql, withConn } from '../drivers.js';
import { writesAllowed, sessionSafe } from '../writeGate.js';
import { decryptConnSecrets } from '../crypto.js';
import { NOT_SQL } from '../../src/utils/engineCatalog.js';
import { dialectOf } from '../../src/utils/translateDialects.js';

const router = Router();

// Keywords that mutate data or schema. Anywhere these appear as a statement
// keyword (not just at the start) the query is rejected, so CTE-wrapped writes
// (`WITH x AS (...) DELETE ...`) and stored-procedure calls can't slip through.
// `REPLACE` is only a write as `REPLACE INTO` (MySQL); the bare word is also a
// standard string function (REPLACE(col,'a','b')) that must stay readable.
const WRITE_KEYWORD = /\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER|CREATE|MERGE|GRANT|REVOKE|RENAME|EXEC|EXECUTE|CALL|COMMIT|ROLLBACK)\b|\bREPLACE\s+INTO\b|\bSELECT\b[\s\S]*\bINTO\b/i;

// Remove comments and string/identifier literals so keywords *inside* string
// values (e.g. WHERE note = 'please update') don't trigger a false positive and,
// conversely, so `;`-separated statements hidden in comments are still caught.
function sanitizeForGuard(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')   // block comments
    .replace(/--.*$/gm, ' ')             // line comments
    .replace(/'(?:''|[^'])*'/g, "''")    // single-quoted strings
    .replace(/"(?:""|[^"])*"/g, '""')    // double-quoted identifiers/strings
    .replace(/`(?:[^`])*`/g, '``');      // backtick identifiers (mysql)
}

// Reject anything that isn't a single read statement. This is a guard against
// destructive queries from a stray/compromised caller; real read-only intent is
// also enforced at the driver level (sqlite opens read-only).
function readOnlyViolation(sql) {
  const cleaned = sanitizeForGuard(sql).trim();
  // Disallow stacked statements: a semicolon followed by more SQL.
  const withoutTrailing = cleaned.replace(/;\s*$/, '');
  if (withoutTrailing.includes(';')) return 'Multiple statements are not allowed in read-only mode.';
  // SHOW CREATE VIEW prints a definition; the CREATE in it is not a write.
  if (WRITE_KEYWORD.test(cleaned.replace(/^SHOW\s+CREATE\b/i, 'SHOW'))) return 'Write/DDL statements are blocked in read-only mode.';
  // A statement that changes the SESSION is not a write itself, so the keyword
  // list above let it through — but PRAGMA query_only = 0, COMMIT or SET
  // default_transaction_read_only = off would each undo the read-only mode the
  // statement after it relies on. (Found by a test written from the review.)
  const safe = sessionSafe(cleaned);
  if (!safe.ok) return safe.reason;
  return null;
}

router.post('/', async (req, res) => {
  try {
    const { connectionId, sql, allowWrite, database, cancelToken, params } = req.body;
    if (!connectionId || !sql) return res.status(400).json({ success: false, error: 'connectionId and sql are required' });

    // allowWrite is honored only when the server is explicitly started in write
    // mode (ALLOW_DB_WRITES=1); a client cannot grant itself write access.
    const writesPermitted = allowWrite && writesAllowed();
    const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(connectionId);
    // Read as SQL, a Graphite target or a Flux comment can look like a write.
    // Those engines' drivers have a read-only check of their own language.
    if (!writesPermitted && !(conn && NOT_SQL.has(resolveKind(conn.type)))) {
      const violation = readOnlyViolation(sql);
      // `code` matches /admin/maintenance and /txn so every caller can render the
      // refusal as the expected read-only state instead of an error.
      if (violation) return res.status(403).json({ success: false, code: 'READ_ONLY', error: violation });
    }

    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    decryptConnSecrets(conn);

    // Defense in depth: also open the DB session read-only unless writes are
    // explicitly permitted, so a guard bypass still can't mutate data.
    // `database` optionally retargets the query to a sibling database on the
    // same server (chosen via /api/schema/databases).
    const target = database ? { ...conn, database } : conn;
    const result = await executeQuery(target, sql, {
      readOnly: !writesPermitted,
      cancelToken: typeof cancelToken === 'string' ? cancelToken : undefined,
      // Bind parameters. The driver layer has always threaded these; the
      // console had no way to send them, so people pasted literals in — which
      // is also how a value containing a quote becomes a syntax error.
      ...(Array.isArray(params) && params.length ? { params } : {}),
    });
    // `result.cancelled` (when the user cancelled mid-run) passes through as-is.
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /cancel — cancel a running query by its cancelToken. `cancelled:false`
// means the token is unknown/already finished or the engine can't cancel;
// that is a normal outcome, not an error.
router.post('/cancel', async (req, res) => {
  try {
    const { cancelToken } = req.body || {};
    if (!cancelToken || typeof cancelToken !== 'string') {
      return res.status(400).json({ success: false, error: 'cancelToken is required' });
    }
    res.json({ success: true, ...(await cancelQuery(cancelToken)) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Dialect-aware EXPLAIN prefix. Never ANALYZE (that would execute the query) and
// never mutate — this stays a strictly read-only planner request. Postgres uses
// FORMAT JSON so the plan can be rendered as a visual tree; sqlite's QUERY PLAN
// is already a parent-linked tree; mysql stays tabular/text.
function explainWrap(kind, sql, analyze = false) {
  switch (kind) {
    case 'postgres':
      // ANALYZE genuinely RUNS the query — that is the point, it is the only way
      // to get actual row counts and timings instead of the planner's guesses.
      // The caller has to opt in, and the read-only guard still applies.
      return analyze
        ? { sql: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, shape: 'pgjson', ran: true }
        : { sql: `EXPLAIN (ANALYZE false, FORMAT JSON) ${sql}`, shape: 'pgjson' };
    case 'mysql':
      // EXPLAIN ANALYZE arrived in MySQL 8.0.18; older servers reject it, and
      // the error names the version, which is a clearer answer than hiding it.
      return analyze
        ? { sql: `EXPLAIN ANALYZE ${sql}`, shape: 'text', ran: true }
        : { sql: `EXPLAIN ${sql}`, shape: 'text' };
    case 'sqlite':
      // SQLite has no actual-plan mode at all; EXPLAIN QUERY PLAN is the whole
      // story, so an ANALYZE request quietly returns the same thing.
      return { sql: `EXPLAIN QUERY PLAN ${sql}`, shape: 'sqlite' };
    case 'questdb':
      return { sql: `EXPLAIN ${sql}`, shape: 'text' };
    case 'duckdb':
      return analyze
        ? { sql: `EXPLAIN ANALYZE ${sql}`, shape: 'text', ran: true }
        : { sql: `EXPLAIN ${sql}`, shape: 'text' };
    case 'mssql':
      // SHOWPLAN / STATISTICS must be the only statement in their batch, so this
      // cannot be a single wrapped string — it runs as two statements on ONE
      // session. See sessionPlan below.
      return { session: true, shape: 'mssql', ran: analyze };
    case 'oracle':
      // Oracle plans the statement into PLAN_TABLE, then you read it back.
      return { session: true, shape: 'oracle', ran: false };
    default:
      return { unsupported: `EXPLAIN is not supported for ${kind}.` };
  }
}

/**
 * Plan on an engine that needs several statements on the SAME connection.
 *
 * SQL Server's SHOWPLAN and Oracle's EXPLAIN PLAN both set or write state that
 * a second, separate connection would not see — so this borrows a transaction
 * session, runs the statements on it, and always rolls back.
 */
async function sessionPlan(conn, sql, wrap) {
  if (wrap.shape === 'mssql') return explainMssql(conn, sql, { analyze: wrap.ran });
  const opened = await openTxnSession(conn, { readOnly: true });   // a plan never writes
  if (!opened?.success) return { success: false, error: opened?.error || 'Could not open a session for the plan.' };
  const sid = opened.sessionId;
  try {
    const planned = await txnExec(sid, `EXPLAIN PLAN FOR ${sql}`);
    if (!planned.success) return planned;
    return await txnExec(sid, 'SELECT plan_table_output AS plan FROM TABLE(DBMS_XPLAN.DISPLAY())');
  } finally {
    // Never commit: an ANALYZE runs the statement, and a plan request must not
    // leave anything behind even when the statement had side effects.
    await txnEnd(sid, 'rollback').catch(() => {});
  }
}

// Normalize a Postgres FORMAT JSON plan node into a uniform tree node.
function pgNode(p) {
  if (!p || typeof p !== 'object') return null;
  const rel = p['Relation Name'];
  const idx = p['Index Name'];
  let label = p['Node Type'] || 'Node';
  if (rel) label += ` on ${rel}`;
  if (idx) label += ` using ${idx}`;
  const detail = [];
  if (p['Join Type']) detail.push(`${p['Join Type']} Join`);
  if (p['Hash Cond']) detail.push(`Hash Cond: ${p['Hash Cond']}`);
  if (p['Merge Cond']) detail.push(`Merge Cond: ${p['Merge Cond']}`);
  if (p['Index Cond']) detail.push(`Index Cond: ${p['Index Cond']}`);
  if (p['Recheck Cond']) detail.push(`Recheck Cond: ${p['Recheck Cond']}`);
  if (p['Filter']) detail.push(`Filter: ${p['Filter']}`);
  if (p['Sort Key']) detail.push(`Sort Key: ${[].concat(p['Sort Key']).join(', ')}`);
  return {
    label,
    cost: p['Total Cost'] != null ? Number(p['Total Cost']) : null,
    rows: p['Plan Rows'] != null ? Number(p['Plan Rows']) : null,
    width: p['Plan Width'] != null ? Number(p['Plan Width']) : null,
    detail,
    children: Array.isArray(p.Plans) ? p.Plans.map(pgNode).filter(Boolean) : [],
  };
}

// Build a uniform plan tree from a raw driver result per engine shape.
// Returns { tree: [rootNodes] | null, text: string }.
function normalizePlan(shape, result) {
  const rows = result.rows || [];
  const fields = result.fields || [];
  const textFromRows = () => rows
    .map((r) => (fields.length === 1 ? r[fields[0]] : Object.values(r).join('  ')))
    .join('\n');

  if (shape === 'pgjson') {
    // pg returns one row, column "QUERY PLAN", holding a JSON array (string or parsed).
    let raw = rows[0] ? rows[0][fields[0]] : null;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { raw = null; } }
    const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    const tree = arr.map((entry) => pgNode(entry.Plan || entry)).filter(Boolean);
    const toText = (n, d = 0) => `${'  '.repeat(d)}${n.label}` +
      (n.cost != null ? `  (cost=${n.cost} rows=${n.rows})` : '') +
      n.detail.map((x) => `\n${'  '.repeat(d + 1)}${x}`).join('') +
      n.children.map((c) => `\n${toText(c, d + 1)}`).join('');
    return { tree: tree.length ? tree : null, text: tree.map((n) => toText(n)).join('\n') || '(no plan)' };
  }

  if (shape === 'mssql') {
    // SHOWPLAN_XML / STATISTICS XML return one row holding an XML document.
    // Rendering that as a tree needs an XML parser the server does not have, so
    // the XML is handed over as text and labelled honestly rather than being
    // half-parsed into something misleading.
    const xml = rows[0] ? String(Object.values(rows[0])[0] ?? '') : '';
    return { tree: null, text: xml || '(no plan returned)' };
  }

  if (shape === 'oracle') {
    // DBMS_XPLAN.DISPLAY already returns the formatted plan, one line per row.
    return { tree: null, text: textFromRows() || '(no plan returned)' };
  }

  if (shape === 'sqlite') {
    // rows: { id, parent, notused, detail }. parent 0 = root.
    const byId = new Map();
    rows.forEach((r) => byId.set(r.id, { label: r.detail, cost: null, rows: null, width: null, detail: [], children: [] }));
    const roots = [];
    rows.forEach((r) => {
      const node = byId.get(r.id);
      const parent = byId.get(r.parent);
      if (parent) parent.children.push(node); else roots.push(node);
    });
    return { tree: roots.length ? roots : null, text: textFromRows() };
  }

  // text/tabular engines: no tree.
  return { tree: null, text: textFromRows() };
}

// POST /translate — the same query in another engine's language. Nothing is run.
router.post('/translate', async (req, res) => {
  const { sql, from, to, columns, connectionId } = req.body ?? {};
  if (typeof sql !== 'string' || !sql.trim()) return res.status(400).json({ success: false, error: 'sql is required' });
  if (sql.length > 100_000) return res.status(413).json({ success: false, error: 'The query is too long to translate (100,000 characters at most).' });
  const [a, b] = [from, to].map((type) => (typeof type === 'string' ? dialectOf(type) : undefined));
  if (!a || !b) return res.status(400).json({ success: false, error: 'There is no translator between these two.' });
  try {
    // Loaded on first use: it is a large WebAssembly module.
    const [{ hasRules }, { translateAny, forServer }] = await Promise.all([import('../translate.js'), import('../translateOther.js')]);
    const known = Array.isArray(columns) ? columns.filter((c) => Array.isArray(c) && c.length >= 2 && c.length <= 4 && c.every((x) => typeof x === 'string')).slice(0, 5000) : [];
    // A connected InfluxDB is asked its version. When it does not answer, the query is translated as for any.
    let influx;
    if (connectionId && [a, b].some((d) => d.language === 'influxql')) {
      const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(connectionId);
      if (conn?.type === 'influxdb') {
        decryptConnSecrets(conn);
        influx = (await withConn(conn, (c) => import('../drivers/timeseries.js').then((m) => m.influxMajor(c)))).major;
      }
    }
    const out = translateAny(sql, a, b, { columns: known, influx });
    const [x, y] = forServer(sql, a, b, influx);
    const both = (test) => test(x) && test(y);
    const level = !both((d) => d.language || (d.dialect !== 'generic' && hasRules(d.dialect))) ? 'syntax' : (x.dialect ?? x.language) === (y.dialect ?? y.language) ? 'same' : both((d) => d.ran) ? 'ran' : 'rules';
    return res.json({ ...out, level, ...(y === b ? {} : { isSql: true }) });
  } catch (err) {
    return res.status(500).json({ success: false, error: `The translator could not be started: ${err.message}` });
  }
});

// POST /explain — plan a query without running it. Read-only, guarded like /.
router.post('/explain', async (req, res) => {
  try {
    const { connectionId, sql, database, analyze } = req.body;
    if (!connectionId || !sql) return res.status(400).json({ success: false, error: 'connectionId and sql are required' });

    // The wrapped query still gets the read-only guard: a write/DDL can't be
    // smuggled through EXPLAIN.
    const violation = readOnlyViolation(sql);
    if (violation) return res.status(403).json({ success: false, error: violation });

    const db = getDb();
    const conn = db.prepare('SELECT * FROM connections WHERE id=?').get(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    decryptConnSecrets(conn);

    const kind = resolveKind(conn.type);
    const wrap = explainWrap(kind, sql, !!analyze);
    if (wrap.unsupported) {
      return res.json({
        success: false,
        error: wrap.unsupported,
        diagnostics: { code: 'EXPLAIN_UNSUPPORTED', title: 'EXPLAIN not supported', detail: wrap.unsupported, hints: [wrap.unsupported] },
      });
    }

    const target = database ? { ...conn, database } : conn;
    // ANALYZE executes the statement, so it cannot run under the read-only
    // session guard the planner uses — the read-only VIOLATION check above
    // already refused anything that writes, which is the protection that matters.
    const readOnly = !(wrap.ran && writesAllowed());
    let result = wrap.session
      ? await sessionPlan(target, sql, wrap)
      : await executeQuery(target, wrap.sql, { readOnly });
    if (!result.success && kind === 'mysql' && wrap.ran) {
      // MariaDB spells it ANALYZE <statement>; MySQL's form is a syntax error there.
      const maria = await executeQuery(target, `ANALYZE ${sql}`, { readOnly });
      if (maria.success) result = maria;
    }
    if (!result.success) {
      // Servers that only speak PostgreSQL's protocol refuse FORMAT JSON but
      // still have a plain EXPLAIN.
      const plain = kind === 'postgres' && !result.code ? await executeQuery(target, `EXPLAIN ${sql}`, { readOnly: true }) : null;
      if (!plain?.success) return res.json(result);
      return res.json({ success: true, rows: plain.rows, fields: plain.fields, plan: normalizePlan('text', plain).text, planTree: null, engine: kind, ms: plain.ms, actual: false });
    }

    // Normalize into a uniform plan tree (visual) + text fallback.
    const { tree, text } = normalizePlan(wrap.shape, result);
    res.json({
      success: true, rows: result.rows, fields: result.fields,
      plan: text, planTree: tree, engine: kind, ms: result.ms,
      // Tells the UI whether these are measured numbers or the planner's guesses.
      actual: !!wrap.ran,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
