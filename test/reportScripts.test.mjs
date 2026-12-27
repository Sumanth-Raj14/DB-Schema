import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker as NodeWorker } from 'node:worker_threads';
import {
  runJsScript, prepareSqlScript, runSqlScript, parseMongoQuery, createScriptLog,
  READ_ONLY_EXECUTION, mongoStages, runReportSource,
} from '../src/utils/reportScripts.js';
import { readOnlyStatement } from '../src/utils/readOnlySql.js';

/**
 * A real thread standing in for the browser's Web Worker.
 *
 * Node has no Web Worker, and a fake that never runs the code could not show
 * that fetch is gone or that a runaway loop is killed. worker_threads is a real
 * second thread with structured-clone messaging and a terminate() that stops
 * `while (true) {}`, so the generated sandbox runs for real here.
 *
 * BOOT gives the thread a browser-worker face: `self`, postMessage/onmessage,
 * and an importScripts on the global's PROTOTYPE, where a browser keeps it (and
 * where `delete` alone would not remove it). The generated source runs as its
 * own script so its 'use strict' directive takes effect.
 */
const BOOT = `
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');
globalThis.self = globalThis;
Object.getPrototypeOf(globalThis).importScripts = function importScripts() { return 'loaded'; };
globalThis.postMessage = (m) => parentPort.postMessage(m);
parentPort.on('message', (m) => self.onmessage({ data: m }));
try {
  vm.runInThisContext(workerData, { filename: 'worker.js' });
} catch (e) {
  const at = /worker\\.js:(\\d+)/.exec(String(e.stack));
  parentPort.postMessage({ __workerError: true, message: e.message, lineno: at ? Number(at[1]) : undefined });
}
`;

let spawned = 0;
function threadSpawn(source) {
  spawned += 1;
  const thread = new NodeWorker(BOOT, { eval: true, workerData: source });
  const w = {
    onmessage: null,
    onerror: null,
    terminated: false,
    postMessage: (m) => thread.postMessage(m),
    terminate() { this.terminated = true; thread.terminate(); },
  };
  thread.on('message', (data) => {
    // A browser reports a script that fails to compile as an ErrorEvent, not a message.
    if (data && data.__workerError) w.onerror?.({ message: data.message, lineno: data.lineno, preventDefault() {} });
    else w.onmessage?.({ data });
  });
  thread.on('error', (err) => w.onerror?.({ message: err.message, preventDefault() {} }));
  return w;
}

// --- SQL: the read-only gate runs before anything is sent ---

function spyExecute() {
  const sent = [];
  const execute = async (sql) => { sent.push(sql); return { success: true, rows: [{ n: sent.length }] }; };
  return { sent, execute };
}

test('a SQL script containing a write is refused and nothing is sent', async () => {
  const p = prepareSqlScript('DELETE FROM orders WHERE id = 1');
  assert.equal(p.ok, false);
  assert.deepEqual(p.statements, []);
  assert.match(p.reason, /only read/);

  const { sent, execute } = spyExecute();
  const r = await runSqlScript('DELETE FROM orders WHERE id = 1', execute);
  assert.equal(r.ok, false);
  assert.deepEqual(sent, [], 'a refused script must never reach execute');
});

test('one write among reads refuses the whole script, including the reads before it', async () => {
  const sql = 'SELECT * FROM a;\nSELECT * FROM b;\nUPDATE a SET x = 1;\nSELECT 1';
  const p = prepareSqlScript(sql);
  assert.equal(p.ok, false);
  assert.deepEqual(p.statements, []);
  assert.match(p.reason, /Statement 3 of 4/);

  const { sent, execute } = spyExecute();
  await runSqlScript(sql, execute);
  assert.deepEqual(sent, []);
});

test('writes hidden inside a read, or behind a session verb, are refused too', () => {
  for (const sql of [
    'WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d',
    'SELECT * INTO backup FROM t',
    'SET TRANSACTION READ WRITE; SELECT 1',
    'BEGIN; SELECT 1',
    'CALL purge()',
    'SELECT $$x$$',
  ]) {
    assert.equal(prepareSqlScript(sql).ok, false, sql);
  }
});

