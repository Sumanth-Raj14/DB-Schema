// The command-line console: what is run and with what, who may have it, and (when PSQL_PATH
// names a real psql) the whole path against a throwaway PostgreSQL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { reapEmbeddedPostgres } from './helpers/reapEmbeddedPostgres.mjs';
import { PassThrough } from 'node:stream';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { rm } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { freePort, startApp, makeUserDb } from './helpers/gateServer.mjs';
import { consoleCommand, startConsole, typeInto, isLocalRequest } from '../server/cliConsole.js';
import { liveStream, MAX_BACKLOG } from '../server/liveStream.js';

const STANDIN = fileURLToPath(new URL('./helpers/cliStandIn.mjs', import.meta.url));
const conn = (type, more = {}) => ({ type, host: 'db.example', port: 0, username: 'app', database: 'shop', ...more });
const soon = async (check, tries = 300) => {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail('it did not happen in time');
};

test('the password goes in the environment, and nothing left there can redirect the session', () => {
  const env = { PGHOSTADDR: '10.0.0.9', PGSERVICE: 'x', MYSQL_HOST: 'x', SQLCMDSERVER: 'x', API_TOKEN: 't', PATH: 'p' };
  for (const [type, variable] of [['postgresql', 'PGPASSWORD'], ['mysql', 'MYSQL_PWD'], ['mssql', 'SQLCMDPASSWORD']]) {
    const run = consoleCommand(conn(type), 's3cret', env);
    assert.ok(!JSON.stringify(run.args).includes('s3cret'), type);
    assert.equal(run.env[variable], 's3cret');
    for (const name of ['PGHOSTADDR', 'PGSERVICE', 'MYSQL_HOST', 'SQLCMDSERVER', 'API_TOKEN']) assert.equal(run.env[name], undefined, name);
    assert.equal(run.env.PATH, 'p');
  }
  assert.equal(consoleCommand(conn('mysql'), '', { MYSQL_PATH: 'D:\\tools\\mysql.exe' }).command, 'D:\\tools\\mysql.exe');
  assert.deepEqual(consoleCommand(conn('mssql', { username: '' }), '', {}).args.slice(0, 3), ['-S', 'tcp:db.example,1433', '-E']);
  assert.ok(consoleCommand(conn('mysql', { ssl_mode: 'verify-full', ssl_ca: 'ca.pem' }), '', {}).args.includes('--ssl-mode=VERIFY_IDENTITY'));
  const tunnelled = consoleCommand(conn('postgresql', { host: '127.0.0.1', port: 7000, ssl_mode: 'require', signedFor: { host: 'db.example' } }), '', {}).env;
  assert.deepEqual([tunnelled.PGHOST, tunnelled.PGHOSTADDR, tunnelled.PGSSLMODE], ['db.example', '127.0.0.1', 'require']);
});

test('a saved value that reads as an option is refused', () => {
  for (const [type, more] of [['mysql', { host: '--pager=x' }], ['mysql', { username: '-p' }], ['mssql', { database: '/Q' }],
    ['postgresql', { database: 'host=elsewhere' }], ['postgresql', { database: 'postgresql://elsewhere' }], ['mssql', { host: 'a\nb' }]]) {
    assert.throws(() => consoleCommand(conn(type, more), '', {}), /reads as an option/, JSON.stringify(more));
  }
});

test('only a request from this computer, to an app that is not shared, is local', () => {
  const req = (headers = {}, remoteAddress = '127.0.0.1') => ({ headers, socket: { remoteAddress } });
  assert.equal(isLocalRequest(req(), {}), true);
  assert.equal(isLocalRequest(req({ origin: 'http://localhost:5174', 'sec-fetch-site': 'same-origin' }), {}), true);
  assert.equal(isLocalRequest(req({ origin: 'file://', 'sec-fetch-site': 'cross-site' }), {}), true);
  assert.equal(isLocalRequest(req({ origin: 'http://localhost:9000', 'sec-fetch-site': 'same-site' }), {}), false);
  assert.equal(isLocalRequest(req({ 'x-forwarded-for': '192.0.2.1' }), {}), false);
  assert.equal(isLocalRequest(req({}, '192.0.2.1'), {}), false);
  for (const env of [{ WEB_MODE: '1' }, { REQUIRE_AUTH: '1' }, { HOST: '0.0.0.0' }]) assert.equal(isLocalRequest(req(), env), false);
});

