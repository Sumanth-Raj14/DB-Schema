/**
 * jdbc.js — talk to any JDBC driver, through a Java sidecar.
 *
 * This is what opens the whole JDBC ecosystem: Db2, Informix, Teradata, Sybase,
 * SAP HANA, Snowflake, Vertica, Netezza, Presto/Trino, Hive, Impala, Cassandra,
 * Firebird, Ingres, MaxDB — anything that ships a `.jar`. A Node process cannot
 * load a Java driver, so `server/jdbc/Bridge.java` does it and we speak JSON to
 * it over stdin/stdout.
 *
 * The JVM is started once and kept alive, because each driver is cached in its
 * own class loader there: restarting per query would load a second copy of an
 * embedded engine (H2, Derby, HSQLDB) which then fights the first for the
 * database file lock.
 *
 * Connection fields:
 *   jdbcUrl       jdbc:...        (required)
 *   jdbcJars      ; or , separated paths to driver jars (required)
 *   jdbcDriver    driver class    (optional — the jar usually declares it)
 *   username / password
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CATALOG_BY_TYPE } from '../../src/utils/engineCatalog.js';
import { CATALOG_BY_ID, driversDir, jarName } from '../jdbcCatalog.js';
import { checkOwnAccount } from '../windowsSignIn.js';
import { hasOdbcSecret } from './odbc.js';

const BRIDGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'jdbc');

/** Java prints warnings on its own schedule; only JSON lines are ours. */
const isJson = (line) => {
  const t = line.trim();
  return t.startsWith('{') && t.endsWith('}');
};

let proc = null;
let queue = [];        // pending { resolve, reject } in request order
let buffer = '';

function startBridge() {
  if (proc) return proc;
  if (!existsSync(join(BRIDGE_DIR, 'Bridge.class'))) {
    throw new Error(
      'The JDBC bridge is not compiled. Run:  npm run jdbc:build',
    );
  }
  const child = spawn('java', ['-cp', BRIDGE_DIR, 'Bridge'], { stdio: ['pipe', 'pipe', 'pipe'] });

  child.on('error', (err) => {
    // The most common cause by far: no JVM on PATH.
    const msg = /ENOENT/.test(err.message)
      ? 'Java was not found on PATH. JDBC connections need a Java runtime (Java 8 or newer).'
      : err.message;
    queue.splice(0).forEach((q) => q.reject(new Error(msg)));
    proc = null;
  });

  let stderr = '';
  // 'close', not 'exit': stderr has been read in full by then.
  child.on('close', () => {
    const msg = /UnsupportedClassVersionError/.test(stderr)
      ? 'The JDBC bridge was compiled for a newer Java than the one on PATH. Run:  npm run jdbc:build'
      : 'The JDBC bridge stopped unexpectedly.';
    queue.splice(0).forEach((q) => q.reject(new Error(msg)));
    proc = null;
  });

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      // A driver that logs to stdout must not desynchronise the protocol.
      if (!isJson(line)) continue;
      const waiter = queue.shift();
      if (!waiter) continue;
      try {
        waiter.resolve(JSON.parse(line));
      } catch {
        waiter.reject(new Error('The JDBC bridge returned malformed output.'));
      }
    }
  });

  // Driver warnings land here; keep them out of the protocol entirely.
  child.stderr.on('data', (d) => { if (stderr.length < 4000) stderr += d; });

  proc = child;
  return child;
}

/** Send one request and await its reply. Requests are answered in order. */
function call(payload, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = startBridge();
    } catch (err) {
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      const i = queue.findIndex((q) => q.timer === timer);
      if (i >= 0) queue.splice(i, 1);
      reject(new Error('The JDBC bridge did not respond in time.'));
    }, timeoutMs);

    queue.push({
      timer,
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  });
}

/** Stop the sidecar (tests and shutdown). */
export function stopJdbcBridge() {
  if (proc) { proc.kill(); proc = null; }
  queue = [];
  buffer = '';
}

