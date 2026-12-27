/**
 * formController.js — one running form: its record sessions, the state of its
 * controls, its events and every call a script may make. The window draws what
 * this says. No React here.
 */
import { CONTROL_TYPES, normalizeForm, parseForm } from './formModel.js';
import { FormSession } from './formSession.js';
import { ScriptSession } from './formScript.js';

/** Shared by every open form until the page is closed: application.sessionStorage. */
export const sessionValues = new Map();
export const DEFAULT_PRINT = { pageSize: 'A4', orientation: 'portrait', margin: 12, printer: '' };
const SIZES = ['A4', 'A5', 'Letter', 'Legal', 'A3'];

/** Only what a page can safely be set to; it ends up in a style sheet. */
export function cleanPrint(o, base = DEFAULT_PRINT) {
  o = o && typeof o === 'object' ? o : {};
  const margin = Number(o.margin ?? base.margin);
  return {
    pageSize: SIZES.includes(o.pageSize) ? o.pageSize : base.pageSize,
    orientation: ['portrait', 'landscape'].includes(o.orientation) ? o.orientation : base.orientation,
    margin: Number.isFinite(margin) ? Math.min(100, Math.max(0, margin)) : base.margin,
    printer: typeof o.printer === 'string' ? o.printer : base.printer,
  };
}

const isRow = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const keyFor = (path, name, event) => [...path, name, event].join('/');

/** What a control's own widget produced, as the value to store. */
export function readInput(control, raw, before) {
  if (control.type === 'checkbox') return typeof before === 'number' || typeof before === 'bigint' ? (raw ? 1 : 0) : !!raw;
  if (raw === '' || raw == null) return null;
  if (control.type === 'spinbox' || (control.type === 'lineedit' && control.mode === 'number')) { const n = Number(raw); return Number.isFinite(n) ? n : null; }
  return raw;
}

export class FormController {
  /**
   * @param {object} o
   *   def, api, connections
   *   project   { name, items: [{ id, name, kind, payload }] } the form belongs to, if any
   *   packages  the user's own Python modules
   *   parameters values passed by whoever opened the form
   *   env       what needs a window: alert, confirm, prompt, notify, openForm, printHtml,
   *             close, runSource(source, params), renderReport, desktop (the desktop app's process calls), sysInfo
   *   makeScripts  replaces ScriptSession in tests
   */
  constructor({ def, api, connections = [], project = null, packages = [], parameters = {}, env = {}, makeScripts = (o) => new ScriptSession(o) }) {
    this.def = normalizeForm(def);
    Object.assign(this, { api, connections, project, env });
    this.items = new Map();
    this.print = DEFAULT_PRINT;
    this.logs = [];
    this.globals = Object.fromEntries(this.def.globals.map((g) => [g.name, g.value]));
    this.enums = Object.fromEntries(this.def.enums.map((e) => [e.name, Object.fromEntries(e.items.map((i) => [i.name, i.value]))]));
    this.listeners = new Set();
    this.controls = new Map();     // "sub/name" → what scripts changed about it
    this.choiceLists = new Map();
    this.processes = new Set();
    this.version = 0;
    this.root = this.build(this.def, [], null);
    this.root.parameters = { ...this.root.parameters, ...parameters };
    this.scripts = makeScripts({
      language: this.def.language, packages,
      modules: [...this.def.modules, ...this.projectModules()],
      scripts: this.collect(this.def.controls, []).concat(Object.entries(this.def.events).map(([e, code]) => ({ key: keyFor([], '', e), title: `Form ${e}`, code }))),
      state: () => this.state(), call: (m, a) => this.call(m, a), log: (l) => this.log(l),
    });
  }

  projectModules() {
    const own = new Set(this.def.modules.map((m) => m.name));
    return (this.project?.items || []).filter((i) => i.kind === 'script' && i.payload?.language === this.def.language && /^[A-Za-z_]\w*$/.test(i.name) && !own.has(i.name)).map((i) => ({ name: i.name, code: String(i.payload.code || '') }));
  }

