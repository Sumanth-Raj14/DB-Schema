import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker as NodeWorker } from 'node:worker_threads';
import { createForm, addControl, parseForm, serializeForm, normalizeForm, placeIn, removeControls, duplicateControls, formForTable, CONTROL_TYPES, LIMITS } from '../src/utils/formModel.js';
import { FormController, cleanPrint, sessionValues, readInput } from '../src/utils/formController.js';
import { ScriptSession } from '../src/utils/formScript.js';

// A real second thread with a browser worker's face; see test/reportScripts.test.mjs.
const BOOT = `
const { parentPort, workerData } = require('node:worker_threads');
globalThis.self = globalThis; globalThis.addEventListener = () => {};
globalThis.postMessage = (m) => parentPort.postMessage(m);
parentPort.on('message', (m) => self.onmessage?.({ data: m }));
try { require('node:vm').runInThisContext(workerData, { filename: 'worker.js' }); } catch (e) {
  parentPort.postMessage({ __workerError: true, message: e.message, lineno: Number(/worker\\.js:(\\d+)/.exec(String(e.stack))?.[1]) });
}`;
function spawn(source) {
  const thread = new NodeWorker(BOOT, { eval: true, workerData: source });
  const w = { postMessage: (m) => thread.postMessage(m), terminate: () => thread.terminate() };
  thread.on('message', (data) => (data?.__workerError ? w.onerror?.(data) : w.onmessage?.({ data })));
  return w;
}

/** Two related tables behind the same calls the server answers. */
function fakeApi() {
  const db = {
    orders: Array.from({ length: 5 }, (_, i) => ({ id: i + 1, customer: `C${5 - i}`, total: (i + 1) * 10 })),
    lines: [{ id: 1, order_id: 1, part: 'bolt' }, { id: 2, order_id: 1, part: 'nut' }, { id: 3, order_id: 2, part: 'gear' }],
  };
  const log = [];
  const hit = (row, f) => (f.op === 'is null' ? row[f.col] == null : f.op === '=' ? String(row[f.col]) === String(f.value) : f.op === '>' ? row[f.col] > f.value : true);
  const find = (o) => db[o.table].find((r) => Object.entries(o.pk).every(([k, v]) => r[k] === v));
  return {
    db, log,
    fetchRows: async (_id, o) => {
      log.push(['rows', o]);
      if (!db[o.table]) return { success: false, error: `no such table: ${o.table}` };
      let rows = db[o.table].filter((r) => o.filters.every((f) => hit(r, f)));
      if (o.orderBy) rows = rows.slice().sort((a, b) => (a[o.orderBy] < b[o.orderBy] ? -1 : 1) * (o.orderDir === 'desc' ? -1 : 1));
      return { success: true, rows: rows.slice(o.page * o.pageSize, (o.page + 1) * o.pageSize).map((r) => ({ ...r })), fields: Object.keys(db[o.table][0] || {}), total: rows.length };
    },
    updateRow: async (_id, o) => { log.push(['update', o]); const r = find(o); if (r) Object.assign(r, o.changes); return { success: true, affected: r ? 1 : 0 }; },
    insertRow: async (_id, o) => { log.push(['insert', o]); db[o.table].push({ id: db[o.table].length + 1, ...o.values }); return { success: true, affected: 1 }; },
    deleteRow: async (_id, o) => { log.push(['delete', o]); const r = find(o); db[o.table] = db[o.table].filter((x) => x !== r); return { success: true, affected: r ? 1 : 0 }; },
    executeQuery: async (_id, sql, o) => {
      log.push(['query', sql, o.params]);
      if (/from customers/i.test(sql)) return { success: true, rows: [{ code: 'C1', name: 'Acme' }, { code: 'C2', name: 'Bolt & Co' }] };
      return { success: true, rows: db.orders.filter((r) => r.total >= (o.params[0] ?? 0)).map((r) => ({ ...r })), fields: ['id', 'customer', 'total'] };
    },
  };
}
const opened = [];
test.afterEach(() => { for (const c of opened.splice(0)) c.scripts.stop(); });
const connections = [{ id: 7, name: 'shop', type: 'sqlite' }];
const source = { connection: 'shop', kind: 'table', table: 'orders', keyColumns: ['id'] };

