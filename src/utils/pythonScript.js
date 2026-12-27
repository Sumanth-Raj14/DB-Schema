/**
 * pythonScript.js — Python report scripts, in the same sandbox as JavaScript ones.
 *
 * CPython compiled to WebAssembly (Pyodide) runs in the script frame's worker:
 * no network, no page, no storage. The runtime arrives as bytes with the run,
 * because nothing in there may fetch anything.
 */
import { api } from './api.js';
import { spawnInFrame } from './scriptRuntime.js';

const FILES = ['pyodide.js', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
const MODULE_NAME = /^[A-Za-z_][\w.+-]*\.(py|whl)$/;

let runtime = null;
/** The runtime's files, downloaded once per page. A failure is not remembered. */
export function loadRuntime() {
  runtime ??= Promise.all(FILES.map(async (n) => [n, await api.pythonRuntimeFile(n)]))
    .then(Object.fromEntries)
    .catch((e) => { runtime = null; throw e; });
  return runtime;
}

// Turns a result into JSON a report can use, and never fails on an odd value.
const HARNESS = `
import json as _json, math as _math
def _plain(v, depth=0):
    if v is None or isinstance(v, (bool, str)): return v
    if isinstance(v, int): return v if abs(v) <= 9007199254740991 else str(v)
    if isinstance(v, float): return v if _math.isfinite(v) else None
    if depth > 50: raise ValueError('The result is nested too deeply, or contains itself.')
    if isinstance(v, dict): return {str(k): _plain(x, depth + 1) for k, x in v.items()}
    if hasattr(v, 'to_dict') and hasattr(v, 'columns'): return _plain(v.to_dict('records'), depth + 1)
    if hasattr(v, 'isoformat'): return v.isoformat()
    if hasattr(v, 'item') and not hasattr(v, '__len__'): return _plain(v.item(), depth + 1)
    if type(v).__name__ == 'Decimal': return float(v) if v.is_finite() else None
    if hasattr(v, '__iter__') and not isinstance(v, (bytes, bytearray)): return [_plain(x, depth + 1) for x in v]
    return str(v)
def _answer(last, scope): return _json.dumps(_plain(scope['result'] if last is None and 'result' in scope else last))
def _scope(text):
    d = _json.loads(text)
    return {'__name__': '__main__', 'rows': d['rows'], 'params': d['params']}
`;

/** The worker script. The runtime's own code is spliced in; the user's is sent as data. */
export function buildPythonWorker(files) {
  const text = (n) => new TextDecoder().decode(files[n]);
  const factory = text('pyodide.asm.mjs').replaceAll('import.meta.url', '"https://python.invalid/pyodide.asm.mjs"')
    .replace(/export\s+default\s+(\w+)\s*;?\s*$/, 'return $1;');
  return `
self.importScripts = undefined;
var __files = null;
self.fetch = function (u) {
  var name = String((u && u.url) || u).split('/').pop();
  if (!__files || !__files[name]) return Promise.reject(new TypeError('Scripts cannot use the network.'));
  return Promise.resolve(new Response(__files[name], { headers: { 'Content-Type': /wasm$/.test(name) ? 'application/wasm' : 'application/octet-stream' } }));
};
${text('pyodide.js').replace(/\/\/# sourceMappingURL=.*$/m, '')}
var __factory = (function () { ${factory}
})();
self.onmessage = async function (e) {
  var d = e.data, out = [], size = 0;
  try {
    if (d.files) {
      __files = d.files;
      self.__py = await loadPyodide({ indexURL: 'https://python.invalid/', createPyodideModule: __factory, lockFileContents: new TextDecoder().decode(__files['pyodide-lock.json']) });
      __files = null;
      self.postMessage({ ready: true });
      return;
    }
    var py = self.__py;
    var say = function (s) { if (size < 20000) { out.push(s); size += s.length + 1; } };
    py.setStdout({ batched: say });
    py.setStderr({ batched: say });
    py.FS.mkdirTree('/modules');
    d.modules.forEach(function (m) {
      if (/\\.whl$/.test(m.name)) py.unpackArchive(m.data, 'wheel');
      else py.FS.writeFile('/modules/' + m.name, new Uint8Array(m.data));
    });
    var own = py.runPython(${JSON.stringify(HARNESS)} + "\\nimport sys, importlib\\nsys.path.insert(0, '/modules')\\nimportlib.invalidate_caches()\\nglobals()");
    var scope = own.get('_scope')(d.input);
    var last = py.runPython(d.code, { globals: scope, filename: 'report.py' });
    self.postMessage({ ok: true, json: own.get('_answer')(last, scope), output: out.join('\\n') });
  } catch (x) {
    self.postMessage({ ok: false, trace: String((x && x.message) || x), output: out.join('\\n') });
  }
};`;
}

/** "ValueError: boom" and the line of the user's script, from a traceback. */
export function readTraceback(trace) {
  const lines = String(trace).trim().split('\n');
  const at = [...String(trace).matchAll(/File "report\.py", line (\d+)/g)].at(-1);
  return { error: lines.at(-1).trim() || 'The script failed.', line: at ? Number(at[1]) : undefined };
}

/**
 * Run a Python report script. It sees `rows` (a list of dicts) and `params`; its
 * value is its last expression, or a variable called `result`. Always resolves.
 *
 * `timeoutMs` counts from when Python is ready: starting it takes seconds, and
 * that is not the script's doing.
 *
 * @returns {Promise<{ ok, value, error, line?, output, ms, timedOut? }>}
 */
export async function runPythonScript(code, { rows = [], params = {}, modules = [], timeoutMs = 15000, startMs = 90000, load = loadRuntime, spawn = (src) => spawnInFrame(src, { wasm: true }) } = {}) {
  const bad = modules.find((m) => !MODULE_NAME.test(m.name));
  const failed = (error, extra) => ({ ok: false, value: undefined, error, output: '', ms: 0, ...extra });
  if (bad) return failed(`"${bad.name}" is not a .py or .whl file name Python can use.`);
  let files; let input;
  try {
    input = JSON.stringify({ rows, params }, (_k, v) => (typeof v === 'bigint' ? String(v) : v));
    files = await load();
  } catch (e) { return failed(`Python could not be started: ${e.message}`); }

  return new Promise((resolve) => {
    let worker; let timer; let t0 = Date.now();
    const finish = (r) => {
      clearTimeout(timer);
      try { worker?.terminate(); } catch { /* already gone */ }
      resolve({ value: undefined, error: '', output: '', ms: Date.now() - t0, ...r });
    };
    const limit = (ms, error) => { clearTimeout(timer); timer = setTimeout(() => finish({ ok: false, timedOut: true, error }), ms); };
    try {
      worker = spawn(buildPythonWorker(files));
      worker.onerror = (e) => finish({ ok: false, error: `Python could not be started: ${e.message || 'the browser refused it'}` });
      worker.onmessage = ({ data: d }) => {
        if (d?.ready) {
          t0 = Date.now();
          limit(timeoutMs, `Script ran for longer than ${timeoutMs / 1000} s and was stopped.`);
          worker.postMessage({ code: String(code ?? ''), input, modules });
        } else if (d?.ok) {
          let value;
          try { value = JSON.parse(d.json); } catch { finish({ ok: false, error: 'The script sent back something unreadable.' }); return; }
          finish({ ok: true, value, output: String(d.output || '') });
        } else finish({ ok: false, ...readTraceback(d?.trace), output: String(d?.output || '') });
      };
      limit(startMs, 'Python did not start in time.');
      worker.postMessage({ files });
    } catch (e) { finish({ ok: false, error: `Python could not be started: ${e.message}` }); }
  });
}

/* ── the user's own modules, kept in this browser ──────────────────────── */

const store = (mode, work) => new Promise((resolve, reject) => {
  const open = indexedDB.open('bbf-python', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('modules', { keyPath: 'name' });
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const req = work(open.result.transaction('modules', mode).objectStore('modules'));
    req.onsuccess = () => { resolve(req.result); open.result.close(); };
    req.onerror = () => { reject(req.error); open.result.close(); };
  };
});
export const listModules = () => (typeof indexedDB === 'undefined' ? Promise.resolve([]) : store('readonly', (s) => s.getAll()));
export const removeModule = (name) => store('readwrite', (s) => s.delete(name));
export async function addModule(file) {
  if (!MODULE_NAME.test(file.name)) throw new Error('Choose a .py file, or a .whl package. The name must be one Python can import.');
  if (file.size > 50 * 1024 * 1024) throw new Error(`${file.name} is larger than 50 MB.`);
  const data = await file.arrayBuffer();
  await store('readwrite', (s) => s.put({ name: file.name, data }));
}
