/**
 * snippets.js — live templates for the SQL editor.
 *
 * The same dozen statements get retyped every day: a paginated select, a
 * conditional insert, a window function nobody remembers the syntax of. Every
 * competing editor has a snippet library; this had none, so the workaround was
 * a text file on the side.
 *
 * A snippet is text with placeholders. The two things that make one useful
 * rather than a glorified paste:
 *
 *   - a placeholder can REPEAT. Typing a table name once and having it appear
 *     in the FROM, the WHERE and the ORDER BY is most of the value.
 *   - the caret ends up somewhere sensible. `$0` says where; without it you
 *     land at the end and have to navigate back into the statement.
 *
 * Syntax, deliberately the same as every editor people already use:
 *
 *   ${table}            a named placeholder
 *   ${table:orders}     with a default
 *   ${1:first}          numbered, so tab order is explicit
 *   $0                  where the caret ends up
 *   \${literal}         an escaped brace, for a snippet about placeholders
 *
 * A snippet may also name the engines it is for (`engines: ['postgres']`) —
 * see the scoping section near the bottom.
 */

// Extension included: the server and `node --test` load this graph under plain
// Node ESM, which does not resolve extensionless paths the way Vite does.
import { CATALOG, CATALOG_BY_TYPE } from './engineCatalog.js';

/**
 * Pull the placeholders out of a template, in tab order.
 *
 * Numbered placeholders come first in numeric order, then named ones in the
 * order they appear — which is what every editor does, and what people expect
 * when they press Tab.
 */
export function parsePlaceholders(template) {
  const found = new Map();
  let caret = false;

  for (const m of tokens(template)) {
    if (m.kind === 'caret') { caret = true; continue; }
    if (m.kind !== 'placeholder') continue;
    const existing = found.get(m.name);
    if (existing) {
      existing.count += 1;
      // A default given at any occurrence applies to all of them; the first one
      // wins, so a later bare ${table} does not blank it.
      if (!existing.default && m.default) existing.default = m.default;
      continue;
    }
    found.set(m.name, {
      name: m.name,
      default: m.default || '',
      numbered: /^\d+$/.test(m.name),
      order: found.size,
      count: 1,
    });
  }

  const list = [...found.values()];
  list.sort((a, b) => {
    if (a.numbered && b.numbered) return Number(a.name) - Number(b.name);
    if (a.numbered !== b.numbered) return a.numbered ? -1 : 1;
    return a.order - b.order;
  });
  return { placeholders: list, hasCaret: caret };
}

/**
 * Walk a template, yielding literal text, placeholders and the caret marker.
 * One pass, so an escaped brace cannot be mistaken for a placeholder.
 */
function* tokens(template) {
  const src = String(template ?? '');
  let i = 0;
  let literal = '';

  const flush = function* () {
    if (literal) { yield { kind: 'text', text: literal }; literal = ''; }
  };

  while (i < src.length) {
    // An escaped placeholder: \${...} is the literal text ${...}.
    if (src[i] === '\\' && src[i + 1] === '$') { literal += '$'; i += 2; continue; }

    if (src[i] === '$' && src[i + 1] === '{') {
      const end = src.indexOf('}', i + 2);
      if (end !== -1) {
        const body = src.slice(i + 2, end);
        const colon = body.indexOf(':');
        const name = colon === -1 ? body : body.slice(0, colon);
        if (name.trim()) {
          yield* flush();
          yield {
            kind: 'placeholder',
            name: name.trim(),
            default: colon === -1 ? '' : body.slice(colon + 1),
          };
          i = end + 1;
          continue;
        }
      }
    }
    if (src[i] === '$' && src[i + 1] === '0') {
      yield* flush();
      yield { kind: 'caret' };
      i += 2;
      continue;
    }
    literal += src[i];
    i += 1;
  }
  yield* flush();
}

/**
 * Fill a template in.
 *
 * @returns {{text, caret}}  `caret` is the offset to put the cursor at, or the
 *   end of the text when the snippet did not say.
 */
export function expand(template, values = {}) {
  let text = '';
  let caret = null;

  for (const t of tokens(template)) {
    if (t.kind === 'text') { text += t.text; continue; }
    if (t.kind === 'caret') { if (caret === null) caret = text.length; continue; }
    const given = values[t.name];
    // An empty string is a deliberate answer and must not fall through to the
    // default; only a genuinely absent value does.
    text += (given === undefined || given === null) ? (t.default || '') : String(given);
  }
  return { text, caret: caret === null ? text.length : caret };
}