async function open(def, { env = {}, project = null, parameters, api = fakeApi() } = {}) {
  const c = new FormController({ def: normalizeForm({ title: 'Orders', source, ...def }), api, connections, project, parameters, env, makeScripts: (o) => new ScriptSession({ ...o, spawn, startMs: 30000, stallMs: def.stallMs || 30000 }) });
  opened.push(c);
  await c.start();
  return { c, api, errors: () => c.logs.filter((l) => l.level === 'error').map((l) => l.text), said: () => c.logs.filter((l) => l.level === 'info').map((l) => l.text) };
}
const button = (name, script, more) => ({ type: 'button', name, script, ...more });
const click = (c, name) => c.click(c.root, c.root.def.controls.find((x) => x.name === name));

// ── B49: the form document ──────────────────────────────────────────────

test('B49 a form file round-trips, and a hostile one is cut down to what is known', () => {
  let def = createForm('Orders');
  for (const type of Object.keys(CONTROL_TYPES)) def = addControl(def, type, { field: 'customer' }).def;
  assert.deepEqual(parseForm(serializeForm(def)).def, normalizeForm(def));
  const bad = parseForm({ format: 'dbwb-form', version: 1, evil: 1, controls: [
    { type: '<script>', id: '"><img>', name: 'a b', parent: 'a', x: 'far' }, { id: 'a', type: 'hbox', parent: 'b' }, { id: 'b', type: 'vbox', parent: 'a' },
    { id: 'a', type: 'label' }, null, 5,
  ], events: { open: 'x', nope: 'y' } }).def;
  assert.equal('evil' in bad, false);
  assert.equal('nope' in bad.events, false);
  assert.equal(bad.controls.length, 4);
  assert.equal(new Set(bad.controls.map((c) => c.id)).size, 4);
  assert.equal(new Set(bad.controls.map((c) => c.name)).size, 4);
  assert.ok(bad.controls.every((c) => /^[\w-]+$/.test(c.id)));
  // A layout inside itself would never finish drawing.
  assert.ok(bad.controls.some((c) => c.id === 'a' && c.parent === '') || bad.controls.some((c) => c.id === 'b' && c.parent === ''));
  assert.equal(parseForm('{').ok, false);
  assert.match(parseForm({ format: 'dbwb-form', version: 99 }).error, /newer version/);
  let deep = { type: 'subform', controls: [] };
  for (let i = 0; i < 10; i += 1) deep = { type: 'subform', controls: [deep] };
  let n = 0;
  for (let c = normalizeForm({ controls: [deep] }).controls[0]; c; c = c.controls[0]) n += 1;
  assert.ok(n <= LIMITS.depth + 1);
});

test('B49 layouts: a control goes in, out, never into itself; copies and removals keep the rest', () => {
  let { def, id: box } = addControl(createForm(), 'hbox');
  let r = addControl(def, 'lineedit', { field: 'customer' });
  def = placeIn(r.def, r.id, box);
  assert.equal(def.controls.find((c) => c.id === r.id).parent, box);
  assert.equal(placeIn(def, box, box), def);
  const copy = duplicateControls(def, new Set([box, r.id]));
  const [b2, l2] = copy.def.controls.filter((c) => copy.ids.has(c.id));
  assert.equal(l2.parent, b2.id);
  assert.equal(l2.name, 'customer_2');
  assert.equal(removeControls(def, new Set([box])).controls[0].parent, '');
});

test('B49 a table gets a working form: a fitting control per column, tied to its key', () => {
  const def = formForTable({ name: 'orders', kind: 'table', columns: [{ name: 'id', type: 'INTEGER' }, { name: 'paid', type: 'boolean' }, { name: 'due date', type: 'date' }, { name: 'notes', type: 'json' }] }, source);
  const of = (f) => def.controls.find((c) => c.field === f);
  assert.deepEqual([of('id').mode, of('paid').type, of('due date').mode, of('notes').type], ['number', 'checkbox', 'date', 'textedit']);
  assert.deepEqual(def.source.keyColumns, ['id']);
  assert.ok(def.controls.some((c) => c.action === 'save'));
});

// ── B51: records ────────────────────────────────────────────────────────

