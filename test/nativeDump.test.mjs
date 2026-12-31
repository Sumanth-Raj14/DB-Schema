// The pg_dump / mysqldump backup: what is run, what is said when it cannot be, and that the
// password is never among the arguments. The dump program itself is not needed here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { dumpCommand, olderDumpTool } from '../server/cliConsole.js';
import { freePort, startApp } from './helpers/gateServer.mjs';

const conn = (type, more = {}) => ({ type, host: 'db.example', port: 0, username: 'app', database: 'shop', ssl_mode: 'require', ...more });

test('the password goes by the environment, never in the arguments', () => {
  for (const type of ['postgresql', 'mysql', 'mariadb']) {
    const c = dumpCommand(conn(type), 's3cret', { PATH: 'p', PGHOSTADDR: '10.9.9.9' });
    assert.ok(!c.args.join(' ').includes('s3cret'), type);
    assert.equal(c.env[type === 'postgresql' ? 'PGPASSWORD' : 'MYSQL_PWD'], 's3cret');
    assert.equal(c.env.PGHOSTADDR, undefined, 'a setting left in the environment does not redirect it');
  }
});

test('each tool gets the connection, its TLS setting and the database', () => {
  const pg = dumpCommand(conn('postgresql'), '', { PG_DUMP_PATH: 'C:/tools/pg_dump' });
  assert.equal(pg.command, 'C:/tools/pg_dump');
  assert.deepEqual([pg.env.PGHOST, pg.env.PGPORT, pg.env.PGDATABASE, pg.env.PGSSLMODE], ['db.example', '5432', 'shop', 'require']);
  // Through a tunnel the certificate still names the real server.
  const hop = dumpCommand(conn('postgresql', { host: '127.0.0.1', port: 5999, signedFor: { host: 'db.example', port: 5432 } }), '', {});
  assert.deepEqual([hop.env.PGHOST, hop.env.PGHOSTADDR, hop.env.PGPORT], ['db.example', '127.0.0.1', '5999']);
  const my = dumpCommand(conn('mysql'), '', {});
  assert.equal(my.command, 'mysqldump');
  assert.deepEqual(my.args, ['--host=db.example', '--port=3306', '--user=app', '--protocol=TCP', '--default-character-set=utf8mb4', '--ssl-mode=REQUIRED', '--single-transaction', '--routines', '--events', 'shop']);
  assert.throws(() => dumpCommand(conn('mysql', { database: '--all-databases' }), '', {}), /reads as an option/);
});

test('a tool older than the server is recognised, and only when it can be compared', () => {
  assert.deepEqual(olderDumpTool('pg_dump', 'pg_dump (PostgreSQL) 15.6', '17.2 (Debian 17.2-1)'), { tool: '15', server: '17' });
  assert.equal(olderDumpTool('pg_dump', 'pg_dump (PostgreSQL) 18.4', '17.2'), null);
  assert.equal(olderDumpTool('pg_dump', 'pg_dump (PostgreSQL) 17.0', '17.6'), null, 'a later minor of the same major is fine');
  assert.deepEqual(olderDumpTool('mysqldump', 'mysqldump  Ver 8.0.36 for Win64 on x86_64 (MySQL Community Server - GPL)', '8.4.5'), { tool: '8.0', server: '8.4' });
  assert.equal(olderDumpTool('mysqldump', 'mysqldump  Ver 8.4.5 for Win64', '8.0.36'), null);
  assert.deepEqual(olderDumpTool('mysqldump', 'mysqldump  Ver 10.19 Distrib 10.6.1-MariaDB, for Win64', '11.4.2-MariaDB'), { tool: '10.6', server: '11.4' });
  assert.equal(olderDumpTool('mysqldump', 'C:\\x\\mariadb-dump.exe from 11.4.14-MariaDB, client 10.19', '11.4.14-MariaDB'), null);
  assert.equal(olderDumpTool('mysqldump', 'mysqldump  Ver 8.4.5 for Win64', '11.4.2-MariaDB'), null, 'MySQL and MariaDB are not compared');
});

const PORT = await freePort();
const dir = mkdtempSync(join(tmpdir(), 'plc-native-'));
let srv;
const post = async (path, body) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
};
before(async () => {
  const gone = join(dir, 'no-such-program');
  srv = await startApp({ PORT, DB_PATH: join(dir, 'app.db'), REQUIRE_AUTH: '', API_TOKEN: '', WEB_MODE: '', PG_DUMP_PATH: gone, MYSQLDUMP_PATH: gone });
});
after(async () => {
  if (srv) { const exited = new Promise((r) => srv.once('exit', r)); srv.kill(); await exited; }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('a missing dump program is named, with the setting that points at it', async () => {
  for (const [type, program] of [['postgresql', 'pg_dump'], ['mysql', 'mysqldump']]) {
    const { id } = await post('/connections', { name: type, type, host: '127.0.0.1', port: 1, username: 'u', database: 'shop' });
    const r = await post('/backup/native', { connectionId: id });
    assert.equal(r.diagnostics?.code, 'TOOL_MISSING', JSON.stringify(r));
    assert.ok(r.error.includes(`${program.toUpperCase()}_PATH`), r.error);
  }
});

test('a password with letters outside ASCII goes to the dump program in a file', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { dumpCommand, passwordInFile } = await import('../server/cliConsole.js');
  const dir = mkdtempSync(join(tmpdir(), 'dump-auth-'));
  const conn = (type) => ({ type, host: '127.0.0.1', username: 'u', database: 'shop' });
  try {
    const plain = dumpCommand(conn('mysql'), 's3cret', {});
    assert.equal(await passwordInFile(plain, 's3cret', dir), plain, 'a plain password stays in the environment');

    const my = await passwordInFile(dumpCommand(conn('mysql'), 'pä"\\x', {}), 'pä"\\x', dir);
    assert.equal(my.args[0], `--defaults-extra-file=${join(dir, 'auth')}`);
    assert.equal(my.env.MYSQL_PWD, undefined);
    assert.equal(readFileSync(join(dir, 'auth'), 'utf8'), '[client]\npassword="pä\\"\\\\x"\n');
    assert.ok(!my.args.some((a) => a.includes('pä')), 'never an argument');

    const pg = await passwordInFile(dumpCommand(conn('postgresql'), 'é:\\y', {}), 'é:\\y', dir);
    assert.deepEqual([pg.env.PGPASSWORD, pg.env.PGPASSFILE], [undefined, join(dir, 'auth')]);
    assert.equal(readFileSync(join(dir, 'auth'), 'utf8'), '*:*:*:*:é\\:\\\\y\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
