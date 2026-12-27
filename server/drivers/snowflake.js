// LIVE PATH UNVERIFIED (no Snowflake account in this environment) — best-effort
// against the documented snowflake-sdk API.
//
// Snowflake driver, mirroring the result shapes and error handling of the
// pg/mysql/mssql drivers in ../drivers.js (execPostgres/testPostgres):
//   - test -> { success, error?, serverVersion? }
//   - exec -> { success, rows?, fields?, rowCount?, ms?, error? }
// `snowflake-sdk` is loaded lazily via dynamic import so an absent package never
// crashes the server at startup; when it's missing the import's "Cannot find
// module/package" message is returned verbatim so the caller's error classifier
// can map it to DRIVER_MISSING.

// Build the snowflake-sdk connection options from the app's connection row.
// ONLY these fields are used (account is carried in `host`; warehouse falls back
// to the generic `subsystem` field; role is optional).
function snowflakeConfig(conn) {
  return {
    account: conn.host,
    username: conn.username,
    password: conn.password,
    database: conn.database,
    schema: conn.schema || 'PUBLIC',
    warehouse: conn.warehouse || conn.subsystem,
    role: conn.role || undefined,
  };
}

// snowflake-sdk is callback-based; wrap the three primitives we need in Promises.
function connectAsync(connection) {
  return new Promise((resolve, reject) => {
    connection.connect((err, conn) => {
      if (err) reject(err); else resolve(conn);
    });
  });
}

function executeAsync(connection, sqlText, binds) {
  return new Promise((resolve, reject) => {
    connection.execute({
      sqlText,
      binds,
      complete: (err, stmt, rows) => {
        if (err) reject(err); else resolve({ stmt, rows: rows || [] });
      },
    });
  });
}

// Always tear the connection down; never reject (used only in finally blocks).
function destroyAsync(connection) {
  return new Promise((resolve) => {
    try { connection.destroy(() => resolve()); }
    catch { resolve(); }
  });
}

export async function testSnowflake(conn) {
  let connection;
  try {
    // If this import throws (package not installed), the catch below returns the
    // raw "Cannot find module" message so the classifier flags DRIVER_MISSING.
    const sdk = (await import('snowflake-sdk')).default || (await import('snowflake-sdk'));
    connection = sdk.createConnection(snowflakeConfig(conn));
    await connectAsync(connection);
    const { rows } = await executeAsync(connection, 'SELECT CURRENT_VERSION() AS v', []);
    // Snowflake upper-cases unquoted aliases, so the column comes back as `V`.
    const row = rows[0];
    const serverVersion = row != null
      ? String(row.V ?? row.v ?? Object.values(row)[0] ?? '')
      : undefined;
    return { success: true, serverVersion };
  } catch (err) {
    return { success: false, error: err.message };
  } finally {
    if (connection) await destroyAsync(connection);
  }
}

export async function execSnowflake(conn, sql, readOnly = true, params = []) {
  // `readOnly` is advisory only: snowflake-sdk exposes no per-session read-only
  // mode here, so the flag is accepted for API parity with the other drivers but
  // is intentionally a no-op.
  void readOnly;
  const started = Date.now();
  let connection;
  try {
    const sdk = (await import('snowflake-sdk')).default || (await import('snowflake-sdk'));
    connection = sdk.createConnection(snowflakeConfig(conn));
    await connectAsync(connection);
    const { stmt, rows } = await executeAsync(connection, sql, params);
    // Prefer the statement's column metadata; fall back to the first row's keys
    // (matches execPostgres/execSqlite, which key `fields` off the result set).
    let fields;
    if (stmt && typeof stmt.getColumns === 'function') {
      fields = (stmt.getColumns() || []).map((c) => c.getName());
    } else {
      fields = Object.keys(rows[0] || {});
    }
    // rowCount = returned rows for SELECT; for writes (no rows) fall back to the
    // statement's affected-row count when the SDK exposes it.
    let rowCount = rows.length;
    if (rows.length === 0 && stmt && typeof stmt.getNumUpdatedRows === 'function') {
      const affected = stmt.getNumUpdatedRows();
      if (typeof affected === 'number') rowCount = affected;
    }
    return { success: true, rows, fields, rowCount, ms: Date.now() - started };
  } catch (err) {
    return { success: false, error: err.message, ms: Date.now() - started };
  } finally {
    if (connection) await destroyAsync(connection);
  }
}