test('B51 move, change, save, add and delete records', async () => {
  const { c, api } = await open({ controls: [{ type: 'lineedit', name: 'customer', field: 'customer', required: true }, { type: 'spinbox', name: 'total', field: 'total' }], source: { ...source, pageSize: 2, orderBy: 'id' } });
  const s = c.root;
  await c.act(s, 'last');
  assert.deepEqual([s.position, s.record.id, s.offset], [4, 5, 4]);
  await c.act(s, 'previous');
  const field = s.def.controls[0];
  await c.input(s, field, 'New name');
  assert.equal(await s.go(0), false);                       // changes are not thrown away by moving
  assert.equal(await c.act(s, 'save'), true);
  assert.deepEqual(api.log.filter((l) => l[0] === 'update').map((l) => [l[1].pk, l[1].changes]), [[{ id: 4 }, { customer: 'New name' }]]);
  assert.equal(s.record.id, 4);
  await c.act(s, 'new');
  assert.equal(await c.act(s, 'save'), false);              // a new record needs its required fields too
  await c.input(s, field, 'Added');
  assert.equal(await c.act(s, 'save'), true);
  assert.deepEqual(api.log.filter((l) => l[0] === 'insert').map((l) => l[1].values), [{ customer: 'Added' }]);
});

test('B51 required fields, a missing key and a row that has gone all stop a save, and say why', async () => {
  const { c, api } = await open({ controls: [{ type: 'lineedit', name: 'customer', field: 'customer', required: true }] });
  const s = c.root;
  await c.input(s, s.def.controls[0], '');
  assert.equal(await c.act(s, 'save'), false);
  assert.match(s.error, /Fill in: customer/);
  await c.input(s, s.def.controls[0], 'x');
  api.db.orders.shift();
  assert.equal(await c.act(s, 'save'), false);
  assert.match(s.error, /changed or deleted by someone else/);
  assert.equal(s.value('customer'), 'x');                   // what was typed is kept
  const q = await open({ source: { connection: 'shop', kind: 'query', sql: 'SELECT * FROM orders' } });
  q.c.root.setValue('customer', 'y');
  assert.equal(await q.c.root.save(), false);
  assert.match(q.c.root.error, /shows a query/);
});

test('B51 deleting asks first', async () => {
  let answer = false;
  const { c, api } = await open({}, { env: { confirm: async () => answer } });
  await c.act(c.root, 'delete');
  assert.equal(api.db.orders.length, 5);
  answer = true;
  await c.act(c.root, 'delete');
  assert.equal(api.db.orders.length, 4);
});

test('B51 a query with parameters is bound, never spliced, and re-run when one changes', async () => {
  const { c, api } = await open({ source: { connection: 'shop', kind: 'query', sql: 'SELECT * FROM orders WHERE total >= :least' }, parameters: [{ name: 'least', type: 'number', value: '30' }] });
  assert.deepEqual(api.log.at(-1), ['query', 'SELECT * FROM orders WHERE total >= ?', [30]]);
  assert.equal(c.root.total, 3);
  await c.root.setParameter('least', '50');
  assert.equal(c.root.total, 1);
  await c.root.setSort('customer', 'desc');
  await c.root.addFilter({ col: 'customer', op: 'like', value: 'c_' });
  assert.equal(c.root.rows.length, 1);
  const m = await open({ source: { connection: 'shop', kind: 'query', sql: 'SELECT :nope' } });
  assert.match(m.c.root.error, /needs a value for :nope/);
});

test('B51 a subform follows its parent by field and by parameter, and a new child belongs to it', async () => {
  const { c, api } = await open({ controls: [
    { type: 'subform', name: 'lines', source: { kind: 'table', table: 'lines', keyColumns: ['id'] }, fieldMap: [{ to: 'order_id', from: 'id' }], controls: [{ type: 'lineedit', name: 'part', field: 'part' }] },
    { type: 'tableview', name: 'similar', source: { kind: 'query', sql: 'SELECT * FROM orders WHERE total >= :t' }, parameterMap: [{ to: 't', from: 'total' }] },
  ] });
  const [lines, similar] = [c.root.subs.get('lines'), c.root.subs.get('similar')];
  assert.deepEqual([lines.total, similar.total], [2, 5]);
  await c.act(c.root, 'next');
  assert.deepEqual([lines.rows.map((r) => r.part), similar.total], [['gear'], 4]);
  lines.startNew();
  lines.setValue('part', 'cog');
  assert.equal(await lines.save(), true);
  assert.deepEqual(api.db.lines.at(-1), { id: 4, order_id: 2, part: 'cog' });
  c.root.startNew();                                        // an unsaved parent has no children
  await lines.load();
  assert.equal(lines.total, 0);
});

