/**
 * verify-python.mjs — Python report scripts, run for real: the app's own runner,
 * in the script sandbox, in Chrome, under the desktop app's security policy.
 *
 *   node scripts/verify-python.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = 3227; const UI = 5277;
const dir = mkdtempSync(join(tmpdir(), 'plc-python-'));
let failed = 0;
const check = (name, ok, got) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got ${JSON.stringify(got)}`}`); };

// The packaged app's policy, read from the source that sets it.
const csp = [...readFileSync(join(ROOT, 'electron/main.js'), 'utf8').match(/'Content-Security-Policy': \[([\s\S]*?)\]\.join/)[1].matchAll(/^\s*"(.*)",$/gm)].map((m) => m[1]).join(' ');
if (!csp.includes("script-src 'self'")) throw new Error('could not read the policy from electron/main.js');

const api = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: String(API), HOST: '127.0.0.1', DB_PATH: join(dir, 'app.db'), REQUIRE_AUTH: '', API_TOKEN: '' } });
process.env.API_TARGET = `http://127.0.0.1:${API}`;
const ui = await createServer({
  root: ROOT, logLevel: 'error', server: { port: UI, strictPort: true, host: '127.0.0.1', hmr: false, watch: null },
  plugins: [{ name: 'bare', configureServer(s) { s.middlewares.use('/__bare', (_q, r) => { r.setHeader('Content-Type', 'text/html'); r.setHeader('Content-Security-Policy', csp); r.end('<!doctype html><body></body>'); }); } }],
});
let browser;
try {
  await ui.listen();
  for (let i = 0; i < 200; i++) { try { if ((await fetch(`http://127.0.0.1:${API}/api/health`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 100)); }
  browser = await puppeteer.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${UI}/__bare`);
  const run = (code, opts = {}) => page.evaluate(async (c, o) => {
    const m = await import('/src/utils/pythonScript.js');
    const modules = (o.modules || []).map((x) => ({ name: x.name, data: Uint8Array.from(atob(x.b64), (ch) => ch.charCodeAt(0)).buffer }));
    return m.runPythonScript(c, { rows: [{ part: 'bolt', qty: 3 }, { part: 'nut', qty: 5 }], params: { min: 4 }, ...o, modules });
  }, code, opts);
  const b64 = (s) => Buffer.from(s).toString('base64');

  // Separate sandboxes, so they can run side by side.
  const [rows, std, own, conv, err, syntax, net, js, loop, wheel] = await Promise.all([
    run('print("seen", len(rows))\n[r for r in rows if r["qty"] >= params["min"]]'),
    run('import statistics, decimal, datetime, re, csv, collections, itertools\nresult = [{"mean": statistics.mean(r["qty"] for r in rows), "day": datetime.date(2026, 1, 2), "d": decimal.Decimal("1.5")}]'),
    run('import helpers\n[{"twice": helpers.twice(r["qty"])} for r in rows]', { modules: [{ name: 'helpers.py', b64: b64('def twice(n):\n    return n * 2\n') }] }),
    run('[{"nan": float("nan"), "big": 2**70, "set": {1}, "obj": object}]'),
    run('x = 1\n\nraise ValueError("boom")'),
    run('x = 1\nif x\n  y'),
    run('import urllib.request\nurllib.request.urlopen("http://127.0.0.1:' + UI + '/package.json").read()'),
    run('import js\n[{"doc": hasattr(js, "document"), "store": hasattr(js, "localStorage"), "ev": js.eval("1")}]'),
    run('while True: pass', { timeoutMs: 1500 }),
    process.argv[2] ? run('import tabulate\n[{"t": tabulate.tabulate([[1, 2]])}]', { modules: [{ name: process.argv[2].split(/[\\/]/).pop(), b64: readFileSync(process.argv[2]).toString('base64') }] }) : null,
  ]);
  check('filters rows with a parameter, and keeps printed output', rows.ok && JSON.stringify(rows.value) === '[{"part":"nut","qty":5}]' && rows.output === 'seen 2', rows);
  check('standard modules and a result variable', std.ok && JSON.stringify(std.value) === '[{"mean":4,"day":"2026-01-02","d":1.5}]', std);
  check('a module of the user\'s own', own.ok && JSON.stringify(own.value) === '[{"twice":6},{"twice":10}]', own);
  check('values JSON cannot hold still arrive', conv.ok && conv.value[0].nan === null && conv.value[0].big === String(2n ** 70n) && conv.value[0].set[0] === 1, conv);
  check('an error names the line', !err.ok && err.line === 3 && err.error === 'ValueError: boom', err);
  check('a syntax error names the line', !syntax.ok && syntax.line === 2 && /SyntaxError/.test(syntax.error), syntax);
  check('no network from Python', !net.ok && /URLError|OSError|network/i.test(net.error), net);
  check('no JavaScript eval from Python', !js.ok && /EvalError|Content Security Policy/.test(js.error), js);
  check('an endless loop is stopped', !loop.ok && loop.timedOut && loop.ms < 8000, loop);
  if (wheel) check('a third-party package from a .whl file', wheel.ok && /1 +2/.test(wheel.value[0].t), wheel);
  check('nothing of a run is left on the page', await page.evaluate(() => document.querySelectorAll('iframe').length) === 0);
} finally {
  browser?.process()?.kill();
  await ui.close();
  const gone = new Promise((r) => api.once('exit', r)); api.kill(); await gone;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(failed ? `\n${failed} failed` : '\nPYTHON SCRIPTS OK');
process.exit(failed ? 1 : 0);
