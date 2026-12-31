// The Electron main process starts the API server under system node and falls
// back to fork() when that cannot be spawned. The log readers and the exit
// handler used to be attached only to the failed spawn, so the fork's stdio
// pipes were never drained (the server blocks once the OS pipe buffer fills)
// and its exit never cleared the handle. These tests drive the launcher with
// fake child processes; no Electron, no real server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';

// main.js imports 'electron', which under plain node is only the binary path.
// Stand in a module whose app never becomes ready, so importing main.js cannot
// start a window or a real server.
const ELECTRON_STUB = `
const noop = () => {};
export const app = { whenReady: () => new Promise(noop), on: noop };
export const ipcMain = { handle: noop, on: noop };
export const BrowserWindow = class {};
export const dialog = {};
export const Menu = {};
export const shell = {};
export const session = {};
`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'electron') {
      return { url: `data:text/javascript,${encodeURIComponent(ELECTRON_STUB)}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { launchServerProcess, wireServerProcess, serverHome, contentPolicy } = await import('../electron/main.js');

function fakeChild({ pid } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

function harness({ spawnThrows = false, spawnPid } = {}) {
  const spawned = fakeChild({ pid: spawnPid });
  const forked = fakeChild({ pid: 2 });
  const calls = { spawn: 0, fork: 0 };
  const logs = [];
  const errors = [];
  const changes = [];
  launchServerProcess('server/index.js', {
    spawnFn: () => {
      calls.spawn++;
      if (spawnThrows) throw new Error('spawn unavailable');
      return spawned;
    },
    forkFn: () => { calls.fork++; return forked; },
    onChange: (child) => changes.push(child),
    log: (m) => logs.push(m),
    logError: (m) => errors.push(m),
  });
  const current = () => changes.at(-1);
  return { spawned, forked, calls, logs, errors, changes, current };
}

test('a spawn that never starts is replaced by a fork whose pipes are drained', () => {
  const h = harness();
  h.spawned.emit('error', new Error('system node missing'));

  assert.equal(h.calls.fork, 1);
  assert.equal(h.current(), h.forked);
  h.forked.stdout.emit('data', 'listening on 3042');
  h.forked.stderr.emit('data', 'warning from server');
  assert.ok(h.logs.includes('[Server] listening on 3042'), 'fork stdout must be read');
  assert.ok(h.errors.includes('[Server Error] warning from server'), 'fork stderr must be read');
});

test('the fork exiting clears the server handle', () => {
  const h = harness();
  h.spawned.emit('error', new Error('system node missing'));
  h.forked.emit('exit', 1);

  assert.equal(h.current(), null);
  assert.ok(h.logs.includes('Server exited with code 1'));
});

test('a late exit from the failed spawn does not forget the live fork', () => {
  const h = harness();
  h.spawned.emit('error', new Error('system node missing'));
  h.spawned.emit('exit', -4058);

  // If this were cleared, quitting the app would leave the fork running on 3042.
  assert.equal(h.current(), h.forked);
});

test('a spawn that throws synchronously falls back to a wired fork', () => {
  const h = harness({ spawnThrows: true });

  assert.equal(h.calls.fork, 1);
  assert.equal(h.current(), h.forked);
  h.forked.stdout.emit('data', 'up');
  assert.ok(h.logs.includes('[Server] up'));
  h.forked.emit('exit', 0);
  assert.equal(h.current(), null);
});

test('an error from a server that did start does not launch a second server', () => {
  const h = harness({ spawnPid: 1234 });
  h.spawned.emit('error', new Error('kill failed'));

  assert.equal(h.calls.fork, 0);
  assert.equal(h.current(), h.spawned);
  assert.ok(h.errors.includes('[Server Error] kill failed'));
});

test('a fork error is logged instead of crashing the main process', () => {
  const h = harness();
  h.spawned.emit('error', new Error('system node missing'));
  // An EventEmitter with no 'error' listener throws on emit.
  assert.doesNotThrow(() => h.forked.emit('error', new Error('kill failed')));
  assert.equal(h.calls.fork, 1, 'a fork error must not start yet another server');
});

test('a server started by system node is wired once and kept', () => {
  const h = harness({ spawnPid: 1234 });

  assert.equal(h.calls.fork, 0);
  assert.deepEqual(h.changes, [h.spawned]);
  assert.equal(h.spawned.stdout.listenerCount('data'), 1);
  h.spawned.emit('exit', 0);
  assert.equal(h.current(), null);
});

test('wireServerProcess tolerates a child without stdio pipes', () => {
  const child = new EventEmitter();
  let exited = null;
  wireServerProcess(child, { log: () => {}, onExit: (c, code) => { exited = { c, code }; } });
  child.emit('exit', 3);
  assert.deepEqual(exited, { c: child, code: 3 });
});

test('an installed app runs its own Node and keeps its files in the user folder', () => {
  const home = serverHome({ isPackaged: true, userData: 'USER', resources: 'RES' });
  assert.match(home.node, /^RES[\\/]node(\.exe)?$/);
  for (const name of ['APP_DATA_DIR', 'DB_PATH', 'JDBC_DRIVERS_DIR', 'VCS_REPO_DIR']) assert.match(home.env[name], /^USER/, name);
  let ran, options;
  launchServerProcess('server/index.js', { home, spawnFn: (node, args, o) => { ran = node; options = o; return fakeChild({ pid: 1 }); }, log: () => {}, logError: () => {} });
  assert.deepEqual([ran, options.cwd, options.env.DB_PATH, options.env.PORT], [home.node, 'USER', home.env.DB_PATH, '3042']);
});

test('run from the source folder, nothing changes', () => {
  assert.deepEqual(serverHome({ isPackaged: false }), { node: 'node', env: {} });
});

test('the installer holds every file the server and the main process import', async () => {
  const { readFileSync, readdirSync, existsSync } = await import('node:fs');
  const { join, dirname, relative } = await import('node:path');
  const root = join(dirname((await import('node:url')).fileURLToPath(import.meta.url)), '..');
  const named = readFileSync(join(root, 'electron-builder.yml'), 'utf8');
  const packed = (file) => /^(server|electron)\/|^src\/.*\.(js|json)$/.test(file) || named.includes(`  - ${file}`);
  const todo = ['server', 'electron'].flatMap((dir) => readdirSync(join(root, dir), { recursive: true })
    .filter((f) => /\.(js|mjs|cjs)$/.test(f) && !/(^|[\\/])(node_modules|data)[\\/]/.test(f)).map((f) => join(root, dir, f)));
  const seen = new Set(), missing = [];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const [, to] of readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\(\s*|^import\s+)['"](\.\.?\/[^'"]+)['"]/gm)) {
      const target = join(dirname(file), to);
      if (!existsSync(target)) continue;
      const name = relative(root, target).replaceAll('\\', '/');
      if (!packed(name)) missing.push(name);
      if (/\.(js|mjs|cjs)$/.test(target)) todo.push(target);
    }
  }
  assert.ok(seen.size > 50, 'the walk found the server');
  assert.deepEqual([...new Set(missing)], []);
});

test('every page gets the content policy, except a plug-in panel, which keeps the server’s', () => {
  const panel = { url: 'http://localhost:3042/api/plugins/panel/k/p', responseHeaders: { 'content-security-policy': ['sandbox allow-scripts'] } };
  assert.equal(contentPolicy(panel), panel.responseHeaders);
  const policy = contentPolicy({ url: 'file:///app/dist/index.html', responseHeaders: {} })['Content-Security-Policy'];
  assert.match(policy, /default-src 'self';/);
  assert.match(policy, /frame-src 'self' http:\/\/localhost:3042\/api\/plugins\/panel\/;/);
});