test('B51 lists fill from an enum, fixed items or a query', async () => {
  const { c } = await open({ enums: [{ name: 'Size', items: [{ name: 'Small', value: 1 }] }], controls: [
    { type: 'combobox', name: 'a', enumName: 'Size' }, { type: 'combobox', name: 'b', items: [{ value: 2, label: 'Two' }] }, { type: 'listview', name: 'c', listSql: 'SELECT code, name FROM customers' },
  ] });
  const get = (i) => c.choices(c.root, c.root.def.controls[i]);
  assert.deepEqual([await get(0), await get(1), await get(2)], [[{ value: 1, label: 'Small' }], [{ value: 2, label: 'Two' }], [{ value: 'C1', label: 'Acme' }, { value: 'C2', label: 'Bolt & Co' }]]);
});

test('B51 a view whose trigger does the work is not reported as unsaved', async () => {
  const api = fakeApi();
  api.updateRow = async () => ({ success: true, affected: 0 });
  const { c } = await open({ source: { ...source, kind: 'view' } }, { api });
  c.root.setValue('customer', 'x');
  assert.equal(await c.root.save(), true);
});

test('what a widget gives back keeps the type of the column', () => {
  assert.equal(readInput({ type: 'checkbox' }, true, 0), 1);
  assert.equal(readInput({ type: 'checkbox' }, false, true), false);
  assert.equal(readInput({ type: 'lineedit', mode: 'number' }, '12'), 12);
  assert.equal(readInput({ type: 'lineedit', mode: 'text' }, '012'), '012');
  assert.equal(readInput({ type: 'spinbox' }, ''), null);
});

// ── B52: scripts ────────────────────────────────────────────────────────

test('B52 scripts move and change records, filter, sort and reload', async () => {
  const { c, api, errors, said } = await open({ controls: [
    button('go', `await form.next(); console.log(form.currentRow, form.value('customer'), form.records.length);
      await form.setValue('customer', 'Edited'); await form.save(); console.log(form.record.customer, form.isChanged);`),
    button('narrow', `await form.addFilter({ col: 'total', op: '>', value: 20 }); console.log(form.total);
      await form.setSort('total', 'desc'); console.log(form.record.total); await form.clearFilters(); console.log(form.total);
      form.currentColumn = 'total'; form.records = [{ a: 1 }]; await form.addFilter('a', '=', 2); `),
    button('loop', `for (let i = 0; i < 3; i++) await app.processEvents(); form.currentColumn = 'total'; await form.next(); console.log('column', form.currentColumn);`),
    { type: 'tableview', name: 'lines', source: { kind: 'table', table: 'lines' }, fieldMap: [{ to: 'order_id', from: 'id' }], script: "console.log('row', control.name, form.subform('lines').currentRow)" },
  ], events: { filterAdded: "console.log('added', event.col)", filterRemoved: "console.log('removed', event.col)", preCreate: "console.log('pre', form.records.length)", open: "console.log('open', form.records.length)" } });
  assert.deepEqual(said().filter((t) => /pre|open/.test(t)), ['pre 0', 'open 5']);
  await click(c, 'go');
  await click(c, 'narrow');
  assert.deepEqual(errors(), []);
  const text = said().join('|');
  for (const want of ['1 C4 5', 'Edited false', 'added total', '3', '50', 'removed total', '5', 'row lines 0']) assert.ok(text.includes(want), `${want} in ${text}`);
  assert.equal(api.db.orders[1].customer, 'Edited');
  await click(c, 'loop');
  assert.ok(said().includes('column total'), said().join('|'));
  await c.close();
});

