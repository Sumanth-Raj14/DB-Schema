// Plug-ins: what loads from the folder, what is skipped, and that the app's own
// read-only gate, sign-in and roles stand in front of a plug-in engine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startApp, freePort } from './helpers/gateServer.mjs';
import { loadPlugins } from '../server/plugins.js';
import { ENGINES, testConnection, introspectSchema, executeQuery } from '../server/drivers.js';
import { CATALOG_BY_TYPE } from '../src/utils/engineCatalog.js';

const EXAMPLES = fileURLToPath(new URL('../examples/plugins', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'plugins-'));
const folder = join(dir, 'plugins');
const data = join(dir, 'data');

const add = (name, manifest, code) => {
  mkdirSync(join(folder, name), { recursive: true });
  writeFileSync(join(folder, name, 'plugin.json'), typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  if (code) writeFileSync(join(folder, name, 'index.mjs'), code);
};
const engine = (id) => ({ id, kind: 'engine', label: id });

before(() => {
  cpSync(EXAMPLES, folder, { recursive: true });
  add('spy', engine('spy'), `
    export async function test() {}
    export async function tables() { return [{ name: 'x', columns: [{ name: 'id', type: 'int', primaryKey: true }] }]; }
    export async function query(connection, sql, { readOnly }) {
      (globalThis.spyCalls ??= []).push({ sql, readOnly });
      if (sql.includes('stray')) setTimeout(() => { throw new Error('a stray error'); }, 10);
      return { rows: [{ readOnly }] };
    }`);
  add('bad-json', '{ not json');
  add('bad-escape', { id: 'bad-escape', kind: 'panel', label: 'x', page: '../spy/plugin.json' });
  add('bad-hangs', engine('bad-hangs'), 'await new Promise(() => {});');
  add('bad-no-query', engine('bad-no-query'), 'export function test() {} export function tables() {}');
  add('bad-throws', engine('bad-throws'), 'throw new Error("boom on load");');
  add('zz-same-id', engine('spy'), 'export function test() {} export function tables() {} export function query() {}');
  writeFileSync(join(folder, 'notes.txt'), 'a loose file is not a plug-in');
  mkdirSync(data);
  writeFileSync(join(data, 'people.json'), JSON.stringify([{ id: 1, name: 'a' }, { id: 2, name: 'b' }, { id: 3 }]));
});
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

const jsonConn = () => ({ type: 'plugin:json-folder', filepath: data });

test('good plug-ins load; each broken one is reported and skipped', async () => {
  const summary = await loadPlugins(folder, { timeoutMs: 500 });
  assert.equal(summary.folder, folder);
  assert.deepEqual(summary.engines.map((e) => e.type), ['plugin:json-folder', 'plugin:spy']);
  assert.deepEqual(summary.panels.map((p) => p.id), ['hello-panel']);
  assert.deepEqual(summary.errors.map((e) => e.plugin), ['bad-escape', 'bad-hangs', 'bad-json', 'bad-no-query', 'bad-throws', 'zz-same-id']);
  assert.match(summary.errors.find((e) => e.plugin === 'bad-no-query').error, /query\(\)/);
  assert.equal(ENGINES['plugin:json-folder'].label, 'JSON folder (example)');
  assert.equal(CATALOG_BY_TYPE['plugin:json-folder'].fileBased, true);
});

test('the example engine tests, lists tables and columns, and runs a query', async () => {
  assert.equal((await testConnection(jsonConn())).success, true);
  const bad = await testConnection({ type: 'plugin:json-folder', filepath: join(dir, 'nowhere') });
  assert.equal(bad.success, false);
  assert.ok(bad.diagnostics);
  const schema = await introspectSchema(jsonConn());
  assert.equal(schema.success, true, schema.error);
  assert.equal(schema.tables[0].name, 'people');
  assert.deepEqual(schema.tables[0].columns.map((c) => [c.name, c.type]), [['id', 'number'], ['name', 'string']]);
  const r = await executeQuery(jsonConn(), 'SELECT * FROM "main"."people" LIMIT ? OFFSET ?', { params: [1, 1] });
  assert.deepEqual(r.rows, [{ id: 2, name: 'b' }]);
});

test('the read-only gate stands in front of a plug-in engine', async () => {
  const conn = { type: 'plugin:spy' };
  const before = process.env.ALLOW_DB_WRITES;
  delete process.env.ALLOW_DB_WRITES;
  globalThis.spyCalls = [];
  try {
    for (const sql of ['DELETE FROM x', 'SELECT 1; DROP TABLE x', 'PRAGMA query_only = 0']) {
      assert.equal((await executeQuery(conn, sql)).code, 'READ_ONLY', sql);
    }
    assert.equal((await executeQuery(conn, 'DELETE FROM x', { readOnly: false })).code, 'READ_ONLY');
    assert.deepEqual(globalThis.spyCalls, [], 'the plug-in was never asked');
    assert.equal((await executeQuery(conn, 'SELECT 1')).rows[0].readOnly, true);
    process.env.ALLOW_DB_WRITES = '1';
    assert.equal((await executeQuery(conn, 'DELETE FROM x', { readOnly: false })).rows[0].readOnly, false);
  } finally {
    if (before === undefined) delete process.env.ALLOW_DB_WRITES; else process.env.ALLOW_DB_WRITES = before;
  }
});

/** A server of its own on this plug-in folder. */
async function app(t, env) {
  const port = await freePort();
  const home = mkdtempSync(join(dir, 'app-'));
  const server = await startApp({
    PORT: String(port), DB_PATH: join(home, 'app.db'), APP_DATA_DIR: home, PLUGINS_DIR: folder,
    REQUIRE_AUTH: undefined, API_TOKEN: undefined, ALLOW_DB_WRITES: undefined, PLUGINS: undefined, ...env,
  });
  t.after(async () => { server.kill(); await new Promise((r) => setTimeout(r, 300)); });
  const call = async (method, path, body, token) => {
    const r = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a panel page */ }
    return { status: r.status, json, text, headers: r.headers };
  };
  return { port, call };
}

