// The Server info window: every engine has tabs, none of them shows a password,
// and the two engines that need no server really answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CATALOG } from '../src/utils/engineCatalog.js';
import { VIEWS, readView, redactRow, redisInfo, viewsOf } from '../server/serverInfo.js';
import { readOnlyStatement } from '../server/writeGate.js';
import { makeUserDb, startServer } from './helpers/gateServer.mjs';

test('every engine in the catalogue has tabs, and every tab a name on the screen', () => {
  const code = readFileSync(new URL('../src/components/ServerInfoModal.jsx', import.meta.url), 'utf8');
  const named = new Set([.../VIEW_LABELS = \{([\s\S]*?)\};/.exec(code)[1].matchAll(/(\w+): '/g)].map((m) => m[1]));
  for (const e of CATALOG) assert.ok(viewsOf(e.kind).length >= 2, `${e.type} (${e.kind}) has no tabs`);
  assert.deepEqual([...new Set(Object.values(VIEWS).flatMap(Object.keys))].filter((v) => !named.has(v)), []);
});

test('the read-only check lets every fixed query through', async () => {
  for (const kind of ['sqlite', 'postgres', 'mysql', 'mssql', 'oracle', 'duckdb', 'questdb', 'snowflake', 'bigquery']) {
    for (const [view, def] of Object.entries(VIEWS[kind])) {
      const asked = [];
      // Refused, each one leads to the next: so all of them are seen.
      const ask = async (text) => { asked.push(text); throw new Error('no'); };
      if (typeof def === 'function') await def(ask, {}).catch(() => {}); else asked.push(...[def].flat());
      assert.ok(asked.length, `${kind} ${view}`);
      for (const text of asked) assert.equal(readOnlyStatement(text, { kind }).reason, undefined, `${kind} ${view}: ${text}`);
    }
  }
});

test('no tab shows a password', () => {
  const hidden = (row) => Object.values(redactRow(row)).includes('********');
  for (const name of ['s3_secret_access_key', 'http_proxy_password', 'keystore_password', 'ssl.keystore.password', 'authToken', 'encryption_options_truststore_password', 'admin-token', 'requirepass_password']) {
    assert.ok(hidden({ name, value: '12345' }), name);
    assert.ok(hidden({ NAME: name, VALUE: 'x' }), `${name}, as Oracle spells its columns`);
  }
  // About passwords, and worth reading.
  for (const [name, value] of [['password_encryption', 'scram-sha-256'], ['validate_password.length', 8], ['default_password_lifetime', 0], ['ssl_passphrase_command_supports_reload', 'off'],
    ['caching_sha2_password_private_key_path', 'private_key.pem'], ['password', ''], ['max_connections', 100], ['has_password', true]]) {
    assert.deepEqual(redactRow({ name, value }), { name, value });
  }
  assert.deepEqual(redactRow({ user: 'a', password_expired: 'N' }), { user: 'a', password_expired: 'N' });
  assert.deepEqual(redactRow({ name: 'primary_conninfo', value: "host=h user=r password='a b' port=1" }).value, 'host=h user=r password=******** port=1');
  assert.deepEqual(redactRow({ job: 'x', address: 'http://me:pw@h:9100/metrics' }).address, 'http://me:********@h:9100/metrics');
  assert.equal(redactRow({ name: 'server_encryption_options', value: { keystore: 'k', keystore_password: 'pw' } }).value, '{"keystore":"k","keystore_password":********}');
  assert.deepEqual(redactRow({ a: null, b: undefined, c: 5, d: ['x'] }), { a: null, b: null, c: 5, d: '["x"]' });
});

test('a newer version is asked first, and its own words are what a failure says', async () => {
  const asked = [];
  const older = await readView('mysql', 'locks', async (text) => { asked.push(text); if (asked.length === 1) throw new Error('no such table'); return { rows: [], fields: ['a'] }; });
  assert.deepEqual([asked.length, older.success, older.fields], [2, true, ['a']]);
  await assert.rejects(readView('mysql', 'locks', async (text) => { throw new Error(/performance_schema/.test(text) ? 'first' : 'second'); }), /first/);
});

test('Redis answers in text', () => {
  assert.deepEqual(redisInfo('# Server\r\nredis_version:8.0\r\n\r\n# Keyspace\r\ndb0:keys=2,expires=0\r\n'), [
    { section: 'Server', name: 'redis_version', value: '8.0' }, { section: 'Keyspace', name: 'db0', value: 'keys=2,expires=0' }]);
});

test('SQLite and DuckDB, through the app: each tab has rows, and a failure still names the tabs', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plc-info-'));
  const app = await startServer({ appDb: join(dir, 'app.db'), writes: false });
  t.after(async () => { app.stop(); await new Promise((r) => { app.proc.on('exit', r); }); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  makeUserDb(join(dir, 'a.sqlite'));
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const duck = await DuckDBInstance.create(join(dir, 'a.duckdb'));
  duck.closeSync();
  for (const type of ['sqlite', 'duckdb']) {
    const { id } = (await app.call('POST', '/connections', { name: type, type, filepath: join(dir, `a.${type}`) })).json;
    const first = (await app.call('POST', '/admin/catalog', { connectionId: id })).json;
    assert.equal(first.kind, 'overview');
    assert.deepEqual(first.views, viewsOf(type));
    for (const kind of first.views) {
      const r = (await app.call('POST', '/admin/catalog', { connectionId: id, kind })).json;
      assert.ok(r.success && r.rows.length && r.fields.length, `${type} ${kind}: ${r.error}`);
    }
    const wrong = await app.call('POST', '/admin/catalog', { connectionId: id, kind: 'constructor' });
    assert.equal(wrong.status, 400);
  }
  const { id } = (await app.call('POST', '/connections', { name: 'gone', type: 'sqlite', filepath: join(dir, 'gone.sqlite') })).json;
  const gone = (await app.call('POST', '/admin/catalog', { connectionId: id })).json;
  assert.deepEqual([gone.success, gone.views], [false, viewsOf('sqlite')]);
  assert.ok(gone.error && gone.diagnostics);
});
