import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  BLOCKED_GLOBALS, USER_CODE_LINE, buildWorkerSource, userLineFor,
  runScript, columnsOf, summarizeResult,
  FRAME_SANDBOX, FRAME_SCRIPT, buildFrameSrcdoc, isFrameMessage, spawnInFrame,
} from '../src/utils/scriptRuntime.js';

/**
 * Run the GENERATED worker source for real, against a fake `self`.
 *
 * Node has no Web Worker, and a test that only grepped the source string would
 * pass on a prelude that does not parse. This executes it, so a syntax error or
 * a broken message handler fails here rather than in the browser.
 */
function evalWorker(code, selfOverrides = {}) {
  const fakeSelf = {
    fetch: () => {}, importScripts: () => {}, XMLHttpRequest: function XHR() {}, WebSocket: function WS() {},
    ...selfOverrides,
  };
  const posted = [];
  fakeSelf.postMessage = (m) => posted.push(m);
  // new Function on purpose: executing the generated sandbox is the check.
  new Function('self', buildWorkerSource(code))(fakeSelf);
  return { self: fakeSelf, posted };
}
class DOMExceptionLike extends Error {
  constructor() { super('could not be cloned'); this.name = 'DataCloneError'; }
}

test('the prelude shadows the globals a script must not reach', () => {
  const { self } = evalWorker('return 1;');
  for (const name of BLOCKED_GLOBALS) {
    assert.equal(self[name], undefined, `${name} should be undefined inside the worker`);
  }
});

test('the prelude removes blocked globals from the prototype, not only shadows them', () => {
  // The failure this prevents: `Object.getPrototypeOf(self).fetch` handing the
  // original back, because a browser keeps fetch and importScripts on
  // WorkerGlobalScope.prototype and shadowing on self leaves those in place.
  const scopeProto = { fetch() {}, importScripts() {} };
  const self = Object.create(scopeProto);
  self.Worker = function Worker() {};
  new Function('self', buildWorkerSource('return 1;'))(self);
  assert.equal(Object.getPrototypeOf(self).fetch, undefined);
  assert.equal(Object.getPrototypeOf(self).importScripts, undefined);
  // A nested Worker would start with fresh, un-neutralised globals.
  assert.ok(BLOCKED_GLOBALS.includes('Worker'));
  assert.equal(self.Worker, undefined);
});

test('a script gets rows and its return value comes back', () => {
  const { self, posted } = evalWorker('return rows.filter(function (r) { return r.n > 1; });');
  self.onmessage({ data: { rows: [{ n: 1 }, { n: 2 }, { n: 3 }] } });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].ok, true);
  assert.deepEqual(posted[0].value, [{ n: 2 }, { n: 3 }]);
});

test('a script that throws reports the message instead of killing the worker', () => {
  const { self, posted } = evalWorker("throw new Error('column missing');");
  self.onmessage({ data: { rows: [] } });
  assert.equal(posted[0].ok, false);
  assert.equal(posted[0].error, 'column missing');
});

test('a value that cannot be cloned is described, not dropped', () => {
  // The failure this prevents: postMessage throws DataCloneError, the worker
  // posts nothing, and the UI sits on "Running…" forever.
  let calls = 0;
  const { self, posted } = evalWorker('return function () {};');
  const realPost = self.postMessage;
  self.postMessage = (m) => { if (calls++ === 0) throw new DOMExceptionLike(); realPost(m); };
  self.onmessage({ data: { rows: [] } });
  assert.equal(posted.length, 1);
  assert.equal(posted[0].unserialisable, true);
  assert.match(posted[0].text, /function/);
});

test('user code sits at the advertised line, so reported lines are the user\'s', () => {
  const source = buildWorkerSource('var a = 1;\nvar b = 2;');
  assert.equal(source.split('\n')[USER_CODE_LINE - 1], 'var a = 1;');
  assert.equal(userLineFor(USER_CODE_LINE + 1), 2);
  assert.equal(userLineFor(1), null);       // inside the prelude, not the user's fault
  assert.equal(userLineFor(undefined), null);
});

// --- runScript: the parts that need a worker, with the worker injected ---

function fakeWorker() {
  const w = { terminated: false, sent: [], terminate() { this.terminated = true; }, postMessage(m) { this.sent.push(m); } };
  return w;
}

