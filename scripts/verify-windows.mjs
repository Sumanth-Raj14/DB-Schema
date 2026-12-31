/**
 * verify-windows.mjs — every window of the toolbar, the Tools menu and the
 * Databases "More" menu, opened with a real mouse and looked at.
 *
 * verify-ui-wiring clicks with el.click(), which goes straight through anything
 * lying on top. That is how the script editor could sit unreadable and
 * unclickable under a second blurred layer with every check green. This asks
 * the browser what is on top, and also catches a text box that kept the
 * browser's own white in the dark theme.
 *
 * The menus are read from the page, so a new entry is covered without a change
 * here. SQLite files and a fresh app database only, removed at the end.
 * SHOTS=<folder> keeps a picture of each window.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import puppeteer from 'puppeteer';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'windows-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
let uiPort = 0;
while (uiPort % 2 === 0) uiPort = await freePort();
const apiPort = await freePort();
async function waitHttp(url) {
  for (const until = Date.now() + 60000; Date.now() < until; await sleep(200)) {
    try { if ((await fetch(url)).status < 500) return; } catch { /* not up yet */ }
  }
  throw new Error(`${url} did not come up`);
}

// Entries that act at once and open no window of their own: left alone, some of
// them change the page under the next entry.
const NO_WINDOW = new Set([
  'Export line protocol', 'Generate docs', 'Ask AI to write SQL', 'Schema advisor', 'Detect drift vs model',
  'Export docs (HTML)', 'Backup (SQL dump)', 'Copy as PLC model', 'copy',
]);

