// Setting up a connection: AWS IAM sign-in, SSH keys, pooling behind a tunnel,
// deleting a pooled connection, and export/import. There is no AWS account here:
// the IAM tests look at what the pg and mysql2 drivers are HANDED. The SSH
// tunnel is real, against a stand-in SSH server made from the ssh2 package.
import { test, before, after, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'conn-setup-'));
process.env.DB_PATH = join(dir, 'app.db');

// The server's own copies of the drivers: the ones drivers.js loads.
const require = createRequire(new URL('../server/drivers.js', import.meta.url));
const pg = require('pg');
const mysql = require('mysql2/promise');
const express = require('express');

/** What each driver was handed. Nothing connects to a database. */
const handed = { pg: [], mysql: [] };
let refusal = 'captured';
const captured = () => Object.assign(new Error(refusal), { code: 'CAPTURED' });
pg.Client.prototype.connect = function connect(done) {
  handed.pg.push(this);
  if (done) { process.nextTick(done, captured()); return undefined; }
  return Promise.reject(captured());
};
mysql.createConnection = async (cfg) => { handed.mysql.push(cfg); throw captured(); };
mysql.createPool = (cfg) => { handed.mysql.push(cfg); return { getConnection: async () => { throw captured(); }, end: async () => {} }; };

const PASSPHRASE = 'open sesame';
const pem = (more = {}) => generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'pkcs1', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs1', format: 'pem', ...more },
}).privateKey;
const lockedKey = pem({ cipher: 'aes-256-cbc', passphrase: PASSPHRASE });
const openKey = pem();

/** The same kind of key as PuTTYgen saves it without a passphrase (.ppk, version 2). */
function puttyKey(source) {
  const k = createPrivateKey(source).export({ format: 'jwk' });
  const text = (b) => { const n = Buffer.alloc(4); n.writeUInt32BE(b.length); return Buffer.concat([n, b]); };
  const number = (v) => { const b = Buffer.from(v, 'base64url'); return text(b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b); };
  const [type, cipher, comment] = ['ssh-rsa', 'none', 'test'];
  const open = Buffer.concat([text(Buffer.from(type)), number(k.e), number(k.n)]);
  const secret = Buffer.concat([number(k.d), number(k.p), number(k.q), number(k.qi)]);
  const mac = createHmac('sha1', createHash('sha1').update('putty-private-key-file-mac-key').digest())
    .update(Buffer.concat([type, cipher, comment].map((s) => text(Buffer.from(s))).concat(text(open), text(secret)))).digest('hex');
  const lines = (b) => b.toString('base64').match(/.{1,64}/g);
  return [`PuTTY-User-Key-File-2: ${type}`, `Encryption: ${cipher}`, `Comment: ${comment}`,
    `Public-Lines: ${lines(open).length}`, ...lines(open), `Private-Lines: ${lines(secret).length}`, ...lines(secret), `Private-MAC: ${mac}`, ''].join('\r\n');
}

let drivers, tunnel, pool, sshServer, ssh, http, api;

