// LIVE PATH UNVERIFIED (no BigQuery project in this environment) — best-effort
// against the documented @google-cloud/bigquery API.
//
// Mirrors the result shapes and error handling of server/drivers.js
// (execPostgres/testPostgres): every path resolves to a plain object, success
// returns { success: true, ... }, and any thrown error becomes
// { success: false, error: err.message } so the connection-error classifier can
// map it (a failed dynamic import → DRIVER_MISSING, auth/permission → its own
// bucket, etc.).

/**
 * Build the @google-cloud/bigquery client config from a saved connection.
 *
 * Field mapping:
 *   - projectId : conn.database || conn.host  (either field may carry the GCP project)
 *   - credentials are derived from conn.password, which holds EITHER a filesystem
 *     path to a service-account keyfile OR a pasted service-account JSON string:
 *       • trims to a value starting with '{'  → JSON.parse and pass as `credentials`
 *       • otherwise                            → pass verbatim as `keyFilename`
 *       • empty                                → construct with just { projectId } and
 *         rely on Application Default Credentials / GOOGLE_APPLICATION_CREDENTIALS.
 *
 * `location` (conn.subsystem) is NOT part of the client config here — BigQuery
 * takes it per-query, so it is resolved separately by bigQueryLocation().
 *
 * May throw (invalid JSON) — callers invoke this inside their try block so the
 * throw surfaces as { success: false, error }.
 */
function bigQueryConfig(conn) {
  const projectId = conn.database || conn.host;
  const config = { projectId };
  const secret = (conn.password ?? '').trim();
  if (secret) {
    if (secret.startsWith('{')) {
      // Pasted service-account JSON.
      config.credentials = JSON.parse(secret);
    } else {
      // Path to a keyfile on disk.
      config.keyFilename = secret;
    }
  }
  // secret empty → { projectId } only → ADC / GOOGLE_APPLICATION_CREDENTIALS.
  return config;
}

// Dataset location (e.g. 'US', 'EU', 'asia-northeast1'). undefined lets BigQuery
// resolve it automatically from the referenced datasets.
const bigQueryLocation = (conn) => conn.subsystem || undefined;

/**
 * Verify connectivity by constructing the client and running SELECT 1 AS ok.
 * @returns {Promise<{success:boolean, error?:string}>}
 */
export async function testBigQuery(conn) {
  try {
    // Lazy-load: a missing package throws here ("Cannot find package
    // '@google-cloud/bigquery'"), which propagates via { success:false, error }
    // so the classifier maps it to DRIVER_MISSING.
    const { BigQuery } = await import('@google-cloud/bigquery');
    const bq = new BigQuery(bigQueryConfig(conn));
    const location = bigQueryLocation(conn);
    // Streaming/await query API: resolves to [rows, nextQuery, apiResponse].
    const [rows] = await bq.query({ query: 'SELECT 1 AS ok', location });
    if (Array.isArray(rows) && rows.length > 0) return { success: true };
    return { success: false, error: 'BigQuery test query returned no rows.' };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Execute a SQL statement and normalize the result into the shared driver shape.
 *
 * @param {object}   conn      saved connection (see bigQueryConfig for mapping)
 * @param {string}   sql       the statement to run
 * @param {boolean} [readOnly] ADVISORY only: BigQuery jobs read data unless the
 *   statement is DML/DDL, and there is no per-session read-only switch to flip
 *   like pg/mysql have, so this flag is accepted for interface parity but not
 *   enforced here. (Enforcement, if needed, belongs at the IAM / job level.)
 * @param {any[]}   [params]   bind values, passed straight through as `params`.
 *   NOTE: BigQuery handles named (@name) vs positional (?) parameters
 *   differently from the SQL-wire drivers, so param binding may need per-query
 *   adjustment by the caller; this driver keeps handling deliberately simple.
 * @returns {Promise<{success:boolean, rows?:object[], fields?:string[], rowCount?:number, ms?:number, error?:string}>}
 */
export async function execBigQuery(conn, sql, readOnly = true, params = []) {
  const started = Date.now();
  // `readOnly` is advisory for BigQuery: unlike pg/mysql there is no session-level
  // read-only switch to flip, so it cannot be enforced at the driver level (data
  // access is governed by the service account's IAM role). We branch on it so the
  // flag stays an explicit part of the contract and future enforcement has a home.
  if (!readOnly) {
    // Writes (DML/DDL) are permitted for this job — nothing extra to configure.
  }
  try {
    const { BigQuery } = await import('@google-cloud/bigquery');
    const bq = new BigQuery(bigQueryConfig(conn));
    const location = bigQueryLocation(conn);
    // [rows, nextQuery, apiResponse]: rows are plain JS objects keyed by column
    // name; apiResponse (metadata) carries the result schema + job stats.
    const [rows, , metadata] = await bq.query({ query: sql, params, location });
    const data = Array.isArray(rows) ? rows : [];
    // Column names from the first row; fall back to the job's result schema so an
    // empty result set still reports its columns.
    const fields = Object.keys(data[0] || {});
    if (fields.length === 0 && metadata && metadata.schema && Array.isArray(metadata.schema.fields)) {
      for (const f of metadata.schema.fields) fields.push(f.name);
    }
    return {
      success: true,
      rows: data,
      fields,
      rowCount: data.length,
      ms: Date.now() - started,
    };
  } catch (err) {
    return { success: false, error: err.message, ms: Date.now() - started };
  }
}