test('a plug-in engine sits behind sign-in and roles like any other; a panel is served sandboxed', async (t) => {
  const { call } = await app(t, { REQUIRE_AUTH: '1', ALLOW_DB_WRITES: '1', PLUGINS: '1' });
  assert.equal((await call('GET', '/plugins')).status, 401);
  const owner = (await call('POST', '/auth/register', { username: 'o', password: 'password-1' })).json.token;
  await call('POST', '/users', { username: 'v', password: 'password-2', role: 'viewer' }, owner);
  const viewer = (await call('POST', '/auth/login', { username: 'v', password: 'password-2' })).json.token;

  const listed = (await call('GET', '/plugins', undefined, viewer)).json;
  assert.equal(listed.folder, folder);
  assert.equal(listed.engines.length, 2);
  assert.ok(listed.errors.length >= 6);
  assert.equal((await call('POST', '/plugins', {}, owner)).status, 404, 'nothing adds a plug-in');

  const page = await call('GET', `/${listed.panels[0].path}`);
  assert.equal(page.status, 200);
  assert.match(page.text, /IN list builder/);
  assert.match(page.headers.get('content-security-policy'), /^sandbox allow-scripts; default-src 'none';/);
  assert.equal((await call('GET', '/plugins/panel/wrong/hello-panel')).status, 404);

  const make = (name, type, filepath, token) => call('POST', '/connections', { name, type, filepath }, token);
  assert.equal((await make('spy', 'plugin:spy', '', viewer)).status, 403);
  assert.equal((await make('spy', 'plugin:spy', '', owner)).status, 200);
  assert.equal((await make('files', 'plugin:json-folder', data, owner)).status, 200);
  const all = (await call('GET', '/connections', undefined, owner)).json.connections;
  const id = (name) => all.find((c) => c.name === name).id;

  const write = { connectionId: id('spy'), sql: 'DELETE FROM x', allowWrite: true };
  assert.equal((await call('POST', '/query', write, viewer)).json.code, 'READ_ONLY');
  assert.equal((await call('POST', '/query', { connectionId: id('spy'), sql: 'SELECT 1' }, viewer)).json.rows[0].readOnly, true);
  assert.equal((await call('POST', '/query', write, owner)).json.rows[0].readOnly, false);

  const grid = (await call('POST', '/data/rows', { connectionId: id('files'), schema: 'main', table: 'people' }, viewer)).json;
  assert.equal(grid.success, true, grid.error);
  assert.equal(grid.total, 3);
  assert.equal(grid.rows.length, 3);

  // An error the plug-in throws later, outside any call, is logged and the server carries on.
  await call('POST', '/query', { connectionId: id('spy'), sql: "SELECT 'stray'" }, owner);
  await new Promise((r) => setTimeout(r, 300));
  const later = await call('GET', '/plugins', undefined, owner);
  assert.equal(later.status, 200);
  assert.ok(later.json.errors.some((e) => /a stray error/.test(e.error)));
});

test('the desktop app can frame a panel, which sends no Origin and no token', async (t) => {
  const { port, call } = await app(t, { API_TOKEN: 'a-token' });
  const [panel] = (await call('GET', '/plugins', undefined, 'a-token')).json.panels;
  const framed = (path) => new Promise((resolve, reject) => {
    http.request({ host: '127.0.0.1', port, path, headers: { Host: `localhost:${port}`, 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' } },
      (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject).end();
  });
  assert.equal(await framed(`/api/${panel.path}`), 200);
  assert.equal(await framed('/api/plugins'), 403);
});

test('on a shared server nothing is loaded until its owner switches plug-ins on', async (t) => {
  const { call } = await app(t, { REQUIRE_AUTH: '1' });
  const owner = (await call('POST', '/auth/register', { username: 'o', password: 'password-1' })).json.token;
  const listed = (await call('GET', '/plugins', undefined, owner)).json;
  assert.deepEqual([listed.engines, listed.panels], [[], []]);
  assert.match(listed.errors[0].error, /PLUGINS=1/);
});