/** A response that records the events written to it. */
const sink = () => {
  const events = [];
  return { events, writeHead() {}, flushHeaders() {}, on() {}, once() {}, end() {}, writableLength: 0, write(t) { events.push(JSON.parse(t)); }, text: () => events.map((e) => e.text || '').join('') };
};

for (const [type, program, variable] of [['mysql', 'mysql', 'MYSQL_PWD'], ['mssql', 'sqlcmd', 'SQLCMDPASSWORD']]) {
  test(`${program}: typed lines reach the program and closing the stream ends it`, async () => {
    const res = sink();
    const stream = liveStream({}, res, { idleMs: 20_000, maxMs: 20_000 });
    let child;
    startConsole(7, consoleCommand(conn(type), 's3cret'), stream, (command, args, options) => {
      child = spawn(process.execPath, [STANDIN, command, ...args], options);
      return child;
    });
    await soon(() => res.text().includes('\n'));
    const started = JSON.parse(res.text().split('\n')[0]);
    assert.equal(started.program, program);
    assert.equal(started[variable], 's3cret');
    assert.ok(!started.args.join(' ').includes('s3cret'));
    const { id } = res.events.find((e) => e.type === 'ready');
    assert.equal(typeInto(8, id, 'x'), false, 'a console belongs to its connection');
    assert.equal(typeInto(7, id, 'select 1'), true);
    await soon(() => res.text().includes('ran select 1'));
    stream.end();
    await soon(() => child.exitCode !== null || child.signalCode !== null);
    assert.equal(typeInto(7, id, 'select 2'), false);
  });
}

test('a window that reads slowly stops the program until it has caught up, and loses nothing', async () => {
  const res = sink();
  let drain;
  res.once = (name, fn) => { if (name === 'drain') drain = fn; };
  const stream = liveStream({}, res, { idleMs: 20_000, maxMs: 20_000 });
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill() {} });
  startConsole(7, consoleCommand(conn('mysql'), ''), stream, () => child);
  res.writableLength = MAX_BACKLOG - 1;
  const write = res.write;
  res.write = (t) => { write(t); res.writableLength += t.length; };
  child.stdout.write('first');
  await soon(() => child.stdout.isPaused() && child.stderr.isPaused());
  child.stdout.write('second');
  res.writableLength = 0;
  drain();
  await soon(() => res.text() === 'firstsecond');
  stream.end();
});

test('a program that is not there gives a plain message naming the setting', async () => {
  const res = sink();
  const stream = liveStream({}, res, { idleMs: 20_000, maxMs: 20_000 });
  startConsole(7, consoleCommand(conn('mysql'), '', { MYSQL_PATH: join(tmpdir(), 'no-such-mysql') }), stream);
  await stream.stopped;
  assert.match(res.events.at(-1).error, /mysql program was not found.*MYSQL_PATH/);
});