test('B52 a script can stop a save, change controls, and share values between forms', async () => {
  sessionValues.clear();
  const { c, errors } = await open({ language: 'js', globals: [{ name: 'limit', value: 9 }], enums: [{ name: 'S', items: [{ name: 'On', value: 1 }] }],
    modules: [{ name: 'util', code: 'exports.twice = (n) => n * 2;' }],
    events: { beforeSave: "if (form.value('customer') === 'bad') return false; await form.setValue('total', 77);" },
    controls: [{ type: 'lineedit', name: 'note' }, { type: 'combobox', name: 'pick' }, button('b', `
      const u = await app.importScript('util');
      form.control('note').value = u.twice(form.globals.limit); form.control('pick').items = ['x', { value: 2, label: 'Two' }];
      form.control('b').enabled = false; form.control('b').text = 'Done ' + form.enums.S.On; await app.sessionStorage.setItem('k', { a: 1 });
      if (app.sessionStorage.getItem('k').a !== 1 || form.control('note').value !== 18) throw new Error('not seen at once');`)] });
  await click(c, 'b');
  assert.deepEqual(errors(), []);
  const view = (i) => c.view(c.root, c.root.def.controls[i]);
  assert.deepEqual([view(0).value, view(1).items[1].label, view(2).enabled, view(2).text, sessionValues.get('k')], [18, 'Two', false, 'Done 1', { a: 1 }]);
  c.root.setValue('customer', 'bad');
  assert.equal(await c.root.save(), false);
  c.root.setValue('customer', 'good');
  assert.equal(await c.root.save(), true);
  assert.deepEqual([c.root.record.customer, c.root.record.total], ['good', 77]);
  await c.close();
});

test('B52 errors name the script and line, reach the error event, and are logged', async () => {
  const { c, errors, said } = await open({ controls: [button('bad', '\n\nnull.x;')], events: { error: "console.log('caught', event.control)" } });
  await click(c, 'bad');
  assert.match(errors()[0], /^bad, line 3: TypeError/);
  assert.deepEqual(said(), ['caught bad']);
  await c.close();
  const s = await open({ controls: [button('ok', '1'), button('typo', 'let a = ;')] });
  assert.match(s.errors()[0], /^typo, line 1: /);
  assert.equal(s.c.root.total, 5);                          // the form still opens
});

test('B52 a script that never pauses is stopped; one that waits is not', async () => {
  const { c, errors, said } = await open({ stallMs: 600, controls: [button('wait', 'await app.sleep(1500); console.log("waited")'), button('spin', 'while (true) {}')], events: { recordChange: 'await form.reload()' } });
  await click(c, 'wait');
  assert.deepEqual([said(), errors()], [['waited'], []]);   // and reload inside recordChange did not loop
  await click(c, 'spin');
  assert.match(errors()[0], /without a pause/);
});

test('B52 scripts cannot reach the network or a call that is not theirs', async () => {
  const { c, said } = await open({ controls: [button('b', "console.log(typeof fetch, typeof importScripts, typeof Worker); try { eval('1') } catch (e) {} ")] });
  await click(c, 'b');
  assert.deepEqual(said(), ['undefined undefined undefined']);
  for (const m of ['env.close', 'form.constructor', '__proto__.x', 'form']) await assert.rejects(c.call(m, []), /cannot call/);
  await c.close();
});

// ── B54, B55: reports, printing, programs ───────────────────────────────

const project = { name: 'P', items: [
  { id: 'r', kind: 'report', name: 'Sales', payload: { text: '{"title":"Sales","parameters":[{"name":"p","default":1}]}' } },
  { id: 'f', kind: 'form', name: 'Other', payload: { text: serializeForm(normalizeForm({ title: 'Other', source })) } },
] };

test('B54 a script makes a report with its own data, and print options are only ones a page can have', async () => {
  const got = [];
  const env = { renderReport: async (o) => { got.push(o); return { html: '<p>', title: 'Sales' }; }, printHtml: (html, o, title) => got.push([html, o, title]), openForm: (o) => got.push(o) };
  const { c, errors } = await open({ controls: [button('b', `
    const r = project.getItemByName('Sales'); await r.setSource({ connection: 'shop', kind: 'query', sql: 'SELECT 1' }); await r.setParameter('p', 5); await r.setRecords(form.records);
    app.printSettings = { orientation: 'landscape', margin: 5 }; await r.showPrintDialog({ pageSize: 'Letter' });
    const f = project.getItemByName('Other'); await f.setSource({ table: 'lines' }); await f.open({ parameters: { a: 1 }, modal: true });
    if (project.getItemByName('none') !== null) throw new Error('found nothing');`)] }, { env, project });
  await click(c, 'b');
  assert.deepEqual(errors(), []);
  assert.deepEqual([got[0].source.sql, got[0].parameters, got[0].rows.length], ['SELECT 1', { p: 5 }, 5]);
  assert.deepEqual(got[1][1], { pageSize: 'Letter', orientation: 'landscape', margin: 5, printer: '' });
  assert.deepEqual([got[2].def.source.table, got[2].def.source.connection, got[2].parameters, got[2].modal], ['lines', 'shop', { a: 1 }, true]);
  await c.close();
  assert.deepEqual(cleanPrint({ pageSize: 'A4} body{', orientation: 5, margin: 'x' }), { pageSize: 'A4', orientation: 'portrait', margin: 12, printer: '' });
});