test('a runaway script is terminated and resolves as an error rather than hanging', async () => {
  const w = fakeWorker();                       // never answers, like `while (true) {}`
  const r = await runScript('while (true) {}', [], { timeoutMs: 20, spawn: () => w });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.equal(w.terminated, true, 'the worker must actually be killed, not just abandoned');
  assert.match(r.error, /longer than 20 ms/);
});

test('a late message after a timeout cannot resolve the promise twice', async () => {
  const w = fakeWorker();
  const r = await runScript('x', [], { timeoutMs: 10, spawn: () => w });
  assert.equal(r.timedOut, true);
  w.onmessage({ data: { ok: true, value: [1] } });   // would throw if finish() were not guarded
});

test('the worker answer is what resolves, with rows handed over', async () => {
  const w = fakeWorker();
  const rows = [{ a: 1 }];
  const p = runScript('return rows;', rows, { timeoutMs: 500, spawn: () => w });
  assert.deepEqual(w.sent, [{ rows }]);
  w.onmessage({ data: { ok: true, value: rows, ms: 3 } });
  const r = await p;
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, rows);
  assert.equal(w.terminated, true, 'a finished worker must not be left running');
});

test('a syntax error arrives as an onerror with a line mapped back to the script', async () => {
  const w = fakeWorker();
  let defaultPrevented = false;
  const p = runScript('return (;', [], { timeoutMs: 500, spawn: () => w });
  w.onerror({ message: 'Unexpected token ;', lineno: USER_CODE_LINE, preventDefault() { defaultPrevented = true; } });
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(r.line, 1);
  assert.ok(defaultPrevented, 'not preventing the default makes this an unhandled error in the host page');
});

test('no Web Worker available is an honest error, not a crash', async () => {
  const r = await runScript('return 1;', [], { spawn: () => { throw new Error('Web Workers are not available here'); } });
  assert.equal(r.ok, false);
  assert.match(r.error, /Script runner unavailable: Web Workers are not available here/);
});

test('rows that cannot be cloned fail before the script runs', async () => {
  const w = fakeWorker();
  w.postMessage = () => { throw new Error('could not be cloned'); };
  const r = await runScript('return rows;', [{ f: () => {} }], { timeoutMs: 500, spawn: () => w });
  assert.equal(r.ok, false);
  assert.match(r.error, /Could not send rows/);
});

// --- the sandboxed frame: the boundary itself ---
//
// jsdom cannot enforce CSP or sandboxing, so these check the STRUCTURE that
// makes the browser enforce them: the policy in the frame, the exact sandbox
// tokens, the relay's sender-and-nonce check on both sides, and that stopping a
// run removes the frame (which is what kills the worker and its children).

const NONCE = 'a1'.repeat(16);

function hostPage() {
  return new JSDOM('<!doctype html><body></body>').window;
}

function directives(csp) {
  return Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v.sort()]));
}

test('the frame document carries a no-network CSP, in force before any script', () => {
  const doc = new JSDOM(buildFrameSrcdoc(NONCE)).window.document;
  const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
  assert.ok(meta, 'without the policy a recovered fetch reaches the local API');
  const d = directives(meta.getAttribute('content'));
  assert.deepEqual(d['default-src'], ["'none'"]);
  assert.deepEqual(d['connect-src'], ["'none'"]);
  assert.deepEqual(d['worker-src'], ['blob:']);
  assert.deepEqual(d['script-src'], ["'unsafe-inline'", 'blob:']);
  assert.ok(!meta.getAttribute('content').includes('unsafe-eval'));
  assert.equal(doc.querySelector('meta, script'), meta, 'a script ahead of the policy would run unrestricted');
  assert.equal(doc.querySelector('meta[name="run-nonce"]').getAttribute('content'), NONCE);
});

test('the frame script is the same text on every run, so a host CSP can allow it by hash', () => {
  // A srcdoc frame inherits the host page's CSP. Per-run script text would make
  // a hash-based script-src on the host impossible.
  const scriptOf = (nonce) => new JSDOM(buildFrameSrcdoc(nonce)).window.document.querySelector('script').textContent;
  assert.equal(scriptOf(NONCE), FRAME_SCRIPT);
  assert.equal(scriptOf('b2'.repeat(16)), FRAME_SCRIPT);
});

test('a run nonce that is not plain hex is refused, never spliced into the frame', () => {
  assert.throws(() => buildFrameSrcdoc('"</script>'), /hex/);
  assert.throws(() => buildFrameSrcdoc(''), /hex/);
});

