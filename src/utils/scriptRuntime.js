/**
 * scriptRuntime.js — run a small user script against the rows on screen.
 *
 * The vendor feature this mirrors can shell out: bash, PowerShell, AppleScript,
 * arbitrary command lines, all from a saved project file. That makes opening a
 * project file equivalent to running whatever its author wrote. We deliberately
 * do not have that. A script here gets rows in and a value out — no child
 * process, no filesystem, no network.
 *
 * Where it runs, from the outside in:
 *  - a hidden <iframe sandbox="allow-scripts"> with NO allow-same-origin, so
 *    the frame has an opaque origin: none of the app's origin, cookies or
 *    storage, and a request from it is not a same-origin call to the local API
 *    (which needs no authentication by default);
 *  - a Content-Security-Policy in that frame's srcdoc with connect-src 'none'.
 *    A blob: worker inherits its creator's policy, and so does any worker it
 *    spawns, so fetch/XHR/WebSocket are refused by the browser no matter how a
 *    script gets hold of them. THIS is the network boundary;
 *  - a Web Worker built from a Blob URL inside that frame. It has no DOM and no
 *    reference to this module's scope, and it can be TERMINATED: `while (true)
 *    {}` on the main thread freezes the app with no way back; here it costs a
 *    timeout and removing the frame, which kills the worker and anything it
 *    started.
 *
 * buildWorkerSource and buildFrameSrcdoc are pure so the shape of the sandbox
 * is unit-testable without a browser.
 */

/**
 * Globals removed in the worker prelude.
 *
 * This list is NOT the security boundary — the opaque-origin frame and its CSP
 * are (see the header). A deny-list always misses something: a worker has
 * Function and constructors to walk back along, and a nested Worker would start
 * with fresh globals. What the prelude buys is the accident case: a script
 * pasted from somewhere that calls fetch() fails immediately and visibly with a
 * TypeError, instead of reaching the CSP and failing with a vaguer message.
 */
export const BLOCKED_GLOBALS = Object.freeze([
  'importScripts', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker',
]);

// Deleting along the whole prototype chain, not just on self, is deliberate:
// fetch and importScripts live on WorkerGlobalScope.prototype, so `delete
// self.fetch` succeeds without removing anything and the original stays one
// Object.getPrototypeOf away. The own-property `undefined` afterwards covers a
// prototype entry that refused to be deleted. Still defence in depth only.
const PRELUDE = [
  "'use strict';",
  '(function (names) {',
  '  for (var o = self; o; o = Object.getPrototypeOf(o)) {',
  '    for (var i = 0; i < names.length; i++) {',
  '      try { delete o[names[i]]; } catch (e) { /* non-configurable */ }',
  '    }',
  '  }',
  '  for (var j = 0; j < names.length; j++) {',
  '    try { self[names[j]] = undefined; } catch (e) { /* frozen global */ }',
  '  }',
  `})(${JSON.stringify(BLOCKED_GLOBALS)});`,
  'function __userScript(rows) {',
].join('\n');

/**
 * 1-based line in the generated worker source where the user's first line sits.
 * Derived from PRELUDE rather than hardcoded so editing the prelude cannot
 * silently shift every reported error line.
 */
export const USER_CODE_LINE = PRELUDE.split('\n').length + 1;

const EPILOGUE = [
  '}',
  'self.onmessage = function (e) {',
  '  var t0 = Date.now();',
  '  try {',
  '    var value = __userScript(e.data && e.data.rows);',
  '    try {',
  '      self.postMessage({ ok: true, value: value, ms: Date.now() - t0 });',
  '    } catch (cloneErr) {',
  // A function, a Symbol or a circular object cannot cross postMessage. Saying
  // so beats a silent failure that looks like the script returned nothing.
  '      self.postMessage({ ok: true, unserialisable: true, text: String(value), ms: Date.now() - t0 });',
  '    }',
  '  } catch (err) {',
  '    self.postMessage({ ok: false, error: (err && err.message) || String(err), ms: Date.now() - t0 });',
  '  }',
  '};',
].join('\n');

/**
 * The full worker script for `userCode`, which is treated as a function body
 * receiving `rows`.
 *
 * The code is embedded literally rather than passed as a string to
 * `new Function`: there is nothing to escape, and a syntax error then lands on
 * the user's own line number instead of on one synthetic line. (The frame's CSP
 * has no 'unsafe-eval', so `new Function` would not work in there anyway.)
 */
export function buildWorkerSource(userCode) {
  return `${PRELUDE}\n${String(userCode == null ? '' : userCode)}\n${EPILOGUE}\n`;
}

/** Map a line number from a worker error back to a line in the user's code. */
export function userLineFor(workerLine) {
  const n = Number(workerLine);
  if (!Number.isFinite(n)) return null;
  const line = n - USER_CODE_LINE + 1;
  return line >= 1 ? line : null;
}