before(async () => {
  const { Server } = require('ssh2');
  sshServer = new Server({ hostKeys: [pem()] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (ctx) => (ctx.method === 'publickey' ? ctx.accept() : ctx.reject(['publickey'])));
  });
  await new Promise((r) => { sshServer.listen(0, '127.0.0.1', r); });
  ssh = { sshEnabled: true, sshHost: '127.0.0.1', sshPort: sshServer.address().port, sshUser: 'deploy', sshPrivateKey: openKey };

  drivers = await import('../server/drivers.js');
  tunnel = await import('../server/sshTunnel.js');
  pool = await import('../server/pool.js');

  const { default: routes } = await import('../server/routes/connections.js');
  const app = express();
  app.use(express.json());
  app.use('/connections', routes);
  await new Promise((r) => { http = app.listen(0, '127.0.0.1', r); });
  api = async (method, path = '', body) => (await fetch(`http://127.0.0.1:${http.address().port}/connections${path}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
  })).json();
});
after(async () => {
  sshServer?.close();
  http?.closeAllConnections();
  http?.close();
  (await import('../server/db.js')).getDb().close();
  rmSync(dir, { recursive: true, force: true });
});
afterEach(() => { refusal = 'captured'; handed.pg.length = 0; handed.mysql.length = 0; pool.clearPools(); mock.timers.reset(); });

const iam = (more) => ({
  type: 'postgresql', host: 'db.example', port: 5432, database: 'app', username: 'reader',
  authMode: 'aws-iam', awsRegion: 'us-east-1', awsAccessKeyId: 'AKIDEXAMPLE', awsSecretAccessKey: 'not-a-real-secret', ...more,
});
const signedAt = (token) => /X-Amz-Date=(\w+)/.exec(token)[1];

/* ── AWS IAM sign-in ──────────────────────────────────────────────────────── */

test('IAM through an SSH tunnel: the token is signed for the database, not for the local forward', async () => {
  await drivers.testConnection(iam(ssh));
  const [client] = handed.pg;
  assert.equal(client.host, '127.0.0.1', 'the driver dials the tunnel');
  assert.match(await client.password(), /^db\.example:5432\/\?Action=connect&DBUser=reader&/);
});

test('IAM turns encryption on, and leaves a stricter setting alone', async () => {
  for (const sslMode of ['', 'disable', 'prefer']) await drivers.testConnection(iam({ sslMode }));
  await drivers.testConnection(iam({ type: 'mysql', port: 3306 }));
  assert.equal(handed.pg.length, 3);
  assert.equal(handed.pg.every((c) => !!c.ssl), true, 'every PostgreSQL connection asks for TLS');
  assert.ok(handed.mysql[0].ssl, 'and so does MySQL');
  handed.pg.length = 0;
  await drivers.testConnection(iam({ sslMode: 'verify-full' }));
  assert.equal(handed.pg[0].ssl.rejectUnauthorized, true);
  // A server without TLS is an error, not a reason to send the token in the clear.
  handed.pg.length = 0;
  refusal = 'The server does not support SSL connections';
  await drivers.testConnection(iam({ sslMode: 'prefer' }));
  assert.equal(handed.pg.length, 1);
  refusal = 'captured';
  // A password connection keeps what the form says.
  handed.pg.length = 0;
  await drivers.testConnection({ ...iam(), authMode: '', password: 'pw' });
  assert.equal(handed.pg[0].ssl, false);
});

test('IAM: each new connection of a pool makes its own token', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2030, 0, 1) });
  await drivers.executeQuery(iam({ pooled: 1 }), 'SELECT 1');
  await drivers.executeQuery(iam({ pooled: 1, type: 'mysql', port: 3306 }), 'SELECT 1');
  const password = () => handed.pg[0].password();
  const clear = () => handed.mysql[0].authPlugins.mysql_clear_password({})().toString();
  const first = [signedAt(await password()), signedAt(clear())];
  mock.timers.setTime(Date.UTC(2030, 0, 1, 0, 20));
  assert.deepEqual(first, ['20300101T000000Z', '20300101T000000Z']);
  assert.deepEqual([signedAt(await password()), signedAt(clear())], ['20300101T002000Z', '20300101T002000Z']);
  assert.ok(clear().endsWith('\0'), 'as MySQL takes a clear password');
});

test('IAM: a MySQL token is signed for port 3306 when none is saved', async () => {
  await drivers.testConnection(iam({ type: 'mariadb', port: 0 }));
  assert.match(handed.mysql[0].password, /^db\.example:3306\//);
});

/* ── SSH keys and pooling ─────────────────────────────────────────────────── */

test('an SSH key with a passphrase opens the tunnel', async () => {
  const conn = { ...ssh, sshPrivateKey: lockedKey, host: 'db.example', port: 5432 };
  await assert.rejects(tunnel.openTunnel(conn), /passphrase/i);
  (await tunnel.openTunnel({ ...conn, sshPassword: PASSPHRASE })).close();
  // A password left over from before is ignored by a key that has no passphrase.
  (await tunnel.openTunnel({ ...conn, sshPrivateKey: openKey, sshPassword: 'an old password' })).close();
  (await tunnel.openTunnel({ ...conn, sshPrivateKey: puttyKey(openKey), sshPassword: 'an old password' })).close();
});

test('behind an SSH tunnel no pool is opened: each one would be used once', async () => {
  for (const type of ['postgresql', 'mysql']) {
    await drivers.executeQuery({ type, host: 'db.example', port: 5432, username: 'u', password: 'p', pooled: 1, ...ssh }, 'SELECT 1');
  }
  assert.deepEqual([handed.pg.length, handed.mysql.length, pool.poolCount()], [1, 1, 0]);
});

/* ── Deleting and changing a pooled connection ────────────────────────────── */

test('deleting or changing a connection closes its pools, and only its own', async () => {
  const conn = { name: 'pooled', type: 'postgresql', host: 'db.example', port: 5432, database: 'app', username: 'u', pooled: true };
  const { id } = await api('POST', '', conn);
  const closed = [];
  const open = (owner, name) => pool.acquirePool(name, () => name, { owner, onEvict: (v) => closed.push(v) });

  await open(id, 'before the change');
  await api('PUT', `/${id}`, { ...conn, host: 'db2.example' });
  assert.deepEqual(closed, ['before the change']);

  await open(id, 'one');
  await open(id, 'another database');
  await open(id + 1, 'somebody else');
  await api('DELETE', `/${id}`);
  assert.deepEqual(closed.slice(1), ['one', 'another database']);
  assert.equal(pool.poolCount(), 1);
});

test('a pool still opening when its connection is deleted is closed once it is open', async () => {
  const closed = [];
  let ready;
  const opening = pool.acquirePool('slow', () => new Promise((r) => { ready = r; }), { owner: 9, onEvict: (v) => closed.push(v) });
  await new Promise((r) => { setImmediate(r); });
  pool.closePools(9);
  ready('the pool');
  assert.equal(await opening, 'the pool');
  assert.deepEqual([closed, pool.poolCount()], [['the pool'], 0]);
});

test('the pool a query uses belongs to its saved connection', async () => {
  await drivers.executeQuery(iam({ id: 41, pooled: 1 }), 'SELECT 1');
  assert.equal(pool.poolCount(), 1);
  pool.closePools('41');
  assert.equal(pool.poolCount(), 0);
});

/* ── Export and import ────────────────────────────────────────────────────── */

test('exporting and importing keeps how a connection signs in', async () => {
  const aws = { name: 'aws', type: 'postgresql', host: 'db.example', username: 'u', authMode: 'aws-iam', awsRegion: 'eu-west-1', awsAccessKeyId: 'AKIDEXAMPLE' };
  const entra = { name: 'entra', type: 'mssql', host: 'db.example', authMode: 'entra' };
  for (const c of [aws, entra]) await api('POST', '', c);
  const document = await api('GET', '/export');
  for (const c of (await api('GET')).connections) await api('DELETE', `/${c.id}`);
  await api('POST', '/import', { document });
  const by = async (name) => (await api('GET')).connections.find((c) => c.name === name);
  const back = await by('aws');
  assert.deepEqual([back.auth_mode, back.aws_region, back.aws_access_key_id], ['aws-iam', 'eu-west-1', 'AKIDEXAMPLE']);
  assert.equal((await by('entra')).auth_mode, 'entra');

  // Overwriting with a password connection must not leave the old way of signing in.
  const plain = document.connections.filter((c) => c.name === 'entra').map((c) => ({ ...c, auth_mode: undefined }));
  await api('POST', '/import', { document: { ...document, connections: plain }, onConflict: 'overwrite' });
  assert.equal((await by('entra')).auth_mode, '');
});

test('syncing between computers keeps it too, with no keys in the file', async () => {
  const { syncWith } = await import('../src/utils/cloudSync.js');
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  let written = '';
  await syncWith({ read: async () => '', write: async (text) => { written = text; } }, {
    getConnections: async () => ({ connections: [
      { id: 1, name: 'aws', type: 'postgresql', auth_mode: 'aws-iam', aws_region: 'eu-west-1', aws_access_key_id: 'AKIDEXAMPLE', driver_props: '{"application_name":"x"}' },
      { id: 2, name: 'flake', type: 'snowflake', subsystem: 'WH', driver_props: '{"role":"ANALYST","schema":"SALES"}' },
    ] }),
  });
  const [aws, flake] = JSON.parse(written).connections;
  assert.deepEqual([aws.auth_mode, aws.aws_region, aws.aws_access_key_id, aws.driver_props], ['aws-iam', 'eu-west-1', undefined, undefined]);
  assert.deepEqual(JSON.parse(flake.driver_props), { role: 'ANALYST', schema: 'SALES' });
});

test('the server saves a warehouse role and schema, and still refuses other properties', async () => {
  const save = (type, driverProps) => api('POST', '', { name: `${type} ${driverProps}`, type, driverProps });
  assert.equal((await save('snowflake', '{"role":"ANALYST","schema":"SALES"}')).success, true);
  assert.equal((await save('databricks', '{"schema":"sales"}')).success, true);
  assert.match((await save('databricks', '{"role":"ANALYST"}')).error, /"role" was refused/);
  assert.match((await save('snowflake', '{"host":"elsewhere"}')).error, /"host" was refused/);
});

/* ── Installing ───────────────────────────────────────────────────────────── */

test('a plain `npm install` installs the SSH tunnel package', () => {
  const read = (name) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));
  assert.equal(read('package.json').dependencies.ssh2, read('server/package.json').dependencies.ssh2);
  assert.ok(read('package-lock.json').packages['node_modules/ssh2'], 'and the lock file says so');
});
