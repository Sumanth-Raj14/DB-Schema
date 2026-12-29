/**
 * A search of Elasticsearch or OpenSearch as PostgreSQL's SQL. An index becomes
 * the table of its name, and an aggregation the columns of its name.
 *
 * A condition of Elasticsearch is true or false, never NULL. So each one is
 * written for when it is true and for when it is not: a document without the
 * field is among those that do not match.
 */
import { No, family, isDay, isNumber } from './translatePlain.js';
import { ident, text } from './translateFromMongo.js';

const no = (what) => { throw new No(what); };
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const listed = (x) => (x === undefined ? [] : Array.isArray(x) ? x : [x]);

/* ── conditions: { sql, by }, with the word that holds the whole of it together ── */

// SQL Server takes no TRUE as a condition.
const YES = { sql: '1 = 1' }, NONE = { sql: '1 = 0' };
function join(by, list) {
  const [end, rest] = by === 'AND' ? [NONE, YES] : [YES, NONE], l = list.filter((c, i) => c.sql !== rest.sql && list.findIndex((d) => d.sql === c.sql) === i);
  if (l.some((c) => c.sql === end.sql)) return end;
  return l.length > 1 ? { by, sql: l.map((c) => (c.by && c.by !== by ? `(${c.sql})` : c.sql)).join(` ${by} `) } : l[0] ?? rest;
}
const all = (list) => join('AND', list), any = (list) => join('OR', list);
const FLIP = { '>': '<=', '>=': '<', '<': '>=', '<=': '>' };
const like = (s) => s.replace(/[\\%_]/g, '\\$&');

/* ── dates ───────────────────────────────────────────────────────────────── */

const UNIT = { y: 'year', M: 'month', w: 'week', d: 'day', h: 'hour', H: 'hour', m: 'minute', s: 'second' };
const DATED = /^(now(?![a-z])|\d{4}-\d\d(-\d\d)?($|T|\|\|))/;
const span = (n, unit) => `INTERVAL '${Math.abs(n)} ${unit}${Math.abs(n) === 1 ? '' : 's'}'`;
const later = (sql, parts) => parts.reduce((s, [n, unit]) => (n ? `${s} ${n < 0 ? '-' : '+'} ${span(n, unit)}` : s), sql);
const literal = (t) => { const s = t.toISOString(); return s.endsWith('T00:00:00.000Z') ? `DATE '${s.slice(0, 10)}'` : `TIMESTAMP '${s.replace('T', ' ').replace(/(\.000)?Z$/, '')}'`; };
function add(t, n, unit) {
  const d = new Date(t);
  if (unit === 'year' || unit === 'month') {
    const day = d.getUTCDate(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + n * (unit === 'year' ? 12 : 1));
    d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())); return d;
  }
  return new Date(+d + n * { week: 6048e5, day: 864e5, hour: 36e5, minute: 6e4, second: 1e3 }[unit]);
}
function floor(t, unit) {
  const s = t.toISOString(), week = unit === 'week';
  const d = new Date(`${s.slice(0, { year: 4, month: 7, hour: 13, minute: 16, second: 19 }[unit] ?? 10)}${{ year: '-01-01T00:00:00', month: '-01T00:00:00', hour: ':00:00', minute: ':00', second: '' }[unit] ?? 'T00:00:00'}Z`);
  return week ? add(d, -((d.getUTCDay() + 6) % 7), 'day') : d;
}
/** A date with its date math. With `up`, Elasticsearch means the end of the day or hour that is named: then this is the start of the next one, and `moved`. */
function moment(v, up) {
  const [, now, date, math = ''] = /^(?:(now)|(.+?)(?:\|\||$))((?:[-+]\d*[yMwdhHms]|\/[yMwdhHms])*)$/.exec(String(v)) ?? no(`the date ${v}`);
  const steps = [...math.matchAll(/([-+/])(\d*)([yMwdhHms])/g)].map(([, op, n, u]) => ({ op, n: (op === '-' ? -1 : 1) * Number(n || 1), unit: UNIT[u] }));
  const rounded = steps.at(-1)?.op === '/' ? steps.at(-1).unit : undefined;
  if (now) {
    let sql = 'now()', shifts = [];
    steps.forEach(({ op, n, unit }, i) => {
      if (op !== '/') { shifts.push([n, unit]); return; }
      let end = up && i === steps.length - 1 ? 1 : 0;
      if (end && shifts.at(-1)?.[1] === unit) { shifts.at(-1)[0] += end; end = 0; }
      const days = sql === 'now()' && unit === 'day' && shifts.every(([, u]) => !/hour|minute|second/.test(u));
      sql = days ? later('CURRENT_DATE', shifts) : `date_trunc('${unit}', ${later(sql, shifts)})`; shifts = end ? [[end, unit]] : [];
    });
    return { sql: later(sql, shifts), moved: !!(up && rounded) };
  }
  const known = typeof v === 'number' ? '' : /^\d{4}(-\d\d(-\d\d(T\d\d(:\d\d(:\d\d([.,]\d+)?)?)?(Z|[+-]\d\d:?\d\d)?)?)?)?$/.exec(date) ?? no(`the date ${v}`);
  const [, , , hour, minute, second, ms, zone = 'Z'] = known;
  const day = date?.slice(0, 10);
  let t = new Date(typeof v === 'number' ? v : `${day}${'2000-01-01'.slice(day.length)}T${hour ? date.slice(11, 13) : '00'}:${minute ? date.slice(14, 16) : '00'}:${second ? date.slice(17, 19) : '00'}${ms ? ms.replace(',', '.').slice(0, 4) : ''}${zone}`);
  if (Number.isNaN(+t)) no(`the date ${v}`);
  for (const { op, n, unit } of steps) t = op === '/' ? floor(t, unit) : add(t, n, unit);
  // A month or a year by itself is its first day.
  const grain = steps.length || typeof v === 'number' || ms ? rounded : second ? 'second' : minute ? 'minute' : hour ? 'hour' : 'day';
  return { sql: literal(up && grain ? add(t, 1, grain) : t), iso: t.toISOString(), moved: !!(up && grain), day: +floor(t, 'day') === +t && grain === 'day', short: day?.length < 10 && !steps.length };
}
const FORMAT = { yyyy: 'YYYY', uuuu: 'YYYY', MMMM: 'FMMonth', MMM: 'Mon', MM: 'MM', M: 'FMMM', dd: 'DD', d: 'FMDD', HH: 'HH24', H: 'FMHH24', hh: 'HH12', mm: 'MI', ss: 'SS', SSS: 'MS', EEEE: 'FMDay', EEE: 'Dy', E: 'Dy', a: 'AM' };
const NAMED = { date: 'yyyy-MM-dd', strict_date: 'yyyy-MM-dd', year: 'yyyy', year_month: 'yyyy-MM', year_month_day: 'yyyy-MM-dd', date_hour_minute_second: "yyyy-MM-dd'T'HH:mm:ss" };
const written = (f) => { const one = f.split('||')[0]; return (NAMED[one] ?? one).replace(/'([^']*)'|([A-Za-z])\2*/g, (m, quoted) => (quoted !== undefined ? `"${quoted}"` : FORMAT[m] ?? no(`the date format ${f}`))); };

/* ── the small language of bucket_script and bucket_selector ─────────────── */

