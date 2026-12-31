/**
 * verify-ui-wiring.mjs — the 14 features that were built and tested but that no
 * user could reach, driven end to end THROUGH THE UI.
 *
 * A component test proves a dialog sends the request it means to; it cannot
 * prove the request is the one the route reads, that the dialog is mounted
 * where a user will find it, or that the database ends up changed. This does:
 * a real browser, the real server and Vite dev server, and throwaway engines —
 * SQLite files, an embedded PostgreSQL, an in-memory mongod, a RESP wire server
 * and an LDAP server. Every check reads the EFFECT back from the engine.
 *
 * Nothing it touches is shared: a fresh app DB (so no saved connection points at
 * anything real), a temp git repo (VCS_REPO_DIR), temp engines, all removed at
 * the end. The UI runs on UI_PORT, or on any free odd port.
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import EmbeddedPostgres from 'embedded-postgres';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient, ObjectId } from 'mongodb';
import pg from 'pg';
import { createClient } from 'redis';
import puppeteer from 'puppeteer';
import { startRespServer } from '../test/helpers/respServer.mjs';
import { startLdapServer } from '../test/helpers/ldapServer.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-wiring-'));

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const results = [];
const pass = (feature, what) => { results.push(['PASS', feature, what]); console.log(`  PASS  [${feature}] ${what}`); };
const fail = (feature, what, detail = '') => { failures++; results.push(['FAIL', feature, what]); console.log(`  FAIL  [${feature}] ${what}${detail ? ` — ${detail}` : ''}`); };
const check = (feature, what, cond, detail) => (cond ? pass(feature, what) : fail(feature, what, detail));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}
let UI_PORT = Number(process.env.UI_PORT);
while (!UI_PORT || UI_PORT % 2 === 0) UI_PORT = await freePort();
const UI = `http://127.0.0.1:${UI_PORT}`;
async function waitHttp(url, ms = 60000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const r = await fetch(url); if (r.status < 500) return; } catch { /* not up yet */ }
    await sleep(300);
  }
  throw new Error(`${url} did not come up`);
}

const procs = [];
const cleanups = [];

