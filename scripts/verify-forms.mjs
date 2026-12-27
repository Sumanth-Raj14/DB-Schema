/**
 * verify-forms.mjs — forms for real: the app in Chrome, a throwaway server and a
 * throwaway SQLite file. A form is designed by hand and used; then JavaScript and
 * Python forms are opened from the address the command line prints.
 *
 *   node scripts/verify-forms.mjs [folder for screenshots]
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import puppeteer from 'puppeteer';
import { createServer } from 'vite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = 3229; const UI = 5279;
const BASE = `http://127.0.0.1:${UI}`;
const dir = mkdtempSync(join(tmpdir(), 'plc-forms-'));
const shots = process.argv[2];
let failed = 0;
const check = (name, ok, got) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got ${JSON.stringify(got)?.slice(0, 700)}`}`); };

const shop = new Database(join(dir, 'shop.db'));
shop.exec(`
  CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
  INSERT INTO customers VALUES (1,'Acme'),(2,'Bolt & Co');
  CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER, total REAL, paid BOOLEAN, note TEXT);
  INSERT INTO orders VALUES (1,1,10,0,'first'),(2,2,20,1,'second'),(3,1,30,0,'<b>third</b><img src=x onerror="window.hacked=1">');
  CREATE TABLE jobs AS SELECT * FROM orders;
  CREATE TABLE lines (id INTEGER PRIMARY KEY, order_id INTEGER, part TEXT);
  INSERT INTO lines VALUES (1,1,'bolt'),(2,1,'nut'),(3,2,'gear');
  CREATE VIEW order_view AS SELECT o.id, c.name AS customer, o.note FROM orders o JOIN customers c ON c.id = o.customer_id;
  CREATE TRIGGER order_view_update INSTEAD OF UPDATE ON order_view BEGIN UPDATE orders SET note = NEW.note WHERE id = OLD.id; END;`);
const one = (sql) => shop.prepare(sql).get();

const env = { ...process.env, PORT: String(API), HOST: '127.0.0.1', DB_PATH: join(dir, 'app.db'), ALLOW_DB_WRITES: '1', REQUIRE_AUTH: '', API_TOKEN: '' };
const server = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, stdio: 'ignore', env });
const call = async (path, body) => (await fetch(`http://127.0.0.1:${API}/api${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {})).json();
process.env.API_TARGET = `http://127.0.0.1:${API}`;
const vite = await createServer({ root: ROOT, logLevel: 'error', server: { port: UI, strictPort: true, host: '127.0.0.1', hmr: false, watch: null } });

let browser;
const pages = [];
async function newPage(url) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 1400, height: 860 });
  await page.evaluateOnNewDocument(() => { window.printed = []; try { localStorage.setItem('bbf_tour_seen', '1'); } catch { /* the script sandbox has no storage */ } });
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  page.setDefaultTimeout(12000);
  pages.push(page);
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  return page;
}
const shot = (page, name) => (shots ? page.screenshot({ path: join(shots, `${name}.png`) }) : null);
const click = (page, label) => page.locator(`::-p-aria([name="${label}"][role="button"])`).click();
const fill = async (page, label, v) => { const l = `::-p-aria([name="${label}"])`; await page.locator(l).fill(v); await page.keyboard.press('Tab'); };
const value = (page, name) => page.$eval(`[data-control="${name}"] :is(input,select,textarea)`, (e) => (e.type === 'checkbox' ? e.checked : e.tagName === 'SELECT' ? e.selectedOptions[0]?.textContent : e.value));
const until = async (work, ms = 15000) => { const end = Date.now() + ms; for (;;) { const r = await Promise.resolve().then(work).catch(() => false); if (r || Date.now() > end) return r; await new Promise((ok) => setTimeout(ok, 50)); } };
const log = (page) => page.$$eval('[role="log"] > div', (l) => l.map((e) => e.textContent.replace(/^\S+( [AP]M)? /, '')));

const src = { connection: 'shop', kind: 'table', table: 'orders', keyColumns: ['id'], orderBy: 'id' };
const form = (d) => ({ format: 'dbwb-form', version: 1, width: 760, height: 460, source: src, ...d });