/**
 * The same template in CodeMirror's snippet syntax, so Tab moves between the blanks. A blank
 * the picker already filled with something else is plain text; the rest stay blanks, in the
 * order parsePlaceholders gives, and the caret ($0, or the end) comes last.
 */
export function editorSnippet(template, values = {}) {
  const order = parsePlaceholders(template).placeholders;
  const literal = (s) => s.replace(/[{}]/g, '\\$&');
  const end = '${999}';
  let out = '';
  let caret = false;
  for (const t of tokens(template)) {
    if (t.kind === 'text') { out += literal(t.text); continue; }
    if (t.kind === 'caret') { if (!caret) out += end; caret = true; continue; }
    const i = order.findIndex((p) => p.name === t.name);
    const fallback = order[i].default;   // the first default given serves every copy
    const given = values[t.name];
    if ((given != null && given !== fallback) || /[{}]/.test(fallback)) out += literal(String(given ?? fallback));
    else out += `\${${i + 1}:${fallback || (order[i].numbered ? '' : t.name)}}`;
  }
  return caret ? out : out + end;
}

/** The values a snippet would use with nothing supplied. */
export function defaultValues(template) {
  const out = {};
  for (const p of parsePlaceholders(template).placeholders) out[p.name] = p.default;
  return out;
}

/**
 * Where each placeholder ends up in the expanded text.
 *
 * Needed for tab-through: after inserting, the editor selects the first
 * placeholder's text so typing replaces it.
 */
export function placeholderRanges(template, values = {}) {
  const ranges = [];
  let at = 0;
  for (const t of tokens(template)) {
    if (t.kind === 'caret') continue;
    if (t.kind === 'text') { at += t.text.length; continue; }
    const given = values[t.name];
    const value = (given === undefined || given === null) ? (t.default || '') : String(given);
    ranges.push({ name: t.name, start: at, end: at + value.length });
    at += value.length;
  }
  return ranges;
}

/* ── the library ───────────────────────────────────────────────────────── */

/**
 * The snippets that ship.
 *
 * Chosen for things people genuinely retype rather than things that
 * demonstrate SQL: the syntax nobody remembers (window functions, lateral
 * joins, recursive CTEs) and the statements that are dangerous to get wrong
 * (a keyed UPDATE, a conditional insert).
 */
