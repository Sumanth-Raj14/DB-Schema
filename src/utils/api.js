import { forget } from './schemaCache.js';

// Over http the dev server proxies /api to the API, and in a browser the app is
// served from the same origin — so a relative path is right. Electron's packaged
// build runs from file://, where a relative '/api' resolves to file:///api and
// every request fails before it leaves the renderer. There is no origin to be
// relative to, so name the API host explicitly.
const API_PORT = 3042;
const BASE = (typeof window !== 'undefined' && window.location?.protocol === 'file:')
  ? `http://localhost:${API_PORT}/api`
  : '/api';
const TOKEN_KEY = 'bbf_auth_token';

export const auth = {
  getToken() { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch { return ''; } },
  setToken(t) { forget(); try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } },
};

async function request(path, options = {}) {
  // `headers` is taken OUT of the options before they are spread. Spreading
  // them after the merged headers used to replace the merged object with the
  // caller's own, so every call that passed a header (git commit, version diff,
  // the debugger controls…) went out with no Authorization and got a 401 the
  // moment auth was turned on.
  const { allowFailure, headers: callerHeaders, ...fetchOptions } = options;
  const token = auth.getToken();
  const res = await fetch(`${BASE}${path}`, {
    ...fetchOptions,
    headers: {
      'Content-Type': 'application/json',
      ...callerHeaders,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  const data = await res.json();
  // `allowFailure` returns the full envelope even when success is false, so
  // callers can read structured fields like `diagnostics` instead of just a
  // thrown message. Used by test/introspect, which surface rich error detail.
  //
  // This also applies to HTTP error statuses: the server answers refusals with a
  // real envelope (403 { code:'READ_ONLY' }, 404 { code:… }), and throwing here
  // would strip `code` and force the UI to render an expected state as a crash.
  // Only a body that is actually an envelope short-circuits; anything else (a
  // proxy's HTML error page, an empty 500) still throws.
  const isEnvelope = data && typeof data === 'object' && 'success' in data;
  if (!res.ok) {
    if (allowFailure && isEnvelope) return data;
    throw new Error((isEnvelope && data.error) || `HTTP ${res.status}`);
  }
  if (!data.success && !allowFailure) throw new Error(data.error || 'Request failed');
  return data;
}

// A request that stays open: the server sends one JSON value per line until it ends the
// response or `signal` is aborted. Lines that arrive together are handed over together.
async function listen(path, body, { signal, onEvents }) {
  const token = auth.getToken();
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST', signal, body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (rest + decoder.decode(value, { stream: true })).split('\n');
    rest = lines.pop();
    if (lines.length) onEvents(lines.map((line) => JSON.parse(line)));
  }
}

// Bytes travel as base64: written as a list of numbers they are about four times as long.
const base64 = (bytes) => {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.slice(i, i + 0x8000));
  return btoa(text);
};
const withBytes = (body) => JSON.stringify(body, (_k, v) => (v?.type === 'Buffer' && Array.isArray(v.data) ? { type: 'Buffer', base64: base64(v.data) } : v));

export const api = {
  // Plug-ins the server loaded from its folder. A panel's `path` is framed, not fetched.
  getPlugins: () => request('/plugins'),
  pluginPanelUrl: (path) => `${BASE}/${path}`,

  // Connections
  getConnections: () => request('/connections'),
  browseFiles: (at) => request(`/connections/browse-files?at=${encodeURIComponent(at)}`, { allowFailure: true }),
  createConnection: (conn) => request('/connections', { method: 'POST', body: JSON.stringify(conn) }),
  updateConnection: (id, conn) => request(`/connections/${id}`, { method: 'PUT', body: JSON.stringify(conn) }),
  deleteConnection: (id) => request(`/connections/${id}`, { method: 'DELETE' }),
  duplicateConnection: (id) => request(`/connections/${id}/duplicate`, { method: 'POST' }),
  testConnection: (id) => request(`/connections/test/${id}`, { method: 'POST', allowFailure: true }),
  testConnectionData: (conn) => request('/connections/test', { method: 'POST', body: JSON.stringify(conn), allowFailure: true }),

  // SQLCipher: whether a SQLite file is encrypted, and encrypt / re-key / decrypt.
  sqliteEncryption: (id) => request(`/connections/${id}/encryption`, { allowFailure: true }),
  setSqliteEncryption: (id, body) => request(`/connections/${id}/encryption`, { method: 'POST', body: JSON.stringify(body), allowFailure: true }),

  // Servers announced on the network or running beside the API.
  discoverServers: () => request('/discover', { allowFailure: true }),

  // One file of the in-browser Python that report scripts use, as bytes.
  pythonRuntimeFile: async (name) => {
    const token = auth.getToken();
    const res = await fetch(`${BASE}/python-runtime/${name}`, token ? { headers: { Authorization: `Bearer ${token}` } } : {});
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error || `HTTP ${res.status}`);
    return res.arrayBuffer();
  },

  // Query (allowFailure so callers can read structured errors/diagnostics)
  executeQuery: (connectionId, sql, opts = {}) =>
    request('/query', { method: 'POST', body: JSON.stringify({ connectionId, sql, allowWrite: !!opts.allowWrite, ...(opts.params?.length ? { params: opts.params } : {}), ...(opts.database ? { database: opts.database } : {}), ...(opts.cancelToken ? { cancelToken: opts.cancelToken } : {}) }), allowFailure: true }),
  // Cancel a running query by the cancelToken passed to executeQuery.
  cancelQuery: (cancelToken) =>
    request('/query/cancel', { method: 'POST', body: JSON.stringify({ cancelToken }), allowFailure: true }),

  // One point-in-time server-health snapshot (dashboard polls this).
  serverMetrics: (connectionId, database = '') =>
    request('/admin/metrics', { method: 'POST', body: JSON.stringify({ connectionId, ...(database ? { database } : {}) }), allowFailure: true }),

  // ── Manual-commit editing sessions (DataGrip transaction mode) ──────────────
  // The server holds a dedicated connection open in a transaction between calls;
  // every session ends in commit/rollback (or an idle-timeout rollback).
  txnBegin: (connectionId, database = '') =>
    request('/txn/begin', { method: 'POST', body: JSON.stringify({ connectionId, ...(database ? { database } : {}) }), allowFailure: true }),
  txnExec: (sessionId, sql, params) =>
    request('/txn/exec', { method: 'POST', body: JSON.stringify({ sessionId, sql, ...(params ? { params } : {}) }), allowFailure: true }),
  txnEnd: (sessionId, action) =>
    request('/txn/end', { method: 'POST', body: JSON.stringify({ sessionId, action }), allowFailure: true }),

  // Maintenance action (VACUUM/ANALYZE/REINDEX/OPTIMIZE) — requires server write mode.
  runMaintenance: ({ connectionId, database, action, table, schema }) =>
    request('/admin/maintenance', { method: 'POST', body: JSON.stringify({ connectionId, ...(database ? { database } : {}), action, ...(table ? { table } : {}), ...(schema ? { schema } : {}) }), allowFailure: true }),

  // Read the database server's own log. Called with no source to discover what
  // this engine offers; a permission failure is the normal case, so the reply
  // carries a 'needs' line saying what to grant rather than only an error.
  // PostgreSQL objects beyond tables: domains, user-defined types, LISTEN
  // channels, functions vs procedures, generated columns.
  pgObjects: (connectionId, { database } = {}) =>
    request('/admin/pg-objects', {
      method: 'POST',
      body: JSON.stringify({ connectionId, ...(database ? { database } : {}) }),
      allowFailure: true,
    }),

  serverLogs: (connectionId, { database, source } = {}) =>
    request('/admin/logs', {
      method: 'POST',
      body: JSON.stringify({ connectionId, ...(database ? { database } : {}), ...(source ? { source } : {}) }),
      allowFailure: true,
    }),

  // ── Phase 1: real SQL client ──────────────────────────────────────────────
  // EXPLAIN / execution plan for a statement (dialect-aware prefix on the server).
  // The same query in another engine's SQL → { success, sql, notes, level }. Runs nothing.
  translateQuery: ({ sql, from, to, columns, connectionId }) =>
    request('/query/translate', { method: 'POST', body: JSON.stringify({ sql, from, to, columns, connectionId }), allowFailure: true }),
  explainQuery: (connectionId, sql, opts = {}) =>
    request('/query/explain', { method: 'POST', body: JSON.stringify({ connectionId, sql, ...(opts.database ? { database: opts.database } : {}) }), allowFailure: true }),

  // Query history (server-persisted in the app DB). record() is best-effort.
  listHistory: (connectionId) => request(`/history${connectionId ? `?connectionId=${connectionId}` : ''}`, { allowFailure: true }),
  recordHistory: (entry) => request('/history', { method: 'POST', body: JSON.stringify(entry), allowFailure: true }),
  clearHistory: (connectionId) => request(`/history${connectionId ? `?connectionId=${connectionId}` : ''}`, { method: 'DELETE', allowFailure: true }),

  // Data grid — safe, parameterized CRUD against a live table. The server builds
  // parameterized statements (dialect-aware identifier quoting), so no raw SQL
  // from the client. opts: { database, schema, table, page, pageSize, orderBy, orderDir, filters:[{col,op,value}] }.
  fetchRows: (connectionId, opts) =>
    request('/data/rows', { method: 'POST', body: JSON.stringify({ connectionId, ...opts }), allowFailure: true }),
  // Pass opts.sessionId (from txnBegin) to run the mutation INSIDE an open
  // manual-commit transaction instead of autocommitting it.
  updateRow: (connectionId, opts) => // opts: { database, schema, table, pk:{col:val}, changes:{col:val}, sessionId? }
    request('/data/update', { method: 'POST', body: withBytes({ connectionId, ...opts }), allowFailure: true }),
  insertRow: (connectionId, opts) => // opts: { database, schema, table, values:{col:val}, sessionId? }
    request('/data/insert', { method: 'POST', body: withBytes({ connectionId, ...opts }), allowFailure: true }),
  deleteRow: (connectionId, opts) => // opts: { database, schema, table, pk:{col:val}, sessionId? }
    request('/data/delete', { method: 'POST', body: withBytes({ connectionId, ...opts }), allowFailure: true }),

  // ── Phase 3: data movement + monitoring ───────────────────────────────────
  // ── Streaming export ────────────────────────────────────────────────────
  // Returns the raw Response, NOT parsed JSON: the whole point is that the body
  // is a stream the caller pipes to disk. Parsing it here would put the entire
  // file back in memory, which is the limitation this endpoint exists to remove.
  exportStream: (connectionId, { sql, database, format = 'csv', filename, table, csv } = {}) => {
    const qs = new URLSearchParams({ connectionId: String(connectionId), sql, format });
    if (csv) {
      qs.set('delimiter', csv.delimiter);
      qs.set('quote', csv.quote);
      if (csv.alwaysQuote) qs.set('quoteAll', '1');
      if (csv.nullLiteral) qs.set('nullText', csv.nullLiteral);
    }
    if (database) qs.set('database', database);
    if (filename) qs.set('filename', filename);
    if (table) qs.set('table', table);
    const token = auth.getToken();
    return fetch(`${BASE}/export/stream?${qs}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  },
  // How many rows an export would contain, so a 4-million-row download can be
  // a deliberate choice rather than a surprise.
  exportEstimate: (connectionId, { sql, database } = {}) =>
    request('/export/estimate', {
      method: 'POST', allowFailure: true,
      body: JSON.stringify({ connectionId, sql, database }),
    }),

  // Bulk insert parsed rows into a live table (parameterized batches).
  // opts: { database, schema, table, columns:[...], rows:[[...], ...] } → {success, inserted, errors?}
  bulkInsert: (connectionId, opts) =>
    request('/data/bulk-insert', { method: 'POST', body: withBytes({ connectionId, ...opts }), allowFailure: true }),
  // Copy rows from a source table to a target table (possibly another connection).
  // opts: { sourceConnectionId, sourceDatabase, sourceSchema, sourceTable, targetConnectionId, targetDatabase, targetSchema, targetTable, columnMap:{srcCol:tgtCol}, truncate?, limit? } → {success, copied}
  transferData: (opts) =>
    request('/data/transfer', { method: 'POST', body: JSON.stringify(opts), allowFailure: true }),
  // Active sessions/queries on the server → {success, sessions:[{pid, user, database, state, query, duration, ...}]}
  listSessions: (connectionId) =>
    request('/admin/sessions', { method: 'POST', body: JSON.stringify({ connectionId }), allowFailure: true }),
  killSession: (connectionId, pid) =>
    request('/admin/kill', { method: 'POST', body: JSON.stringify({ connectionId, pid }), allowFailure: true }),
  // One tab of the Server info window → {success, rows, fields, kind, views}; without `kind`, the first.
  serverCatalog: (connectionId, kind, database) =>
    request('/admin/catalog', { method: 'POST', body: JSON.stringify({ connectionId, kind, database }), allowFailure: true }),

  // Apply a migration statement-by-statement (write mode). Stops on first error.
  // Returns [{ sql, success, error?, diagnostics? }].
  applyMigration: async (connectionId, statements) => {
    const results = [];
    for (const sql of statements) {
      const r = await request('/query', { method: 'POST', body: JSON.stringify({ connectionId, sql, allowWrite: true }), allowFailure: true });
      results.push({ sql, ...r });
      if (!r.success) break;
    }
    return results;
  },

  // Write a table/column description into the live DB (COMMENT ON / extended
  // properties). Unsupported engines return { success:false, code:'UNSUPPORTED' }
  // so callers fall back to the local dictionary overlay.
  setComment: ({ connectionId, database, table, column, comment }) =>
    request('/schema/comment', { method: 'POST', body: JSON.stringify({ connectionId, database, table, column, comment }), allowFailure: true }),

  // Schema introspection (allowFailure so the UI can show classified diagnostics).
  // `database` optionally targets a sibling database on the same server.
  introspectSchema: (connectionId, database, opts = {}) =>
    request('/schema/introspect', {
      method: 'POST', allowFailure: true,
      body: JSON.stringify({
        connectionId,
        ...(database ? { database } : {}),
        // Neither is sent by default, so an existing caller gets the whole
        // database exactly as before.
        ...(opts.level ? { level: opts.level } : {}),
        ...(opts.schemas?.length ? { schemas: opts.schemas } : {}),
      }),
    }),

  /** Names only — one cheap query, for a database too large to load whole. */
  introspectOutline: (connectionId, database) =>
    request('/schema/introspect', {
      method: 'POST', allowFailure: true,
      body: JSON.stringify({ connectionId, ...(database ? { database } : {}), level: 'outline' }),
    }),

  // All databases on the connection's server → { databases: [...], current }
  listDatabases: (connectionId) =>
    request('/schema/databases', { method: 'POST', body: JSON.stringify({ connectionId }), allowFailure: true }),

  // Server-side schema version store
  listSchemas: () => request('/schemas'),
  saveSchemaVersion: (name, doc, message = '', author = '') =>
    request(`/schemas/${encodeURIComponent(name)}/versions`, { method: 'POST', body: JSON.stringify({ doc, message, author }) }),
  listSchemaVersions: (name) => request(`/schemas/${encodeURIComponent(name)}/versions`),
  getSchemaVersion: (name, id) => request(`/schemas/${encodeURIComponent(name)}/versions/${id}`),
  getLatestSchema: (name) => request(`/schemas/${encodeURIComponent(name)}/latest`),
  // `base` is the revision the copy came from, `writer` this tab. Refusals come back as envelopes: 409 'CONFLICT'.
  saveWorkingSchema: (name, doc, base, writer) => request(`/schemas/${encodeURIComponent(name)}/working`, { method: 'PUT', body: JSON.stringify({ doc, base, writer }), allowFailure: true }),
  getWorkingSchema: (name) => request(`/schemas/${encodeURIComponent(name)}/working`, { allowFailure: true }),
  deleteSchemaVersion: (name, id) => request(`/schemas/${encodeURIComponent(name)}/versions/${id}`, { method: 'DELETE' }),

  // AI assistant (proxied through the backend). Multi-provider: anthropic | openai | gemini | openrouter.
  aiChat: ({ provider = 'anthropic', apiKey, model, system, messages }) =>
    request('/ai/chat', { method: 'POST', body: JSON.stringify({ provider, apiKey, model, system, messages }) }),

  // Learn tutorials: run a read-only query against the seeded teaching DB (data/learn.db).
  learnQuery: (sql) => request('/learn/query', { method: 'POST', body: JSON.stringify({ sql }), allowFailure: true }),
  // Hands-on sandbox: grade write-lessons by effect (fresh isolated in-memory DBs).
  sandboxGrade: ({ userSql, solutionSql, verifySql, orderMatters }) =>
    request('/sandbox/grade', { method: 'POST', body: JSON.stringify({ userSql, solutionSql, verifySql, orderMatters }), allowFailure: true }),

  // Practice on your own data: upload a SQLite file (raw bytes) → stored server-side
  // as a read-only practice DB; query it (SELECT/WITH only); rehydrate its schema.
  practiceImport: (arrayBuffer) =>
    request('/practice/import', { method: 'POST', body: arrayBuffer, headers: { 'Content-Type': 'application/octet-stream' }, allowFailure: true }),
  practiceQuery: (practiceId, sql) =>
    request('/practice/query', { method: 'POST', body: JSON.stringify({ practiceId, sql }), allowFailure: true }),
  practiceSchema: (practiceId) => request(`/practice/schema/${practiceId}`, { allowFailure: true }),
  practiceDelete: (practiceId) => request(`/practice/${practiceId}`, { method: 'DELETE', allowFailure: true }),

  // Full-text search across all tables' text columns → { success, matches:[{schema,table,columns,rowCount,rows}], tablesSearched }
  searchAll: (connectionId, term, database = '') =>
    request('/search', { method: 'POST', body: JSON.stringify({ connectionId, term, database }), allowFailure: true }),

  // ── Projects shared on the server ────────────────────────────────────────────
  listProjects: () => request('/projects', { allowFailure: true }),
  createProject: (name) => request('/projects', { method: 'POST', body: JSON.stringify({ name }), allowFailure: true }),
  renameProject: (id, name) => request(`/projects/${id}`, { method: 'PUT', body: JSON.stringify({ name }), allowFailure: true }),
  deleteProject: (id) => request(`/projects/${id}`, { method: 'DELETE', allowFailure: true }),
  addProjectItem: (id, item) => request(`/projects/${id}/items`, { method: 'POST', body: JSON.stringify(item), allowFailure: true }),
  updateProjectItem: (id, itemId, item) => request(`/projects/${id}/items/${itemId}`, { method: 'PUT', body: JSON.stringify(item), allowFailure: true }),
  deleteProjectItem: (id, itemId) => request(`/projects/${id}/items/${itemId}`, { method: 'DELETE', allowFailure: true }),

  // ── Saved SQL scripts (named reusable queries, persisted in the app DB) ──────
  listScripts: (connectionId) => request(`/scripts${connectionId ? `?connectionId=${connectionId}` : ''}`, { allowFailure: true }),
  saveScript: ({ name, sql, connectionId }) => request('/scripts', { method: 'POST', body: JSON.stringify({ name, sql, connectionId }), allowFailure: true }),
  updateScript: (id, { name, sql }) => request(`/scripts/${id}`, { method: 'PUT', body: JSON.stringify({ name, sql }), allowFailure: true }),
  deleteScript: (id) => request(`/scripts/${id}`, { method: 'DELETE', allowFailure: true }),

  // ── User & role administration (admin-gated when REQUIRE_AUTH=1) ────────────
  // listUsers → { success, users:[{id,username,role,created_at}], roles:[...] }
  listUsers: () => request('/users', { allowFailure: true }),
  createUser: ({ username, password, role }) => request('/users', { method: 'POST', body: JSON.stringify({ username, password, role }), allowFailure: true }),
  updateUserRole: (id, role) => request(`/users/${id}/role`, { method: 'PUT', body: JSON.stringify({ role }), allowFailure: true }),
  resetUserPassword: (id, password) => request(`/users/${id}/password`, { method: 'PUT', body: JSON.stringify({ password }), allowFailure: true }),
  deleteUser: (id) => request(`/users/${id}`, { method: 'DELETE', allowFailure: true }),

  // ── Virtual / logical foreign keys (user-declared relationships for the ERD) ─
  // Script debugger: step through a script inside a transaction that rolls
  // back unless committed.
  debugStart: (body) => request('/debug/start', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }),
  debugStep: (id) => request(`/debug/${id}/step`, { method: 'POST' }),
  debugRun: (id) => request(`/debug/${id}/run`, { method: 'POST' }),
  debugBreakpoint: (id, index, on) => request(`/debug/${id}/breakpoint`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ index, on }),
  }),
  debugWatch: (id, expression) => request(`/debug/${id}/watch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expression }),
  }),
  debugUnwatch: (id, watchId) => request(`/debug/${id}/watch/${watchId}`, { method: 'DELETE' }),
  debugEnd: (id, action) => request(`/debug/${id}/end`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
  }),

  // Step through one PostgreSQL function or procedure, line by line.
  routineDebugInfo: (body) => request('/debug/routine/info', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),
  routineDebugStart: (body) => request('/debug/routine/start', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),
  routineDebugStep: (id, how) => request(`/debug/routine/${id}/step`, { method: 'POST', body: JSON.stringify({ how }), allowFailure: true }),
  routineDebugBreakpoint: (id, func, line, on) => request(`/debug/routine/${id}/breakpoint`, {
    method: 'POST', body: JSON.stringify({ func, line, on }), allowFailure: true,
  }),
  routineDebugStop: (id) => request(`/debug/routine/${id}/stop`, { method: 'POST', allowFailure: true }),

  // Version control: local script history (no setup) and git commits.
  scriptHistory: (scriptId) => request(`/vcs/history/${scriptId}`),
  scriptVersion: (id) => request(`/vcs/version/${id}`),
  scriptDiff: (body) => request('/vcs/diff', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }),
  gitStatus: () => request('/vcs/git/status'),
  gitInit: () => request('/vcs/git/init', { method: 'POST' }),
  gitFiles: () => request('/vcs/git/files'),
  gitFile: (name) => request(`/vcs/git/file?name=${encodeURIComponent(name)}`, { allowFailure: true }),
  gitLog: (limit = 30) => request(`/vcs/git/log?limit=${limit}`),
  gitCommit: (body) => request('/vcs/git/commit', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }),
  // Uncommitted changes (optionally one file), and a file's text at a commit.
  gitDiff: (file) => request(`/vcs/git/diff${file ? `?file=${encodeURIComponent(file)}` : ''}`, { allowFailure: true }),
  gitShow: (file, hash) =>
    request(`/vcs/git/show?file=${encodeURIComponent(file)}&hash=${encodeURIComponent(hash)}`, { allowFailure: true }),

  // Query history across every connection. opts: { q, connectionId, success:'1'|'0', since, until, limit, offset }.
  searchHistory: (opts = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(opts)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    return request(`/history/search?${qs}`, { allowFailure: true });
  },

  // Connection settings export/import. The export is a bare JSON document, not
  // a { success } envelope, so it bypasses request() — which would reject it.
  exportConnections: async ({ secrets = false } = {}) => {
    const token = auth.getToken();
    const res = await fetch(`${BASE}/connections/export${secrets ? '?secrets=1' : ''}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { msg = JSON.parse(text).error || msg; } catch { /* not JSON */ }
      throw new Error(msg);
    }
    return text;
  },
  previewConnectionImport: (document, onConflict = 'rename') =>
    request('/connections/import/preview', { method: 'POST', body: JSON.stringify({ document, onConflict }), allowFailure: true }),
  importConnections: (document, onConflict = 'rename') =>
    request('/connections/import', { method: 'POST', body: JSON.stringify({ document, onConflict }), allowFailure: true }),

  // Truncate / duplicate / rename / drop one table. Destructive ops require
  // `confirm` to equal the table name — enforced server-side too.
  tableOp: (body) => request('/schema/table-op', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),
  // A SQLite default or primary key change: the SQL to review, or (apply) running it.
  sqliteRebuild: (body) => request('/schema/sqlite-rebuild', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),

  // Copy a whole set of tables to another connection, creating the targets.
  // preview:true writes nothing and returns the plan.
  transferSchema: (body) => request('/data/transfer-schema', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),

  // MongoDB: op ∈ applyValidator | aggregate | update. Filters and stage specs
  // are Extended JSON, so {"_id":{"$oid":"…"}} matches a real ObjectId.
  mongoOp: (body) => request('/data/mongo', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),

  // Redis per-type ops: op ∈ keys | read | edit | ttl | slowlog.
  redisOp: (body) => request('/data/redis', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),

  // Tools that stay open on one connection (server/routes/liveTools.js).
  connectionTools: (id) => request(`/connections/${id}/tools`, { allowFailure: true }),
  redisWatch: (id, body, opts) => listen(`/connections/${id}/redis-watch`, body, opts),
  openConsole: (id, opts) => listen(`/connections/${id}/console`, {}, opts),
  consoleInput: (id, session, text) => request(`/connections/${id}/console/${session}/input`, { method: 'POST', body: JSON.stringify({ text }) }),
  consoleAllow: (id, allow) => request(`/connections/${id}/console-allow`, { method: 'PUT', body: JSON.stringify({ allow }) }),

  // Cloud discovery — read-only listing of managed databases.
  cloudProviders: () => request('/cloud/providers', { allowFailure: true }),
  cloudInstances: (provider, { region, project, subscription } = {}) => {
    const qs = new URLSearchParams();
    if (region) qs.set('region', region);
    if (project) qs.set('project', project);
    if (subscription) qs.set('subscription', subscription);
    return request(`/cloud/${encodeURIComponent(provider)}/instances?${qs}`, { allowFailure: true });
  },
  cloudConnection: (instance, extra = {}) =>
    request('/cloud/connection', { method: 'POST', body: JSON.stringify({ instance, ...extra }), allowFailure: true }),

  // JDBC driver manager. JDBC worked before this, but only if the user sourced
  // the jar and knew the driver class and URL syntax for their database.
  listDrivers: () => request('/drivers'),
  downloadDriver: (id) => request(`/drivers/${encodeURIComponent(id)}/download`, { method: 'POST' }),
  deleteDriver: (id) => request(`/drivers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  buildDriverUrl: (id, { host = '', port = '', database = '' } = {}) =>
    request(`/drivers/${encodeURIComponent(id)}/url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host, port, database }),
    }),

  // listVirtualFks → { success, vfks:[{id, from_table, from_column, to_table, to_column}] }
  listVirtualFks: (connectionId, database = '') => request(`/vfk?connectionId=${connectionId}&database=${encodeURIComponent(database)}`, { allowFailure: true }),
  addVirtualFk: ({ connectionId, database = '', fromTable, fromColumn, toTable, toColumn }) =>
    request('/vfk', { method: 'POST', body: JSON.stringify({ connectionId, database, fromTable, fromColumn, toTable, toColumn }), allowFailure: true }),
  deleteVirtualFk: (id) => request(`/vfk/${id}`, { method: 'DELETE', allowFailure: true }),

  // One connection that reads every table as of one moment; pass its id as `snapshot` to fetchRows.
  openSnapshot: (connectionId, database) =>
    request('/data/snapshot', { method: 'POST', body: JSON.stringify({ connectionId, database }), allowFailure: true }),
  closeSnapshot: (sessionId) =>
    request('/data/snapshot-end', { method: 'POST', body: JSON.stringify({ sessionId }), allowFailure: true }),

  // Native backup via vendor tools (pg_dump / mysqldump), run on the server's computer.
  // The dump itself comes back as the body; a refusal comes back as JSON.
  nativeBackup: async (connectionId, database) => {
    const token = auth.getToken();
    const res = await fetch(`${BASE}/backup/native`, {
      method: 'POST', body: JSON.stringify({ connectionId, database }),
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    if ((res.headers.get('content-type') || '').includes('json')) return res.json();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { success: true, blob: await res.blob(), older: res.headers.get('x-dump-tool-older') };
  },

  // Load a .sql dump back. Deliberately strict server-side: writes must be
  // enabled AND `confirm` must equal the connection name, because this is the
  // most destructive thing the product can do.
  // Dumps kept on the server: list and filter, save, read, delete.
  listDumps: (connectionId, q = '') => request(`/backup/dumps?${new URLSearchParams({ connectionId, q })}`, { allowFailure: true }),
  saveDump: ({ connectionId, database = '', name = '', sql, incomplete = '' }) =>
    request(`/backup/dumps?${new URLSearchParams({ connectionId, database, name, incomplete })}`, { method: 'POST', body: sql, headers: { 'Content-Type': 'text/plain' }, allowFailure: true }),
  readDump: (id) => request(`/backup/dumps/${id}`, { allowFailure: true }),
  deleteDump: (id) => request(`/backup/dumps/${id}`, { method: 'DELETE', allowFailure: true }),

  restoreDump: ({ connectionId, sql, dumpId, database, confirm, continueOnError }) =>
    request('/backup/restore', {
      method: 'POST', allowFailure: true,
      body: JSON.stringify({ connectionId, ...(dumpId ? { dumpId } : { sql }), database, confirm, continueOnError }),
    }),

  // Database users/roles/privileges - the accounts INSIDE the database, as
  // distinct from /users, which is who may sign in to this workbench.
  listDbRoles: (connectionId) => request(`/roles?connectionId=${encodeURIComponent(connectionId)}`, { allowFailure: true }),
  listDbGrants: (connectionId, role) =>
    request(`/roles/grants?connectionId=${encodeURIComponent(connectionId)}${role ? `&role=${encodeURIComponent(role)}` : ''}`, { allowFailure: true }),
  previewRoleSql: (body) => request('/roles/preview', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),
  createDbRole: (body) => request('/roles/create', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),
  setDbRolePassword: (body) => request('/roles/password', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),
  dropDbRole: (body) => request('/roles/drop', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),
  grantDbPrivilege: (body) => request('/roles/grant', { method: 'POST', body: JSON.stringify(body), allowFailure: true }),

  // What depends on an object — i.e. what breaks if it is dropped. Pass a name
  // to get the impact worked out server-side; omit it for the whole edge list.
  objectDependencies: (connectionId, { database, schema, name } = {}) =>
    request('/admin/dependencies', {
      method: 'POST', allowFailure: true,
      body: JSON.stringify({ connectionId, database, schema, name }),
    }),

  // ── Blocking chain and performance reports ─────────────────────────────
  // The flat lock list answers "what locks exist"; this answers "which one
  // session do I kill", which is the question people actually have.
  blockingChain: (connectionId, database) =>
    request('/admin/blocking', { method: 'POST', body: JSON.stringify({ connectionId, database }), allowFailure: true }),
  listPerfReports: (connectionId) =>
    request(`/admin/reports?connectionId=${encodeURIComponent(connectionId)}`, { allowFailure: true }),
  runPerfReport: (connectionId, report, database) =>
    request('/admin/report', { method: 'POST', body: JSON.stringify({ connectionId, report, database }), allowFailure: true }),

  // Audit log
  listAudit: (limit) => request(`/audit${limit ? `?limit=${limit}` : ''}`),

  // Auth
  me: () => request('/auth/me'),
  register: (username, password) => request('/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) }),
  login: (username, password) => request('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  // Which sign-in methods this server offers: { local, ldap: false|{ok,problems}, oidc }.
  authProviders: () => request('/auth/providers', { allowFailure: true }),
  ssoFinish: () => request('/auth/oidc/finish', { method: 'POST', allowFailure: true }),
  loginLdap: (username, password) =>
    request('/auth/login/ldap', { method: 'POST', body: JSON.stringify({ username, password }), allowFailure: true }),
  logout: () => request('/auth/logout', { method: 'POST' }),

  // Health
  // Its reply has no `success` field, which without allowFailure counts as a failure.
  health: () => request('/health', { allowFailure: true }),
};
