/**
 * verify-production.mjs — the built app, not the dev server: behind sign-in as
 * `npm run lan` serves it, and from file:// as the desktop app loads it. Each in
 * German, each running a JavaScript and a Python form.
 *
 *   npx electron scripts/verify-production.mjs
 *
 * Everything is its own: a build in a temporary folder, two servers on odd ports
 * with throwaway databases. The desktop copy has its server port changed, so it
 * can never reach an app that is already running on this computer.
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, session } from 'electron';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(), 'plc-production-'));
app.setPath('userData', join(dir, 'profile'));
const WEB = 3237; const DESK = 3239;
const servers = [];
let failed = 0;
const check = (name, ok, got) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got ${JSON.stringify(got)?.slice(0, 900)}`}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const de = JSON.parse(readFileSync(join(ROOT, 'src/locales/de.json'), 'utf8'));

async function serve(port, env) {
  const child = spawn('node', ['server/index.js'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, ELECTRON_RUN_AS_NODE: '', PORT: String(port), HOST: '127.0.0.1', DB_PATH: join(dir, `${port}.db`), REQUIRE_AUTH: '', API_TOKEN: '', ...env } });
  servers.push(child);
  let token = '';
  const call = async (path, body) => (await fetch(`http://127.0.0.1:${port}/api${path}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body && JSON.stringify(body) })).json();
  for (let i = 0; ; i++) { try { await call('/health'); break; } catch (e) { if (i > 150) throw e; await sleep(100); } }
  if (env.REQUIRE_AUTH) token = (await call('/auth/register', { username: 'owner', password: 'password123' })).token;
  const { project } = await call('/projects', { name: 'P' });
  const ids = [];
  for (const [language, script] of [['js', "form.control('out').value = [1, 2, 3].reduce((a, b) => a + b, 0) + ' js'"], ['python', "import statistics\nform.control('out').value = str(statistics.mean([2, 4])) + ' python'"]]) {
    const text = JSON.stringify({ format: 'dbwb-form', version: 1, title: language, language, source: { kind: 'none' }, controls: [{ type: 'lineedit', name: 'out', x: 10, y: 10 }, { type: 'button', name: 'go', label: 'Go', x: 10, y: 60, script }] });
    ids.push((await call(`/projects/${project.id}/items`, { kind: 'form', name: language, payload: { text } })).item.id);
  }
  return ids;
}

async function drive(name, url, ids, { signIn, policy }) {
  const part = session.fromPartition(`persist:${name}`);
  if (policy) part.webRequest.onHeadersReceived((d, done) => done({ responseHeaders: { ...d.responseHeaders, 'Content-Security-Policy': [policy] } }));
  const w = new BrowserWindow({ show: false, width: 1400, height: 860, webPreferences: { session: part, contextIsolation: true, sandbox: true, ...(policy ? { preload: join(ROOT, 'electron/preload.js') } : {}) } });
  const errors = [];
  w.webContents.on('console-message', (e) => { if (e.level === 'error' && !/fonts\.googleapis/.test(e.message)) errors.push(e.message); });
  const run = (code) => w.webContents.executeJavaScript(code);
  const until = async (code, ms = 30000) => { const end = Date.now() + ms; for (;;) { const r = await run(code).catch(() => null); if (r || Date.now() > end) return r; await sleep(100); } };
  await w.loadURL(url);
  await run("localStorage.setItem('bbf_language', 'de'); localStorage.setItem('bbf_tour_seen', '1')");
  await run(`location.hash = 'form=${ids[0]}'`);
  const loaded = new Promise((r) => w.webContents.once('did-finish-load', r));
  w.webContents.reload();
  await loaded;
  if (signIn) {
    check(`${name}: nothing is shown before signing in, and the sign-in page is German`, await until(`document.querySelector('input[aria-label=${JSON.stringify(de.Username)}]') && !document.querySelector('nav')`), await run('document.body.innerText'));
    await run(`for (const [e, v] of [[document.querySelector('input[aria-label=${JSON.stringify(de.Username)}]'), 'owner'], [document.querySelector('input[type=password]'), 'password123']]) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, v); e.dispatchEvent(new Event('input', { bubbles: true })); }`);
    await until("!document.querySelector('button[type=submit]').disabled && (document.querySelector('button[type=submit]').click(), true)");
  }
  const tab = await until("document.querySelector('nav button[data-tour=\"tab-database\"]')?.textContent");
  check(`${name}: the app starts in German`, tab === de.Databases && await run('document.documentElement.lang') === 'de', [tab, await run('document.body.innerText.slice(0, 300)')]);
  const result = (title) => `(() => { const d = document.querySelector('[role="dialog"][aria-label="${title}"]'); const go = d?.querySelector('[data-control="go"] button'); const v = d?.querySelector('[data-control="out"] input')?.value; if (v) return v; if (go && !go.disabled && !go.done) { go.done = 1; go.click(); } return null; })()`;
  check(`${name}: a form opens from its address and its JavaScript runs`, await until(result('js')) === '6 js', await run('document.body.innerText.slice(-400)'));
  await run(`location.hash = 'form=${ids[1]}'`);
  const py = await until(result('python'), 60000);
  check(`${name}: a Python form runs`, py === '3 python', [py, await run('document.body.innerText.slice(-400)')]);
  check(`${name}: no error in the console`, !errors.length, errors);
  w.destroy();
}

app.on('window-all-closed', () => { /* the script decides when to quit */ });
app.whenReady().then(async () => {
  // A hang must end, and end the servers with it.
  setTimeout(() => { console.log('FAIL  took too long'); for (const s of servers) s.kill(); app.exit(1); }, 150000);
  try {
    const web = join(dir, 'web'); const desk = join(dir, 'desk');
    const built = spawnSync('node', ['node_modules/vite/bin/vite.js', 'build', '--outDir', web, '--emptyOutDir', '--logLevel', 'error'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' } });
    if (built.status) throw new Error(built.stderr);
    cpSync(web, desk, { recursive: true });
    let changed = 0;
    for (const f of readdirSync(desk, { recursive: true }).filter((n) => /\.(js|html)$/.test(n))) { const p = join(desk, f); const s = readFileSync(p, 'utf8'); if (s.includes('3042')) { changed += 1; writeFileSync(p, s.replaceAll('3042', String(DESK))); } }
    if (!changed) throw new Error('The server port was not found in the build.');
    // The policy the desktop app really sets, read from its source.
    const lines = readFileSync(join(ROOT, 'electron/main.js'), 'utf8').match(/'Content-Security-Policy': \[([\s\S]*?)\]\.join/)[1].match(/^\s*"(.*)",$/gm);
    const policy = lines.map((l) => l.trim().slice(1, -2)).join(' ').replaceAll('3042', String(DESK));
    const [a, b] = await Promise.all([serve(WEB, { WEB_MODE: '1', WEB_DIST: web, REQUIRE_AUTH: '1' }), serve(DESK, {})]);
    await Promise.all([drive('network', `http://localhost:${WEB}/`, a, { signIn: true }), drive('desktop', pathToFileURL(join(desk, 'index.html')).href, b, { policy })]);
  } catch (e) { check('finished', false, e.stack); }
  for (const s of servers) { const gone = new Promise((r) => s.once('exit', r)); s.kill(); await gone; }
  console.log(failed ? `\n${failed} failed` : '\nPRODUCTION OK');
  // Chromium still holds its profile while the program runs, so what is left goes to the system's temp clean-up.
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* in use */ }
  app.exit(failed ? 1 : 0);
});
