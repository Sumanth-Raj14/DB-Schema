/**
 * InfluxQL as PostgreSQL's SQL. A measurement is read as a table with the columns
 * time (in UTC), its tags and its fields; what a row has not got is a NULL there.
 * What SQL does not do by itself is written out: a row without any of the chosen
 * fields is not in the result, a group without values neither, but the empty
 * steps between two times are; max() and its like give the row they come from;
 * LIMIT counts for each series.
 */
import { No, family } from './translatePlain.js';
import { ident, text as quote } from './translateFromMongo.js';

const no = (what) => { throw new No(what); };

/* ── reading ─────────────────────────────────────────────────────────────── */

const TOKEN = /\s+|--[^\n]*|\/\*[^]*?\*\/|(?<str>'(?:[^'\\]|\\.)*')|(?<name>"(?:[^"\\]|\\.)*")|(?<dur>(?:\d+(?:ns|ms|[uµsmhdw]))+(?!\w))|(?<num>(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)|(?<id>[a-z_]\w*)|(?<op>=~|!~|!=|<>|<=|>=|::|[-+*/%&|^<>=(),;.])/giy;
const REGEX = /\/(?:[^/\\\n]|\\.)*\//y;
const MS = { ns: 1e-6, u: 1e-3, µ: 1e-3, ms: 1, s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 };
const LEVEL = { or: 1, and: 2, '=': 3, '!=': 3, '<>': 3, '<': 3, '<=': 3, '>': 3, '>=': 3, '=~': 3, '!~': 3, '+': 4, '-': 4, '|': 4, '^': 4, '*': 5, '/': 5, '%': 5, '&': 5 };

function parse(source) {
  const [variable] = /\$[a-z_]\w*|\$\{[a-z_]\w*[^}]*\}|\[\[\w+\]\]/i.exec(source) ?? [];
  if (variable) no(`a variable of Grafana (${variable}). Put a value in its place`);
  const tokens = []; TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const from = TOKEN.lastIndex, last = tokens.at(-1);
    if (source[from] === '/' && source[from + 1] !== '*' && (!last || (last.k === 'op' && /^(=~|!~|[(,])$/.test(last.v)) || (last.k === 'id' && /^(from|by|select)$/i.test(last.v)))) {
      REGEX.lastIndex = from; const m = REGEX.exec(source) ?? no('a regular expression without an end');
      tokens.push({ k: 're', v: m[0].slice(1, -1).replaceAll('\\/', '/') }); TOKEN.lastIndex = REGEX.lastIndex; continue;
    }
    const m = TOKEN.exec(source); if (!m) no(`this at character ${from + 1}: ${source.slice(from, from + 20)}`);
    const [k, v] = Object.entries(m.groups).find(([, x]) => x !== undefined) ?? []; if (k) tokens.push({ k, v });
  }
  while (tokens.at(-1)?.v === ';') tokens.pop();
  let i = 0;
  const is = (v) => tokens[i]?.k === 'op' && tokens[i].v === v, word = (...l) => l.every((w, n) => tokens[i + n]?.k === 'id' && tokens[i + n].v.toLowerCase() === w), eat = (v) => is(v) && !!++i, eatWord = (...l) => word(...l) && !!(i += l.length);
  const here = () => tokens[i]?.v ?? 'the end', need = (v) => eat(v) || no(`${here()} where ${v} was expected`), needWord = (...l) => eatWord(...l) || no(`${here()} where ${l.join(' ').toUpperCase()} was expected`);
  const bare = (v) => v.slice(1, -1).replace(/\\(n|.)/g, (_, c) => (c === 'n' ? '\n' : c));
  const name = () => { const t = tokens[i++]; return t?.k === 'name' ? bare(t.v) : t?.k === 'id' ? t.v : no(`${t?.v ?? 'the end'} where a name was expected`); };
  const long = () => { const minus = eat('-'), t = tokens[i++]; if (t?.k !== 'dur') no(`${t?.v ?? 'the end'} where a time like 5m was expected`); return (minus ? -1 : 1) * span(t.v); };
  const span = (v) => [...v.matchAll(/(\d+)(ns|ms|[uµsmhdw])/gi)].reduce((s, [, n, u]) => s + n * MS[u.toLowerCase()], 0);
  const whole = () => (tokens[i]?.k === 'num' ? Number(tokens[i++].v) : no(`${here()} where a number was expected`));
  const list = (one) => { const l = [one()]; while (eat(',')) l.push(one()); return l; };

  const unit = () => {
    const t = tokens[i++] ?? no('an unfinished query');
    if (t.k === 'num') return { is: 'num', v: t.v };
    if (t.k === 'str') return { is: 'str', v: bare(t.v) };
    if (t.k === 'dur') return { is: 'dur', ms: span(t.v) };
    if (t.k === 're') return { is: 're', v: t.v };
    if (t.v === '(') { const e = expr(1); need(')'); return e; }
    if (t.v === '-') { const e = unit(); return e.is === 'num' ? { is: 'num', v: `-${e.v}` } : e.is === 'dur' ? { is: 'dur', ms: -e.ms } : { is: 'bin', op: '*', a: { is: 'num', v: '-1' }, b: e }; }
    if (t.v === '*') return eat('::') ? { is: 'star', only: name().toLowerCase() } : { is: 'star' };
    if (t.k !== 'id' && t.k !== 'name') return no(`${t.v} at this place`);
    const low = t.v.toLowerCase();
    if (t.k === 'id' && eat('(')) { const args = is(')') ? [] : list(() => expr(1)); need(')'); return { is: 'call', name: low, args }; }
    if (low === 'distinct' && t.k === 'id' && /^(id|name)$/.test(tokens[i]?.k)) return { is: 'call', name: low, args: [unit()] };
    if (t.k === 'id' && /^(true|false)$/.test(low)) return { is: 'bool', v: low === 'true' };
    return { is: 'ref', name: t.k === 'name' ? bare(t.v) : t.v, ...(eat('::') ? { as: name().toLowerCase() } : {}) };
  };
  function expr(level) {
    let a = unit();
    for (;;) {
      const t = tokens[i], op = t?.k === 'op' || (t?.k === 'id' && /^(and|or)$/i.test(t.v)) ? t.v.toLowerCase() : undefined, l = LEVEL[op];
      if (!l || l < level) return a;
      i++; a = { is: 'bin', op: op === '<>' ? '!=' : op, a, b: expr(l + 1) };
    }
  }
  const source1 = () => {
    if (eat('(')) { const select = query(); need(')'); return { select }; }
    if (tokens[i]?.k === 're') no('a regular expression for the name of the measurement');
    let table = name(), more = false; while (eat('.')) { more = true; if (!is('.')) table = name(); }
    return { table, more };
  };
  function query() {
    needWord('select');
    const s = { fields: list(() => { const e = expr(1); return { e, as: eatWord('as') ? name() : undefined }; }), tags: [], fill: { is: 'null' } };
    if (word('into')) no('SELECT … INTO, which writes');
    needWord('from'); s.from = source1(); if (is(',')) no('several measurements in one query');
    if (eatWord('where')) s.where = expr(1);
    if (eatWord('group', 'by')) list(() => {
      if (eatWord('time')) { need('('); s.step = long(); s.late = eat(',') ? long() : 0; need(')'); } else if (eat('*')) s.every = true; else if (tokens[i]?.k === 're') no('GROUP BY with a regular expression'); else { const t = name(); if (eat('::')) name(); if (!s.tags.includes(t)) s.tags.push(t); }
    });
    if (eatWord('fill')) { need('('); s.fill = /^(null|none|previous|linear)$/i.test(here()) ? { is: tokens[i++].v.toLowerCase() } : { is: 'num', v: (eat('-') ? '-' : '') + whole() }; need(')'); }
    if (eatWord('order', 'by')) { if (name().toLowerCase() !== 'time') no('ORDER BY something other than the time'); s.desc = eatWord('desc'); eatWord('asc'); }
    for (const w of ['limit', 'offset', 'slimit', 'soffset']) if (eatWord(w)) s[w] = whole() || undefined;
    if (eatWord('tz')) { need('('); const zone = bare(tokens[i++].v); need(')'); if (!/^(utc|etc\/utc|gmt)$/i.test(zone)) no(`tz('${zone}'). Leave it out for hours and days in UTC`); }
    return s;
  }
  let out;
  if (eatWord('show', 'tag', 'values')) {
    if (!eatWord('from')) no('SHOW TAG VALUES without FROM');
    out = { from: source1() }; needWord('with', 'key');
    out.keys = eat('=') ? [name()] : eatWord('in') ? (need('('), list(name)) : no('SHOW TAG VALUES with this kind of KEY'); if (out.keys.length > 1) eat(')');
    if (eatWord('where')) out.where = expr(1);
    if (eatWord('limit')) out.limit = whole();
  } else if (word('select')) out = query(); else no(tokens.length ? `${tokens.slice(0, 3).filter((t) => t.k === 'id').map((t) => t.v.toUpperCase()).join(' ') || here()}: only SELECT is` : 'an empty query');
  if (is(';')) no('several queries at once. Translate them one by one');
  if (i < tokens.length) no(`${here()} at this place`);
  return out;
}

