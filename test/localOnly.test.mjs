// With sign-in off the API trusts whoever reaches it, so only this app may: no page
// elsewhere, and no outside name pointed at this machine. (http.request, because
// fetch will not let a caller set Host or Sec-Fetch-Site.)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startApp, freePort } from './helpers/gateServer.mjs';

const get = (port, headers = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: '/api/connections', headers: { Host: `localhost:${port}`, ...headers } }, (res) => {
    res.resume();
    res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', reject);
  req.end();
});

test('with sign-in off, only this app and this machine are answered', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'local-only-'));
  const port = await freePort();
  const server = await startApp({ PORT: String(port), DB_PATH: join(dir, 'app.db'), REQUIRE_AUTH: undefined, API_TOKEN: undefined });
  t.after(async () => {
    server.kill();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  for (const [what, headers, want] of [
    ['a script or a command line', {}, 200],
    ['the app\'s own page', { Origin: `http://localhost:${port}`, 'Sec-Fetch-Site': 'same-origin' }, 200],
    ['the address typed into the browser', { 'Sec-Fetch-Site': 'none' }, 200],
    ['the desktop app (no Origin, measured in Electron 42)', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors' }, 200],
    ['a file:// Origin', { Origin: 'file://', 'Sec-Fetch-Site': 'cross-site' }, 200],
    ['127.0.0.1 by number', { Host: `127.0.0.1:${port}` }, 200],
    ['the IPv6 loopback name', { Host: `[::1]:${port}` }, 200],
    ['another site\'s page', { Origin: 'https://example.com' }, 403],
    ['a sandboxed or data: page', { Origin: 'null' }, 403],
    ['another site\'s image', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors' }, 403],
    ['another site\'s link or frame', { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' }, 403],
    ['another local port\'s image', { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'no-cors' }, 403],
    ['an outside name pointed here', { Host: `example.com:${port}` }, 403],
  ]) {
    assert.equal(await get(port, headers), want, what);
  }
});