test('reads pass, write words in comments and strings do not count, and rows come from the last statement', async () => {
  const sql = "-- delete this later\nSELECT 'DROP TABLE x' AS s;\n/* update */ SELECT 2; -- trailing";
  const p = prepareSqlScript(sql);
  assert.equal(p.ok, true, p.reason);
  assert.equal(p.statements.length, 2);

  const { sent, execute } = spyExecute();
  const r = await runSqlScript(sql, execute);
  assert.equal(r.ok, true);
  assert.equal(sent.length, 2);
  assert.deepEqual(r.rows, [{ n: 2 }]);
});

test('an empty script is refused, and a failing statement stops the run', async () => {
  assert.equal(prepareSqlScript('  -- nothing\n').ok, false);
  assert.equal(prepareSqlScript(null).ok, false);

  const sent = [];
  const r = await runSqlScript('SELECT 1; SELECT 2', async (s) => {
    sent.push(s);
    if (sent.length === 1) throw new Error('relation does not exist');
    return { success: true, rows: [] };
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'relation does not exist');
  assert.equal(sent.length, 1);
});

test('the report gate IS the shared read-only check: whatever readOnlyStatement refuses, a report script refuses', () => {
  // Shapes only the stricter, two-readings check refuses. A private copy of
  // the old rules would approve them, which is the drift this guards against.
  const loneBackslash = String.raw`SELECT 'C:\' AS folder`;   // the string ends in different places per engine
  for (const sql of [
    loneBackslash,
    'SELECT 1 # trailing note',                // # is a comment to MySQL only
    "SELECT nextval('order_seq')",             // a read that advances a sequence
    'SELECT * FROM [odd]]name]',               // T-SQL brackets
  ]) {
    const shared = readOnlyStatement(sql);
    assert.equal(prepareSqlScript(sql).ok, shared.ok, sql);
  }
  assert.equal(prepareSqlScript(loneBackslash).ok, false);
  assert.equal(prepareSqlScript("SELECT nextval('order_seq')").ok, false);
  assert.equal(prepareSqlScript('SELECT name FROM parts WHERE qty > 3').ok, true);
});

test('every statement is sent asking for read-only execution, and execute cannot flip that for the next one', async () => {
  const seen = [];
  const r = await runSqlScript('SELECT 1; SELECT 2; SELECT 3', async (sql, opts) => {
    seen.push({ sql, allowWrite: opts?.allowWrite, frozen: Object.isFrozen(opts) });
    try { opts.allowWrite = true; } catch { /* frozen: the attempt is what is being tested */ }
    return { success: true, rows: [] };
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(seen.length, 3);
  for (const s of seen) {
    assert.equal(s.allowWrite, false, s.sql);
    assert.equal(s.frozen, true, s.sql);
  }
  assert.equal(READ_ONLY_EXECUTION.allowWrite, false);
});

// --- JavaScript: the B9 worker, for real ---

test('a JS script gets rows and params and returns plain data', async () => {
  const r = await runJsScript('return rows.filter(function (x) { return x.n > params.min; });', {
    rows: [{ n: 1 }, { n: 5 }], params: { min: 2 }, spawn: threadSpawn,
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.value, [{ n: 5 }]);
  assert.equal(typeof r.ms, 'number');
});

test('a JS script finds fetch and importScripts gone', async () => {
  const r = await runJsScript(
    'return [typeof fetch, typeof importScripts, typeof self.fetch, typeof self.importScripts, typeof XMLHttpRequest];',
    { spawn: threadSpawn },
  );
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.value, ['undefined', 'undefined', 'undefined', 'undefined', 'undefined']);

  const call = await runJsScript("return fetch('http://example.invalid/');", { spawn: threadSpawn });
  assert.equal(call.ok, false);
  assert.match(call.error, /not a function/);
});

test('a runaway JS script times out and its thread is terminated', async () => {
  let worker;
  const r = await runJsScript('while (true) {}', {
    timeoutMs: 150,
    spawn: (src) => (worker = threadSpawn(src)),
  });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.match(r.error, /longer than 150 ms/);
  assert.equal(worker.terminated, true);
});

test('a syntax error reports the user\'s own line, not the prefix\'s', async () => {
  const r = await runJsScript('var a = 1;\nreturn (;', { spawn: threadSpawn });
  assert.equal(r.ok, false);
  assert.equal(r.line, 2);
});

test('a function return value is an error, not silent text', async () => {
  const r = await runJsScript('return function () {};', { spawn: threadSpawn });
  assert.equal(r.ok, false);
  assert.match(r.error, /cannot leave the sandbox/);
});

// --- MongoDB ---

test('a Mongo JSON query is parsed as JSON without touching a worker', async () => {
  const before = spawned;
  const r = await parseMongoQuery('{ "status": "open", "qty": { "$gt": 5 } }', { spawn: threadSpawn });
  assert.deepEqual(r, { ok: true, kind: 'json', query: { status: 'open', qty: { $gt: 5 } }, error: '' });
  const pipe = await parseMongoQuery('[{ "$match": {} }]');
  assert.equal(pipe.ok, true);
  assert.equal(spawned, before);
});

test('malformed Mongo JSON returns a clear error instead of throwing', async () => {
  for (const text of ["{ status: 'open' }", '{ "a": 1,', '[1, 2']) {
    const r = await parseMongoQuery(text);
    assert.equal(r.ok, false, text);
    assert.equal(r.kind, 'json');
    assert.equal(r.query, null);
    assert.match(r.error, /not valid JSON/);
  }
  const empty = await parseMongoQuery('   ');
  assert.equal(empty.ok, false);
  assert.match(empty.error, /no query/);
});

test('a Mongo JavaScript query runs in the worker and sees params', async () => {
  const sources = [];
  const r = await parseMongoQuery("return { status: 'open', qty: { $gt: params.min } };", {
    params: { min: 3 },
    spawn: (src) => { sources.push(src); return threadSpawn(src); },
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.kind, 'js');
  assert.deepEqual(r.query, { status: 'open', qty: { $gt: 3 } });
  assert.equal(sources.length, 1, 'the JavaScript must go to the worker, not run here');
});

test('a Mongo JavaScript query that returns nothing, throws, or loops is an error', async () => {
  const none = await parseMongoQuery('var q = { a: 1 };', { spawn: threadSpawn });
  assert.equal(none.ok, false);
  assert.match(none.error, /forget "return"/);

  const thrown = await parseMongoQuery("throw new Error('bad date');", { spawn: threadSpawn });
  assert.equal(thrown.ok, false);
  assert.equal(thrown.error, 'bad date');

  const loop = await parseMongoQuery('for (;;) {}', { timeoutMs: 150, spawn: threadSpawn });
  assert.equal(loop.ok, false);
  assert.match(loop.error, /longer than 150 ms/);
});

test('a Mongo filter becomes one $match; a pipeline keeps its stages; a malformed stage is an error', () => {
  assert.deepEqual(mongoStages({ status: 'open' }), { ok: true, stages: [{ op: '$match', spec: { status: 'open' } }], error: '' });
  assert.deepEqual(mongoStages([{ $match: { a: 1 } }, { $limit: 5 }]).stages, [{ op: '$match', spec: { a: 1 } }, { op: '$limit', spec: 5 }]);
  const two = mongoStages([{ $match: {}, $sort: { a: 1 } }]);
  assert.equal(two.ok, false);
  assert.match(two.error, /stage 1 must name exactly one operator/);
  assert.equal(mongoStages([5]).ok, false);
  assert.equal(mongoStages('text').ok, false);
});

// --- one entry point per data-source kind ---

test('a SQL data source refuses a write before execute is called, and reads its columns from the driver', async () => {
  const sent = [];
  const execute = async (sql, opts) => { sent.push([sql, opts]); return { success: true, rows: [{ b: 2, a: 1 }], fields: ['a', 'b'] }; };
  const refused = await runReportSource('sql', 'DELETE FROM parts', { execute });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /only read/);
  assert.deepEqual(sent, []);

  const ok = await runReportSource('sql', 'SELECT a, b FROM parts', { execute });
  assert.equal(ok.ok, true, ok.error);
  assert.deepEqual(ok.rows, [{ b: 2, a: 1 }]);
  assert.deepEqual(ok.columns, ['a', 'b'], "the driver's column order, not the row's key order");
  assert.equal(sent[0][1].allowWrite, false);

  const noConn = await runReportSource('sql', 'SELECT 1', {});
  assert.match(noConn.error, /Choose a connection/);
});

test('a Mongo data source sends stages to aggregate and takes its rows', async () => {
  const calls = [];
  const aggregate = async (stages) => { calls.push(stages); return { success: true, rows: [{ item: 'Washer' }, 'not a row'] }; };
  const r = await runReportSource('mongo', '{ "status": "open" }', { aggregate });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(calls, [[{ op: '$match', spec: { status: 'open' } }]]);
  assert.deepEqual(r.rows, [{ item: 'Washer' }]);
  assert.deepEqual(r.columns, ['item']);

  const failed = await runReportSource('mongo', '{ "a": 1 }', { aggregate: async () => ({ success: false, error: 'not a MongoDB connection' }) });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'not a MongoDB connection');
  const bad = await runReportSource('mongo', '{ nope', { aggregate });
  assert.match(bad.error, /not valid JSON/);
  assert.equal(calls.length, 1, 'a query that does not parse is never sent');
});

test('a JavaScript data source must return rows, and sees the current rows and params', async () => {
  const r = await runReportSource('js', 'return rows.map(function (x) { return { item: x.item, min: params.min }; });', {
    rows: [{ item: 'Bolt' }], params: { min: 2 }, spawn: threadSpawn,
  });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.rows, [{ item: 'Bolt', min: 2 }]);
  assert.deepEqual(r.columns, ['item', 'min']);

  const notRows = await runReportSource('js', 'return 42;', { spawn: threadSpawn });
  assert.equal(notRows.ok, false);
  assert.match(notRows.error, /array of objects/);
  assert.match((await runReportSource('perl', 'x')).error, /Unknown data source/);
});

// --- the run log ---

test('the script log records runs, caps at its limit, and clears', () => {
  const log = createScriptLog({ limit: 3 });
  for (let i = 1; i <= 5; i++) log.record({ kind: 'sql', code: `SELECT ${i}`, ok: i !== 4, ms: i, error: 'nope' });
  const e = log.entries();
  assert.deepEqual(e.map((x) => x.code), ['SELECT 3', 'SELECT 4', 'SELECT 5']);
  assert.equal(e[1].ok, false);
  assert.equal(e[1].error, 'nope');
  assert.equal(e[0].error, '', 'a successful run carries no error');
  assert.ok(!Number.isNaN(Date.parse(e[0].at)));

  e.pop();
  assert.equal(log.entries().length, 3, 'entries() is a copy');

  assert.equal(log.record({ kind: 'js', code: 'x'.repeat(2000), ok: true }).code.length, 500);
  log.clear();
  assert.deepEqual(log.entries(), []);
  assert.equal(createScriptLog({ limit: 'junk' }).record({}).ok, false);
});

test('report SQL is checked with the connection engine the server will use', async () => {
  const tsql = "SELECT REPLACE(path, '\\', '/') AS p FROM files";
  assert.equal(prepareSqlScript(tsql).ok, false, 'engine unknown: every quirk is on');
  assert.equal(prepareSqlScript(tsql, { kind: 'mssql' }).ok, true);
  const seen = [];
  const r = await runReportSource('sql', tsql, { engineKind: 'mssql', execute: async (s) => { seen.push(s); return { success: true, rows: [{ p: 'a/b' }] }; } });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(seen, [tsql]);
});
