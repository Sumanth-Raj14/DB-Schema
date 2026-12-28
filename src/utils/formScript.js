/**
 * formScript.js — the script session behind one open form.
 *
 * All of a form's scripts live in one worker inside the same sandbox reports
 * use (scriptRuntime.js): no page, no storage, no network. What they can do is
 * exactly the calls the form's controller answers. The objects a script sees
 * (`form`, `control`, `app`, `project`) are written once, in RUNTIME, and Python
 * gets the same objects through a thin wrapper.
 *
 *   window → worker  { type: 'event' | 'reply' | 'push' | 'ping' }
 *   worker → window  { type: 'ready' | 'call' | 'done' | 'log' | 'pong' }
 */
import { buildPythonWorker, loadRuntime, readTraceback } from './pythonScript.js';
import { BLOCKED_GLOBALS, spawnInFrame } from './scriptRuntime.js';

const RUNTIME = String.raw`
var __state = {}, __seq = 0, __wait = {}, __procs = {}, __handlers = Object.create(null), __modules = Object.create(null), __loaded = Object.create(null);
var __post = self.postMessage.bind(self);
var __plain = function (v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); };
var __call = function (method) {
  var args = Array.prototype.slice.call(arguments, 1);
  return new Promise(function (ok, no) {
    var id = ++__seq;
    var sent = args.map(__plain);
    __wait[id] = [ok, no];
    __post({ type: 'call', id: id, method: method, args: sent });
  });
};
var __show = function (v) { if (typeof v === 'string') return v; if (v instanceof Error) return v.name + ': ' + v.message; try { return JSON.stringify(v); } catch (e) { return String(v); } };
var __log = function (level, args) { __post({ type: 'log', level: level, text: Array.prototype.map.call(args, __show).join(' ').slice(0, 5000) }); };
var __quiet = function (p) { p.catch(function (e) { __log('error', [e]); }); };
self.console = { log: function () { __log('info', arguments); }, info: function () { __log('info', arguments); }, warn: function () { __log('warn', arguments); }, error: function () { __log('error', arguments); }, debug: function () { __log('info', arguments); } };
self.addEventListener('unhandledrejection', function (e) { e.preventDefault(); __log('error', ['Unhandled:', e.reason]); });

var __at = function (path) {
  return path.reduce(function (s, n) { return (s && s.subforms && s.subforms[n]) || {}; }, __state.form || {});
};
var __control = function (path, name) {
  var get = function () { return (__at(path).controls || {})[name] || {}; };
  var set = function (prop) { return function (v) { v = __plain(v); get()[prop] = v; __quiet(__call('control.set', path, name, prop, v)); }; };
  var c = { isApi: true, name: name };
  ['value', 'text', 'enabled', 'visible', 'items', 'tooltip', 'placeholder'].forEach(function (p) {
    Object.defineProperty(c, p, { enumerable: true, get: function () { return get()[p]; }, set: set(p) });
  });
  Object.defineProperty(c, 'type', { enumerable: true, get: function () { return get().type; } });
  c.focus = function () { return __call('control.focus', path, name); };
  c.reload = function () { return __call('control.reload', path, name); };
  return c;
};
var __form = function (path) {
  var get = function (k) { return function () { return __at(path)[k]; }; };
  var f = { isApi: true };
  var prop = function (k, setter) { Object.defineProperty(f, k, { enumerable: true, get: get(k), set: setter }); };
  ['name', 'title', 'columns', 'total', 'filters', 'isNew', 'isChanged', 'parameters', 'source', 'sort', 'enums', 'globals'].forEach(function (k) { prop(k); });
  prop('records', function (rows) { __at(path).records = __plain(rows); __quiet(__call('form.setRecords', path, rows)); });
  prop('currentRow', function (n) { __quiet(__call('form.goTo', path, n)); });
  prop('currentColumn', function (c) { __at(path).currentColumn = c; __quiet(__call('form.setColumn', path, c)); });
  Object.defineProperty(f, 'record', { enumerable: true, get: get('record') });
  f.value = function (field) { var r = __at(path).record; return r ? r[field] : undefined; };
  f.setValue = function (field, v) { var r = __at(path).record; if (r) r[field] = __plain(v); return __call('form.setValue', path, field, v); };
  ['goTo', 'first', 'previous', 'next', 'last', 'addNew', 'save', 'cancel', 'remove', 'reload', 'addFilter', 'removeFilter', 'clearFilters', 'setSort', 'setSource', 'setQueryParameterValue', 'print', 'close'].forEach(function (m) {
    f[m] = function () { return __call.apply(null, ['form.' + m, path].concat(Array.prototype.slice.call(arguments))); };
  });
  f.setGlobal = function (n, v) { var g = __at(path).globals; if (g) g[n] = __plain(v); return __call('form.setGlobal', path, n, v); };
  f.queryParameterValue = function (n) { return (__at(path).parameters || {})[n]; };
  f.control = function (n) { if (!(n in (__at(path).controls || {}))) throw new Error('This form has no control called "' + n + '".'); return __control(path, n); };
  f.subform = function (n) { if (!(n in (__at(path).subforms || {}))) throw new Error('This form has no subform or table view called "' + n + '".'); return __form(path.concat(n)); };
  Object.defineProperty(f, 'controls', { enumerable: false, get: function () { return Object.keys(__at(path).controls || {}).map(function (n) { return __control(path, n); }); } });
  return f;
};
var __process = function (id) {
  var p = __procs[id] = __procs[id] || { on: {}, seen: [] };
  var api = {
    isApi: true, id: id,
    on: function (event, fn) {
      (p.on[event] = p.on[event] || []).push(fn);
      p.seen.forEach(function (s) { if (s[0] === event) fn(s[1]); });   // nothing said before the script listened is lost
      return api;
    },
    write: function (text) { return __call('process.write', id, text); },
    closeInput: function () { return __call('process.closeInput', id); },
    kill: function () { return __call('process.kill', id); },
    waitForFinished: function () { return new Promise(function (ok) { api.on('finished', ok); }); }
  };
  return api;
};
var app = {
  isApi: true,
  alert: function (m) { return __call('app.alert', m); },
  confirm: function (m) { return __call('app.confirm', m); },
  prompt: function (m, d) { return __call('app.prompt', m, d); },
  notify: function (m, k) { return __call('app.notify', m, k); },
  openForm: function (n, o) { return __call('app.openForm', n, o); },
  query: function (sql, params, connection) { return __call('app.query', sql, params, connection); },
  processEvents: function () { return new Promise(function (ok) { setTimeout(ok, 0); }); },
  sleep: function (ms) { return new Promise(function (ok) { setTimeout(ok, ms); }); },
  sysInfo: function () { return __call('app.sysInfo'); },
  startProcess: function (program, args, options) { return __call('process.start', program, args, options).then(__process); },
  run: function (program, args, options) { return app.startProcess(program, args, options).then(function (p) { return p.waitForFinished(); }); },
  runBash: function (code) { return app.run('bash', ['-c', code]); },
  runPowerShell: function (code) { return app.run('powershell', ['-NoProfile', '-NonInteractive', '-Command', code]); },
  runPython: function (code) { return app.sysInfo().then(function (i) { return app.run(/^(Darwin|Linux)$/.test((i || {}).os) ? 'python3' : 'python', ['-c', code]); }); },
  runNode: function (code) { return app.run('node', ['-e', code]); },
  runAppleScript: function (code) { return app.run('osascript', ['-e', code]); },
  sessionStorage: {
    isApi: true,
    getItem: function (k) { var s = __state.session || {}; return Object.prototype.hasOwnProperty.call(s, k) ? s[k] : null; },
    setItem: function (k, v) { (__state.session = __state.session || {})[k] = __plain(v); return __call('session.set', k, v); },
    removeItem: function (k) { if (__state.session) delete __state.session[k]; return __call('session.set', k); },
    clear: function () { __state.session = {}; return __call('session.clear'); }
  }
};
Object.defineProperty(app, 'printSettings', { enumerable: true, get: function () { return __state.print; }, set: function (v) { __state.print = Object.assign({}, __state.print, __plain(v)); __quiet(__call('app.setPrintSettings', v)); } });
var __item = function (d) {
  var it = { isApi: true, name: d.name, kind: d.kind }, ask = function (m) { return function () { return __call.apply(null, ['item.' + m, d.id].concat(Array.prototype.slice.call(arguments))); }; };
  ['parameters', 'source', 'title'].forEach(function (k) { it[k] = d[k]; });
  it.setSource = function (s) { it.source = Object.assign({}, it.source, __plain(s)); return __call('item.set', d.id, 'source', s); };
  it.setParameter = function (n, v) { return __call('item.set', d.id, 'parameters', (function (o) { o[n] = v; return o; })({})); };
  if (d.kind === 'report') { it.setRecords = function (r) { return __call('item.set', d.id, 'rows', r); }; it.toHtml = ask('toHtml'); it.save = ask('save'); it.print = ask('print'); it.showPrintDialog = ask('print'); }
  if (d.kind === 'form') it.open = ask('open');
  if (d.kind === 'query') it.run = ask('run');
  return it;
};
var project = { isApi: true, getItemByName: function (n) {
  var d = ((__state.project || {}).items || []).find(function (i) { return i.name === n; });
  return d ? __item(d) : null;
} };
Object.defineProperty(project, 'name', { enumerable: true, get: function () { return (__state.project || {}).name; } });
Object.defineProperty(project, 'items', { enumerable: true, get: function () { return ((__state.project || {}).items || []).map(function (i) { return { name: i.name, kind: i.kind }; }); } });

var __receive = async function (d, run) {
  if (d.state) __state = d.state;
  if (d.type === 'ping') __post({ type: 'pong' });
  else if (d.type === 'reply') { var w = __wait[d.id]; delete __wait[d.id]; if (w) { if (d.ok) w[0](d.value); else { var bad = new Error(d.error); w[1](bad); } } }
  else if (d.type === 'push') {
    var p = __procs[d.process] = __procs[d.process] || { on: {}, seen: [] };   // output can arrive before the script has the process
    p.seen.push([d.event, d.data]);
    (p.on[d.event] || []).forEach(function (fn) { try { var r = fn(d.data); if (r && r.catch) __quiet(r); } catch (e) { __log('error', [e]); } });
  } else if (d.type === 'event') {
    var stopped = false, form = __form(d.path);
    var event = Object.assign({ isApi: true, name: d.event, cancel: function () { stopped = true; } }, d.data);
    try {
      var out = await run(d.key, { form: form, control: d.control ? __control(d.path, d.control) : null, event: event, app: app, project: project });
      __post({ type: 'done', id: d.id, ok: true, cancelled: stopped || out === false });
    } catch (e) { __post({ type: 'done', id: d.id, ok: false, cancelled: true, error: __explain(e), at: __place(e) }); }
  }
};
var __explain = function (e) { return e instanceof Error ? e.name + ': ' + e.message : __show(e); };
var __place = function (e) { var m = /(?:^|\n)\s*(?:at |[^\n]*@)[^\n]*?:(\d+):\d+\)?(?=\n|$)/.exec((e && e.stack) || ''); return m ? Number(m[1]) : null; };
`;