export const BUILTIN_SNIPPETS = [
  {
    id: 'sel', prefix: 'sel', label: 'Select with filter and limit',
    body: 'SELECT *\n  FROM ${table}\n WHERE ${column} = ${value}\n LIMIT ${limit:100};$0',
  },
  {
    id: 'page', prefix: 'page', label: 'Paginated select',
    body: 'SELECT *\n  FROM ${table}\n ORDER BY ${order_by:id}\n LIMIT ${limit:50} OFFSET ${offset:0};$0',
  },
  {
    id: 'cnt', prefix: 'cnt', label: 'Count by group',
    body: 'SELECT ${column}, count(*) AS n\n  FROM ${table}\n GROUP BY ${column}\n ORDER BY n DESC;$0',
  },
  {
    id: 'upd', prefix: 'upd', label: 'Update, keyed',
    // The WHERE is part of the template on purpose: a snippet that produced an
    // unkeyed UPDATE would be a trap.
    body: 'UPDATE ${table}\n   SET ${column} = ${value}\n WHERE ${key:id} = ${key_value};$0',
  },
  {
    id: 'ins', prefix: 'ins', label: 'Insert',
    body: 'INSERT INTO ${table} (${columns})\nVALUES (${values});$0',
  },
  {
    id: 'upsert', prefix: 'upsert', label: 'Insert or update (Postgres/SQLite)',
    body: 'INSERT INTO ${table} (${columns})\nVALUES (${values})\nON CONFLICT (${key:id}) DO UPDATE\n   SET ${column} = EXCLUDED.${column};$0',
  },
  {
    id: 'cte', prefix: 'cte', label: 'Common table expression',
    body: 'WITH ${name:t} AS (\n  SELECT *\n    FROM ${table}\n   WHERE ${condition:true}\n)\nSELECT * FROM ${name:t};$0',
  },
  {
    id: 'rec', prefix: 'rec', label: 'Recursive CTE',
    body: 'WITH RECURSIVE ${name:tree} AS (\n  SELECT ${id:id}, ${parent:parent_id}, 1 AS depth\n    FROM ${table}\n   WHERE ${parent:parent_id} IS NULL\n  UNION ALL\n  SELECT c.${id:id}, c.${parent:parent_id}, p.depth + 1\n    FROM ${table} c\n    JOIN ${name:tree} p ON c.${parent:parent_id} = p.${id:id}\n)\nSELECT * FROM ${name:tree} ORDER BY depth;$0',
  },
  {
    id: 'win', prefix: 'win', label: 'Window function: rank within a group',
    body: 'SELECT *,\n       row_number() OVER (PARTITION BY ${partition} ORDER BY ${order_by} DESC) AS rn\n  FROM ${table};$0',
  },
  {
    id: 'bucket', prefix: 'bucket', label: 'Average per hour (TimescaleDB)', engines: ['postgres'],
    body: "SELECT time_bucket('${every:1 hour}', ${time:time}) AS bucket, avg(${value:value}) AS average\nFROM ${table}\nWHERE ${time:time} > now() - INTERVAL '${range:1 day}'\nGROUP BY bucket\nORDER BY bucket$0",
  },
  {
    id: 'sample', prefix: 'sample', label: 'Average per hour (QuestDB)', engines: ['questdb'],
    body: "SELECT ${time:timestamp}, avg(${value:value}) AS average\nFROM ${table}\nWHERE ${time:timestamp} > dateadd('d', -1, now())\nSAMPLE BY ${every:1h}$0",
  },
  {
    id: 'latest', prefix: 'latest', label: 'Newest row of each series (QuestDB)', engines: ['questdb'],
    body: 'SELECT * FROM ${table}\nLATEST ON ${time:timestamp} PARTITION BY ${series:symbol}$0',
  },
  {
    id: 'groupby', prefix: 'groupby', label: 'Average per minute (InfluxQL)', engines: ['influxdb'],
    body: 'SELECT MEAN("${field:value}") FROM "${measurement}"\nWHERE time > now() - ${range:1h}\nGROUP BY time(${every:1m}) fill(none)$0',
  },
  {
    id: 'flux', prefix: 'flux', label: 'Average per minute (Flux)', engines: ['influxdb'],
    body: 'from(bucket: "${bucket}")\n  |> range(start: -${range:1h})\n  |> filter(fn: (r) => r._measurement == "${measurement}" and r._field == "${field:value}")\n  |> aggregateWindow(every: ${every:1m}, fn: mean, createEmpty: false)$0',
  },
  {
    id: 'rate', prefix: 'rate', label: 'Increase per second of a counter (PromQL)', engines: ['prometheus'],
    body: 'sum by (${label:job}) (rate(${metric}[${window:5m}]))$0',
  },
  {
    id: 'avgover', prefix: 'avgover', label: 'Average over the last hour (PromQL)', engines: ['prometheus'],
    body: 'avg_over_time(${metric}[${window:1h}])$0',
  },
  {
    id: 'dup', prefix: 'dup', label: 'Find duplicates',
    body: 'SELECT ${column}, count(*) AS n\n  FROM ${table}\n GROUP BY ${column}\nHAVING count(*) > 1\n ORDER BY n DESC;$0',
  },
  {
    id: 'join', prefix: 'join', label: 'Join two tables',
    body: 'SELECT a.*, b.*\n  FROM ${left} a\n  JOIN ${right} b ON b.${right_key:id} = a.${left_key}\n WHERE ${condition:true};$0',
  },
  {
    id: 'orphan', prefix: 'orphan', label: 'Rows with no matching parent',
    body: 'SELECT c.*\n  FROM ${child} c\n  LEFT JOIN ${parent} p ON p.${parent_key:id} = c.${child_key}\n WHERE p.${parent_key:id} IS NULL;$0',
  },
];

/**
 * Snippets whose prefix starts with what has been typed.
 *
 * The list is a parameter so the caller can hand in an already-scoped set:
 * `matchPrefix(typed, snippetsFor(engine, allSnippets()))`. Filtering here
 * instead would mean this function needed to know about connections.
 */
export function matchPrefix(typed, snippets = BUILTIN_SNIPPETS) {
  const t = String(typed ?? '').trim().toLowerCase();
  if (!t) return [];
  return snippets.filter((s) => s.prefix.toLowerCase().startsWith(t)
    || s.label.toLowerCase().includes(t));
}

/* ── engine scoping ────────────────────────────────────────────────────── */

