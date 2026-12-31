/**
 * The plain form of a query (translatePlain.js) as InfluxQL.
 *
 * A measurement has one time, tags (text, what it can group by) and fields (the
 * values). SQL does not say which text is a tag, so all text is taken for one.
 * There is no NULL: a row is there when one of the chosen fields has a value,
 * a group when one of its results has, and a missing tag is an empty text.
 * What one SELECT cannot do is done by a SELECT around it, as InfluxQL can read
 * from its own results.
 */
import { influxLanguage } from './drivers/timeseries.js';
import { No, aggregates, all, each, isDay, isNumber, lit, output, parts, same, some } from './translatePlain.js';

const no = (what) => { throw new No(what); };
const WORDS = new Set('all alter analyze and any as asc begin by cardinality create continuous database databases default delete desc destinations diagnostics distinct drop duration end every explain false field for from grant grants group groups in inf insert into key keys kill limit measurement measurements name offset on or order password policies policy privileges queries query read replication resample retention revoke select series set shard shards show slimit soffset stats subscription subscriptions tag time to true user users values where with write'.split(' '));
const id = (n) => (/^[a-z_]\w*$/i.test(n) && !WORDS.has(n.toLowerCase()) ? n : `"${n.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\n')}"`);
const text = (v) => `'${v.replace(/['\\]/g, '\\$&').replace(/\n/g, '\\n')}'`;
const FLIP = { '=': '<>', '<>': '=', '<': '>=', '>=': '<', '>': '<=', '<=': '>' };
const TURN = { '=': '=', '<>': '<>', '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
const AGG = { avg: 'mean', sum: 'sum', min: 'min', max: 'max', stddev: 'stddev', mode: 'mode', first: 'first', last: 'last', spread: 'spread' };
const LONG = { day: 864e5, hour: 36e5, minute: 6e4, second: 1000, millisecond: 1 };
export const named = (e) => ({ case: 'CASE', scalar: 'a query inside a query', exists: 'EXISTS', json: 'a value inside JSON', part: `EXTRACT(${String(e.part).toUpperCase()} …)`, trunc: 'DATE_TRUNC on something else than the time', shift: 'arithmetic with the time', win: `${e.fn?.name.toUpperCase()}() OVER`, cast: 'this CAST', agg: `${e.name?.toUpperCase()}()`, fn: e.name === 'join' ? 'putting texts together' : `${e.name?.toUpperCase()}()` }[e.is] ?? 'this expression');

/* ── moments and steps of time ───────────────────────────────────────────── */

const span = (ms) => { const [u, size] = Object.entries({ d: 864e5, h: 36e5, m: 6e4, s: 1000, ms: 1 }).find(([, n]) => ms % n === 0) ?? no('a time shorter than a millisecond'); return `${ms / size}${u}`; };
const iso = (ms) => text(new Date(ms).toISOString().replace('.000Z', 'Z'));
/** `n` units later; the 31st of January and a month is the last of February. */
export function later(ms, n, unit) {
  if (LONG[unit]) return ms + n * LONG[unit];
  const d = new Date(ms), day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n * { month: 1, quarter: 3, year: 12, week: 0 }[unit]);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return unit === 'week' ? ms + n * 7 * 864e5 : +d;
}
export function start(ms, unit) {
  if (LONG[unit]) return Math.floor(ms / LONG[unit]) * LONG[unit];
  if (unit === 'week') return Math.floor((ms - 4 * 864e5) / 6048e5) * 6048e5 + 4 * 864e5;   // 1970 began on a Thursday
  const d = new Date(ms), m = d.getUTCMonth();
  return Date.UTC(d.getUTCFullYear(), unit === 'year' ? 0 : unit === 'quarter' ? m - (m % 3) : m, 1);
}
/** InfluxQL has no 1e21, and takes 21 digits for a whole number that is too large. */
const figure = (v) => (/e/.test(v) ? v.toLocaleString('en-US', { useGrouping: false, minimumFractionDigits: 1, maximumFractionDigits: 20 }) : String(v));
/** A moment that is the same for every row: { ms }, or { now: true, ms } for that long after now. */
export function moment(e, say, engine = 'InfluxQL') {
  const at = (x) => moment(x, say, engine);
  const cut = (m, unit) => { if (!m) return undefined; if (m.now) say(`${engine} cannot work out the start of a day or an hour: the query has the time of its translation in it.`); return { ms: start(m.now ? Date.now() + m.ms : m.ms, unit) }; };
  if (e.is === 'lit' && typeof e.v === 'string') {
    const v = e.v.replace(' ', 'T'), ms = Date.parse(!/T/.test(v) ? `${v}T00:00:00Z` : /(Z|[+-]\d\d(:?\d\d)?)$/.test(v) ? v.replace(/([+-]\d\d)$/, '$1:00') : `${v}Z`);
    return Number.isNaN(ms) ? undefined : { ms };
  }
  if (e.is === 'fn' && e.name === 'now') return { now: true, ms: 0 };
  if (e.is === 'fn' && e.name === 'current_date') return cut({ now: true, ms: 0 }, 'day');
  if (e.is === 'fn' && e.name === 'to_timestamp' && typeof e.args[0]?.v === 'number') return { ms: e.args[0].v * 1000 };
  if (e.is === 'cast' && isDay(e.to)) return e.to === 'date' ? cut(at(e.a), 'day') : at(e.a);
  if (e.is === 'trunc') return cut(at(e.a), e.unit);
  if (e.is !== 'shift') return undefined;
  const m = at(e.a); if (!m || e.parts.some(([n]) => typeof n !== 'number')) return undefined;
  return e.parts.reduce(({ now, ms }, [n, unit]) => {
    if (!now || LONG[unit]) return { now, ms: later(ms, n, unit) };
    say(`${engine} has no months: ${unit === 'year' ? 'a year is taken as 365 days' : 'a month is taken as 30 days'}.`);
    return { now, ms: ms + n * (unit === 'year' ? 365 : 30) * 864e5 };
  }, m);
}
const written = (m) => (!m.now ? iso(m.ms) : `now()${m.ms ? ` ${m.ms < 0 ? '-' : '+'} ${span(Math.abs(m.ms))}` : ''}`);
const TO_CHAR = [[/^YYYY$/, 'year'], [/^YYYY-MM(-01)?$/, 'month'], [/^YYYY-MM-DD$/, 'day'], [/^YYYY-MM-DD.HH24(:?00){0,2}$/, 'hour'], [/^YYYY-MM-DD.HH24:MI(:00)?$/, 'minute'], [/^YYYY-MM-DD.HH24:MI:SS$/, 'second']];

/* ── one SELECT ──────────────────────────────────────────────────────────── */

const and = (list) => { const l = [...new Set(list.flatMap((x) => (x?.and ? x.and : [x])))].filter((x) => x !== true); return l.includes(false) ? false : l.length > 1 ? { and: l } : l[0] ?? true; };
const or = (list) => { const l = list.flatMap((x) => (x?.or ? x.or : [x])).filter((x) => x !== false); return l.includes(true) ? true : l.length > 1 ? { or: l } : l[0] ?? false; };
const show = (c) => (typeof c === 'string' ? c : c.and ? c.and.map((x) => (x.or ? `(${show(x)})` : show(x))).join(' AND ') : c.or.map(show).join(' OR '));