/**
 * The JavaScript worker, and where each script starts in it so an error can be
 * reported as "line 3 of Save button". Scripts are spliced in as source because
 * the sandbox has no eval; a syntax error in one therefore stops them all, and
 * says which one it was.
 */
export function buildJsWorker(scripts, modules) {
  const lines = [];
  const map = [];
  const add = (text) => { for (const l of text.split('\n')) lines.push(l); };
  add(RUNTIME);
  add(`(function (names) { for (var o = self; o; o = Object.getPrototypeOf(o)) names.forEach(function (n) { try { delete o[n]; } catch (e) {} }); names.forEach(function (n) { try { self[n] = undefined; } catch (e) {} }); })(${JSON.stringify(BLOCKED_GLOBALS)});`);
  add("app.importScript = async function (name) { if (!__modules[name]) throw new Error('There is no script called \"' + name + '\".'); if (!__loaded[name]) { var x = __loaded[name] = {}; await __modules[name](x, app, project); } return __loaded[name]; };");
  const put = (table, key, title, args, code) => {
    add(`${table}[${JSON.stringify(key)}] = async function (${args}) { 'use strict';`);
    const from = lines.length + 1;
    add(String(code).replace(/\r\n?/g, '\n'));
    map.push({ key, title, from, to: lines.length });
    add('};');
  };
  for (const m of modules) put('__modules', m.name, `script "${m.name}"`, 'exports, app, project', m.code);
  for (const s of scripts) put('__handlers', s.key, s.title, 'form, control, event, app, project', s.code);
  add('self.onmessage = function (e) { __receive(e.data, function (key, o) { return __handlers[key] ? __handlers[key](o.form, o.control, o.event, o.app, o.project) : undefined; }); };');
  add("__post({ type: 'ready' });");
  return { source: lines.join('\n'), place: (n) => { const m = map.find((x) => n >= x.from && n <= x.to); return m ? { title: m.title, line: n - m.from + 1 } : null; } };
}

