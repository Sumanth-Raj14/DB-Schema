// Generic ODBC driver — the "any database" escape hatch.
//
// Every other driver here speaks one engine's native protocol. This one speaks
// to the operating system's ODBC driver manager instead, so the workbench can
// reach ANY database that has an ODBC driver installed: DB2, Informix, Teradata,
// Sybase, SAP HANA, Firebird, Progress, Access, Excel, dBase, CSV — plus vendor
// drivers for engines we already support natively.
//
// Windows ships a driver manager built in; Linux/macOS need unixODBC.
//
// Connection is by DSN or a full connection string, because ODBC has no single
// host/port convention — each driver defines its own keywords.

import { checkOwnAccount } from '../windowsSignIn.js';

// ODBC surfaces its real diagnostics in err.odbcErrors, not err.message —
// without this every failure reads "Error connecting to the database".
// The bitness note is here because it is BY FAR the most common cause: a
// 64-bit Node process cannot load a 32-bit driver, and the driver manager
// reports that as a bare "Data source name not found".
export function odbcError(err) {
  const parts = (err?.odbcErrors || [])
    .map((e) => [e.state, e.code, e.message].filter(Boolean).join(' '))
    .filter(Boolean);
  let msg = parts.length ? parts.join(' | ') : (err?.message || 'ODBC error');
  if (/IM002|data source name not found|not found and no default driver/i.test(msg)) {
    msg += ' — check the driver name is exact AND that its bitness matches this process'
        + ' (a 64-bit app cannot load a 32-bit ODBC driver).';
  }
  return msg;
}

// An ODBC connection string can carry the password inline (PWD=secret), so it
// is a secret field like any other — it is encrypted at rest and only ever
// leaves the server masked. MASK round-trips: a client that saves back the
// masked string means "password unchanged".
export const ODBC_MASK = '********';
const PWD_KEY = /\b(PWD|PASSWORD)\s*=\s*([^;]*)/gi;

export function maskOdbcSecret(cs) {
  return String(cs || '').replace(PWD_KEY, (_m, key) => `${key}=${ODBC_MASK}`);
}

export function hasOdbcSecret(cs) {
  return /\b(PWD|PASSWORD)\s*=\s*[^;]/i.test(String(cs || ''));
}

/**
 * Splice stored password(s) back into an incoming string that still carries the
 * mask, matching them up in order. A value the user actually retyped is kept.
 */
export function unmaskOdbcSecret(incoming, stored) {
  const text = String(incoming || '');
  if (!text.includes(ODBC_MASK)) return text;
  const prev = [];
  String(stored || '').replace(PWD_KEY, (m, _k, val) => { prev.push(val); return m; });
  let i = 0;
  return text.replace(PWD_KEY, (m, key, val) => {
    const stashed = prev[i];
    i += 1;
    return val === ODBC_MASK ? `${key}=${stashed ?? ''}` : m;
  });
}

let odbc = null;
async function lazyLoadOdbc() {
  if (!odbc) odbc = (await import('odbc')).default || (await import('odbc'));
  return odbc;
}

/**
 * Build the connection string. Accepts either:
 *   • conn.connectionString — used verbatim (the power-user path)
 *   • conn.database         — treated as a DSN name
 * Credentials are appended only when supplied, since many file-based drivers
 * (CSV, Excel, Access) take none.
 */
export function odbcConnectionString(conn) {
  // DB rows carry snake_case; a client test-before-save carries camelCase.
  const explicit = String(conn.connection_string || conn.connectionString || '').trim();
  if (explicit) return explicit;

  const dsn = String(conn.database || conn.filepath || '').trim();
  if (!dsn) throw new Error('An ODBC DSN or connection string is required');
  const parts = [`DSN=${dsn}`];
  if (conn.username) parts.push(`UID=${conn.username}`);
  if (conn.password) parts.push(`PWD=${conn.password}`);
  return parts.join(';');
}

async function open(conn) {
  const connectionString = odbcConnectionString(conn);
  checkOwnAccount(connectionString, hasOdbcSecret(connectionString));
  const lib = await lazyLoadOdbc();
  const t = Number(conn.timeout) > 0 ? Math.max(1, Number(conn.timeout)) : 0;

  if (t) {
    try {
      return await lib.connect({ connectionString, connectionTimeout: t, loginTimeout: t });
    } catch (err) {
      // File-based drivers (Text/Excel/dBase/Access) reject SQLSetConnectAttr
      // with IM006 and this package treats that as fatal — so a timeout setting
      // would make those drivers unusable. Fall back to a plain connect.
      const states = (err?.odbcErrors || []).map((e) => e.state).join(' ');
      if (!/IM006/.test(states)) throw err;
    }
  }
  return lib.connect(connectionString);
}

/** Normalise an odbc result (an array carrying `columns`/`count`) to our envelope. */
function shape(result) {
  const rows = Array.isArray(result) ? [...result] : [];
  const fields = (result?.columns || []).map((c) => c.name);
  return {
    success: true,
    rows,
    fields: fields.length ? fields : (rows[0] ? Object.keys(rows[0]) : []),
    rowCount: rows.length,
    affected: typeof result?.count === 'number' && result.count >= 0 ? result.count : rows.length,
  };
}

