/**
 * The plain form of a query (translatePlain.js) as one Elasticsearch search.
 *
 * Stored columns come back as hits. Groups, distinct rows and worked-out
 * columns come back as the buckets of a composite aggregation, the last with
 * one bucket for each document: of a hit the app shows only what is stored, and
 * of a bucket everything but the lists of buckets below it.
 *
 * SQL's NULL is a field without a value. A condition is written for when it is
 * true and for when it is false; what is neither, because of a NULL, is in none
 * of the two. In a script (Painless), a value is { code, nulls }: `nulls` says
 * when there is none, and `code` is only good when there is one.
 */
import { No, aggregates, all, each, isDay, isNumber, lit, output, parts, some } from './translatePlain.js';
import { likeRegex, pretty } from './translateToMongo.js';

const no = (what) => { throw new No(what); };
/** The same expression, wherever it stands. x / 7 and x / 7.0 are not. */
const same = (e) => JSON.stringify(e, function (k, v) { return k === 'type' && this.is !== 'lit' ? undefined : v; });
const FLIP = { '=': '<>', '<>': '=', '<': '>=', '>=': '<', '>': '<=', '<=': '>' };
const TURN = { '=': '=', '<>': '<>', '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
const RANGE = { '<': 'lt', '<=': 'lte', '>': 'gt', '>=': 'gte' };
const MOST = 10000;   // rows of a query without a LIMIT, and the groups that are looked at before sorting by a total
const CAPITALS = 'Elasticsearch sorts capital letters before small ones.';
const DAY = 'yyyy-MM-dd', TIME = 'yyyy-MM-dd HH:mm:ss';
const UNITS = ['second', 'minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];
const MATH = { year: 'y', month: 'M', week: 'w', day: 'd', hour: 'h', minute: 'm', second: 's' };
const FORMAT = { YYYY: 'yyyy', MM: 'MM', DD: 'dd', HH24: 'HH', HH12: 'hh', HH: 'hh', MI: 'mm', SS: 'ss', MS: 'SSS', DDD: 'DDD', Mon: 'MMM', FMMonth: 'MMMM', FMDay: 'EEEE', Dy: 'EEE', Q: 'Q', FMMM: 'M', FMDD: 'd', FMHH24: 'H', IYYY: 'YYYY', IW: 'ww' };
const FIRST = { month: 'withDayOfMonth(1)', year: 'withDayOfYear(1)', week: 'with(ChronoField.DAY_OF_WEEK, 1)', quarter: 'with(IsoFields.DAY_OF_QUARTER, 1)' };
const PART = { year: 'getYear()', month: 'getMonthValue()', day: 'getDayOfMonth()', hour: 'getHour()', minute: 'getMinute()', doy: 'getDayOfYear()', isodow: 'get(ChronoField.DAY_OF_WEEK)', week: 'get(IsoFields.WEEK_OF_WEEK_BASED_YEAR)', isoyear: 'get(IsoFields.WEEK_BASED_YEAR)', quarter: 'get(IsoFields.QUARTER_OF_YEAR)', epoch: 'toEpochSecond()' };
const CALLED = { bool_or: 'max', bool_and: 'min', any_value: 'max' };
const SPREAD = { stddev: 'std_deviation_sampling', stddev_pop: 'std_deviation', variance: 'variance_sampling', var_pop: 'variance' };

const instant = (v) => { const t = new Date(/[T ]/.test(v) ? `${v.replace(' ', 'T')}${/(Z|[+-]\d\d(:?\d\d)?)$/.test(v) ? '' : 'Z'}` : `${v}T00:00:00Z`); return Number.isNaN(+t) ? no(`the date '${v}'`) : t.toISOString(); };

/* ── pieces of Painless ──────────────────────────────────────────────────── */

const quote = (s) => `'${String(s).replace(/[\\']/g, '\\$&')}'`;
const conj = (list) => { const l = [...new Set(list)].filter((s) => s !== 'true'); return l.includes('false') ? 'false' : l.map((s) => (l.length > 1 && / \|\| | \? /.test(s) ? `(${s})` : s)).join(' && ') || 'true'; };
const disj = (list) => { const l = [...new Set(list)].filter((s) => s !== 'false'); return l.includes('true') ? 'true' : l.map((s) => (l.length > 1 && / \? /.test(s) ? `(${s})` : s)).join(' || ') || 'false'; };
const negate = (s) => ({ true: 'false', false: 'true' }[s] ?? (/^\S+ == 0$/.test(s) ? s.replace('== 0', '> 0') : /^[\w.]+\([^()]*\)$/.test(s) ? `!${s}` : `!(${s})`));
/** Without the brackets around the whole of it. */
function bare(s) {
  if (!s.startsWith('(')) return s;
  let deep = 0, end = 0;
  for (const m of s.matchAll(/'(?:\\.|[^'\\])*'|[()]/g)) { if (m[0] === '(') deep++; else if (m[0] === ')' && !--deep) { end = m.index; break; } }
  return end === s.length - 1 ? s.slice(1, -1) : s;
}
/** A value that is null where there is none. */
const shown = ({ code, nulls }) => (!nulls.length ? bare(code) : disj(nulls) === 'true' ? 'null' : `if (${disj(nulls)}) return null; return ${bare(code)}`);

/** Texts one after another. Painless fails to compile a + beside a regular expression. */
const joined = (list) => (list.some((s) => s.includes('.matcher(')) ? `String.join('', [${list.map(bare).join(', ')}])` : `(${list.join(' + ')})`);

const round = (code, n) => `BigDecimal.valueOf(${bare(code)}).setScale(${n}, RoundingMode.HALF_UP).doubleValue()`;
/** The date format of Java, and whether it counts weeks. */
const pattern = (f) => {
  let week = false;
  const out = f.replace(/"([^"]*)"|FM(?:Month|Day|MM|DD|HH24)|YYYY|IYYY|IW|MM|DDD|DD|HH24|HH12|HH|MI|SS|MS|Mon|Dy|Q|[A-Za-z]+|'/g, (m, quoted) => { week ||= /^I/.test(m); return quoted !== undefined ? `'${quoted.replaceAll("'", "''")}'` : m === "'" ? "''" : FORMAT[m] ?? no(`TO_CHAR with ${m}`); });
  // Names in English; for weeks that start on Monday, the British calendar.
  if (week && /MMM|EEE/.test(out)) no('TO_CHAR with the ISO week and a name');
  return [out, week];
};
const formatter = (f) => { const [out, week] = pattern(f); return `DateTimeFormatter.ofPattern(${quote(out)}, Locale.${week ? 'UK' : 'ENGLISH'})`; };

/** A regular expression as Lucene has them, or undefined: over the whole text, and without most shorthands. */
function lucene(pattern) {
  const [, start, inner, end] = /^(\^?)(.*?)((?<!\\)\$)?$/s.exec(pattern);
  const body = inner.replaceAll('(?:', '(').replace(/\\d/g, '[0-9]').replace(/\\w/g, '[A-Za-z0-9_]').replace(/\\s/g, ' ');
  if (!/^(?:\\[^A-Za-z0-9]|\[\^?[^\][\\]+\]|[^\\[\]^$~<>&@#"])*$/.test(body) || /[*+?}][?+]|\(\?/.test(body) || (body.includes('|') && !/^\((?:[^()\\]|\\.)*\)$/.test(body) && (start || end))) return undefined;
  const whole = body.includes('|') && !body.startsWith('(') ? `(${body})` : body;
  return `${start || /^\.\*/.test(whole) ? '' : '.*'}${whole}${end || /\.\*$/.test(whole) ? '' : '.*'}`;
}

/* ── one query out of several ────────────────────────────────────────────── */

const swap = (x, to) => (Array.isArray(x) ? x.map((y) => swap(y, to)) : !x || typeof x !== 'object' || x.select || x.union ? x : x.is === 'col' ? to(x) : Object.fromEntries(Object.entries(x).map(([k, v]) => [k, swap(v, to)])));

/** A query over another one as a single query, where the inner one only names, filters, groups or numbers its rows. */
function merged(q, say) {
  const src = q.from;
  if (q.union) no(`${q.union === 'intersect' || q.union === 'except' ? q.union.toUpperCase() : 'UNION'}, as Elasticsearch answers one search at a time`);
  if (q.joins.length) no('a JOIN, as Elasticsearch searches one index at a time');
  if (src.rows) no('a query that reads no table');
  if (!src.query) return q;
  const inner = merged(src.query, say), items = output(inner), cut = inner.limit !== undefined || !!inner.offset, star = inner.select.some((s) => s.star);
  const put = (x) => swap(x, (c) => (c.of !== src.id ? c : items?.find((s) => s.as === c.name)?.e ?? (star ? { ...c, of: inner.from.id } : no(`the column ${c.name}`))));
  const nth = inner.select.find((s) => s.e?.is === 'win' && s.e.fn.name === 'row_number');
  const where = parts(q.where), first = nth && where.find((w) => w.is === 'cmp' && w.op === '=' && w.b.v === 1 && w.a.name === nth.as);
  const select = () => q.select.flatMap((s) => (s.star ? inner.select : [{ as: s.as, e: put(s.e) }]));
  if (first) {
    const { by } = nth.e, order = nth.e.order.filter((o) => !by.some((b) => same(b) === same(o.e)));
    if (where.length > 1 || by.length !== 1 || by[0].is !== 'col' || q.grouped || q.distinct || inner.grouped || cut) no('ROW_NUMBER() with more than PARTITION BY one column and = 1 around it');
    // One search has one order: it picks the row of each group, and sorts the groups.
    const last = put(q.order), rest = last.slice(1);
    const alike = (l) => l.every((o, i) => order[i] && same(o.e) === same(order[i].e) && o.desc === order[i].desc), own = last.length > 0 && alike(last);
    if (!own && last.length && (same(last[0].e) !== same(by[0]) || !alike(rest))) no(`one row for each ${by[0].name} in another order than by ${by[0].name}`);
    if (select().some((s) => s === nth)) say.hint(`${nth.as} is left out: it is always 1.`);
    return { ...inner, pick: by[0], select: select().filter((s) => s !== nth), order: own ? order : [last[0] ?? { e: by[0], desc: false, nullsFirst: false }, ...order], limit: q.limit, offset: q.offset };
  }
  if (inner.pick) no('a query over the first row of each group');
  if (inner.grouped || inner.distinct || cut) {
    if (q.grouped) no('an aggregate over the groups or the first rows of another query');
    if (cut && (where.length || q.order.length || q.distinct || q.offset)) no('a condition or an order after the LIMIT of another query');
    if (inner.distinct && !inner.grouped && q.select.length !== inner.select.length && !q.distinct) no('some columns of a DISTINCT query');
    const more = put(where);
    return { ...inner, select: select(), distinct: inner.distinct || q.distinct, order: q.order.length ? put(q.order) : inner.order, limit: cut ? Math.min(inner.limit ?? Infinity, q.limit ?? Infinity) : q.limit, offset: cut ? inner.offset : q.offset, ...(inner.grouped ? { having: all([...parts(inner.having), ...more]) } : { where: all([...parts(inner.where), ...more]) }) };
  }
  const one = { ...q, from: inner.from, select: select(), where: all([...parts(inner.where), ...put(where)]), group: put(q.group), having: put(q.having), order: q.order.length || q.grouped ? put(q.order) : inner.order };
  // Values that are put together keep the order that the inner query gave them.
  each([one.select, one.having], (x) => { if (/^(string|array)_agg$/.test(x.name) && !x.order && inner.order.length) x.order = inner.order; });
  return one;
}

const TEXT_FN = /^(upper|lower|length|trim|ltrim|rtrim|left|right|replace|split_part|substr|position|reverse|lpad|rpad|initcap|octet_length|regexp_\w+)$/, NUMBER_FN = /^(round|abs|ceil|floor|sqrt|power|ln|exp|sign|trunc)$/;
/** Columns of unknown type get the one that their use shows. */
function infer(query) {
  const types = new Map(), is = (e, type) => { if (e?.is === 'col' && !e.type && type && type !== 'none' && !types.has(same(e))) types.set(same(e), { int: 'number', date: 'timestamp' }[type] ?? type); };
  const yes = (e) => is(e, 'bool');
  each(query, (x) => {
    if (x.is === 'cmp' || x.is === 'same') { is(x.a, x.b.type); is(x.b, x.a.type); }
    if (x.is === 'in') is(x.a, x.list?.find((y) => y.type !== 'none')?.type);
    if (x.is === 'like' || x.is === 'regex') is(x.a, 'text');
    if (x.is === 'and' || x.is === 'or') x.list.forEach(yes);
    if (x.is === 'not' || x.is === 'truth') yes(x.a);
    if (x.is === 'case') x.whens.forEach(([c]) => yes(c));
    if (['part', 'trunc', 'shift'].includes(x.is)) is(x.a, 'timestamp');
    if (x.is === 'bin') { is(x.a, 'number'); is(x.b, 'number'); }
    if (x.is === 'agg' && !/^(count|min|max|any_value|array_agg|string_agg|bool_or|bool_and|mode|percentile_disc)$/.test(x.name)) is(x.a, 'number');
    if (x.is === 'agg' && x.name === 'string_agg') is(x.a, 'text');
    if (x.is === 'agg' && /^bool_/.test(x.name)) yes(x.a);
    if (x.is === 'fn') is(x.args[0], TEXT_FN.test(x.name) ? 'text' : NUMBER_FN.test(x.name) ? 'number' : undefined);
    if (x.is === 'fn' && x.name === 'date_bin') is(x.args[1], 'timestamp');
  });
  each(query, (x) => { if (x.is === 'col' && !x.type && types.has(same(x))) { x.type = types.get(same(x)); if (x.type === 'number') x.guess = true; } });
  // Beside a whole number, an unknown one can still have a fraction.
  each(query, (x) => { if (x.type === 'int' && vague(x)) { x.type = 'number'; x.guess = true; } });
}
const vague = (e) => (e.is === 'col' ? !e.type || e.guess : e.is === 'bin' ? vague(e.a) || vague(e.b) : e.is === 'case' ? [...e.whens.map(([, v]) => v), e.else].some(vague) : /^(coalesce|greatest|least|nullif|round|abs|trunc)$/.test(e.name) && e.args.some(vague));

/** Can a missing number simply go through it? */
const strict = (e) => e.is === 'agg' || (e.is === 'lit' && e.v !== null) || (e.is === 'bin' && strict(e.a) && strict(e.b)) || (e.is === 'cast' && strict(e.a)) || (e.is === 'fn' && NUMBER_FN.test(e.name) && e.args.every(strict));

/** One search over one index. */
class Search {
  constructor(q, say) {
    this.q = q; this.say = say; this.sure = new Set();
    this.sources = new Map(); this.metrics = new Map(); this.pipes = {}; this.names = new Set();
  }

  /** A name nothing here has yet. Brackets, > and . have a meaning in the path of an aggregation. */
  name(want) { const base = String(want).replace(/[[\]>.]/g, '_'); let n = base; for (let i = 2; this.names.has(n); i++) n = `${base}_${i}`; this.names.add(n); return n; }

  /* ── fields ────────────────────────────────────────────────────────────── */

  /** The field that holds the column as one value. */
  exact(e) {
    if (e.type === undefined) this.say(`The type of ${e.name} is not known. If it is text, write ${e.name}.keyword instead of ${e.name} where it is sorted, grouped or compared.`);
    if (e.type !== 'text') return e.name;
    this.say.hint(`Text is compared, sorted and grouped as a whole through ${e.name}.keyword, which Elasticsearch makes by itself for texts up to 256 characters. If ${e.name} is mapped as keyword, leave ".keyword" out.`);
    return `${e.name}.keyword`;
  }
  empty(e) { return this.sure.has(same(e)) || this.q.from.filled?.has(e.name) ? [] : [`doc[${quote(e.type === 'text' ? `${e.name}.keyword` : e.name)}].size() == 0`]; }
  /** What a condition that holds says about its columns: they are not NULL. */
  mark(e) {
    for (const x of parts(e)) {
      const y = x.is === 'not' ? x.a : x;
      for (const c of y.is === 'cmp' ? [y.a, y.b] : ['like', 'regex', 'in'].includes(y.is) || (y.is === 'null' && y !== x) ? [y.a] : [y]) if (c.is === 'col') this.sure.add(same(c));
    }
  }

  /* ── values in a script ────────────────────────────────────────────────── */

  /** What needs all of its parts. */
  of(list, make) { const l = list.map((e) => this.code(e)); return { code: make(...l.map((x) => x.code)), nulls: [...new Set(l.flatMap((x) => x.nulls))] }; }

  code(e) {
    const total = this.params && this.total(e); if (total) return total;
    switch (e.is) {
      case 'lit': return e.v === null ? { code: 'null', nulls: ['true'] } : { code: this.constant(e), nulls: [] };
      case 'col': return { code: `doc[${quote(this.exact(e))}].value`, nulls: this.empty(e) };
      case 'bin': return this.of([e.a, e.b], (a, b) => {
        if (e.op === '-' && e.a.v === 0) return `(-${b})`;
        if (e.op !== '/') return `(${a} ${e.op} ${b})`;
        if (e.a.type === 'int' && e.b.type === 'int') return this.params ? `((long) (${a} / ${b}))` : `(${a} / ${b})`;
        if ([e.a, e.b].every((x) => x.type !== 'number' || some(x, (y) => y.guess))) this.say('Dividing two whole numbers drops the fraction in SQL. This keeps it; write (long) before the division if both are whole.');
        return `(${a} / ${/^[\d.]+$/.test(b) && b.includes('.') ? b : `(double) ${b}`})`;
      });
      case 'case': return this.choose(e.whens.map(([c, v]) => [this.holds(c), this.code(v)]), this.code(e.else));
      case 'cast': return this.cast(e);
      case 'part': return this.part(e);
      case 'trunc': return this.of([e.a], (d) => `${d}${FIRST[e.unit] ? `.${FIRST[e.unit]}` : ''}.truncatedTo(ChronoUnit.${{ hour: 'HOURS', minute: 'MINUTES', second: 'SECONDS' }[e.unit] ?? 'DAYS'})`);
      case 'shift': return e.parts.reduce((x, [n, unit]) => {
        const by = typeof n === 'object' ? this.code(n) : { code: String(Math.abs(n)), nulls: [] };
        if (typeof n === 'number' && !Number.isInteger(n)) no(`a part of a ${unit}`);
        return { code: `${x.code}.${n < 0 ? 'minus' : 'plus'}${unit === 'millisecond' ? `Nanos(1000000L * ${by.code})` : `${unit[0].toUpperCase()}${unit.slice(1)}s(${bare(by.code)})`}`, nulls: [...x.nulls, ...by.nulls] };
      }, this.code(e.a));
      case 'fn': return this.fn(e);
      case 'and': case 'or': case 'not': case 'cmp': case 'like': case 'regex': case 'in': case 'null': case 'same': case 'truth': {
        const yes = this.holds(e), nay = this.holds(e, false);
        const nulls = ['null', 'same', 'truth'].includes(e.is) ? [] : e.is === 'cmp' ? this.of([e.a, e.b], () => '').nulls : ['like', 'regex'].includes(e.is) || (e.is === 'in' && e.list?.every((x) => x.is === 'lit' && x.v !== null)) ? this.code(e.a).nulls : some(e, (x) => (x.is === 'col' && this.empty(x).length) || (x.is === 'lit' && x.v === null) || x.is === 'agg' || x.name === 'nullif') ? [`!(${yes}) && !(${nay})`] : [];
        return { code: `(${yes})`, nulls };
      }
      case 'agg': return no('an aggregate in this place');
      case 'win': return no(`${e.fn.name.toUpperCase()}() OVER, as Elasticsearch has no window functions`);
      case 'scalar': case 'exists': return no('a subquery, as Elasticsearch searches one index at a time');
      default: return no(e.is === 'json' ? 'a value inside JSON' : `an ${e.is} by itself`);
    }
  }
  constant(e) {
    if (isDay(e.type)) return `ZonedDateTime.parse(${quote(instant(e.v))})`;
    if (typeof e.v === 'string') return quote(e.v);
    if (typeof e.v !== 'number') return typeof e.v === 'boolean' ? String(e.v) : no('a JSON value');
    const n = `${e.v}${e.type === 'number' && Number.isInteger(e.v) ? '.0' : Math.abs(e.v) > 2147483647 ? 'L' : ''}`;
    return e.v < 0 ? `(${n})` : n;
  }
  /** The first value whose condition holds. */
  choose(whens, other) {
    const pick = (list, of) => list.slice(0, -1).reduceRight((rest, [c, v]) => `${c} ? ${of(v)} : ${rest}`, of(list.at(-1)[1]));
    const list = [...whens, [undefined, other]], real = list.filter(([, v]) => !v.nulls.includes('true')), none = list.some(([, v]) => v.nulls.length);
    if (!real.length) return other;
    return { code: real.length === 1 ? real[0][1].code : `(${pick(real, (v) => bare(v.code))})`, nulls: none ? [`(${pick(list, (v) => disj(v.nulls))})`] : [] };
  }
  /** A value as text, spelled as SQL does. */
  words(e) {
    if (e.type === 'text') return this.code(e);
    if (e.is === 'lit' && typeof e.v === 'number') return { code: quote(e.v), nulls: [] };
    if (isDay(e.type)) return this.of([e], (d) => `${d}.format(${formatter(e.type === 'date' ? 'YYYY-MM-DD' : 'YYYY-MM-DD HH24:MI:SS')})`);
    if (e.type === 'number') this.say.hint('As text, numbers are written without zeros at the end: 120.5, not 120.50.');
    return this.of([e], (x) => (e.type === 'bool' ? `(${bare(x)} ? 'true' : 'false')` : `String.valueOf(${bare(x)})`));
  }
  cast({ a, to, scale }) {
    const from = a.type;
    if (to === 'text') return this.words(a);
    if (from === 'text' && isDay(to)) no('CAST of a text to a date');
    if (from === 'text' && to === 'bool') no('CAST of a text to BOOLEAN');
    return this.of([a], (x) => {
      if (to === 'int') return from === 'int' ? x : from === 'text' ? `Long.parseLong(${bare(x)})` : from === 'bool' ? `(${bare(x)} ? 1 : 0)` : `((long) ${round(x, 0)})`;
      if (to === 'number') { const n = from === 'text' ? `Double.parseDouble(${bare(x)})` : x; return scale === undefined ? (from === 'text' ? n : `((double) ${n})`) : round(n, scale); }
      if (to === 'bool') return isNumber(from) ? `(${x} != 0)` : x;
      return to === 'date' && from !== 'date' ? `${x}.truncatedTo(ChronoUnit.DAYS)` : x;
    });
  }
  part({ part, a }) {
    if (a.type === 'interval') {
      if (a.name === 'age' && part === 'year' && a.args.length === 2) return this.of(a.args, (to, from) => `ChronoUnit.YEARS.between(${from}, ${to})`);
      // Totals of dates are milliseconds.
      if (this.params && a.name === 'time_between' && part === 'epoch') return this.of(a.args.map((d) => ({ ...d, type: 'number' })), (to, from) => `((${to} - ${from}) / 1000.0)`);
      const by = a.name === 'time_between' && { epoch: ['MILLIS', ' / 1000.0'], day: ['DAYS', ''], hour: ['HOURS', ' % 24'], minute: ['MINUTES', ' % 60'] }[part];
      return by ? this.of(a.args, (to, from) => `(ChronoUnit.${by[0]}.between(${from}, ${to})${by[1]})`) : no(`${part.toUpperCase()} of the time between two dates`);
    }
    return this.of([a], (d) => (part === 'dow' ? `(${d}.${PART.isodow} % 7)` : part === 'second' ? `(${d}.getSecond() + ${d}.getNano() / 1000000000.0)` : PART[part] ? `${d}.${PART[part]}` : no(`EXTRACT of ${part}`)));
  }

  fn(e) {
    const a = e.args, x = (make) => this.of(a, make), called = e.name.toUpperCase();
    const t = (make) => { const first = this.words(a[0]), rest = this.of(a.slice(1), (...l) => make(first.code, ...l)); return { code: rest.code, nulls: [...first.nulls, ...rest.nulls] }; };
    const whole = (i) => (Number.isInteger(a[i]?.v) ? a[i].v : no(`${called} with something other than a plain number`));
    // Math.min gives a double here.
    const cutTo = (s, from, to) => `${s}.substring(${from ? `(int) Math.min(${from}, ${s}.length())` : 0}, (int) Math.min(${to}, ${s}.length()))`;
    switch (e.name) {
      case 'coalesce': { const l = a.map((y) => this.code(y)); return l.slice(0, -1).reduceRight((rest, v) => (v.nulls.length ? { code: `(${disj(v.nulls)} ? ${bare(rest.code)} : ${bare(v.code)})`, nulls: rest.nulls.length ? [conj([disj(v.nulls), disj(rest.nulls)])] : [] } : v), l.at(-1)); }
      case 'nullif': { const [p, q] = a.map((y) => this.code(y)); return { code: p.code, nulls: [...p.nulls, conj([...q.nulls.map(negate), this.compare('=', a[0], a[1])])] }; }
      case 'greatest': case 'least': return a.map((y) => this.code(y)).reduce((p, q) => {
        if (!isNumber(e.type)) no(`${called} of something other than numbers`);
        const both = `${e.type === 'int' ? '((long) ' : ''}Math.${e.name === 'greatest' ? 'max' : 'min'}(${bare(p.code)}, ${bare(q.code)})${e.type === 'int' ? ')' : ''}`;
        return { code: p.nulls.length || q.nulls.length ? `(${[[p.nulls, q.code], [q.nulls, p.code]].filter(([n]) => n.length).map(([n, v]) => `${disj(n)} ? ${v} : `).join('')}${both})` : both, nulls: p.nulls.length && q.nulls.length ? [conj([disj(p.nulls), disj(q.nulls)])] : [] };
      });
      case 'join': { const l = a.map((y) => this.words(y)); return { code: joined(l.map((y) => y.code)), nulls: l.flatMap((y) => y.nulls) }; }
      case 'concat': return { code: joined(a.map((y) => { const v = this.words(y); return v.nulls.length ? `(${disj(v.nulls)} ? '' : ${bare(v.code)})` : v.code; })), nulls: [] };
      case 'concat_ws': { const l = a.map((y) => this.words(y)); return { code: `[${l.slice(1).map((v) => (v.nulls.length ? `${disj(v.nulls)} ? null : ${bare(v.code)}` : bare(v.code))).join(', ')}].stream().filter(x -> x != null).collect(Collectors.joining(${l[0].code}))`, nulls: l[0].nulls }; }
      case 'upper': return t((s) => `${s}.toUpperCase()`);
      case 'lower': return t((s) => `${s}.toLowerCase()`);
      case 'length': return t((s) => `${s}.length()`);
      case 'trim': case 'ltrim': case 'rtrim': {
        const c = (a[1]?.v ?? (a[1] ? no(`${called} of letters that are not a plain text`) : ' ')).replace(/[^\w ]/g, '\\$&'), run = c.length > 1 ? `[${c}]+` : `${c}+`;
        return t((s) => `/${[...(e.name === 'rtrim' ? [] : [`^${run}`]), ...(e.name === 'ltrim' ? [] : [`${run}$`])].join('|')}/.matcher(${bare(s)}).replaceAll('')`);
      }
      case 'left': { const n = whole(1); return t((s) => (n < 0 ? `${s}.substring(0, (int) Math.max(${s}.length() - ${-n}, 0))` : cutTo(s, 0, n))); }
      case 'right': { const n = whole(1); return t((s) => (n < 0 ? `${s}.substring((int) Math.min(${-n}, ${s}.length()))` : `${s}.substring((int) Math.max(${s}.length() - ${n}, 0))`)); }
      case 'substr': { const from = Math.max(whole(1) - 1, 0), n = a[2] && whole(2) + Math.min(whole(1) - 1, 0); return t((s) => (a[2] ? cutTo(s, from, from + Math.max(n, 0)) : `${s}.substring((int) Math.min(${from}, ${s}.length()))`)); }
      case 'replace': return t((s, p, q) => `${s}.replace(${p}, ${q})`);
      case 'position': return t((s, p) => `(${s}.indexOf(${p}) + 1)`);
      case 'split_part': { const n = whole(2); if (n < 1) no('SPLIT_PART from the end'); return t((s, sep) => `(${s}.splitOnToken(${sep}).length < ${n} ? '' : ${s}.splitOnToken(${sep})[${n - 1}])`); }
      case 'repeat': { const n = whole(1); return t((s) => `String.join('', Collections.nCopies(${n}, ${bare(s)}))`); }
      case 'reverse': return t((s) => `new StringBuilder(${bare(s)}).reverse().toString()`);
      case 'lpad': case 'rpad': {
        const n = whole(1), fill = (a[2]?.v ?? ' ').repeat(n).slice(0, n);
        return t((s) => `(${s}.length() < ${n} ? ${e.name === 'lpad' ? `${quote(fill)}.substring(${s}.length()) + ${s}` : `${s} + ${quote(fill)}.substring(0, ${n} - ${s}.length())`} : ${s}.substring(0, ${n}))`);
      }
      case 'ascii': return t((s) => `((int) ${s}.charAt(0))`);
      case 'chr': return x((n) => `String.valueOf((char) ${n})`);
      case 'regexp_replace': {
        const [, p, by, flags = ''] = a.map((y) => y.v);
        if (typeof p !== 'string' || typeof by !== 'string' || /\\/.test(by)) no('REGEXP_REPLACE that puts back parts of what it found');
        const s = this.words(a[0]);
        return { code: `${this.regex(p, /i/.test(flags))}.matcher(${bare(s.code)}).replace${/g/.test(flags) ? 'All' : 'First'}(${quote(by.replaceAll('$', '\\$'))})`, nulls: s.nulls };
      }
      case 'abs': case 'ceil': case 'floor': case 'sqrt': case 'exp': return x((n) => `Math.${e.name}(${bare(n)})`);
      case 'ln': return x((n) => `Math.log(${bare(n)})`);
      case 'log10': return x((n) => `Math.log10(${bare(n)})`);
      case 'sign': return x((n) => `Math.signum(${bare(n)})`);
      case 'power': return x((n, m) => `Math.pow(${bare(n)}, ${bare(m)})`);
      case 'round': { const n = a[1] ? whole(1) : 0; return this.of([a[0]], (v) => round(v, n)); }
      case 'trunc': { const n = a[1] ? whole(1) : 0; return this.of([a[0]], (v) => `BigDecimal.valueOf(${bare(v)}).setScale(${n}, RoundingMode.DOWN).doubleValue()`); }
      case 'now': return { code: "Instant.ofEpochMilli(new Date().getTime()).atZone(ZoneId.of('Z'))", nulls: [] };
      case 'current_date': return { code: `${this.fn({ name: 'now', args: [] }).code}.truncatedTo(ChronoUnit.DAYS)`, nulls: [] };
      case 'make_date': case 'make_timestamp': return x((...l) => `ZonedDateTime.of(${[0, 1, 2, 3, 4, 5].map((i) => (l[i] ? `(int) ${l[i]}` : 0)).join(', ')}, 0, ZoneId.of('Z'))`);
      case 'to_timestamp': if (a[1] || !isNumber(a[0].type)) no(`${called} of a text`); return x((n) => `Instant.ofEpochMilli((long) (${n} * 1000)).atZone(ZoneId.of('Z'))`);
      case 'cardinality': { const [s, sep] = a[0].name === 'string_to_array' ? a[0].args : no('the length of an array'); return this.of([s, sep], (p, q) => `${p}.splitOnToken(${q}).length`); }
      case 'regexp_substr': {
        // The first match, or the first group in it: everything around it taken away.
        const p = a[1].v ?? no(`${called} with a pattern that is not a plain text`), group = /(^|[^\\])\((?!\?)/.test(p); if (/\\\d/.test(p) || (group && /\)[?*{]|\|/.test(p))) no(`${called} with this pattern`);
        const s = this.words(a[0]), at = bare(s.code);
        return { code: `${this.regex(`^.*?(${p}).*$`)}s.matcher(${at}).replaceFirst('$${group ? 2 : 1}')`, nulls: [...s.nulls, `!${this.regex(p)}.matcher(${at}).find()`] };
      }
      case 'days_between': if (this.params) no('days between totals'); return x((to, from) => `ChronoUnit.DAYS.between(${from}, ${to})`);
      case 'date_bin': { const { step, late } = bin(e); return this.of([a[1]], (d) => `Instant.ofEpochMilli((${d}.toInstant().toEpochMilli() - ${late}L) / ${step}L * ${step}L + ${late}L).atZone(ZoneId.of('Z'))`); }
      case 'to_char': {
        const f = a[1].v ?? no('TO_CHAR with a format that is not a plain text');
        if (!isNumber(a[0].type)) return this.of([a[0]], (d) => `${d}.format(${formatter(f)})`);
        const [, digits, , rest = ''] = /^FM([09,]+)(\.(0+))?$/.exec(f) ?? no(`TO_CHAR with ${f}`);
        return this.of([a[0]], (n) => `new DecimalFormat(${quote(`${digits.replaceAll('9', '#')}${rest && `.${rest}`}`)}, DecimalFormatSymbols.getInstance(Locale.ENGLISH)).format(${round(n, rest.length)})`);
      }
      default: return no(`the function ${called}`);
    }
  }
  /** The pattern as a script has it, between slashes. */
  regex(p, any) {
    if (/\[\[:|\\[mMyYA]|\n|\(\?[^:]/.test(p)) no(`the regular expression ${p}`);
    return `/${p.replace(/\\.|\//g, (m) => (m === '/' ? '\\/' : m))}/${any ? 'i' : ''}`;
  }

  compare(op, a, b) {
    const [x, y] = [this.code(a), this.code(b)].map((v) => v.code);
    if (isDay(a.type) || isDay(b.type)) return { '=': `${x}.isEqual(${y})`, '<>': `!${x}.isEqual(${y})`, '<': `${x}.isBefore(${y})`, '>': `${x}.isAfter(${y})`, '<=': `!${x}.isAfter(${y})`, '>=': `!${x}.isBefore(${y})` }[op];
    if (op === '=' || op === '<>') return `${x} ${op === '=' ? '==' : '!='} ${y}`;
    return a.type === 'text' || b.type === 'text' ? `${x}.compareTo(${y}) ${op} 0` : `${x} ${op} ${y}`;
  }
  /** Whether a condition is true, or with `want` false, whether it is false. */
  holds(e, want = true) {
    const there = (...list) => list.flatMap((x) => this.code(x).nulls).map(negate);
    switch (e.is) {
      case 'lit': return String(e.v === want);
      case 'not': return this.holds(e.a, !want);
      case 'and': case 'or': return ((e.is === 'and') === want ? conj : disj)(e.list.map((x) => this.holds(x, want)));
      case 'cmp': return conj([...there(e.a, e.b), this.compare(want ? e.op : FLIP[e.op], e.a, e.b)]);
      case 'null': { const n = disj(this.code(e.a).nulls); return want ? n : negate(n); }
      case 'truth': return want ? this.holds(e.a, e.v) : negate(this.holds(e.a, e.v));
      case 'same': { const [p, q] = [e.a, e.b].map((x) => disj(this.code(x).nulls)); const s = disj([conj([p, q]), conj([negate(p), negate(q), this.compare('=', e.a, e.b)])]); return want ? s : negate(s); }
      case 'like': case 'regex': { const s = this.words(e.a), found = `${bare(s.code)} =~ ${this.regex(e.is === 'like' ? likeRegex(e.pattern, e.escape) : e.pattern, e.any)}`; return conj([...s.nulls.map(negate), want ? found : `!(${found})`]); }
      case 'in': {
        if (!e.list) no(e.query ? 'IN with a subquery, as Elasticsearch searches one index at a time. Run the inner query first and write its values into the list' : 'ANY of a column');
        return this.holds({ is: 'or', list: e.list.map((b) => ({ is: 'cmp', op: '=', a: e.a, b })) }, want);
      }
      default: { const v = this.code(e); return conj([...v.nulls.map(negate), want ? bare(v.code) : `!${v.code}`]); }
    }
  }

  /* ── conditions as a query ─────────────────────────────────────────────── */

  /** A day or a time as Elasticsearch works it out: "now-7d/d", "2026-03-01T00:00:00.000Z||+1M". */
  moment(e) {
    if (e.is === 'lit' && isDay(e.type)) return instant(e.v);
    if (e.is === 'fn' && e.name === 'now') return 'now';
    if (e.is === 'fn' && e.name === 'current_date') return 'now/d';
    const inner = ['shift', 'trunc', 'cast'].includes(e.is) && this.moment(e.a), base = inner && (/^now|\|\|/.test(inner) ? inner : `${inner}||`);
    if (e.is === 'shift' && inner && e.parts.every(([n, u]) => Number.isInteger(n) && MATH[u])) return base + e.parts.map(([n, u]) => `${n < 0 ? '-' : '+'}${Math.abs(n)}${MATH[u]}`).join('');
    if (inner && base.startsWith('now') && (e.to === 'date' || MATH[e.unit])) return `${base}/${e.to === 'date' ? 'd' : MATH[e.unit]}`;
    return e.to === 'timestamp' ? inner || undefined : undefined;
  }
  /** The parts of a bool query that have to match, as { q }, or must not, as { not }. */
  find(e, want = true) {
    const there = (c) => (this.empty(c).length ? [{ q: { exists: { field: c.name } } }] : []);
    // As in SQL, a missing value is not different from the one asked about.
    const is = (c, q) => (want ? [{ q }] : [...there(c), { not: q }]);
    switch (e.is) {
      case 'lit': return e.v === want ? [] : [{ q: { match_none: {} } }];
      case 'not': return this.find(e.a, !want);
      case 'truth': return want ? this.find(e.a, e.v) : [{ not: this.bool(this.find(e.a, e.v)) }];
      case 'and': case 'or': {
        if ((e.is === 'and') === want) return e.list.flatMap((x) => this.find(x, want));
        return [{ q: { bool: { should: e.list.map((x) => this.bool(this.find(x, want))) } } }];
      }
      case 'col': if (e.type === 'bool' || !e.type) return is(e, { term: { [e.name]: true } }); break;
      case 'null': if (e.a.is === 'col') return want ? [{ not: { exists: { field: e.a.name } } }] : [{ q: { exists: { field: e.a.name } } }]; break;
      case 'same': if (e.a.is === 'col' && e.b.is === 'lit') { if (e.b.v === null) return this.find({ is: 'null', a: e.a }, want); const q = { term: { [this.exact(e.a)]: this.stored(e.b, e.a) } }; return [want ? { q } : { not: q }]; } break;
      case 'in':
        if (e.a.is === 'col' && e.list?.every((x) => x.is === 'lit')) {
          const list = e.list.filter((x) => x.v !== null);
          if (!want && list.length < e.list.length) return [{ q: { match_none: {} } }];
          return is(e.a, { terms: { [this.exact(e.a)]: list.map((x) => this.stored(x, e.a)) } });
        }
        break;
      case 'like': case 'regex': {
        if (e.a.is !== 'col' || e.a.type !== 'text') break;
        const f = this.exact(e.a), found = (kind, value) => is(e.a, { [kind]: { [f]: e.any ? { value, case_insensitive: true } : value } });
        if (e.is === 'regex') { const p = lucene(e.pattern); if (p === undefined) break; return found('regexp', p); }
        const marks = [...e.pattern.matchAll(/([\s\S])/gu)].map((m) => m[1]), out = [];
        for (let i = 0; i < marks.length; i++) out.push(marks[i] === e.escape && i + 1 < marks.length ? [marks[++i]] : { '%': '*', _: '?' }[marks[i]] ?? [marks[i]]);
        const plain = (l) => l.every(Array.isArray), said = (l) => l.map(([c]) => c).join('');
        if (plain(out)) return found('term', said(out));
        if (out.every((c) => c === '*')) return want ? there(e.a) : [{ q: { match_none: {} } }];
        if (plain(out.slice(0, -1)) && out.at(-1) === '*') return found('prefix', said(out.slice(0, -1)));
        return found('wildcard', out.map((c) => (Array.isArray(c) ? c[0].replace(/[*?\\]/, '\\$&') : c)).join(''));
      }
      case 'cmp': {
        const [a, b, op0] = e.a.is === 'col' ? [e.a, e.b, e.op] : [e.b, e.a, TURN[e.op]];
        if (a.is !== 'col') break;
        if (b.is === 'lit' && b.v === null) return [{ q: { match_none: {} } }];
        const when = isDay(a.type) || isDay(b.type) ? this.moment(b) : undefined, value = b.is === 'lit' ? this.stored(b, a) : when;
        if (value === undefined) break;
        const op = want ? op0 : FLIP[op0];
        if (/^now.*\//.test(when) && /=|<>/.test(op) && op !== '>=' && op !== '<=') break;
        if (op === '=' || op === '<>') { want = op === '='; return is(a, { term: { [this.exact(a)]: value } }); }
        if (a.type === 'text') this.say.hint(CAPITALS);
        // Beside a rounded time, > and <= mean the end of that day. For a column of whole days that is right.
        const turned = /^now.*\//.test(when) && a.type !== 'date' && { '>': '>=', '<=': '<' }[op];
        if (turned) this.say.hint(`${a.name} ${op} the start of a day or hour is written as ${turned}: a row at exactly that moment counts the other way.`);
        return [{ q: { range: { [this.exact(a)]: { [RANGE[turned || op]]: value } } } }];
      }
      default:
    }
    return [{ q: { script: { script: this.holds(e, want) } } }];
  }
  /** A plain value as the index has it. A day by itself would mean all of that day. */
  stored(b, a) { return !isDay(b.type) ? b.v : a.type === 'date' && !/[1-9]/.test(b.v.slice(10)) ? b.v.slice(0, 10) : instant(b.v); }
  bool(list) {
    const yes = [], not = [];
    for (const { q, not: n } of list) {
      // x >= 1 and x < 5 are one range.
      const [f] = Object.keys(q?.range ?? {}), before = f && yes.find((y) => y.range?.[f] && !Object.keys(y.range[f]).some((k) => k[0] === Object.keys(q.range[f])[0][0]));
      if (before) Object.assign(before.range[f], q.range[f]); else if (q) yes.push(...(q.bool?.filter && Object.keys(q.bool).length === 1 ? q.bool.filter : [q])); else not.push(n);
    }
    const one = (l) => (l.length === 1 ? l[0] : l);
    if (!not.length && yes.length < 2) return yes[0] ?? { match_all: {} };
    return { bool: { ...(yes.length ? { filter: one(yes) } : {}), ...(not.length ? { must_not: one(not) } : {}) } };
  }

  /* ── groups and totals ─────────────────────────────────────────────────── */

  /** Groups that Elasticsearch makes without a script, or undefined. */
  spans(e) {
    if (e.is === 'col') {
      if (e.type === 'date') return [e, { calendar_interval: 'day', format: DAY }];
      return e.type === 'timestamp' ? [e, { fixed_interval: '1ms', format: 'strict_date_optional_time' }] : [e];
    }
    const cal = (unit) => (unit === 'second' ? { fixed_interval: '1s' } : { calendar_interval: unit });
    if (e.is === 'trunc' && e.a.is === 'col' && UNITS.includes(e.unit)) return [e.a, { ...cal(e.unit), format: UNITS.indexOf(e.unit) < 3 ? TIME : DAY }];
    if (e.is === 'cast' && e.to === 'date' && isDay(e.a.type)) return e.a.is === 'col' ? [e.a, { ...cal('day'), format: DAY }] : e.a.is === 'trunc' && UNITS.indexOf(e.a.unit) > 2 ? this.spans(e.a) : undefined;
    if (e.is === 'fn' && e.name === 'date_bin' && e.args[1].is === 'col') { const { step, late } = bin(e); return [e.args[1], { fixed_interval: `${step / 1000}s`, ...(late ? { offset: `${late / 1000}s` } : {}), format: TIME }]; }
    if (e.is === 'fn' && e.name === 'to_char' && isDay(e.args[0].type)) {
      const [x, f] = e.args, at = { YYYY: 'year', 'YYYY-MM': 'month', 'YYYY-MM-DD': 'day', 'YYYY-MM-DD HH24': 'hour', 'YYYY-MM-DD HH24:MI': 'minute' }[f.v];
      const format = at && f.v.replace(/[A-Z]+(24)?/g, (m) => FORMAT[m]);
      if (at && x.is === 'col') return [x, { ...cal(at), format }];
      const inner = at && x.is === 'trunc' && UNITS.indexOf(at) <= Math.min(UNITS.indexOf(x.unit), 5) && !(x.unit === 'week' && UNITS.indexOf(at) > 3) && this.spans(x);
      return inner ? [inner[0], { ...inner[1], format }] : undefined;
    }
    return undefined;
  }
  /** The column of a row that this value has as one of its keys. */
  key(e, want, o) {
    if (!this.sources.has(same(e))) {
      const [col, span] = this.spans(e) ?? [], c = col ? { nulls: this.empty(col) } : isDay(e.type) ? this.words(e) : this.code(e);
      const type = { int: 'long', number: 'double', bool: 'boolean' }[e.type] ?? (e.is === 'bin' ? 'double' : undefined);
      const more = {
        ...(o?.desc ? { order: 'desc' } : {}), ...(c.nulls.length ? { missing_bucket: true, ...(o && o.nullsFirst === o.desc ? { missing_order: o.desc ? 'first' : 'last' } : {}) } : {}),
      };
      this.sources.set(same(e), { name: this.name(want), by: span ? { date_histogram: { field: col.name, ...span, ...more } } : { terms: { ...(col ? { field: this.exact(col) } : { script: shown(c), ...(type ? { value_type: type } : {}) }), ...more } } });
      if (e.type === 'number') this.say.hint('Elasticsearch keeps a number with a fraction as float unless told otherwise, so its last digits can differ here.');
    }
    if (o && e.type === 'text') this.say.hint(CAPITALS);
    return `key.${this.sources.get(same(e)).name}`;
  }

  /** The aggregation of an aggregate, made once. */
  metric(e, want) {
    if (!this.metrics.has(same(e))) { const { params } = this; this.params = undefined; this.metrics.set(same(e), this.measure(e, want)); this.params = params; }
    return this.metrics.get(same(e));
  }
  measure(e, want) {
    let { name, a, filter } = e;
    // SUM(CASE WHEN x THEN 1 ELSE 0 END) and COUNT(CASE WHEN x THEN 1 END) count the rows with x.
    const [[c, v] = [], ...others] = a?.is === 'case' ? a.whens : [];
    if (c && !others.length && !e.distinct && v.is === 'lit' && v.v !== null && (name === 'sum' ? v.v === 1 && a.else.v === 0 : name === 'count' && a.else.v === null)) { name = 'count'; a = undefined; filter = all([...parts(filter), c]); }
    if (name === 'count' && a && !e.distinct && this.code(a).nulls.length && (filter || a.is !== 'col')) filter = all([...parts(filter), { is: 'not', type: 'bool', a: { is: 'null', type: 'bool', a } }]);
    const m = { name, a, filter: filter && this.bool(this.find(filter)), day: /^(min|max|any_value)$/.test(name) && isDay(a.type) };
    m.kind = name === 'count' ? (e.distinct ? 'cardinality' : a && !filter && this.code(a).nulls.length ? 'value_count' : 'rows') : CALLED[name] ?? name;
    m.may = !['rows', 'cardinality', 'value_count'].includes(m.kind) && (!!filter || !this.q.group.length || this.code(a).nulls.length > 0);
    const list = /^(string_agg|array_agg|percentile_disc)$/.test(name) || (/^(min|max)$/.test(m.kind) && a.type === 'text');
    if (m.kind === 'cardinality') this.say('COUNT(DISTINCT) is counted with "cardinality", which is close but not exact when there are thousands of different values.');
    if (name === 'percentile_cont') this.say('Elasticsearch works out percentiles in its own way. Over very few or very many rows the result can differ.');
    if (/^bool_/.test(name)) this.say.hint('Yes and no come back as 1 and 0.');
    if (e.distinct && !list && !['cardinality', 'min', 'max'].includes(m.kind)) no(`${name.toUpperCase()}(DISTINCT …)`);
    if (m.kind !== 'rows' || m.filter) m.as = this.name(want ?? (a?.is === 'col' ? `${name}_${a.name}` : name));
    if (list) { m.list = true; m.made = this.collected(e); } else if (SPREAD[name]) { m.sub = SPREAD[name]; m.made = { extended_stats: this.fed(a) }; } else if (name === 'percentile_cont') {
      const p = (e.desc ? 1 - e.at : e.at) * 100; m.sub = p.toFixed(1); if (p !== Number(m.sub)) no('PERCENTILE_CONT with a part this fine');
      m.made = { percentiles: { ...this.fed(a), percents: [p] } };
    } else if (m.kind !== 'rows') { if (!/^(sum|avg|min|max|cardinality|value_count)$/.test(m.kind)) no(name.replace(/_/g, ' ').toUpperCase()); m.made = { [m.kind]: { ...this.fed(a, m.kind), ...(m.day ? { format: a.type === 'date' ? DAY : 'strict_date_optional_time' } : {}) } }; }
    return m;
  }
  /** What an aggregation reads: a field, or a script that gives a number for each document. */
  fed(a, kind) {
    if (a.is === 'col') return { field: kind === 'value_count' && a.type === 'text' ? `${a.name}.keyword` : this.exact(a) };
    const c = this.code(a);
    return { script: shown(a.type === 'bool' ? { ...c, code: `(${bare(c.code)} ? 1 : 0)` } : isDay(a.type) ? { ...c, code: `${c.code}.toInstant().toEpochMilli()` } : c) };
  }
  /** What no aggregation gives is put together from the values themselves. */
  collected(e) {
    const text = e.name === 'string_agg', v = text || isDay(e.a.type) ? this.words(e.a) : this.code(e.a);
    const order = (e.order ?? []).map((o) => { const k = this.code(o.e), v = isDay(o.e.type) ? `${k.code}.toInstant().toEpochMilli()` : bare(k.code); return { ...o, nulls: k.nulls.length, code: k.nulls.length ? `${disj(k.nulls)} ? null : (def) (${v})` : v }; });
    const value = e.name === 'array_agg' && v.nulls.length ? `${disj(v.nulls)} ? null : (def) ${v.code}` : bare(v.code), item = order.length && !e.distinct ? `[${[value, ...order.map((o) => o.code)].join(', ')}]` : value;
    const by = order.map((o, i) => {
      const [x, y] = ['a', 'b'].map((r) => `${r}[${i + 1}]`), c = o.desc ? `${y}.compareTo(${x})` : `${x}.compareTo(${y})`, first = o.nullsFirst ? 1 : -1;
      return o.nulls ? `(${x} == null ? (${y} == null ? 0 : ${-first}) : ${y} == null ? ${first} : ${c})` : c;
    }).reduceRight((rest, c) => `${c} != 0 ? ${c} : ${rest}`, '0');
    const sorted = e.name === 'array_agg' || text ? (e.distinct ? `l = l.stream().distinct().sorted(${order[0]?.desc ? 'Comparator.reverseOrder()' : ''}).collect(Collectors.toList()); ` : order.length ? `l.sort((a, b) -> ${by}); l = l.stream().map(x -> x[0]).collect(Collectors.toList()); ` : '') : 'Collections.sort(l); ';
    const out = text ? `String.join(${quote(e.sep)}, l)` : { array_agg: 'l', min: 'l[0]', max: 'l[l.length - 1]', percentile_disc: `l[(int) Math.max(Math.ceil(l.length * ${e.desc ? 1 - e.at : e.at}) - 1, 0)]` }[e.name];
    return { scripted_metric: {
      init_script: 'state.l = []', map_script: `${e.name === 'array_agg' || !v.nulls.length ? '' : `if (${conj(v.nulls.map(negate))}) `}state.l.add(${item})`, combine_script: 'return state.l',
      reduce_script: `def l = []; for (s in states) if (s != null) l.addAll(s); if (l.isEmpty()) return null; ${sorted}return ${out}`,
    } };
  }
  /** Where a metric is, in a path of a pipeline aggregation or as a column of the row. */
  place(m, column, count) {
    if (m.kind === 'rows') return column ? `${m.filter ? `${m.as}.` : ''}doc_count` : `${m.filter ? `${m.as}>` : ''}_count`;
    const at = `${m.as}${m.filter ? (column ? '.value' : '>value') : ''}`;
    if (count) return `${at}.count`;
    if (m.kind === 'percentile_cont') return column ? `${at}.values.${m.sub}` : `${at}[${m.sub}]`;
    const sub = m.sub ?? (m.counted ? m.kind : undefined);
    return column ? `${at}.${sub ?? 'value'}${m.day ? '_as_string' : ''}` : sub ? `${at}.${sub}` : at;
  }
  /** An aggregate, or a key that is a number, as a parameter of a script. */
  total(e) {
    if (e.is !== 'agg' && !this.q.group.some((g) => same(g) === same(e))) return e.is === 'col' ? this.outside(e) : undefined;
    if (!isNumber(e.type) && e.type !== undefined && e.type !== 'bool') no(`${e.is === 'agg' ? e.name.toUpperCase() : e.name ?? 'a key'}, which is not a number, inside a calculation with aggregates`);
    const m = this.metric(e.is === 'agg' ? e : { is: 'agg', name: 'max', type: e.type, a: e });
    if (m.list) no(`${m.name.replace(/_/g, ' ').toUpperCase()} inside a calculation`);
    const give = (count) => {
      const at = () => this.place(m, false, count), base = `${m.as ?? 'rows'}${count ? '_count' : ''}`.replace(/\W/g, '_').replace(/^(?=\d)/, '_');
      let n = base; for (let i = 2; this.params.has(n) && this.params.get(n)() !== at(); i++) n = `${base}_${i}`;
      this.params.set(n, at); return `params.${n}`;
    };
    if (m.kind === 'sum' && m.may) m.counted = true;
    const code = give(), few = SPREAD[m.name] && /_sampling$/.test(m.sub) ? 2 : 1;
    // Without a value, a sum is 0 here and the others are not a number.
    if (!m.may && few === 1) return { code, nulls: [] };
    if (m.kind !== 'sum' && this.mode !== 'count') return { code, nulls: this.mode === 'skip' ? [] : [`Double.isNaN(${code})`] };
    if (m.kind === 'percentile_cont') no('PERCENTILE_CONT where NULL is asked for');
    m.counted = true;
    return { code, nulls: [`${give(true)} ${few === 2 ? '< 2' : '== 0'}`] };
  }
  outside(e) { return no(`the column ${e.name}, which is neither grouped nor inside an aggregate`); }
  /** `make()` with aggregates as parameters; gives the script and where they come from. */
  over(mode, make) {
    Object.assign(this, { params: new Map(), mode });
    const code = make(), from = this.params; this.params = undefined;
    return { buckets_path: { toJSON: () => Object.fromEntries([...from].map(([n, at]) => [n, at()])) }, ...(mode === 'count' ? { gap_policy: 'insert_zeros' } : {}), script: code };
  }
  /** A number worked out from aggregates. */
  worked(e, want) {
    const key = `worked ${same(e)}`; if (this.metrics.has(key)) return this.metrics.get(key);
    if (!isNumber(e.type) && e.type !== undefined && e.type !== 'bool') no(`a ${isDay(e.type) ? 'date' : e.type} worked out from aggregates, as Elasticsearch works out only numbers from them`);
    if (e.type === 'bool') this.say.hint('Yes and no come back as 1 and 0.');
    const as = this.name(want ?? 'value');
    this.pipes[as] = { bucket_script: this.over(strict(e) ? 'skip' : 'count', () => { const c = this.code(e); return shown(e.type === 'bool' ? { ...c, code: `(${bare(c.code)} ? 1 : 0)` } : c); }) };
    const m = { as, kind: 'worked' }; this.metrics.set(key, m); return m;
  }
  /** The metric that has the value of an expression over aggregates. */
  value(e, want) {
    // The first or last date as a day or as a text: Elasticsearch writes it so.
    const [first, form] = e.is === 'cast' && e.to === 'date' ? [e.a, 'YYYY-MM-DD'] : e.name === 'to_char' ? [e.args[0], e.args[1].v] : [];
    if (form && first.is === 'agg' && /^(min|max)$/.test(first.name) && isDay(first.type)) {
      const [format, week] = pattern(form); if (week) no('TO_CHAR of a total with the ISO week');
      if (!this.metrics.has(same(e))) { const m = this.measure(first, want); m.made[m.kind].format = format; this.metrics.set(same(e), m); }
      return this.metrics.get(same(e));
    }
    const alone = e.is === 'agg' && !this.metrics.has(`worked ${same(e)}`) && this.metric(e, SPREAD[e.name] || (e.name === 'sum' && !this.metrics.has(same(e)) && this.mayBeNothing(e)) ? undefined : want);
    return alone && !(alone.kind === 'sum' && alone.may) && !SPREAD[alone.name] ? alone : this.worked(e, want);
  }
  mayBeNothing(e) { return !!e.filter || !this.q.group.length || this.code(e.a).nulls.length > 0; }

  /* ── the whole query ───────────────────────────────────────────────────── */

  build() {
    const { q } = this;
    // A condition on the groups that names no aggregate is one on the rows.
    const [own, on] = [parts(q.having).filter((x) => aggregates(x).length), parts(q.having).filter((x) => !aggregates(x).length)];
    const where = all([...parts(q.where), ...on]);
    this.head = { index: q.from.table.toLowerCase(), ...(where ? { query: this.bool(this.find(where)) } : {}) };
    this.mark(where);
    if (q.grouped && !q.group.length) return this.one(own);
    const cols = output(q), items = q.select.every((s) => !s.star) ? q.select : cols;
    if (!q.grouped && !q.distinct && (!items || items.every((s) => s.e.is === 'col'))) return this.hits(items);
    if (q.pick) no('worked-out columns together with the first row of each group');
    if (!items) no('SELECT * together with other columns or DISTINCT, without knowing the columns of the table');
    if (q.limit === 0) return { text: { ...this.head, size: 0 }, fields: items.map((s) => s.as) };
    const isKey = (e) => !aggregates(e).length;
    if (q.grouped) {
      const covered = (e) => { if (q.group.some((g) => same(g) === same(e))) return; if (e.is === 'col') this.outside(e); inside(e, covered); };
      [...items.map((s) => s.e), ...q.order.map((o) => o.e)].filter(isKey).forEach(covered);
      if (q.distinct && !q.group.every((g) => items.some((s) => same(s.e) === same(g)))) no('DISTINCT over some of the groups');
    } else if (q.distinct && q.order.some((o) => !items.some((s) => same(s.e) === same(o.e)))) no('DISTINCT with an ORDER BY that is not in the list');
    const named = (e, other) => items.find((s) => same(s.e) === same(e))?.as ?? (e.is === 'col' ? e.name : other);
    // Buckets come in the order of their keys; the first of them sorts first. Totals sort them again, and keep that order among equals.
    // Behind all of the keys, nothing is left to sort.
    const enough = q.grouped ? q.order.findIndex((_, i) => q.group.every((g) => q.order.slice(0, i + 1).some((o) => same(o.e) === same(g)))) : -1, by = enough < 0 ? q.order : q.order.slice(0, enough + 1);
    const last = by.findLastIndex((o) => !isKey(o.e)), order = by.slice(last + 1);
    order.forEach((o, i) => { if (!(o.e.is === 'lit')) this.key(o.e, named(o.e, `sort_${i + 1}`), o); });
    const fields = items.map((s) => (isKey(s.e) ? this.key(s.e, s.as) : () => this.value(s.e, s.as))).map((f) => (typeof f === 'string' ? f : f()));
    q.group.forEach((g, i) => { if (g.is !== 'lit') this.key(g, named(g, `key_${i + 1}`)); });
    if (!q.grouped && !q.distinct) {
      this.say.hint('Worked-out columns are written as groups of one document each, as the app shows only the stored columns of a hit.');
      this.sources.set('_id', { name: this.name('_id'), by: { terms: { script: "params._fields['_id'].value" } } });
    }
    this.select(own);
    const sort = this.sort(by.slice(0, last + 1)), late = sort.length || own.length, end = q.limit === undefined ? undefined : q.limit + (q.offset ?? 0);
    if (sort.length || q.offset || (late && end)) this.pipes[this.name(sort.length ? 'sorted' : 'page')] = { bucket_sort: { ...(sort.length ? { sort, gap_policy: 'insert_zeros' } : {}), ...(q.offset ? { from: q.offset } : {}), ...(q.limit === undefined ? (q.offset ? { size: MOST } : {}) : { size: q.limit }) } };
    if (late) this.say.hint(`Only the first ${MOST} groups are looked at. If there are more, raise "size", up to 65535.`); else if (end === undefined) this.few(', up to 65535');
    const aggs = this.made();
    return { text: { ...this.head, size: 0, aggs: { [q.grouped ? 'groups' : 'rows']: { composite: { size: late || end === undefined ? MOST : Math.min(end, 65535), sources: [...this.sources.values()].map(({ name, by }) => ({ [name]: by })) }, ...(Object.keys(aggs).length ? { aggs } : {}) } } }, fields: fields.map((m) => (typeof m === 'string' ? m : this.column(m))) };
  }
  few(end = '') { this.say.hint(`The SQL has no LIMIT. This gives at most ${MOST} rows; raise "size" for more${end}.`); }
  column(m) { return m.kind === 'worked' ? `${m.as}.value` : this.place(m, true); }
  select(having) { if (having.length) this.pipes[this.name('having')] = { bucket_selector: this.over('nan', () => this.holds(all(having))) }; }
  /** ORDER BY for buckets, by numbers only. What has no value goes where SQL puts it, and not away. */
  sort(order) {
    return order.flatMap((o, i) => {
      // Rows of the same day may come in any order, when nothing else sorts them.
      if (o.e.is === 'cast' && o.e.to === 'date' && i === this.q.order.length - 1) o = { ...o, e: o.e.a };
      const plain = !aggregates(o.e).length, day = isDay(o.e.type);
      if (plain && !isNumber(o.e.type) && !day) no(`ORDER BY ${o.e.name ?? 'a text'} before a total. Elasticsearch can only sort by the total first`);
      const m = plain ? this.metric({ is: 'agg', name: 'max', type: o.e.type, a: o.e }) : day && o.e.is === 'agg' ? this.metric(o.e) : this.value(o.e, `sort_${i + 1}`);
      const path = () => (m.kind === 'worked' ? m.as : this.place(m, false));
      const by = (p, desc) => ({ toJSON: () => ({ [p()]: desc ? 'desc' : 'asc' }) });
      if (m.kind === 'rows' || m.kind === 'cardinality' || m.kind === 'value_count' || (m.kind !== 'worked' && !m.may)) return [by(path, o.desc)];
      const flag = this.worked({ is: 'case', type: 'int', whens: [[{ is: 'null', type: 'bool', a: day ? { ...o.e, type: 'number' } : o.e }, lit(1)]], else: lit(0) }, `${m.as}_missing`);
      return [by(() => flag.as, o.nullsFirst), by(path, o.desc)];
    });
  }
  /** The aggregations below the groups, as JSON. */
  made() {
    const out = {};
    for (const m of this.metrics.values()) {
      if (!m.as || m.kind === 'worked') continue;
      const inner = m.counted && !m.sub ? { stats: Object.values(m.made)[0] } : m.made;
      out[m.as] = m.filter ? { filter: m.filter, ...(inner ? { aggs: { value: inner } } : {}) } : inner;
    }
    return { ...out, ...this.pipes };
  }

  /** Aggregates without GROUP BY: one row, whatever was found. */
  one(having) {
    const { q } = this;
    if (q.offset || q.limit === 0) return { text: { ...this.head, size: 0 }, fields: q.select.map((s) => s.as) };
    if (q.select.some((s) => s.star)) no('SELECT * together with an aggregate');
    const list = q.select.map((s) => (aggregates(s.e).length || (isNumber(s.e.type) && !some(s.e, (x) => x.is === 'col')) ? this.value(s.e, s.as) : each(s.e, (x) => { if (x.is === 'col') this.outside(x); }) ?? no('a value beside aggregates that is not a number, without GROUP BY')));
    this.select(having);
    const aggs = this.made(), names = Object.keys(aggs), fields = list.map((m) => this.column(m));
    const text = (inner) => ({ text: { ...this.head, size: 0, aggs: inner.aggs }, fields: inner.fields });
    // One aggregation alone needs nothing around it.
    if (names.length === 1 && !aggs[names[0]].bucket_script && fields.every((f) => f.startsWith(`${names[0]}.`))) return text({ aggs, fields: fields.map((f) => f.slice(names[0].length + 1)) });
    const pipes = Object.keys(this.pipes).length > 0, inner = names.length ? { aggs } : {};
    return text({ aggs: { all: pipes ? { filters: { filters: [{ match_all: {} }] }, ...inner } : { filter: { match_all: {} }, ...inner } }, fields });
  }

  /** Stored columns, as they are. */
  hits(items) {
    const { q } = this, names = items?.map((s) => s.e.name);
    const sort = q.order.flatMap((o) => {
      const order = o.desc ? 'desc' : 'asc';
      if (o.e.is === 'lit') return [];
      if (o.e.type === 'text') this.say.hint(CAPITALS);
      if (o.e.is === 'col') return [{ [this.exact(o.e)]: o.nullsFirst && this.empty(o.e).length ? { order, missing: '_first' } : order }];
      const c = isDay(o.e.type) ? this.words(o.e) : this.code(o.e), type = o.e.type === 'text' || isDay(o.e.type) ? 'string' : 'number', by = (t, script, way) => ({ _script: { type: t, script, order: way } });
      const code = o.e.type === 'bool' ? `(${bare(c.code)} ? 1 : 0)` : c.code;
      return c.nulls.length ? [by('number', `${disj(c.nulls)} ? 1 : 0`, o.nullsFirst ? 'desc' : 'asc'), by(type, `${disj(c.nulls)} ? ${type === 'string' ? "''" : 0} : ${bare(code)}`, order)] : [by(type, bare(code), order)];
    });
    if (q.limit === undefined) this.few();
    const from = q.offset ?? 0, everything = q.select.length === 1 && q.select[0].star;
    if (from + (q.limit ?? 0) > MOST) { if (q.pick) no(`more than the first ${MOST} rows of a query with one row for each ${q.pick.name}`); this.say.hint(`Elasticsearch gives rows after the first ${MOST} only step by step. This app does so by itself.`); }
    return { text: { ...this.head, size: q.limit ?? (from < MOST ? MOST - from : MOST), ...(from ? { from } : {}), ...(everything || !names ? {} : { _source: [...new Set(names)] }), ...(q.pick ? { collapse: { field: this.exact(q.pick) } } : {}), ...(sort.length ? { sort } : {}) }, fields: names };
  }
}
const inside = (e, f) => { for (const x of Object.values(e)) for (const y of Array.isArray(x) ? x.flat() : [x]) if (y?.is) f(y); };
/** The step of a DATE_BIN and how late its first start is after 1970, in milliseconds. */
function bin(e) {
  const [n, unit] = e.args[0].v.split(' '), step = n * { second: 1000, minute: 6e4, hour: 36e5, day: 864e5 }[unit.replace(/s$/, '')];
  if (!Number.isInteger(step)) no('DATE_BIN with this step');
  return { step, late: Date.parse(instant(e.args[2].v)) % step };
}

/** @returns {{ text: string, fields?: string[] }} the search as the app's Elasticsearch editor takes it */
export function toElastic(q, say) {
  const one = merged(q, say);
  infer([one.select, one.where, one.group, one.having, one.order]);
  const { text, fields } = new Search(one, say).build();
  return { text: pretty(JSON.parse(JSON.stringify(text))), fields };
}