const PY = `
import json as _json, sys as _sys, importlib as _il, inspect as _in_spect
from pyodide.ffi import JsProxy as _JsProxy, create_proxy as _cp
from pyodide.code import eval_code_async as _eval
from js import JSON as _JSON
_sys.path.insert(0, '/modules')
_il.invalidate_caches()
def _out(v):
    if isinstance(v, _Api): return v._js
    if callable(v): return _cp(lambda *a: v(*[_in(x) for x in a]))
    return _JSON.parse(_json.dumps(_plain(v)))
def _in(v):
    if _in_spect.isawaitable(v): return _later(v)
    if isinstance(v, _JsProxy):
        if v.typeof == 'function': return lambda *a: _in(v(*[_out(x) for x in a]))
        if getattr(v, 'isApi', False) is True: return _Api(v)
        t = _JSON.stringify(v)
        return _json.loads(t) if isinstance(t, str) else None
    return None if type(v).__name__ == 'JsNull' else v
async def _later(p): return _in(await p)
class _Api:
    def __init__(self, js): object.__setattr__(self, '_js', js)
    def __getattr__(self, n): return _in(getattr(self._js, n))
    def __setattr__(self, n, v): setattr(self._js, n, _out(v))
    def __dir__(self): return dir(self._js)
async def _run(code, key, objects):
    scope = {'__name__': '__main__'}
    for n in ('form', 'control', 'event', 'app', 'project'): scope[n] = _in(getattr(objects, n))
    return (await _eval(code, globals=scope, filename='report.py')) is False
`;