const TOOLS = 'button[title="Schema tools"]';
const MORE = 'button[title="More actions"]';
let failures = 0;
let looked = 0;
const report = (ok, what, detail = '') => { if (!ok) failures++; console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${what}${detail ? ` — ${detail}` : ''}`); };
const procs = [];
const browsers = [];
const pageErrors = [];
try {
  for (const [file, sql] of [['shop.db', 'CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT); CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), total REAL); INSERT INTO customers VALUES (1, \'Ada\'); INSERT INTO orders VALUES (1, 1, 10.5);'], ['copy.db', 'CREATE TABLE customers (id INTEGER PRIMARY KEY);']]) {
    const db = new Database(path.join(tmp, file)); db.exec(sql); db.close();
  }
  procs.push(spawn(process.execPath, ['server/index.js'], { cwd: root, stdio: 'ignore', env: { ...process.env, PORT: String(apiPort), HOST: '127.0.0.1', DB_PATH: path.join(tmp, 'app.db'), REQUIRE_AUTH: '', ALLOW_DB_WRITES: '1' } }));
  procs.push(spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(uiPort), '--strictPort', '--host', '127.0.0.1'], { cwd: root, stdio: 'ignore', env: { ...process.env, API_TARGET: `http://127.0.0.1:${apiPort}` } }));
  await Promise.all([waitHttp(`http://127.0.0.1:${apiPort}/api/health`), waitHttp(`http://127.0.0.1:${uiPort}`)]);
  for (const name of ['shop', 'copy']) {
    const r = await fetch(`http://127.0.0.1:${apiPort}/api/connections`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, type: 'sqlite', filepath: path.join(tmp, `${name}.db`) }) });
    if (!r.ok) throw new Error(`the test connection was refused: ${await r.text()}`);
  }

  // Two browsers, one menu each: independent, and it halves the time.
  await Promise.all([['Tools', TOOLS, 'menuItem'], ['More', MORE, 'moreItem']].map(async ([where, button, item]) => {
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  browsers.push(browser);
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 900 });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem('bbf_tour_seen', '1'); } catch { /* about:blank */ } });
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: tmp });

  // A real click: the pointer goes where the control is, and whatever is on top gets it.
  const press = async (selector, name = null) => {
    const find = (s, n) => [...document.querySelectorAll(s)].find((e) => n === null || e.textContent.trim() === n);
    await page.waitForFunction(`!!(${find})(${JSON.stringify(selector)}, ${JSON.stringify(name)})`, { timeout: 15000 });
    const el = (await page.evaluateHandle(find, selector, name)).asElement();
    await el.click();
  };
  const entries = (menu) => page.$$eval(`[class*="${menu}"]`, (els) => els.filter((e) => e.tagName === 'BUTTON').map((e) => e.textContent.trim()));

  /** What lies over the middle of the page, and any control still in the browser's own white. */
  const look = () => page.evaluate(() => {
    const W = innerWidth, H = innerHeight;
    const covers = (e) => { const r = e.getBoundingClientRect(); return getComputedStyle(e).position === 'fixed' && r.left <= 0 && r.top <= 0 && r.right >= W && r.bottom >= H; };
    const layers = [...document.querySelectorAll('body *')].filter((e) => covers(e) && getComputedStyle(e).pointerEvents !== 'none');
    const top = document.elementFromPoint(W / 2, H / 2);
    const last = layers.find((l) => l.contains(top));
    const pale = last ? [...last.querySelectorAll('input, textarea, select, button')].filter((e) => {
      if (['checkbox', 'radio', 'range', 'color', 'file', 'hidden'].includes(e.type) || !e.getClientRects().length) return false;
      const c = getComputedStyle(e).backgroundColor.match(/[\d.]+/g).map(Number);
      return (c[3] ?? 1) > 0.5 && Math.min(c[0], c[1], c[2]) > 200;
    }).map((e) => `${e.tagName.toLowerCase()} "${e.getAttribute('aria-label') || e.placeholder || e.textContent.trim().slice(0, 30)}"`) : [];
    return { layers: layers.length, blocked: !!top && layers.includes(top), pale };
  });
  const closeAll = async () => {
    for (let i = 0; i < 3 && (await look()).layers; i++) {
      await page.keyboard.press('Escape');
      await sleep(250);
      if (!(await look()).layers) break;
      const x = (await page.$$('button[aria-label="Close"], button[title="Close"]')).at(-1);
      if (x) await x.click().catch(() => {});
      else await page.evaluate(() => [...document.querySelectorAll('button')].filter((b) => /^(Close|Cancel)$/.test(b.textContent.trim())).at(-1)?.click());
      await sleep(250);
    }
    if (!(await look()).layers) return true;
    await page.mouse.click(4, 4);   // the last resort, so one window does not end the run
    await sleep(250);
    return false;
  };
  const inspect = async (what, open) => {
    await open();
    let seen = await look();
    for (let i = 0; i < 20 && !seen.layers; i++) { await sleep(100); seen = await look(); }
    await sleep(350);   // the opening animation, and what the window loads
    seen = await look();
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${what.replace(/[^\w]+/g, '-')}.png`) });
    if (!seen.layers) return report(false, what, 'opened no window');
    looked++;
    const closed = await closeAll();
    const why = [
      seen.blocked && 'an empty layer lies on top of it',
      seen.layers > 1 && `${seen.layers} full-page layers instead of one`,
      seen.pale.length && `left in the browser's own white: ${seen.pale.join(', ')}`,
      !closed && 'neither Escape nor a Close button closes it',
    ].filter(Boolean).join('; ');
    report(!why, what, why);
  };

  await page.goto(`http://127.0.0.1:${uiPort}`, { waitUntil: 'networkidle2' });
  await page.waitForSelector(TOOLS);
  if (where === 'More') for (const title of ['Quick start wizard', 'AI schema assistant', 'Import tables from a database, a file or pasted text']) await inspect(`toolbar: ${title}`, () => press(`button[title="${title}"]`));

  await press('[data-tour="tab-database"]');
  await page.waitForFunction(() => document.querySelector('button[title="Connect"]') || [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Manage'), { timeout: 15000 });
  if (!(await page.$('button[title="Connect"]'))) await press('button[title="Manage connections"]');
  await page.waitForSelector('button[title="Connect"]');
  await page.evaluate(() => [...document.querySelectorAll('[class*="connNameText"]')].find((s) => s.textContent === 'shop').closest('[class*="connItem"]').querySelector('button[title="Connect"]').scrollIntoView());
  await page.evaluate(() => [...document.querySelectorAll('[class*="connNameText"]')].find((s) => s.textContent === 'shop').closest('[class*="connItem"]').querySelector('button[title="Connect"]').click());
  await page.waitForSelector(MORE, { timeout: 30000 });

    await press(button);
    await page.waitForSelector(`button[class*="${item}"]`);
    const names = await entries(item);
    await press(button);
    const nth = {};
    for (const name of names.filter((x) => !NO_WINDOW.has(x))) {
      // "Compare schemas" and "Import schema" are in the Tools menu twice.
      const n = nth[name] = (nth[name] ?? -1) + 1;
      await inspect(`${where}: ${name}${n ? ' (second)' : ''}`, async () => {
        await press(button);
        await page.waitForSelector(`button[class*="${item}"]`);
        const hit = await page.evaluateHandle((s, t, k) => [...document.querySelectorAll(s)].filter((e) => e.textContent.trim() === t)[k], `button[class*="${item}"]`, name, n);
        await hit.asElement().click();
      }).catch((e) => { throw new Error(`${where}: ${name}: ${e.message}`); });
    }
    if (where !== 'Tools') return;

    // The script editor at work: on the rows of the last query, with a real click on Run.
    await press('[data-tour="tab-sql"]');
    await page.waitForSelector('.cm-content');
    await page.click('.cm-content');
    await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
    await page.keyboard.type("SELECT 'Ada' AS name UNION ALL SELECT 'Lin'");
    await page.keyboard.press('Escape');
    await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
    await page.waitForFunction(() => /Lin/.test(document.querySelector('table')?.innerText || ''), { timeout: 15000 });
    await press(TOOLS);
    await press('button[class*="menuItem"]', 'Script editor');
    await page.waitForSelector('[aria-label="Script editor"]');
    const from = await page.$eval('[aria-label="Script editor"]', (e) => e.innerText);
    await press('[aria-label="Script editor"] button', 'Run');
    const got = await page.waitForSelector('[aria-label="Result rows"]', { timeout: 15000 }).then((e) => e.evaluate((x) => x.innerText.split(/\s+/).filter(Boolean).join(' ')), () => 'no result');
    if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, 'script-editor-ran.png') });
    report(/last query result: 2\./.test(from) && got === 'name Ada Lin', 'the script editor runs a script on the rows of the last query', got);
    await closeAll();

    // Server info on SQLite: every tab the engine has, each with rows of its own.
    await press(TOOLS);
    await press('button[class*="menuItem"]', 'Server info');
    const info = '[aria-label="Server info"]';
    await page.waitForSelector(`${info} td`, { timeout: 15000 });
    const tabs = await page.$$eval(`${info} button[aria-pressed]`, (els) => els.map((e) => e.textContent));
    const counts = [];
    for (const tab of tabs) {
      await press(`${info} button[aria-pressed]`, tab);
      await page.waitForFunction((s) => !/Loading/.test(document.querySelector(s).innerText), { timeout: 15000 }, info);
      counts.push(await page.$$eval(`${info} tbody tr`, (els) => els.length));
      if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `server-info-${tab}.png`) });
    }
    report(tabs.length === 5 && counts.every(Boolean), `Server info on SQLite: ${tabs.map((t, i) => `${t} ${counts[i]}`).join(', ')}`);

    // Selecting text in a window and letting go outside it is not a click outside it.
    const at = await (await page.$(`${info} td`)).boundingBox();
    await page.mouse.move(at.x + 4, at.y + 4); await page.mouse.down(); await page.mouse.move(4, 4, { steps: 4 }); await page.mouse.up(); await sleep(250);
    report(!!(await page.$(info)), 'a drag that ends outside a window leaves it open');

    // The data grid with a real keyboard and mouse: each way out of it, and what each one keeps.
    await closeAll();
    await press('[data-tour="tab-database"]');
    const node = await page.waitForFunction(() => [...document.querySelectorAll('span[class*="label"]')].find((e) => e.textContent === 'customers'), { timeout: 15000 });
    await node.asElement().click({ button: 'right' });
    await press('button', 'View data');
    const grid = '[aria-label="Data — customers"]';
    const there = () => page.evaluate((s) => !!document.querySelector(s), grid);
    // Every window is marked modal, so a question is a modal other than the grid itself.
    const question = `[aria-modal="true"]:not(${grid})`;
    const asked = () => page.evaluate((s) => document.querySelectorAll(s).length, question);
    const escape = async () => { await page.keyboard.press('Escape'); await sleep(250); };
    const says = (text) => page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: 15000 }, text);
    await page.waitForSelector(`${grid} tbody td span`);
    await press(`${grid} button[title^="Import rows"]`);
    await says('Import data');
    await escape();
    report(await there() && !(await page.evaluate(() => document.body.innerText.includes('Import data'))), 'data grid: Escape in the import window closes that window only');
    await press(`${grid} button[title^="Manual-commit"]`);
    await says('TXN · 0 pending');
    const cell = await page.evaluateHandle((s) => [...document.querySelectorAll(`${s} tbody span`)].find((e) => e.textContent === 'Ada').closest('td'), grid);
    await cell.asElement().click({ count: 2 });
    await page.waitForSelector(`${grid} tbody input[class*="cellInput"]`);
    await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
    await page.keyboard.type('Eve'); await page.keyboard.press('Enter');
    await says('TXN · 1 pending');
    const box = await (await page.$(grid)).boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 12); await page.mouse.down(); await page.mouse.move(4, 4, { steps: 4 }); await page.mouse.up(); await sleep(250);
    report(await there() && !(await asked()), 'data grid: a drag that ends outside it leaves it open');
    const kept = [];
    for (const way of [escape, () => page.mouse.click(4, 4), () => press(`${grid} button[title="Close (Esc)"]`)]) {
      await way(); await sleep(250);
      const once = await asked() === 1;
      await escape();                                  // Cancel: only the question goes
      kept.push(once && await asked() === 0 && await there());
    }
    report(kept.every(Boolean), 'data grid: Escape, a click outside and X each ask before uncommitted changes are dropped', kept.join());
    await press(`${grid} button[title="Close (Esc)"]`);
    await press(`${question} button`, 'Discard');
    await sleep(300);
    report(!(await there()), 'data grid: closes once the loss is accepted');
  }));
  report(looked >= 25, `${looked} windows were opened and looked at`);
  report(pageErrors.length === 0, 'no uncaught errors in the page', pageErrors.slice(0, 3).join(' | '));
} catch (e) {
  report(false, 'the run stopped early', e.message);
  // What was there when it stopped: a one-off cannot be looked at afterwards.
  for (const page of (await Promise.all(browsers.map((b) => b.pages().catch(() => [])))).flat()) {
    const text = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (text) console.log('  on screen:', text.replace(/\s+/g, ' ').slice(0, 600));
  }
  console.log('  page errors:', pageErrors.join(' | ') || 'none');
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  for (const p of procs) p.kill();
  await sleep(300);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a file still locked on Windows */ }
}
console.log(failures ? `\nWINDOWS FAILED (${failures})` : '\nWINDOWS VERIFIED');
process.exit(failures ? 1 : 0);
