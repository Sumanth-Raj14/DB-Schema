// LIVE PATH UNVERIFIED (no Databricks workspace in this environment) — best-effort against the documented @databricks/sql API.
//
// Databricks SQL warehouse driver. Mirrors the { success, rows, fields, rowCount, ms, error }
// result shape used by ../drivers.js. The @databricks/sql package is lazy-loaded via dynamic
// import so a missing dependency surfaces as a plain { success:false, error } (which the shared
// connectionErrors classifier turns into DRIVER_MISSING) rather than crashing module load.
//
// Connection-field mapping (saved connection record -> @databricks/sql connect options):
//   host    <- conn.host                        (server hostname, no https:// scheme)
//   path    <- conn.httpPath || conn.subsystem  (SQL warehouse HTTP path, e.g. /sql/1.0/warehouses/xxxx)
//   token   <- conn.password                    (personal access token)
//   catalog <- conn.database || undefined       (applied via USE CATALOG when present)
//   schema  <- conn.schema  || undefined        (applied via USE SCHEMA when present)

// Quote a Databricks identifier with backticks, doubling any embedded backtick.
const quoteIdent = (name) => '`' + String(name).replaceAll('`', '``') + '`';

// Build the connect() options from a saved connection record.
function connectOptions(conn) {
  return {
    host: conn.host,
    path: conn.httpPath || conn.subsystem,
    token: conn.password,
  };
}

// Run one statement to completion and return its rows as plain objects.
// executeStatement(runAsync) -> fetchAll() -> close(), with close() guaranteed.
async function runStatement(session, sql, options = {}) {
  const op = await session.executeStatement(sql, { runAsync: true, ...options });
  try {
    return await op.fetchAll();
  } finally {
    await op.close();
  }
}

// Apply catalog/schema scoping when the connection specifies them. Advisory:
// harmless on a fresh session and skipped entirely when neither is provided.
async function applyScope(session, conn) {
  const catalog = conn.database || undefined;
  const schema = conn.schema || undefined;
  if (catalog) await runStatement(session, `USE CATALOG ${quoteIdent(catalog)}`);
  if (schema) await runStatement(session, `USE SCHEMA ${quoteIdent(schema)}`);
}

/**
 * Connectivity probe: open a session, run `SELECT 1 AS ok`, succeed on any rows.
 * @returns {Promise<{success:boolean, error?:string}>}
 */
export async function testDatabricks(conn) {
  let client, session;
  try {
    // Lazy import inside try so a missing package propagates as { success:false, error }.
    const { DBSQLClient } = await import('@databricks/sql');
    client = new DBSQLClient();
    await client.connect(connectOptions(conn));
    session = await client.openSession();
    const rows = await runStatement(session, 'SELECT 1 AS ok');
    return { success: Array.isArray(rows) && rows.length > 0 };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    // ALWAYS close session + client, in that order.
    if (session) { try { await session.close(); } catch { /* already closed */ } }
    if (client) { try { await client.close(); } catch { /* already closed */ } }
  }
}

/**
 * Execute a SQL statement against a Databricks SQL warehouse.
 * @param {object} conn      saved connection record (see mapping above)
 * @param {string} sql       statement text
 * @param {boolean} readOnly advisory only (see note below); accepted for signature parity
 * @param {Array}  params    positional bind values for `?` placeholders
 * @returns {Promise<{success:boolean, rows?:object[], fields?:string[], rowCount?:number, ms?:number, error?:string}>}
 */
export async function execDatabricks(conn, sql, readOnly = true, params = []) {
  // readOnly is advisory for Databricks: access is governed by Unity Catalog and
  // the token's grants, and the JS driver exposes no session-level read-only
  // toggle, so the flag is accepted for parity with the other drivers but not acted on.
  void readOnly;
  const started = Date.now();
  let client, session;
  try {
    // Lazy import inside try so a missing package propagates as { success:false, error }.
    const { DBSQLClient } = await import('@databricks/sql');
    client = new DBSQLClient();
    await client.connect(connectOptions(conn));
    session = await client.openSession();
    await applyScope(session, conn);

    // Parameter passthrough: @databricks/sql binds positional `?` placeholders via
    // `ordinalParameters`. Attach only when values are present; otherwise run the
    // statement unparameterized. (If a driver version lacks this option it ignores it.)
    const options = { runAsync: true };
    if (Array.isArray(params) && params.length > 0) options.ordinalParameters = params;

    const op = await session.executeStatement(sql, options);
    let rows;
    try {
      rows = await op.fetchAll();
    } finally {
      await op.close();
    }
    rows = Array.isArray(rows) ? rows : [];
    // Rows arrive as plain objects; derive fields from the first row's keys.
    const fields = Object.keys(rows[0] || {});
    return { success: true, rows, fields, rowCount: rows.length, ms: Date.now() - started };
  } catch (err) {
    return { success: false, error: err.message, ms: Date.now() - started };
  } finally {
    // ALWAYS close session + client, in that order.
    if (session) { try { await session.close(); } catch { /* already closed */ } }
    if (client) { try { await client.close(); } catch { /* already closed */ } }
  }
}