test('the worker frame is sandboxed with allow-scripts and nothing else', () => {
  // allow-same-origin beside allow-scripts would give the frame the app's
  // origin back, and with it the ability to lift its own sandbox.
  assert.equal(FRAME_SANDBOX, 'allow-scripts');
  const win = hostPage();
  const w = spawnInFrame('return 1;', { document: win.document, nonce: NONCE });
  const frame = win.document.querySelector('iframe');
  assert.equal(frame, w.frame);
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
  assert.equal(frame.getAttribute('srcdoc'), buildFrameSrcdoc(NONCE));
  w.terminate();
  assert.equal(win.document.querySelector('iframe'), null);
});

test('only a message from this run\'s frame carrying this run\'s nonce resolves the run', async () => {
  const win = hostPage();
  let handle;
  const p = runScript('return 1;', [], {
    timeoutMs: 2000,
    spawn: (src) => (handle = spawnInFrame(src, { document: win.document, nonce: NONCE })),
  });
  let settled = false;
  p.then(() => { settled = true; });
  const post = (data, source) => win.dispatchEvent(new win.MessageEvent('message', { data, source }));
  const forged = { type: 'message', data: { ok: true, value: 'forged' } };

  const otherFrame = win.document.createElement('iframe');
  win.document.body.appendChild(otherFrame);
  post({ ...forged, nonce: NONCE }, otherFrame.contentWindow);             // right nonce, wrong sender
  post({ ...forged, nonce: 'b2'.repeat(16) }, handle.frame.contentWindow); // right sender, stale nonce
  post({ ...forged, nonce: NONCE }, null);                                 // no sender
  post('just a string', handle.frame.contentWindow);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(settled, false, 'a foreign or stale message resolved the run');

  post({ type: 'message', data: { ok: true, value: 2 }, nonce: NONCE }, handle.frame.contentWindow);
  const r = await p;
  assert.equal(r.ok, true);
  assert.equal(r.value, 2);
  assert.equal(win.document.querySelector('iframe:not([sandbox])'), otherFrame);
  assert.equal(win.document.querySelectorAll('iframe[sandbox]').length, 0, 'a finished run must not leave its frame behind');
});

test('a removed frame cannot be matched by a sender-less message', () => {
  // A removed frame's contentWindow is null in a browser; null === null must not pass.
  assert.equal(isFrameMessage({ source: null, data: { nonce: NONCE } }, null, NONCE), false);
});

test('a run that never answers is stopped by removing its frame', async () => {
  const win = hostPage();
  const r = await runScript('while (true) {}', [], {
    timeoutMs: 20,
    spawn: (src) => spawnInFrame(src, { document: win.document }),
  });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.equal(win.document.querySelector('iframe'), null, 'the frame, and with it the worker, must be gone');
});

test('the host sends source and rows only after the frame says it is ready', () => {
  const win = hostPage();
  const w = spawnInFrame('SOURCE', { document: win.document, nonce: NONCE });
  const sent = [];
  w.frame.contentWindow.postMessage = (m, target) => sent.push({ m, target });
  w.postMessage({ rows: [{ a: 1 }] });
  assert.deepEqual(sent, [], 'nothing can be relayed before the frame is listening');
  win.dispatchEvent(new win.MessageEvent('message', { data: { type: 'ready', nonce: NONCE }, source: w.frame.contentWindow }));
  assert.deepEqual(sent.map((s) => s.m), [
    { type: 'start', source: 'SOURCE', nonce: NONCE },
    { type: 'post', data: { rows: [{ a: 1 }] }, nonce: NONCE },
  ]);
  w.terminate();
});

test('rows that cannot be cloned still fail at once through the frame', async () => {
  // The failure this prevents: queued until "ready", the clone error would
  // surface inside a message listener and the run would sit until timeout.
  const win = hostPage();
  const r = await runScript('return rows;', [{ f: () => {} }], {
    timeoutMs: 2000,
    spawn: (src) => spawnInFrame(src, { document: win.document, nonce: NONCE }),
  });
  assert.equal(r.ok, false);
  assert.match(r.error, /Could not send rows/);
  assert.equal(win.document.querySelector('iframe'), null);
});