async function designByHand() {
  const page = await newPage(BASE);
  await page.locator('::-p-aria(Tools)').click();
  await page.locator('::-p-text(Projects and forms)').click();
  await click(page, 'New project');
  await page.locator('::-p-aria([name="New project"][role="textbox"])').fill('Shop');
  await click(page, 'Create');
  await click(page, 'Form');
  const select = async (label, text) => { const h = await page.waitForSelector(`::-p-aria([name="${label}"][role="combobox"])`); const v = await until(() => h.evaluate((s, t) => [...s.options].find((o) => o.textContent === t)?.value, text)); await h.select(v); };
  await select('Connection', 'shop');
  await select('Make the form from', 'orders');
  await page.waitForSelector('::-p-aria([name="Line edit note"])');
  await fill(page, 'Form title', 'Order entry');

  // Palette → canvas with the mouse, then a layout, then a control into the layout.
  const at = async (sel) => { const b = await (await page.waitForSelector(sel)).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, box: b }; };
  const canvas = async () => (await at('::-p-aria([name="Form canvas"])')).box;
  const dragTo = async (from, x, y) => { const a = await at(from); await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(a.x + 8, a.y + 8, { steps: 3 }); await page.mouse.move(x - 12, y, { steps: 6 }); await page.mouse.move(x, y, { steps: 4 }); await page.mouse.up(); };
  let c = await canvas();
  await dragTo('::-p-aria([name="Row layout"][role="button"])', c.x + 40, c.y + 330);
  const row = await at('::-p-aria([name="Row layout hbox"])');
  await dragTo('::-p-aria([name="Button"][role="button"])', row.x, row.y);
  await dragTo('::-p-aria([name="Checkbox"][role="button"])', row.x - 60, row.y);
  const inRow = await until(() => page.$$eval('[data-kind="hbox"] > [data-kind]', (l) => l.length === 2 && l.map((e) => e.dataset.kind).sort()));
  check('controls and layouts are placed by drag and drop, also into a layout', JSON.stringify(inRow) === '["button","checkbox"]', inRow);

  // Two controls at once: select with the keyboard and mouse, move, undo.
  const left = () => page.$$eval('[aria-label="Line edit note"],[aria-label="Line edit total"]', (l) => l.map((e) => parseInt(e.style.left, 10)));
  await page.locator('::-p-aria([name="Line edit note"])').click();
  await page.keyboard.down('Shift'); await page.locator('::-p-aria([name="Line edit total"])').click(); await page.keyboard.up('Shift');
  const before = await left();
  await page.keyboard.press('ArrowRight');
  const after = await left();
  await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  check('several controls move together, and undo brings them back', after.every((x, i) => x === before[i] + 8) && JSON.stringify(await left()) === JSON.stringify(before), { before, after, now: await left() });
  await page.focus('[role="listbox"][aria-label="Objects"] [role="option"]');
  await page.keyboard.press('End');
  check('the object list is walked with the keyboard', await page.$eval('[role="option"][aria-selected="true"]', (e) => e === document.activeElement && !e.nextSibling), null);

  // Code, with completion.
  await page.locator('::-p-aria([name="Button button"])').click();
  await fill(page, 'Text', 'Shout');
  await page.locator('aside:last-child .cm-content').click();
  await page.keyboard.type("await form.setVal");
  const offered = await until(() => page.$eval('.cm-tooltip-autocomplete', (e) => e.textContent));
  await page.keyboard.press('Escape');
  await page.keyboard.type("ue('note', form.value('note').toUpperCase());", { delay: 0 });
  check('the editor offers form members while typing', /setValue/.test(offered || ''), offered);
  await shot(page, 'designer');
  await click(page, 'Save');
  await click(page, 'Close form designer');

  // Use it.
  await click(page, 'Open Order entry');
  await page.waitForSelector('[data-control="note"] input');
  await until(async () => await value(page, 'note') === 'first');
  await click(page, 'Next record, Order entry');
  await until(async () => await value(page, 'note') === 'second');
  check('moving shows the next record, with its checkbox', await value(page, 'note') === 'second' && await value(page, 'paid') === true, [await value(page, 'note'), await value(page, 'paid')]);
  await click(page, 'Shout');
  await until(async () => await value(page, 'note') === 'SECOND');
  await page.locator('[data-control="paid"] input').click();
  await page.locator('[data-control="save"] button').click();
  await until(() => one('SELECT note FROM orders WHERE id=2').note === 'SECOND');
  check('a script\'s and a person\'s changes are saved to the database', JSON.stringify(one('SELECT note, paid FROM orders WHERE id=2')) === '{"note":"SECOND","paid":0}', one('SELECT * FROM orders WHERE id=2'));

  // Two windows, neither blocking the other or the app.
  await page.evaluate(() => { document.querySelector('nav button[data-tour="tab-sql"]').click(); });
  await until(() => page.$('nav button[data-tour="tab-sql"][aria-current="page"]'));
  check('the form stays open and usable while another tab is used', !!(await page.$('[role="dialog"][aria-label="Order entry"]:not([aria-modal])')), null);
  await shot(page, 'form');
  await page.setViewport({ width: 1400, height: 860 });
  await page.reload();
  await page.locator('::-p-aria(Tools)').click();
  await page.locator('::-p-text(Projects and forms)').click();
  check('the form is still in the project after a reload', !!(await until(() => page.$('::-p-aria([name="Design Order entry"])'))), null);
  check('no page error while designing', !page.errors.length, page.errors);
}