export async function testOdbc(conn) {
  let c;
  try {
    c = await open(conn);
    return { success: true };
  } catch (err) {
    return { success: false, error: odbcError(err) };
  } finally {
    if (c) { try { await c.close(); } catch { /* already gone */ } }
  }
}

export async function execOdbc(conn, sql, readOnly = true, params = []) {
  let c;
  try {
    c = await open(conn);
    // ODBC has no portable read-only session flag — the caller's guard plus the
    // SELECT/WITH check upstream is what enforces read-only here.
    void readOnly;
    return shape(await c.query(sql, Array.isArray(params) ? params : []));
  } catch (err) {
    return { success: false, error: odbcError(err) };
  } finally {
    if (c) { try { await c.close(); } catch { /* already gone */ } }
  }
}

/** Each engine names its version its own way, and ODBC has no call for it here. */
const VERSIONS = ['SELECT @@VERSION AS version', 'SELECT version() AS version', 'SELECT sqlite_version() AS version', 'SELECT BANNER AS version FROM V$VERSION'];

/** For the Server info window (serverInfo.js): what can be known without knowing the engine. */
export const ASK = {
  odbc: async (conn, fn) => {
    const c = await open(conn);
    try {
      return await fn(async (view) => {
        const tables = [...await c.tables(null, null, null, null)];
        if (view === 'databases') {
          return [...Map.groupBy(tables, (t) => JSON.stringify([t.TABLE_CAT, t.TABLE_SCHEM]))]
            .map(([at, list]) => { const [catalog, schema] = JSON.parse(at); return { catalog, schema, tables: list.length }; });
        }
        const part = (key) => new RegExp(`(?:^|;)\\s*${key}\\s*=\\s*(\\{[^}]*\\}|[^;]*)`, 'i').exec(odbcConnectionString(conn))?.[1] ?? null;
        let version = null;
        for (const sql of VERSIONS) {
          try { version = Object.values((await c.query(sql))[0])[0]; break; } catch { /* another engine */ }
        }
        return [['version', version], ['driver', part('DRIVER')], ['data_source', part('DSN')], ['tables', tables.length]]
          .filter(([, v]) => v !== null).map(([name, value]) => ({ name, value }));
      });
    } catch (err) { throw new Error(odbcError(err)); } finally { await c.close().catch(() => {}); }
  },
};

/**
 * Introspect via the ODBC catalog calls, which every conforming driver
 * implements — that is what makes this generic rather than per-engine.
 */
export async function introspectOdbc(conn) {
  let c;
  try {
    c = await open(conn);
    const tableRows = await c.tables(null, null, null, null);

    // Group columns by table in one pass rather than a call per table.
    const colRows = await c.columns(null, null, null, null);
    const byTable = new Map();
    for (const r of colRows || []) {
      const key = `${r.TABLE_SCHEM || ''}\x00${r.TABLE_NAME}`;
      if (!byTable.has(key)) byTable.set(key, []);
      byTable.get(key).push({
        name: r.COLUMN_NAME,
        type: r.TYPE_NAME || 'unknown',
        rawType: r.TYPE_NAME || 'unknown',
        nullable: r.NULLABLE !== 0,
        default: r.COLUMN_DEF ?? null,
        maxLength: r.COLUMN_SIZE ?? null,
        ordinal: r.ORDINAL_POSITION ?? 0,
      });
    }

    const tables = [];
    for (const t of tableRows || []) {
      // Skip the driver's own catalog objects; keep TABLE and VIEW.
      const kindRaw = String(t.TABLE_TYPE || '').toUpperCase();
      if (kindRaw && !/TABLE|VIEW/.test(kindRaw)) continue;
      if (/SYSTEM/.test(kindRaw)) continue;
      const key = `${t.TABLE_SCHEM || ''}\x00${t.TABLE_NAME}`;
      tables.push({
        name: t.TABLE_NAME,
        schema: t.TABLE_SCHEM || t.TABLE_CAT || 'default',
        type: /VIEW/.test(kindRaw) ? 'view' : 'table',
        columns: (byTable.get(key) || []).sort((a, b) => a.ordinal - b.ordinal),
        foreignKeys: [],
        indices: [],
        uniques: [],
        checks: [],
      });
    }

    // Primary keys, best effort: not every driver implements primaryKeys().
    for (const t of tables) {
      try {
        const pks = await c.primaryKeys(null, t.schema === 'default' ? null : t.schema, t.name);
        const names = new Set((pks || []).map((p) => p.COLUMN_NAME));
        t.columns.forEach((col) => { if (names.has(col.name)) col.isPk = true; });
      } catch { /* driver does not support it — columns simply carry no PK flag */ }
    }

    return { success: true, tables, routines: [] };
  } catch (err) {
    return { success: false, error: odbcError(err) };
  } finally {
    if (c) { try { await c.close(); } catch { /* already gone */ } }
  }
}