async function main() {
  /* ── throwaway engines ─────────────────────────────────────────────── */
  const shopFile = path.join(tmp, 'shop.db');
  const copyFile = path.join(tmp, 'copy.db');
  {
    const db = new Database(shopFile);
    db.exec(`
      CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT NOT NULL, name TEXT, city TEXT, note TEXT);
      CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), total REAL);
      CREATE TABLE audit_log (id INTEGER PRIMARY KEY, msg TEXT);
      CREATE VIEW active_customers AS SELECT * FROM customers WHERE note IS NULL;
      INSERT INTO customers VALUES (1, 'ada@example.com', 'O''Brien', 'London', NULL), (2, 'lin@example.com', 'Lin', 'Leeds', 'vip'), (3, 'sam@example.com', 'Sam', 'London', NULL);
      INSERT INTO orders VALUES (1, 1, 10.5), (2, 2, 20), (3, 1, 7.25);
      INSERT INTO audit_log VALUES (1, 'x');
    `);
    db.close();
    new Database(copyFile).close();
  }

  const pgPort = await freePort();
  const pgDb = new EmbeddedPostgres({ postgresFlags: ['-c', 'io_method=sync'], databaseDir: path.join(tmp, 'pgdata'), user: 'v', password: 'v', port: pgPort, persistent: false });
  await pgDb.initialise();
  await pgDb.start();
  cleanups.push(() => pgDb.stop());
  await pgDb.createDatabase('seeddb');
  const pgc = new pg.Client({ host: '127.0.0.1', port: pgPort, user: 'v', password: 'v', database: 'seeddb' });
  await pgc.connect();
  cleanups.push(() => pgc.end());
  await pgc.query(`
    CREATE TABLE customers (id serial PRIMARY KEY, email text NOT NULL);
    CREATE TABLE orders (id serial PRIMARY KEY, customer_id int NOT NULL REFERENCES customers(id), total numeric);
    INSERT INTO customers (email) VALUES ('a@x'), ('b@x');
  `);

  const mongod = await MongoMemoryServer.create();
  cleanups.push(() => mongod.stop());
  const mongo = new MongoClient(mongod.getUri());
  await mongo.connect();
  cleanups.push(() => mongo.close());
  const mdb = mongo.db('app');
  const adaId = new ObjectId();
  await mdb.collection('customers').insertMany([
    { _id: adaId, email: 'ada@x', city: 'London', active: true, address: { city: 'London' } },
    { email: 'lin@x', city: 'London', active: true, address: { city: 'Paris' } },
    { email: 'sam@x', city: 'Leeds', active: false, address: { city: 'Leeds' } },
  ]);

  const redisData = new Map([
    ['user:1', { type: 'hash', value: { name: 'Ada', city: 'London' } }],
    ['queue', { type: 'list', value: ['a', 'b', 'c'] }],
    ['greeting', { type: 'string', value: 'hello' }],
  ]);
  const resp = await startRespServer(redisData, { slowlog: [[1, 1700000000, 15000, ['HGETALL', 'user:1'], '10.0.0.1:5000', 'app']] });
  cleanups.push(() => resp.stop());
  // Effects are read back over the wire with a real client, not from the
  // helper's internal map.
  const redis = createClient({ socket: { host: '127.0.0.1', port: resp.port } });
  redis.on('error', () => {});
  await redis.connect();
  cleanups.push(() => redis.quit());

  const ldapSrv = await startLdapServer([{
    dn: 'uid=alice,dc=example,dc=com',
    password: 'alice-secret',
    attributes: { uid: 'alice', cn: 'Alice Smith', mail: 'alice@example.com', objectclass: 'inetOrgPerson', memberof: ['CN=DB Admins,OU=Groups,DC=example,DC=com'] },
  }]);
  cleanups.push(() => ldapSrv.stop());

  /* ── the app: server + Vite ────────────────────────────────────────── */
  const apiPort = await freePort();
  const repoDir = path.join(tmp, 'sql-repo');
  const serverEnv = {
    ...process.env,
    PORT: String(apiPort), HOST: '127.0.0.1',
    DB_PATH: path.join(tmp, 'app.db'),
    ALLOW_DB_WRITES: '1',
    REQUIRE_AUTH: '1',
    VCS_REPO_DIR: repoDir,
    LDAP_URL: ldapSrv.url, LDAP_BASE_DN: ldapSrv.baseDn, LDAP_BIND_DN: ldapSrv.serviceDn, LDAP_BIND_PASSWORD: ldapSrv.servicePassword,
    LDAP_USER_FILTER: '(uid={username})', LDAP_GROUP_ATTR: 'memberOf',
    LDAP_ADMIN_GROUP: 'CN=DB Admins,OU=Groups,DC=example,DC=com',
  };
  const server = spawn(process.execPath, ['server/index.js'], { cwd: root, env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(server);
  let serverLog = '';
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  await waitHttp(`http://127.0.0.1:${apiPort}/api/health`);

  const vite = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(UI_PORT), '--strictPort', '--host', '127.0.0.1'],
    { cwd: root, env: { ...process.env, API_TARGET: `http://127.0.0.1:${apiPort}` }, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(vite);
  await waitHttp(UI);
  console.log(`  app on ${UI} (API ${apiPort}), engines in ${tmp}`);

  // A token for the script's own setup calls (the browser signs in separately, through the UI).
  const api = async (method, p, body, token) => {
    const r = await fetch(`http://127.0.0.1:${apiPort}/api${p}`, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return r.json();
  };

  /* ── browser ───────────────────────────────────────────────────────── */
  const browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox'] });
  cleanups.push(() => browser.close());
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 950 });
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  const downloads = path.join(tmp, 'downloads');
  fs.mkdirSync(downloads);
  const cdp = await page.createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });

  const shot = (name) => page.screenshot({ path: path.join(process.env.SHOTS || tmp, `${name}.png`) }).catch(() => {});
  const $label = (label) => page.waitForSelector(`[aria-label="${label}"]`, { timeout: 15000 });
  const text = () => page.evaluate(() => document.body.innerText);
  const waitText = (re, ms = 15000) => page.waitForFunction((src, flags) => new RegExp(src, flags).test(document.body.innerText), { timeout: ms }, re.source, re.flags);
  // Click a button (or menu item / tab) by its visible text or aria-label, in the page, so React's handler runs.
  const click = async (name, { within = null, exact = true, timeout = 10000 } = {}) => {
    // Wait for the control to exist AND be enabled — clicking the moment a tab
    // switches races the render.
    await page.waitForFunction((n, w, ex) => {
      const scope = w ? document.querySelector(w) : document;
      if (!scope) return false;
      return [...scope.querySelectorAll('button, [role=menuitem], [role=tab], label')].some((e) => {
        const t = (e.getAttribute('aria-label') || e.textContent || '').trim();
        return (ex ? t === n : t.includes(n)) && !e.disabled;
      });
    }, { timeout }, name, within, exact).catch(() => {});
    const ok = await page.evaluate((n, w, ex) => {
      const scope = w ? document.querySelector(w) : document;
      if (!scope) return false;
      const els = [...scope.querySelectorAll('button, [role=menuitem], [role=tab], label')];
      const el = els.find((e) => {
        const t = (e.getAttribute('aria-label') || e.textContent || '').trim();
        return ex ? t === n : t.includes(n);
      });
      if (!el || el.disabled) return false;
      el.scrollIntoView({ block: 'center' });
      el.click();
      return true;
    }, name, within, exact);
    if (!ok) throw new Error(`no enabled control "${name}"`);
    await sleep(150);
  };
  const fill = async (label, value) => {
    const el = await $label(label);
    await el.click({ clickCount: 3 });
    await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    if (value !== '') await el.type(String(value));
    await sleep(100);
  };
  const setSelect = (label, value) => page.$eval(`[aria-label="${label}"]`, (el, v) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(el, v); el.dispatchEvent(new Event('change', { bubbles: true }));
  }, value);
  const contextMenuOn = (label) => page.evaluate((l) => {
    const el = [...document.querySelectorAll('span')].find((s) => s.textContent === l && s.closest('[title]'));
    if (!el) return false;
    const r = el.getBoundingClientRect();
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.x + 5, clientY: r.y + 5 }));
    return true;
  }, label);
  const treeLabels = () => page.evaluate(() => [...document.querySelectorAll('[aria-label="Filter objects"]')].length
    ? [...document.querySelectorAll('span')].filter((s) => s.closest('[title]') && s.parentElement?.style?.position === 'absolute').map((s) => s.textContent)
    : []);
  const editorText = () => page.evaluate(() => document.querySelector('.cm-content')?.innerText ?? '');
  const setEditor = async (sql) => {
    await page.click('.cm-content');
    await page.keyboard.down('Control'); await page.keyboard.press('KeyA'); await page.keyboard.up('Control');
    await page.keyboard.press('Backspace');
    await page.keyboard.type(sql);
    await page.keyboard.press('Escape');   // dismiss any autocomplete popup
  };
  const chord = async (mods, key) => {
    for (const m of mods) await page.keyboard.down(m);
    await page.keyboard.press(key);
    for (const m of [...mods].reverse()) await page.keyboard.up(m);
    await sleep(250);
  };
  const connect = async (name) => {
    const ok = await page.evaluate((n) => {
      // The first span in a row is the engine chip; the NAME is connNameText.
      const nameEl = [...document.querySelectorAll('[class*="connNameText"]')].find((s) => s.textContent === n);
      const btn = nameEl?.closest('[class*="connItem"]')?.querySelector('button[title="Connect"]');
      if (!btn) return false;
      btn.click();
      return true;
    }, name);
    if (!ok) throw new Error(`no Connect button for ${name}`);
    // Wait for THIS connection's tree — its root node is labelled with the
    // connection name — not merely for a tree, which may still be the last one.
    await page.waitForFunction((n) => !!document.querySelector('[aria-label="Filter objects"]')
      && [...document.querySelectorAll('span')].some((s) => s.textContent === n && s.closest('[title]') && s.parentElement?.style?.position === 'absolute'),
    { timeout: 30000 }, name);
    await sleep(400);
  };
  const openManage = async () => {
    if (!(await page.$('button[title="Connect"]'))) await click('Manage');
    await sleep(300);
  };

  // The top-level tabs are <div>s with click handlers (not buttons), so they are
  // reached by their stable data-tour attribute rather than by button text.
  const gotoTab = async (id) => {
    await page.click(`[data-tour="tab-${id}"]`);
    await sleep(500);
  };

  const section = async (feature, fn) => {
    try { await fn(); } catch (e) { fail(feature, 'section crashed', e.message); await shot(`fail-${feature}`); }
  };

  /* 13. directory sign-in — the gate everything else sits behind ─────── */
  let token = null;
  await section('ldap-signin', async () => {
    await page.goto(UI, { waitUntil: 'networkidle2' });
    await waitText(/Use directory account/);
    await click('Use directory account');   // the checkbox is labelled by its <label>
    await waitText(/directory \(LDAP \/ Active Directory\) account/);
    await fill('Username', 'alice');
    await fill('Password', 'wrong-password');
    await click('Sign in');
    await waitText(/Invalid credentials/);
    pass('ldap-signin', 'a wrong directory password is refused with a neutral message');
    await fill('Password', 'alice-secret');
    await click('Sign in');
    await page.waitForFunction(() => /Databases/.test(document.body.innerText) && !document.querySelector('[aria-label="Password"]'), { timeout: 20000 });
    // A first run opens the Welcome tour over everything; dismiss it the way a
    // user would, so it cannot take keyboard focus from the steps below.
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Skip'), { timeout: 5000 })
      .then(() => click('Skip'), () => {});
    token = await page.evaluate(() => localStorage.getItem('bbf_auth_token'));
    const me = await api('GET', '/auth/me', undefined, token);
    check('ldap-signin', 'signed in through the directory as alice with the directory-assigned role', me.user?.username === 'alice' && me.user?.role === 'admin', JSON.stringify(me.user));
  });
  if (!token) throw new Error('cannot continue without a session');

  /* 7. connection export / import ───────────────────────────────────── */
  await section('conn-portability', async () => {
    const doc = {
      format: 'bbf-workbench-connections', version: 1, containsSecrets: true,
      connections: [
        { name: 'shop', type: 'sqlite', filepath: shopFile },
        { name: 'copy', type: 'sqlite', filepath: copyFile },
        { name: 'pg-seed', type: 'postgresql', host: '127.0.0.1', port: pgPort, database: 'seeddb', username: 'v', password: 'v', ssl: 0 },
        { name: 'mongo', type: 'mongodb', host: '127.0.0.1', port: Number(new URL(mongod.getUri()).port), database: 'app' },
        { name: 'cache', type: 'redis', host: '127.0.0.1', port: resp.port },
      ],
    };
    const file = path.join(tmp, 'connections-in.json');
    fs.writeFileSync(file, JSON.stringify(doc));
    await gotoTab('database');
    await click('Import…');
    const input = await page.waitForSelector('input[aria-label="Connection export file"]');
    await input.uploadFile(file);
    await $label('Import plan');
    check('conn-portability', 'the import is previewed before anything is written', (await api('GET', '/connections', undefined, token)).connections.length === 0);
    await click('Import', { within: '[role=dialog]' });
    await waitText(/Added 5, overwrote 0/);
    const saved = (await api('GET', '/connections', undefined, token)).connections;
    check('conn-portability', 'importing through the UI created all five connections', saved.length === 5, saved.map((c) => c.name).join(','));
    await click('Close', { within: '[role=dialog]' });

    await click('Export…');
    await click('Export', { within: '[role=dialog]' });
    const out = path.join(downloads, 'connections.json');
    for (let i = 0; i < 40 && !fs.existsSync(out); i++) await sleep(250);
    const exported = JSON.parse(fs.readFileSync(out, 'utf8'));
    check('conn-portability', 'the exported file holds every connection', exported.connections?.length === 5);
    // Asserted on the CONNECTIONS: the document itself legitimately says
    // "secretsOmitted": ["password"] — naming what was left out is the point.
    const SECRET = ['password', 'ssh_password', 'ssh_private_key', 'connection_string', 'proxy_password', 'ssl_key_password'];
    const leaked = exported.connections.flatMap((c) => SECRET.filter((k) => k in c).map((k) => `${c.name}.${k}`));
    check('conn-portability', 'the default export carries no secret, and says which it left out',
      !leaked.length && exported.containsSecrets === false && exported.secretsOmitted?.includes('password'), leaked.join(','));
    check('conn-portability', 'non-secret settings survive the round trip (the PostgreSQL username)',
      exported.connections.find((c) => c.name === 'pg-seed')?.username === 'v');
  });

  /* 12. cloud discovery — Databases → Cloud… (SDKs are not installed here) */
  await section('cloud-discovery', async () => {
    await click('Cloud…');
    await $label('Cloud instances').catch(() => null);
    // The cloud SDKs are optional packages, so both states are normal. With them installed,
    // "List databases" is not pressed: it would call the real cloud account.
    if (fs.existsSync(new URL('../node_modules/@aws-sdk/client-rds', import.meta.url))) {
      await waitText(/List databases/);
      pass('cloud-discovery', 'the Feature Map\'s "Databases → Cloud" now exists (SDK installed, so nothing is listed)');
    } else {
      await waitText(/SDK not installed/);
      const note = await page.$eval('[aria-label="Setup needed"]', (e) => e.textContent);
      check('cloud-discovery', 'the Feature Map\'s "Databases → Cloud" now exists and explains the missing SDK', /npm install @aws-sdk\/client-rds/.test(note), note);
      await click('List databases');
      await waitText(/needs "@aws-sdk\/client-rds"/);
      pass('cloud-discovery', 'listing reports the server\'s own reason instead of failing blank');
    }
    await click('Close', { within: '[role=dialog]' });
  });

  const shopConn = (await api('GET', '/connections', undefined, token)).connections.find((c) => c.name === 'shop');

  /* 1. object filters + bookmarks ───────────────────────────────────── */
  await section('object-filters', async () => {
    await gotoTab('database');
    await connect('shop');
    await fill('Filter objects', 'order*');
    await sleep(300);
    let labels = await treeLabels();
    check('object-filters', 'a glob keeps only matching objects', labels.includes('orders') && !labels.includes('customers'), labels.join(','));
    await fill('Filter objects', 'type:view');
    labels = await treeLabels();
    check('object-filters', 'type:view keeps views only', labels.includes('active_customers') && !labels.includes('orders'), labels.join(','));
    await fill('Filter objects', '');
    await contextMenuOn('orders');
    await click('Bookmark');
    const chip = await page.$eval('[aria-label="Bookmarks"]', (e) => e.textContent);
    check('object-filters', 'bookmarking pins the table above the tree', chip.includes('orders'), chip);
  });

  /* 2. table ops ────────────────────────────────────────────────────── */
  const shop = () => new Database(shopFile, { readonly: true, fileMustExist: true });
  const tableNames = () => { const d = shop(); try { return d.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name); } finally { d.close(); } };
  const count = (t) => { const d = shop(); try { return d.prepare(`SELECT count(*) n FROM "${t}"`).get().n; } finally { d.close(); } };
  await section('table-ops', async () => {
    await contextMenuOn('customers');
    await click('Duplicate…');
    await click('Duplicate', { within: '[role=dialog]' });
    await waitText(/Duplicate complete/);
    check('table-ops', 'duplicate created customers_copy with every row', tableNames().includes('customers_copy') && count('customers_copy') === 3);
    await click('Close', { within: '[role=dialog]' });
    await sleep(800);

    await contextMenuOn('customers_copy');
    await click('Rename…');
    await fill('New table name', 'clients');
    await click('Rename', { within: '[role=dialog]' });
    await waitText(/Rename complete/);
    check('table-ops', 'rename renamed it in the database', tableNames().includes('clients') && !tableNames().includes('customers_copy'));
    await click('Close', { within: '[role=dialog]' });
    await sleep(800);

    await contextMenuOn('clients');
    await click('Truncate…');
    await fill('Confirm table name', 'clients');
    await click('Truncate', { within: '[role=dialog]' });
    await waitText(/Truncate complete/);
    check('table-ops', 'truncate emptied it (after the name was typed back)', count('clients') === 0);
    await click('Close', { within: '[role=dialog]' });
    await sleep(800);

    await contextMenuOn('audit_log');
    await click('Drop…');
    await fill('Confirm table name', 'audit_log');
    await click('Drop', { within: '[role=dialog]' });
    await waitText(/Drop complete/);
    check('table-ops', 'drop removed the table', !tableNames().includes('audit_log'));
    await click('Close', { within: '[role=dialog]' });
    await sleep(800);
  });

  /* 3. row → SQL, and 4. frozen columns (the data grid) ──────────────── */
  await section('row-sql', async () => {
    await contextMenuOn('customers');
    await click('View data');
    await waitText(/O'Brien/);
    await page.evaluate(() => { window.__clip = null; navigator.clipboard.writeText = async (t) => { window.__clip = t; }; });
    const firstRowMenu = await page.$$('tbody [aria-label="Copy as SQL"]');
    await firstRowMenu[0].click();
    await click('INSERT');
    const insert = await page.evaluate(() => window.__clip);
    // Replay the copied INSERT into an empty clone of the table: it must
    // recreate the exact row, NULL and doubled quote included.
    const scratch = new Database(':memory:');
    const d = shop();
    scratch.exec(d.prepare("SELECT sql FROM sqlite_master WHERE name='customers'").get().sql);
    const original = d.prepare('SELECT * FROM customers WHERE id = 1').get();
    d.close();
    scratch.exec(insert);
    const replayed = scratch.prepare('SELECT * FROM customers WHERE id = 1').get();
    check('row-sql', 'the copied INSERT, replayed, recreates the row exactly', JSON.stringify(replayed) === JSON.stringify(original), `${insert} → ${JSON.stringify(replayed)}`);
    await firstRowMenu[0].click();
    await click('UPDATE');
    const update = await page.evaluate(() => window.__clip);
    check('row-sql', 'the copied UPDATE is keyed on the primary key', /WHERE "id" = 1;$/.test(update), update);
  });

  await section('frozen-columns', async () => {
    await page.setViewport({ width: 800, height: 950 });
    await sleep(400);
    // Two data columns: 90 + 2 × 180 = 450px fits the 3/4-of-view rule at 800px.
    await click('Freeze through email');
    const geo = await page.evaluate(() => {
      // The element that actually scrolls horizontally.
      let wrap = document.querySelector('tbody');
      while (wrap && !(/(auto|scroll)/.test(getComputedStyle(wrap).overflowX) && wrap.scrollWidth > wrap.clientWidth)) wrap = wrap.parentElement;
      const cellOf = (txt) => [...document.querySelectorAll('tbody td')].find((td) => td.textContent === txt);
      const frozen = cellOf('ada@example.com');
      const moving = cellOf('London');
      const before = { f: frozen.getBoundingClientRect().left, m: moving.getBoundingClientRect().left };
      wrap.scrollLeft = 400;
      const after = { f: frozen.getBoundingClientRect().left, m: moving.getBoundingClientRect().left };
      return { before, after, sticky: getComputedStyle(frozen).position, scrolled: wrap.scrollLeft };
    });
    check('frozen-columns', 'the frozen column is position: sticky', geo.sticky === 'sticky', geo.sticky);
    check('frozen-columns', 'scrolling moves the other columns but not the frozen one',
      geo.scrolled > 0 && Math.abs(geo.after.f - geo.before.f) < 1 && geo.before.m - geo.after.m > 50, JSON.stringify(geo));
    await page.setViewport({ width: 1500, height: 950 });
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.title === 'Close (Esc)')?.click());
    await sleep(400);
  });

  /* 8. multi-table transfer, creating the target tables ─────────────── */
  await section('transfer-schema', async () => {
    await click('More');
    await click('Copy tables to another connection');
    const copyConn = (await api('GET', '/connections', undefined, token)).connections.find((c) => c.name === 'copy');
    await setSelect('Target connection', String(copyConn.id));
    await click('Preview');
    await $label('Transfer plan');
    await click('Transfer');
    await $label('Transfer result');
    const c = new Database(copyFile, { readonly: true });
    const got = { customers: c.prepare('SELECT count(*) n FROM customers').get().n, orders: c.prepare('SELECT count(*) n FROM orders').get().n };
    c.close();
    check('transfer-schema', 'the tables were created in the target and filled', got.customers === 3 && got.orders === 3, JSON.stringify(got));
    await click('Close', { within: '[role=dialog]' });
  });

  /* 10. cross-connection history search, 11. keymap, 14. git ─────────── */
  await section('history-search', async () => {
    await gotoTab('sql');
    await page.waitForSelector('.cm-content');
    if (!shopConn) throw new Error('the shop connection was never created (see conn-portability)');
    await api('POST', '/history', { connectionId: shopConn.id, sql: 'SELECT /* ui-wiring-marker */ 99 AS marker', success: true, ms: 1, rowCount: 1 }, token);
    await click('Search all history');
    await fill('Search text', 'ui-wiring-marker');
    await waitText(/ui-wiring-marker/);
    const rowText = await page.$eval('[aria-label="History results"] tbody', (e) => e.textContent);
    check('history-search', 'the search finds the query and names its connection', /shop/.test(rowText) && /ui-wiring-marker/.test(rowText), rowText);
    await click('Open', { within: '[aria-label="History results"]' });
    await sleep(400);
    check('history-search', 'Open puts that SQL in the editor', /ui-wiring-marker/.test(await editorText()));
  });

  await section('translate-query', async () => {
    await gotoTab('sql');
    await page.waitForSelector('.cm-content');
    // Whole numbers: only the column types of the connected database tell that.
    await setEditor('SELECT customer_id / 2 AS half FROM orders LIMIT 2');
    await click('Translate');
    const [from, to] = [1, 2].map((n) => `[aria-label="Translate query"] label:nth-of-type(${n}) select`);
    await page.waitForSelector(to);
    const result = (want) => page.waitForFunction((w) => { const t = document.querySelector('[data-testid=translated]')?.textContent; return t && (!w || t.includes(w)) && t; }, { timeout: 20000 }, want).then((h) => h.jsonValue());
    check('translate-query', 'it starts from the connected engine', await page.$eval(from, (e) => e.value) === 'sqlite');
    await page.select(to, 'mysql');
    const my = await result('TRUNCATE');
    check('translate-query', 'the column types of the database decide how a division is written', my === 'SELECT TRUNCATE(customer_id / 2, 0) AS half FROM orders LIMIT 2', my);
    await page.select(to, 'oracle');
    await result('FETCH FIRST');
    check('translate-query', 'an engine it was never run on is named', /Not tested on a real server: Oracle/.test(await text()));
    await shot('translate-oracle');
    await page.select(to, 'mongodb');
    const mg = await result('aggregate');
    check('translate-query', 'an engine without SQL gets its own query, whole-number division included', /^db\.orders\.aggregate\(/.test(mg) && /\$trunc/.test(mg) && /"\$limit": 2/.test(mg), mg);
    await shot('translate-mongodb');
    await page.select(to, 'mssql');
    const ms = await result('TOP 2');
    await click('Open in new tab', { within: '[aria-label="Translate query"]', exact: false });
    await sleep(400);
    check('translate-query', 'the result opens in a new editor tab', (await editorText()).replace(/\s+/g, ' ').trim() === ms.replace(/\s+/g, ' '), await editorText());
  });

  await section('keymap-remap', async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('?');
    await $label('Keyboard shortcuts');
    await click('Change Command palette');
    await chord(['Control'], 'KeyJ');
    const shown = await page.$eval('[aria-label="Command palette shortcut"]', (e) => e.textContent);
    check('keymap-remap', 'the sheet records the new chord', shown === 'Ctrl+J', shown);
    await click('Change Run query');
    await chord(['Control', 'Shift'], 'KeyY');
    await click('Close', { within: '[aria-label="Keyboard shortcuts"]' });
    await page.evaluate(() => document.activeElement?.blur());

    const paletteOpen = () => page.evaluate(() => !!document.querySelector('input[placeholder^="Type a command"]'));
    await chord(['Control'], 'KeyK');
    check('keymap-remap', 'the old palette chord no longer opens it', !(await paletteOpen()));
    await chord(['Control'], 'KeyJ');
    check('keymap-remap', 'the new chord opens the palette — without a reload', await paletteOpen());
    await page.keyboard.press('Escape');
    await sleep(200);

    await gotoTab('sql');
    await page.waitForSelector('.cm-content');
    await setEditor('SELECT 42 AS remapped_answer');
    await chord(['Control', 'Shift'], 'KeyY');
    // A RESULT cell, not the editor text (which also says remapped_answer).
    const ran = await page.waitForFunction(() => [...document.querySelectorAll('td')].some((td) => td.textContent.trim() === '42'), { timeout: 15000 })
      .then(() => true, () => false);
    check('keymap-remap', 'the remapped chord runs the query in the SQL editor', ran);
  });

  await section('git-diff-show', async () => {
    await gotoTab('sql');
    await page.waitForSelector('.cm-content');
    await setEditor('SELECT 1 AS first_version');
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.title === 'Commit this script to the SQL git repository')?.click());
    await waitText(/Committed untitled\.sql/);
    await setEditor('SELECT 2 AS second_version');
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.title === 'Commit this script to the SQL git repository')?.click());
    await sleep(1500);
    const commits = execFileSync('git', ['-C', repoDir, 'log', '--oneline'], { encoding: 'utf8' }).trim().split('\n');
    check('git-diff-show', 'both commits landed in the temp repository', commits.length === 2, commits.join(' | '));
    await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /See this script at any commit/.test(b.title))?.click());
    await $label('Commits');
    const older = await page.$$('[aria-label="Commits"] button[aria-pressed]');
    await older[1].click();
    await $label('Script at commit');
    const at = await page.$eval('[aria-label="Script at commit"]', (e) => e.textContent);
    check('git-diff-show', 'show returns the script as it was at the older commit', at.includes('first_version'), at);
    await click('Compare with editor');
    const diff = await page.$eval('[aria-label="Diff with editor"]', (e) => e.textContent);
    check('git-diff-show', 'the diff against the editor names both versions', /- SELECT 1 AS first_version/.test(diff) && /\+ SELECT 2 AS second_version/.test(diff), diff);
    await click('Put this version in the editor');
    await sleep(400);
    check('git-diff-show', 'the old version can be put back into the editor', /first_version/.test(await editorText()));
  });

  /* 5. whole-schema seed on PostgreSQL ───────────────────────────────── */
  await section('schema-seed', async () => {
    await gotoTab('database');
    await openManage();
    await connect('pg-seed');
    await click('More');
    await click('Generate test data (whole schema)');
    await fill('Rows per table', '5');
    await click('Generate and insert');
    await waitText(/Inserted \d+ rows/, 30000);
    const cust = (await pgc.query('SELECT id FROM customers ORDER BY id')).rows.map((r) => r.id);
    const bad = (await pgc.query('SELECT count(*)::int n FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE c.id IS NULL')).rows[0].n;
    const orders = (await pgc.query('SELECT count(*)::int n FROM orders')).rows[0].n;
    check('schema-seed', 'new customer ids continue after the existing ones (no collision)', cust.join(',') === '1,2,3,4,5,6,7', cust.join(','));
    check('schema-seed', 'every seeded order references a customer that exists', orders === 5 && bad === 0, `orders=${orders} orphans=${bad}`);
    const next = (await pgc.query("INSERT INTO customers (email) VALUES ('after-seed@x') RETURNING id")).rows[0].id;
    check('schema-seed', 'the sequence was moved past the seeded ids — the next ordinary INSERT works', next === 8, `got id ${next}`);
    await click('Close', { within: '[role=dialog]' });
  });

  /* 9. MongoDB tools ────────────────────────────────────────────────── */
  await section('mongo-depth', async () => {
    await gotoTab('database');
    await openManage();
    await connect('mongo');
    await click('More');
    await click('MongoDB tools (aggregate, validate, edit)');
    await fill('Stage 1 spec', '{"active":true}');
    await click('Add stage');
    await fill('Stage 2 spec', '{"_id":"$city","n":{"$sum":1}}');
    await click('Run pipeline');
    const agg = await (await $label('Aggregation result')).evaluate((e) => e.textContent);
    check('mongo-depth', 'the built pipeline ran on the real mongod', /"_id":"London","n":2/.test(agg), agg.slice(0, 160));

    await click('Edit fields');
    await fill('Filter', `{"_id":{"$oid":"${adaId.toHexString()}"}}`);
    await fill('Edit 1 path', 'address.city');
    await fill('Edit 1 value', 'Leeds');
    await click('Update');
    await $label('Update result');
    const ada = await mdb.collection('customers').findOne({ _id: adaId });
    check('mongo-depth', 'an ObjectId filter (Extended JSON) matched and the nested field changed', ada.address?.city === 'Leeds', JSON.stringify(ada.address));

    await click('Validator');
    await fill('Field 1 name', 'email');
    await setSelect('Field 1 type', 'string');
    await page.click('[aria-label="Field 1 required"]');
    await click('Apply validator');
    await $label('Applied validator');
    let rejected = false;
    try { await mdb.collection('customers').insertOne({ city: 'Nowhere' }); } catch (e) { rejected = e.code === 121; }
    check('mongo-depth', 'the applied $jsonSchema validator makes mongod reject a document without email', rejected);
    await click('Close', { within: '[role=dialog]' });
  });

  /* 6. Redis per-type editors ───────────────────────────────────────── */
  await section('redis-types', async () => {
    await gotoTab('database');
    await openManage();
    await connect('cache');
    await click('More');
    await click('Redis keys & slow log');
    await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Keys"] button')].some((b) => b.textContent.includes('user:1')), { timeout: 15000 });
    await page.evaluate(() => [...document.querySelectorAll('[aria-label="Keys"] button')].find((b) => b.textContent.includes('user:1')).click());
    await fill('Value of city', 'Leeds');
    await page.evaluate(() => document.querySelector('[aria-label="Value of city"]').closest('td').querySelector('button').click());
    await sleep(800);
    // HGETALL, not HGET: the RESP helper implements the commands the editor
    // uses, and reading the whole hash also proves no other field was touched.
    const raw = await redis.hGetAll('user:1');
    // Over RESP2 the reply can arrive as the flat [field, value, …] array — the
    // very shape redisTypeOps parses — rather than an object.
    const hash = Array.isArray(raw) ? Object.fromEntries(raw.flatMap((v, i) => (i % 2 ? [] : [[String(v), String(raw[i + 1])]]))) : raw;
    check('redis-types', 'a hash field was edited with HSET on the server', hash.city === 'Leeds' && hash.name === 'Ada', JSON.stringify(hash));

    await page.evaluate(() => [...document.querySelectorAll('[aria-label="Keys"] button')].find((b) => b.textContent.includes('queue')).click());
    await $label('Remove 1');
    await click('Remove 1');
    await sleep(800);
    const queue = await redis.lRange('queue', 0, -1);
    check('redis-types', 'a list element was removed by position', JSON.stringify(queue) === '["a","c"]', JSON.stringify(queue));
    const pos1 = await page.$eval('[aria-label="Value of 1"]', (e) => e.value);
    check('redis-types', 'after the delete, position 1 shows the value that is really there', pos1 === 'c', pos1);

    await click('Slow log');
    const slow = await (await $label('Slow log')).evaluate((e) => e.textContent);
    check('redis-types', 'SLOWLOG is read and shown', slow.includes('HGETALL user:1'), slow);
    await click('Close', { within: '[role=dialog]' });
  });

  /* importing a schema: from any saved connection, and never twice ────── */
  await section('import-schema', async () => {
    const saved = (await api('GET', '/connections', undefined, token)).connections;
    const rowsOf = (sub) => page.evaluate((x) => JSON.parse(localStorage.getItem('bbf_schema_react') || '[]').filter((r) => r.sub === x), sub);
    const importFrom = async (name) => {
      await click('Import schema');
      await page.waitForFunction((n) => [...document.querySelectorAll('#import-conn option')].some((o) => o.textContent.startsWith(n)), { timeout: 15000 }, name);
      await page.select('#import-conn', String(saved.find((c) => c.name === name).id));
      await click('Import', { timeout: 20000 });
      await page.waitForFunction(() => !document.querySelector('#import-conn'), { timeout: 30000 });
      await sleep(1000);
    };
    await importFrom('mongo');
    const fromMongo = await rowsOf('customers');
    check('import-schema', 'MongoDB: a collection became a table, with the type each field has', fromMongo.some((r) => r.key === '_id' && r.pk && /objectid/.test(r.desc)) && fromMongo.some((r) => r.key === 'city'), JSON.stringify(fromMongo.map((r) => [r.key, r.desc])));
    await importFrom('pg-seed');
    const orders = await rowsOf('orders');
    check('import-schema', 'PostgreSQL: the link between two tables came along', orders.some((r) => r.key === 'customer_id' && r.fk === 'customers.id'), JSON.stringify(orders.map((r) => [r.key, r.fk])));
    const before = (await rowsOf('customers')).length;
    await importFrom('pg-seed');
    check('import-schema', 'a second import added nothing', before > 0 && (await rowsOf('orders')).length === orders.length && (await rowsOf('customers')).length === before, String(before));
  });

  check('page', 'no uncaught errors in the page during the whole run', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  if (failures) {
    console.log('\n  --- server log (tail) ---\n' + serverLog.split('\n').slice(-25).join('\n'));
  }
}

try {
  await main();
} catch (e) {
  failures++;
  console.log(`  FAIL  setup — ${e?.message || "the test server did not start"}`);
} finally {
  for (const c of cleanups.reverse()) { try { await c(); } catch { /* already down */ } }
  for (const p of procs) { try { p.kill(); } catch { /* gone */ } }
  await sleep(500);
  // Kept on failure: the screenshots in it are how a failure gets diagnosed.
  if (failures) console.log(`  kept ${tmp} for inspection (screenshots of each failed section)`);
  else { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* a file still locked on Windows */ } }
}

const features = new Set(results.map((r) => r[1]));
console.log(`\n  ${results.filter((r) => r[0] === 'PASS').length} passed, ${failures} failed, across ${features.size} feature areas`);
if (failures) { console.log('UI WIRING FAILED'); process.exit(1); }
console.log('UI WIRING VERIFIED');
process.exit(0);
