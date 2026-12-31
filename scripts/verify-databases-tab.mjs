/**
 * The Databases tab the way someone on another PC uses it: the built app in
 * network mode, opened at this PC's network address, with a database too big to
 * load whole. Everything is thrown away afterwards, and nothing is put on the
 * network: the browser is told to look for that address on 127.0.0.1.
 *
 *   node scripts/verify-databases-tab.mjs
 *   WEB_DIST=<folder>   use this build instead of making one
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import puppeteer from 'puppeteer';
import { lanAddresses } from './lan.mjs';

const tmp = mkdtempSync(join(tmpdir(), 'dbtab-'));
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const freePort = () => new Promise((ok, no) => { const s = createServer().on('error', no).listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const LAN = lanAddresses()[0] || '192.0.2.1';
let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const cleanups = [() => rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })];

async function main() {
  const pgPort = await freePort();
  const pgs = new EmbeddedPostgres({ postgresFlags: ['-c', 'io_method=sync'], databaseDir: join(tmp, 'pgdata'), user: 'v', password: 'v', port: pgPort, persistent: false, onLog() {}, onError() {} });
  const starting = pgs.initialise().then(() => pgs.start());

  let dist = process.env.WEB_DIST;
  if (!dist) {
    dist = join(tmp, 'dist');
    const built = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', dist, '--logLevel', 'error'], { stdio: 'inherit' });
    assert.equal(built.status, 0, 'the build failed');
  }
  await starting;
  cleanups.unshift(() => pgs.stop());
  await pgs.createDatabase('plant');
  const db = new pg.Client({ host: '127.0.0.1', port: pgPort, user: 'v', password: 'v', database: 'plant' });
  await db.connect();
  cleanups.unshift(() => db.end());
  await db.query(['public', 'archive', 'line2'].map((s) => `CREATE SCHEMA IF NOT EXISTS ${s};${Array.from({ length: 200 }, (_, i) => `CREATE TABLE ${s}.${s}_${i} (id int PRIMARY KEY, name text, parent int ${i ? `REFERENCES ${s}.${s}_${Math.floor(i / 3)}(id)` : ''});`).join('')}`).join(''));
  const lite = join(tmp, 'small.db');
  new Database(lite).exec('CREATE TABLE only_here (id INTEGER PRIMARY KEY, name TEXT)').close();

  let port;
  do port = await freePort(); while (port % 2 === 0);
  const server = spawn(process.execPath, ['server/index.js'], { stdio: 'ignore', env: { ...process.env, WEB_MODE: '1', WEB_DIST: dist, HOST: '127.0.0.1', PORT: String(port), REQUIRE_AUTH: '1', ALLOW_DB_WRITES: '', DB_PATH: join(tmp, 'app.db') } });
  cleanups.unshift(() => server.kill());
  const local = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) { try { await fetch(local); break; } catch (e) { if (i > 100) throw e; await sleep(150); } }
  const post = async (path, body, token) => (await fetch(`${local}/api${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json();
  const { token } = await post('/auth/register', { username: 'tester', password: 'throwaway-1' });
  await post('/connections', { name: 'plant', type: 'postgresql', host: '127.0.0.1', port: pgPort, username: 'v', password: 'v', database: 'plant' }, token);
  await post('/connections', { name: 'small', type: 'sqlite', filepath: lite }, token);

  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', `--host-resolver-rules=MAP ${LAN} 127.0.0.1`] });
  cleanups.unshift(() => browser.close());
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 900 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.evaluateOnNewDocument(() => {
    document.addEventListener('copy', () => { window.copied = document.activeElement.value; });
  });

  const see = (re, ms = 15000) => page.waitForFunction((r) => new RegExp(r).test(document.body.innerText.replace(/\s+/g, ' ')), { timeout: ms }, re.source)
    .catch(async () => { throw new Error(`not on the page: ${re}\n${(await page.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 700)}`); });
  const press = async (text) => assert.ok(await page.evaluate((t) => { const b = [...document.querySelectorAll('button,[role=tab]')].find((x) => x.offsetParent && x.innerText.trim() === t); b?.click(); return !!b; }, text), `no button ${text}`);
  const connect = async (name) => assert.ok(await page.evaluate((n) => { for (const b of document.querySelectorAll('button')) { if (b.innerText.trim() !== 'Connect') continue; for (let r = b; r; r = r.parentElement) { const t = r.innerText.split('\n').map((x) => x.trim()); if (t.includes(n)) { b.click(); return true; } if (t.length > 14) break; } } return false; }, name), `cannot connect ${name}`);
  const tables = () => page.evaluate(() => [...document.querySelectorAll('[class*="_node_"]')].map((n) => n.innerText.replace(/\s+/g, ' ').trim()));
  const row = (label) => page.evaluate((l) => { const r = [...document.querySelectorAll('[class*="_row_"]')].find((x) => x.querySelector('[class*="_label_"]')?.textContent === l); r?.click(); return !!r; }, label);
  const check = async (name, fn) => {
    try { await fn(); assert.deepEqual(errors.splice(0), [], 'errors on the page'); console.log(`PASS  ${name}`); }
    catch (e) { failures++; console.log(`FAIL  ${name} - ${e.message.slice(0, 900)}`); await page.screenshot({ path: join(tmpdir(), 'databases-tab-failure.png') }).catch(() => {}); }
  };

  await page.goto(`http://${LAN}:${port}`, { waitUntil: 'networkidle2' });
  assert.equal(await page.evaluate(() => window.isSecureContext), false, 'this has to be an address the browser does not trust');
  await page.type('input[aria-label="Username"]', 'tester');
  await page.type('input[aria-label="Password"]', 'throwaway-1');
  await page.keyboard.press('Enter');
  await see(/Databases/);
  // The welcome tour lies over everything until it is closed.
  await page.waitForFunction(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim() === 'Skip'); b?.click(); return !!b; }, { timeout: 8000 });

  await check('a big database opens on its default schema, with its columns', async () => {
    await press('Databases');
    await see(/Connect /);
    await connect('plant');
    // It opens on the list; the diagram is one press away and stays chosen.
    await see(/public_0/);
    assert.equal((await tables()).length, 0, 'the diagram was drawn before it was asked for');
    await page.click('[title="ER diagram of the live database"]');
    await see(/public_0 3 cols/);
    assert.ok((await tables()).some((t) => /^public_\d+ .*3c/.test(t)), (await tables()).slice(0, 3).join(' | '));
  });

  await check('another schema loads when it is chosen, without clearing the tab', async () => {
    await page.evaluate(() => { window.pane = document.querySelector('[class*="_splitPane_"]'); });
    await page.select('[class*="_schemaSelect_"]', 'line2');
    await page.waitForFunction(() => /line2_\d+\s+3c/.test([...document.querySelectorAll('[class*="_node_"]')].map((n) => n.innerText).join('\n')), { timeout: 15000 });
    assert.ok(await page.evaluate(() => window.pane.isConnected), 'the tree and diagram were taken away');
    assert.ok(await row('archive'), 'no row archive');
    await see(/600 tables.*2 loaded|3 loaded|archive 200 tables/);
    await page.waitForFunction(() => !/ names? only/.test(document.querySelector('[class*="_partialBadge_"]')?.innerText || ''), { timeout: 15000 });
  });

  await check('the diagram stays still under a passing mouse, and picks out the table it rests on', async () => {
    const spots = await page.evaluate(() => [...document.querySelectorAll('[class*="_node_"]')].map((n) => n.getBoundingClientRect()).filter((r) => r.left > 320 && r.right < 1300 && r.top > 190 && r.bottom < 840).map((r) => [r.x + r.width / 2, r.y + r.height / 2]));
    assert.ok(spots.length > 10, `${spots.length} tables in view`);
    assert.ok(await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y).closest('[class*="_node_"]'), spots[0]), 'something lies over the diagram');
    await page.evaluate(() => { window.dims = 0; new MutationObserver((l) => { window.dims += l.filter((m) => /nodeDim/.test(m.target.className) && !/nodeDim/.test(m.oldValue)).length; }).observe(document.body, { subtree: true, attributeFilter: ['class'], attributeOldValue: true }); });
    // A pass counts only if it was quick: a step this computer took long over is a rest.
    let slowest, dims;
    for (let i = 0; i < 6; i++) {
      await page.mouse.move(700, 60);
      await sleep(300);
      await page.evaluate(() => { window.dims = 0; });
      slowest = 0;
      for (const [x, y] of spots.slice(0, 20)) { const t = Date.now(); await page.mouse.move(x, y); slowest = Math.max(slowest, Date.now() - t); }
      dims = await page.evaluate(() => window.dims);
      if (slowest < 140) break;
    }
    assert.ok(slowest < 140, `too slow to tell: ${slowest} ms for one step`);
    assert.equal(dims, 0, 'tables were dimmed in passing');
    await sleep(400);
    assert.ok(await page.evaluate(() => window.dims > 0), 'resting on a table picks out nothing');
    await page.mouse.move(700, 60);
    await sleep(300);
  });

  // Dashes and fades on hundreds of curves made dragging a table stutter: 13 frames a second instead of 130.
  const dashes = () => page.evaluate(() => { const all = [...document.querySelectorAll('[class*="_edgeDash_"]')].filter((p) => p.closest('[class*="_edges_"]')); return [all.length, all.filter((p) => getComputedStyle(p).strokeDasharray !== 'none').length, getComputedStyle(document.querySelector('[class*="_edge_"]')).transitionDuration]; });
  await check('zoomed out over many tables the lines are plain, close up they are dashed', async () => {
    const [lines, dashed, fade] = await dashes();
    assert.ok(lines > 40, `${lines} optional lines in view`);
    assert.deepEqual([dashed, fade], [0, '0s']);
  });

  await check('every line of the diagram ends at the row of its column', async () => {
    await press('1:1');
    await sleep(700);
    const [lines, dashed] = await dashes();
    assert.ok(lines > 0 && dashed === lines, `${dashed} of ${lines} optional lines are dashed close up`);
    const ends = await page.evaluate(() => [...document.querySelectorAll('[class*="_edge_"]')].flatMap((g) => {
      const m = /^(.+)\.(\S+) → (.+)\.(\S+)$/.exec(g.querySelector('title')?.textContent || '');
      const line = g.querySelector('path');
      if (!m) return [];
      return [[m[1], m[2], 0], [m[3], m[4], line.getTotalLength()]].flatMap(([table, column, along]) => {
        const row = document.querySelector(`[data-table="${table}"][data-col="${column}"]`)?.getBoundingClientRect();
        if (!row) return [];
        const end = line.getPointAtLength(along).matrixTransform(line.getScreenCTM());
        return [{ table, column, dx: Math.min(Math.abs(end.x - row.left), Math.abs(end.x - row.right)), dy: Math.abs(end.y - (row.top + row.bottom) / 2) }];
      });
    }));
    assert.ok(ends.length > 10, `only ${ends.length} line ends in view`);
    assert.deepEqual(ends.filter((e) => e.dx > 2 || e.dy > 2), []);
  });

  await check('coming back to the tab, it is as it was, with what changed meanwhile', async () => {
    await press('1:1');
    await sleep(200);
    const where = () => page.evaluate(() => [document.querySelector('[class*="_schemaSelect_"]')?.value, document.querySelector('[class*="_canvas_"]')?.style.transform].join(' '));
    const before = await where();
    assert.match(before, /^line2 .*scale\(1\)/);
    await press('SQL Editor');
    await see(/Schema Explorer/);
    await db.query('CREATE TABLE line2.aaa_new (id int)');
    await page.evaluate(() => { window.blank = 0; new MutationObserver(() => { if (/Introspecting/.test(document.body.innerText)) window.blank++; }).observe(document.body, { subtree: true, childList: true }); });
    await press('Databases');
    await page.waitForSelector('[class*="_schemaSelect_"]', { timeout: 1500 });
    assert.equal(await where(), before);
    await see(/601 tables/);
    assert.equal(await where(), before, 'moved by the refresh');
    assert.equal(await page.evaluate(() => window.blank), 0, 'the tab went blank');
  });

  await check('two databases never mix', async () => {
    await press('Manage');
    await page.waitForFunction(() => [...document.querySelectorAll('button')].filter((b) => b.innerText.trim() === 'Connect').length > 0, { timeout: 8000 });
    await connect('small');
    await see(/only_here/);
    assert.ok((await tables()).every((t) => /only_here/.test(t)), 'tables of the other database');
    assert.ok(!(await page.evaluate(() => document.querySelector('[class*="_treePane_"]').innerText)).includes('line2'));
  });

  await check('SQL runs and a result can be copied', async () => {
    await press('SQL Editor');
    await page.waitForSelector('textarea,.cm-content');
    await page.evaluate(() => document.querySelector('.cm-content,textarea').focus());
    await page.keyboard.down('Control'); await page.keyboard.press('a'); await page.keyboard.up('Control');
    await page.keyboard.type("SELECT 41 + 1 AS answer, 'from the network' AS here");
    await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
    await see(/42\b.*from the network|from the network.*\b42/);
    await page.evaluate(() => navigator.clipboard.writeText('copied text'));
    assert.equal(await page.evaluate(() => window.copied), 'copied text');
  });
}

try { await main(); } catch (e) { failures++; console.log(`FATAL ${e?.stack || e}`); }
for (const c of cleanups) await Promise.race([Promise.resolve().then(c).catch(() => {}), sleep(8000)]);
console.log(failures ? `DATABASES TAB FAILED (${failures})` : 'DATABASES TAB OK');
process.exit(failures ? 1 : 0);