// A real, tiny package of the kind `pip download` gives: tinypack.hello().
const WHEEL = 'UEsDBBQAAAAAAAAAIQBDn+9AJQAAACUAAAAUAAAAdGlueXBhY2svX19pbml0X18ucHlkZWYgaGVsbG8oKTogcmV0dXJuICdmcm9tIGEgcGFja2FnZScKUEsDBBQAAAAAAAAAIQBJ3AadMgAAADIAAAAfAAAAdGlueXBhY2stMS4wLmRpc3QtaW5mby9NRVRBREFUQU1ldGFkYXRhLVZlcnNpb246IDIuMQpOYW1lOiB0aW55cGFjawpWZXJzaW9uOiAxLjAKUEsDBBQAAAAAAAAAIQB7g7/BOwAAADsAAAAcAAAAdGlueXBhY2stMS4wLmRpc3QtaW5mby9XSEVFTFdoZWVsLVZlcnNpb246IDEuMApSb290LUlzLVB1cmVsaWI6IHRydWUKVGFnOiBweTMtbm9uZS1hbnkKUEsDBBQAAAAAAAAAIQAAAAAAAAAAAAAAAAAdAAAAdGlueXBhY2stMS4wLmRpc3QtaW5mby9SRUNPUkRQSwECFAAUAAAAAAAAACEAQ5/vQCUAAAAlAAAAFAAAAAAAAAAAAAAAgAEAAAAAdGlueXBhY2svX19pbml0X18ucHlQSwECFAAUAAAAAAAAACEASdwGnTIAAAAyAAAAHwAAAAAAAAAAAAAAgAFXAAAAdGlueXBhY2stMS4wLmRpc3QtaW5mby9NRVRBREFUQVBLAQIUABQAAAAAAAAAIQB7g7/BOwAAADsAAAAcAAAAAAAAAAAAAACAAcYAAAB0aW55cGFjay0xLjAuZGlzdC1pbmZvL1dIRUVMUEsBAhQAFAAAAAAAAAAhAAAAAAAAAAAAAAAAAB0AAAAAAAAAAAAAAIABOwEAAHRpbnlwYWNrLTEuMC5kaXN0LWluZm8vUkVDT1JEUEsFBgAAAAAEAAQAJAEAAHYBAAAAAA==';

