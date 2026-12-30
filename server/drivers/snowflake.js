/**
 * Snowflake, through its own client (snowflake-sdk).
 *
 * Connection fields:
 *   host       the account identifier (myorg-myaccount), or the account's whole address
 *   username   the user
 *   password   the password, or a programmatic access token
 *   database   the database
 *   subsystem  the warehouse. Blank uses the user's default.
 *   driver_props  { role, schema }, both optional
 *
 * Tested against a local stand-in for the service (test/warehouses.test.mjs),
 * never against Snowflake itself.
 */
import { mapCatalog } from '../introspectPg.js';
import { readOnlyStatement } from '../writeGate.js';
import { parseDriverProps, validateInitSql } from '../sessionSettings.js';

const LOCAL = ['127.0.0.1', 'localhost'];

const chosen = (conn) => parseDriverProps(conn.driver_props ?? conn.driverProps, 'snowflake').props;

/** The connection's Init SQL, held to the same rules as for any other database. */
function initStatements(conn) {
  const check = validateInitSql(conn.init_sql ?? conn.initSql);
  if (!check.ok) throw new Error(check.error);
  // Snowflake's ->> chains whole statements onto one that only sets the session up.
  if (check.statements.some((s) => s.includes('->>'))) throw new Error('Init SQL may not chain statements with ->>.');
  return check.statements;
}

function config(conn) {
  const host = String(conn.host ?? '').trim();
  let where = { account: host };
  if (/^https?:\/\/|\.snowflakecomputing\./i.test(host)) {
    const url = new URL(/^https?:\/\//i.test(host) ? host : `https://${host}`);
    // The password never travels in the clear, except to a program on this computer.
    if (url.protocol === 'http:' && !LOCAL.includes(url.hostname)) url.protocol = 'https:';
    where = { accessUrl: url.origin };
  }
  return {
    ...where,
    username: conn.username, password: conn.password,
    database: conn.database || undefined, warehouse: conn.subsystem || undefined,
    schema: chosen(conn).schema || 'PUBLIC', role: chosen(conn).role || undefined,
    // The defaults keep trying an address that does not answer for five minutes.
    sfRetryMaxLoginRetries: 2,
  };
}

/** Sign in, call `work(run)`, sign out. `run(sql, binds, parameters)` runs one statement. */
async function withSession(conn, work) {
  // On being loaded, the library asks the cloud this computer may be part of who it is, with any keys it finds. Nothing here needs that.
  process.env.SNOWFLAKE_DISABLE_PLATFORM_DETECTION ??= 'true';
  const sdk = (await import('snowflake-sdk')).default;
  sdk.configure({
    // By default it writes snowflake.log in the current folder, and to the console.
    logLevel: 'OFF', additionalLogToConsole: false,
    // Its own reader of VARIANT, ARRAY and OBJECT rounds large numbers, runs text
    // that is not strict JSON as code, and throws where nothing can catch it.
    jsonColumnVariantParser: (text) => text,
  });
  const init = initStatements(conn);
  const connection = sdk.createConnection({ ...config(conn), representNullAsStringNull: false });
  try {
    await new Promise((resolve, reject) => { connection.connect((err) => (err ? reject(err) : resolve())); });
    const run = (sqlText, binds = [], parameters = {}) => new Promise((resolve, reject) => {
      connection.execute({
        sqlText, binds,
        // As text, numbers keep all their digits.
        fetchAsString: ['Number', 'Date'],
        parameters: { ...FORMATS, ...parameters },
        complete: (err, statement, rows) => (err ? reject(err) : resolve({ statement, rows: rows ?? [] })),
      });
    });
    for (const stmt of init) {
      await run(stmt, [], { MULTI_STATEMENT_COUNT: 1 })
        .catch((err) => { throw new Error(`Init SQL failed on "${stmt.slice(0, 60)}": ${err.message}`); });
    }
    return await work(run);
  } finally {
    await new Promise((resolve) => { try { connection.destroy(resolve); } catch { resolve(); } });
  }
}

// The account's own formats may leave out the fraction of a second.
const FORMATS = {
  DATE_OUTPUT_FORMAT: 'YYYY-MM-DD',
  TIME_OUTPUT_FORMAT: 'HH24:MI:SS.FF9',
  TIMESTAMP_NTZ_OUTPUT_FORMAT: 'YYYY-MM-DD HH24:MI:SS.FF9',
  TIMESTAMP_LTZ_OUTPUT_FORMAT: 'YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM',
  TIMESTAMP_TZ_OUTPUT_FORMAT: 'YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM',
};

function convert(column, v) {
  if (v === null || v === undefined) return null;
  const type = column.getType();
  if (type === 'fixed' && !column.getScale()) return Number.isSafeInteger(Number(v)) ? Number(v) : v;
  if (type === 'real') return Number.isFinite(Number(v)) ? Number(v) : v;
  if (/^time/.test(type)) return v.replace(/\.(\d*?)0+(?!\d)/, (_, digits) => (digits ? `.${digits}` : ''));
  return v;
}

// Snowflake's own comments, strings and names. Dollar-quoted text is refused before this is used.
const QUOTED = /--[^\r\n]*|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|\\[\s\S]|[^'\\])*'|"(?:""|[^"])*"/g;