function write({ items, from, where = true, by = [], fill, desc, ordered, limit, offset }) {
  if (where === false) no('a condition that is never true');
  if (offset) limit ??= 1e9;   // OFFSET alone skips rows again and again
  const l = [`SELECT ${items.join(', ')}`, `FROM ${from}`, where !== true && `WHERE ${show(where)}`, by.length && `GROUP BY ${by.join(', ')}${fill ? ' fill(none)' : ''}`, (desc || ordered) && `ORDER BY time${desc ? ' DESC' : ''}`, [limit !== undefined && `LIMIT ${limit}`, offset && `OFFSET ${offset}`].filter(Boolean).join(' ')].filter(Boolean);
  return l.join(l.join(' ').length > 100 ? '\n' : ' ');
}
const inside = (q) => `(${write(q).replace(/\n/g, ' ')})`;

class Select {
  constructor(q, say, inner = false) {
    if (q.union) no(q.union === 'all' || q.union === 'distinct' ? 'UNION' : q.union.toUpperCase());
    if (q.joins.length) no('a JOIN, as InfluxQL reads one measurement at a time');
    if (q.limit === 0) no('LIMIT 0');
    if (inner && (q.limit !== undefined || q.offset)) no('LIMIT in an inner query, which InfluxDB counts for each series');
    if (inner) q = { ...q, order: [] };
    Object.assign(this, { q, say, inner, src: q.from, out: new Map() });
    if (q.from.rows) no('rows that come from no table');
    if (q.from.query && (this.built = this.newest())) return;
    if (q.from.query) { this.below = new Select(q.from.query, say, true); this.from = inside(this.below.build()); } else { this.from = id(q.from.table); this.guess(); this.findTime(); }
  }

  /* ── columns ───────────────────────────────────────────────────────────── */

  /** What the query does with a column tells what it is, where nothing else does: 'text', 'bool', or 'amount' for a number of some kind. */
  guess() {
    const { q } = this, found = new Map(), mine = (e) => e?.is === 'col' && !e.type, note = (e, type) => { const c = e?.is === 'fn' && /^(lower|upper)$/.test(e.name) ? e.args[0] : e; if (mine(c)) found.set(c.name, type); };
    const of = (v) => ({ string: 'text', number: 'amount', boolean: 'bool' }[typeof v]), pair = (a, b) => { if (b?.is === 'lit' && !isDay(b.type)) note(a, of(b.v)); };
    const whole = [q.select.filter((s) => s.e).map((s) => s.e), q.where ?? [], q.group, q.having ?? [], q.order.map((o) => o.e)];
    each(whole, (e) => {
      if (e.is === 'cmp') { pair(e.a, e.b); pair(e.b, e.a); }
      if (e.is === 'in') pair(e.a, e.list?.[0]);
      if (e.is === 'like' || e.is === 'regex') note(e.a, 'text');
      if (e.is === 'bin') { note(e.a, 'amount'); note(e.b, 'amount'); }
      if ((e.is === 'agg' && /^(avg|sum|stddev|variance|percentile)/.test(e.name)) || (e.is === 'fn' && /^(round|abs|ceil|floor|sqrt)$/.test(e.name))) note(e.a ?? e.args[0], 'amount');
      if (e.is === 'and' || e.is === 'or') e.list.forEach((x) => note(x, 'bool'));
      if (e.is === 'not') note(e.a, 'bool');
      if (e.is === 'win') e.by.forEach((x) => note(x, 'text'));
    });
    note(q.where, 'bool'); q.group.forEach((x) => { if (x.name?.toLowerCase() !== 'time') note(x, 'text'); });
    if (found.size) each(whole, (e) => { if (mine(e)) e.type = found.get(e.name); });
    this.texts = [...(q.from.cols ?? found)].filter(([, t]) => t === 'text').map(([n]) => n);
  }
  /** A row has one date in InfluxDB, whatever its name was. */
  findTime() {
    const { q, src } = this, names = new Set();
    const add = (e) => { if (e?.is === 'col' && e.of === src.id && (!e.type || isDay(e.type))) names.add(e.name); };
    each([q.select.filter((s) => s.e).map((s) => s.e), q.where, q.group, q.having, q.order.map((o) => o.e)].filter(Boolean), (e) => {
      if (e.is === 'col' && (e.name.toLowerCase() === 'time' || isDay(e.type))) add(e);
      if (e.is === 'cmp') { if (isDay(e.b.type)) add(e.a); if (isDay(e.a.type)) add(e.b); }
      if (e.is === 'trunc' || e.is === 'part' || (e.is === 'cast' && isDay(e.to))) add(e.a);
      if (e.name === 'date_bin') add(e.args[1]);
    });
    const other = [...names].filter((n) => n.toLowerCase() !== 'time');
    if (other.length > 1 || (other.length && (names.size > 1 || src.cols?.has('time')))) no(`the date column ${other[0]}, as a row in InfluxDB has its time and no other date`);
    if (other.length) this.say(`InfluxDB calls the time of a row "time": ${other[0]} was taken for it.`);
    this.time = [...names][0];
  }
  /** What a column is here: { kind: 'time' | 'tag' | 'field', name }. */
  at(e) {
    if (e.of !== this.src.id) no('a query inside a query that uses the row around it');
    if (this.below) return this.below.out.get(e.name) ?? { kind: e.type === 'text' ? 'tag' : 'field', name: e.name };
    return { kind: e.name === this.time || e.name.toLowerCase() === 'time' || isDay(e.type) ? 'time' : e.type === 'text' ? 'tag' : 'field', name: e.name };
  }
  isTime(e) { return (e.is === 'col' && this.at(e).kind === 'time') || (e.is === 'cast' && e.to === 'timestamp' && this.isTime(e.a)); }
  isTag(e) { return e.is === 'col' && this.at(e).kind === 'tag'; }
  /** Could be a tag as well as a field, for all that is known. */
  vague(e) { return e.is === 'col' && !this.below && !e.type && !this.isTime(e); }
  number(e) {
    if (isNumber(e.type) || e.type === 'amount') return true;
    if (e.is === 'col') return !!this.below && !!this.at(e).number;
    return e.is === 'bin' || (e.is === 'agg' && !!e.a && this.number(e.a)) || (e.is === 'fn' && e.args.length > 0 && e.args.every((x) => this.number(x)));
  }
  /** Is there a value in every row that is left? */
  sure(e) {
    return this.src.filled?.has(e.name) || this.below?.always?.has(e.name) || parts(this.q.where).some((c) => (c.is === 'cmp' && [c.a, c.b].some((x) => some(x, (y) => y.is === 'col' && y.name === e.name))) || (c.is === 'in' && same(c.a) === same(e))
      || (c.is === 'like' && same(c.a) === same(e)) || (c.is === 'not' && c.a.is === 'null' && same(c.a.a) === same(e)) || (c.is === 'col' && same(c) === same(e)));
  }
  /** A start of an hour, a day …, as { unit } or { step, late } in milliseconds. */
  bucket(e) {
    if (e.is === 'trunc' && this.isTime(e.a)) return e.unit === 'week' ? { unit: 'week', step: 6048e5, late: 4 * 864e5 } : { unit: e.unit, step: LONG[e.unit], late: 0 };
    if (e.is === 'col' && this.isTime(e)) return this.below?.step;
    if (e.is === 'trunc') { const b = this.bucket(e.a); return b?.unit && LONG[e.unit] && b.step >= LONG[e.unit] ? b : undefined; }
    if (e.is === 'cast' && e.to === 'date' && this.isTime(e.a)) return { unit: 'day', step: 864e5, late: 0 };
    if (e.is === 'cast' && isDay(e.to)) { const b = this.bucket(e.a); return b && (e.to === 'timestamp' || !(b.step < 864e5)) ? b : undefined; }
    if (e.name === 'date_bin' && this.isTime(e.args[1])) { const [n, u] = e.args[0].v.split(' '), step = n * LONG[u.slice(0, -1)]; return { step, late: moment(e.args[2], this.say).ms % step }; }
    if (e.name === 'to_char' && this.isTime(e.args[0])) {
      const unit = TO_CHAR.find(([f]) => f.test(e.args[1].v))?.[1]; if (!unit) return undefined;
      if (!/DD$|SS$|:00:00$|:MI:00$/.test(e.args[1].v)) this.say.hint('InfluxDB shows the time in full, not in the form that TO_CHAR gave it.');
      return { unit, step: LONG[unit], late: 0 };
    }
    const bare = (x) => (x.is === 'cast' || x.name === 'nullif' ? bare(x.a ?? x.args[0]) : x);
    // DATEADD(minute, DATEDIFF(minute, 0, time) / 15 * 15, 0)
    if (e.is === 'shift' && e.a.is === 'lit' && e.parts.length === 1 && LONG[e.parts[0][1]] && typeof e.parts[0][0] === 'object') {
      const [n, unit] = e.parts[0], k = n.op === '*' && n.a.op === '/' && n.b.v === n.a.b.v ? n.b.v : 1, { ms } = moment(e.a, this.say), step = k * LONG[unit], whole = bare(k > 1 ? n.a.a : n);
      return (whole.name === 'days_between' || (whole.op === '/' && whole.b.v * 1000 === LONG[unit])) && start(ms, unit) === ms && some(whole, (x) => x.is !== 'col' && this.bucket(x)?.unit === unit) ? { step, late: ((ms % step) + step) % step } : undefined;
    }
    // to_timestamp(floor(extract(epoch from time) / 300) * 300)
    const m = e.name === 'to_timestamp' && e.args[0]?.op === '*' && [e.args[0].a, e.args[0].b], n = m && m.find((x) => x.is === 'lit')?.v, f = n && m.find((x) => x.is !== 'lit'), d = f && (f.is === 'bin' ? f : f.is === 'cast' ? f.a : f.args?.[0]);
    return d?.op === '/' && bare(d.b).v === n && d.a.is && some(d.a, (x) => x.part === 'epoch' && this.isTime(x.a)) ? { step: n * 1000, late: 0 } : undefined;
  }