const SCRIPTED = {
  js: {
    pre: "console.log('pre');",
    go: `const lines = form.subform('lines'); console.log('lines', lines.records.length, lines.currentRow);
await form.next(); console.log('row', form.currentRow, form.subform('lines').records.map(r => r.part).join());
await form.setQueryParameterValue('least', 25); console.log('param', form.queryParameterValue('least'));
await form.setValue('note', 'by script'); await form.save();
await app.sessionStorage.setItem('from', form.value('id')); console.log('stored', app.sessionStorage.getItem('from'));
const q = await app.query('SELECT count(*) AS n FROM lines'); console.log('query', q[0].n);
const r = project.getItemByName('Sales'); await r.setSource({ connection: 'shop', kind: 'query', sql: 'SELECT name FROM customers' });
console.log('report', (await r.toHtml()).includes('Bolt &amp; Co')); await r.showPrintDialog({ orientation: 'landscape' });
try { await app.runBash('true') } catch (e) { console.log(e.message) } console.log('os', !!(await app.sysInfo()).os);
await app.openForm('Child', { parameters: { who: form.value('id') } });`,
  },
  python: {
    pre: "print('pre')",
    go: `import statistics, helpers, tinypack
print('package', tinypack.hello())
lines = form.subform('lines'); print('lines', len(lines.records), lines.currentRow)
await form.next(); print('row', form.currentRow, ','.join(r['part'] for r in form.subform('lines').records))
await form.setQueryParameterValue('least', 25); print('param', form.queryParameterValue('least'))
await form.setValue('note', helpers.say('python')); await form.save()
await app.sessionStorage.setItem('from', form.value('id')); print('stored', app.sessionStorage.getItem('from'))
q = await app.query('SELECT count(*) AS n FROM lines'); print('query', q[0]['n'], statistics.mean([1, 3]))
r = project.getItemByName('Sales'); await r.setSource({'connection': 'shop', 'kind': 'query', 'sql': 'SELECT name FROM customers'})
print('report', 'Bolt &amp; Co' in await r.toHtml()); await r.showPrintDialog({'orientation': 'landscape'})
try:
    await app.runBash('true')
except Exception as e: print(str(e))
print('os', bool((await app.sysInfo())['os'])); form.control('go').text = 'Done'
await app.openForm('Child', {'parameters': {'who': form.value('id')}})`,
  },
};

async function scripted(language, ids) {
  const url = execFileSync(process.execPath, ['bin/dbwb.mjs', 'form', `Scripted ${language}`, `--url=${BASE}`, '--print-url', '--param=extra=a=b'], { cwd: ROOT, env, encoding: 'utf8' }).trim();
  check(`the command line finds the ${language} form`, url === `${BASE}/#form=${ids[language]}&extra=a%3Db`, url);
  const page = await newPage(language === 'python' ? BASE : url);
  if (language === 'python') {
    await page.evaluate(async (b64) => { const { addModule } = await import('/src/utils/pythonScript.js'); await addModule(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'tinypack-1.0-py3-none-any.whl')); }, WHEEL);
    await page.evaluate((u) => { location.hash = new URL(u).hash; }, url);
  }
  // Record what is printed instead of opening the system dialog.
  await page.evaluate(() => { const real = HTMLIFrameElement.prototype; Object.defineProperty(real, 'contentWindow', { configurable: true, get: ((g) => function () { const w = g.call(this); try { if (w && !this.sandbox.length) w.print = () => window.printed.push(w.document.documentElement.outerHTML); } catch { /* the sandbox */ } return w; })(Object.getOwnPropertyDescriptor(real, 'contentWindow').get) }); });
  const own = `[role="dialog"][aria-label="Scripted ${language}"]`;
  await page.locator(`${own} ::-p-aria([name="Script log"])`).click();
  await until(async () => await page.$eval(`${own} [data-control="note"] :is(input,textarea)`, (e) => e.value) !== '', 40000);
  await page.locator(`${own} [data-control="go"] button`).click();
  await until(() => page.$('[role="dialog"][aria-label="Child"]'), 20000);
  const said = await log(page);
  const want = ['pre', 'lines 2 0', 'param 25', 'stored', 'query 3', 'report', 'Programs can be started only from the desktop app.', 'os'];
  check(`${language}: records, parameters, storage, queries, reports, system details`, want.every((w) => said.some((s) => s.startsWith(w) || s.includes(w))) && said.some((s) => /report true/i.test(s)) && said.some((s) => /os true/i.test(s)) && said.includes('row 1 gear') && (language === 'js' || said.includes('package from a package')), said);
  const printed = await page.evaluate(() => window.printed);
  check(`${language}: the report is printed, landscape`, printed.length === 1 && /landscape/.test(printed[0]) && /Acme/.test(printed[0]), printed.map((p) => p.slice(0, 200)));
  const child = await until(() => page.$eval('[role="dialog"][aria-label="Child"]', (e) => /1 of 1/.test(e.textContent) && e.textContent));
  check(`${language}: another form opens with a value passed to it`, !!child, child);
  await shot(page, `scripted-${language}`);
  check(`${language}: no page error`, !page.errors.length, page.errors);
}

