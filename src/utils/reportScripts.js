/**
 * reportScripts.js — the scripts a report runs to get its rows: JavaScript,
 * SQL, or a MongoDB query.
 *
 * A report is something people re-run casually, often one somebody else wrote.
 * So each kind goes through the gate the app already trusts rather than a new
 * one:
 *   JavaScript  the B9 Web Worker (scriptRuntime.runScript): no DOM, no app
 *               state, a hard timeout that terminates the thread.
 *   SQL         readOnlySql.readOnlyStatement, statement by statement, BEFORE
 *               anything is sent — the very function the server's write gate
 *               re-exports, so a tightening there is a tightening here. And every
 *               statement is then sent asking for READ-ONLY execution, so the
 *               engine's own read-only session stays the backstop for the day
 *               the lexical check is wrong.
 *   MongoDB     JSON is parsed as JSON. JavaScript goes through the same worker:
 *               nothing here evals on the main thread.
 */
import { runScript, columnsOf } from './scriptRuntime.js';
import { splitStatements } from './sqlInspect.js';
import { readOnlyStatement } from './readOnlySql.js';

/**
 * Prepended to report JavaScript so the script sees `rows` AND `params`.
 * runScript hands its user function one argument, so both travel in it and are
 * unpacked here. They cross by structured clone, never by being spliced into
 * the source as text, so a parameter value cannot become code.
 *
 * No newline on purpose: the prefix shares the user's first line, so the line
 * numbers runScript maps errors back to stay the user's own.
 */
const JS_PREFIX = 'var params = (rows && rows.params) || {}; rows = (rows && rows.rows) || []; ';

/**
 * Run report JavaScript in the sandboxed worker. `code` is a function body that
 * sees `rows` and `params` and returns a value. Always resolves.
 *
 * `spawn` exists only so tests can supply a worker where there is no Web Worker.
 *
 * @returns {Promise<{ ok, value, error, ms, timedOut?, line? }>}
 */
export async function runJsScript(code, { rows = [], params = {}, timeoutMs = 2000, spawn } = {}) {
  const r = await runScript(JS_PREFIX + String(code ?? ''), { rows, params }, { timeoutMs, spawn });
  // A function or a circular object cannot feed a report; summarizeResult's
  // "show it as text" fallback suits the scratch editor, not a data source.
  if (r.ok && r.unserialisable) {
    return { ok: false, value: undefined, error: 'The script returned something that cannot leave the sandbox (a function, a Symbol or a circular object). Return plain data.', ms: r.ms };
  }
  return {
    ok: !!r.ok,
    value: r.ok ? r.value : undefined,
    error: r.ok ? '' : (r.error || 'The script failed.'),
    ms: r.ms,
    ...(r.timedOut ? { timedOut: true } : {}),
    ...(r.line != null ? { line: r.line } : {}),
  };
}

/**
 * Check a report SQL script. Every statement must pass readOnlyStatement (the
 * shared, two-readings check in readOnlySql.js — no copy of its rules lives
 * here), and one refusal refuses the whole script: running the reads that come
 * before a DELETE and then stopping would still leave the user believing the
 * script ran.
 *
 * `kind` is the connection's engine kind (see readOnlyStatement), the same one
 * the server checks with, so the two never disagree about a literal.
 *
 * @returns {{ ok: boolean, statements: string[], reason: string }}
 *   statements is empty whenever ok is false, so a caller cannot send a part.
 */
export function prepareSqlScript(sql, { kind } = {}) {
  // Comment-only fragments (`SELECT 1; -- done`) are not statements, and the
  // gate would call them "no statement to run".
  const parts = splitStatements(String(sql ?? '')).filter((s) => s.masked.trim());
  if (parts.length === 0) return { ok: false, statements: [], reason: 'There is no statement to run.' };
  for (let i = 0; i < parts.length; i++) {
    const check = readOnlyStatement(parts[i].text, { kind });
    if (!check.ok) {
      const preview = parts[i].text.replace(/\s+/g, ' ').slice(0, 60);
      return {
        ok: false,
        statements: [],
        reason: `Report scripts may only read. Statement ${i + 1} of ${parts.length} ("${preview}") is not a plain read, so nothing was run.`,
      };
    }
  }
  return { ok: true, statements: parts.map((p) => p.text), reason: '' };
}