async function app(env) {
  const PORT = await freePort();
  const DB_PATH = join(mkdtempSync(join(tmpdir(), 'plc-console-')), 'app.db');
  const proc = await startApp({ PORT, DB_PATH, API_TOKEN: '', REQUIRE_AUTH: '', WEB_MODE: '', ...env });
  const url = (path) => `http://127.0.0.1:${PORT}/api${path}`;
  const call = async (path, body, method = body ? 'POST' : 'GET', token) => {
    const r = await fetch(url(path), { method, body: body && JSON.stringify(body), headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) } });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  /** Open a console and keep reading what it prints. */
  const open = async (id) => {
    const abort = new AbortController();
    const res = await fetch(url(`/connections/${id}/console`), { method: 'POST', signal: abort.signal });
    const events = [];
    const read = (async () => {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let rest = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        const lines = (rest + decoder.decode(value, { stream: true })).split('\n');
        rest = lines.pop();
        events.push(...lines.map((l) => JSON.parse(l)));
      }
    })().catch(() => { /* aborted */ });
    return { status: res.status, events, read, close: () => abort.abort(), text: () => events.map((e) => e.text || '').join('') };
  };
  const stop = async () => {
    if (proc.exitCode === null) await new Promise((r) => { proc.once('exit', r); proc.kill(); });
    rmSync(join(DB_PATH, '..'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  };
  return { call, open, stop };
}

test('a console needs write mode, the connection’s own permission, and an app that is not shared', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'plc-console-user-')), 'u.db');
  makeUserDb(file);
  const pg = { name: 'p', type: 'postgresql', host: '127.0.0.1', port: 1, database: 'x', username: 'u' };

  const reading = await app({ ALLOW_DB_WRITES: '' });
  try {
    const { id } = (await reading.call('/connections', pg)).body;
    assert.deepEqual((await reading.call(`/connections/${id}/tools`)).body.console, { program: 'psql', allowed: false, writes: false });
    assert.equal((await reading.call(`/connections/${id}/console`, {})).body.code, 'READ_ONLY');
    assert.equal((await reading.call(`/connections/${id}/console-allow`, { allow: true }, 'PUT')).status, 403);
    const sqlite = (await reading.call('/connections', { name: 's', type: 'sqlite', filepath: file })).body.id;
    assert.equal((await reading.call(`/connections/${sqlite}/tools`)).body.console, null);
  } finally { await reading.stop(); }

  const writing = await app({ ALLOW_DB_WRITES: '1', PSQL_PATH: join(tmpdir(), 'no-such-psql') });
  try {
    const { id } = (await writing.call('/connections', pg)).body;
    assert.equal((await writing.call(`/connections/${id}/console`, {})).body.code, 'NOT_ALLOWED');
    assert.equal((await writing.call(`/connections/${id}/console-allow`, { allow: true }, 'PUT')).status, 200);
    const missing = await writing.open(id);
    await missing.read;
    assert.match(missing.events.at(-1).error, /psql program was not found.*PSQL_PATH/);
    await writing.call(`/connections/${id}/console-allow`, { allow: false }, 'PUT');
    assert.equal((await writing.call(`/connections/${id}/console`, {})).body.code, 'NOT_ALLOWED');
  } finally { await writing.stop(); }

  const shared = await app({ ALLOW_DB_WRITES: '1', REQUIRE_AUTH: '1' });
  try {
    const owner = (await shared.call('/auth/register', { username: 'own', password: 'password123' })).body.token;
    const { id } = (await shared.call('/connections', pg, 'POST', owner)).body;
    assert.equal((await shared.call(`/connections/${id}/tools`, undefined, 'GET', owner)).body.console, null);
    assert.equal((await shared.call(`/connections/${id}/console-allow`, { allow: true }, 'PUT', owner)).body.code, 'NOT_LOCAL');
    assert.equal((await shared.call(`/connections/${id}/console`, {}, 'POST', owner)).body.code, 'NOT_LOCAL');
  } finally { await shared.stop(); }
});

test('the real psql, against a throwaway PostgreSQL', { skip: !process.env.PSQL_PATH && 'set PSQL_PATH to run it' }, async () => {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dir = mkdtempSync(join(tmpdir(), 'plc-console-pg-'));
  const port = await freePort();
  const pg = new EmbeddedPostgres({ databaseDir: join(dir, 'data'), user: 'v', password: 'pw-for-test', port, persistent: true, authMethod: 'scram-sha-256', onLog: () => {} });
  await pg.initialise();
  await pg.start();
  let server;
  try {
    server = await app({ ALLOW_DB_WRITES: '1' });
    const { id } = (await server.call('/connections', { name: 'p', type: 'postgresql', host: '127.0.0.1', port, database: 'postgres', username: 'v', password: 'pw-for-test' })).body;
    await server.call(`/connections/${id}/console-allow`, { allow: true }, 'PUT');
    const console_ = await server.open(id);
    await soon(() => console_.events.some((e) => e.type === 'ready'));
    const session = console_.events.find((e) => e.type === 'ready').id;
    const type = async (line, expected) => {
      assert.equal((await server.call(`/connections/${id}/console/${session}/input`, { text: line })).status, 200);
      await soon(() => expected.test(console_.text()));
    };
    await type('select current_user, 40 + 2 as answer;', /v\s+\|\s+42/);
    await type('create table made_here(a int);', /CREATE TABLE/);
    await type('\\dt', /made_here/);
    await type('select nothing_of_the_kind;', /does not exist/);
    const backends = async () => (await server.call('/query', { connectionId: id, sql: "select count(*)::int as n from pg_stat_activity where application_name = 'psql'" })).body.rows[0].n;
    assert.equal(await backends(), 1);
    console_.close();
    await soon(async () => (await backends()) === 0);

    const second = await server.open(id);
    await soon(() => second.events.some((e) => e.type === 'ready'));
    await server.call(`/connections/${id}/console/${second.events.find((e) => e.type === 'ready').id}/input`, { text: '\\q' });
    await second.read;
    assert.deepEqual(second.events.at(-1), { type: 'end', reason: 'exit', code: 0 });
  } finally {
    await server?.stop();
    await pg.stop();
    reapEmbeddedPostgres();
    // Removed here, with retries: Windows holds the files a moment after the server has gone.
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(() => {}); // Windows can hold PostgreSQL's files after it stops
  }
});