/** Execute the relay script from the frame document against fakes. */
function runRelay(nonce) {
  const frameDoc = new JSDOM(buildFrameSrcdoc(nonce)).window.document;
  const script = frameDoc.querySelector('script').textContent;
  const listeners = [];
  const up = [];
  const workers = [];
  const parent = { postMessage: (m, target) => up.push({ m, target }) };
  const frameWindow = { addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); } };
  class FakeWorker {
    constructor(url) { this.url = url; this.sent = []; workers.push(this); }
    postMessage(d) { this.sent.push(d); }
  }
  const fakeURL = { createObjectURL: () => 'blob:frame/1' };
  new Function('window', 'document', 'parent', 'Worker', 'URL', 'Blob', script)(frameWindow, frameDoc, parent, FakeWorker, fakeURL, Blob);
  const deliver = (data, source) => listeners.forEach((fn) => fn({ data, source }));
  return { up, workers, deliver, parent };
}

test('inside the frame, only the parent with the nonce can start or feed the worker', () => {
  const { up, workers, deliver, parent } = runRelay(NONCE);
  assert.deepEqual(up, [{ m: { type: 'ready', nonce: NONCE }, target: '*' }]);

  deliver({ type: 'start', source: 'x', nonce: NONCE }, { postMessage() {} }); // another window
  deliver({ type: 'start', source: 'x', nonce: 'c3'.repeat(16) }, parent);     // wrong nonce
  assert.equal(workers.length, 0, 'a foreign message started code in the frame');

  deliver({ type: 'start', source: 'x', nonce: NONCE }, parent);
  deliver({ type: 'start', source: 'y', nonce: NONCE }, parent);
  assert.equal(workers.length, 1, 'one frame runs one worker');
  assert.equal(workers[0].url, 'blob:frame/1');

  deliver({ type: 'post', data: { rows: [1] }, nonce: 'c3'.repeat(16) }, parent);
  deliver({ type: 'post', data: { rows: [2] }, nonce: NONCE }, parent);
  assert.deepEqual(workers[0].sent, [{ rows: [2] }]);

  workers[0].onmessage({ data: { ok: true, value: 5 } });
  workers[0].onerror({ message: 'boom', lineno: USER_CODE_LINE, preventDefault() {} });
  assert.deepEqual(up.slice(1).map((u) => u.m), [
    { type: 'message', data: { ok: true, value: 5 }, nonce: NONCE },
    { type: 'error', message: 'boom', lineno: USER_CODE_LINE, nonce: NONCE },
  ]);
});

// --- summarizeResult: what the UI is allowed to claim ---

test('columns are the union across ragged rows, in first-seen order', () => {
  assert.deepEqual(columnsOf([{ a: 1 }, { b: 2, a: 3 }, null, 7]), ['a', 'b']);
});

test('summarize distinguishes rows, scalars, nothing, and errors', () => {
  assert.equal(summarizeResult({ ok: false, error: 'boom', line: 4 }).kind, 'error');
  assert.equal(summarizeResult({ ok: false, error: 'boom', line: 4 }).line, 4);
  assert.equal(summarizeResult({ ok: true, value: null }).kind, 'empty');
  assert.equal(summarizeResult({ ok: true, value: 'a,b\n1,2' }).kind, 'scalar');
  assert.equal(summarizeResult({ ok: true, value: 42 }).text, '42');
  assert.equal(summarizeResult({ ok: true, value: { total: 3 } }).kind, 'scalar');

  const rows = summarizeResult({ ok: true, value: [{ a: 1 }, { b: 2 }] });
  assert.equal(rows.kind, 'rows');
  assert.deepEqual(rows.columns, ['a', 'b']);
  assert.equal(rows.count, 2);
});

test('an array of primitives is still shown as rows, under one column', () => {
  // The failure this prevents: `return rows.map(r => r.name)` rendering as
  // nothing because every element failed the "is an object" test.
  const s = summarizeResult({ ok: true, value: ['pump', 'valve'] });
  assert.equal(s.kind, 'rows');
  assert.deepEqual(s.columns, ['value']);
  assert.deepEqual(s.rows, [{ value: 'pump' }, { value: 'valve' }]);
});

test('an empty array is rows, not a scalar', () => {
  const s = summarizeResult({ ok: true, value: [] });
  assert.equal(s.kind, 'rows');
  assert.equal(s.count, 0);
});

test('an unserialisable return explains itself', () => {
  const s = summarizeResult({ ok: true, unserialisable: true, text: 'function () {}' });
  assert.equal(s.kind, 'unserialisable');
  assert.match(s.note, /cannot leave the sandbox/);
});