/* ── Flux ────────────────────────────────────────────────────────────────── */

const FLUX = /\s+|\/\/[^\n]*|(?<str>"(?:[^"\\]|\\.)*")|(?<time>\d{4}-\d\d-\d\d(?:T[\d:.]+(?:Z|[+-]\d\d:\d\d))?)|(?<dur>-?(?:\d+(?:mo|ms|us|µs|ns|[smhdwy]))+)|(?<num>-?\d+(?:\.\d+)?)|(?<re>\/(?:[^/\\\n]|\\.)+\/)|(?<id>[a-z_]\w*)|(?<op>\|>|=>|==|!=|=~|!~|<=|>=|<-|[-+*/%<>()[\]{}:,.=;?])/giy;
const STAGE = /^(from|range|filter|group|yield|pivot|keep|drop|aggregateWindow|sort|limit)$/, SAME = /^(mean|sum|count|min|max|first|last|median|stddev|spread)$/;

/** A pipeline of Flux, from() |> range() |> filter() |> …, as one InfluxQL query. A value is called `value`, as `_value` there. */
function flux(source, columns, say) {
  const tokens = []; FLUX.lastIndex = 0;
  while (FLUX.lastIndex < source.length) { const from = FLUX.lastIndex, m = FLUX.exec(source) ?? no(`this at character ${from + 1}: ${source.slice(from, from + 20)}`), [k, v] = Object.entries(m.groups).find(([, x]) => x !== undefined) ?? []; if (k) tokens.push({ k, v }); }
  let i = 0;
  const is = (v) => tokens[i]?.v === v && tokens[i].k !== 'str', eat = (v) => is(v) && !!++i, need = (v) => eat(v) || no(`${tokens[i]?.v ?? 'the end'} where ${v} was expected`), name = () => (tokens[i]?.k === 'id' ? tokens[i++].v : no(`${tokens[i]?.v ?? 'the end'} where a name was expected`));
  const bare = (v) => v.slice(1, -1).replace(/\\(n|.)/g, (_, c) => (c === 'n' ? '\n' : c)), id = (n) => `"${n.replace(/["\\]/g, '\\$&')}"`, str = (v) => `'${v.replace(/['\\]/g, '\\$&')}'`;
  /** A value: { k, v }, or a list of them, or { test } for (r) => … */
  function arg() {
    if (eat('[')) { const l = []; while (!eat(']')) { l.push(arg().v); eat(','); } return { k: 'list', v: l }; }
    if (eat('(')) { const row = name(); if (!eat(')') || !eat('=>')) no('a function of its own'); return { k: 'test', v: or(row) }; }
    const t = tokens[i++] ?? no('an unfinished query'); if (t.k === 'str') return { k: 'str', v: bare(t.v) };
    if (t.k === 'id' && eat('(')) { need(')'); return { k: 'call', v: t.v }; }
    if (is('.')) no(`the variable ${t.v}.${tokens[i + 1]?.v}. Put a value in its place`);
    return t.k === 'op' ? no(`${t.v} at this place`) : t;
  }
  const or = (row) => { const l = [and(row)]; while (eat('or')) l.push(and(row)); return l.length > 1 ? { or: l } : l[0]; };
  const and = (row) => { const l = [one(row)]; while (eat('and')) l.push(one(row)); return l.length > 1 ? { and: l } : l[0]; };
  const one = (row) => {
    if (eat('(')) { const e = or(row); need(')'); return e; }
    if (is('not') || is('exists')) no(`${tokens[i].v} in filter()`);
    if (name() !== row) no('a condition on something other than the row');
    const c = eat('[') ? bare(tokens[i++].v) : (need('.'), name()); eat(']');
    const op = tokens[i++]?.v, b = arg(); if (!/^(==|!=|=~|!~|[<>]=?)$/.test(op)) no(`${op} in filter()`);
    return { c, op, ...b };
  };
  const calls = [];
  do { const c = { does: name() }; if (!STAGE.test(c.does) && !SAME.test(c.does)) no(is('(') ? `${c.does}() of Flux` : 'Flux that is more than one pipeline from from()'); need('('); while (!eat(')')) { const k = name(); need(':'); c[k] = arg(); eat(','); } calls.push(c); } while (eat('|>'));
  if (i < tokens.length || calls[0].does !== 'from') no('Flux that is more than one pipeline from from()');

  const s = { where: [], fields: [], tail: [] };
  const spread = (e, k) => (e[k] ? e[k].flatMap((x) => spread(x, k)) : [e]), all = (e, c) => (e.or ? e.or.every((x) => x.c === c && x.op === '==') && e.or.map((x) => x.v) : e.c === c && e.op === '==' && [e.v]);
  const cond = (e) => {
    if (e.and || e.or) return `(${(e.and ?? e.or).map(cond).join(e.and ? ' AND ' : ' OR ')})`;
    if (/^_(field|measurement)$/.test(e.c)) no(`this condition on ${e.c}`);
    if (e.c === '_time') no('_time in filter(). Use range()');
    return `${id(e.c === '_value' ? s.fields.length === 1 ? s.fields[0] : no('_value of several fields') : e.c)} ${e.op === '==' ? '=' : e.op} ${e.k === 'str' ? str(e.v) : e.v}`;
  };
  const cut = (t) => (t.k === 'dur' ? (/mo|y/.test(t.v) ? no('a month or a year as a length of time') : `now() - ${t.v.replace('-', '')}`) : t.k === 'time' ? str(t.v) : t.k === 'call' && t.v === 'now' ? 'now()' : no('this time in range()'));
  let result, tags, per, wide;
  for (const c of calls.slice(1)) {
    const cols = () => (c.columns ?? no(`${c.does}() without columns`)).v, done = () => { const before = result ? `${result}()` : tags ? 'keep() or drop()' : s.tail.length && 'sort() or limit()'; if (before) no(`${c.does}() after ${before}`); };
    if (c.does === 'range') s.where.push(`time >= ${cut(c.start ?? no('range() without start'))}`, `time < ${c.stop ? cut(c.stop) : 'now()'}`);
    else if (c.does === 'filter') {
      done(); const list = spread(c.fn?.v ?? no('filter() without fn'), 'and'), rest = list.filter((e) => { const m = all(e, '_measurement'), f = all(e, '_field'); if (m) s.table = m.length === 1 ? m[0] : no('several measurements'); if (f) s.fields = f; return !m && !f; });
      s.where.push(...rest.map(cond));
    } else if (c.does === 'group') { if (c.mode && c.mode.v !== 'by') no('group() with a mode'); if (s.tail.length) done(); if (!result) per = (c.columns?.v ?? []).filter((x) => !/^_/.test(x)); } else if (c.does === 'yield') { /* only a name */ } else if (c.does === 'pivot') { if (c.rowKey?.v.join() !== '_time' || c.columnKey?.v.join() !== '_field') no('this pivot()'); if (s.tail.length) done(); wide = true; } else if (c.does === 'keep') tags = (x) => cols().includes(x);
    else if (c.does === 'drop') tags = (x) => !cols().includes(x);
    else if (c.does === 'aggregateWindow') {
      done(); if (c.period || c.location || c.fn?.k !== 'id') no('aggregateWindow() with a period, a time zone or a function of its own'); result = c.fn.v; s.step = `time(${/mo|y/.test(c.every?.v ?? 'y') ? no('steps of a month or a year') : c.every.v}${c.offset ? `, ${c.offset.v}` : ''})`;
      s.fill = c.createEmpty?.v === 'false' ? ' fill(none)' : ''; if (c.timeSrc?.v !== '_start') say.hint('Flux puts the end of each step in _time. Here the time is its start.');
    } else if (SAME.test(c.does)) { done(); result = c.does; } else if (c.does === 'sort' && !result && !tags && !s.tail.length && cols().join() === '_time') s.tail.push(`ORDER BY time${c.desc?.v === 'true' ? ' DESC' : ''}`);
    else if (c.does === 'limit' && !result && !tags && !/LIMIT/.test(s.tail)) s.tail.push(`LIMIT ${c.n?.v}${c.offset ? ` OFFSET ${c.offset.v}` : ''}`); else { done(); no(`this ${c.does}()`); }
  }
  if (tags && !(tags('_time') && tags('_value'))) say.hint('The time and the value are in the result as well.');
  if (result && !SAME.test(result)) no(`${result}()`);
  if (result === 'median') say.hint('Flux estimates a median. Here it is worked out.');
  if (!s.table) no('Flux without the name of the measurement: add r._measurement == "…"');
  if (result && !s.fields.length) no('a result of every field. Name the field: r._field == "…"');
  if (s.fields.length > 1 && !wide) say('Each field has a column of its own here. Flux gives a row for each.');
  const known = columns.filter(([, type, t]) => t === s.table && (type === 'tag' || family(type) === 'text')).map(([n]) => n), single = s.fields.length === 1 && !wide, limited = s.tail.some((t) => /^LIMIT/.test(t));
  // Without group(), each series is a table of its own.
  if (!per && (result || limited)) { if (!known.length) no('Flux without group(), as the tags are not known here. Add |> group(columns: ["…"])'); per = known; say.hint(`Each series counts for itself in Flux without group(). Its tags are taken to be ${known.join(', ')}.`); }
  const whole = !result || (/^(min|max|first|last)$/.test(result) && !s.step), others = whole ? known.filter((t) => !(per && (result || limited) && per.includes(t)) && (!tags || tags(t))) : [];
  if (others.length) say.hint(`All text columns are taken for tags: ${known.join(', ')}.`); else if (whole && !known.length && s.fields.length) say.hint('The tags are not known here, so the result does not show them. Add their names to the columns.');
  const select = s.fields.length ? [...s.fields.map((f) => `${result ? `${result}(${id(f)})` : id(f)} AS ${id(single ? 'value' : f)}`), ...others.map(id)] : ['*'], by = [s.step, ...(per && (result || limited) ? per.map(id) : [])].filter(Boolean);
  return `SELECT ${select.join(', ')} FROM ${id(s.table)}${s.where.length ? ` WHERE ${s.where.join(' AND ')}` : ''}${by.length ? ` GROUP BY ${by.join(', ')}${s.fill ?? ''}` : ''} ${s.tail.join(' ')}`;
}