  collect(controls, path) {
    return controls.flatMap((c) => [
      { key: keyFor(path, c.name, CONTROL_TYPES[c.type].event), title: c.name, code: c.script },
      ...(c.pressScript ? [{ key: keyFor(path, c.name, 'returnPressed'), title: `${c.name} (Enter pressed)`, code: c.pressScript }] : []),
      ...(c.controls ? this.collect(c.controls, [...path, c.name]) : []),
    ]);
  }

  build(def, path, parent) {
    const session = new FormSession({
      def, api: this.api, connections: this.connections, parent,
      runScript: this.env.runSource,
      fire: async (event, data) => {
        // A subform's own events belong to its control; the form's to the form.
        const r = path.length
          ? (['recordChange', 'filterAdded', 'filterRemoved'].includes(event) ? await this.fire(path.slice(0, -1), path.at(-1), def.type === 'tableview' ? 'rowChange' : 'recordChange', { ...data, reason: event }) : { ok: true })
          : await this.fire([], '', event, data);
        return !(event === 'beforeSave' && (r.cancelled || !r.ok));
      },
    });
    session.path = path;
    for (const c of def.controls || []) if (CONTROL_TYPES[c.type].sub) session.subs.set(c.name, this.build(c, [...path, c.name], session));
    session.subscribe(() => this.changed());
    return session;
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  changed() { this.version += 1; for (const fn of this.listeners) fn(); }
  log({ level = 'info', text }) {
    this.logs = [...this.logs.slice(-499), { level, text: String(text), at: new Date().toLocaleTimeString() }];
    this.changed();
  }

  async start() {
    await this.scripts.start();
    // Before any record is read, so a script can still change what is read.
    await this.fire([], '', 'preCreate');
    if (this.closed) return;
    await this.root.load();
    for (const c of this.allControls()) if (CONTROL_TYPES[c.control.type].layout) await this.fire(c.path, c.control.name, 'create');
    await this.fire([], '', 'open');
    this.ready = true;
    this.changed();
  }

  async close() {
    if (this.closed) return;
    await this.fire([], '', 'close');
    this.closed = true;
    this.scripts.stop();
    this.root.close();
    for (const id of this.processes) this.env.desktop?.kill(id);
    this.listeners.clear();
  }

  async fire(path, control, event, data) {
    const r = await this.scripts.fire(keyFor(path, control, event), { path, control, event, data });
    if (!r.ok && r.error && event !== 'error') await this.scripts.fire(keyFor([], '', 'error'), { event: 'error', data: { message: r.error, control, during: event } });
    return r;
  }

  /* ── controls ─────────────────────────────────────────────────────────── */

  at(path) {
    let s = this.root;
    for (const n of Array.isArray(path) ? path : []) { s = s.subs.get(n); if (!s) throw new Error(`There is no subform called "${n}".`); }
    return s;
  }
  *allControls(session = this.root) {
    for (const control of session.def.controls || []) {
      yield { path: session.path, control, session };
      const sub = session.subs.get(control.name);
      if (sub) yield* this.allControls(sub);
    }
  }
  find(path, name) {
    const control = (this.at(path).def.controls || []).find((c) => c.name === name);
    if (!control) throw new Error(`There is no control called "${name}".`);
    return control;
  }
  changes(path, name) { return this.controls.get(keyFor(path, name, '')) || {}; }
  /** A control as it should look now: its design, what scripts changed, and its value. */
  view(session, c) {
    const x = this.changes(session.path, c.name);
    return {
      value: c.field ? session.value(c.field) : x.value ?? null,
      text: x.text ?? c.label, enabled: x.enabled ?? true, visible: x.visible ?? true,
      tooltip: x.tooltip ?? c.tooltip, placeholder: x.placeholder ?? c.placeholder ?? '',
      readOnly: !!c.readOnly || (!!c.field && !session.editable),
      items: x.items ?? null, focus: x.focus,
    };
  }
  setControl(path, name, prop, value) {
    const c = this.find(path, name);
    const session = this.at(path);
    if (prop === 'value' && c.field) { session.setValue(c.field, value); return; }
    if (prop === 'items') value = (Array.isArray(value) ? value : []).map((i) => (isRow(i) ? { value: i.value ?? null, label: String(i.label ?? i.value ?? '') } : { value: i, label: String(i ?? '') }));
    else if (['text', 'tooltip', 'placeholder'].includes(prop)) value = String(value ?? '');
    else if (['enabled', 'visible'].includes(prop)) value = !!value;
    else if (!['value', 'focus'].includes(prop)) throw new Error(`A control has no "${prop}".`);
    this.controls.set(keyFor(path, name, ''), { ...this.changes(path, name), [prop]: value });
    this.changed();
  }

  /** The user changed a control. */
  async input(session, c, raw) {
    const before = this.view(session, c).value;
    const value = readInput(c, raw, before ?? session.record?.[c.field]);
    this.setControl(session.path, c.name, 'value', value);
    await this.fire(session.path, c.name, 'change', { value });
  }
  enter(session, c) { return this.fire(session.path, c.name, 'returnPressed', { value: this.view(session, c).value }); }
  async click(session, c) {
    const r = await this.fire(session.path, c.name, 'click');
    if (r.ok && !r.cancelled) await this.act(session, c.action);
  }
  required(session) { return (session.def.controls || []).filter((c) => c.required && c.field).map((c) => c.field); }

  async act(session, action) {
    switch (action) {
      case 'first': return session.go(0);
      case 'previous': return session.go(session.position - 1);
      case 'next': return session.go(session.position + 1);
      case 'last': return session.go((session.total ?? session.rows.length) - 1);
      case 'new': return session.startNew();
      case 'save': return session.save(this.required(session));
      case 'cancel': return session.cancel();
      case 'delete':
        if (!session.adding && !await this.env.confirm?.('Delete this record? This cannot be undone.', { danger: true, confirmLabel: 'Delete record' })) return false;
        return session.remove();
      case 'reload': this.choiceLists.clear(); return session.dirty && !await this.env.confirm?.('Reload and lose your changes?') ? false : session.reload();
      case 'clearFilters': return session.clearFilters();
      case 'print': return this.env.printForm?.(this, this.print);
      case 'close': return this.env.close?.();
      default: return undefined;
    }
  }

  /** Items for a combo box or list view; read once per record they depend on. */
  choices(session, c) {
    const own = this.changes(session.path, c.name).items;
    if (own) return Promise.resolve(own);
    const depends = /:[A-Za-z_]/.test(c.listSql || '') ? JSON.stringify([session.position, session.parameters]) : '';
    const key = keyFor(session.path, c.name, depends);
    if (!this.choiceLists.has(key)) {
      this.choiceLists.set(key, session.choices(c, this.def.enums).catch((e) => { this.log({ level: 'error', text: `${c.name}: ${e.message}` }); return []; }));
    }
    return this.choiceLists.get(key);
  }

  /* ── what scripts see ─────────────────────────────────────────────────── */

  formState(session) {
    const record = session.adding ? { ...session.draft } : session.record ? { ...session.record, ...session.draft } : null;
    return {
      name: session.def.name || this.def.title, title: this.title ?? this.def.title,
      records: session.rows, columns: session.columns, record, total: session.total,
      currentRow: session.position, currentColumn: session.column,
      filters: session.filters, sort: session.sort, parameters: session.parameters, source: session.source,
      isNew: session.adding, isChanged: session.dirty, globals: this.globals, enums: this.enums,
      controls: Object.fromEntries((session.def.controls || []).map((c) => [c.name, { type: c.type, ...this.view(session, c), items: this.changes(session.path, c.name).items ?? c.items ?? null }])),
      subforms: Object.fromEntries([...session.subs].map(([n, s]) => [n, this.formState(s)])),
    };
  }
  state() {
    return {
      form: this.formState(this.root),
      session: Object.fromEntries(sessionValues), print: this.print,
      project: { name: this.project?.name || '', items: (this.project?.items || []).map((i) => ({ id: i.id, name: i.name, kind: i.kind, ...this.itemState(i) })) },
    };
  }
  itemState(i) {
    const change = this.items.get(i.id) || {};
    let d = null;
    if (i.kind === 'report' || i.kind === 'form') { try { d = JSON.parse(i.payload?.text || 'null'); } catch { d = null; } }
    return {
      title: d?.title || i.name,
      source: { ...(i.kind === 'form' ? d?.source : i.kind === 'query' ? { sql: i.payload?.sql || '', connection: i.payload?.connection || '' } : i.payload?.source), ...change.source },
      parameters: { ...Object.fromEntries((Array.isArray(d?.parameters) ? d.parameters : []).filter(isRow).map((p) => [p.name, p.value ?? p.default ?? null])), ...change.parameters },
    };
  }

  /* ── what scripts may do ──────────────────────────────────────────────── */

  async call(method, args) {
    const [group, name] = method.split('.');
    const table = { form: this.formCalls, control: this.controlCalls, app: this.appCalls, session: this.sessionCalls, item: this.itemCalls, process: this.processCalls }[group];
    if (!table || !Object.hasOwn(table, name)) throw new Error(`Scripts cannot call ${method}.`);
    return table[name].apply(this, args);
  }

  formCalls = {
    goTo: (p, n) => this.at(p).go(Number(n)),
    first: (p) => this.at(p).go(0), last: (p) => this.act(this.at(p), 'last'),
    next: (p) => this.act(this.at(p), 'next'), previous: (p) => this.act(this.at(p), 'previous'),
    addNew: (p) => this.at(p).startNew(), cancel: (p) => this.at(p).cancel(),
    save: (p) => this.at(p).save(this.required(this.at(p))),
    remove: (p) => this.at(p).remove(),
    reload: (p) => { this.choiceLists.clear(); return this.at(p).reload(); },
    addFilter: (p, f, op, value) => this.at(p).addFilter(isRow(f) ? f : { col: f, op, value }),
    removeFilter: (p, i) => this.at(p).removeFilter(Number(i)),
    clearFilters: (p) => this.at(p).clearFilters(),
    setSort: (p, c, d) => this.at(p).setSort(String(c || ''), d),
    setSource: (p, s) => this.at(p).setSource(this.sourceOf(s)),
    setQueryParameterValue: (p, n, v) => this.at(p).setParameter(String(n), v),
    setRecords: (p, rows) => this.at(p).setRecords(rows),
    setGlobal: (_p, n, v) => { this.globals[String(n)] = v; },
    setColumn: (p, c) => { const s = this.at(p); s.column = String(c ?? ''); s.changed(); },
    setValue: (p, f, v) => this.at(p).setValue(String(f), v),
    print: (_p, o) => this.env.printForm?.(this, cleanPrint(o, this.print)),
    close: () => this.env.close?.(),
  };
  /** A source given by a script, checked by the same rules as a stored one. */
  sourceOf(s) {
    const clean = normalizeForm({ source: isRow(s) ? s : {} }).source;
    return Object.fromEntries(Object.entries(clean).filter(([k]) => Object.hasOwn(s || {}, k)));
  }
  controlCalls = {
    set: (p, n, prop, v) => this.setControl(p, n, prop, v),
    focus: (p, n) => this.setControl(p, n, 'focus', this.version + 1),
    reload: (p, n) => { const start = `${keyFor(p, n, '')}`; for (const k of this.choiceLists.keys()) if (k.startsWith(start)) this.choiceLists.delete(k); this.changed(); },
  };
  sessionCalls = {
    set: (k, v) => { if (v === undefined) sessionValues.delete(String(k)); else sessionValues.set(String(k), v); },
    clear: () => sessionValues.clear(),
  };
  appCalls = {
    alert: (m) => this.env.alert?.(String(m ?? '')),
    confirm: (m) => this.env.confirm?.(String(m ?? '')),
    prompt: (m, d) => this.env.prompt?.(String(m ?? ''), String(d ?? '')),
    notify: (m, k) => this.env.notify?.(String(m ?? ''), ['success', 'error', 'warn'].includes(k) ? k : 'info'),
    openForm: (n, o) => this.openForm(this.item((i) => i.kind === 'form' && i.name === n, `The project has no form called "${n}".`), o),
    query: async (sql, params, connection) => {
      const conn = connection ? this.connections.find((c) => c.name === connection) : this.root.connection;
      if (!conn) throw new Error(connection ? `There is no connection called "${connection}".` : 'This form has no connection; name one.');
      const r = await this.api.executeQuery(conn.id, String(sql), { params: Array.isArray(params) ? params : [], database: connection ? undefined : this.root.source.database });
      if (!r.success) throw new Error(r.error);
      return r.rows || [];
    },
    sysInfo: () => this.env.sysInfo?.(),
    setPrintSettings: (o) => { this.print = cleanPrint(o, this.print); },
  };

  item(match, error) {
    const i = (this.project?.items || []).find(match);
    if (!i) throw new Error(error);
    return i;
  }
  openForm(i, options) {
    const parsed = parseForm(i.payload?.text || '');
    if (!parsed.ok) throw new Error(parsed.error);
    const { source } = this.items.get(i.id) || {};
    const o = isRow(options) ? options : {};
    return this.env.openForm?.({
      def: { ...parsed.def, source: { ...parsed.def.source, ...source } },
      parameters: { ...(this.items.get(i.id)?.parameters), ...(isRow(o.parameters) ? o.parameters : {}) },
      modal: o.modal === true, project: this.project,
    });
  }
  itemCalls = {
    set: (id, what, value) => {
      const i = this.item((x) => x.id === id, 'That project item is gone.');
      const now = this.items.get(id) || {};
      if (what === 'source') now.source = { ...now.source, ...this.sourceOf(value) };
      else if (what === 'parameters' && isRow(value)) now.parameters = { ...now.parameters, ...value };
      else if (what === 'rows' && Array.isArray(value) && value.every(isRow)) now.rows = value;
      else throw new Error(`Those are not usable ${what}.`);
      this.items.set(i.id, now);
    },
    open: (id, o) => this.openForm(this.item((x) => x.id === id && x.kind === 'form', 'That form is gone.'), o),
    run: async (id) => {
      const s = this.itemState(this.item((x) => x.id === id, 'That query is gone.')).source;
      return this.appCalls.query(s.sql, [], s.connection || undefined);
    },
    toHtml: async (id) => (await this.report(id)).html,
    save: async (id, name) => { const r = await this.report(id); this.env.saveFile?.(String(name || `${r.title}.html`), r.html); },
    print: async (id, o) => { const print = cleanPrint(o, this.print); const r = await this.report(id, isRow(o) || this.print !== DEFAULT_PRINT ? print : null); return this.env.printHtml?.(r.html, print, r.title); },
  };
  async report(id, page = null) {
    const i = this.item((x) => x.id === id && x.kind === 'report', 'That report is gone.');
    const change = this.items.get(id) || {};
    const { source, parameters } = this.itemState(i);
    if (!this.env.renderReport) throw new Error('Reports are not available here.');
    return this.env.renderReport({ text: i.payload?.text || '', rows: change.rows, source, parameters, page, connections: this.connections });
  }

  processCalls = {
    start: async (program, args, options) => {
      if (!this.env.desktop) throw new Error('Programs can be started only from the desktop app.');
      const r = await this.env.desktop.start({
        program: String(program || ''), args: (Array.isArray(args) ? args : []).map(String),
        cwd: isRow(options) && options.cwd ? String(options.cwd) : undefined, form: this.def.title,
      }, (id, event, data) => { if (event === 'finished') this.processes.delete(id); this.scripts.push(id, event, data); });
      if (!r.ok) throw new Error(r.error);
      this.processes.add(r.id);
      return r.id;
    },
    write: (id, text) => this.env.desktop?.write(this.ownProcess(id), String(text)),
    closeInput: (id) => this.env.desktop?.closeInput(this.ownProcess(id)),
    kill: (id) => this.env.desktop?.kill(this.ownProcess(id)),
  };
  ownProcess(id) { if (!this.processes.has(id)) throw new Error('That program has finished.'); return id; }
}