  /* ── conditions ────────────────────────────────────────────────────────── */

  /** When `e` is true, or with `want` false when it is false. Not when it is neither, because of a value that is missing. */
  cond(e, want = true) {
    if (e.is === 'and' || e.is === 'or') {
      const every = (e.is === 'and') === want, list = e.list.map((x) => this.cond(x, want));
      if (!every && some(e, (x) => x.is === 'col' && this.isTime(x)) && list.filter((x) => typeof x !== 'boolean').length > 1) no('OR with a condition on the time');
      return every ? and(list) : or(list);
    }
    if (e.is === 'not') return this.cond(e.a, !want);
    if (e.is === 'lit') return e.v === want;
    if (e.is === 'col') return `${id(this.at(e).name)} = ${want}`;
    if (e.is === 'cmp') return this.compare(want ? e.op : FLIP[e.op], e.a, e.b);
    if (e.is === 'same' && want && e.b.is === 'lit' && e.b.v !== null) return this.compare('=', e.a, e.b);
    if (e.is === 'truth') return want || this.sure(e.a) ? this.cond(e.a, e.v === want) : no('IS NOT TRUE, as InfluxQL cannot look for a missing value');
    if (e.is === 'null') {
      const col = e.a.is === 'col' ? this.at(e.a) : no('IS NULL on something other than a column');
      if (col.kind === 'time' || this.src.filled?.has(e.a.name)) return !want;
      if (col.kind === 'tag') { if (want) this.say(`This finds the rows without the tag ${col.name}. If ${col.name} is a field, InfluxQL cannot look for a missing value.`); return want ? `${id(col.name)} = ''` : this.there(e.a); }
      return want ? no(`${col.name} IS NULL, as InfluxQL cannot look for a field without a value`) : `${id(col.name)} = ${id(col.name)}`;
    }
    if (e.is === 'in') {
      if (!e.list) no('IN with a query');
      const list = e.list.filter((x) => x.v !== null); if (!want && list.length < e.list.length) return false;
      return (want ? or : and)(list.map((x) => this.compare(want ? '=' : '<>', e.a, x)));
    }
    if (e.is === 'like') return this.matches(e.a, likeness(e), e.any, want);
    if (e.is === 'regex') return this.matches(e.a, /\(\?[=!<]|\\[1-9mMyYZ]|\[\[:[<>]|[\n]/.test(e.pattern) ? no('this regular expression, which has parts that InfluxDB does not know') : e.pattern, e.any, want);
    return no(named(e));
  }
  /** Not an empty text, which is what a missing tag is. */
  there(e) { return this.src.filled?.has(e.name) || `${id(this.at(e).name)} != ''`; }
  matches(a, pattern, any, want) {
    const low = a.is === 'fn' && /^(lower|upper)$/.test(a.name) ? a.args[0] : undefined; if (low) { any ||= pattern === pattern[a.name === 'lower' ? 'toLowerCase' : 'toUpperCase'](); a = low; }
    if (a.is !== 'col' || !(a.type === 'text' || !a.type) || (low && !any)) no(`LIKE or a regular expression on ${a.is === 'col' ? `${a.name}, which is not text` : named(a)}`);
    let empty; try { empty = new RegExp(pattern).test(''); } catch { empty = true; }
    return and([`${id(this.at(a).name)} ${want ? '=~' : '!~'} /${any ? '(?i)' : ''}${pattern.replace(/\\\/|\//g, '\\/')}/`, want === empty ? this.there(a) : true]);
  }
  compare(op, a, b) {
    if (a.is === 'lit' && b.is === 'lit') { const [x, y] = [a.v, b.v]; return x !== null && y !== null && { '=': x === y, '<>': x !== y, '<': x < y, '>': x > y, '<=': x <= y, '>=': x >= y }[op]; }
    if (a.is === 'lit' || (moment(a, () => {}) && !moment(b, () => {}))) return this.compare(TURN[op], b, a);
    if (b.is === 'lit' && b.v === null) return false;
    if (this.isTime(a)) { const m = moment(b, this.say) ?? no(b.is === 'scalar' ? 'a query inside a query' : 'the time compared with something that is not one moment'); return op === '<>' ? no('the time with <>') : `time ${op} ${written(m)}`; }
    if (a.is === 'part' && a.part === 'year' && this.isTime(a.a) && b.type === 'int') return this.compare(op, { is: 'trunc', type: 'timestamp', unit: 'year', a: a.a }, lit(`${b.v}-01-01`, 'date'));
    const step = this.bucket(a);
    if (step) {
      const m = moment(b, this.say) ?? no('the time compared with something that is not one moment');
      if (m.now) no('the start of a day or an hour compared with NOW()');
      const { unit, late } = step, from = unit ? start(m.ms, unit) : Math.floor((m.ms - late) / step.step) * step.step + late, to = unit ? later(from, 1, unit) : from + step.step, exact = from === m.ms;
      if (op === '=') return exact ? and([`time >= ${iso(from)}`, `time < ${iso(to)}`]) : false;
      if (op === '<>') return no('the start of a day or an hour with <>');
      return op === '<' || op === '>=' ? `time ${op} ${iso(exact ? from : to)}` : `time ${op === '<=' ? '<' : '>='} ${iso(to)}`;
    }
    if (typeof b.v === 'string') {
      if (a.is === 'fn' && /^(lower|upper)$/.test(a.name)) return b.v === b.v[a.name === 'lower' ? 'toLowerCase' : 'toUpperCase']() ? /=|<>/.test(op) && op.length < 3 && op !== '<=' && op !== '>=' ? this.matches(a, `^${plainly(b.v)}$`, true, op === '=') : no('texts compared with < or >') : false;
      if (a.is !== 'col') no(named(a));
      if (op !== '=' && op !== '<>') no('texts compared with < or >');
      if (op === '=' && !b.v) this.say.hint('A tag with an empty text and one that is missing are the same in InfluxDB.');
      return and([`${id(this.at(a).name)} ${op === '=' ? '=' : '!='} ${text(b.v)}`, op === '<>' ? this.there(a) : true]);
    }
    if (a.type === 'text' || b.type === 'text') no('two texts compared with each other');
    if (typeof b.v === 'boolean') return `${this.math(a, true)} ${op === '<>' ? '!=' : op} ${b.v}`;
    return `${this.math(a, true)} ${op === '<>' ? '!=' : op} ${this.math(b, true)}`;
  }

  /* ── values ────────────────────────────────────────────────────────────── */

  /** Arithmetic. `leaf` writes what it is made of; in a condition, `where`, whole numbers divide as in SQL. */
  math(e, where, leaf = (x) => (x.is === 'col' ? this.field(x) : undefined)) {
    if (where && e.is === 'fn' && !(e.args[0]?.is === 'col' && e.args[0].type === 'number')) return this.first(e);
    const at = (x) => this.math(x, where, leaf), tight = (x) => ((x.is === 'cast' ? x.a : x).is === 'bin' && !/^\w+\(.*\)$/.test(at(x)) ? `(${at(x)})` : at(x)), got = leaf(e);
    if (got) return got;
    if (e.is === 'lit') return typeof e.v === 'number' ? figure(e.v) : no('a plain text or NULL among the values');
    if (e.is === 'bin') {
      const zero = e.op === '/' && e.b.name === 'nullif' && e.b.args[1].v === 0, b = zero ? e.b.args[0] : e.b, sql = `${/[*/%]/.test(e.op) ? tight(e.a) : at(e.a)} ${e.op} ${tight(b)}`;
      if (zero) this.say.hint('A number divided by 0 is 0 in InfluxDB, not NULL.');
      if (e.op !== '/' || where || e.a.type === 'number' || b.type === 'number') return sql;
      if (e.a.type !== 'int' || b.type !== 'int') { this.say('Dividing two whole numbers drops the fraction in SQL. InfluxQL keeps it; put floor() around it if both are whole.'); return sql; }
      this.say.hint('Two whole numbers are divided with floor(), as SQL drops the fraction. Without it InfluxQL keeps the fraction.');
      return `floor(${sql})`;
    }
    if (e.is === 'cast' && (this.number(e.a) || !e.a.type) && isNumber(e.to)) return e.to === 'int' && e.a.type !== 'int' ? `round(${at(e.a)})` : e.scale !== undefined ? this.rounded(at(e.a), tight(e.a), e.scale) : at(e.a);
    const [x, y] = e.args ?? [];
    if (e.is !== 'fn' || !x) return no(named(e));
    if (e.name === 'round' && !y && x.type !== 'int') this.say.hint('InfluxDB rounds 2.5 to 3; some databases round a DOUBLE like that to the even number, 2.');
    if (e.name === 'round') return this.rounded(at(x), tight(x), y?.v ?? (y ? no('ROUND to a number of places that is worked out') : 0));
    if (e.name === 'trunc' && !y) { this.say.hint('InfluxQL has floor() and no TRUNC: they differ below 0.'); return `floor(${at(x)})`; }
    if (e.name === 'power') return `pow(${at(x)}, ${at(y)})`;
    if (/^(abs|ceil|floor|sqrt|exp|ln)$/.test(e.name)) return `${e.name}(${at(x)})`;
    // Where the group is there, its count is.
    if (e.name === 'coalesce' && x.is === 'agg' && (x.name === 'count' || this.single)) return at(x);
    return no(named(e));
  }
  /** A function in a condition only works for a plain column: the rest is worked out in a SELECT inside. */
  first(e) {
    const as = `value_${(this.worked = (this.worked ?? 0) + 1)}`;
    if (this.q.select.some((s) => s.star)) this.say.hint(`The result also has the column ${as}, which the condition needs.`);
    this.from = inside({ items: ['*', `${this.math(e)} AS ${as}`], from: this.from }); return as;
  }
  rounded(inner, tight, n) { return n ? `round(${tight} * ${10 ** n}) / ${10 ** n}` : `round(${inner})`; }
  field(e) { const c = this.at(e); return c.kind === 'time' ? no('arithmetic with the time') : c.kind === 'tag' ? no(`the text ${c.name} in arithmetic or in a function`) : id(c.name); }

  /* ── the whole ─────────────────────────────────────────────────────────── */

  build() {
    let { q } = this;
    if (this.built) return this.built;
    if (q.select.every((s) => s.e && !some(s.e, (x) => ['col', 'agg', 'win'].includes(x.is)))) no('rows of only fixed values, as InfluxQL needs a field or a tag in every query');
    if (q.select.some((s) => s.e && !some(s.e, (x) => ['col', 'agg', 'win'].includes(x.is)))) no('a fixed value as a column, which InfluxQL does not have');
    if (q.distinct) {
      const list = q.select.map((s) => s.e ?? no('SELECT DISTINCT *'));
      if (q.grouped) { if (!q.group.every((g) => list.some((e) => same(e) === same(g)))) no('DISTINCT on groups'); q = { ...q, distinct: false }; }
      else if (list.length > 1 ? list.every((e) => this.isTag(e) || this.vague(e) || this.bucket(e)) : this.isTag(list[0]) || this.bucket(list[0])) q = { ...q, distinct: false, grouped: true, group: list };
      else if (list.length === 1) q = { ...q, distinct: false, grouped: true, select: [{ as: q.select[0].as, e: { is: 'agg', name: 'distinct', type: list[0].type, a: list[0] } }], order: q.order.map((o) => ({ ...o, e: { is: 'agg', name: 'distinct', type: list[0].type, a: list[0] } })) };
      else no('DISTINCT with a field and something else, as InfluxQL groups only by time and tags');
      this.q = q;
    }
    return q.grouped ? this.grouped() : this.rows();
  }
  hintTime(has) { if (!has && !this.inner) this.say.hint('InfluxDB gives a column time with every result, asked for or not.'); }
  as(sql, name, own = sql) { return own === id(name) ? sql : `${sql} AS ${id(name)}`; }

  /** A SELECT of single rows. */
  rows() {
    const { q } = this, first = q.order[0]?.e; this.moves = !this.below || this.below.moves; this.tags = this.below?.tags;
    // top() sorts by a column, so what is worked out becomes one first.
    if (first && first.is !== 'col' && this.number(first) && !q.select.some((s) => s.star)) {
      const list = [...q.select, ...(q.order[0].at === undefined ? [{ as: 'sort', e: first }] : [])], src = { id: `sorted ${q.from.id}`, as: 'rows', cols: new Map(list.map((s) => [s.as, s.e.type])), filled: new Set(), query: { ...q, select: list, order: [], limit: undefined, offset: undefined } };
      const col = (s) => ({ is: 'col', of: src.id, name: s.as, type: s.e.type });
      return new Select({ ...q, from: src, where: undefined, select: q.select.map((s) => ({ as: s.as, e: col(s) })), order: q.order.map((o, i) => { const s = i ? list.find((x) => same(x.e) === same(o.e)) : list[o.at ?? list.length - 1]; return s ? { ...o, e: col(s) } : no('this ORDER BY'); }) }, this.say).build();
    }
    if (q.select.some((s) => s.e && some(s.e, (x) => x.is === 'win'))) return this.windows();
    let where = q.where ? this.cond(q.where) : true, { from } = this;
    let list = q.select;
    if (this.below && list.some((s) => s.star)) list = output(q) ?? no('SELECT * of a query whose columns are not known');
    const items = [], o = this.order(q.order);
    let timed = false, sure = false, only = true;
    for (const s of list) {
      if (s.star) { items.push('*'); timed = sure = true; only = false; continue; }
      const c = s.e.is === 'col' ? this.at(s.e) : undefined;
      if (c?.kind === 'time' || this.isTime(s.e)) { if (timed) no('the time twice in the list of columns'); timed = true; this.out.set(s.as, { kind: 'time', name: 'time' }); if (!this.inner && s.as !== 'time') items.push(`time AS ${id(s.as)}`); continue; }
      if (this.bucket(s.e)) no('the start of the hour or day of a single row: InfluxQL works it out only for GROUP BY');
      if (o.top && same(o.top.e) === same(s.e)) { items.unshift(this.as(o.top.sql, s.as, '')); only = false; this.out.set(s.as, { kind: 'field', name: s.as, number: true }); o.top.used = true; continue; }
      if (c?.kind === 'tag') { items.push(this.inner ? id(c.name) : this.as(id(c.name), s.as)); this.out.set(s.as, c); if (this.below) { only = false; sure = true; } continue; }
      only = false; sure ||= !!c && this.sure(s.e);
      items.push(this.as(this.math(s.e), s.as)); this.out.set(s.as, { kind: 'field', name: s.as, number: this.number(s.e) });
    }
    if (o.top && !o.top.used) { items.unshift(o.top.sql); only = false; }
    if (only) {
      if (this.below) no('only the time of a query inside');
      // Tags alone give no rows: they have to come out of rows that have fields.
      if (items.some((i) => !/^time AS /.test(i))) { from = inside({ items: ['*'], from, where, by: o.by }); where = true; } else items.push('*');
    } else if (!sure) this.missing('row');
    this.hintTime(timed);
    if (this.below && !items.length) no('only the time of a query inside');
    return { items, from, where, by: o.by, desc: o.desc, ordered: o.ordered, limit: o.top ? undefined : q.limit, offset: q.offset };
  }
  missing(what) { this.say.hint(what === 'row' ? 'InfluxDB has no NULL: a row without a value in any of the chosen fields is left out.' : 'InfluxDB has no NULL: a group without any value is left out, and next to other results its COUNT is empty instead of 0.'); }

  /** How the rows can come: by time, by the tags they are grouped by, or the highest first with top(). */
  emptyFirst(tags) { if (tags.some((t) => !this.src.filled?.has(t))) this.say.hint('A missing tag is an empty text in InfluxDB, and is sorted as one.'); }
  order(list) {
    const { q } = this, cut = q.limit !== undefined || q.offset !== undefined, sorted = this.below?.tags, still = this.below && !this.below.moves;
    const o = list.map((x) => ({ ...x, time: this.isTime(x.e), tag: this.isTag(x.e) && this.at(x.e).name }));
    if (!o.length) return { by: [] };
    const oneWay = (l) => l.every((x) => x.desc === o[0].desc), natural = (l, tags) => l.every((x, i) => x.tag && x.tag === tags?.[i]);
    if (o[0].time) {
      if (o.length > 1 && !(oneWay(o) && natural(o.slice(1), sorted))) this.say.hint('InfluxQL sorts only by time: rows of the same time come in an order of their own.'); else this.emptyFirst(o.slice(1).map((x) => x.e.name));
      return { by: [], desc: o[0].desc, ordered: true };
    }
    const tags = o.filter((x) => x.tag), rest = o.slice(tags.length);
    if (tags.length && o.slice(0, tags.length).every((x) => x.tag) && oneWay(o)) {
      if (still || !cut) this.emptyFirst(tags.map((x) => x.e.name));
      if (still && natural(tags, sorted) && !rest.length) return { by: [], desc: o[0].desc };
      // Rows that are grouped by tags come tag by tag, each by time.
      if (!cut && !still && rest.length < 2 && rest.every((x) => x.time) && tags.every((x, i) => !i || tags[i - 1].tag < x.tag)) return { by: tags.map((x) => id(x.tag)), desc: o[0].desc, ordered: rest.length > 0 };
    }
    if (o[0].e.is === 'col' && this.number(o[0].e) && !q.offset && (still || cut)) {
      if (!this.sure(o[0].e) && (q.limit === undefined || o[0].nullsFirst)) this.missing('row');
      if (o.length > 1) this.say.hint(`Rows with the same ${o[0].e.name} come in any order.`);
      if (still) this.say.hint('InfluxQL sorts only by time; top() and bottom() put these rows in order.'); else this.say.hint(`InfluxQL finds the ${o[0].desc ? 'highest' : 'lowest'} ${o[0].e.name} but gives these rows in the order of time.`);
      const sql = `${o[0].desc ? 'top' : 'bottom'}(${this.field(o[0].e)}, ${q.limit ?? 100000})`;
      return { by: [], top: { e: o[0].e, sql }, desc: false };
    }
    if (cut) no('ORDER BY something other than the time together with LIMIT');
    this.say('InfluxQL sorts only by time: the rows are the same, but they do not come in the order that was asked for.');
    return { by: [] };
  }

  /** ROW_NUMBER() per tag up to n: the first or last rows of each. */
  newest() {
    const { q } = this, part = q.from.query, nth = part?.select?.find((s) => s.e?.is === 'win' && s.e.fn.name === 'row_number');
    if (!nth || part.grouped || part.joins.length) return undefined;
    const [c, more] = parts(q.where), n = c?.is === 'cmp' && c.a.name === nth.as && typeof c.b.v === 'number' ? { '=': c.b.v === 1 && 1, '<=': c.b.v, '<': c.b.v - 1 }[c.op] : undefined;
    const { by } = nth.e, order = nth.e.order.filter((o) => !by.some((b) => same(b) === same(o.e)));
    const s = new Select({ ...part, select: [], group: by }, this.say);
    if (!n || more || part.limit !== undefined || part.offset !== undefined || !by.every((e) => s.isTag(e)) || order.length !== 1 || !s.isTime(order[0].e)) return no('ROW_NUMBER() other than for the first or last rows of each tag by time');
    const inside1 = (e) => part.select.find((x) => x.as === e.name)?.e ?? { ...e, of: part.from.id };
    const star = part.select.some((x) => x.star), select = q.select.flatMap((x) => (x.star ? part.select.filter((y) => y !== nth) : [{ as: x.as, e: x.e.is === 'col' && x.e.name !== nth.as ? inside1(x.e) : no('the ROW_NUMBER() itself in the list of columns') }]));
    if (star && q.select.some((x) => x.star)) this.say.hint(`The column ${nth.as} is not in the result.`);
    const tags = by.map((e) => s.at(e).name).sort(), { desc } = order[0], cut = q.limit !== undefined || q.offset !== undefined;
    // What comes after the tags that make a row the only one says nothing.
    let after = q.order.map((o) => ({ ...o, tag: o.e.is === 'col' && s.isTag(inside1(o.e)) && s.at(inside1(o.e)).name, time: o.e.is === 'col' && s.isTime(inside1(o.e)) }));
    const covered = after.findIndex((_, i) => tags.every((t) => after.slice(0, i + 1).some((o) => o.tag === t))); if (n === 1 && covered >= 0) after = after.slice(0, covered + 1);
    const natural = (down) => after.every((o, i) => (o.tag ? o.tag === tags[i] : o.time && i === tags.length) && o.desc === down);
    const inner = new Select({ ...part, select, order: [], limit: undefined, offset: undefined }, this.say, this.inner), built = inner.rows();
    this.out = inner.out; this.tags = tags;
    const fields = select.filter((x) => x.e && !s.isTag(x.e) && !s.isTime(x.e)), one = n === 1 && (fields.find((x) => x.e.is === 'col' && s.sure(x.e)) ?? (fields.length === 1 && fields[0].e.is === 'col' ? fields[0] : undefined));
    if (one) {
      const i = built.items.findIndex((x) => x === s.as(id(s.at(one.e).name), one.as));
      built.items[i] = `${desc ? 'last' : 'first'}(${id(s.at(one.e).name)}) AS ${id(one.as)}`; built.by = tags.map(id);
      if (!cut && natural(false)) return built;
      if (!cut && natural(true)) return { ...built, desc: true };
      const name = (x) => (s.isTag(x.e) ? s.as(id(s.at(x.e).name), x.as) : s.isTime(x.e) ? `time AS ${id(x.as)}` : id(x.as));
      if (after[0]?.time) { if (after.length > 1) this.say.hint('InfluxQL sorts only by time: rows of the same time come in an order of their own.'); return { items: select.filter((x) => !(s.isTime(x.e) && x.as === 'time')).map(name), from: inside({ ...built, items: built.items.filter((x) => !/^time AS /.test(x)) }), desc: after[0].desc, ordered: true, limit: q.limit, offset: q.offset }; }
    }
    if (this.inner) no('the first or last rows of each tag inside another query');
    if (cut) no('LIMIT on the first or last rows of each tag');
    if (!natural(desc)) this.say('InfluxQL sorts only by time: the rows are the same, but they do not come in the order that was asked for.');
    return { ...built, by: tags.map(id), desc, ordered: true, limit: n };
  }

  /** The functions that look at the row before: difference(), cumulative_sum(), moving_average(). */
  windows() {
    const { q } = this, wins = []; each(q.select.map((s) => s.e ?? no('SELECT * next to a window function')), (e) => { if (e.is === 'win') wins.push(e); });
    const [{ by, order }] = wins;
    if (wins.some((w) => same([w.by, w.order]) !== same([by, order])) || order.length !== 1 || order[0].desc || !this.isTime(order[0].e) || !by.every((e) => this.isTag(e))) no('a window function other than by time, and per tag');
    const tags = by.map((e) => this.at(e).name).sort(), items = []; let timed = false;
    for (const { e, as } of q.select) {
      if (this.isTime(e)) { timed = true; if (as !== 'time') items.push(`time AS ${id(as)}`); this.out.set(as, { kind: 'time', name: 'time' }); continue; }
      if (this.isTag(e) && tags.includes(this.at(e).name)) { const { name } = this.at(e); if (as !== name) items.push(`${id(name)} AS ${id(as)}`); this.out.set(as, { kind: 'tag', name }); continue; }
      const w = e.is === 'win' ? e : e.op === '-' && e.b.is === 'win' ? e.b : no(e.is === 'col' ? `the column ${e.name} next to a window function` : named(e)), { fn, frame } = w;
      const lag = e !== w && fn.name === 'lag' && same(fn.args[0]) === same(e.a) && fn.args[1].v === 1 && fn.args[2].v === null, x = lag ? e.a : fn.a;
      const sql = lag ? 'difference(#)' : e === w && fn.name === 'sum' && !fn.filter && (!frame || (frame.from === 'unbounded' && frame.to === 0)) ? 'cumulative_sum(#)' : e === w && fn.name === 'avg' && !fn.filter && frame?.rows && frame.from < 0 && frame.to === 0 ? `moving_average(#, ${1 - frame.from})` : no(named(w));
      if (x.is !== 'col') no('a window function over something other than a column');
      if (!this.sure(x)) this.missing('row');
      if (lag) this.say.hint('difference() has no row for the first value, where SQL gives NULL.');
      if (/^moving/.test(sql)) this.say.hint(`moving_average() starts with the first ${1 - frame.from} values together; SQL also gives the average of fewer.`);
      items.push(this.as(sql.replace('#', this.field(x)), as)); this.out.set(as, { kind: 'field', name: as });
    }
    if (tags.length && (q.limit !== undefined || q.offset !== undefined)) no('LIMIT with a window function per tag');
    const o = q.order.map((x) => ({ ...x, time: this.isTime(x.e), tag: this.isTag(x.e) && this.at(x.e).name })), whole = [...tags, 'time'];
    if (!o.every((x, i) => (x.time ? 'time' : x.tag) === whole[i] && !x.desc)) this.say('InfluxQL sorts only by time: the rows are the same, but they do not come in the order that was asked for.');
    this.hintTime(timed); this.tags = tags; this.moves = true;
    const where = q.where ? this.cond(q.where) : true;
    return { items, from: this.from, where, by: tags.map(id), limit: q.limit, offset: q.offset };
  }

  /** A SELECT with groups, or with one result over all rows. */
  grouped() {
    let { q } = this; let step; const tags = [];
    if (q.select.some((s) => s.star)) no('SELECT * with GROUP BY');
    for (const g of q.group) {
      const b = this.bucket(g);
      if (b && !b.step) no(`GROUP BY ${b.unit}, as InfluxQL has only steps of the same length, up to weeks`);
      if (b) { if (step) no('two steps of time in GROUP BY'); step = b; } else if (this.isTag(g) || (g.is === 'col' && !g.type && !this.isTime(g))) tags.push(this.at(g).name); else no(`GROUP BY ${g.is === 'col' ? `${g.name}, which is not a text` : named(g)}: InfluxQL groups only by time and by tags`);
    }
    if (tags.length && !this.below) this.say.hint(`InfluxQL groups only by tags: ${tags.join(' and ')} must be ${tags.length > 1 ? 'tags' : 'a tag'}, not ${tags.length > 1 ? 'fields' : 'a field'}.`);
    q = this.q = alike(q); if (q.fewer && q.group.length) this.missing('group');
    const list = aggregates([q.select.map((s) => s.e), q.having ?? [], q.order.map((o) => o.e)]);
    const isKey = (e) => q.group.some((g) => same(g) === same(e)), cut = q.limit !== undefined || q.offset > 0;
    if (!q.group.length && !list.some((e) => e.name === 'distinct')) { q.order = []; if (q.offset) no('OFFSET on a single result'); }
    const sorted = [...tags].sort(), o = q.order.map((x) => (isKey(x.e) ? (this.bucket(x.e) ? 'time' : this.at(x.e).name) : undefined)), oneWay = q.order.every((x) => x.desc === q.order[0].desc);
    const natural = oneWay && (tags.length ? [...sorted, ...(step ? ['time'] : [])] : ['time']).slice(0, o.length).every((n, i) => n === o[i]) && o.length <= tags.length + (step ? 1 : 0);
    const plainly1 = q.select.every(({ e, as }) => (isKey(e) ? this.bucket(e) || as === this.at(e).name : !some(e, (x) => isKey(x) || x.is === 'win')));
    if (this.inner ? q.having || q.order.length && (cut || !natural) || cut && tags.length || q.select.some(({ e }) => !isKey(e) && some(e, (x) => isKey(x) || x.is === 'win')) : q.having || !natural || (cut && tags.length) || !plainly1 || (tags.length && !list.length)) return this.around(list);
    if (o.length && tags.length) this.emptyFirst(q.order.filter((x) => this.isTag(x.e)).map((x) => x.e.name));
    return this.groups(list, step, sorted, isKey);
  }
  /** The groups by themselves, and a SELECT around them for what InfluxQL does not do with groups: conditions, order, names. */
  around(list) {
    if (!list.length) this.say.hint(FOR_THREE);
    const { q } = this, src = { id: `around ${q.from.id}`, as: 'groups', filled: new Set() };
    const keys = q.group.map((e) => ({ e, as: this.bucket(e) ? 'time' : this.at(e).name })), used = new Set(keys.map((k) => k.as));
    const found = list.map((e) => { let as = q.select.find((s) => s.e && same(s.e) === same(e))?.as ?? (e.a?.is === 'col' ? `${e.name}_${e.a.name}` : e.name); while (used.has(as)) as += '_1'; used.add(as); if (e.name === 'count') src.filled.add(as); return { e, as }; });
    src.query = { ...q, still: q.order.length > 0 || q.limit !== undefined, select: [...keys, ...found], having: undefined, order: [], limit: undefined, offset: undefined, distinct: false }; src.cols = new Map([...keys, ...found].map((s) => [s.as, s.e.type]));
    const put = (e) => { if (Array.isArray(e)) return e.map(put); if (!e || typeof e !== 'object') return e; const k = e.is && [...keys, ...found].find((s) => same(s.e) === same(e)); return k ? { is: 'col', of: src.id, name: k.as, type: e.type } : Object.fromEntries(Object.entries(e).map(([n, v]) => [n, put(v)])); };
    const outer = new Select({ select: q.select.map((s) => ({ as: s.as, e: put(s.e) })), joins: [], group: [], from: src, where: put(q.having), order: put(q.order), limit: q.limit, offset: q.offset }, this.say, this.inner);
    const built = outer.build(); Object.assign(this, { out: outer.out, tags: outer.tags, moves: outer.moves });
    return built;
  }
  groups(list, step, tags, isKey) {
    const { q } = this; let where = q.where ? this.cond(q.where) : true, { from } = this; const own = new Map();
    this.tags = tags; this.moves = !!step; this.step = step; this.always = new Set();
    // Of what the results are made: from a plain column at once, from the rest through a SELECT of single rows.
    const field = (e) => e?.is === 'col' && !this.isTag(e) && !this.isTime(e), col = (n) => ({ is: 'col', of: q.from.id, name: n, type: 'text' });
    const texts = list.filter((e) => e.a && (this.isTag(e.a) || (/^(count|distinct)$/.test(e.name) && this.vague(e.a)))).map((e) => this.at(e.a).name), ofTime = list.filter((e) => e.a && this.isTime(e.a));
    const known = this.below ? this.below.tags ?? [] : this.texts;
    const steady = list.find((e) => field(e.a) && this.sure(e.a))?.a ?? [...(q.from.cols ?? [])].filter(([n]) => q.from.filled?.has(n)).map(([n, type]) => ({ ...col(n), type })).find(field);
    let row;   // a column that is in every row
    if (list.some((e) => !e.a && e.name === 'count') || ofTime.length) {
      if (steady) row = id(this.at(steady).name);
      else {
        const t = [...tags, ...known].find((n) => !texts.includes(n));
        if (!t && (ofTime.length || list.length > 1 || !q.select.every((s) => isKey(s.e) || s.e.is === 'agg'))) no(`${ofTime.length ? `${ofTime[0].name.toUpperCase()} of the time` : 'COUNT(*)'} without knowing the columns: use a field that every row has instead`);
        if (!t) this.say('COUNT(*) of InfluxQL counts the values of each field, not the rows. For the rows, count one field that is always there.');
        else if (!this.below) this.say.hint('COUNT(*) counts rows, and InfluxQL only counts values. If a field has a value in every row, counting that field is shorter and faster.');
        row = t ? id(t) : '*';
      }
    }
    const byRow = row && row !== '*' && !steady && !this.below, stars = byRow || (texts.length && !this.below);
    for (const e of list) if (e.a && e.a.is !== 'col') own.set(same(e.a), own.get(same(e.a)) ?? { e: e.a, as: `value${own.size ? own.size + 1 : ''}` });
    // Compared with 1.8 on the same data: InfluxDB 3 gives nothing for this form, and no other form tried
    // still counted the rows that lack the tag on 1.8.
    if (byRow) this.say.hint(FOR_THREE);
    if (own.size || stars) {
      const plainOnes = [...new Set([...(this.below ? [...tags, ...texts].map(id) : []), ...list.filter((e) => field(e.a)).map((e) => id(this.at(e.a).name)), ...(row && !byRow ? [row] : [])])];
      from = inside({ items: [...(stars ? ['*'] : plainOnes), ...[...own.values()].map((x) => `${this.math(x.e)} AS ${x.as}`)], from, where, by: byRow ? [row] : [] }); where = true;
    }
    const name = (e) => (e.is === 'col' ? id(this.at(e).name) : own.get(same(e)).as);
    this.single = new Set(list.map((e) => same(e.a))).size === 1;
    const agg = (e) => {
      if (e.is !== 'agg' && !(e.name === 'element' && e.args[0].name === 'array_agg')) return undefined;
      if (e.a && this.isTime(e.a)) { if (list.length > 1 || step || !/^(min|max)$/.test(e.name)) no(`${e.name.toUpperCase()} of the time next to other results`); return `${e.name === 'max' ? 'last' : 'first'}(${row})`; }
      if (e.a?.type === 'text' && !/^(count|first|last|mode)$/.test(e.name)) no(`${e.name.toUpperCase()}() of a text`);
      if (e.a?.type === 'bool' && !/^(count|first|last|distinct)$/.test(e.name)) no(`${e.name.toUpperCase()}() of a column that is true or false`);
      if (e.name === 'count') return e.distinct ? `count(distinct(${name(e.a)}))` : `count(${e.a ? name(e.a) : row})`;
      if (e.distinct && !/^(min|max)$/.test(e.name)) no(`${e.name.toUpperCase()}(DISTINCT …)`);
      if (e.name === 'distinct') return list.length === 1 && !own.size ? `distinct(${name(e.a)})` : no('DISTINCT next to other results');
      if (e.name === 'variance') return `pow(stddev(${name(e.a)}), 2)`;
      if (/^percentile/.test(e.name)) {
        const at = e.desc ? 1 - e.at : e.at;
        if (e.name === 'percentile_cont' && at === 0.5) return `median(${name(e.a)})`;
        this.say(`percentile() of InfluxQL gives the value nearest to ${Math.round(at * 1e4) / 100} %, one that is in the data. It can be the one next to what SQL gives${e.name === 'percentile_cont' ? ', which lies between two values' : ''}.`);
        return `percentile(${name(e.a)}, ${Math.round(at * 1e6) / 1e4})`;
      }
      if (e.name === 'mode') this.say.hint('Where several values are the most frequent, InfluxDB may choose another one of them.');
      return `${AGG[e.name] ?? no(named(e))}(${name(e.a)})`;
    };
    const items = []; let timed = false;
    for (const { e, as } of q.select) {
      const b = isKey(e) && this.bucket(e);
      if (b) { if (timed) no('the same step of time twice in the list of columns'); timed = true; this.out.set(as, { kind: 'time', name: 'time' }); if (as !== 'time' && !this.inner) items.push(`time AS ${id(as)}`); continue; }
      if (isKey(e)) { this.out.set(as, { kind: 'tag', name: this.at(e).name }); if (this.src.filled?.has(e.name)) this.always.add(as); continue; }
      if (e.is === 'agg' && e.a && this.isTime(e.a)) { items.push(`time AS ${id(as)}`); timed = true; this.out.set(as, { kind: 'time', name: 'time' }); items.push(agg(e)); continue; }
      const sql = this.math(e, false, agg); items.push(this.as(sql, as, /^(\w+)\(/.exec(sql)?.[1] ?? '')); this.out.set(as, { kind: 'field', name: as, number: this.number(e) }); if (e.name === 'count') this.always.add(as);
    }
    if (!list.length) items.push('count(*)');
    if (list.length && !q.group.length) { if (q.where && list[0].name !== 'distinct') this.say.hint('Where nothing matches, InfluxDB gives no row at all, not one with 0 or NULL.'); } else if (list.length && !row && !list.some((e) => e.a?.is === 'col' && this.sure(e.a))) this.missing('group');
    if (step && !parts(q.where).some((c) => some(c, (x) => x.is === 'cmp' && /</.test(x.op) && (this.isTime(x.a) || this.bucket(x.a))))) this.say.hint('With GROUP BY time(), InfluxDB leaves out rows that are later than now.');
    this.hintTime(timed);
    const by = [...(step ? [`time(${span(step.step)}${step.late ? `, ${span(step.late)}` : ''})`] : []), ...tags.map(id)];
    // max(), first() and their like keep the time of their row, and in an inner query the results of a group then come as several rows.
    if (this.inner && list.some((e) => /^(min|max|first|last|percentile_\w+)$/.test(e.name) && !(e.at === 0.5 && e.name === 'percentile_cont'))) {
      if (list.length === 1 && !step && !q.still) this.moves = true;
      else if (list.length > 1 || !step) {
        const names = q.select.filter((s) => !isKey(s.e)); if (names.some((s) => s.e.type && !isNumber(s.e.type))) no('the first or last text of a group in an inner query');
        return { items: names.map((s) => `mean(${id(s.as)}) AS ${id(s.as)}`), from: inside({ items, from, where, by, fill: !!step }), by, fill: !!step };
      }
    }
    return { items, from, where, by, fill: !!step, desc: q.order[0]?.desc, ordered: q.order.some((x) => this.bucket(x.e)), limit: q.group.length || list[0].name === 'distinct' ? q.limit : undefined, offset: q.offset };
  }
}

const FOR_THREE = 'InfluxDB 3 gives no rows, empty values or an error for this InfluxQL. It takes SQL: for InfluxDB 3, translate to PostgreSQL instead.';

/** InfluxDB 3 takes SQL too, so a query that could be either says which it is. */
export const toInflux = (q, say) => {
  say.hint('This is what InfluxDB 1 and 2 answer. InfluxDB 3 reads some InfluxQL in another way; it takes SQL too.');
  const made = write(new Select(q, say).build());
  if (/\btop\(/.test(made)) say.hint('InfluxDB 3 gives the rows of top() in the order of their time, not of their values.');
  if (/FROM \(/.test(made) && /\btime AS /.test(made) && /\b(top|difference|moving_average|cumulative_sum)\(/.test(made)) say.hint(FOR_THREE);
  return { text: influxLanguage(made, 3) === 'influxql' ? made : `/* InfluxQL */ ${made}` };
};

const plainly = (v) => v.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
/** LIKE's pattern as a regular expression. */
function likeness({ pattern, escape }) {
  let out = '';
  for (let i = 0; i < pattern.length; i++) { const c = pattern[i]; out += c === escape && i + 1 < pattern.length ? plainly(pattern[++i]) : c === '%' ? '.*' : c === '_' ? '.' : plainly(c); }
  return `^${out}$`.replace(/^\^\.\*(?=.*[^$])/, '').replace(/(?<=[^^])\.\*\$$/, '');
}

/**
 * The last and first value by time are functions of their own in InfluxQL, and a
 * condition that all results share, as FILTER or as CASE, is one of the query.
 */
function alike(q) {
  const seen = [];
  const tidy = (e) => {
    if (Array.isArray(e)) return e.map(tidy);
    if (!e || typeof e !== 'object') return e;
    if (e.name === 'element' && e.args[0].name === 'array_agg' && e.args[1].v === 1 && e.args[0].order?.length === 1 && isDay(e.args[0].order[0].e.type ?? 'date')) return tidy({ ...e.args[0], is: 'agg', name: e.args[0].order[0].desc ? 'last' : 'first', type: e.type, order: undefined });
    if (e.op === '-' && e.a.name === 'max' && e.b.name === 'min' && e.a.is === 'agg' && same({ ...e.a, name: 'min' }) === same(e.b)) return tidy({ ...e.a, name: 'spread' });
    if (e.is === 'agg') {
      let { a, filter } = e; const c = a?.is === 'case' && a.whens.length === 1 ? a : undefined;
      if (c && ((e.name === 'sum' && c.else.v === 0) || c.else.v === null)) {
        const one = c.whens[0][1]; filter = all([filter, c.whens[0][0]].filter(Boolean)); a = one;
        if (one.v === 1 && e.name === 'sum') e = { ...e, name: 'count' };
        if (one.is === 'lit' && one.v !== null) { if (e.name !== 'count' || e.distinct) no('CASE in this function'); a = undefined; }
      }
      const plain = Object.fromEntries(Object.entries({ ...e, a, filter: undefined }).filter(([, v]) => v !== undefined));
      if (filter && a?.is === 'col' && parts(filter).some((x) => x.is === 'not' && x.a.is === 'null' && same(x.a.a) === same(a))) filter = all(parts(filter).filter((x) => !(x.is === 'not' && x.a.is === 'null' && same(x.a.a) === same(a))));
      seen.push(filter); return plain;
    }
    return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, tidy(v)]));
  };
  const out = { ...q, fewer: false, select: q.select.map((s) => ({ ...s, e: tidy(s.e) })), having: tidy(q.having), order: q.order.map((o) => ({ ...o, e: tidy(o.e) })) };
  const [first] = seen;
  if (seen.some((f) => same(f ?? lit(true)) !== same(first ?? lit(true)))) no('results with different conditions (FILTER or CASE) in one query');
  return first ? { ...out, where: all([...parts(q.where), first]), fewer: true } : out;
}