/** The Python worker: the report one's runtime, with the form objects on top. */
export function buildPythonFormWorker(files) {
  const base = buildPythonWorker(files);
  return `${RUNTIME}
${base.slice(0, base.lastIndexOf('self.onmessage'))}
var __codes = {}, __run = null;
self.onmessage = async function (e) {
  var d = e.data;
  if (!d.files) { __receive(d, function (key, o) { return __codes[key] === undefined ? undefined : __run(__codes[key], key, o).then(function (stop) { return stop ? false : undefined; }); }); return; }
  try {
    __files = d.files;
    var py = await loadPyodide({ indexURL: 'https://python.invalid/', createPyodideModule: __factory, lockFileContents: new TextDecoder().decode(__files['pyodide-lock.json']) });
    __files = null;
    py.setStdout({ batched: function (s) { __log('info', [s]); } });
    py.setStderr({ batched: function (s) { __log('error', [s]); } });
    py.FS.mkdirTree('/modules');
    d.modules.forEach(function (m) {
      if (/\\.whl$/.test(m.name)) py.unpackArchive(m.data, 'wheel');
      else py.FS.writeFile('/modules/' + m.name, typeof m.data === 'string' ? m.data : new Uint8Array(m.data));
    });
    py.runPython(d.harness);
    __run = py.globals.get('_run');
    __explain = function (x) { return String((x && x.message) || x); };
    __codes = d.codes;
    __post({ type: 'ready' });
  } catch (x) { __post({ type: 'failed', error: String((x && x.message) || x) }); }
};`;
}

