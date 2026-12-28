import { Router } from 'express';
import { executeQuery, resolveKind, introspectSchema } from '../drivers.js';
import { classifyConnectionError } from '../connectionErrors.js';
import { loadConnection, withDatabase, quoteIdent, qualifiedTable, makeBinder } from './data.js';

// Full-text-ish search across every table's text columns (DBeaver's "search in
// tables"). Values are ALWAYS parameterized; only object names are quoted. Scoped
// to engines with clean positional binds + LIMIT (pg/mysql/sqlite).
const router = Router();

const TEXTISH = /char|symbol|text|uuid|json|enum|clob|xml|inet|cidr|name|string/i;
const SUPPORTED = new Set(['postgres', 'questdb', 'mysql', 'mssql', 'sqlite']);

// POST /  { connectionId, term, database?, perTable?, maxTables? }
router.post('/', async (req, res) => {
  try {
    const { connectionId, term, database } = req.body || {};
    const needle = String(term ?? '').trim();
    if (!connectionId) return res.status(400).json({ success: false, error: 'connectionId is required' });
    if (!needle) return res.status(400).json({ success: false, error: 'Search term is required' });
    if (needle.length > 500) return res.status(400).json({ success: false, error: 'Search term too long' });

    const perTable = Math.min(Math.max(Number(req.body?.perTable) || 20, 1), 200);
    const maxTables = Math.min(Math.max(Number(req.body?.maxTables) || 300, 1), 2000);

    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    if (!SUPPORTED.has(kind)) {
      return res.status(200).json({ success: false, error: `Cross-table search isn't supported for ${conn.type} yet (PostgreSQL, MySQL, SQL Server and SQLite only).`, diagnostics: { code: 'UNSUPPORTED', title: 'Search not supported', detail: `${conn.type}`, hints: ['Use the SQL Editor for targeted queries.'] } });
    }

    const target = withDatabase(conn, database);
    const intro = await introspectSchema(target);
    if (!intro.success) {
      const diagnostics = intro.diagnostics || classifyConnectionError(intro.error, conn);
      return res.status(200).json({ success: false, error: intro.error, diagnostics });
    }

    const like = (kind === 'postgres' || kind === 'questdb' || kind === 'duckdb') ? 'ILIKE' : 'LIKE'; // pg/duckdb LIKE is case-sensitive; others already fold ASCII
    const tables = (intro.tables || []).slice(0, maxTables);
    const matches = [];
    let searched = 0;
    let errors = 0;

    for (const t of tables) {
      const textCols = (t.columns || []).filter((c) => TEXTISH.test(String(c.type || ''))).map((c) => c.name);
      if (!textCols.length) continue;
      searched += 1;
      const { params, bind } = makeBinder(kind);
      // (SQL Server has no LIKE for xml.)
      const text = (c) => (kind === 'mssql' ? `CAST(${quoteIdent(kind, c)} AS nvarchar(max))` : quoteIdent(kind, c));
      const where = textCols.map((c) => `${text(c)} ${like} ${bind(`%${needle}%`)}`).join(' OR ');
      const ref = qualifiedTable(kind, t.schema, t.name);
      const sql = kind === 'mssql' ? `SELECT TOP (${perTable}) * FROM ${ref} WHERE ${where}` : `SELECT * FROM ${ref} WHERE ${where} LIMIT ${perTable}`;
      const r = await executeQuery(target, sql, { readOnly: true, params });
      if (!r.success) { errors += 1; continue; } // skip tables we can't read (perms, odd types)
      if (r.rows && r.rows.length) {
        matches.push({ schema: t.schema, table: t.name, columns: textCols, rowCount: r.rows.length, rows: r.rows });
      }
    }

    res.json({
      success: true,
      term: needle,
      matches,
      tablesSearched: searched,
      tablesTotal: (intro.tables || []).length,
      truncated: (intro.tables || []).length > maxTables,
      skippedErrors: errors,
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