test('B55 a program runs only in the desktop app, reports its output, and ends with the form', async () => {
  const web = await open({ controls: [button('b', "await app.run('bash', ['-c', 'true'])")] });
  await click(web.c, 'b');
  assert.match(web.errors()[0], /only from the desktop app/);
  const killed = [];
  const desktop = { start: async (o, on) => { on('p1', 'output', `${o.program} ${o.args.join(' ')}`); if (o.program === 'node') setTimeout(() => on('p1', 'finished', { code: 0 }), 5); return { ok: true, id: 'p1' }; }, kill: (id) => killed.push(id) };
  const { c, errors, said } = await open({ controls: [button('b', "const p = await app.startProcess('node', ['-v']); p.on('output', (t) => console.log(t)); console.log((await p.waitForFinished()).code)"), button('s', "await app.startProcess('ping', ['x'])")] }, { env: { desktop } });
  await click(c, 'b');
  assert.deepEqual([said(), errors()], [['node -v', '0'], []]);
  await click(c, 's');
  await c.close();
  assert.deepEqual(killed, ['p1']);
});

test('B55 the program runner asks with the exact command, runs without a shell, and streams both ways', async () => {
  const { createProcessHost, showCommand } = await import('../electron/processes.js');
  assert.equal(showCommand('node', ['-e', 'a b', '\u202e\n']), 'node -e "a b" "\\u202e\\n"');
  const asked = [];
  let answer = { allow: false };
  const host = createProcessHost({ ask: async (q) => { asked.push(q); return answer; } });
  const seen = [];
  let end;
  const finished = () => new Promise((r) => { end = r; });
  const sender = { id: 1, isDestroyed: () => false, send: (_c, m) => { seen.push([m.event, m.data]); if (m.event === 'finished') end?.(m.data); } };
  const node = process.execPath;
  const echo = { program: node, args: ['-e', "process.stdin.on('data', (d) => { process.stdout.write('got ' + d); process.stderr.write('warn'); process.exitCode = 3; })"], form: 'F' };
  assert.match((await host.start(sender, { ...echo, id: 'a' })).error, /did not allow/);
  assert.deepEqual([seen, asked[0].form, asked[0].command.includes('process.stdin')], [[], 'F', true]);
  answer = { allow: true, remember: true };
  let done = finished();
  assert.equal((await host.start(sender, { ...echo, id: 'b' })).ok, true);
  host.write({ ...sender, id: 2 }, 'b', 'from another window');
  host.write(sender, 'b', 'hello');
  host.closeInput(sender, 'b');
  assert.equal((await done).code, 3);
  const text = (e) => seen.filter((s) => s[0] === e).map((s) => s[1]).join('');
  assert.deepEqual([text('output'), text('error')], ['got hello', 'warn']);
  // Agreed once for this exact command; anything else is asked about again.
  answer = { allow: false };
  done = finished();
  assert.equal((await host.start(sender, { ...echo, id: 'c' })).ok, true);
  host.kill(sender, 'c');
  await done;
  assert.equal((await host.start(sender, { ...echo, args: ['-e', '1'], id: 'd' })).ok, false);
  answer = { allow: true };
  assert.match((await host.start(sender, { id: 'e', program: 'no-such-program-here' })).error, /not found on this computer/);
  // A shell would run the second command.
  done = finished();
  seen.length = 0;
  await host.start(sender, { id: 'f', program: node, args: ['-p', 'process.argv[1]', '& echo injected'] });
  await done;
  assert.equal(text('output').trim(), '& echo injected');
  for (const bad of [null, {}, { id: 'x', program: '' }, { id: 'x', program: 'a', args: [1] }, { id: 'x', program: 'a', args: ['y'.repeat(5000)] }]) assert.equal((await host.start(sender, bad)).ok, false);
});