// The report harness turns odd values (dates, decimals, NaN) into JSON; reuse it.
const harnessOf = (source) => JSON.parse(/py\.runPython\(("(?:[^"\\]|\\.)*") \+/.exec(source)[1]);

/**
 * @param {object} o
 *   language 'js' | 'python'; scripts [{ key, title, code }]; modules [{ name, code }]
 *   packages [{ name, data }]  the user's own .py/.whl files, Python only
 *   state()                    what the script's objects read: sent with every message
 *   call(method, args)         answers a script's call; may throw
 *   log({ level, text })
 */
export class ScriptSession {
  constructor({ language = 'js', scripts, modules = [], packages = [], state, call, log, stallMs = 10000, startMs = 90000, spawn, load = loadRuntime }) {
    Object.assign(this, { language, scripts: scripts.filter((s) => s.code?.trim()), modules, packages, state, call, log, stallMs, startMs, load });
    this.spawn = spawn || ((source) => spawnInFrame(source, { wasm: language === 'python' }));
    this.keys = new Set(this.scripts.map((s) => s.key));
    this.pending = new Map();
    this.active = new Set();
    this.seq = 0;
    this.stopped = '';
  }

  start() {
    if (!this.keys.size) return Promise.resolve(true);
    this.starting = new Promise((resolve) => { this.settle = resolve; });
    this.open().catch((e) => this.fail(`Scripts could not be started: ${e.message}`));
    return this.starting;
  }

  async open() {
    const python = this.language === 'python';
    const files = python ? await this.load() : null;
    if (this.stopped) return;
    const js = python ? null : buildJsWorker(this.scripts, this.modules);
    this.place = js?.place;
    const source = js ? js.source : buildPythonFormWorker(files);
    this.worker = this.spawn(source);
    this.worker.onmessage = ({ data }) => this.receive(data || {});
    this.worker.onerror = (e) => {
      const at = this.place?.(e.lineno);
      this.fail(`${at ? `${at.title}, line ${at.line}: ` : ''}${e.message || 'The scripts could not be started.'}`);
    };
    this.startTimer = setTimeout(() => this.fail('The scripts did not start in time.'), python ? this.startMs : this.stallMs);
    if (python) {
      this.worker.postMessage({
        files, harness: harnessOf(buildPythonWorker(files)) + PY,
        codes: Object.fromEntries(this.scripts.map((s) => [s.key, s.code])),
        modules: [...this.modules.map((m) => ({ name: `${m.name}.py`, data: m.code })), ...this.packages],
      });
    }
  }

  receive(d) {
    if (d.type === 'ready') { clearTimeout(this.startTimer); this.live = true; this.settle(true); }
    else if (d.type === 'failed') this.fail(`Scripts could not be started: ${d.error}`);
    else if (d.type === 'pong') this.heard = Date.now();
    else if (d.type === 'log') this.log({ level: d.level, text: d.text });
    else if (d.type === 'call') this.answer(d);
    else if (d.type === 'done') {
      const p = this.pending.get(d.id);
      this.pending.delete(d.id);
      if (!this.pending.size) this.rest();
      if (!p) return;
      if (!d.ok) {
        const t = this.language === 'python' ? readTraceback(d.error) : { error: d.error, line: this.place?.(d.at)?.line };
        this.log({ level: 'error', text: `${p.title}${t.line ? `, line ${t.line}` : ''}: ${t.error}` });
        p.resolve({ ok: false, error: t.error });
      } else p.resolve({ ok: true, cancelled: d.cancelled });
    }
  }

  async answer({ id, method, args }) {
    let reply;
    try { reply = { ok: true, value: await this.call(String(method), Array.isArray(args) ? args : []) ?? null }; } catch (e) { reply = { ok: false, error: e?.message || String(e) }; }
    this.send({ type: 'reply', id, ...reply, state: this.state() });
  }

  send(message) {
    if (this.stopped || !this.worker) return;
    // What a script sees must be plain data; a stray function in it would stop the message.
    try { this.worker.postMessage(message); } catch { this.worker.postMessage(JSON.parse(JSON.stringify(message))); }
  }

  push(process, event, data) { this.send({ type: 'push', process, event, data }); }

  /**
   * Run the script for `key`, if there is one. Resolves { ok, cancelled? } when
   * it finishes. An event raised by its own script is not run again inside
   * itself: a reload in "recordChange" would otherwise never end.
   */
  async fire(key, { path = [], control = '', event, data = {} }) {
    if (!this.keys.has(key) || this.active.has(key)) return { ok: true };
    if (!this.live && !await this.starting) return { ok: false };
    if (this.stopped) return { ok: false };
    this.active.add(key);
    try {
      return await new Promise((resolve) => {
        const id = ++this.seq;
        this.pending.set(id, { resolve, title: this.scripts.find((s) => s.key === key).title });
        this.send({ type: 'event', id, key, path, control, event, data, state: this.state() });
        this.watch();
      });
    } finally { this.active.delete(key); }
  }

  /** A script may wait as long as it likes, but the worker must keep answering. */
  watch() {
    if (this.timer) return;
    this.heard = Date.now();
    this.timer = setInterval(() => {
      if (Date.now() - this.heard > this.stallMs) this.fail(`A script ran for ${Math.round(this.stallMs / 1000)} s without a pause and was stopped. In a long loop, call "await app.processEvents()".`);
      else this.send({ type: 'ping' });
    }, Math.min(1000, this.stallMs / 4));
  }
  rest() { clearInterval(this.timer); this.timer = null; }

  fail(error) {
    if (this.stopped) return;
    this.log({ level: 'error', text: error });
    this.stop(error);
  }
  stop(reason = 'closed') {
    if (this.stopped) return;
    this.stopped = reason;
    this.live = false;
    clearTimeout(this.startTimer);
    this.rest();
    try { this.worker?.terminate(); } catch { /* already gone */ }
    this.settle?.(false);
    for (const p of this.pending.values()) p.resolve({ ok: false, error: reason });
    this.pending.clear();
  }
}
