/**
 * verify-odbc.mjs — the ODBC connection type, against a real ODBC driver.
 *
 * Uses the PostgreSQL ODBC driver (psqlODBC) with a throwaway PostgreSQL, through
 * the app's own routes. Install that driver first; its name can be given in
 * ODBC_PG_DRIVER if it differs from the usual one.
 *
 * NOT proven: any other ODBC driver, a DSN set up in the operating system, and
 * unixODBC on Linux or macOS unless the script is run there.
 *
 *   node scripts/verify-odbc.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { freePort, startServer } from '../test/helpers/gateServer.mjs';

const DRIVER = process.env.ODBC_PG_DRIVER
  || (process.platform === 'win32' ? 'PostgreSQL ODBC Driver(UNICODE)' : 'PostgreSQL Unicode');

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const check = (label, cond, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && detail ? ` — ${detail}` : ''}`);
};

const dir = mkdtempSync(join(tmpdir(), 'verify-odbc-'));
const stops = [];

async function main() {
  const password = randomBytes(12).toString('hex');
  const port = await freePort();
  const server = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'], initdbFlags: ['--encoding=UTF8', '--locale=C'], databaseDir: join(dir, 'pg'),
    user: 'v', password, port, persistent: true, authMethod: 'scram-sha-256', onLog: () => {}, onError: () => {},
  });
  await server.initialise();
  await server.start();
  stops.push(() => server.stop());
  const db = new pg.Client({ host: '127.0.0.1', port, user: 'v', password, database: 'postgres' });
  await db.connect();
  stops.push(() => db.end());
  await db.query("CREATE TABLE people (id int PRIMARY KEY, name text NOT NULL); INSERT INTO people VALUES (1, 'Zoë'), (2, '東京')");

  const off = await startServer({ appDb: join(dir, 'off.db'), writes: false });
  stops.push(() => off.stop());
  const on = await startServer({ appDb: join(dir, 'on.db'), writes: true });
  stops.push(() => on.stop());
  const text = (pwd) => `Driver={${DRIVER}};Server=127.0.0.1;Port=${port};Database=postgres;Uid=v;Pwd=${pwd};`;
  const save = async (app, name, pwd) => {
    await app.call('POST', '/connections', { name, type: 'odbc', connectionString: text(pwd) });
    return (await app.call('GET', '/connections')).json.connections.find((c) => c.name === name);
  };

  const conn = await save(off, 'odbc', password);
  const t = (await off.call('POST', `/connections/test/${conn.id}`)).json;
  check('the connection test passes', t?.success === true, t?.error);
  if (!t?.success) throw new Error(`could not connect with "${DRIVER}": install psqlODBC, or set ODBC_PG_DRIVER`);
  const listed = JSON.stringify((await off.call('GET', '/connections')).json);
  check('the password is not sent back to the screen', !listed.includes(password) && listed.includes('Pwd=********'));

  const q = await off.call('POST', '/query', { connectionId: conn.id, sql: 'SELECT id, name FROM people ORDER BY id' });
  check('a query returns the rows, non-Latin text intact',
    q.json?.rows?.map((r) => r.name).join() === 'Zoë,東京', q.text.slice(0, 200));

  const tree = await off.call('POST', '/schema/introspect', { connectionId: conn.id });
  check('the table tree lists the table and its columns',
    /"people"/.test(tree.text) && /"name"/.test(tree.text), tree.text.slice(0, 200));

  const bad = (await off.call('POST', `/connections/test/${(await save(off, 'bad', 'not-the-password')).id}`)).json;
  check('a wrong password is refused with the driver\'s own reason', bad?.success === false && /password|28P01|08001/i.test(bad.error), bad?.error);

  const refused = await off.call('POST', '/query', { connectionId: conn.id, sql: "INSERT INTO people VALUES (3, 'x')", allowWrite: true });
  const count = async () => (await db.query('SELECT count(*)::int AS n FROM people')).rows[0].n;
  check('writes off: an insert is refused and nothing changes', refused.json?.success === false && (await count()) === 2, refused.text.slice(0, 200));

  const writer = await save(on, 'odbc', password);
  const done = await on.call('POST', '/query', { connectionId: writer.id, sql: "INSERT INTO people VALUES (3, 'x')", allowWrite: true });
  check('writes on: the same insert goes through', done.json?.success === true && (await count()) === 3, done.text.slice(0, 200));
}

try {
  await main();
} catch (e) {
  failures++;
  console.log(`  FAIL  ${e?.message || 'a test server did not start'}`);
} finally {
  for (const s of stops.reverse()) { try { await s(); } catch { /* already down */ } }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* released later */ }
}
console.log(failures ? `\n${failures} failed\nODBC GATE FAILED` : '\nODBC GATE VERIFIED');
process.exit(failures ? 1 : 0);
