/**
 * verify-ssh.mjs — the SSH tunnel, end to end.
 *
 * The bastion is the SSH library's own server (ssh2), run here; behind it are a
 * throwaway PostgreSQL and a throwaway MongoDB. The connections name a host that
 * only the bastion can resolve, so an answer can only have come through the
 * tunnel. Passwords and keys are made up for the run.
 *
 * Proven: password, key, and passphrase-protected key sign-in; SQL and non-SQL
 * servers; refusals; no SSH session left open afterwards.
 * NOT proven: OpenSSH or any other real SSH server, and jump hosts.
 *
 *   node scripts/verify-ssh.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import ssh2 from 'ssh2';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { freePort, startServer } from '../test/helpers/gateServer.mjs';

const { Server: SshServer, utils } = ssh2;
const HIDDEN = 'db.only-behind-the-bastion.invalid';
const secret = () => randomBytes(12).toString('hex');

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const check = (label, cond, detail = '') => {
  if (!cond) failures++;
  console.log(`  ${cond ? 'PASS' : 'FAIL'}  ${label}${!cond && detail ? ` — ${detail}` : ''}`);
};

const password = secret();
const passphrase = secret();
const openKey = utils.generateKeyPairSync('ed25519');
const lockedKey = utils.generateKeyPairSync('ed25519', { passphrase, cipher: 'aes256-ctr', rounds: 16 });
const allowed = [openKey, lockedKey].map((k) => utils.parseKey(k.public));

const sessions = new Set();
let forwarded = 0;
const bastion = new SshServer({ hostKeys: [utils.generateKeyPairSync('ed25519').private] }, (client) => {
  sessions.add(client);
  client.on('close', () => sessions.delete(client));
  client.on('error', () => {});
  client.on('authentication', (ctx) => {
    if (ctx.username !== 'jump') return ctx.reject();
    if (ctx.method === 'password' && ctx.password === password) return ctx.accept();
    if (ctx.method === 'publickey') {
      const key = allowed.find((k) => ctx.key.data.equals(k.getPublicSSH()));
      if (key && (!ctx.signature || key.verify(ctx.blob, ctx.signature, ctx.hashAlgo) === true)) return ctx.accept();
    }
    ctx.reject(['password', 'publickey']);
  });
  client.on('ready', () => {
    client.on('tcpip', (accept, reject, info) => {
      if (info.destIP !== HIDDEN) return reject();
      const sock = net.connect(info.destPort, '127.0.0.1', () => {
        forwarded++;
        const channel = accept();
        channel.pipe(sock).pipe(channel);
        channel.on('error', () => sock.destroy());
      });
      sock.on('error', () => reject());
    });
  });
});

const dir = mkdtempSync(join(tmpdir(), 'verify-ssh-'));
const stops = [];

async function main() {
  await new Promise((r) => bastion.listen(0, '127.0.0.1', r));
  stops.push(() => bastion.close());

  const pgPort = await freePort();
  const pgServer = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'], databaseDir: join(dir, 'pg'),
    user: 'v', password: 'v', port: pgPort, persistent: true, onLog: () => {}, onError: () => {},
  });
  await pgServer.initialise();
  await pgServer.start();
  stops.push(() => pgServer.stop());
  const db = new pg.Client({ host: '127.0.0.1', port: pgPort, user: 'v', password: 'v', database: 'postgres' });
  await db.connect();
  stops.push(() => db.end());
  await db.query("CREATE TABLE t (id int PRIMARY KEY, v text); INSERT INTO t VALUES (1, 'through the tunnel')");

  const mongo = await MongoMemoryServer.create();
  stops.push(() => mongo.stop());
  const seed = await MongoClient.connect(mongo.getUri());
  await seed.db('shop').collection('items').insertOne({ name: 'through the tunnel' });
  await seed.close();

  const app = await startServer({ appDb: join(dir, 'app.db'), writes: false });
  stops.push(() => app.stop());

  const ssh = { sshEnabled: true, sshHost: '127.0.0.1', sshPort: bastion.address().port, sshUser: 'jump' };
  const postgres = { type: 'postgresql', host: HIDDEN, port: pgPort, username: 'v', password: 'v', database: 'postgres' };
  const mongodb = { type: 'mongodb', host: HIDDEN, port: mongo.instanceInfo.port, database: 'shop' };
  const save = async (name, conn) => {
    await app.call('POST', '/connections', { name, ...conn });
    return (await app.call('GET', '/connections')).json.connections.find((c) => c.name === name).id;
  };
  const test = async (id) => (await app.call('POST', `/connections/test/${id}`)).json;

  const signIns = [
    ['a password', { sshPassword: password }],
    ['a key', { sshPrivateKey: openKey.private }],
    ['a passphrase-protected key', { sshPrivateKey: lockedKey.private, sshPassword: passphrase }],
  ];
  for (const [label, auth] of signIns) {
    const before = forwarded;
    const id = await save(`pg with ${label}`, { ...postgres, ...ssh, ...auth });
    const t = await test(id);
    check(`PostgreSQL, ${label}: the connection test passes`, t?.success === true, JSON.stringify(t));
    const q = await app.call('POST', '/query', { connectionId: id, sql: 'SELECT v FROM t WHERE id = 1' });
    check(`PostgreSQL, ${label}: a query returns the row`, q.json?.rows?.[0]?.v === 'through the tunnel', q.text.slice(0, 200));
    check(`PostgreSQL, ${label}: the bytes went through the bastion`, forwarded > before);
  }

  const mid = await save('mongo', { ...mongodb, ...ssh, sshPassword: password });
  const mt = await test(mid);
  check('MongoDB: the connection test passes', mt?.success === true, JSON.stringify(mt));
  const mq = await app.call('POST', '/query', { connectionId: mid, sql: 'db.items.find({})' });
  check('MongoDB: a query returns the document', mq.json?.rows?.[0]?.name === 'through the tunnel', mq.text.slice(0, 200));

  /* refusals, and the control that the hidden name really is hidden */
  const direct = await test(await save('direct', postgres));
  check('without the tunnel the same host cannot be reached', direct?.success === false, JSON.stringify(direct));
  for (const [label, auth] of [
    ['a wrong password', { sshPassword: secret() }],
    ['a wrong passphrase', { sshPrivateKey: lockedKey.private, sshPassword: secret() }],
    ['a key the bastion does not know', { sshPrivateKey: utils.generateKeyPairSync('ed25519').private }],
  ]) {
    const r = await test(await save(`refused ${label}`, { ...postgres, ...ssh, ...auth }));
    check(`${label} is refused, and reported as the tunnel's fault`,
      r?.success === false && r.diagnostics?.code === 'SSH_TUNNEL_FAILED', JSON.stringify(r).slice(0, 200));
  }

  for (let i = 0; i < 50 && sessions.size; i++) await new Promise((r) => setTimeout(r, 100));
  check('no SSH session is left open', sessions.size === 0, `${sessions.size} still open`);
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
console.log(failures ? `\n${failures} failed\nSSH TUNNEL GATE FAILED` : '\nSSH TUNNEL GATE VERIFIED');
process.exit(failures ? 1 : 0);