/** The shared check reads the text of any engine. This one reads it as Snowflake does, where ->> chains whole statements. */
function readCheck(sql) {
  const bare = sql.replace(QUOTED, ' ');
  // A mark that is left belongs to a comment inside a comment, or is never closed.
  if (/\r(?!\n)/.test(sql) || /['"`]|\/\*|\*\//.test(bare)) return { ok: false, reason: 'A comment inside a comment, an open quote or a lone carriage return cannot be checked while the server is read-only.' };
  if (sql.includes('$$')) return { ok: false, reason: 'Dollar-quoted text cannot be checked here while the server is read-only.' };
  const checks = bare.split('->>').map((part) => readOnlyStatement(part, { kind: 'snowflake' }));
  return checks.find((c) => !c.ok) ?? { ok: true };
}

const toBind = (v) => {
  if (v === undefined) return null;
  return v instanceof Date ? v.toISOString() : v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
};

export async function testSnowflake(conn) {
  try {
    const { rows } = await withSession(conn, (run) => run('SELECT CURRENT_VERSION() AS V'));
    return { success: true, serverVersion: String(rows[0]?.V ?? '') };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function execSnowflake(conn, sql, readOnly = true, params = []) {
  const started = Date.now();
  if (readOnly) {
    const check = readCheck(sql);
    if (!check.ok) return { success: false, code: 'READ_ONLY', error: check.reason };
  }
  try {
    const { statement, rows } = await withSession(conn, (run) => run(sql, params.map(toBind), readOnly ? { MULTI_STATEMENT_COUNT: 1 } : {}));
    const columns = statement.getColumns() ?? [];
    // -1 for anything but a write; a write answers with one row that holds the count.
    const changed = statement.getNumUpdatedRows() ?? -1;
    return {
      success: true,
      rows: rows.map((r) => Object.fromEntries(columns.map((c) => [c.getName(), convert(c, r[c.getName()])]))),
      fields: columns.map((c) => c.getName()),
      rowCount: changed >= 0 ? changed : rows.length,
      ms: Date.now() - started,
    };
  } catch (err) {
    return { success: false, error: err.message, ms: Date.now() - started };
  }
}

export async function listSnowflakeDatabases(conn) {
  try {
    // Init SQL may name things inside the database, and no database is chosen here.
    const { rows } = await withSession({ ...conn, database: '', init_sql: '', initSql: '' }, (run) => run('SHOW DATABASES'));
    // Snowflake reads a name without quotes as capitals, so any other name keeps its quotes.
    return { success: true, databases: rows.map((r) => (/^[A-Z_][A-Z0-9_$]*$/.test(r.name) ? r.name : `"${r.name.replaceAll('"', '""')}"`)) };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function introspectSnowflake(conn) {
  try {
    return await withSession(conn, async (run) => {
      const all = async (sql) => (await run(sql)).rows;
      const number = (v) => (v === null ? null : Number(v));
      // The information schema does not say which columns a key has: SHOW does, for the first 10,000 of them.
      const [[{ database }], schemas, tables, columns, pks, uniques, fks] = await Promise.all([
        all('SELECT CURRENT_DATABASE() AS "database"'),
        all('SELECT SCHEMA_NAME AS "name" FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME <> \'INFORMATION_SCHEMA\' ORDER BY SCHEMA_NAME'),
        all(`SELECT t.TABLE_SCHEMA AS "schema", t.TABLE_NAME AS "name", t.TABLE_TYPE AS "type", t.ROW_COUNT AS "rowcount", t.COMMENT AS "comment", v.VIEW_DEFINITION AS "definition"
FROM INFORMATION_SCHEMA.TABLES t
LEFT JOIN INFORMATION_SCHEMA.VIEWS v ON v.TABLE_SCHEMA = t.TABLE_SCHEMA AND v.TABLE_NAME = t.TABLE_NAME
WHERE t.TABLE_SCHEMA <> 'INFORMATION_SCHEMA'`),
        all(`SELECT TABLE_SCHEMA AS "schema", TABLE_NAME AS "table", COLUMN_NAME AS "name", DATA_TYPE AS "data_type", IS_NULLABLE AS "is_nullable", COLUMN_DEFAULT AS "column_default", CHARACTER_MAXIMUM_LENGTH AS "char_max_length", NUMERIC_PRECISION AS "numeric_precision", NUMERIC_SCALE AS "numeric_scale", ORDINAL_POSITION AS "ordinal", IS_IDENTITY AS "is_identity", COMMENT AS "comment"
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA <> 'INFORMATION_SCHEMA'`),
        all('SHOW PRIMARY KEYS IN DATABASE').catch(() => []),   // a tree without keys is better than none
        all('SHOW UNIQUE KEYS IN DATABASE').catch(() => []),
        // Not in Snowflake's documentation, though its own SQLAlchemy dialect relies on it.
        all('SHOW IMPORTED KEYS IN DATABASE').catch(() => []),
      ]);
      const inOrder = (rows) => rows.map((k) => ({ schema: k.schema_name, table: k.table_name, column: k.column_name, constraint: k.constraint_name, ordinal: Number(k.key_sequence) }))
        .sort((a, b) => a.ordinal - b.ordinal);
      const mapped = mapCatalog({
        tables: tables.map((t) => ({ ...t, kind: { VIEW: 'view', 'MATERIALIZED VIEW': 'matview' }[t.type] ?? 'table' })),
        columns: columns.map((c) => ({
          ...c, ordinal: Number(c.ordinal),
          char_max_length: number(c.char_max_length), numeric_precision: number(c.numeric_precision), numeric_scale: number(c.numeric_scale),
        })),
        pks: inOrder(pks),
        uniques: inOrder(uniques),
        fks: fks.map((k) => ({
          constraint: k.fk_name, schema: k.fk_schema_name, table: k.fk_table_name, column: k.fk_column_name, ordinal: Number(k.key_sequence),
          ref_schema: k.pk_schema_name, ref_table: k.pk_table_name, ref_column: k.pk_column_name, on_delete: k.delete_rule, on_update: k.update_rule,
        })),
      });
      const names = schemas.map((s) => s.name);
      return {
        success: true, engine: 'snowflake', database: conn.database || database, ...mapped,
        schemas: names, routines: [],
        defaultSchema: names.find((n) => n.toUpperCase() === (chosen(conn).schema || 'PUBLIC').toUpperCase()) ?? names[0],
      };
    });
  } catch (err) {
    return { success: false, error: err.message };
  }
}