/** Jars may be given separated by ; (Windows habit) or , or newlines. */
export function jdbcJars(conn) {
  return String(conn.jdbcJars ?? conn.jdbc_jars ?? '')
    .split(/[;,\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Fill a URL template from the connection's own host/port/database.
 * A piece the user has not given is left as its literal placeholder, so the
 * error names what is still missing instead of the word "undefined".
 */
export function fillJdbcUrl(template, conn, fallbackPort) {
  return String(template)
    .replace('{host}', conn.host || '{host}')
    .replace('{port}', String(conn.port || fallbackPort || '') || '{port}')
    .replace('{database}', conn.database || conn.filepath || '{database}');
}

/** The downloaded jar for a catalogue driver id, if the driver manager has it. */
function installedJarFor(driverId) {
  if (!driverId) return null;
  const entry = CATALOG_BY_ID[driverId];
  if (!entry) return null;
  const jar = join(driversDir(), jarName(entry));
  return existsSync(jar) ? jar : null;
}

export function jdbcConfig(conn) {
  // An engine chosen by name (SAP HANA, Vertica, Teradata…) carries its own URL
  // syntax, driver class and downloadable jar. Falling back to them here — the
  // one place test/exec/introspect all pass through — is what makes those
  // engines connectable without the user knowing any vendor's URL grammar.
  const preset = CATALOG_BY_TYPE[conn.type] || {};

  // {host}, {port} and {database} are filled from the connection's own fields, whether
  // the address is the engine's own or was taken from the driver list.
  let url = String(conn.jdbcUrl ?? conn.jdbc_url ?? '').trim() || preset.jdbcUrl || '';
  if (url) url = fillJdbcUrl(url, conn, preset.port);

  let jars = jdbcJars(conn);
  if (!jars.length) {
    const auto = installedJarFor(preset.driverId);
    if (auto) jars = [auto];
  }

  if (!url) throw new Error('A JDBC URL is required, for example jdbc:db2://host:50000/SAMPLE');
  if (!/^jdbc:/i.test(url)) throw new Error(`A JDBC URL must start with "jdbc:" — got "${url}"`);
  if (/\{(host|port|database)\}/.test(url)) {
    const missing = [...url.matchAll(/\{(host|port|database)\}/g)].map((m) => m[1]);
    throw new Error(
      `The JDBC URL for ${preset.label || conn.type} still needs ${[...new Set(missing)].join(', ')}: ${url}`,
    );
  }
  if (!jars.length) {
    throw new Error(preset.driverId
      ? `No driver jar for ${preset.label}. Open Manage → Drivers and download it, or give a jar path.`
      : 'At least one driver .jar is required for a JDBC connection.');
  }
  checkOwnAccount(url, !!conn.password || hasOdbcSecret(url));
  return {
    url,
    jars,
    driverClass: String(conn.jdbcDriver ?? conn.jdbc_driver ?? preset.jdbcDriver ?? '').trim(),
    user: conn.username || '',
    password: conn.password || '',
  };
}

export async function testJdbc(conn) {
  try {
    const cfg = jdbcConfig(conn);
    const r = await call({ op: 'test', ...cfg });
    if (!r.ok) return { success: false, error: r.error };
    // Naming the product proves the driver really answered, not just connected.
    return { success: true, info: `${r.product} ${r.version} via ${r.driver}` };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function execJdbc(conn, sql, readOnly = true, params = []) {
  try {
    const cfg = jdbcConfig(conn);
    // The read-only guard runs upstream; the bridge executes what it is given.
    void readOnly;
    void params;
    const r = await call({ op: 'query', ...cfg, sql, maxRows: 5000 });
    if (!r.ok) return { success: false, error: r.error };
    const rows = r.rows || [];
    return {
      success: true,
      rows,
      fields: r.fields || (rows[0] ? Object.keys(rows[0]) : []),
      rowCount: rows.length,
      affected: typeof r.affected === 'number' ? r.affected : rows.length,
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/** For the Server info window (serverInfo.js): what the driver itself knows about the server. */
export const ASK = {
  jdbc: (conn, fn) => fn(async (view) => {
    const r = await call({ op: 'info', view, ...jdbcConfig(conn) });
    if (!r.ok) throw new Error(r.error === 'Unknown op' ? 'The JDBC bridge is older than this app. Run:  npm run jdbc:build' : r.error);
    return r;
  }),
};

// Catalog schemas every JDBC database exposes but nobody wants to browse.
const SYSTEM_SCHEMA = /^(INFORMATION_SCHEMA|SYS|SYSTEM|SYSCAT|SYSIBM|SYSSTAT|PG_CATALOG|PG_TOAST|MSDB|SYSTEM_LOBS)$/i;

/** Columns named by any foreign key on this table. */
function fkCols(t) {
  const out = new Set();
  for (const fk of t.foreignKeys || []) for (const c of fk.columns || []) out.add(c);
  return out;
}

/** Columns covered by a unique index (the primary key is reported separately). */
function uniqueCols(t) {
  const out = new Set();
  for (const ix of t.indices || []) {
    if (!ix.unique) continue;
    for (const c of ix.columns || []) out.add(c);
  }
  return out;
}

export async function introspectJdbc(conn) {
  try {
    const cfg = jdbcConfig(conn);
    const r = await call({ op: 'introspect', ...cfg }, 120000);
    if (!r.ok) return { success: false, error: r.error };

    const tables = (r.tables || [])
      .filter((t) => !SYSTEM_SCHEMA.test(String(t.schema || '')))
      .map((t) => ({
        name: t.name,
        schema: t.schema || 'default',
        type: t.type === 'view' ? 'VIEW' : 'TABLE',
        columns: (t.columns || []).map((c, i) => ({
          name: c.name,
          type: c.type || 'unknown',
          rawType: c.type || 'unknown',
          nullable: c.nullable !== false,
          default: c.default ?? null,
          isPk: (t.primaryKey || []).includes(c.name),
          isFk: fkCols(t).has(c.name),
          isUnique: uniqueCols(t).has(c.name),
          ordinal: i,
        })),
        primaryKey: t.primaryKey || [],
        // Read in the same metadata pass as the columns, so this costs no extra
        // round trip. They used to be hardcoded empty, which meant the ERD drew
        // no relationships at all for a JDBC connection.
        foreignKeys: (t.foreignKeys || []).map((fk) => ({
          name: fk.name,
          columns: fk.columns || [],
          refTable: fk.refTable,
          refSchema: fk.refSchema || undefined,
          refColumns: fk.refColumns || [],
        })),
        indices: (t.indices || []).map((ix) => ({
          name: ix.name,
          unique: !!ix.unique,
          columns: ix.columns || [],
          primary: (t.primaryKey || []).length > 0
            && (ix.columns || []).join(',') === (t.primaryKey || []).join(','),
        })),
        uniques: (t.indices || [])
          .filter((ix) => ix.unique && (ix.columns || []).join(',') !== (t.primaryKey || []).join(','))
          .map((ix) => ({ name: ix.name, columns: ix.columns || [] })),
        checks: [],
      }));

    const schemas = [...new Set(tables.map((t) => t.schema))].sort();
    return {
      success: true,
      engine: 'jdbc',
      tables,
      routines: [],
      schemas: schemas.length ? schemas : ['default'],
      defaultSchema: schemas[0] || 'default',
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
}