/*
 * A snippet written against Postgres is noise on a MySQL connection, so a
 * snippet may declare `engines: ['postgres', 'mysql']`.
 *
 * Two rules carry the whole design:
 *
 *   - no `engines` means every engine. Every snippet saved before this feature
 *     existed has no such field, and they must keep appearing untouched; making
 *     absence mean "nowhere" would empty everyone's library on upgrade.
 *   - an engine we cannot name does not filter. The picker going blank reads as
 *     a broken feature, not as a filter working, so when there is no connection
 *     yet — or the connection's engine is one this build does not model — every
 *     snippet is shown.
 */

const KNOWN_KINDS = new Set(CATALOG.map((e) => e.kind));

/**
 * Normalise whatever the caller had to hand into a catalogue `kind`.
 *
 * Both an engine TYPE ('supabase') and a kind ('postgres') are accepted on
 * purpose: this codebase has already shipped one bug from matching the wrong
 * one of the two, and the call site usually holds the type. An unrecognised
 * value returns '' — the caller reads that as "do not filter".
 */
function kindOf(engine) {
  const e = String(engine ?? '').trim().toLowerCase();
  if (!e) return '';
  return CATALOG_BY_TYPE[e]?.kind || (KNOWN_KINDS.has(e) ? e : '');
}

/**
 * Clean up whatever came in as `engines`.
 *
 * The field arrives from a free-text form and from imported workspaces, so a
 * comma-separated string is as likely as an array. Values naming no known
 * engine are dropped, which is why a scope of nothing but typos reads as no
 * scope: a snippet visible everywhere is a nuisance, one hidden everywhere
 * looks like data loss.
 */
function normaliseEngines(value) {
  const list = Array.isArray(value) ? value : String(value ?? '').split(',');
  return [...new Set(list.map(kindOf).filter(Boolean))];
}

/** Does this snippet apply to the engine in front of us? */
export function appliesTo(engine, snippet) {
  // Normalised on read as well as on write: a snippet can reach storage by
  // routes that never passed through saveSnippet — a workspace import, a
  // hand-edited localStorage — and the two paths must agree on what a scope
  // means or a snippet shows up in the picker and not in the prefix search.
  const only = normaliseEngines(snippet?.engines);
  if (!only.length) return true;
  const kind = kindOf(engine);
  if (!kind) return true;
  return only.includes(kind);
}

/** The snippets that apply to this engine. */
export function snippetsFor(engine, snippets = BUILTIN_SNIPPETS) {
  return (snippets || []).filter((s) => appliesTo(engine, s));
}

/**
 * How many the scope is hiding.
 *
 * The picker shows this count because a snippet that silently disappears reads
 * as lost data: the user goes hunting through their library rather than
 * noticing that the engine filter is doing it.
 */
export function hiddenCount(engine, snippets = BUILTIN_SNIPPETS) {
  const list = snippets || [];
  return list.length - snippetsFor(engine, list).length;
}

/* ── the user's own ────────────────────────────────────────────────────── */

const KEY = 'bbf_sql_snippets';

/** Read the saved snippets. Never throws: storage can be unavailable. */
export function loadSnippets() {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function save(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* nothing to do */ }
  return list;
}

/** Replace the whole list, after a sync. */
export const replaceSnippets = (list) => save(list);

/** Add or replace one. Returns the new list. */
export function saveSnippet(snippet) {
  if (!snippet?.prefix?.trim()) throw new Error('A snippet needs a prefix to type.');
  if (!snippet?.body?.trim()) throw new Error('A snippet needs a body.');
  const list = loadSnippets();
  const id = snippet.id || `u_${snippet.prefix.trim().toLowerCase()}`;
  const at = list.findIndex((s) => s.id === id);
  const next = { ...snippet, id, prefix: snippet.prefix.trim(), label: snippet.label || snippet.prefix.trim() };
  // An empty scope is stored as no field at all, so a snippet saved with the
  // engines box left blank is byte-identical to one saved before scoping
  // existed. Anything else and `engines: []` would start appearing in exports.
  const engines = normaliseEngines(snippet.engines);
  if (engines.length) next.engines = engines; else delete next.engines;
  if (at === -1) list.push(next); else list[at] = next;
  return save(list);
}

export function deleteSnippet(id) {
  return save(loadSnippets().filter((s) => s.id !== id));
}

/**
 * Everything available, the user's own shadowing a built-in with the same
 * prefix — because someone who wrote their own `sel` meant to replace it.
 */
export function allSnippets(user = null) {
  const mine = user || loadSnippets();
  const taken = new Set(mine.map((s) => s.prefix.toLowerCase()));
  return [...mine, ...BUILTIN_SNIPPETS.filter((s) => !taken.has(s.prefix.toLowerCase()))];
}