/**
 * The frame's sandbox attribute, exactly. allow-same-origin is the token that
 * must never join it: with allow-scripts as well, the frame could reach into
 * this page and remove its own sandbox.
 */
export const FRAME_SANDBOX = 'allow-scripts';

/**
 * The frame's Content-Security-Policy. Inline is for the frame's one relay
 * script, blob: for the worker. No 'unsafe-eval', no network of any kind.
 */
export const FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; connect-src 'none'";
/** For Python runs: the same, plus compiling WebAssembly (which is not 'unsafe-eval'). */
export const WASM_FRAME_CSP = FRAME_CSP.replace("script-src 'unsafe-inline'", "script-src 'unsafe-inline' 'wasm-unsafe-eval'");

/**
 * Runs inside the frame. It only relays: host -> worker ('start', 'post') and
 * worker -> host ('message', 'error'), each tagged with the run's nonce. A
 * message not from the parent window carrying this nonce is ignored, so another
 * frame cannot start code in here or feed a run its rows.
 *
 * The text is constant (the nonce comes from a meta tag) on purpose: a srcdoc
 * frame inherits the host page's CSP too, so a host whose script-src has no
 * 'unsafe-inline' must allow this script by its sha256 — which only works if
 * the text is the same on every run. Such a host also needs worker-src blob:.
 */
export const FRAME_SCRIPT = [
  '(function () {',
  "  'use strict';",
  "  var NONCE = document.querySelector('meta[name=\"run-nonce\"]').content;",
  '  var worker = null;',
  "  function up(m) { m.nonce = NONCE; parent.postMessage(m, '*'); }",
  "  window.addEventListener('message', function (e) {",
  '    var d = e.data;',
  '    if (e.source !== parent || !d || d.nonce !== NONCE) return;',
  "    if (d.type === 'start' && !worker) {",
  '      try {',
  "        worker = new Worker(URL.createObjectURL(new Blob([d.source], { type: 'text/javascript' })));",
  '      } catch (err) {',
  "        up({ type: 'error', message: 'Script failed to start: ' + (err && err.message) });",
  '        return;',
  '      }',
  "      worker.onmessage = function (we) { up({ type: 'message', data: we.data }); };",
  '      worker.onerror = function (we) {',
  '        we.preventDefault();',
  "        up({ type: 'error', message: we.message, lineno: we.lineno });",
  '      };',
  "    } else if (d.type === 'post' && worker) {",
  '      worker.postMessage(d.data);',
  '    }',
  '  });',
  "  up({ type: 'ready' });",
  '})();',
].join('\n');

/**
 * The frame document for one run. The CSP meta comes before the script so the
 * policy is in force before anything executes.
 */
export function buildFrameSrcdoc(nonce, wasm = false) {
  // Spliced into an HTML attribute, so only a shape that cannot close it is
  // accepted. makeNonce always produces one.
  if (!/^[0-9a-f]{16,}$/.test(String(nonce))) throw new Error('Run nonce must be lowercase hex');
  return '<!doctype html><html><head>'
    + `<meta http-equiv="Content-Security-Policy" content="${wasm ? WASM_FRAME_CSP : FRAME_CSP}">`
    + `<meta name="run-nonce" content="${nonce}">`
    + `</head><body><script>${FRAME_SCRIPT}</script></body></html>`;
}

/**
 * Whether a message event on the host window belongs to this run: sent by this
 * run's frame and carrying this run's nonce. A message from anywhere else —
 * another frame, an extension, an earlier run — must not resolve the run.
 */
export function isFrameMessage(event, frameWindow, nonce) {
  // frameWindow is null once the frame is removed; without this guard a
  // source-less event (source === null) would match it.
  if (!event || frameWindow == null || event.source !== frameWindow) return false;
  const d = event.data;
  return !!d && typeof d === 'object' && d.nonce === nonce;
}