async function controls(ids) {
  const page = await newPage(`${BASE}/#form=${ids.controls}`);
  await until(async () => await value(page, 'customer') === 'Acme');
  const text = await page.$eval('[role="dialog"]', (d) => d.innerText);
  check('every kind of control is drawn', (await page.$$('[data-control]')).length === 18 && await value(page, 'customer') === 'Acme' && /Part no\./.test(text), [(await page.$$('[data-control]')).length, text]);
  await click(page, 'Last record, Controls');
  await until(async () => await value(page, 'id') === '3');
  const rich = await page.$eval('[data-control="rich"] [role="textbox"]', (e) => e.innerHTML);
  check('rich text keeps formatting and loses everything else', rich === '<b>third</b>' && await page.evaluate(() => window.hacked) === undefined, rich);
  await page.select('[data-control="customer"] select', '1');
  const [picker] = await Promise.all([page.waitForFileChooser(), page.locator('[data-control="picture"] button').click()]);
  await picker.accept([join(ROOT, 'public', 'favicon.svg')]);
  check('a picture is chosen and shown', !!(await until(() => page.$eval('[data-control="picture"] img', (i) => i.naturalWidth > 0))), null);
  await page.locator('[data-control="line"] input').click();
  await page.keyboard.press('Enter');
  await click(page, 'Script log');
  check('Enter in a line edit runs its script', !!(await until(async () => (await log(page)).includes('enter'))), await log(page));
  await page.locator('[data-control="save"] button').click();
  await until(() => one('SELECT customer_id AS c FROM orders WHERE id=3').c === 2);
  check('the chosen item is saved as its value', one('SELECT customer_id AS c FROM orders WHERE id=3').c === 2, one('SELECT * FROM orders WHERE id=3'));
  await click(page, 'Filter records');
  await page.select('::-p-aria([name="Filter column"])', 'customer_id');
  await fill(page, 'Filter value', '2');
  await click(page, 'Add filter');
  check('a filter narrows the records and runs its script', !!(await until(async () => (await log(page)).includes('filter customer_id'))) && /of 2/.test(await page.$eval('[role="toolbar"][aria-label="Records of Controls"]', (e) => e.textContent)), await log(page));
  await shot(page, 'controls');

  const view = await newPage(`${BASE}/#form=${ids.view}`);
  await until(async () => await value(view, 'note') === 'first');
  await view.locator('[data-control="note"] input').fill('through the view');
  await click(view, 'Save');
  await until(() => one('SELECT note FROM orders WHERE id=1').note === 'through the view');
  check('records of a view are edited', one('SELECT note FROM orders WHERE id=1').note === 'through the view' && await until(() => view.$('::-p-aria([name="New"])')), one('SELECT * FROM orders WHERE id=1'));
  check('no page error in either', !page.errors.length && !view.errors.length, [page.errors, view.errors]);
}

