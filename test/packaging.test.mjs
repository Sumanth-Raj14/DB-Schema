// Invariants for the packaged Electron build.
//
// The packaged renderer loads dist/index.html over file:// and had never been
// smoke-tested. When it finally was, three separate bugs stacked on top of each
// other, each hidden by the one before it:
//
//   1. vite emitted <script src="/assets/…">. Over file:// a leading slash is
//      the FILESYSTEM ROOT, so nothing loaded and the window came up blank.
//   2. api.js used a bare '/api', which resolves to file:///api — every request
//      failed before leaving the renderer.
//   3. the API's CORS allow-list took no account of file:// pages, so once the
//      first two were fixed every call was blocked at the preflight.
//
// Each is invisible in dev (vite serves over http and proxies /api), which is
// exactly why they survived. These assertions fail loudly instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');

test('vite emits relative asset URLs so file:// can resolve them', () => {
  const cfg = read('vite.config.js');
  assert.match(cfg, /base:\s*['"]\.\/?['"]/,
    "vite.config.js must set base to './' — the default '/' breaks the packaged build");
});

test('the built index.html has no root-absolute asset paths', (t) => {
  // WEB_DIST names a build made for this check: there it must exist.
  const dist = process.env.WEB_DIST;
  let html;
  try { html = readFileSync(join(dist || join(ROOT, 'dist'), 'index.html'), 'utf8'); } catch (e) {
    if (dist) throw e;
    return t.skip('no dist/ — run npm run build first');
  }

  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]);
  const local = refs.filter((r) => !/^(https?:)?\/\//.test(r) && !r.startsWith('data:'));
  assert.ok(local.length > 0, 'no local asset references found — did the parse break?');

  const absolute = local.filter((r) => r.startsWith('/'));
  assert.deepEqual(absolute, [],
    `these resolve to the filesystem root over file://: ${absolute.join(', ')}`);
});

test('the API base is absolute when there is no origin to be relative to', () => {
  const api = read('src', 'utils', 'api.js');
  assert.match(api, /protocol\s*===\s*['"]file:['"]/,
    'api.js must detect the file:// protocol');
  assert.match(api, /http:\/\/localhost:\$\{API_PORT\}\/api|http:\/\/localhost:3042\/api/,
    'api.js must fall back to an absolute API URL under file://');
});

test('the server CORS allow-list covers the origin a packaged renderer sends', () => {
  const srv = read('server', 'index.js');
  // Chromium sends the literal "file://" (measured). "null" is what sandboxed frames
  // and data: pages send, so it is refused (test/localOnly.test.mjs).
  assert.match(srv, /['"]file:\/\/['"]/, "CORS must accept the 'file://' origin");
  assert.doesNotMatch(srv, /new Set\(\[[^\]]*['"]null['"]/, "CORS must not accept the 'null' origin");
});

test('CORS still rejects arbitrary web origins', () => {
  const srv = read('server', 'index.js');
  // The allow-list must stay an allow-list: a wildcard here would let any page
  // on the internet drive an API that executes SQL and reads stored credentials.
  assert.doesNotMatch(srv, /origin:\s*['"]\*['"]/, 'CORS must not be a wildcard');
  assert.doesNotMatch(srv, /origin:\s*true\b/, 'CORS must not reflect every origin');
  assert.match(srv, /Origin not allowed/, 'the reject path must still exist');
});

test('the packaged CSP lets the script sandbox start: relay allowed by hash, worker by blob:', async () => {
  const { FRAME_SCRIPT } = await import('../src/utils/scriptRuntime.js');
  const { createHash } = await import('node:crypto');
  const hash = `'sha256-${createHash('sha256').update(FRAME_SCRIPT, 'utf8').digest('base64')}'`;
  const main = read('electron', 'main.js');
  const scriptSrc = (main.match(/"script-src ([^;"]*);"/) || [])[1] || '';
  assert.ok(scriptSrc.split(/\s+/).includes(hash),
    `script-src must carry ${hash}, or the sandbox relay is blocked and every script run times out`);
  assert.doesNotMatch(scriptSrc, /'unsafe-(inline|eval)'/, 'the hash is there so the app never needs unsafe-inline');
  assert.match(main, /"worker-src blob:;"/, 'the sandbox starts its worker from a blob: URL');
});

test('electron loads the built file, and its CSP allows reaching the API', () => {
  const main = read('electron', 'main.js');
  assert.match(main, /loadFile\(/, 'the packaged path must load a file, not a URL');
  assert.match(main, /connect-src[^;]*localhost:3042/,
    'the CSP must let the renderer reach the API, or every request is blocked');
});

test('no stylesheet imports another site: the desktop policy blocks it, and the page that loads it stays blank', () => {
  const css = readdirSync(join(ROOT, 'src'), { recursive: true }).filter((f) => f.endsWith('.css'));
  assert.ok(css.length > 20);
  assert.deepEqual(css.filter((f) => /@import\s+(url\()?['"]?(https?:)?\/\//.test(read('src', f))), []);
});