// ── B53: where forms are kept, and how they are opened ──────────────────

test('B53 shared projects: stored on the server, a newer version is not overwritten, credentials are not kept', async (t) => {
  const { startServer } = await import('./helpers/gateServer.mjs');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'plc-projects-'));
  const s = await startServer({ port: 3231, appDb: join(dir, 'app.db') });
  t.after(async () => { const gone = new Promise((r) => s.proc.once('exit', r)); s.stop(); await gone; rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const { project } = (await s.call('POST', '/projects', { name: ' Shop ' })).json;
  assert.equal(project.name, 'Shop');
  assert.equal((await s.call('POST', '/projects', { name: 'Shop' })).status, 409);
  assert.equal((await s.call('POST', '/projects', {})).status, 400);
  const items = `/projects/${project.id}/items`;
  const text = serializeForm(createForm('Orders'));
  const { item } = (await s.call('POST', items, { kind: 'form', name: 'Orders', payload: { text, password: 'x' } })).json;
  assert.deepEqual([item.version, item.payload], [1, { text }]);
  assert.equal((await s.call('POST', items, { kind: 'form', name: 'Orders', payload: {} })).status, 409);
  assert.equal((await s.call('POST', items, { kind: 'program', name: 'x', payload: {} })).status, 400);
  assert.equal((await s.call('POST', '/projects/99/items', { kind: 'form', name: 'x' })).status, 404);
  assert.equal((await s.call('PUT', `${items}/${item.id}`, { name: 'Orders 2', payload: { text }, version: 1 })).json.item.version, 2);
  assert.equal((await s.call('PUT', `${items}/${item.id}`, { name: 'Old', payload: { text }, version: 1 })).json.code, 'CHANGED');
  const [stored] = (await s.call('GET', '/projects')).json.projects;
  assert.deepEqual([stored.items.length, stored.items[0].name, parseForm(stored.items[0].payload.text).ok], [1, 'Orders 2', true]);
  await s.call('DELETE', `/projects/${project.id}`);
  assert.deepEqual((await s.call('GET', '/projects')).json.projects, []);
});

test('B53 a form survives a local project, its export and its import', async () => {
  const P = await import('../src/utils/projects.js');
  const data = {};
  const store = { getItem: (k) => data[k] ?? null, setItem: (k, v) => { data[k] = v; } };
  const p = P.createProject(store, 'Mine');
  const text = serializeForm(formForTable({ name: 't', kind: 'table', columns: [{ name: 'id', type: 'int' }] }, source));
  const id = P.addItem(store, p.id, { kind: 'form', name: 'T', payload: { text } }).items[0].id;
  assert.equal(P.updateItem(store, p.id, id, { name: 'T2', kind: 'query' }).items[0].kind, 'form');
  const { project: back } = P.importProject(store, P.exportProject(P.getProject(store, p.id)));
  assert.deepEqual([back.items[0].name, back.items[0].payload.text], ['T2', text]);
  store.setItem = () => { throw new Error('full'); };
  assert.equal(P.addItem(store, p.id, { kind: 'form', name: 'X' }), null);
});

test('B53 the address of a form carries its parameters', async () => {
  const { readFormHash } = await import('../src/utils/formHost.js');
  assert.deepEqual(readFormHash('#form=12&who=a%3Db&n=1'), { id: '12', parameters: { who: 'a=b', n: '1' } });
  for (const h of ['', '#schema=abc', '#form=x', '#form=1;2']) assert.equal(readFormHash(h), null);
});

test('B52 completion offers members, names of other forms and this form\'s own controls', async () => {
  const { completeForm, TEMPLATES } = await import('../src/utils/formTemplates.js');
  const names = { forms: ['Other'], scripts: ['util'], controls: ['save'], fields: ['total'] };
  const at = (line) => completeForm(line, names);
  assert.ok(at('x = form.setS').options.includes('setSort'));
  assert.deepEqual([at("app.openForm('Ot"), at("app.importScript('").options, at('import u').options, at("form.control('").options, at("form.value('t").options], [{ from: 14, options: ['Other'] }, ['util'], ['util'], ['save'], ['total']]);
  for (const t of TEMPLATES) assert.ok(t.js && t.python, t.name);
  for (const w of ['openForm', 'importScript', 'setSort']) assert.ok(TEMPLATES.some((t) => t.js.includes(w)), w);
});
