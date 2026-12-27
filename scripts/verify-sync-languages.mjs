/**
 * verify-sync-languages.mjs — two things only a real browser shows: syncing two
 * computers through a folder, and the app in every interface language.
 * Uses its own server, database and browser profiles, all deleted afterwards.
 * The folder is the browser's private one: the system's folder window cannot be
 * driven, but the files are read and written the same way.
 *
 *   node scripts/verify-sync-languages.mjs [folder for screenshots]
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = 3235; const UI = 5285;
const BASE = `http://localhost:${UI}`;
const dir = mkdtempSync(join(tmpdir(), 'plc-browser-'));
const shots = process.argv[2];
let failed = 0;
const check = (name, ok, got) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got ${JSON.stringify(got)?.slice(0, 600)}`}`); };

const server = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, PORT: String(API), HOST: '127.0.0.1', DB_PATH: join(dir, 'app.db'), REQUIRE_AUTH: '', API_TOKEN: '' } });
const call = async (method, path, body) => (await fetch(`http://127.0.0.1:${API}/api${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) })).json();
process.env.API_TARGET = `http://127.0.0.1:${API}`;
const vite = await createServer({ root: ROOT, logLevel: 'error', server: { port: UI, strictPort: true, host: 'localhost', hmr: false, watch: null } });
let browser;

async function open(setup) {
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width: 1400, height: 860 });
  page.setDefaultTimeout(20000);
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.evaluateOnNewDocument((s) => {
    for (const [k, v] of Object.entries({ bbf_tour_seen: '1', ...s })) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
    window.showDirectoryPicker = () => navigator.storage.getDirectory();
  }, setup);
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  return page;
}

const FILE = 'database-workbench-sync.json';
const snippet = (prefix, body) => ({ id: `u_${prefix}`, prefix, label: prefix, body, scope: 'all' });
async function computer(snippets, file) {
  const page = await open({ bbf_sql_snippets: JSON.stringify(snippets) });
  if (file) await page.evaluate(async (name, text) => { const w = await (await (await navigator.storage.getDirectory()).getFileHandle(name, { create: true })).createWritable(); await w.write(text); await w.close(); }, FILE, file);
  await page.locator('nav button[data-tour="tab-database"]').click();
  await page.locator('button[title^="Sync snippets"]').click();
  return page;
}
const synced = async (page, button) => {
  await page.locator(`::-p-xpath(//div[@aria-label="Sync between computers"]//button[contains(., "${button}")])`).click();
  const said = await (await page.waitForSelector('[aria-label="Sync between computers"] :is([role="status"],[role="alert"])')).evaluate((e) => e.textContent);
  const file = await page.evaluate(async (name) => (await (await (await navigator.storage.getDirectory()).getFileHandle(name)).getFile()).text(), FILE);
  return { said, file, snippets: await page.evaluate(() => JSON.parse(localStorage.getItem('bbf_sql_snippets')).map((s) => s.prefix).sort()) };
};

async function sync() {
  const { connections: none } = await call('GET', '/connections');
  await call('POST', '/connections', { name: 'plant', type: 'postgresql', host: 'db.example', port: 5432, username: 'reader', password: 'never-in-the-file', database: 'plant' });
  const first = await computer([snippet('aa', 'SELECT 1')]);
  const a = await synced(first, 'Choose a folder');
  check('the first computer writes its snippets and connections to the folder', /1 snippet,.*1 connection/.test(a.said) && a.file.includes('db.example'), a);
  check('no password reaches the folder', !/never-in-the-file/i.test(a.file) && !/password"\s*:\s*"[^"]/.test(a.file), a.file);
  // The other computer: its own snippets, no connections, the same folder.
  for (const c of (await call('GET', '/connections')).connections) await call('DELETE', `/connections/${c.id}`);
  const second = await computer([snippet('bb', 'SELECT 2')], a.file);
  const b = await synced(second, 'Choose a folder');
  const now = (await call('GET', '/connections')).connections;
  check('the second computer gets them, and adds its own', b.snippets.join() === 'aa,bb' && /1 connection added here/.test(b.said) && now.length === 1 && now[0].host === 'db.example' && none.length === 0, { b, now });
  await second.reload();
  await second.locator('nav button[data-tour="tab-database"]').click();
  await second.locator('button[title^="Sync snippets"]').click();
  const again = await synced(second, 'Sync now');
  check('the folder is remembered after a reload', again.snippets.join() === 'aa,bb', again);
  check('no page error while syncing', !first.errors.length && !second.errors.length, [first.errors, second.errors]);
}

const TABS = { learn: 'Learn', table: 'Table Editor', diagram: 'Diagram', sql: 'SQL Editor', qb: 'Query Builder', database: 'Databases' };
async function inLanguage(lang) {
  const words = JSON.parse(readFileSync(join(ROOT, 'src', 'locales', `${lang}.json`), 'utf8'));
  const page = await open({ bbf_language: lang });
  const wrong = [];
  for (const [id, name] of Object.entries(TABS)) {
    await page.locator(`nav button[data-tour="tab-${id}"]`).click();
    const label = await page.$eval(`nav button[data-tour="tab-${id}"]`, (e) => e.textContent);
    if (label !== words[name]) wrong.push([name, label]);
    await page.waitForFunction((loading) => !loading.some((t) => document.body.innerText.includes(t)), {}, [words['Loading…'], words['Loading...'], words['Loading connections...']].filter(Boolean)).catch(() => wrong.push([name, 'still loading']));
    // Longer words must not push one control over another, or over a heading.
    wrong.push(...await page.evaluate(() => {
      const all = [...document.querySelectorAll('button, select, input, h1, h2, h3, label')].map((e) => {
        const range = document.createRange(); range.selectNodeContents(e);
        const r = /^(H\d|LABEL)$/.test(e.tagName) ? range.getBoundingClientRect() : e.getBoundingClientRect();
        return { e, r, text: (e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 40) };
      }).filter(({ e, r }) => r.width > 4 && r.height > 4 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && [0.02, 0.25, 0.5, 0.75, 0.98].some((f) => e.contains(document.elementFromPoint(r.x + r.width * f, r.y + r.height / 2))));
      const over = [];
      all.forEach((a, i) => all.slice(i + 1).forEach((b) => {
        if (a.e.contains(b.e) || b.e.contains(a.e)) return;
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w > 3 && h > 3) over.push(['overlap', a.text, b.text]);
      }));
      return over.slice(0, 5);
    }));
    if (shots) await page.screenshot({ path: join(shots, `${lang}-${id}.png`) });
  }
  await page.locator(`nav button[title="${words['Schema tools']}"]`).click();
  const picker = await page.waitForSelector('nav select');
  const state = await page.evaluate(() => { const n = document.querySelector('nav'); return { lang: document.documentElement.lang, wide: n.scrollWidth - n.clientWidth, body: document.documentElement.scrollWidth - window.innerWidth }; });
  if (shots) await page.screenshot({ path: join(shots, `lang-${lang}.png`) });
  check(`${lang}: every tab opens, translated, and the toolbar fits`, !wrong.length && state.lang === lang && state.wide <= 0 && state.body <= 0 && !page.errors.length, { wrong, state, errors: page.errors });
  if (lang !== 'fr') return;
  // The menu itself: back to English, after asking.
  await picker.select('en');
  await page.locator(`::-p-aria([name="${words['Change and reload']}"][role="button"])`).click();
  await page.waitForFunction(() => document.documentElement.lang === 'en' && document.querySelector('nav button[data-tour="tab-table"]')?.textContent === 'Table Editor');
  check('the language is changed from the Tools menu', true);
}

try {
  await vite.listen();
  for (let i = 0; i < 200; i++) { try { if ((await call('GET', '/health'))) break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  browser = await puppeteer.launch({ headless: true });
  const jobs = [sync()];
  for (const group of [['fr', 'de', 'it'], ['ja', 'ko', 'pl'], ['ru', 'es', 'uk']]) jobs.push((async () => { for (const l of group) await inLanguage(l).catch((e) => check(`${l}: finished`, false, e.message)); })());
  for (const r of await Promise.allSettled(jobs)) if (r.status === 'rejected') check('finished', false, r.reason.stack);
} finally {
  browser?.process()?.kill();
  await vite.close();
  const gone = new Promise((r) => server.once('exit', r)); server.kill(); await gone;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(failed ? `\n${failed} failed` : '\nSYNC AND LANGUAGES OK');
process.exit(failed ? 1 : 0);
