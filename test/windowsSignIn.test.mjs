/**
 * Windows (SSPI) and Kerberos sign-in: a PostgreSQL server that asks for it must not stop
 * the app, and a connection that would sign in as the app's own account is used only from here.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testConnection, executeQuery } from '../server/drivers.js';
import { checkOwnAccount, forRequest, mayTakeOwnAccount } from '../server/windowsSignIn.js';
import { jdbcConfig } from '../server/drivers/jdbc.js';
import { freePort, startApp } from './helpers/gateServer.mjs';

const dir = mkdtempSync(join(tmpdir(), 'sso-'));
let app;
// Awaited, with retries: on Windows the app process can still hold files here for a moment.
after(async () => {
  app?.kill();
  await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(() => {});
});

/** Answers the start of a PostgreSQL session with "sign in this way": 7 is GSSAPI, 9 SSPI. */
async function asking(code) {
  const closed = [];
  const server = net.createServer((socket) => {
    closed.push(new Promise((ok) => { socket.on('close', ok); }));
    socket.on('error', () => {});
    socket.once('data', () => {
      const answer = Buffer.alloc(9);
      answer.write('R'); answer.writeInt32BE(8, 1); answer.writeInt32BE(code, 5);
      socket.write(answer);
    });
  });
  await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
  return { server, closed, conn: { type: 'postgresql', host: '127.0.0.1', port: server.address().port, username: 'u', password: 'p', database: 'd' } };
}

test('a PostgreSQL server that asks for SSPI or GSSAPI gives an error, not a crash', async () => {
  for (const code of [7, 9]) {
    const { server, closed, conn } = await asking(code);
    const r = await testConnection(conn);
    assert.equal(r.success, false);
    assert.match(r.error, /Windows \(SSPI\) or Kerberos sign-in/);
    assert.equal(r.diagnostics.code, 'WINDOWS_SIGN_IN');
    assert.match((await executeQuery(conn, 'SELECT 1')).error, /ODBC/);
    await Promise.all(closed);   // hung up, not left waiting
    server.close();
  }
});

const DESKTOP = {}, WEB = { WEB_MODE: '1' };
const PASSWORD = 'Driver={SQL Server};Server=db;Uid=a;Pwd=b';
const TRUSTED = 'Driver={SQL Server};Server=db;Trusted_Connection=yes';

test('what could sign in as the app\'s own account', () => {
  for (const text of [TRUSTED, `${PASSWORD};Trusted_Connection={yes}`, `${PASSWORD};Integrated Security=SSPI`, 'jdbc:sqlserver://db;integratedSecurity=true;password=x',
    'DSN=warehouse;Uid=a;Pwd=b', 'Driver={PostgreSQL ODBC Driver(UNICODE)};Server=db;Uid=a;Pwd=b', 'Driver=C:\\x\\psqlodbc35w.dll;Pwd=b', 'jdbc:postgresql://db/x']) {
    assert.equal(mayTakeOwnAccount(text, true), true, text);
  }
  assert.equal(mayTakeOwnAccount('Driver={SQL Server};Server=db', false), true);
  assert.equal(mayTakeOwnAccount(PASSWORD, true), false);
});

test('it is used on the desktop, and refused on a shared server and from another computer', () => {
  assert.doesNotThrow(() => checkOwnAccount(TRUSTED, false, DESKTOP));
  assert.doesNotThrow(() => checkOwnAccount(PASSWORD, true, WEB));
  for (const env of [WEB, { REQUIRE_AUTH: '1' }, { HOST: '0.0.0.0' }]) assert.throws(() => checkOwnAccount(TRUSTED, false, env), /Refused/);
  // What the request said counts over the environment: a proxied request to a desktop server.
  forRequest(false, () => assert.throws(() => checkOwnAccount(TRUSTED, false, DESKTOP), /Refused/));
});

test('a saved JDBC or ODBC connection is refused when it is used on a shared server', async () => {
  const conn = { type: 'odbc', connectionString: TRUSTED };
  process.env.WEB_MODE = '1';
  try {
    assert.match((await testConnection(conn)).error, /Refused/);
    assert.match((await executeQuery(conn, 'SELECT 1')).error, /Refused/);
    assert.throws(() => jdbcConfig({ type: 'jdbc', jdbcUrl: 'jdbc:sqlserver://db;integratedSecurity=true', jdbcJars: 'x.jar' }), /Refused/);
  } finally { delete process.env.WEB_MODE; }
});

test('the running app refuses it to a request that came through a proxy', async () => {
  const port = await freePort();
  app = await startApp({ PORT: port, DB_PATH: join(dir, 'app.db'), REQUIRE_AUTH: undefined, WEB_MODE: undefined });
  const post = async (headers) => (await fetch(`http://127.0.0.1:${port}/api/connections/test`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ name: 'n', type: 'odbc', connectionString: 'Driver={No Such Driver};Trusted_Connection=yes' }),
  })).json();
  assert.match((await post({ 'x-forwarded-for': '203.0.113.9' })).error, /Refused/);
  assert.doesNotMatch((await post({})).error, /Refused/);
});
