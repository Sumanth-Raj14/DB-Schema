/**
 * verify-server-info.mjs — every tab of the Server info window on REAL servers.
 *
 *   node scripts/verify-server-info.mjs                    SQLite and DuckDB, in files of its own
 *   node scripts/verify-server-info.mjs mongodb postgresql mysql mssql   servers it starts itself
 *   node scripts/verify-server-info.mjs redis=redis://:pw@127.0.0.1:6379/0 …   servers that run already
 *
 * A name is a type of src/utils/engineCatalog.js. An address holds the sign-in
 * and the database; ?name=value adds any other field of a connection. It only
 * reads. A tab must return rows or, where a version has no such thing, say so
 * in the app's own words; and no answer may contain the password.
 *
 * SHOW=1 prints the first rows of each tab.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeUserDb, startServer } from '../test/helpers/gateServer.mjs';
import { ENGINES } from '../server/drivers.js';
import { viewsOf } from '../server/serverInfo.js';
import { servers } from './translateServers.mjs';

const dir = mkdtempSync(join(tmpdir(), 'plc-server-info-'));
// Not a failure: the server has no such thing, and the app says it in words of its own.
const SAID = /^(This server has no users[,:]|This server does not show this to a client|InfluxDB 3 has no users)/;
const stops = [];
const started = servers(dir, stops);
const missing = (why) => { throw new Error(why); };

/** Servers that need nothing but a package of this project. */
const OWN = {
  sqlite: async () => { const file = join(dir, 'own.sqlite'); makeUserDb(file); return { filepath: file }; },
  duckdb: async () => {
    const file = join(dir, 'own.duckdb');
    const { DuckDBInstance } = await import('@duckdb/node-api');
    const db = await DuckDBInstance.create(file);
    const c = await db.connect(); await c.run('CREATE TABLE t AS SELECT 1 AS id'); c.disconnectSync(); db.closeSync();
    return { filepath: file };
  },
  mongodb: async () => {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    const s = await MongoMemoryServer.create({ auth: { enable: true, customRootName: 'plc', customRootPwd: 'plc-Throwaway-1' } });
    stops.push(() => s.stop());
    return { host: '127.0.0.1', port: s.instanceInfo.port, database: 'shop', username: 'plc', password: 'plc-Throwaway-1' };
  },
  postgresql: () => started.postgresql(),
  mysql: async () => (await started.mysqlServer()) ?? missing('MYSQL_BIN_DIR is not set'),
  mssql: async () => (await started.mssql()) ?? missing('LocalDB is not installed'),
};

const fromUrl = (address) => {
  const u = new URL(address);
  return {
    host: u.hostname, port: Number(u.port), database: decodeURIComponent(u.pathname.slice(1)), username: decodeURIComponent(u.username), password: decodeURIComponent(u.password),
    ssl: /^(https|rediss):$/.test(u.protocol), ...Object.fromEntries(u.searchParams),
  };
};

let failed = 0;
const app = await startServer({ appDb: join(dir, 'app.db'), writes: false });
try {
  const asked = process.argv.slice(2);
  for (const arg of asked.length ? asked : ['sqlite', 'duckdb']) {
    const [name, address] = [arg.split('=')[0], arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : null];
    const conn = { name: arg.slice(0, 60), type: name, ...(address?.includes('://') && !address.startsWith('{') ? fromUrl(address) : address ? JSON.parse(address) : await OWN[name]()) };
    const { json: made } = await app.call('POST', '/connections', conn);
    if (!made.id) throw new Error(`${name}: ${JSON.stringify(made)}`);
    const views = viewsOf(ENGINES[conn.type].kind);
    const first = (await app.call('POST', '/admin/catalog', { connectionId: made.id })).json;
    console.log(`\n${conn.type} ${address ?? ''}`.replace(/:[^:@/]*@/, ':…@'));
    if (first.kind !== views[0] || String(first.views) !== String(views)) { failed++; console.log(`  ✗ opens on ${first.kind}, with ${first.views}`); }
    for (const kind of views) {
      const { json: r } = kind === views[0] ? { json: first } : await app.call('POST', '/admin/catalog', { connectionId: made.id, kind });
      // (A test server whose user and password are one word would show it as the user.)
      const leaked = conn.password?.length > 2 && conn.password !== conn.username && JSON.stringify(r).includes(conn.password);
      // An idle server has no locks, and an empty one no indices. Every other tab has something to say.
      const ok = !leaked && (r.success ? r.rows.length > 0 || ['locks', 'targets', 'extensions', 'indices', 'indexes', 'users', ...(['redis', 'odbc'].includes(conn.type) ? ['databases'] : [])].includes(kind) : SAID.test(r.error));
      if (!ok) failed++;
      console.log(`  ${ok ? '✓' : '✗'} ${kind.padEnd(12)} ${r.success ? `${r.rows.length} rows: ${r.fields.join(', ')}` : r.error}${leaked ? '  SHOWS THE PASSWORD' : ''}`);
      if (process.env.SHOW && r.success) for (const row of r.rows.slice(0, Number(process.env.SHOW) || 1)) console.log(`      ${JSON.stringify(row).slice(0, 260)}`);
    }
  }
} catch (err) { failed++; console.log(`✗ ${err.stack}`); } finally {
  await app.stop?.(); app.proc?.kill?.();
  for (const stop of stops) await Promise.resolve().then(stop).catch(() => {});
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows still holds a file */ }
}
console.log(failed ? `\n${failed} FAILED` : '\nVERIFIED');
process.exit(failed ? 1 : 0);