const MATHS = { 'Math.round': 'ROUND', 'Math.floor': 'FLOOR', 'Math.ceil': 'CEIL', 'Math.abs': 'ABS', 'Math.sqrt': 'SQRT' };
/** Arithmetic and comparisons of `params`, as { sql, whole }. */
function formula(script, params) {
  const source = typeof script === 'string' ? script : script?.source ?? no('a stored script');
  const list = source.replace(/^\s*return\s+|;\s*$/g, '').match(/\d+(?:\.\d+)?|(?:params|Math)\.\w+|&&|\|\||[=!<>]=|\w+|\S/g) ?? [];
  let i = 0;
  const bad = () => no(`the script ${source}`), next = (...ops) => ops.includes(list[i]) && list[i++];
  const unit = () => {
    const t = list[i++] ?? bad();
    if (t === '(') { const x = either(); if (!next(')')) bad(); return { ...x, sql: `(${x.sql})` }; }
    if (t === '-') { const x = unit(); return { ...x, sql: `-${x.sql}` }; }
    if (t === '!') return { sql: `NOT ${unit().sql}` };
    if (/^\d/.test(t)) return { sql: t, whole: !t.includes('.'), sure: Number(t) !== 0 };
    if (t.startsWith('params.')) return params(t.slice(7)) ?? bad();
    if (!MATHS[t] || !next('(')) bad();
    const x = either(); if (!next(')')) bad();
    return { sql: `${MATHS[t]}(${t === 'Math.round' && !x.whole ? `CAST(${x.sql} AS NUMERIC)` : x.sql})` };
  };
  const chain = (below, ops, make) => () => { let x = below(); for (let op; (op = next(...ops));) x = make(op, x, below()); return x; };
  // Elasticsearch counts with fractions, and leaves out what is divided by nothing.
  const times = chain(unit, ['*', '/', '%'], (op, a, b) => (op === '/' ? { sql: `${a.sql}${a.whole ? ' * 1.0' : ''} / ${b.sure ? b.sql : `NULLIF(${b.sql}, 0)`}` } : { sql: `${a.sql} ${op} ${b.sql}`, whole: a.whole && b.whole }));
  const plus = chain(times, ['+', '-'], (op, a, b) => ({ sql: `${a.sql} ${op} ${b.sql}`, whole: a.whole && b.whole }));
  const test = chain(plus, ['>=', '<=', '==', '!=', '>', '<'], (op, a, b) => ({ sql: `${a.sql} ${{ '==': '=', '!=': '<>' }[op] ?? op} ${b.sql}` }));
  const both = chain(test, ['&&'], (_, a, b) => ({ sql: `${a.sql} AND ${b.sql}` }));
  const either = chain(both, ['||'], (_, a, b) => ({ sql: `${a.sql} OR ${b.sql}`, by: 'OR' }));
  const out = either(); return i < list.length ? bad() : out;
}

/* ── SELECT ──────────────────────────────────────────────────────────────── */

const column = ({ as, sql }) => (as === undefined || sql === ident(as) ? sql : `${sql} AS ${ident(as)}`);
const sorted = (order) => order.map((o) => `${o.sql ?? ident(o.as)}${o.desc ? ' DESC' : ''}${o.nulls ? ` NULLS ${o.nulls}` : ''}`).join(', ');
const select = ({ cols = [{ sql: '*' }], from, where = YES, group = [], having, order = [], limit, offset }) => [
  `SELECT ${cols.map(column).join(', ')}`, `FROM ${from}`, where !== YES && `WHERE ${where.sql}`, group.length && `GROUP BY ${group.join(', ')}`, having && `HAVING ${having}`,
  order.length && `ORDER BY ${sorted(order)}`, limit !== undefined && `LIMIT ${limit}`, offset && `OFFSET ${offset}`,
].filter(Boolean).join('\n');

const QUIET = /^(track_total_hits|track_scores|timeout|profile|explain|version|seq_no_primary_term|request_cache|preference|terminate_after|allow_partial_search_results|batched_reduce_size|stats|highlight|suggest)$/;
const MINOR = /^(shard_size|show_term_doc_count_error|execution_hint|collect_mode|value_type|precision_threshold|keyed|format|tdigest|hdr|sigma|extended_bounds|gap_policy|boost|_name|rewrite|lenient|analyzer|zero_terms_query|auto_generate_synonyms_phrase_query|slop|tie_breaker|max_expansions|prefix_length|relation|analyze_wildcard|allow_leading_wildcard|flags|quote_field_suffix)$/;
const METRICS = new Set(['avg', 'sum', 'min', 'max', 'value_count', 'cardinality', 'stats', 'extended_stats', 'percentiles']);
const GROUPS = new Set(['terms', 'date_histogram', 'histogram', 'composite', 'range', 'date_range', 'filters']);
const PIPES = new Set(['bucket_script', 'bucket_selector', 'bucket_sort', 'cumulative_sum', 'derivative']);
/** MySQL wants to see the written date among the groups, too. */
const grouping = (keys) => keys.flatMap((k) => (k.show ? [k.sql, k.show] : [k.sql]));
const kind = (a) => Object.keys(a).find((k) => !['aggs', 'aggregations', 'meta'].includes(k));
const under = (a) => a.aggs ?? a.aggregations ?? {};
const only = (o, names, what) => { for (const k in o) if (!names.includes(k) && !MINOR.test(k)) no(`${what} with "${k}"`); };

class Search {
  constructor(index, given, say) {
    this.say = say; this.from = ident(index);
    const mine = (given.columns ?? []).filter(([, , table]) => !table || table.toLowerCase() === index.toLowerCase());
    this.cols = new Map(mine.filter(([c]) => c !== '_id').map(([c, type, , required]) => [c, { type: family(type), required }]));
  }

  /** A field as a column. name.keyword is the same value as name, taken as a whole. */
  col(path) {
    if (path === '_id') { this.say('Elasticsearch gives every document an _id. A table has no such column: compare the one that holds its key.'); return { name: path, sql: '_id', type: 'text', whole: true }; }
    if (path[0] === '_') no(`the field ${path}`);
    const name = this.cols.has(path) ? path : path.replace(/\.keyword$/, ''), known = this.cols.get(name);
    return { name, sql: ident(name), type: known?.type, may: !known?.required, whole: name !== path };
  }
  texts() { const l = [...this.cols].filter(([, c]) => c.type === 'text').map(([n]) => n); return l.length ? l : no('a search in all fields, without knowing the columns of the table'); }
  value(v, c) {
    if (isNumber(c.type) && typeof v === 'string' && v.trim() && !Number.isNaN(Number(v))) v = Number(v);
    if (c.type === 'bool' && /^(true|false)$/.test(v)) v = String(v) === 'true';
    if (c.type === 'text' && typeof v !== 'object') v = String(v);
    return typeof v === 'string' ? text(v) : typeof v === 'boolean' ? String(v).toUpperCase() : typeof v === 'number' ? String(v) : no(`the value ${JSON.stringify(v)} for ${c.name}`);
  }

  /* ── conditions ────────────────────────────────────────────────────────── */