/* ── writing ─────────────────────────────────────────────────────────────── */

const each = (e, f) => { if (!e) return; f(e); [e.a, e.b, ...(e.args ?? [])].forEach((x) => each(x, f)); };
const parts = (e) => (!e ? [] : e.op === 'and' ? [...parts(e.a), ...parts(e.b)] : [e]);
const isTime = (e) => e?.is === 'ref' && e.name.toLowerCase() === 'time';
const inWords = (ms) => { const [u, n] = [['day', 864e5], ['hour', 36e5], ['minute', 6e4], ['second', 1e3]].find(([, x]) => ms % x === 0) ?? ['millisecond', 1], k = ms / n; if (k % 1) no('a time shorter than a millisecond'); return `'${k} ${u}${k === 1 ? '' : 's'}'`; };
export const stamp = (ms) => `TIMESTAMP '${new Date(ms).toISOString().slice(0, -1).replace('T', ' ').replace(/\.000$/, '')}'`;
/** A moment: { ms }, or { now: true, ms } for that long after now. */
const moment = (e) => {
  if (e.is === 'str') { const ms = Date.parse(/[T:]/.test(e.v) ? `${e.v.replace(' ', 'T')}${/(Z|[+-]\d\d:?\d\d)$/.test(e.v) ? '' : 'Z'}` : `${e.v}T00:00:00Z`); return Number.isNaN(ms) ? no(`the time '${e.v}'`) : { ms }; }
  if (e.is === 'num') return { ms: Number(e.v) / 1e6 };
  if (e.is === 'dur') return { ms: e.ms };
  if (e.is === 'call' && e.name === 'now') return { now: true, ms: 0 };
  if (e.is !== 'bin' || !/^[-+]$/.test(e.op)) return no('the time compared with something that is not one moment');
  const a = moment(e.a), b = moment(e.b); return { now: a.now, ms: e.op === '+' ? a.ms + b.ms : a.ms - b.ms };
};
const shown = (m) => (!m.now ? stamp(m.ms) : `now()${m.ms ? ` ${m.ms < 0 ? '-' : '+'} INTERVAL ${inWords(Math.abs(m.ms))}` : ''}`);
const mod = (a, b) => ((a % b) + b) % b;
/** The start of the step that a time is in. InfluxDB counts the steps from 1970. */
export const bucket = (time, { step, late }) => {
  const unit = { 1000: 'second', 60000: 'minute', 3600000: 'hour', 86400000: 'day' }[step];
  if (unit && !mod(late, step)) return `DATE_TRUNC('${unit}', ${time})`;
  if (step === 6048e5 && mod(late, step) === 4 * 864e5) return `DATE_TRUNC('week', ${time})`;
  return `DATE_BIN(${inWords(step)}, ${time}, ${stamp(9466848e5 + mod(late - 9466848e5, step))})`;
};

export const render = (q) => {
  const l = [`SELECT ${q.on ? `DISTINCT ON (${q.on.join(', ')}) ` : q.distinct ? 'DISTINCT ' : ''}${q.select.map(([sql, as]) => (!as || sql === ident(as) || sql.endsWith(`.${ident(as)}`) ? sql : `${sql} AS ${ident(as)}`)).join(', ')}`, `FROM ${q.from}`, ...(q.joins ?? []), q.where?.length && `WHERE ${q.where.length > 1 ? q.where.map((c) => (/^\(.*\)$/.test(c) || !/ OR /.test(c) ? c : `(${c})`)).join(' AND ') : q.where[0].replace(/^\((.* OR .*)\)$/, '$1')}`,
    q.group?.length && `GROUP BY ${q.group.join(', ')}`, q.having && `HAVING ${q.having}`, q.order?.length && `ORDER BY ${q.order.join(', ')}`, [q.limit && `LIMIT ${q.limit}`, q.offset && `OFFSET ${q.offset}`].filter(Boolean).join(' ')].filter(Boolean);
  return l.join(l.join(' ').length > 100 ? '\n' : ' ');
};
export const inside = (q, as) => `(${render(q).replace(/\n/g, ' ')}) AS ${as}`;