/**
 * What runSqlScript hands `execute` with every statement. Frozen, and the same
 * object every time, so one `execute` cannot flip it to a write for the next
 * statement. `allowWrite: false` is what api.executeQuery reads: the server then
 * runs the statement in a read-only session even when it was started with
 * ALLOW_DB_WRITES=1.
 */
export const READ_ONLY_EXECUTION = Object.freeze({ allowWrite: false });

/**
 * Run a report SQL script through `execute(statement, options)` — the designer
 * passes `(s, o) => api.executeQuery(connectionId, s, o)`. The gate runs first,
 * so a refused script never reaches `execute` at all. Each statement is sent on
 * its own, which is what makes the per-statement check sound: the engine never
 * sees two statements as one text. `options` is always READ_ONLY_EXECUTION.
 * Statements run in order and stop at the first failure; the report's rows are
 * the LAST statement's rows, as in a script editor.
 *
 * @returns {Promise<{ ok, error, rows, results, ms }>}
 */
export async function runSqlScript(sql, execute, { kind } = {}) {
  const t0 = Date.now();
  const prep = prepareSqlScript(sql, { kind });
  if (!prep.ok) return { ok: false, error: prep.reason, rows: [], results: [], ms: 0 };
  const results = [];
  for (const statement of prep.statements) {
    let r;
    try { r = await execute(statement, READ_ONLY_EXECUTION); } catch (e) { r = { success: false, error: e?.message || String(e) }; }
    results.push({ sql: statement, ...r });
    if (!r || r.success === false) {
      return { ok: false, error: r?.error || 'The statement failed.', rows: [], results, ms: Date.now() - t0 };
    }
  }
  return { ok: true, error: '', rows: results[results.length - 1].rows || [], results, ms: Date.now() - t0 };
}

const isQuery = (v) => v !== null && typeof v === 'object';

/**
 * A report's MongoDB query, as JSON or as JavaScript.
 *
 * Text starting with `{` or `[` is JSON; anything else is a JavaScript function
 * body that returns the query (and sees `params`). Deciding by the first
 * character rather than "try JSON, fall back to JS" is what keeps a typo in a
 * JSON query an error about JSON, instead of a confusing JavaScript error about
 * a query nobody meant as JavaScript.
 *
 * Async because the JavaScript kind runs in the worker. Always resolves.
 *
 * @returns {Promise<{ ok, kind: 'json'|'js'|null, query, error }>}
 */
export async function parseMongoQuery(text, { params = {}, timeoutMs = 2000, spawn } = {}) {
  const src = String(text ?? '').trim();
  if (!src) return { ok: false, kind: null, query: null, error: 'There is no query.' };

  if (src[0] === '{' || src[0] === '[') {
    try {
      return { ok: true, kind: 'json', query: JSON.parse(src), error: '' };
    } catch (e) {
      return {
        ok: false, kind: 'json', query: null,
        error: `The query is not valid JSON: ${e.message}. Keys and strings need double quotes; to write JavaScript instead, start with "return".`,
      };
    }
  }

  const r = await runJsScript(src, { params, timeoutMs, spawn });
  if (!r.ok) return { ok: false, kind: 'js', query: null, error: r.error };
  if (!isQuery(r.value)) {
    return { ok: false, kind: 'js', query: null, error: 'The script must return the query: an object, or an array for a pipeline. Did it forget "return"?' };
  }
  return { ok: true, kind: 'js', query: r.value, error: '' };
}

const isRow = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * A parsed Mongo query as the stages the server's read-only `aggregate` op
 * takes: a filter object is one $match, an array is a pipeline whose every
 * stage names exactly one operator. Which operators are allowed is the
 * server's call (mongoTools.STAGE_OPS has no $out or $merge), not repeated here.
 *
 * @returns {{ ok: boolean, stages: {op, spec}[], error: string }}
 */