  leaf(c, want, yes, nay) { const [y, n] = [yes, nay].map((s) => (typeof s === 'string' ? { sql: s } : s)); return want ? y : c.may ? any([n, { sql: `${c.sql} IS NULL` }]) : n; }
  dated(c, v) { return isDay(c.type) || (!c.type && DATED.test(v)); }
  is(c, v, want) {
    if (this.dated(c, v)) {
      const from = moment(v), to = moment(v, true);
      if (to.moved && !(c.type === 'date' && from.day)) return this.leaf(c, want, all([{ sql: `${c.sql} >= ${from.sql}` }, { sql: `${c.sql} < ${to.sql}` }]), any([{ sql: `${c.sql} < ${from.sql}` }, { sql: `${c.sql} >= ${to.sql}` }]));
      return this.leaf(c, want, `${c.sql} = ${from.sql}`, `${c.sql} <> ${from.sql}`);
    }
    const value = this.value(v, c); return this.leaf(c, want, `${c.sql} = ${value}`, `${c.sql} <> ${value}`);
  }
  /** A field that is compared as a whole. */
  whole(path, v) {
    const c = this.col(path);
    if (!c.whole && typeof v === 'string' && !this.dated(c, v) && (c.type ?? 'text') === 'text') this.say(`${c.name} is compared as a whole, as Elasticsearch does with a keyword field. If ${c.name} is a text field there, the search looked at its single words in small letters.`);
    return c;
  }
  range(c, o, want) {
    const list = [];
    for (const [k, v] of Object.entries(o)) {
      const op = { gt: '>', gte: '>=', lt: '<', lte: '<=' }[k];
      if (!op) { if ((k === 'time_zone' && !/^(UTC|Z|[+-]00:?00)$/.test(v)) || !(MINOR.test(k) || k === 'time_zone')) no(`range with "${k}"`); continue; }
      if (v === null) continue;
      if (!this.dated(c, v)) {
        if (!c.type && (typeof v === 'string' || v > 1e11)) this.say(`The type of ${c.name} is not known. If it is a date, write ${v} as one.`);
        list.push([op, this.value(v, c)]); continue;
      }
      // > and <= a day mean the end of that day.
      const exact = moment(v); if (exact.short && (op === '>' || op === '<=')) this.say.hint(`Elasticsearch takes ${v} after ${k} as its first day only.`);
      const m = moment(v, (op === '>' || op === '<=') && !(c.type === 'date' && exact.day)); list.push([m.moved ? { '>': '>=', '<=': '<' }[op] : op, m.sql]);
    }
    if (!list.length) return this.there(c, want);
    list.sort(([a], [b]) => (a[0] === '>' ? 0 : 1) - (b[0] === '>' ? 0 : 1));
    const [[a, from], [b, to] = []] = list;
    if (a === '>=' && b === '<=') return this.leaf(c, want, `${c.sql} BETWEEN ${from} AND ${to}`, `${c.sql} NOT BETWEEN ${from} AND ${to}`);
    return this.leaf(c, want, all(list.map(([op, v]) => ({ sql: `${c.sql} ${op} ${v}` }))), any(list.map(([op, v]) => ({ sql: `${c.sql} ${FLIP[op]} ${v}` }))));
  }
  there(c, want) { return { sql: `${c.sql} IS ${want ? 'NOT ' : ''}NULL` }; }
  /** At least so many of the conditions. */
  least(n, make, want) {
    const list = make(want), few = n <= 1; if (n > list.length) return want ? NONE : YES; if (few || n >= list.length) return (few === want ? any : all)(list);
    return { sql: `${make(true).map((c) => `CASE WHEN ${c.sql} THEN 1 ELSE 0 END`).join(' + ')} ${want ? '>=' : '<'} ${n}` };
  }
  /** minimum_should_match out of so many. */
  share(m, count, normal) {
    if (m === undefined) return normal;
    const [, less, n, part] = /^(-?)(\d+)(%?)$/.exec(m) ?? no(`"minimum_should_match": "${m}"`), k = part ? Math.floor((count * n) / 100) : Number(n);
    return less ? count - k : k;
  }
  match(path, o, want, phrase) {
    const { query, operator = 'or', minimum_should_match: m, fuzziness = 0, ...more } = isObject(o) ? o : { query: o }, c = this.col(path);
    only(more, [], 'match'); if (Number(fuzziness) !== 0) no('a fuzzy search ("fuzziness")');
    if (c.whole || (c.type && c.type !== 'text') || typeof query !== 'string' || this.dated(c, query)) return this.is(c, query, want);
    const words = phrase ? [query.trim()] : query.match(/[\p{L}\p{N}_]+(?:['.][\p{L}\p{N}_]+)*/gu) ?? [];
    if (!words.length || !words[0]) return want ? NONE : YES;
    this.say(`Elasticsearch looks for whole words in ${c.name}. Here the letters are found anywhere in it, whatever the case.`);
    return this.least(/^and$/i.test(operator) ? words.length : words.length > 1 ? this.share(m, words.length, 1) : 1, (w) => words.map((x) => this.leaf(c, w, `${c.sql} ILIKE ${text(`%${like(x)}%`)}`, `${c.sql} NOT ILIKE ${text(`%${like(x)}%`)}`)), want);
  }
  matchAny({ query, fields, type = 'best_fields', operator = 'or', ...more }, want) {
    const names = fields ? [...new Set(listed(fields).map((f) => f.replace(/\^[\d.]+$/, '')).flatMap((f) => (f.includes('*') ? this.texts().filter((n) => new RegExp(`^${f.replace(/\*/g, '.*')}$`).test(n)) : [f])))] : this.texts();
    const each = (q, w) => (w ? any : all)(names.map((f) => this.match(f, { query: q, operator, ...more }, w, /^phrase/.test(type))));
    if (type === 'cross_fields' && /^and$/i.test(operator)) return (want ? all : any)(query.split(/\s+/).filter(Boolean).map((x) => each(x, want)));
    return each(query, want);
  }
  /** `query_string` with field:value, words, AND, OR, NOT, brackets, ranges and *, as other queries. */
  line({ query, default_field: main, fields = main === undefined || main === '*' ? undefined : [main], default_operator: normal = 'or', ...more }) {
    only(more, [], 'query_string');
    const list = query.match(/"(?:\\.|[^"\\])*"|[[{][^\]}]*[\]}]|[()]|&&|\|\||(?:\\.|[^\s()":[\]{}\\])+:?|\S/g) ?? [];
    let i = 0;
    const plain = (v) => (/^(-?\d+(\.\d+)?|true|false)$/.test(v) ? JSON.parse(v) : undefined);
    const single = (t, field) => {
      if (/[~/^]|\\/.test(t.replace(/^".*"/, ''))) no(`${t} in query_string`);
      const compare = /^([<>]=?)(.+)$/.exec(t);
      if (compare || /^[[{]/.test(t)) {
        if (!field) no(`${t} without a field in query_string`);
        const [, a, from, to, b] = compare ? [] : /^([[{])\s*(\S+)\s+TO\s+(\S+?)\s*([\]}])$/.exec(t) ?? no(`${t} in query_string`), clean = (v) => (plain(v) ?? v.replace(/^"|"$/g, ''));
        return { range: { [field]: compare ? { [{ '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte' }[compare[1]]]: clean(compare[2]) } : { ...(from === '*' ? {} : { [a === '[' ? 'gte' : 'gt']: clean(from) }), ...(to === '*' ? {} : { [b === ']' ? 'lte' : 'lt']: clean(to) }) } } };
      }
      const quoted = t[0] === '"', v = quoted ? t.slice(1, -1) : t, names = field ? [field] : fields;
      if (field && v === '*') return { exists: { field } };
      if (!quoted && /[*?]/.test(v)) return { bool: { should: (names ?? this.texts()).map((f) => ({ wildcard: { [f]: { value: this.col(f).whole ? v : `*${v}*`.replace(/\*+/g, '*'), case_insensitive: !this.col(f).whole } } })) } };
      return { multi_match: { query: quoted ? v : plain(v) ?? v, ...(names ? { fields: names } : {}), type: quoted ? 'phrase' : 'best_fields' } };
    };
    const group = (field) => {
      const out = [], ops = new Set();
      while (i < list.length && list[i] !== ')') {
        let t = list[i++], not = false, must = false;
        if (/^(AND|&&|OR|\|\|)$/.test(t)) { ops.add(/AND|&&/.test(t) ? 'and' : 'or'); t = list[i++]; }
        while (/^(NOT|!)$/.test(t)) { not = !not; t = list[i++]; }
        if (/^[-+!]./.test(t) && !/^-\d/.test(t)) { [not, must] = [t[0] !== '+', t[0] === '+']; t = t.slice(1); }
        if (!t) no(`the query_string ${query}`);
        let at = field; if (/.:$/.test(t)) { at = t.slice(0, -1); t = list[i++] ?? no(`the query_string ${query}`); }
        let q;
        if (at === '_exists_') q = { exists: { field: t } }; else if (t === '(') { q = group(at); if (list[i++] !== ')') no(`the query_string ${query}`); } else q = single(t, at);
        out.push({ q, not, must });
      }
      if (ops.size > 1) no('AND beside OR without brackets in query_string');
      const and = [...ops, normal.toLowerCase()][0] === 'and', of = (f) => out.filter(f).map((x) => x.q);
      return { bool: { must: of((x) => !x.not && (and || x.must)), should: of((x) => !x.not && !and && !x.must), must_not: of((x) => x.not) } };
    };
    const q = group(); return i < list.length ? no(`the query_string ${query}`) : q;
  }
  bool({ must, filter, should, must_not: never, minimum_should_match: m, ...more }, want) {
    only(more, [], 'bool');
    const needed = [...listed(must), ...listed(filter)], some = listed(should), least = needed.length ? 0 : 1, n = some.length ? Math.max(least, this.share(m, some.length, least)) : 0;
    if (some.length && n < 1) this.say.hint('"should" beside "must" or "filter" only changes which rows come first, so it is left out.');
    const list = [...needed.map((q) => this.find(q, want)), ...(n > 0 ? [this.least(n, (w) => some.map((q) => this.find(q, w)), want)] : []), ...listed(never).map((q) => this.find(q, !want))];
    return (want ? all : any)(list);
  }
  /** The documents that a query finds, or with `want` false, all others. */
  find(q, want = true) {
    const [name, ...others] = Object.keys(q ?? {}); if (!name || others.length) no('a query that is not one kind of query in { }');
    const o = q[name], [path, ...rest] = Object.keys(o ?? {}).filter((k) => !/^(boost|_name)$/.test(k)), v = o?.[path];
    const plain = () => { if (!isObject(v)) return { value: v }; only(v, ['value', 'wildcard', 'case_insensitive'], name); return { value: v.value ?? v.wildcard, any: v.case_insensitive }; };
    const one = () => { if (!path || rest.length) no(`"${name}" that does not name exactly one field`); };
    switch (name) {
      case 'match_all': return want ? YES : NONE;
      case 'match_none': return want ? NONE : YES;
      case 'bool': return this.bool(o, want);
      case 'constant_score': return this.find(o.filter, want);
      case 'dis_max': return (want ? any : all)(o.queries.map((x) => this.find(x, want)));
      case 'function_score': case 'boosting': this.say.hint('The score is left out: SQL has no best matches first.'); return name === 'boosting' ? this.find(o.positive, want) : o.query ? this.find(o.query, want) : want ? YES : NONE;
      case 'exists': return this.there(this.col(o.field), want);
      case 'ids': { const c = this.col('_id'), l = o.values.map((x) => text(x)).join(', '); return { sql: `${c.sql} ${want ? '' : 'NOT '}IN (${l})` }; }
      case 'term': {
        one(); const { value, any: anyCase } = plain(), c = this.whole(path, value); if (!anyCase || typeof value !== 'string') return this.is(c, value, want);
        return this.leaf(c, want, `LOWER(${c.sql}) = ${text(value.toLowerCase())}`, `LOWER(${c.sql}) <> ${text(value.toLowerCase())}`);
      }
      case 'terms': {
        one(); if (!Array.isArray(v)) no('"terms" that takes its values from another index');
        const c = this.whole(path, v[0]); if (!v.length) return want ? NONE : YES;
        if (v.some((x) => this.dated(c, x))) return (want ? any : all)(v.map((x) => this.is(c, x, want)));
        const l = v.map((x) => this.value(x, c)).join(', '); return this.leaf(c, want, `${c.sql} IN (${l})`, `${c.sql} NOT IN (${l})`);
      }
      case 'range': one(); return this.range(this.col(path), v, want);
      case 'prefix': case 'wildcard': {
        one(); const { value, any: anyCase } = plain(), c = this.whole(path, value), word = `${anyCase ? 'I' : ''}LIKE`;
        const p = name === 'prefix' ? `${like(value)}%` : value.replace(/\\([\s\S])|[*?]|[%_]/g, (m, kept) => (kept ? like(kept) : { '*': '%', '?': '_' }[m] ?? `\\${m}`));
        return this.leaf(c, want, `${c.sql} ${word} ${text(p)}`, `${c.sql} NOT ${word} ${text(p)}`);
      }
      case 'regexp': {
        one(); const { value, any: anyCase } = plain(), c = this.whole(path, value), op = `~${anyCase ? '*' : ''}`;
        if (/[~&@#"<>]/.test(value.replace(/\\./g, ''))) no(`the regular expression ${value}, which has signs that only Elasticsearch knows`);
        // It is about the whole of the value.
        const [, start, inner, end] = /^(\.\*)?(.*?)(\.\*)?$/s.exec(value), body = inner.includes('|') && !(start && end) ? `(${inner})` : inner, p = text(`${start ? '' : '^'}${body}${end ? '' : '$'}`);
        return this.leaf(c, want, `${c.sql} ${op} ${p}`, `${c.sql} !${op} ${p}`);
      }
      case 'match': one(); return this.match(path, v, want);
      case 'match_phrase': case 'match_phrase_prefix': one(); return this.match(path, v, want, true);
      case 'match_bool_prefix': one(); return this.match(path, v, want);
      case 'multi_match': return this.matchAny(o, want);
      case 'query_string': return this.find(this.line(o), want);
      case 'simple_query_string': if (/[-+|"*()~]/.test(o.query)) no(`signs in the simple_query_string ${o.query}`); return this.matchAny({ query: o.query, fields: o.fields, operator: o.default_operator }, want);
      case 'fuzzy': case 'more_like_this': return no(`a search for similar words ("${name}")`);
      case 'script': return no('a script as a condition');
      case 'nested': case 'has_child': case 'has_parent': return no(`documents inside documents ("${name}")`);
      default: return no(`the query "${name}"`);
    }
  }

  /* ── documents ─────────────────────────────────────────────────────────── */

  order(sort) {
    return listed(sort).flatMap((s) => (typeof s === 'string' ? [[s, s === '_score' ? 'desc' : 'asc']] : Object.entries(s))).flatMap(([path, o]) => {
      if (path === '_score') { this.say.hint('The order by score is left out: SQL has no best matches first.'); return []; }
      if (path === '_doc' || path === '_shard_doc') return [];
      if (/^_(script|geo)/.test(path)) no(`a sort by ${path === '_script' ? 'a script' : 'distance'}`);
      const { order = 'asc', missing = '_last', ...more } = isObject(o) ? o : { order: o }, c = this.col(path), desc = /^desc$/i.test(order);
      only(more, ['unmapped_type', 'numeric_type'], 'sort');
      if (c.type === 'text') this.say.hint('Elasticsearch sorts capital letters before small ones.');
      if (!/^_(first|last)$/.test(missing)) return [{ sql: `COALESCE(${c.sql}, ${this.dated(c, missing) ? moment(missing).sql : this.value(missing, c)})`, desc }];
      return [{ sql: c.sql, desc, nulls: c.may && (missing === '_last') === desc ? missing.slice(1).toUpperCase() : undefined }];
    });
  }
  /** The columns that `_source` names, or none for all of them. */
  source(s, fields) {
    if (s === undefined || s === true) return [];
    if (s === false) return fields ? listed(fields).map((f) => (typeof f === 'string' ? f : f.field)) : no('"_source": false, which shows nothing of the documents');
    const yes = isObject(s) ? listed(s.includes ?? s.include) : listed(s), not = isObject(s) ? listed(s.excludes ?? s.exclude) : [];
    if (!not.length && !yes.some((f) => f.includes('*'))) return yes;
    if (!this.cols.size) no('"_source" with * or "excludes", without knowing the columns of the table');
    const fits = (l) => (n) => l.some((f) => new RegExp(`^${f.replace(/\./g, '\\.').replace(/\*/g, '.*')}(\\.|$)`).test(n));
    return [...this.cols.keys()].filter((n) => (!yes.length || fits(yes)(n)) && !fits(not)(n));
  }
  hits({ size, from, sort, collapse, _source: shown, fields, post_filter: after }, where) {
    if (size === undefined) this.say.hint('Without "size", Elasticsearch gives 10 rows and this app 100. Here all of them come.');
    if (after) where = all([where, this.find(after)]);
    const names = this.source(shown, fields), order = this.order(sort), cols = names.length ? names.map((n) => { const c = this.col(n); return { as: c.name, sql: c.sql }; }) : undefined;
    if (!collapse) return select({ cols, from: this.from, where, order, limit: size, offset: from });
    only(collapse, ['field'], 'collapse');
    // The best row of each group; the rows are then in that same order.
    const by = this.col(collapse.field).sql, nth = { as: 'nth', sql: `ROW_NUMBER() OVER (PARTITION BY ${by}${order.length ? ` ORDER BY ${sorted(order)}` : ''})` };
    const known = cols ?? (this.cols.size ? [...this.cols.keys()].map((n) => ({ as: n, sql: ident(n) })) : undefined);
    if (!known) this.say.hint('nth is the number of the row in its group: always 1.');
    return select({ cols: known, from: `(${select({ cols: [{ sql: '*' }, nth], from: this.from, where })}) AS t`, where: { sql: 'nth = 1' }, order, limit: size, offset: from });
  }

  /* ── aggregations ──────────────────────────────────────────────────────── */

  /** What an aggregation reads. */
  fed({ field, missing, script }, what) {
    if (script || field === undefined) no(`a script in "${what}"`);
    const c = this.col(field);
    return missing === undefined ? c : { ...c, may: false, sql: `COALESCE(${c.sql}, ${this.dated(c, missing) ? moment(missing).sql : this.value(missing, c)})` };
  }
  /** One total. `mode.rows`: for each row, over the rows of its group. `mode.groups`: over the groups of a group. */
  call(fn, arg, filter) {
    const plain = `${fn}(${arg})${filter ? ` FILTER (WHERE ${filter.sql})` : ''}`;
    return ({ rows, groups } = {}) => {
      if (!rows && !groups) return plain;
      if (/DISTINCT/.test(arg) || (groups && !/^(COUNT|SUM|MIN|MAX|AVG)$/.test(fn)) || /^PERC/.test(fn)) no(`${/DISTINCT/.test(arg) ? '"cardinality"' : fn.split('(')[0]} beside groups or documents inside the same group`);
      if (rows) return `${plain} OVER (PARTITION BY ${rows})`;
      const over = (f, x) => `${f}(${x}) OVER (PARTITION BY ${groups})`;
      return fn === 'AVG' ? `${over('SUM', this.call('SUM', arg, filter)())} * 1.0 / NULLIF(${over('SUM', this.call('COUNT', arg, filter)())}, 0)` : over(fn === 'COUNT' ? 'SUM' : fn, plain);
    };
  }
  /** A metric as columns: { as, make(mode), whole, may }. */
  measure(name, a, filter) {
    const what = kind(a), o = a[what]; only(o, ['field', 'missing', 'percents', 'script'], what);
    const c = this.fed(o, what), x = c.sql, whole = c.type !== 'number', call = (fn, arg = x) => this.call(fn, arg, filter), sum = (m) => `COALESCE(${call('SUM')(m)}, 0)`;
    if (/^(min|max|(extended_)?stats)$/.test(what) && c.type === 'bool') no(`"${what}" of ${c.name}, which is yes or no`);
    if (o.format && /^(date|timestamp)$/.test(c.type)) this.say.hint(`The format of ${name} is only how Elasticsearch writes the date. The SQL gives all of it.`);
    const STATS = { count: { make: call('COUNT'), whole: true }, min: { make: call('MIN'), may: true, whole }, max: { make: call('MAX'), may: true, low: true, whole }, avg: { make: call('AVG'), may: true, nan: true }, sum: { make: sum, whole } };
    switch (what) {
      case 'value_count': return [{ as: name, ...STATS.count }];
      case 'cardinality': this.say.hint('COUNT(DISTINCT) is exact. Elasticsearch\'s "cardinality" is close, but not exact when there are thousands of different values.'); return [{ as: name, make: call('COUNT', `DISTINCT ${x}`), whole: true }];
      case 'stats': return Object.entries(STATS).map(([k, m]) => ({ as: `${name}_${k}`, ...m }));
      case 'extended_stats':
        this.say.hint('Of "extended_stats", the bounds and the sum of squares are left out.');
        return [...Object.entries(STATS), ...Object.entries({ variance: 'VAR_POP', variance_sampling: 'VAR_SAMP', std_deviation: 'STDDEV_POP', std_deviation_sampling: 'STDDEV_SAMP' }).map(([k, fn]) => [k, { make: call(fn), may: true, nan: true }])].map(([k, m]) => ({ as: `${name}_${k}`, ...m }));
      case 'percentiles':
        this.say('Elasticsearch works out percentiles in its own way. Over very few or very many rows the result can differ.');
        return (o.percents ?? [1, 5, 25, 50, 75, 95, 99]).map((p) => ({ as: `${name}_${String(p).replace('.', '_')}`, may: true, nan: true, make: this.call(`PERCENTILE_CONT(${Number((p / 100).toFixed(6))}) WITHIN GROUP `, `ORDER BY ${x}`, filter) }));
      default: return [{ as: name, ...STATS[what] }];
    }
  }
  /** All totals among some aggregations: metrics, and what is only a filter with or without metrics in it. */
  totals(aggs, filter, prefix = '') {
    return Object.entries(aggs).flatMap(([n, a]) => {
      const what = kind(a), name = prefix + n;
      if (METRICS.has(what)) return this.measure(name, a, filter);
      if (what !== 'filter' && what !== 'missing') return no(what === 'top_hits' ? '"top_hits" in this place' : GROUPS.has(what) ? `the groups "${n}" in this place` : `the aggregation "${what}"`);
      const f = all([...(filter ? [filter] : []), what === 'filter' ? this.find(a.filter) : this.there(this.col(a.missing.field), false)]);
      return [{ as: name, whole: true, make: this.call('COUNT', '*', f === YES ? undefined : f) }, ...this.totals(under(a), f === YES ? undefined : f, `${name}_`)];
    });
  }
  /** The start of the hour, day or month that a date is in. */
  start(c, { calendar_interval: calendar, fixed_interval: fixed, interval = calendar ?? fixed, offset = 0, time_zone: zone = 'UTC' }) {
    if (!/^(UTC|Z|[+-]00:?00)$/.test(zone)) no(`the time zone ${zone} in "date_histogram"`);
    const [, n, u] = /^(\d*)([a-zA-Z]+)$/.exec(interval) ?? no(`the interval ${interval}`);
    const unit = { q: 'quarter', quarter: 'quarter' }[u] ?? UNIT[u] ?? (Object.values(UNIT).includes(u) ? u : no(`the interval ${interval}`));
    const back = /^([-+]?)(\d+)([yMwdhHms])$/.exec(offset) ?? (/^[-+]?0$/.test(offset) ? undefined : no(`the offset ${offset}`)), shift = back && [(back[1] === '-' ? -1 : 1) * back[2], UNIT[back[3]]];
    const many = Number(n || 1), seconds = many * ({ day: 86400, hour: 3600, minute: 60, second: 1 }[unit] ?? NaN), single = many === 1 ? unit : { 86400: 'day', 3600: 'hour', 60: 'minute' }[seconds];
    if (!single && Number.isNaN(seconds)) no(`the interval ${interval}`);
    if (seconds && (shift || !single)) return `date_bin(${span(many, unit)}, ${c.sql}, ${literal(shift ? add(new Date(0), ...shift) : new Date(0)).replace(/^DATE '(.*)'$/, "TIMESTAMP '$1 00:00:00'")})`;
    const out = `date_trunc('${single}', ${shift ? later(c.sql, [[-shift[0], shift[1]]]) : c.sql})${shift ? later('', [shift]) : ''}`; return c.type === 'date' && !/hour|minute|second/.test(single ?? unit) && !shift ? `CAST(${out} AS DATE)` : out;
  }
  /** The groups of one aggregation: { name, keys, where, order, size, totals, pipes, hits }. */
  level(name, a) {
    const what = kind(a), o = a[what], level = { name, what, where: [], order: [], pipes: [], totals: [] };
    const gaps = () => { if (!(o.min_doc_count > 0)) this.say('Elasticsearch also gives the empty steps in between, with a count of 0. Here they are left out.'); };
    const key = (as, c, sql = c.sql, more = {}) => ({ as, sql, type: c.type, may: c.may, from: c.sql, ...more });
    const dates = (as, c, spec) => {
      const sql = this.start(c, spec); if (!spec.format) return key(as, c, sql);
      // A month written as year and month is a group without being cut off first.
      const f = written(spec.format), [, unit, of] = /^(?:CAST\()?date_trunc\('(\w+)', (.*?)\)/.exec(sql) ?? [], shown = (x) => `to_char(${x}, ${text(f)})`;
      if (of === c.sql && { year: /^YYYY$/, month: /^YYYY\W?MM$/, day: /^YYYY\W?MM\W?DD$/, hour: /^YYYY\W?MM\W?DD\W+HH24$/, minute: /^YYYY\W?MM\W?DD\W+HH24\W?MI$/ }[unit]?.test(f)) return key(as, c, shown(c.sql));
      return key(as, c, sql, { show: shown(sql), apart: !/^YYYY(.?MM(.?DD.*)?)?$/.test(f) });
    };
    const steps = (as, c, { interval, offset = 0 }) => { const x = offset ? `(${c.sql} - ${offset})` : c.sql; return key(as, c, `FLOOR(${x} / ${Number.isInteger(interval) ? interval.toFixed(1) : interval}) * ${interval}${offset ? ` + ${offset}` : ''}`); };
    const there = (k) => { if (k.may) level.where.push({ sql: `${k.from} IS NOT NULL`, late: `${ident(k.as)} IS NOT NULL` }); return k; };
    const count = () => { if (o.min_doc_count > 1) level.least = o.min_doc_count; };
    for (const [n, x] of Object.entries(under(a))) {
      const k = kind(x);
      if (GROUPS.has(k) || (k === 'filter' && this.grouped(under(x)))) level.next = level.next ? no(`several groups side by side (${level.next[0]}, ${n}). Translate them one at a time`) : [n, x];
      else if (PIPES.has(k)) level.pipes.push([n, k, x[k]]); else if (k === 'top_hits') level.hits = level.hits ? no('two "top_hits"') : [n, x[k]]; else level.totals.push(...this.totals({ [n]: x }));
    }
    const sorts = (order, normal) => [...listed(order).flatMap(Object.entries), ...normal].map(([path, way]) => (/^_(key|term)$/.test(path) ? { as: name, desc: way === 'desc' } : { ...this.total(level, path), desc: way === 'desc' }));
    switch (what) {
      case 'terms': {
        only(o, ['field', 'missing', 'script', 'size', 'order', 'min_doc_count', 'include', 'exclude'], what);
        const c = this.fed(o, what), k = key(name, c); level.keys = [k];
        if (o.min_doc_count === 0) gaps();
        there(k); count(); level.size = o.size ?? 10; level.cut = true;
        for (const [f, want] of [[o.include, true], [o.exclude, false]]) if (f !== undefined) { if (isObject(f)) no('"terms" with partitions'); level.kept = true; level.where.push(this.find(Array.isArray(f) ? { terms: { [o.field]: f } } : { regexp: { [o.field]: f } }, want)); }
        level.order = sorts(o.order, o.order ? [] : [['_count', 'desc']]); if (!level.order.some((s) => s.as === name)) level.order.push({ as: name });
        return level;
      }
      case 'date_histogram': case 'histogram': {
        only(o, ['field', 'missing', 'script', 'calendar_interval', 'fixed_interval', 'interval', 'offset', 'time_zone', 'min_doc_count', 'order'], what);
        const c = this.fed(o, what); level.keys = [there(what === 'histogram' ? steps(name, c, o) : dates(name, c, o))]; gaps(); count();
        level.order = sorts(o.order, o.order ? [] : [['_key', 'asc']]); if (!level.order.some((s) => s.as === name)) level.order.push({ as: name });
        return level;
      }
      case 'composite':
        only(o, ['sources', 'size'], what); level.size = o.size ?? 10; level.cut = true;
        level.keys = o.sources.map((s) => {
          const [[as, x]] = Object.entries(s), t = kind(x), spec = x[t], c = this.fed(spec, t), desc = spec.order === 'desc', nulls = spec.missing_bucket && c.may;
          only(spec, ['field', 'calendar_interval', 'fixed_interval', 'interval', 'offset', 'time_zone', 'order', 'missing_bucket', 'missing_order'], what);
          const k = t === 'terms' ? key(as, c) : t === 'histogram' ? steps(as, c, spec) : t === 'date_histogram' ? dates(as, c, spec) : no(`"${t}" in "composite"`);
          if (t === 'date_histogram' && !spec.format) this.say.hint(`Elasticsearch writes ${as} as milliseconds since 1970. Here it is a date.`);
          const first = (spec.missing_order ?? (desc ? 'last' : 'first')) === 'first';
          level.order.push({ as, desc, nulls: nulls && first !== desc ? (first ? 'FIRST' : 'LAST') : undefined });
          return nulls ? k : there(k);
        });
        return level;
      default: return level;
    }
  }
  grouped(aggs) { return Object.values(aggs).some((a) => GROUPS.has(kind(a)) || (kind(a) === 'filter' && this.grouped(under(a)))); }
  /** A path to a total, such as "stats.avg", "late>_count" or "p[50.0]". */
  total(level, path) {
    if (path === '_count') return { as: 'doc_count', whole: true };
    if (path === '_key') return { as: level.name };
    const as = path.replace(/[>.]_count$|\.(value|doc_count)$/, '').replace(/\[([\d.]+)\]/, '.$1').replace(/\.0$/, '').replace(/[>.]/g, '_');
    const t = level.totals.find((x) => x.as === as) ?? no(`"${path}", which is not among the totals`); return { as, whole: t.whole, may: t.may, low: t.low, nan: t.nan };
  }
  /** The buckets that are listed one by one: ranges and filters. */
  listed(name, a) {
    const what = kind(a), o = a[what], tell = (n) => (Number.isInteger(n) ? n.toFixed(1) : String(n));
    if (what === 'filters') {
      const named = !Array.isArray(o.filters), list = Object.entries(o.filters).map(([k, q]) => [named ? k : undefined, this.find(q)]);
      only(o, ['filters', 'other_bucket', 'other_bucket_key'], what);
      return o.other_bucket || o.other_bucket_key ? [...list, [named ? o.other_bucket_key ?? '_other_' : undefined, all(Object.values(o.filters).map((q) => this.find(q, false)))]] : list;
    }
    only(o, ['field', 'ranges', 'missing', 'script', 'time_zone'], what);
    const c = this.fed(o, what), day = what === 'date_range';
    const label = (v) => (v === undefined ? '*' : !day ? tell(v) : moment(v).iso ?? v);
    if (day && o.ranges.some((r) => !r.key && (o.format || /now/.test(r.from + r.to)))) this.say.hint(`Give the ranges a "key" to have names of your own in ${name}.`);
    return o.ranges.map(({ key, from, to }) => [key ?? `${label(from)}-${label(to)}`, this.range(day ? { ...c, type: c.type ?? 'timestamp' } : c, { gte: from ?? null, lt: to ?? null }, true)]);
  }

  read(aggs, where) {
    const list = Object.entries(aggs), group = list.filter(([, a]) => GROUPS.has(kind(a)) || (/^(filter|missing)$/.test(kind(a)) && this.grouped(under(a))));
    if (!group.length) return select({ cols: this.totals(aggs).map((t) => ({ as: t.as, sql: t.make() })), from: this.from, where });
    if (list.length > 1) no(`several aggregations side by side (${list.map(([n]) => n).join(', ')}). Translate them one at a time`);
    const [[name, a]] = group;
    if (!GROUPS.has(kind(a))) this.say.hint(`The count of all of "${name}" is left out.`);
    if (kind(a) === 'filter') return this.read(under(a), all([where, this.find(a.filter)]));
    if (kind(a) === 'missing') return this.read(under(a), all([where, this.there(this.col(a.missing.field), false)]));
    const levels = [this.level(name, a)];
    for (let next; (next = levels.at(-1).next);) levels.push(this.level(...(kind(next[1]) === 'filter' ? no('a filter around groups inside other groups') : next)));
    const used = levels.flatMap((l) => [...(l.keys ?? [{ as: l.name }]).map((k) => k.as), ...l.totals.map((t) => t.as), ...l.pipes.map(([n]) => n)]), twice = used.find((n, i) => used.indexOf(n) !== i || n === 'doc_count');
    if (twice) no(`two aggregations with the name ${twice}`);
    const [level] = levels;
    if (levels.some((l) => !l.keys)) {
      if (levels.length > 1 || level.pipes.length || level.hits) no(`"${levels.find((l) => !l.keys).what}" together with other groups or steps`);
      return this.listed(name, a).map(([label, c]) => select({ cols: [...(label === undefined ? [] : [{ as: name, sql: text(label) }]), { as: 'doc_count', sql: 'COUNT(*)' }, ...level.totals.map((t) => ({ as: t.as, sql: t.make() }))], from: this.from, where: all([where, c]) })).join('\nUNION ALL\n');
    }
    if (level.hits) return this.top(levels, where);
    if (levels.length > 1) return this.nested(levels, where);
    const one = { cols: [...this.keys(level), { as: 'doc_count', sql: 'COUNT(*)' }, ...level.totals.map((t) => ({ as: t.as, sql: t.make() }))], from: this.from, where: all([where, ...level.where]), group: grouping(level.keys), having: level.least && `COUNT(*) >= ${level.least}`, order: this.sorts(level), limit: level.size };
    return level.pipes.length ? this.after(level, one) : select(one);
  }
  keys(level) { return level.keys.map((k) => ({ as: k.as, sql: k.show ?? k.sql })); }
  /** The maximum of nothing counts as less than all others, and the other totals of nothing as more. A date that is written with its day first is sorted as a date. */
  sorts(level, inside) {
    return level.order.map((o) => {
      const k = level.keys.find((x) => x.as === o.as && x.apart); if (k && (inside || level.keys.length > 1)) no('a date format that does not start with the year, together with other steps');
      if (o.nan && o.desc) this.say.hint(`Groups without a value for ${o.as} come first, as in Elasticsearch 8 and 9. In Elasticsearch 7 and OpenSearch they come last.`);
      return { ...o, sql: k && `MIN(${k.from})`, nulls: o.nulls ?? (o.low ? (o.desc ? 'LAST' : 'FIRST') : undefined) };
    });
  }
  /** The steps after the groups: they see the groups that are left after "size". */
  after(level, one) {
    const made = new Map(), order = this.sorts(level, true), where = [], [by] = level.keys, look = (path) => made.get(path) ?? { ...this.total(level, path), sql: ident(path === '_key' ? by.as : this.total(level, path).as) };
    const params = (paths) => (p) => { const path = typeof paths === 'string' && p === '_value' ? paths : paths[p]; const t = path && look(path); return t && { sql: made.has(path) ? `(${t.sql})` : t.sql, whole: t.whole }; };
    let limit, offset, sort = [];
    for (const [n, what, o] of level.pipes) {
      only(o, ['buckets_path', 'script', 'sort', 'from', 'size'], what); if (o.gap_policy && o.gap_policy !== 'skip') no(`"gap_policy": "${o.gap_policy}"`);
      if (what === 'bucket_script') made.set(n, { ...formula(o.script, params(o.buckets_path)), as: n, may: true });
      else if (what === 'bucket_selector') where.push(formula(o.script, params(o.buckets_path)));
      else if (what !== 'bucket_sort') {
        if (level.pipes.some(([, k]) => /selector|sort/.test(k)) || level.keys.length > 1) no(`"${what}" together with other steps`);
        const { sql } = look(o.buckets_path), over = `ORDER BY ${ident(by.as)}`; made.set(n, { sql: what === 'derivative' ? `${sql} - LAG(${sql}) OVER (${over})` : `SUM(${sql}) OVER (${over} ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)`, as: n, may: true });
      }
    }
    for (const [, , o] of level.pipes.filter(([, k]) => k === 'bucket_sort')) {
      sort = listed(o.sort).flatMap((s) => (typeof s === 'string' ? [[s, 'asc']] : Object.entries(s))).map(([path, w]) => { const t = look(path), desc = (w.order ?? w) === 'desc'; return { as: t.as, sql: made.has(path) ? undefined : t.sql, desc, nulls: t.may && desc ? 'LAST' : undefined, test: t.may && `${made.has(path) ? `(${t.sql})` : t.sql} IS NOT NULL` }; });
      // A group without any of the values is left out.
      if (sort.length && sort.every((s) => s.test)) where.push(any(sort.map((s) => ({ sql: s.test }))));
      limit = o.size; offset = o.from;
    }
    const rest = order.filter((o) => !sort.some((s) => s.as === o.as));
    return select({ cols: [{ sql: '*' }, ...[...made.values()].map(({ as, sql }) => ({ as, sql }))], from: `(${select(one.limit === undefined ? { ...one, order: [] } : one)}) AS t`, where: all(where), order: [...sort, ...rest], limit, offset });
  }
  /** Groups inside groups as one row for each of the innermost, each level cut and sorted by itself. */
  nested(levels, where) {
    const last = levels.at(-1), before = (i) => levels.slice(0, i).flatMap((l) => l.keys);
    for (const [i, l] of levels.entries()) {
      if (l.pipes.length || (i && l.hits) || l.least) no(l.least ? '"min_doc_count" in groups inside each other' : `"${l.pipes[0]?.[1] ?? 'top_hits'}" in groups inside each other`);
      l.own = l === last ? (as) => as : (as) => (as === 'doc_count' ? `${l.name}_doc_count` : as);
      l.ranked = l.cut || l.order[0].as !== l.name;
    }
    const totals = levels.flatMap((l, i) => {
      const mode = l === last ? undefined : { groups: before(i + 1).map((k) => k.sql).join(', ') };
      const sorted = mode && l.order.some((o) => o.as === 'doc_count');
      return [...(sorted || !mode ? [{ as: l.own('doc_count'), sql: this.call('COUNT', '*')(mode), hidden: !!mode }] : []), ...l.totals.map((t) => ({ as: t.as, sql: t.make(mode) }))];
    });
    const outer = levels.slice(0, -1).some((l) => l.totals.length || l.order.some((o) => o.as === 'doc_count')), ranked = levels.some((l) => l.ranked);
    if (outer && levels.slice(1).some((l) => l.kept)) no('"include" or "exclude" in groups inside others that are sorted by their count');
    // The totals of a group are about all of its documents, also those without a value for the groups inside.
    const late = outer ? levels.slice(1).flatMap((l) => l.where) : [], early = levels.flatMap((l) => l.where).filter((c) => !late.includes(c));
    const group = { cols: [...levels.flatMap((l) => this.keys(l)), ...totals], from: this.from, where: all([where, ...early]), group: grouping(before(levels.length)) };
    if (!ranked && !late.length) return select({ ...group, order: levels.flatMap((l) => this.sorts(l, true)) });
    const rank = (l, i) => { const p = before(i).map((k) => ident(k.as)).join(', '); return { as: `${l.name}_rank`, sql: `DENSE_RANK() OVER (${p ? `PARTITION BY ${p} ` : ''}ORDER BY ${sorted(this.sorts(l, true).map((o) => ({ ...o, as: l.own(o.as) })))})` }; };
    const shown = group.cols.filter((c) => !c.hidden).map(({ as }) => ({ as, sql: ident(as) }));
    const inner = { cols: [{ sql: '*' }, ...levels.flatMap((l, i) => (l.ranked ? [rank(l, i)] : []))], from: `(${select(group)}) AS t1`, where: all(late.map((c) => ({ sql: c.late }))) };
    return select({ cols: shown, from: `(${select(inner)}) AS t2`, where: all(levels.filter((l) => l.size !== undefined).map((l) => ({ sql: `${ident(`${l.name}_rank`)} <= ${l.size}` }))), order: levels.flatMap((l) => (l.ranked ? [{ as: `${l.name}_rank` }] : this.sorts(l, true))) });
  }
  /** The first documents of each group. */
  top(levels, where) {
    const [level] = levels, [, { size = 3, sort, _source: shown, ...more }] = level.hits;
    only(more, [], 'top_hits'); if (levels.length > 1 || level.pipes.length || level.least || level.keys.length > 1) no('"top_hits" together with other groups or steps');
    const names = this.source(shown), taken = [level.name, 'doc_count', ...level.totals.map((t) => t.as)], [k] = level.keys, order = this.order(sort), rows = k.sql;
    const cols = (names.length ? names.map((n) => this.col(n).name) : this.cols.size ? [...this.cols.keys()] : no('"top_hits" without "_source", without knowing the columns of the table')).filter((n) => !taken.includes(n)).map((n) => ({ as: n, sql: ident(n) }));
    if (!order.length) this.say.hint('"top_hits" without "sort" gives the best matches first. SQL gives any row of the group.');
    const base = { cols: [...this.keys(level), { as: 'doc_count', sql: `COUNT(*) OVER (PARTITION BY ${rows})` }, ...level.totals.map((t) => ({ as: t.as, sql: t.make({ rows }) })), ...cols, { as: 'nth', sql: `ROW_NUMBER() OVER (PARTITION BY ${rows}${order.length ? ` ORDER BY ${sorted(order)}` : ''})` }], from: this.from, where: all([where, ...level.where]) };
    const outer = base.cols.slice(0, -1).map(({ as }) => ({ as, sql: ident(as) })), by = this.sorts(level, true), first = { sql: `nth${size === 1 ? ' =' : ' <='} ${size}` };
    if (size === 1 || level.size === undefined) return select({ cols: outer, from: `(${select(base)}) AS t`, where: first, order: [...by, ...(size === 1 ? [] : [{ as: 'nth' }])], limit: level.size });
    return select({ cols: outer, from: `(${select({ cols: [{ sql: '*' }, { as: 'place', sql: `DENSE_RANK() OVER (ORDER BY ${sorted(by)})` }], from: `(${select(base)}) AS t1` })}) AS t2`, where: all([first, { sql: `place <= ${level.size}` }]), order: [{ as: 'place' }, { as: 'nth' }] });
  }
}

/** @returns {string} the search as PostgreSQL's SQL */
export function fromElastic(source, given, say) {
  const raw = source.trim();
  let body = { index: raw };
  if (raw.startsWith('{')) { try { body = JSON.parse(raw); } catch (e) { no(`this, as it is not valid JSON: ${e.message}`); } } else if (!raw || /\s/.test(raw)) no('anything but the name of an index or a search in JSON, such as {"index": "logs", "query": {"match_all": {}}}');
  const { index, query, aggs, aggregations = aggs ?? {}, size, from, sort, collapse, _source, fields, post_filter, ...more } = body;
  if (typeof index !== 'string' || !index) no('a search without the name of an index ("index": "…")');
  if (/[*,]|^_all$/.test(index)) no(`a search in several indexes at once (${index})`);
  const other = Object.keys(more).find((k) => !QUIET.test(k)); if (other) no(`"${other}"`);
  const search = new Search(index, given, say), where = query ? search.find(query) : YES;
  if (Object.keys(aggregations).length) {
    if (size !== 0) say('Without "size": 0, this app shows the documents and not the aggregations. The SQL gives the aggregations.');
    return search.read(aggregations, where);
  }
  if (size === 0) { say.hint('A search with "size": 0 only counts what it finds. The SQL gives that number.'); return select({ cols: [{ as: 'total', sql: 'COUNT(*)' }], from: search.from, where }); }
  if (query && !sort && /"(match|multi_match|match_phrase|query_string)"/.test(JSON.stringify(query))) say.hint('Elasticsearch gives the best matches first. SQL gives the rows in any order.');
  return search.hits({ size, from, sort, collapse, _source, fields, post_filter }, where);
}