try {
  await vite.listen();
  await until(async () => (await fetch(`http://127.0.0.1:${API}/api/health`)).ok, 20000);
  await call('/connections', { name: 'shop', type: 'sqlite', filepath: join(dir, 'shop.db') });
  const { project } = await call('/projects', { name: 'Shared' });
  const put = async (kind, name, payload) => (await call(`/projects/${project.id}/items`, { kind, name, payload })).item.id;
  const save = (def) => put('form', def.title, { text: JSON.stringify(form(def)) });
  const line = (field, x, y, more) => ({ type: 'lineedit', name: field, field, x, y, ...more });
  const report = { version: 1, title: 'Sales', page: { size: 'A4', orientation: 'portrait', margin: 10 }, parts: [{ id: 'd', kind: 'detail', height: 24, controls: [{ id: 'n', type: 'field', field: 'name', x: 0, y: 0, w: 200, h: 20 }] }], parameters: [] };
  await put('report', 'Sales', { text: JSON.stringify(report) });
  await put('script', 'helpers', { language: 'python', code: "def say(who): return 'by ' + who" });
  await save({ title: 'Child', source: { ...src, kind: 'query', sql: 'SELECT * FROM jobs WHERE id = :who', keyColumns: [], table: '' }, parameters: [{ name: 'who', type: 'number', value: 0 }], controls: [line('note', 10, 10)] });
  const ids = {};
  for (const [language, s] of Object.entries(SCRIPTED)) {
    ids[language] = await save({ title: `Scripted ${language}`, language, source: { ...src, table: 'jobs' }, parameters: [{ name: 'least', type: 'number', value: 0 }], events: { preCreate: s.pre }, controls: [
      line('note', 10, 10), { type: 'button', name: 'go', label: 'Go', x: 240, y: 10, script: s.go },
      { type: 'tableview', name: 'lines', x: 10, y: 60, source: { kind: 'table', table: 'lines', keyColumns: ['id'] }, fieldMap: [{ to: 'order_id', from: 'id' }] }] });
  }
  ids.controls = await save({ title: 'Controls', width: 900, events: { filterAdded: "console.log('filter', event.col)" }, enums: [{ name: 'Size', items: [{ name: 'Small', value: 1 }] }], controls: [
    line('id', 10, 10, { readOnly: true, mode: 'number' }), { type: 'label', name: 'l', label: 'Customer', x: 10, y: 50 }, { type: 'combobox', name: 'customer', field: 'customer_id', listSql: 'SELECT id, name FROM customers', x: 140, y: 50 },
    { type: 'listview', name: 'sizes', enumName: 'Size', x: 10, y: 90, h: 60 }, { type: 'spinbox', name: 'total', field: 'total', x: 230, y: 90 }, { type: 'checkbox', name: 'paid', field: 'paid', label: 'Paid', x: 370, y: 90 },
    { type: 'textedit', name: 'rich', field: 'note', acceptRichText: true, x: 10, y: 160 }, { type: 'imagefield', name: 'picture', x: 290, y: 130 },
    { id: 'box', type: 'hbox', name: 'buttons', x: 10, y: 270 }, { type: 'button', name: 'save', label: 'Save it', action: 'save', parent: 'box' }, { type: 'toolbutton', name: 'star', label: '★', parent: 'box' },
    { id: 'col', type: 'vbox', name: 'column', x: 480, y: 10, h: 80 }, line('line', 0, 0, { field: '', parent: 'col', pressScript: "console.log('enter')" }), { id: 'g', type: 'grid', name: 'cells', x: 480, y: 100, h: 60 }, { type: 'label', name: 'in_grid', label: 'In a grid', parent: 'g' },
    { type: 'tableview', name: 'parts', source: { kind: 'table', table: 'lines' }, fieldMap: [{ to: 'order_id', from: 'id' }], columns: [{ field: 'part', title: 'Part no.' }], x: 460, y: 170, h: 100 },
    { type: 'subform', name: 'who', label: 'Customer record', source: { kind: 'table', table: 'customers', keyColumns: ['id'] }, fieldMap: [{ to: 'id', from: 'customer_id' }], controls: [{ type: 'lineedit', name: 'name', field: 'name', x: 10, y: 10 }], x: 460, y: 290, h: 130 },
  ].map((c) => ({ ...c })) });
  ids.view = await save({ title: 'View', source: { ...src, kind: 'view', table: 'order_view' }, controls: [line('customer', 10, 10, { readOnly: true }), line('note', 10, 50)] });
  browser = await puppeteer.launch({ headless: true });
  // The two scripted forms change the same record, so they take turns.
  const results = await Promise.allSettled([designByHand(), (async () => { for (const [l, want] of [['js', 'by script'], ['python', 'by python']]) { await scripted(l, ids); const n = one('SELECT note FROM jobs WHERE id=1').note; check(`${l}: the change is in the database`, n === want, n); } })(), controls(ids)]);
  for (const r of results) if (r.status === 'rejected') check('finished', false, `${r.reason.message} ${r.reason.stack.match(/verify-forms\.mjs:\d+/g)}`);
  if (failed && shots) await Promise.all(pages.map((p, i) => shot(p, `end-${i}`)));
} finally {
  browser?.process()?.kill();
  await vite.close();
  const gone = new Promise((r) => server.once('exit', r)); server.kill(); await gone;
  shop.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(failed ? `\n${failed} failed` : '\nFORMS OK');
process.exit(failed ? 1 : 0);
