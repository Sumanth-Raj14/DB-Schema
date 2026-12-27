// ODBC engine: the pure helpers, plus the round-trip of connection_string
// through create/list/update/duplicate. No ODBC driver is needed for any of
// this — the native module is only loaded when a connection is actually opened.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { odbcConnectionString, odbcError, maskOdbcSecret, unmaskOdbcSecret, ODBC_MASK } from '../server/drivers/odbc.js';
import { ENGINES } from '../server/drivers.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3099;
const BASE = `http://127.0.0.1:${PORT}/api`;
const DB_PATH = join(tmpdir(), `plc-odbc-test-${Date.now()}.db`);
let srv;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const post = async (p, b) => (await fetch(BASE + p, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b),
})).json();
const get = async (p) => (await fetch(BASE + p)).json();

before(async () => {
  srv = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB_PATH }, stdio: 'ignore',
  });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/health`)).ok) return; } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error('server did not start');
});

after(() => {
  srv?.kill();
  if (existsSync(DB_PATH)) { try { rmSync(DB_PATH); } catch { /* windows lock */ } }
});

test('odbc is a registered engine', () => {
  assert.equal(ENGINES.odbc.kind, 'odbc');
});

test('connection string: explicit wins, DSN is the fallback, creds appended only when set', () => {
  assert.equal(odbcConnectionString({ connectionString: 'Driver={X};Server=s' }), 'Driver={X};Server=s');
  // A DB row carries snake_case, a not-yet-saved form carries camelCase.
  assert.equal(odbcConnectionString({ connection_string: 'DSN=row' }), 'DSN=row');
  assert.equal(odbcConnectionString({ database: 'MyDsn' }), 'DSN=MyDsn');
  assert.equal(odbcConnectionString({ database: 'D', username: 'u', password: 'p' }), 'DSN=D;UID=u;PWD=p');
  assert.throws(() => odbcConnectionString({}), /DSN or connection string/);
});

test('odbc errors surface the driver diagnostics, and flag the bitness trap', () => {
  const detailed = odbcError({ message: 'Error connecting to the database',
    odbcErrors: [{ state: 'IM002', code: 0, message: 'Data source name not found' }] });
  assert.match(detailed, /IM002/);
  assert.match(detailed, /bitness/);            // by far the most common cause
  // No odbcErrors array — fall back to the plain message rather than "undefined".
  assert.equal(odbcError({ message: 'boom' }), 'boom');
  assert.equal(odbcError(null), 'ODBC error');
});

test('connection_string persists through create, list, update and duplicate', async () => {
  const CS = 'Driver={Microsoft Access Text Driver (*.txt, *.csv)};Dbq=C:\\data;';
  const made = await post('/connections', { name: 'odbc1', type: 'odbc', connectionString: CS });
  assert.equal(made.success, true);

  let conn = (await get('/connections')).connections.find(c => c.name === 'odbc1');
  assert.equal(conn.connection_string, CS);

  const CS2 = 'DSN=Prod';
  const upd = await fetch(`${BASE}/connections/${made.id}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...conn, connectionString: CS2 }),
  }).then(r => r.json());
  assert.equal(upd.success, true);

  const dup = await post(`/connections/${made.id}/duplicate`, {});
  assert.equal(dup.success, true);
  const copy = (await get('/connections')).connections.find(c => c.id === dup.id);
  assert.equal(copy.connection_string, CS2, 'a copy that drops the connection string is a broken copy');
});

test('an inline PWD= is masked on the way out and restored on the way back', () => {
  const cs = 'Driver={X};UID=u;PWD=s3cret;Server=h';
  const masked = maskOdbcSecret(cs);
  assert.ok(!masked.includes('s3cret'));
  assert.equal(unmaskOdbcSecret(masked, cs), cs);
  // A password the user actually retyped must win over the stored one.
  assert.match(unmaskOdbcSecret('PWD=typed;Server=h', cs), /PWD=typed/);
});

test('the API never returns an inline ODBC password, and editing keeps it', async () => {
  const CS = 'Driver={Y};UID=u;PWD=hunter2;Server=h';
  const made = await post('/connections', { name: 'odbc-secret', type: 'odbc', connectionString: CS });

  const listed = (await get('/connections')).connections.find(c => c.id === made.id);
  assert.ok(!JSON.stringify(listed).includes('hunter2'), 'the password must never reach the client');
  assert.equal(listed.hasConnectionSecret, true);
  assert.ok(listed.connection_string.includes(ODBC_MASK));

  // Save the masked value back (what the UI does when the user edits the host only).
  await fetch(`${BASE}/connections/${made.id}`, {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...listed, connectionString: listed.connection_string.replace('Server=h', 'Server=h2') }),
  });
  const again = (await get('/connections')).connections.find(c => c.id === made.id);
  assert.match(again.connection_string, /Server=h2/);
  assert.equal(again.hasConnectionSecret, true, 'the stored password must survive a masked round-trip');
  assert.ok(!JSON.stringify(again).includes('hunter2'));
});