function makeNonce() {
  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Start `source` as a worker inside a fresh sandboxed frame and return an
 * object shaped like a Worker (postMessage, terminate, onmessage, onerror) so
 * runScript does not care which it got. terminate() removes the frame, which
 * ends the worker and every worker it spawned.
 */
export function spawnInFrame(source, { document: doc = globalThis.document, nonce = makeNonce(), wasm = false } = {}) {
  const win = doc.defaultView;
  const frame = doc.createElement('iframe');
  frame.setAttribute('sandbox', FRAME_SANDBOX);
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('tabindex', '-1');
  frame.style.display = 'none';
  frame.srcdoc = buildFrameSrcdoc(nonce, wasm);

  // Posts made before the frame's relay is listening wait here.
  let queue = [];
  // '*' because an opaque origin has no name to target; the frame checks the
  // sender and the nonce itself.
  const toFrame = (m) => frame.contentWindow?.postMessage({ ...m, nonce }, '*');

  const handle = {
    onmessage: null,
    onerror: null,
    frame,
    postMessage(data) {
      // Clone now so rows that cannot cross (a function) throw here, at the
      // caller, as Worker.postMessage would — not later inside a listener.
      const copy = structuredClone(data);
      if (queue) queue.push(copy);
      else toFrame({ type: 'post', data: copy });
    },
    terminate() {
      win.removeEventListener('message', onMessage);
      frame.remove();
    },
  };

  function onMessage(e) {
    if (!isFrameMessage(e, frame.contentWindow, nonce)) return;
    const d = e.data;
    if (d.type === 'ready' && queue) {
      toFrame({ type: 'start', source });
      for (const data of queue) toFrame({ type: 'post', data });
      queue = null;
    } else if (d.type === 'message') {
      handle.onmessage?.({ data: d.data });
    } else if (d.type === 'error') {
      handle.onerror?.({ message: d.message, lineno: d.lineno });
    }
  }

  win.addEventListener('message', onMessage);
  doc.body.appendChild(frame);
  return handle;
}

/** Spawn the sandboxed worker. Throws where there is no page to host it. */
function defaultSpawn(source) {
  if (typeof document === 'undefined' || !document.body || typeof Worker === 'undefined' || typeof Blob === 'undefined') {
    throw new Error('Web Workers are not available here');
  }
  return spawnInFrame(source);
}

/**
 * Run `code` over `rows`.
 *
 * Always resolves — a thrown script, a syntax error and a runaway loop all come
 * back as `{ ok: false, error }` rather than a rejection or a hang, because
 * every one of them is a normal thing for a user to type.
 *
 * `spawn` is injectable so the timeout-and-terminate path can be tested in
 * Node, where there is no Web Worker at all.
 */
export function runScript(code, rows = [], { timeoutMs = 2000, spawn = defaultSpawn } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let worker;
    try {
      worker = spawn(buildWorkerSource(code));
    } catch (e) {
      resolve({ ok: false, error: `Script runner unavailable: ${e.message}`, ms: 0 });
      return;
    }

    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { worker.terminate(); } catch { /* already gone */ }
      resolve({ ms: Date.now() - t0, ...result });
    };

    const timer = setTimeout(() => finish({
      ok: false,
      timedOut: true,
      error: `Script ran for longer than ${timeoutMs} ms and was stopped.`,
    }), timeoutMs);

    worker.onmessage = (e) => finish(e.data);
    worker.onerror = (e) => {
      // Without preventDefault the error is also reported to window.onerror,
      // which in a test run surfaces as an unhandled error and fails the run
      // even though every assertion passed.
      if (typeof e.preventDefault === 'function') e.preventDefault();
      finish({ ok: false, error: e.message || 'Script failed to start', line: userLineFor(e.lineno) });
    };

    try {
      worker.postMessage({ rows });
    } catch (e) {
      // Rows that cannot be structured-cloned (a Date is fine, a function is
      // not) fail here, before the script ever sees them.
      finish({ ok: false, error: `Could not send rows to the script: ${e.message}` });
    }
  });
}

/** Column names across `rows`, in first-seen order. Ragged rows are normal. */
export function columnsOf(rows, scan = 200) {
  const seen = [];
  for (const row of rows.slice(0, scan)) {
    if (!row || typeof row !== 'object') continue;
    for (const k of Object.keys(row)) if (!seen.includes(k)) seen.push(k);
  }
  return seen;
}

/**
 * Describe what a run produced, so the UI renders it honestly rather than
 * guessing. Takes the whole runScript result, not just the value, because
 * "unserialisable" and "errored" are things only the result knows.
 */
export function summarizeResult(result) {
  if (!result) return { kind: 'empty' };
  if (result.ok === false) {
    return { kind: 'error', text: result.error || 'Script failed', line: result.line ?? null, timedOut: !!result.timedOut };
  }
  if (result.unserialisable) {
    return {
      kind: 'unserialisable',
      text: result.text || '',
      // Saying why beats showing "[object Object]" and letting the user think
      // their script is broken.
      note: 'The script returned something that cannot leave the sandbox (a function, a Symbol, or a circular object). Return plain data instead.',
    };
  }
  const value = result.value;
  if (value === null || value === undefined) return { kind: 'empty' };
  if (Array.isArray(value)) {
    const objects = value.filter((v) => v && typeof v === 'object' && !Array.isArray(v));
    // All-objects is the common case; anything else is shown in one `value`
    // column rather than silently dropped.
    if (objects.length === value.length && value.length > 0) {
      return { kind: 'rows', rows: value, columns: columnsOf(value), count: value.length };
    }
    const wrapped = value.map((v) => ({ value: v && typeof v === 'object' ? JSON.stringify(v) : v }));
    return { kind: 'rows', rows: wrapped, columns: ['value'], count: value.length };
  }
  if (typeof value === 'object') return { kind: 'scalar', text: JSON.stringify(value, null, 2) };
  return { kind: 'scalar', text: String(value) };
}