export function mongoStages(query) {
  if (isRow(query)) return { ok: true, stages: [{ op: '$match', spec: query }], error: '' };
  if (!Array.isArray(query)) return { ok: false, stages: [], error: 'The query must be a filter object or a pipeline array.' };
  const stages = [];
  for (let i = 0; i < query.length; i++) {
    const keys = isRow(query[i]) ? Object.keys(query[i]) : [];
    if (keys.length !== 1) {
      return { ok: false, stages: [], error: `Pipeline stage ${i + 1} must name exactly one operator, like { "$match": { … } }.` };
    }
    stages.push({ op: keys[0], spec: query[i][keys[0]] });
  }
  return { ok: true, stages, error: '' };
}

/** Column names from a driver's `fields` (names, or { name }), else from the rows themselves. */
function columnsFrom(fields, rows) {
  const names = Array.isArray(fields) ? fields.map((f) => (typeof f === 'string' ? f : f?.name)).filter((n) => typeof n === 'string' && n) : [];
  return names.length ? names : columnsOf(rows);
}

/**
 * Get a report's rows from one data source: 'js' (the sandboxed worker, which
 * sees the current `rows` and `params`), 'sql' (runSqlScript through
 * `execute`) or 'mongo' (parseMongoQuery, then `aggregate(stages)`). The
 * designer supplies `execute` and `aggregate` as thin wrappers over the api,
 * so nothing here talks to a server itself. Always resolves.
 *
 * @returns {Promise<{ ok, error, rows: object[], columns: string[], ms, timedOut? }>}
 */
export async function runReportSource(kind, code, { rows = [], params = {}, execute, aggregate, timeoutMs, spawn, engineKind } = {}) {
  const t0 = Date.now();
  const fail = (error, extra = {}) => ({ ok: false, error, rows: [], columns: [], ms: Date.now() - t0, ...extra });
  const done = (out, fields) => ({ ok: true, error: '', rows: out, columns: columnsFrom(fields, out), ms: Date.now() - t0 });

  if (kind === 'js') {
    const r = await runJsScript(code, { rows, params, timeoutMs, spawn });
    if (!r.ok) return fail(r.error, r.timedOut ? { timedOut: true } : {});
    if (!Array.isArray(r.value) || !r.value.every(isRow)) {
      return fail('The script must return the report rows: an array of objects, e.g. return rows.filter(…).');
    }
    return done(r.value);
  }
  if (kind === 'sql') {
    if (typeof execute !== 'function') return fail('Choose a connection to run the SQL against.');
    const r = await runSqlScript(code, execute, { kind: engineKind });
    if (!r.ok) return fail(r.error);
    return done(r.rows, r.results.at(-1)?.fields);
  }
  if (kind === 'mongo') {
    if (typeof aggregate !== 'function') return fail('Choose a MongoDB connection and a collection.');
    const q = await parseMongoQuery(code, { params, timeoutMs, spawn });
    if (!q.ok) return fail(q.error);
    const s = mongoStages(q.query);
    if (!s.ok) return fail(s.error);
    let r;
    try { r = await aggregate(s.stages); } catch (e) { r = { success: false, error: e?.message || String(e) }; }
    if (!r || r.success === false) return fail(r?.error || 'The query failed.');
    return done(Array.isArray(r.rows) ? r.rows.filter(isRow) : []);
  }
  return fail(`Unknown data source "${kind}".`);
}

/**
 * An in-memory log of script runs, newest last, capped at `limit` (oldest
 * dropped). The code is cut to 500 characters: a log entry is for "which script
 * was this", and the 100th copy of a 5 MB script is the memory a designer tab
 * cannot spare.
 */
export function createScriptLog({ limit = 100 } = {}) {
  const cap = Math.max(1, Math.floor(Number(limit)) || 100);
  let list = [];
  return {
    record({ kind, code, ok, ms, error, timedOut } = {}) {
      const entry = {
        at: new Date().toISOString(),
        kind: String(kind ?? ''),
        ok: !!ok,
        ms: Number.isFinite(ms) ? ms : 0,
        error: ok ? '' : String(error ?? ''),
        timedOut: !!timedOut,
        code: String(code ?? '').slice(0, 500),
      };
      list.push(entry);
      if (list.length > cap) list = list.slice(list.length - cap);
      return entry;
    },
    entries: () => list.slice(),
    clear() { list = []; },
  };
}