const PLAIN = { mean: 'AVG', count: 'COUNT', sum: 'SUM', stddev: 'STDDEV', min: 'MIN', max: 'MAX' };
const PICK = /^(max|min|first|last|percentile)$/;
const STEP = /^(difference|non_negative_difference|derivative|non_negative_derivative|moving_average|cumulative_sum|elapsed)$/;
const RESULT = new RegExp(`${PICK.source}|${STEP.source}|^(mean|count|sum|stddev|median|mode|spread|integral|distinct|top|bottom)$`);
const NUMERIC = { ceil: 'CEIL', floor: 'FLOOR', abs: 'ABS', sqrt: 'SQRT', exp: 'EXP', ln: 'LN', sin: 'SIN', cos: 'COS', tan: 'TAN', asin: 'ASIN', acos: 'ACOS', atan: 'ATAN', atan2: 'ATAN2', pow: 'POWER', log10: 'LOG10' };

export function fromInflux(source, given = {}, say = () => {}) {
  const known = new Map();
  for (const [c, type, t, filled] of given.columns ?? []) { if (!known.has(t)) known.set(t, new Map()); known.get(t).set(c, { type: type === 'tag' ? 'text' : family(type), tag: type === 'tag' || undefined, filled: !!filled }); }
  // Where the tags are named, a text that is not among them is a field.
  for (const t of known.values()) if ([...t.values()].some((x) => x.tag)) for (const x of t.values()) x.tag ??= false;
  const isFlux = /^\s*(?:\/\/[^\n]*\n\s*)*(?:import\b|from\s*\(|\w+\s*=)/.test(source);
  if (!isFlux) say.hint?.('This is what InfluxDB 1 and 2 answer. InfluxDB 3 reads some InfluxQL in another way; it takes SQL too.');
  const s = parse(isFlux ? flux(source, given.columns ?? [], say) : source);
  // What InfluxDB 3 answers otherwise than 1.8 does on the same data. The text does not say which server it is for.
  if (!isFlux) {
    if (s.keys) say.hint?.('InfluxDB 3 lists only the tag values of the last 24 hours; this query reads all of them.');
    if ((s.limit || s.offset) && (s.fields.length > 1 || s.fields.some((f) => f.e.is === 'star'))) say.hint?.('InfluxDB 3 counts LIMIT and OFFSET for each field on its own: where a field has gaps it can give more rows than this.');
    if (/\belapsed\s*\(/i.test(source)) say.hint?.('InfluxDB 3 adds a first row of 0 to elapsed().');
    if (/\b(first|last)\s*\(/i.test(source)) say.hint?.('Where two points have the same time, InfluxDB 3 may take another one for first() and last().');
  }
  return s.keys ? keys(s) : render(compile(s).q);

  /** SHOW TAG VALUES */
  function keys(s) {
    const all = s.keys.map((k) => { const q = compile({ fields: [{ e: { is: 'ref', name: k } }], from: s.from, where: s.where, tags: [], fill: { is: 'null' } }).q; return { select: [[quote(k), 'key'], [ident(k), 'value']], from: q.from, where: q.where, group: [ident(k)] }; });
    return `${all.map(render).join(' UNION ALL ')} ORDER BY ${all.length > 1 ? 'key, ' : ''}value${s.limit ? ` LIMIT ${s.limit}` : ''}`;
  }

  /** `more`: the tags and the time range of the query around this one hold here too. `wider`: so much earlier it has to start. */
  function compile(s, { inner = false, more = [], range = [], wider = 0, zeros = !inner } = {}) {
    const { step, late } = s, table = s.from.table, isRange = (c) => { let t = false; each(c, (e) => { t ||= isTime(e); }); return t; };
    if (s.from.more) say.hint('The name of the database and of the retention policy is left out: SQL looks in the connected database.');
    const times = [...range, ...parts(s.where).filter(isRange).map((c) => {
      if (c.is !== 'bin' || /^(and|or)$/.test(c.op)) no('OR with a condition on the time');
      const turn = !isTime(c.a), op = turn ? { '<': '>', '>': '<', '<=': '>=', '>=': '<=', '=': '=' }[c.op] : c.op, other = turn ? c.a : c.b;
      if (!/^[<>]?=?$/.test(op) || isRange(other) || !isTime(turn ? c.b : c.a)) no('this condition on the time'); return { op, m: moment(other) };
    })];
    const lo = times.filter((t) => /[>=]/.test(t.op[0])), hi = times.filter((t) => /[<=]/.test(t.op[0]));

    /* what the columns are */
    const texts = new Set(s.tags); each(s.where, (e) => { if (e.is === 'bin') for (const [a, b] of [[e.a, e.b], [e.b, e.a]]) if (a.is === 'ref' && /^(str|re)$/.test(b.is)) texts.add(a.name); });
    const here = known.get(table);
    if (s.every) { if (!here) no('GROUP BY * without knowing the tags: write their names'); for (const [c, x] of here) if (x.type === 'text' && x.tag !== false && !s.tags.includes(c)) s.tags.push(c); say.hint(`All text columns are taken for tags: ${s.tags.join(', ')}.`); }
    const tags = [...new Set([...s.tags, ...more])].sort();
    const below = s.from.select && compile(s.from.select, { inner: true, more: tags, range: times, wider });
    if (below && step && !below.timed) no('GROUP BY time() on results that have no time');
    const col = (r) => {
      const x = below ? below.cols.get(r.name) ?? no(`${r.name}, which the inner query does not give`) : here ? here.get(r.name) ?? no(`the column ${r.name}, which ${table} has not got`) : {}, type = x.type ?? (texts.has(r.name) ? 'text' : undefined);
      return { sql: ident(r.name), type, filled: x.filled, tag: r.as === 'tag' || (r.as !== 'field' && (x.tag ?? type === 'text')) };
    };
    const from = below ? inside(below.q, 'r') : ident(table);

    /* conditions */
    const sure = new Set();   // the columns that have a value in every row that is left
    const cond = (e, top) => {
      if (e.op === 'and' || e.op === 'or') return [e.a, e.b].map((x) => { const c = cond(x, false); return e.op === 'and' && x.op === 'or' ? `(${c})` : c; }).join(e.op === 'and' ? ' AND ' : ' OR ');
      if (e.is === 'bool') return e.v ? 'TRUE' : 'FALSE';
      if (e.is !== 'bin' || LEVEL[e.op] !== 3) return no('a condition without a comparison');
      const [a, b] = /^(num|str|re|bool)$/.test(e.a.is) ? [e.b, e.a] : [e.a, e.b], op = a === e.a ? e.op : { '<': '>', '>': '<', '<=': '>=', '>=': '<=' }[e.op] ?? e.op;
      const sees = () => { if (top) each(e, (x) => { if (x.is === 'ref') sure.add(x.name); }); };
      if (b.is === 'str' || b.is === 're') {
        if (a.is !== 'ref') no('a text compared with something other than a column');
        const c = col(a); if (c.type && c.type !== 'text') no(`${a.name}, which is not a text, compared with ${b.is === 're' ? 'a regular expression' : 'a text'}`);
        if (b.is === 'str' && /[<>]/.test(op)) no('texts compared with < or >');
        const loose = c.tag && !c.filled, [sql, whereMissing] = b.is === 're' ? regex(c.sql, b.v, op === '!~') : b.v === '' ? [`${c.sql} IS ${op === '=' ? '' : 'NOT '}NULL`] : [`${c.sql} ${op === '=' ? '=' : '<>'} ${quote(b.v)}`, op !== '='];
        if (sql === 'TRUE') return sql;
        if (whereMissing && loose) { say.hint(`Rows without ${a.name} are kept, as InfluxDB does with a tag.`); return / <> /.test(sql) && b.is === 'str' ? sql.replace(' <> ', ' IS DISTINCT FROM ') : `(${sql} OR ${c.sql} IS NULL)`; }
        if (!/ IS NULL$/.test(sql)) sees(); return sql;
      }
      sees(); const [x, y] = [a, b].map((v) => value(v, undefined, true));
      return `${x.sql} ${op === '!=' ? '<>' : op} ${y.sql}`;
    };

    /* values: { sql, type, loose } with loose 2 for a sum, 1 for a product */
    const value = (e, leaf, where) => {
      const got = leaf?.(e); if (got) return got;
      const at = (x) => value(x, leaf, where);
      if (e.is === 'num') return { sql: e.v, type: /^-?\d+$/.test(e.v) ? 'int' : 'number', literal: true };
      if (e.is === 'bool') return { sql: e.v ? 'TRUE' : 'FALSE', type: 'bool' };
      if (e.is === 'ref') {
        if (isTime(e)) no('the time in arithmetic');
        const c = col(e); if (!e.as || /^(tag|field)$/.test(e.as) || { float: 'number', integer: 'int', string: 'text', boolean: 'bool' }[e.as] === c.type) return c;
        return e.as === 'float' ? { sql: `CAST(${c.sql} AS double precision)`, type: 'number' } : e.as === 'integer' ? { sql: `TRUNC(${c.sql})`, type: 'int' } : no(`${e.name}::${e.as}`);
      }
      if (e.is === 'bin') {
        if (!/^[-+*/%]$/.test(e.op)) no(LEVEL[e.op] === 3 ? 'a comparison in the list of columns' : `the operator ${e.op}`);
        const [a, b] = [at(e.a), at(e.b)], mine = /[-+]/.test(e.op) ? 2 : 1, left = a.loose > mine ? `(${a.sql})` : a.sql, right = b.loose >= mine && e.op !== '+' ? `(${b.sql})` : b.sql, type = a.type === 'int' && b.type === 'int' && e.op !== '/' ? 'int' : 'number';
        for (const x of [a, b]) if (x.type === 'text' || x.type === 'bool') no('arithmetic with a column that is not a number');
        if (!/[/%]/.test(e.op)) return { sql: `${left} ${e.op} ${right}`, type, loose: mine };
        const nonzero = b.literal && Number(b.sql) !== 0; if (!nonzero) say.hint('A number divided by 0 is 0 in InfluxDB. Here it is empty.');
        const under = nonzero ? right : `NULLIF(${b.sql}, 0)`, exact = e.op === '%' || where || a.type === 'number' || b.type === 'number';
        return { sql: exact ? `${left} ${e.op} ${under}` : nonzero ? `${left} / ${b.sql}.0` : a.literal ? `${a.sql}.0 / ${under}` : `CAST(${a.sql} AS double precision) / ${under}`, type, loose: 1 };
      }
      if (e.is !== 'call') return no(e.is === 'star' ? '* in this place' : e.is === 'str' ? 'a text among the values' : 'this expression');
      const args = e.args.map(at), [x, y] = args;
      if (e.name === 'round') return { sql: x.type === 'int' ? x.sql : `ROUND(CAST(${x.sql} AS numeric))`, type: x.type };
      if (e.name === 'log2' || e.name === 'log') return { sql: `LN(${x.sql}) / LN(${e.name === 'log2' ? 2 : y.sql})`, type: 'number', loose: 1 };
      if (NUMERIC[e.name]) return { sql: `${NUMERIC[e.name]}(${args.map((v) => v.sql).join(', ')})`, type: /^(ceil|floor|abs)$/.test(e.name) ? x.type : 'number' };
      return no(RESULT.test(e.name) ? `${e.name}() in this place` : `${e.name}()`);
    };

    /* the list of columns */
    const unclear = (f) => { const l = below ? [] : [...here ?? []].filter(([, x]) => x.type === 'text' && x.tag === undefined).map(([c]) => c); if (l.length && /^(count|first|last|mode)$/.test(f)) say.hint(`${f}(*) gives a result for every field. Text columns are taken for tags and left out: ${l.join(', ')}.`); };
    const numbers = (f) => [...(below ? below.cols : here ?? no(`${f}(*) without knowing the fields: write their names`))].filter(([c, x]) => c.toLowerCase() !== 'time' && !x.tag && (/^(count|first|last|mode|distinct)$/.test(f) ? x.type !== 'text' || x.tag === false : x.type === 'int' || x.type === 'number')).map(([c]) => c).sort();
    const used = new Map(), nameOf = (e) => (e.is === 'bin' ? [e.a, e.b].map(nameOf).filter(Boolean).join('_') : e.name ?? ''), fields = []; let when = 'time';
    for (const { e, as } of s.fields) {
      if (isTime(e)) { when = as ?? 'time'; continue; }
      if (e.is === 'call' && e.args[0]?.is === 'star') unclear(e.name);
      const f = e.is === 'call' && e.args[0]?.is === 'star' ? numbers(e.name).map((c) => ({ e: { ...e, args: [{ is: 'ref', name: c }, ...e.args.slice(1)] }, as: `${as ?? e.name}_${c}` }))
        : e.is === 'star' && below ? [...below.cols].filter(([c]) => c !== 'time' && !tags.includes(c)).map(([c]) => ({ e: { is: 'ref', name: c }, as: c })) : [{ e, as: as ?? nameOf(e) }];
      for (const x of f) { const n = used.get(x.as); used.set(x.as, (n ?? 0) + 1); fields.push({ e: x.e, as: n ? `${x.as}_${n}` : x.as }); }
    }
    if (!fields.length) no('a query without fields');
    const calls = []; const find = (e) => { if (e?.is === 'call' && RESULT.test(e.name)) calls.push(e); else if (e) [e.a, e.b, ...(e.args ?? [])].forEach(find); }; fields.forEach((f) => find(f.e));
    const single = (e) => (e?.is === 'ref' && !isTime(e) ? e : no('a function over something that is not one field'));
    if (step && !calls.length) no('GROUP BY time() without a function like mean()');

    const where = parts(s.where).filter((c) => !isRange(c)).flatMap((c) => { const x = cond(c, true); return x === 'TRUE' ? [] : [c.op === 'or' ? `(${x})` : x]; });
    const early = (m) => (wider && !below ? { ...m, ms: m.ms - wider } : m);
    const inTime = below && !below.timed ? [] : times.map(({ op, m }) => `time ${op} ${shown(/>/.test(op) ? early(m) : m)}`);
    if (times.some((t) => !t.m.now)) say.hint('Times are in UTC, as in InfluxDB.');
    const filter = [...(below ? [] : inTime), ...where];
    /** Leaves the rows out that have none of these. */
    const present = (refs) => {
      const list = [...new Map(refs.map((r) => [r.name, col(r)])).entries()].filter(([, c]) => !c.tag || refs.every((r) => col(r).tag));
      const guess = list.length ? refs.map((r) => r.name).filter((n) => col({ is: 'ref', name: n }).tag && here?.get(n)?.tag === undefined) : [];
      if (guess.length) say.hint(`Taken for tags: ${[...new Set(guess)].join(', ')}. A row with nothing else is left out, as in InfluxDB.`);
      if (!list.length || list.some(([n, c]) => c.filled || sure.has(n))) return filter;
      if (list.every(([, c]) => c.tag)) say.hint(`InfluxDB only gives rows that have a value in a field: ${list.map(([n]) => n).join(', ')} ${list.length > 1 ? 'are' : 'is'} taken for one.`);
      if (list.some(([, c]) => !c.type) && !calls.length) say.hint(`Rows without a value in ${list.map(([n]) => n).join(', ')} are left out, as InfluxDB does for fields. If one of these is a tag, take it out of the condition.`);
      const some = list.map(([, c]) => `${c.sql} IS NOT NULL`).join(' OR '); return [...filter, list.length > 1 ? `(${some})` : some];
    };
    const refs = (l) => { const r = []; l.forEach((e) => each(e, (x) => { if (x.is === 'ref' && !isTime(x)) r.push(x); })); return r; };

    const down = s.desc ? ' DESC' : '', tagged = tags.map((t) => [ident(t), t]), timed = !below || below.timed;
    const cols = new Map(tags.map((t) => [t, { type: 'text', tag: true }]));
    const note = (as, v) => { cols.set(as, { type: v.type, tag: !!v.tag, filled: v.filled }); return [v.sql, as]; };

    /** A column in ORDER BY, where the name could also be the one of a result. */
    const sorting = (n, list) => (list.some(([sql, as]) => as === n && sql !== ident(n)) ? `${below ? 'r' : ident(table)}.${ident(n)}` : ident(n));
    /** The order, and LIMIT, which is for each series. */
    const finish = (q, hasTime) => {
      const names = [...tags, ...(hasTime ? [when] : [])], order = names.map((n) => (q.joins && !(tags.length && (s.limit || s.offset || s.slimit || s.soffset)) ? (tags.includes(n) ? `s.${ident(n)}` : 't.time') : ident(n)) + down), { limit, offset } = s, result = (x) => ({ q: x, cols, tags, timed: hasTime });
      if (hasTime) cols.set(when, { type: 'timestamp', filled: true });
      if (!tags.length || !(limit || offset || s.slimit || s.soffset)) return result({ ...q, ...(!q.on && (!inner || limit || offset) ? { order } : {}), ...(limit || offset ? { limit, offset } : {}) });
      const list = q.select.some(([x]) => x === '*') ? here && [...here.keys()].map((c) => [ident(c), c]) : q.select.map(([, as]) => [ident(as), as]), w = [], add = [];
      if (limit || offset) { add.push([`ROW_NUMBER() OVER (PARTITION BY ${tags.map(ident).join(', ')} ORDER BY ${hasTime ? ident(when) + down : ident(tags[0])})`, 'row_nr']); if (offset) w.push(`row_nr > ${offset}`); if (limit) w.push(`row_nr <= ${(offset ?? 0) + limit}`); }
      if (s.slimit || s.soffset) { add.push([`DENSE_RANK() OVER (ORDER BY ${tags.map((t) => `${ident(t)}${down} NULLS ${s.desc ? 'LAST' : 'FIRST'}`).join(', ')})`, 'series_nr']); if (s.soffset) w.push(`series_nr > ${s.soffset}`); if (s.slimit) w.push(`series_nr <= ${(s.soffset ?? 0) + s.slimit}`); say('SLIMIT of InfluxDB counts the series of each of its files, also those without a value here: it can give more or fewer series than this.'); }
      if (!list) say.hint(`The result also has the column ${add.map(([, as]) => as).join(' and ')}.`);
      const plain = !q.on && !q.group && !q.distinct && !q.joins && !q.order;
      return result({ select: list ?? [['*']], from: inside(plain ? { ...q, select: [...q.select, ...add] } : { select: [['*'], ...add], from: inside(q, 'r') }, 'r'), where: w, order });
    };

    /* rows */
    if (!calls.length) {
      if (fields.length === 1 && fields[0].e.is === 'star') {
        if (fields[0].e.only) no(`*::${fields[0].e.only}`);
        for (const [c, x] of here ?? []) cols.set(c, x);
        return finish({ select: [['*']], from, where: filter }, true);
      }
      if (fields.some((f) => f.e.is === 'star')) no('* next to other columns');
      const all = fields.filter((f) => !(f.e.is === 'ref' && tags.includes(f.e.name) && f.as === f.e.name));
      return finish({ select: [...tagged, ...(timed ? [['time', when]] : []), ...all.map(({ e, as }) => note(as, value(e)))], from, where: present(refs(all.map((f) => f.e))) }, timed);
    }

    /* what every group has: the start of its step, and its tags */
    const keys = step ? { sql: bucket('time', s), step, late } : undefined, group = [...tagged.map(([t]) => t), ...(step ? [keys.sql] : [])], head = [...tagged, ...(step ? [[keys.sql, when]] : [])];
    /** The steps without values, which InfluxDB gives too. */
    const filled = (q, list) => {
      const how = s.fill, worth = how.is !== 'null' || (zeros && list.some((v) => v.count));
      if (!step || how.is === 'none' || (!worth && inner)) return q;
      if (!lo.length) { say.hint(`InfluxDB also gives the empty steps of ${inWords(step).slice(1, -1)} in between. For that, put a condition on the time in the query, like time > now() - 1d.`); return q; }
      const edge = (l, first) => { const { op, m } = l; if (m.now) return first ? bucket(shown(early(m)), s) : shown(m); const at = first ? early(m).ms : op === '<' ? m.ms - 1 : m.ms; return stamp(Math.floor((at - late) / step) * step + late); };
      const series = `GENERATE_SERIES(${edge(lo.at(-1), true)}, ${hi.length ? edge(hi.at(-1)) : 'now()'}, INTERVAL ${inWords(step)}) AS t(time)`, t = ident(when);
      const joins = [...(tags.length ? [`CROSS JOIN ${inside({ distinct: true, select: tagged, from: q.from, where: q.where }, 's')}`] : []), `LEFT JOIN ${inside(q, 'r')} ON ${/^DATE_TRUNC\('(day|week)/.test(keys.sql) ? `CAST(r.${t} AS timestamp)` : `r.${t}`} = t.time${tags.map((x) => ` AND r.${ident(x)} IS NOT DISTINCT FROM s.${ident(x)}`).join('')}`];
      const out = { select: [...tags.map((x) => [`s.${ident(x)}`, x]), ['t.time', when], ...list.map((v) => [how.is === 'num' ? `COALESCE(r.${ident(v.as)}, ${how.v})` : v.count && how.is === 'null' ? `COALESCE(r.${ident(v.as)}, 0)` : `r.${ident(v.as)}`, v.as])], from: series, joins };
      if (how.is !== 'previous' && how.is !== 'linear') return out;
      if (how.is === 'linear' && list.some((v) => !v.type)) say.hint('Between whole numbers, fill(linear) of InfluxDB gives whole numbers too. Here they can have a fraction.');
      // The last value before: all rows up to the next value count the same number of values.
      const by = tags.map((x) => `s.${ident(x)}`), over = (d) => `OVER (${by.length ? `PARTITION BY ${by.join(', ')} ` : ''}ORDER BY t.time${d})`, mine = tags.map(ident);
      const from2 = inside({ ...out, select: [...out.select, ...list.flatMap((v, i) => [[`COUNT(r.${ident(v.as)}) ${over('')}`, `part${i}`], ...(how.is === 'linear' ? [[`COUNT(r.${ident(v.as)}) ${over(' DESC')}`, `rest${i}`]] : [])])] }, 'r');
      const near = (f, x, p) => `${f}(${x}) OVER (PARTITION BY ${[...mine, p].join(', ')})`;
      return { select: [...tagged, [t, when], ...list.map((v, i) => { const x = ident(v.as), a = near('MAX', x, `part${i}`), b = near('MAX', x, `rest${i}`), t0 = near('MIN', t, `part${i}`), t1 = near('MAX', t, `rest${i}`), line = `${a} + (${b} - ${a}) * EXTRACT(EPOCH FROM ${t} - ${t0}) / EXTRACT(EPOCH FROM ${t1} - ${t0})`; return [how.is === 'previous' ? a : `COALESCE(${x}, ${v.type === 'int' ? `TRUNC(${line})` : line})`, v.as]; })], from: from2 };
    };

    const over = tags.length ? `PARTITION BY ${tags.map(ident).join(', ')} ORDER BY time` : 'ORDER BY time';
    const lags = [['LAG(value) OVER (#)'.replace('#', over), 'before'], ['LAG(time) OVER (#)'.replace('#', over), 'since']], gap = 'EXTRACT(EPOCH FROM time - since)';
    const [{ name: first }] = calls; if (inner && calls.length > 1 && calls.some((c) => PICK.test(c.name))) say.hint('InfluxDB gives the results of an inner query in several rows where max(), min(), first() or last() is one of them. Here each group is one row.');
    const extras = fields.filter((f) => !calls.some((c) => { let has = false; each(f.e, (e) => { has ||= e === c; }); return has; }));
    if (calls.some((c) => STEP.test(c.name))) return steps();
    if (/^(top|bottom)$/.test(first) && calls.length === 1) return tops();
    if (calls.length > 1 && calls.some((c) => /^(top|bottom|distinct|integral)$/.test(c.name))) no(`${calls.find((c) => /^(top|bottom|distinct|integral)$/.test(c.name)).name}() next to other results`);
    if (first === 'distinct') { const x = single(calls[0].args[0]), v = value(x); return finish({ distinct: true, select: [...head, note(fields[0].as, v)], from, where: present([x]) }, !!step); }
    if (first === 'integral') return integral();
    if (calls.length === 1 && PICK.test(first) && (!step || extras.length || !/^(max|min)$/.test(first))) return pick();
    if (extras.length) no(`the column ${nameOf(extras[0].e)} next to a result over several rows`);
    return results();

    /** mean(), sum() and all others that make one value of many. */
    function results() {
      const numbered = new Map();
      const leaf = (e) => {
        if (e.is !== 'call' || !RESULT.test(e.name)) return undefined;
        const d = e.args[0]?.name === 'distinct' && e.name === 'count' ? e.args[0] : undefined, x = single(d ? d.args[0] : e.args[0]), c = value(x), n = e.name;
        if (d) return { sql: `COUNT(DISTINCT ${c.sql})`, type: 'int' };
        if (n !== 'count' && n !== 'first' && n !== 'last' && n !== 'mode' && (c.type === 'text' || c.type === 'bool')) no(`${n}() of ${x.name}, which is not a number`);
        if (n === 'spread') return { sql: `MAX(${c.sql}) - MIN(${c.sql})`, type: c.type, loose: 2 };
        if (n === 'median') return { sql: `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${c.sql})`, type: 'number' };
        if (n === 'mode') { say.hint('Where several values are the most frequent, another one of them can come out.'); return { sql: `MODE() WITHIN GROUP (ORDER BY ${c.sql})`, type: c.type }; }
        const number = (as, sql) => { numbered.set(as, sql); return ident(as); }, part = group.length ? `PARTITION BY ${group.join(', ')}` : '', nulls = new Set(refs(calls).map((r) => r.name)).size > 1 || !group.length;
        if (n === 'percentile') return { sql: `MAX(CASE WHEN ${number(`rank_${x.name}`, `ROW_NUMBER() OVER (${part}${part && ' '}ORDER BY ${c.sql})`)} = FLOOR(${number(`count_${x.name}`, `COUNT(${c.sql}) OVER (${part})`)} * ${Number(e.args[1].v) / 100} + 0.5) THEN ${c.sql} END)`, type: c.type };
        if ((n === 'first' || n === 'last') && !c.type) say(`If ${x.name} is true or false, put BOOL_OR in the place of MAX.`);
        if (n === 'first' || n === 'last') return { sql: `${c.type === 'bool' ? 'BOOL_OR' : 'MAX'}(CASE WHEN ${number(`${n}_${x.name}`, `ROW_NUMBER() OVER (${part}${part && ' '}ORDER BY ${nulls ? `CASE WHEN ${c.sql} IS NULL THEN 1 ELSE 0 END, ` : ''}time${n === 'last' ? ' DESC' : ''}, ${c.sql} DESC)`)} = 1 THEN ${c.sql} END)`, type: c.type };
        return { sql: `${PLAIN[n]}(${c.sql})`, type: n === 'count' ? 'int' : n === 'mean' || n === 'stddev' ? 'number' : c.type, count: n === 'count' };
      };
      const list = fields.map(({ e, as }) => ({ ...value(e, leaf), as })), asked = refs(calls), rows = group.length ? present(asked) : filter;
      if (!group.length) say.hint(`InfluxDB gives no row at all where nothing matches; here it is one row with ${list.some((v) => v.count) ? '0 or ' : ''}NULL.`);
      if (group.length && list.some((v) => v.count) && new Set(asked.map((r) => r.name)).size > 1) say.hint('In a group with other results, InfluxDB leaves a count of nothing empty; here it is 0.');
      let src = from, w = rows;
      if (numbered.size) {
        const names = [...new Set([...tags, ...(timed ? ['time'] : []), ...asked.map((r) => r.name)])];
        src = inside({ select: [...names.map((n) => [ident(n), n]), ...[...numbered].map(([as, sql]) => [sql, as])], from, where: rows }, 'r'); w = [];
      }
      const q = { select: [...head, ...list.map((v) => note(v.as, { ...v, filled: v.count }))], from: src, where: w, group };
      return finish(filled(q, list), !!step);
    }

    /** One of max, min, first, last and percentile alone: the row that it comes from, with its time. */
    function pick() {
      const [c] = calls, x = single(c.args[0]), v = value(x), leaf = (e) => (e === c ? v : undefined), out = fields.map(({ e, as }) => ({ ...value(e, leaf), as })), rows = present([x]);
      if (/^(max|min|percentile)$/.test(first) && (v.type === 'text' || v.type === 'bool')) no(`${first}() of ${x.name}, which is not a number`);
      const own = step ? [] : timed ? [['time', when]] : [], t = timed ? ['time'] : [];
      if (/^(first|last)$/.test(first) && !timed) no(`${first}() of results that have no time`);
      const list = out.map((o) => note(o.as, o)), hasTime = !!step || timed, chosen = [...head, ...own, ...list], val = sorting(x.name, chosen), at = timed && sorting('time', chosen);
      const by = { max: [`${val} DESC`, ...(timed ? [at] : [])], min: [val, ...(timed ? [at] : [])], first: [at, `${val} DESC`], last: [`${at} DESC`, `${val} DESC`] }[first];
      if (first === 'percentile') {
        const names = [...new Set([...tags, ...t, ...refs(fields.map((f) => f.e)).map((r) => r.name)])], part = group.length ? `PARTITION BY ${group.join(', ')}` : '';
        const src = inside({ select: [...names.map((n) => [ident(n), n]), [`ROW_NUMBER() OVER (${part}${part && ' '}ORDER BY ${[v.sql, ...t].join(', ')})`, 'nr'], [`COUNT(*) OVER (${part})`, 'n']], from, where: rows }, 'r');
        return finish(filled({ select: [...head, ...own, ...list], from: src, where: [`nr = FLOOR(n * ${Number(c.args[1].v) / 100} + 0.5)`] }, out), hasTime);
      }
      if (!group.length) { const r = finish({ select: chosen, from, where: rows }, hasTime); return { ...r, q: { ...r.q, order: by, limit: 1, offset: undefined } }; }
      return finish(filled({ on: group, select: chosen, from, where: rows, order: [...group.map((g) => g + down), ...by] }, out), hasTime);
    }

    /** top() and bottom(): the rows with the highest and lowest values, in the order of time. */
    function tops() {
      const [c] = calls, [x0, ...rest] = c.args, x = single(x0), n = Number(rest.pop()?.v), v = value(x), by = [`${v.sql}${first === 'top' ? ' DESC' : ''}`, ...(timed ? ['time'] : [])], names = rest.map((r) => single(r).name), rows = present([x]);
      if (!n) no(`${first}() without a number of rows`);
      const list = [...tagged, ...(timed ? [['time', when]] : []), note(nameOf(c) === fields[0].as ? first : fields[0].as, v), ...rest.map((r) => note(r.name, value(r))), ...extras.map(({ e, as }) => note(as, value(e)))], outer = list.map(([, as]) => [ident(as), as]);
      if (step && inner) no(`${first}() per step of time in an inner query`);
      let src = from, w = rows; const need = [...new Set([...tags, ...(timed ? ['time'] : []), x.name, ...names, ...refs(extras.map((f) => f.e)).map((r) => r.name)])].map((k) => [ident(k), k]);
      if (names.length) { const k = [...group, ...names.map(ident)]; src = inside({ on: k, select: need, from, where: rows, order: [...k, ...by] }, 'r'); w = []; }
      if (!group.length) return finish({ select: outer, from: inside({ select: list, from: src, where: w, order: by, limit: n }, 'r') }, timed);
      return finish({ select: outer, from: inside({ select: [...list, [`ROW_NUMBER() OVER (PARTITION BY ${group.join(', ')} ORDER BY ${by.join(', ')})`, 'nr']], from: src, where: w }, 'r'), where: [`nr <= ${n}`] }, timed);
    }

    /** The rows or the results per step that a function goes through one after the other, as `value`. */
    function base(x, extra) {
      const agg = x?.is === 'call'; if (agg && (!step || STEP.test(x.name) || !RESULT.test(x.name))) no(step ? `${x.name}() in this place` : `${x.name}() inside another function without GROUP BY time()`);
      if (!agg) { single(x); if (step) no('GROUP BY time() with a function that goes from row to row'); }
      if (!timed) no('a function that goes from row to row on results that have no time');
      return compile({ ...s, tags, fields: [{ e: x, as: 'value' }], desc: false, limit: undefined, offset: undefined, slimit: undefined, soffset: undefined, every: false }, { inner: true, zeros: true, range, wider: wider + (agg ? extra * step : 0) });
    }
    /** difference(), derivative() and the others that go from row to row. */
    function steps() {
      const key = (c) => JSON.stringify(c.args[0]), kind = (c) => (/^(moving|cumul)/.test(c.name) ? c.name + c.args[1]?.v : /^non/.test(c.name) ? c.name : 'lag');
      if (extras.length) no(`the column ${nameOf(extras[0].e)} next to ${first}()`);
      if (s.desc) no(`${first}() with ORDER BY time DESC, where InfluxDB counts backwards`);
      if (new Set(calls.map((c) => key(c) + kind(c))).size > 1 || calls.some((c) => !STEP.test(c.name))) no(`${first}() next to other results`);
      const [c] = calls, n = Number(c.args[1]?.v), agg = c.args[0]?.is === 'call', b = base(c.args[0], first === 'moving_average' ? n - 1 : first === 'cumulative_sum' ? 0 : 1), type = b.cols.get('value').type;
      if (type === 'text' || type === 'bool') no(`${first}() of something that is not a number`);
      const secs = (x) => { const u = x.args[1]?.is === 'dur' ? x.args[1].ms / 1000 : x.args[1] ? no(`${x.name}() with this unit`) : undefined; return u; };
      const add = first === 'moving_average' ? [[`AVG(value) OVER (${over} ROWS BETWEEN ${n - 1} PRECEDING AND CURRENT ROW)`, 'mean'], [`ROW_NUMBER() OVER (${over})`, 'nr']] : first === 'cumulative_sum' ? [] : calls.some((x) => /derivative|elapsed/.test(x.name)) ? lags : lags.slice(0, 1);
      const leaf = (e) => {
        if (!calls.includes(e)) return undefined;
        if (/difference$/.test(e.name)) return { sql: 'value - before', type, loose: 2 };
        if (/derivative$/.test(e.name)) { const u = secs(e) ?? (agg ? step / 1000 : 1); return { sql: `${type === 'number' ? '(value - before)' : 'CAST(value - before AS double precision)'}${u === 1 ? '' : ` * ${u}`} / ${gap}`, type: 'number', loose: 1 }; }
        if (e.name === 'elapsed') { const u = secs(e) ?? 1e-9; return { sql: u === 1 ? gap : u < 1 ? `${gap} * ${Math.round(1 / u)}` : `FLOOR(${gap} / ${u})`, type: 'int', loose: u < 1 ? 1 : 0 }; }
        return { sql: e.name === 'moving_average' ? 'mean' : `SUM(value) OVER (${over} ROWS UNBOUNDED PRECEDING)`, type: e.name === 'moving_average' ? 'number' : type };
      };
      const list = fields.map(({ e, as }) => note(as, value(e, leaf)));
      const w = [...(first === 'moving_average' ? [`nr >= ${n}`] : first === 'cumulative_sum' ? [] : [calls.some((x) => /derivative/.test(x.name)) ? 'time > since' : 'before IS NOT NULL']), ...(/^non_negative/.test(first) ? ['value >= before'] : [])];
      if (agg && lo.length && first !== 'cumulative_sum') { const { m } = lo.at(-1); w.push(`time >= ${m.now ? bucket(shown(m), s) : stamp(Math.floor((m.ms - late) / step) * step + late)}`); }
      const src = add.length ? inside({ select: [...tagged, ['time', 'time'], ['value', 'value'], ...add], from: inside(b.q, 'r') }, 'r') : inside(b.q, 'r');
      return finish({ select: [...tagged, ['time', when], ...list], from: src, where: w }, true);
    }
    /** The surface under the line through the values. */
    function integral() {
      if (step) no('integral() per step of time');
      const [c] = calls, u = c.args[1]?.ms ? c.args[1].ms / 1000 : 1, src = inside({ select: [...tagged, ['time', 'time'], ['value', 'value'], ...lags], from: inside(base(c.args[0], 0).q, 'r') }, 'r');
      if (extras.length) no(`the column ${nameOf(extras[0].e)} next to a result over several rows`);
      const list = fields.map(({ e, as }) => note(as, value(e, (x) => (x === c ? { sql: `SUM((value + before) / 2.0 * ${gap})${u === 1 ? '' : ` / ${u}`}`, type: 'number', loose: 1 } : undefined))));
      return finish({ select: [...tagged, ...list], from: src, where: [], group: tagged.map(([t]) => t) }, false);
    }
  }
}

/** A regular expression as =, IN or LIKE where it is no more than that, and whether it finds an empty text. */
function regex(c, re, not) {
  const any = /^\(\?i\)/.test(re), body = re.replace(/^\(\?i\)/, ''), start = /^\^/.test(body), end = /(^|[^\\])\$$/.test(body), core = body.replace(/^\^/, '').replace(end ? /\$$/ : /(?!)/, '');
  const plain = (s) => !/[.*+?^${}()|[\]\\]/.test(s.replace(/\\[^\w]/g, '')), bare = (s) => s.replace(/\\(.)/g, '$1'), n = not ? 'NOT ' : '', like = (s) => bare(s).replace(/[\\%_]/g, '\\$&');
  let empty; try { empty = new RegExp(body, any ? 'i' : '').test(''); } catch { no(`the regular expression /${re}/`); }
  const list = (/^\(([^()]*)\)$/.exec(core)?.[1] ?? core).split('|'), pieces = core.split('.*');
  if (!core && start && end) return [`${c} IS ${not ? 'NOT ' : ''}NULL`, false];
  if (pieces.every((p) => !p)) return [not ? 'FALSE' : 'TRUE', false];
  const sql = start && end && !any && list.every(plain) && (list.length < 2 || /^\(/.test(core)) ? (list.length > 1 ? `${c} ${n}IN (${list.map((p) => quote(bare(p))).join(', ')})` : `${c} ${not ? '<>' : '='} ${quote(bare(list[0]))}`)
    : pieces.every(plain) ? `${c} ${n}${any ? 'I' : ''}LIKE ${quote(`${start ? '' : '%'}${pieces.map(like).join('%')}${end ? '' : '%'}`.replace(/%%+/g, '%'))}` : `${c} ${not ? '!' : ''}~${any ? '*' : ''} ${quote(body)}`;
  return [sql, empty !== not];
}
