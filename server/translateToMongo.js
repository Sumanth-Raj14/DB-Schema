/**
 * The plain form of a query (translatePlain.js) as a MongoDB pipeline.
 *
 * SQL's NULL is a field that is null or not there. A condition is therefore
 * written in two ways, `yes(e)` and `not(e)`: when it is true and when it is
 * false. What is neither, because of a NULL, is in none of the two.
 * Needs MongoDB 5.0; the few newer things say so.
 */
import { No, aggregates, each, isDay, isNumber, output, parts, same, all, some, lit } from './translatePlain.js';

const no = (what) => { throw new No(what); };
const NAME = /^[^.$\0][^.\0]*$/;
const field = (name) => (NAME.test(name) ? name : no(`the column name "${name}"`));
const FLIP = { '=': '<>', '<>': '=', '<': '>=', '>=': '<', '>': '<=', '<=': '>' };
const TURN = { '=': '=', '<>': '<>', '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
const OP = { '=': '$eq', '<>': '$ne', '<': '$lt', '<=': '$lte', '>': '$gt', '>=': '$gte' };
const MATH = { '+': '$add', '-': '$subtract', '*': '$multiply', '/': '$divide', '%': '$mod' };

const date = (v) => { const t = new Date(/[T ]/.test(v) ? `${v.replace(' ', 'T')}${/(Z|[+-]\d\d(:?\d\d)?)$/.test(v) ? '' : 'Z'}` : `${v}T00:00:00Z`); if (Number.isNaN(+t)) no(`the date '${v}'`); return { $date: t.toISOString().replace('.000Z', 'Z') }; };
const constant = (e) => (isDay(e.type) && typeof e.v === 'string' ? date(e.v) : e.v);
const and = (list) => { const l = list.filter((x) => x !== true); return l.includes(false) ? false : l.length ? (l.length === 1 ? l[0] : { $and: l.flatMap((x) => (x?.$and && Object.keys(x).length === 1 ? x.$and : [x])) }) : true; };
const or = (list) => { const l = list.filter((x) => x !== false); return l.includes(true) ? true : l.length ? (l.length === 1 ? l[0] : { $or: l.flatMap((x) => (x?.$or && Object.keys(x).length === 1 ? x.$or : [x])) }) : false; };
const isset = (x) => ({ $gt: [x, null] });
const unset = (x) => ({ $lte: [x, null] });
/** An array as the one argument of an operator needs brackets of its own. */
const solo = (x) => (Array.isArray(x) ? [x] : x);
const plainPath = (x) => (typeof x === 'string' && x.startsWith('$') && !x.startsWith('$$') ? x.slice(1) : undefined);
/** A value that is a yes, a number or a text by itself means something else to $project. */
const shown = (x) => (x === null || typeof x === 'number' || typeof x === 'boolean' || (typeof x === 'string' && !x.startsWith('$')) || x?.$date ? { $literal: x } : x);

/** LIKE's pattern as a regular expression. */
export function likeRegex(pattern, escape = '\\') {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    let c = pattern[i];
    if (c === escape && i + 1 < pattern.length) c = pattern[++i];
    else if (c === '%') { out += '.*'; continue; } else if (c === '_') { out += '.'; continue; }
    out += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  return `^${out}$`.replace(/^\^\.\*/, '').replace(/\.\*\$$/, '');
}
const regexOf = (e) => (e.is === 'like' ? { $regex: likeRegex(e.pattern, e.escape), $options: `${e.any ? 'i' : ''}s` } : { $regex: e.pattern, ...(e.any ? { $options: 'i' } : {}) });

const LEFT = { hour: [864e5, 36e5], minute: [36e5, 6e4], second: [6e4, 1000] };
const FORMAT = { YYYY: '%Y', MM: '%m', DD: '%d', HH24: '%H', MI: '%M', SS: '%S', MS: '%L', DDD: '%j', IYYY: '%G', IW: '%V' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** The stages of one query over one collection. */
class Pipeline {
  constructor(q, say, outer) { this.q = q; this.say = say; this.outer = outer; this.stages = []; this.paths = new Map(); this.done = new Map(); this.let = {}; this.temp = []; this.n = 0; this.sure = new Set(); this.open = new Set(); this.about = new Map(); }

  put(...stages) { this.stages.push(...stages); }
  name(want) { let n = want; const used = new Set([...this.paths.values()].filter(Boolean).concat(this.temp).concat([...(this.q.from?.cols?.keys() ?? [])])); for (let i = 2; used.has(n); i++) n = `${want}_${i}`; return n; }

  /** What a condition that holds says about its columns: they are not NULL. */
  mark(e) {
    for (const x of parts(e)) {
      const seen = x.is === 'cmp' ? [x.a, x.b] : ['like', 'regex', 'in'].includes(x.is) ? [x.a] : x.is === 'not' && ['null', 'like', 'regex', 'in'].includes(x.a.is) ? [x.a.a] : x.is === 'not' && x.a.is === 'cmp' ? [x.a.a, x.a.b] : x.is === 'not' ? [x.a] : [x];
      for (const y of seen) if (y.is === 'col') this.sure.add(same(y));
    }
  }

  /** Where a column is: '$name', '$alias.name', or a variable handed to a $lookup. */
  path(e) {
    if (this.paths.has(e.of)) { const p = this.paths.get(e.of); return `$${p ? `${p}.` : ''}${field(e.name)}`; }
    if (!this.outer) return no(`the column ${e.name} from outside this query`);
    return this.outer.hand(e);
  }
  hand(e) {
    if (!this.paths.has(e.of)) return this.outer ? this.outer.hand(e) : no(`the column ${e.name} from outside this query`);
    const x = this.val(e); const n = `v_${e.name.replace(/\W/g, '_')}`;
    let at = n; for (let i = 2; this.let[at] !== undefined && this.let[at] !== x; i++) at = `${n}_${i}`;
    this.let[at] = x;
    return `$$${at}`;
  }
  /** A query inside this one: its rows end up in a list under a name of its own. */
  inside(q, change = (p) => p) {
    const p = new Pipeline(q, this.say, this); const kept = this.let; this.let = {};
    p.build(); change(p);
    const as = this.name(`sub_${++this.n}`);
    this.temp.push(as);
    this.put({ $lookup: { ...(p.coll ? { from: p.coll } : {}), ...(Object.keys(this.let).length ? { let: this.let } : {}), pipeline: p.stages, as } });
    this.let = kept;
    return as;
  }

  /** The one row that a query like SELECT COUNT(*) gives when nothing matches. */
  ofNothing(q) {
    if (!q.grouped || q.group.length || q.having) return undefined;
    const p = new Pipeline(q, this.say, null);
    for (const e of aggregates(q.select.map((s) => s.e))) p.done.set(same(e), e.name === 'count' ? 0 : null);
    return Object.fromEntries(q.select.map((s) => [field(s.as), p.val(s.e)]));
  }
  maybeNull(e) {
    if (e.is === 'lit') return e.v === null;
    if (['null', 'exists', 'same', 'truth'].includes(e.is)) return false;
    if (e.is === 'col') return !(this.sure.has(same(e)) || (this.about.get(e.of)?.filled?.has(e.name) && !this.open.has(e.of)) || (!this.about.has(e.of) && this.outer && !this.outer.maybeNull(e)));
    // Without GROUP BY there is a group only if there is a document.
    if (e.is === 'agg') return !(e.name === 'count' || (e.a && !e.filter && !this.maybeNull(e.a) && !/^(stddev|variance)$/.test(e.name)));
    if (e.is === 'win') return !/^(count|row_number|ntile)$|rank/.test(e.fn.name) && (/^(lag|lead)$/.test(e.fn.name) || !!e.frame || this.maybeNull(e.fn.a ?? e.fn.args[0]));
    if (e.is === 'fn' && (e.name === 'coalesce' || e.name === 'greatest' || e.name === 'least')) return e.args.every((a) => this.maybeNull(a));
    if (e.is === 'fn' && /^(now|current_date|random|concat|array|json_build_object)$/.test(e.name)) return false;
    if (e.is === 'fn' && !/^(nullif|element|regexp_match|regexp_substr|array_to_string)$/.test(e.name)) return e.args.some((a) => this.maybeNull(a));
    if (e.is === 'bin') return this.maybeNull(e.a) || this.maybeNull(e.b);
    if (['cast', 'part', 'trunc', 'shift', 'like', 'regex'].includes(e.is)) return this.maybeNull(e.a);
    if (e.is === 'cmp') return this.maybeNull(e.a) || this.maybeNull(e.b);
    if (e.is === 'case') return [...e.whens.map(([, v]) => v), e.else].some((v) => this.maybeNull(v));
    return true;
  }
  /** `make(x)` unless one of these is null: for what fails or gives a value on NULL. */
  unlessNull(list, make) {
    const xs = list.map((e) => this.val(e)); const risky = xs.filter((x, i) => this.maybeNull(list[i]));
    return risky.length ? { $cond: [or(risky.map(unset)), null, make(...xs)] } : make(...xs);
  }

  /** The value of an expression, for $project, $set and $expr. */
  val(e) {
    const known = this.done.get(same(e));
    if (known !== undefined) return known;
    switch (e.is) {
      case 'col': return this.path(e);
      case 'lit': { const v = constant(e); return typeof v === 'string' && v.startsWith('$') ? { $literal: v } : v; }
      case 'bin': return this.math(e);
      case 'and': case 'or': case 'not': case 'cmp': case 'in': case 'like': case 'regex': case 'same': case 'null': case 'truth': case 'exists': {
        const t = this.yes(e);
        if (typeof t === 'boolean' && !this.unsure(e)) return t;
        return this.unsure(e) ? { $cond: [t, true, { $cond: [this.nay(e), false, null] }] } : t;
      }
      case 'case': {
        const last = this.val(e.else);
        if (e.whens.length === 1) return { $cond: [this.yes(e.whens[0][0]), this.val(e.whens[0][1]), last] };
        return { $switch: { branches: e.whens.map(([c, v]) => ({ case: this.yes(c), then: this.val(v) })), default: last } };
      }
      case 'cast': return this.cast(e);
      case 'part': return this.part(e);
      case 'trunc': return { $dateTrunc: { date: this.day(e.a), unit: e.unit, ...(e.unit === 'week' ? { startOfWeek: 'monday' } : {}) } };
      case 'shift': return e.parts.reduce((x, [n, unit]) => (typeof n === 'object' ? { $dateAdd: { startDate: x, unit, amount: this.val(n) } } : Number.isInteger(n) ? { [n < 0 ? '$dateSubtract' : '$dateAdd']: { startDate: x, unit, amount: Math.abs(n) } } : { $add: [x, n * { day: 864e5, hour: 36e5, minute: 6e4, second: 1000 }[unit]] }), this.day(e.a));
      case 'json': { const p = plainPath(this.val(e.a)); return p ? `$${[p, ...e.path.map((s) => (typeof s === 'string' ? field(s) : no('a position in a JSON list')))].join('.')}` : this.dig(this.val(e.a), e.path); }
      case 'scalar': {
        const out = output(e.query)?.[0]; const as = this.inside(e.query);
        const name = field(out?.as ?? no('SELECT * as one value')), x = { $first: `$${as}.${name}` }, none = this.ofNothing(e.query)?.[name];
        return none === undefined || none === null ? x : { $ifNull: [x, none] };
      }
      case 'fn': return this.fn(e);
      case 'agg': return no('an aggregate in this place');
      case 'win': return no('a window function in this place');
      case 'interval': return no('an interval by itself');
      default: return no(e.is);
    }
  }
  /** Into a document that is not a field: step by step. */
  dig(x, path) {
    return path.reduce((y, step) => (typeof step === 'number' || /^\d+$/.test(step) ? { $arrayElemAt: [y, Number(step)] } : { $getField: { field: step, input: y } }), x?.$literal ?? x);
  }
  /** Can this yes/no be neither? */
  unsure(e) {
    if (['null', 'exists', 'same', 'truth'].includes(e.is)) return false;
    if (e.is === 'and' || e.is === 'or') return e.list.some((x) => this.unsure(x));
    if (e.is === 'not') return this.unsure(e.a);
    if (e.is === 'in') return this.maybeNull(e.a) || !!e.query || !!e.array || e.list.some((x) => this.maybeNull(x));
    return this.maybeNull(e);
  }
  day(e) {
    const x = this.val(e);
    if (isDay(e.type)) return x;
    if (e.type === 'text') return { $toDate: x };
    if (e.type === undefined) this.say('Dates have to be stored as dates in MongoDB, not as text.');
    return x;
  }

  math(e) {
    const a = this.val(e.a), b = this.val(e.b);
    if ((e.op === '+' || e.op === '-') && e.a.is === 'col' && !e.a.type) this.say.hint('If this is a date, MongoDB counts milliseconds: 7 days are 7 * 86400000.');
    if (e.op === '-' && e.a.is === 'lit' && e.a.v === 0) return { $multiply: [b, -1] };
    const x = { [MATH[e.op]]: (e.op === '+' || e.op === '*') ? [a, b].flatMap((y, i) => (y?.[MATH[e.op]] && [e.a, e.b][i].op === e.op ? y[MATH[e.op]] : [y])) : [a, b] };
    if (e.op !== '/') return x;
    if (e.a.type === 'int' && e.b.type === 'int') return { $trunc: [x, 0] };
    if (!isNumber(e.a.type) || !isNumber(e.b.type)) if (!(e.a.type === 'number' || e.b.type === 'number')) this.say('Dividing two whole numbers drops the fraction in SQL. MongoDB keeps it; wrap it in $trunc if both are whole.');
    return x;
  }

  text(e) {
    const x = this.val(e);
    if (e.type === 'text') return x;
    if (e.type === 'date') return { $dateToString: { date: x, format: '%Y-%m-%d' } };
    if (e.type === 'timestamp') return { $dateToString: { date: x, format: '%Y-%m-%d %H:%M:%S' } };
    if (e.type === 'number') this.say.hint('MongoDB writes numbers as text without zeros at the end: 120.5, not 120.50.');
    return { $toString: x };
  }

  cast(e) {
    const x = this.val(e.a), from = e.a.type;
    if (e.to === 'text') return this.text(e.a);
    if (e.to === 'int' && !from) { this.say.hint('$toLong cuts a fraction off, where SQL rounds it.'); return { $toLong: x }; }
    if (e.to === 'int') return from === 'int' || from === 'bool' ? (from === 'bool' ? { $toInt: x } : x) : { $toLong: from === 'text' ? x : this.rounded(x, 0) };
    if (e.to === 'number') { const n = isNumber(from) ? x : { $toDouble: x }; return e.scale !== undefined ? this.rounded(n, e.scale) : n; }
    if (e.to === 'bool') return { $toBool: x };
    const d = isDay(from) ? x : { $toDate: x };
    return e.to === 'date' && from !== 'date' ? { $dateTrunc: { date: d, unit: 'day' } } : d;
  }
  /** $round takes a half to the even number, 2.5 to 2; SQL takes it away from zero, to 3. */
  rounded(x, n) {
    // As a decimal: 75.125 + 0.005 is a little less than 75.13 in a double.
    const make = (v) => { const sum = { $trunc: [{ $add: [n ? { $toDecimal: v } : v, { $cond: [{ $lt: [v, 0] }, -0.5 * 10 ** -n, 0.5 * 10 ** -n] }] }, n] }; return n ? { $toDouble: sum } : sum; };
    return plainPath(x) ? make(x) : { $let: { vars: { x }, in: make('$$x') } };
  }

  part(e) {
    if (e.a.type === 'interval') {
      const [to, from] = e.a.args?.length === 2 ? e.a.args.map((a) => this.day(a)) : no(`${e.part.toUpperCase()} of this time`);
      const ms = { $subtract: [to, from] };
      if (e.a.name === 'time_between' && e.part === 'epoch') return { $divide: [ms, 1000] };
      if (e.a.name === 'time_between' && e.part === 'day') return { $trunc: [{ $divide: [ms, 864e5] }, 0] };
      if (e.a.name === 'time_between' && LEFT[e.part]) return { $trunc: [{ $divide: [{ $mod: [ms, LEFT[e.part][0]] }, LEFT[e.part][1]] }, 0] };
      // A year of age is full when its day has come round.
      if (e.a.name === 'age' && e.part === 'year') return this.unlessNull(e.a.args, () => { const n = { $dateDiff: { startDate: from, endDate: to, unit: 'year' } }; return { $subtract: [n, { $cond: [{ $gt: [{ $dateAdd: { startDate: from, unit: 'year', amount: n } }, to] }, 1, 0] }] }; });
      no(`${e.part.toUpperCase()} of the time between two dates`);
    }
    const d = this.day(e.a);
    const of = { year: '$year', month: '$month', day: '$dayOfMonth', hour: '$hour', minute: '$minute', week: '$isoWeek', doy: '$dayOfYear', isodow: '$isoDayOfWeek', isoyear: '$isoWeekYear' }[e.part];
    if (of) return { [of]: d };
    if (e.part === 'second') return { $add: [{ $second: d }, { $divide: [{ $millisecond: d }, 1000] }] };
    if (e.part === 'dow') return { $subtract: [{ $dayOfWeek: d }, 1] };
    if (e.part === 'quarter') return { $ceil: { $divide: [{ $month: d }, 3] } };
    if (e.part === 'epoch') return { $divide: [{ $toLong: d }, 1000] };
    return no(`EXTRACT of ${e.part}`);
  }

  format(e) {
    const f = e.args[1];
    if (typeof f?.v !== 'string') no('TO_CHAR with a format that is not a plain text');
    if (isNumber(e.args[0].type)) {
      const [, whole, , rest] = /^FM([09]+)(\.(0+))?$/.exec(f.v) ?? no(`TO_CHAR with ${f.v}`);
      const zeros = whole.replace(/^9*/, '').length, d = rest?.length ?? 0;
      return this.unlessNull([e.args[0]], (v) => {
        const cents = { $toString: { $toLong: this.rounded(d ? { $multiply: [{ $toDecimal: v }, 10 ** d] } : v, 0) } }, wide = zeros + d;
        const padded = wide > 1 ? { $let: { vars: { s: cents }, in: { $concat: [{ $substrCP: ['0'.repeat(wide), 0, { $max: [{ $subtract: [wide, { $strLenCP: '$$s' }] }, 0] }] }, '$$s'] } } } : cents;
        return d ? { $let: { vars: { t: padded }, in: { $let: { vars: { at: { $subtract: [{ $strLenCP: '$$t' }, d] } }, in: { $concat: [{ $substrCP: ['$$t', 0, '$$at'] }, '.', { $substrCP: ['$$t', '$$at', d] }] } } } } } : padded;
      });
    }
    if (e.args[0].type && !isDay(e.args[0].type)) no('TO_CHAR of something other than a date');
    if (!e.args[0].type && !/[YMDHQ]/.test(f.v)) no('TO_CHAR of a value whose type is not known');
    const d = this.day(e.args[0]); const out = []; let text = '';
    const word = (list, index, cut) => ({ $arrayElemAt: [cut ? list.map((w) => cut(w)) : list, index] });
    for (const [m, quoted] of f.v.matchAll(/"([^"]*)"|YYYY|IYYY|IW|MM|DDD|DD|HH24|HH12|HH|MI|SS|MS|FMMonth|FMDay|FMMM|FMDD|FMHH24|Mon|MON|Month|Day|Dy|DY|AM|PM|Q|D|[^A-Za-z"]+|./g)) {
      if (quoted !== undefined || /^[^A-Za-z"]+$/.test(m)) { text += (quoted ?? m).replace(/%/g, '%%'); continue; }
      if (FORMAT[m]) { text += FORMAT[m]; continue; }
      const month = { $subtract: [{ $month: d }, 1] }, week = { $subtract: [{ $dayOfWeek: d }, 1] };
      const x = { Mon: () => word(MONTHS, month, (w) => w.slice(0, 3)), MON: () => word(MONTHS, month, (w) => w.slice(0, 3).toUpperCase()), FMMonth: () => word(MONTHS, month), Month: () => word(MONTHS, month, (w) => w.padEnd(9)), FMDay: () => word(DAYS, week), Day: () => word(DAYS, week, (w) => w.padEnd(9)), Dy: () => word(DAYS, week, (w) => w.slice(0, 3)), DY: () => word(DAYS, week, (w) => w.slice(0, 3).toUpperCase()), Q: () => ({ $toString: { $toInt: this.part({ part: 'quarter', a: e.args[0] }) } }), FMMM: () => ({ $toString: { $month: d } }), FMDD: () => ({ $toString: { $dayOfMonth: d } }), FMHH24: () => ({ $toString: { $hour: d } }), D: () => ({ $toString: { $dayOfWeek: d } }) }[m] ?? no(`TO_CHAR with ${m}`);
      if (text) { out.push({ $dateToString: { date: d, format: text } }); text = ''; }
      out.push(x());
    }
    if (text) out.push({ $dateToString: { date: d, format: text } });
    return out.length === 1 ? out[0] : { $concat: out };
  }

  fn(e) {
    const a = e.args, x = () => this.val(a[0]), t = () => this.text(a[0]);
    const n = (i) => this.val(a[i]);
    switch (e.name) {
      case 'coalesce': {
        // A sum over nothing is 0 here, so COALESCE(SUM(x), 0) is the plain sum.
        const sum = a.length === 2 && a[1].v === 0 && this.done.get(`plain ${same(a[0])}`);
        return sum || { $ifNull: a.map((y) => this.val(y)) };
      }
      case 'join': return a.length === 1 ? t() : { $concat: a.map((y) => this.text(y)) };
      case 'concat': return { $concat: a.map((y) => (this.maybeNull(y) ? { $ifNull: [this.text(y), ''] } : this.text(y))) };
      case 'concat_ws': { const sep = a[0].v ?? no('CONCAT_WS with a separator that is not a plain text'); return { $reduce: { input: { $filter: { input: a.slice(1).map((y) => { const v = this.text(y); return this.maybeNull(y) ? { $ifNull: [v, null] } : v; }), cond: { $ne: ['$$this', null] } } }, initialValue: '', in: { $concat: ['$$value', { $cond: [{ $eq: ['$$value', ''] }, '', sep] }, '$$this'] } } }; }
      case 'upper': return this.unlessNull([{ ...a[0] }], () => ({ $toUpper: t() }));
      case 'lower': return this.unlessNull([{ ...a[0] }], () => ({ $toLower: t() }));
      case 'length': return this.unlessNull(a, () => ({ $strLenCP: t() }));
      case 'trim': case 'ltrim': case 'rtrim': return { [{ trim: '$trim', ltrim: '$ltrim', rtrim: '$rtrim' }[e.name]]: { input: t(), chars: a[1] ? n(1) : ' ' } };
      case 'substr': {
        const from = a[1].v, len = a[2]?.v;
        if (!Number.isInteger(from) || from < 1 || (a[2] && !Number.isInteger(len))) {
          const start = { $max: [{ $subtract: [n(1), 1] }, 0] };
          return this.unlessNull(a, () => ({ $substrCP: [t(), start, a[2] ? n(2) : { $strLenCP: t() }] }));
        }
        return this.unlessNull([a[0]], () => ({ $substrCP: [t(), from - 1, len ?? { $strLenCP: t() }] }));
      }
      case 'left': case 'right': {
        const len = a[1].v;
        if (!Number.isInteger(len)) no(`${e.name.toUpperCase()} with a length that is not a plain number`);
        if (len < 0) return this.unlessNull([a[0]], () => { const n1 = { $max: [{ $add: [{ $strLenCP: t() }, len] }, 0] }; return { $substrCP: e.name === 'left' ? [t(), 0, n1] : [t(), -len, n1] }; });
        return this.unlessNull([a[0]], () => ({ $substrCP: e.name === 'left' ? [t(), 0, len] : [t(), { $max: [{ $subtract: [{ $strLenCP: t() }, len] }, 0] }, len] }));
      }
      case 'replace': return { $replaceAll: { input: t(), find: n(1), replacement: n(2) } };
      case 'split_part': {
        if (!(a[2].v > 0)) no('SPLIT_PART from the end');
        return this.unlessNull([a[0]], () => ({ $ifNull: [{ $arrayElemAt: [{ $split: [t(), n(1)] }, a[2].v - 1] }, ''] }));
      }
      case 'position': return this.unlessNull(a, () => ({ $add: [{ $indexOfCP: [t(), n(1)] }, 1] }));
      case 'abs': return { $abs: x() };
      case 'ceil': return { $ceil: x() };
      case 'floor': return { $floor: x() };
      case 'round': return this.rounded(x(), a[1] ? n(1) : 0);
      case 'trunc': return { $trunc: [x(), a[1] ? n(1) : 0] };
      case 'power': return { $pow: [x(), n(1)] };
      case 'sqrt': return { $sqrt: x() };
      case 'exp': return { $exp: x() };
      case 'ln': return { $ln: x() };
      case 'log10': return { $log10: x() };
      case 'sign': return this.unlessNull(a, (v) => ({ $cmp: [v, 0] }));
      case 'greatest': return { $max: a.map((y) => this.val(y)) };
      case 'least': return { $min: a.map((y) => this.val(y)) };
      case 'nullif': return { $cond: [{ $eq: [x(), n(1)] }, null, x()] };
      case 'now': return '$$NOW';
      case 'current_date': return { $dateTrunc: { date: '$$NOW', unit: 'day' } };
      case 'random': return { $rand: {} };
      case 'to_char': return this.format(e);
      case 'make_date': return { $dateFromParts: { year: x(), month: n(1), day: n(2) } };
      case 'octet_length': return this.unlessNull(a, () => ({ $strLenBytes: t() }));
      case 'to_timestamp': return !a[1] && a[0].type !== 'text' ? { $toDate: { $multiply: [x(), 1000] } } : a[1] ? this.fromText(a) : { $toDate: x() };
      case 'to_date': return this.fromText(a);
      case 'array': return a.map((y) => this.val(y));
      case 'json_build_object': {
        const out = {}; if (a.length % 2) no('JSON_BUILD_OBJECT with an odd number of values');
        for (let i = 0; i < a.length; i += 2) out[field(typeof a[i].v === 'string' ? a[i].v : no('JSON_BUILD_OBJECT with a name that is not a plain text'))] = this.val(a[i + 1]);
        return out;
      }
      case 'element': { const i = a[1].v; return { $arrayElemAt: [x(), i === undefined ? { $subtract: [n(1), 1] } : i > 0 ? i - 1 : no('position 0 of an array')] }; }
      case 'cardinality': return this.unlessNull([a[0]], (v) => ({ $size: solo(v) }));
      case 'string_to_array': return this.unlessNull([a[0]], () => ({ $split: [t(), n(1)] }));
      case 'array_to_string': return this.unlessNull([a[0]], (v) => ({ $reduce: { input: a[0].of_type === 'text' ? v : { $map: { input: v, in: { $toString: '$$this' } } }, initialValue: '', in: { $concat: ['$$value', { $cond: [{ $eq: ['$$value', ''] }, '', n(1)] }, '$$this'] } } }));
      case 'regexp_match': case 'regexp_substr': {
        const p = a[1].v; if (typeof p !== 'string') no('a regular expression that is not a plain text');
        const found = { $regexFind: { input: t(), regex: p } }, groups = /\((?!\?)/.test(p.replace(/\\./g, ''));
        if (e.name === 'regexp_substr') return groups ? { $let: { vars: { m: found }, in: { $first: '$$m.captures' } } } : { $getField: { field: 'match', input: found } };
        return groups ? { $getField: { field: 'captures', input: found } } : { $let: { vars: { m: found }, in: { $cond: [{ $gt: ['$$m', null] }, ['$$m.match'], null] } } };
      }
      case 'regexp_count': return this.unlessNull([a[0]], () => ({ $size: { $regexFindAll: { input: t(), regex: a[1].v ?? no('a regular expression that is not a plain text') } } }));
      case 'regexp_replace': {
        const [, p, by, flags = ''] = a.map((y) => y.v);
        if (typeof p !== 'string' || typeof by !== 'string' || /\\/.test(by)) no('REGEXP_REPLACE that puts back parts of what it found');
        const what = { $regexFindAll: { input: t(), regex: p, ...(/i/.test(flags) ? { options: 'i' } : {}) } };
        const list = /g/.test(flags) ? what : { $slice: [what, 1] };
        // What stands between the matches, and the new text at each of them.
        return this.unlessNull([a[0]], () => ({ $let: {
          vars: { r: { $reduce: { input: list, initialValue: { text: '', at: 0 }, in: { text: { $concat: ['$$value.text', { $substrCP: [t(), '$$value.at', { $subtract: ['$$this.idx', '$$value.at'] }] }, by] }, at: { $add: ['$$this.idx', { $strLenCP: '$$this.match' }] } } } } },
          in: { $concat: ['$$r.text', { $substrCP: [t(), '$$r.at', { $strLenCP: t() }] }] } } }));
      }
      case 'initcap': return this.unlessNull([a[0]], () => ({ $reduce: { input: { $range: [0, { $strLenCP: t() }] }, initialValue: '', in: { $let: { vars: { c: { $substrCP: [t(), '$$this', 1] }, before: { $cond: [{ $eq: ['$$this', 0] }, ' ', { $substrCP: [t(), { $subtract: ['$$this', 1] }, 1] }] } }, in: { $concat: ['$$value', { $cond: [{ $regexMatch: { input: '$$before', regex: '[A-Za-z0-9]' } }, { $toLower: '$$c' }, { $toUpper: '$$c' }] }] } } } } }));
      case 'days_between': return { $dateDiff: { startDate: this.day(a[1]), endDate: this.day(a[0]), unit: 'day' } };
      case 'time_between': case 'age': return no('the time between two dates as an interval');
      case 'reverse': return this.unlessNull([a[0]], () => ({ $reduce: { input: { $range: [0, { $strLenCP: t() }] }, initialValue: '', in: { $concat: [{ $substrCP: [t(), '$$this', 1] }, '$$value'] } } }));
      case 'repeat': return this.unlessNull(a, () => ({ $reduce: { input: { $range: [0, n(1)] }, initialValue: '', in: { $concat: ['$$value', t()] } } }));
      case 'lpad': case 'rpad': {
        const len = a[1].v, fill = a[2]?.v ?? ' ';
        if (!Number.isInteger(len) || typeof fill !== 'string' || fill.length !== 1) no(`${e.name.toUpperCase()} with this filling`);
        const pad = { $substrCP: [fill.repeat(len), 0, { $max: [{ $subtract: [len, { $strLenCP: t() }] }, 0] }] };
        return this.unlessNull([a[0]], () => ({ $substrCP: [{ $concat: e.name === 'lpad' ? [pad, t()] : [t(), pad] }, 0, len] }));
      }
      case 'date_bin': {
        const m = /^(\d+)\s*(second|minute|hour|day)s?$/i.exec(a[0].v ?? '');
        if (!m || a[2].v !== '2000-01-01 00:00:00') no('DATE_BIN with this step or start');
        return { $dateTrunc: { date: this.day(a[1]), unit: m[2].toLowerCase(), binSize: Number(m[1]) } };
      }
      default: return no(`the function ${e.name.toUpperCase()}`);
    }
  }

  fromText(a) {
    const f = a[1]?.v; if (typeof f !== 'string') no('TO_DATE without a plain format');
    const format = f.replace(/YYYY|MM|DD|HH24|MI|SS|MS|[A-Za-z]+/g, (m) => FORMAT[m] ?? no(`TO_DATE with ${m}`));
    if (/%d/.test(format)) return { $dateFromString: { dateString: this.text(a[0]), format } };
    return { $dateFromString: { dateString: { $concat: [this.text(a[0]), '-01'] }, format: `${format}-%d` } };
  }

  /* ── conditions as expressions ─────────────────────────────────────────── */

  yes(e) {
    switch (e.is) {
      case 'lit': return e.v === true;
      case 'and': return and(e.list.map((x) => this.yes(x)));
      case 'or': return or(e.list.map((x) => this.yes(x)));
      case 'not': return this.nay(e.a);
      case 'cmp': return this.compare(e.op, e.a, e.b);
      case 'null': return unset(this.val(e.a));
      case 'same': return { $eq: [e.a, e.b].map((x) => (this.maybeNull(x) && x.is !== 'lit' ? { $ifNull: [this.val(x), null] } : this.val(x))) };
      case 'truth': return e.v ? this.yes(e.a) : this.nay(e.a);
      case 'like': case 'regex': { const r = regexOf(e); return { $regexMatch: { input: this.text(e.a), regex: r.$regex, ...(r.$options ? { options: r.$options } : {}) } }; }
      case 'in': {
        if (e.query) return { $in: [this.val(e.a), `$${this.inside(e.query)}.${this.one(e.query)}`] };
        if (e.array) return { $in: [this.val(e.a), this.maybeNull(e.array) ? { $ifNull: [this.val(e.array), []] } : this.val(e.array)] };
        const list = e.list.filter((x) => x.v !== null);
        return list.length ? { $in: [this.val(e.a), list.map((x) => this.val(x))] } : false;
      }
      case 'exists': return { $ne: [`$${this.inside(e.query, (p) => p.put({ $limit: 1 }))}`, []] };
      default: return { $eq: [this.val(e), true] };
    }
  }
  nay(e) {
    switch (e.is) {
      case 'lit': return e.v === false;
      case 'and': return or(e.list.map((x) => this.nay(x)));
      case 'or': return and(e.list.map((x) => this.nay(x)));
      case 'not': return this.yes(e.a);
      case 'cmp': return this.compare(FLIP[e.op], e.a, e.b);
      case 'null': return isset(this.val(e.a));
      case 'same': case 'exists': return { $not: [this.yes(e)] };
      case 'truth': return { $not: [this.yes(e)] };
      case 'like': case 'regex': return and([this.guard(e.a), { $not: [this.yes(e)] }]);
      case 'in': {
        if (e.query) {
          const out = output(e.query)?.[0];
          const as = this.inside({ ...e.query, ...(out?.e && this.maybeNull(out.e) && e.query.select ? { select: [{ as: out.as, e: { is: 'fn', name: 'coalesce', type: out.e.type, args: [out.e, lit(null)] } }] } : {}) });
          const list = `$${as}.${this.one(e.query)}`;
          return and([this.guard(e.a), { $not: [{ $in: [this.val(e.a), list] }] }, ...(out?.e && this.maybeNull(out.e) ? [{ $not: [{ $in: [null, list] }] }] : [])]);
        }
        if (e.array) return and([this.guard(e.a), this.guard(e.array), { $not: [this.yes(e)] }]);
        if (e.list.some((x) => x.v === null)) return false;
        return and([this.guard(e.a), { $not: [{ $in: [this.val(e.a), e.list.map((x) => this.val(x))] }] }]);
      }
      default: return { $eq: [this.val(e), false] };
    }
  }
  one(q) { const out = output(q); return field(out?.length === 1 ? out[0].as : no('IN with SELECT *')); }
  guard(e) { return this.maybeNull(e) ? isset(this.val(e)) : true; }
  compare(op, a, b) {
    if (a.v === null && a.is === 'lit') return false;
    if (b.v === null && b.is === 'lit') return false;
    const day = isDay(a.type) || isDay(b.type), of = (e) => (day ? this.day(e) : this.val(e));
    const x = { [OP[op]]: [of(a), of(b)] };
    // null is less than everything, and equal to null.
    if (op === '=') return this.maybeNull(a) && this.maybeNull(b) ? and([this.guard(a), x]) : x;
    if (op === '<>') return and([this.guard(a), this.guard(b), x]);
    return and([this.guard(op.startsWith('<') ? a : b), x]);
  }

  /* ── conditions as filters ─────────────────────────────────────────────── */

  /** `{ field: … }` where a filter can say it, else $expr. `want` false: when the condition is false. */
  filter(e, want = true) {
    const flat = (list) => {
      const out = {}; const rest = [];
      for (const f of list) {
        const keys = Object.keys(f);
        if (keys.every((k) => k in out && !k.startsWith('$') && [out[k], f[k]].every((v) => v && typeof v === 'object' && !v.$date && Object.keys(v).every((o) => /^\$(gt|lt)e?$/.test(o)))) && !Object.keys(f[keys[0]]).some((o) => o in out[keys[0]])) Object.assign(out[keys[0]], f[keys[0]]);
        else if (keys.some((k) => k in out)) rest.push(f); else Object.assign(out, f);
      }
      return rest.length ? { $and: [out, ...rest] } : out;
    };
    if (e.is === 'not') return this.filter(e.a, !want);
    if (e.is === 'truth' && want) return this.filter(e.a, e.v);
    if (e.is === 'and' || e.is === 'or') {
      const list = e.list.map((x) => this.filter(x, want));
      if ((e.is === 'and') === want) return flat(list);
      return { $or: list };
    }
    const at = (x) => (x.is === 'col' || this.done.has(same(x)) || x.is === 'json' ? plainPath(this.val(x)) : undefined);
    if (e.is === 'cmp') {
      const [a, b, op0] = e.a.is === 'lit' ? [e.b, e.a, TURN[e.op]] : [e.a, e.b, e.op];
      const p = b.is === 'lit' && b.v !== null && at(a), op = want ? op0 : FLIP[op0];
      if (p) { if (isDay(b.type) && a.type === undefined) this.day(a); const v = constant(b); return { [p]: op === '=' ? v : op === '<>' ? { $nin: [v, null] } : { [OP[op]]: v } }; }
    }
    if (e.is === 'null') { const p = at(e.a); if (p) return { [p]: want ? null : { $ne: null } }; }
    if (e.is === 'col' && e.type === 'bool') { const p = at(e); if (p) return { [p]: want }; }
    if (e.is === 'in' && e.list?.every((x) => x.is === 'lit')) {
      const p = at(e.a), list = e.list.filter((x) => x.v !== null).map(constant);
      if (p && want) return { [p]: { $in: list } };
      if (p && list.length === e.list.length) return { [p]: { $nin: [...list, null] } };
    }
    if (e.is === 'like' || e.is === 'regex') {
      const p = at(e.a), r = regexOf(e);
      if (p && e.is === 'like' && !e.any && !/[%_]/.test(e.pattern)) return this.filter({ is: 'cmp', op: '=', a: e.a, b: lit(e.pattern.replaceAll(e.escape, '')) }, want);
      if (p) return { [p]: want ? r : { $not: r, $ne: null } };
    }
    const x = want ? this.yes(e) : this.nay(e);
    return x === true ? {} : { $expr: x === false ? { $literal: false } : x };
  }
  match(list) {
    const e = all(list); if (!e) return;
    const f = this.filter(e); if (Object.keys(f).length) this.put({ $match: f });
    this.mark(e);
  }

  /* ── the whole query ───────────────────────────────────────────────────── */

  build() {
    const { q } = this; this.filled = new Set();
    if (q.union) return this.union();
    let { from } = q; let joins = q.joins; const where = parts(q.where);
    if (joins.length === 1 && joins[0].how === 'right') { joins = [{ how: 'left', src: from, on: joins[0].on }]; from = q.joins[0].src; }
    this.base(from);
    const left = new Set([from.id]);
    // What a condition needs decides how early it can be tested.
    const uses = (e) => { const ids = new Set(); let deep = false; each(e, (x) => { if (x.is === 'col') ids.add(x.of); if (x.query) deep = true; }); return { ids: [...ids], deep }; };
    const ready = () => { const now = where.filter((w) => { const u = uses(w); return !u.deep && u.ids.every((id) => left.has(id) || !this.owns(id, from, joins)); }); now.forEach((w) => where.splice(where.indexOf(w), 1)); this.match(now); };
    ready();
    for (const j of joins) { this.join(j, left, where); left.add(j.src.id); ready(); }
    if (where.length) this.match(where);
    if (q.grouped) this.group();
    this.windows();
    this.finish(joins);
    return this;
  }
  owns(id, from, joins) { return [from, ...joins.map((j) => j.src)].some((s) => s.id === id); }

  base(src) {
    this.paths.set(src.id, ''); this.about.set(src.id, src);
    if (src.table) { this.coll = src.table; return; }
    if (src.rows) { this.put({ $documents: this.rows(src) }); this.say.hint('$documents needs MongoDB 5.1 or newer.'); return; }
    const p = new Pipeline(src.query, this.say, src.lateral ? this.outer : null).build();
    this.coll = p.coll; this.put(...p.stages);
    this.about.set(src.id, { ...src, filled: p.filled });
  }
  /** Rows that come from no collection, as a list of documents. */
  rows(src) {
    const { values, series, list, nth } = src.rows, names = [...src.cols.keys()];
    if (values) return values.map((l) => Object.fromEntries(l.map((e, i) => [field(names[i]), this.val(e)])));
    if (list) {
      const x = this.val(list);
      if (!nth) return { $map: { input: x, in: { [field(names[0])]: '$$this' } } };
      return { $map: { input: { $range: [0, { $size: solo(x) }] }, in: { [field(names[0])]: { $arrayElemAt: [x, '$$this'] }, [field(nth)]: { $add: ['$$this', 1] } } } };
    }
    const [from, to, step] = series, name = field(names[0]);
    if (step.is === 'lit') {
      if (!Number.isInteger(step.v)) no('GENERATE_SERIES with a step that is not whole');
      return { $map: { input: { $range: [this.val(from), typeof to.v === 'number' ? to.v + Math.sign(step.v) : { $add: [this.val(to), Math.sign(step.v)] }, step.v] }, in: { [name]: '$$this' } } };
    }
    const [[n, unit]] = step.parts, a = this.day(from), b = this.day(to);
    if (!(n > 0)) no('GENERATE_SERIES that counts back');
    if (/month|year/.test(unit) && !(from.is === 'lit' && Number(from.v.slice(8, 10)) < 29)) no('GENERATE_SERIES by month from a day that not every month has');
    const made = { $map: { input: { $range: [0, { $add: [{ $dateDiff: { startDate: a, endDate: b, unit } }, 1] }, n] }, in: { [name]: { $dateAdd: { startDate: a, unit, amount: '$$this' } } } } };
    // The last step can go past the end when the two are not a whole number of steps apart.
    return { $filter: { input: made, cond: { $lte: [`$$this.${name}`, b] } } };
  }

  join({ how, src, on }, left, where) {
    if (how === 'full') no('FULL JOIN');
    if (how === 'right') no('RIGHT JOIN together with other joins');
    const conds = parts(on);
    // In an inner join the conditions may also stand in WHERE.
    if (how === 'inner') for (const w of [...where]) if (w.is === 'cmp' && w.op === '=' && some(w, (x) => x.is === 'col' && x.of === src.id) && !some(w, (x) => x.query || (x.is === 'col' && x.of !== src.id && !left.has(x.of)))) { conds.push(w); where.splice(where.indexOf(w), 1); }
    const as = this.name(field(src.as));
    this.about.set(src.id, src);
    if (src.rows) {
      if (how === 'left' && conds.some((c) => c.v !== true)) no('LEFT JOIN to rows made by a function, with a condition');
      this.put({ $set: { [as]: this.rows(src) } }, { $unwind: how === 'left' ? { path: `$${as}`, preserveNullAndEmptyArrays: true } : `$${as}` });
      this.paths.set(src.id, as); if (how === 'left') this.open.add(src.id);
      this.match(conds.filter((c) => c.v !== true));
      return;
    }
    const kept = this.let; this.let = {};
    const inner = new Pipeline({ from: src }, this.say, this); inner.base(src);
    this.about.set(src.id, inner.about.get(src.id));
    const mine = (e) => e.is === 'col' && e.of === src.id, theirs = (e) => !some(e, (x) => x.query || (x.is === 'col' && x.of === src.id));
    // One plain a = b is the short form; its other side has to be there, as nothing equals NULL.
    let short, safe;
    if (src.table) {
      const i = conds.findIndex((c) => c.is === 'cmp' && c.op === '=' && ((mine(c.a) && c.b.is === 'col' && left.has(c.b.of)) || (mine(c.b) && c.a.is === 'col' && left.has(c.a.of))));
      if (i >= 0) { const [c] = conds.splice(i, 1); const [m, t] = mine(c.a) ? [c.a, c.b] : [c.b, c.a]; short = { localField: plainPath(this.val(t)), foreignField: field(m.name) }; safe = !this.maybeNull(t) || !inner.maybeNull(m); if (how === 'inner') { this.sure.add(same(t)); this.sure.add(same(m)); } }
    }
    const own = conds.filter((c) => !theirs(c) || how === 'left');
    const rest = conds.filter((c) => !own.includes(c));
    if (short && !safe) inner.put({ $match: { [short.foreignField]: { $ne: null } } });
    if (own.length) {
      const f = inner.filter(all(own));
      if (short && !safe && !(short.foreignField in f)) Object.assign(inner.stages[0].$match, f); else inner.put({ $match: f });
    }
    this.put({ $lookup: { ...(inner.coll ? { from: inner.coll } : {}), ...short, ...(Object.keys(this.let).length ? { let: this.let } : {}), ...(inner.stages.length || !short ? { pipeline: inner.stages } : {}), as } });
    this.let = kept;
    const none = src.query && !own.length && this.ofNothing(src.query);
    this.put(none ? { $set: { [as]: { $ifNull: [{ $first: `$${as}` }, none] } } } : { $unwind: how === 'left' ? { path: `$${as}`, preserveNullAndEmptyArrays: true } : `$${as}` });
    this.paths.set(src.id, as); if (how === 'left') this.open.add(src.id);
    if (how === 'inner') this.mark(all(conds));
    this.match(rest);
  }

  group() {
    const { q } = this; const id = {}, fields = {}, after = new Map();
    const naming = new Map();
    for (const s of q.select) if (s.e) naming.set(same(s.e), s.as);
    const free = (want) => { let n = NAME.test(want ?? '') && want !== '_id' ? want : 'value'; const base = n; for (let i = 2; n in fields; i++) n = `${base}_${i}`; return n; };
    q.group.forEach((g, i) => {
      const x = this.val(g); const n = NAME.test(naming.get(same(g)) ?? '') ? naming.get(same(g)) : g.is === 'col' ? field(g.name) : `key_${i + 1}`;
      if (q.group.length === 1) { id.only = shown(x); after.set(same(g), '$_id'); } else { id[n] = this.maybeNull(g) && typeof x === 'string' ? { $ifNull: [x, null] } : x; after.set(same(g), `$_id.${n}`); }
    });
    const list = aggregates([q.select.map((s) => s.e), q.having, q.order.map((o) => o.e)].filter(Boolean));
    for (const e of list) this.aggregate(e, free(naming.get(same(e)) ?? (e.a?.is === 'col' ? `${e.name}_${e.a.name}` : e.name)), fields, after);
    this.put({ $group: { _id: q.group.length === 0 ? null : q.group.length === 1 ? id.only : id, ...fields } });
    if (!q.group.length && !this.outer) this.say.hint('If no document matches, MongoDB returns no row, where SQL returns one with 0 or NULL.');
    this.done = after; this.temp = []; this.keyed = true;
    // From here on only the groups are left.
    this.val = (e) => { const x = this.done.get(same(e)); if (x !== undefined) return x; if (e.is === 'col' && this.paths.has(e.of)) no(`the column ${e.name}, which is neither grouped nor inside an aggregate`); return Pipeline.prototype.val.call(this, e); };
    if (q.having) this.match([q.having]);
  }

  aggregate(e, n, fields, after) {
    const key = same(e), ref = `$${n}`;
    const when = (x, other = null) => (e.filter ? { $cond: [this.yes(e.filter), x, other] } : x);
    const x = e.a && this.val(e.a);
    if (e.distinct && !/^(min|max|bool_or|bool_and)$/.test(e.name)) {
      fields[n] = { $addToSet: when(x) };
      const set = this.maybeNull(e.a) || e.filter ? { $setDifference: [ref, [null]] } : ref;
      if (e.name === 'count') after.set(key, { $size: set });
      else if (e.name === 'avg') after.set(key, { $avg: ref });
      else if (e.name === 'sum') after.set(key, { $cond: [{ $eq: [set, []] }, null, { $sum: ref }] });
      else if (e.name === 'string_agg') after.set(key, this.joined(e.order?.length ? { $sortArray: { input: set, sortBy: e.order[0].desc ? -1 : 1 } } : { $sortArray: { input: set, sortBy: 1 } }, e.sep));
      else if (e.name === 'array_agg') after.set(key, { $sortArray: { input: ref, sortBy: e.order?.[0].desc ? -1 : 1 } });
      else no(`${e.name.toUpperCase()}(DISTINCT …)`);
      return;
    }
    after.set(key, ref);
    switch (e.name) {
      case 'count':
        fields[n] = { $sum: e.a && this.maybeNull(e.a) ? { $cond: [and([...(e.filter ? [this.yes(e.filter)] : []), isset(x)]), 1, 0] } : when(1, 0) };
        return;
      case 'sum': {
        fields[n] = { $sum: when(x) };
        after.set(`plain ${key}`, ref);
        if (!this.maybeNull(e.a) && !e.filter) return;
        // The sum of nothing but NULLs is NULL in SQL and 0 here.
        const counted = `${n}_count`;
        fields[counted] = { $sum: { $cond: [and([...(e.filter ? [this.yes(e.filter)] : []), this.guard(e.a)]), 1, 0] } };
        after.set(key, { $cond: [{ $gt: [`$${counted}`, 0] }, ref, null] });
        return;
      }
      case 'avg': case 'min': case 'max': fields[n] = { [`$${e.name}`]: when(x) }; return;
      case 'bool_or': fields[n] = { $max: when(x) }; return;
      case 'bool_and': fields[n] = { $min: when(x) }; return;
      case 'any_value': fields[n] = { $max: when(x) }; return;
      case 'stddev': fields[n] = { $stdDevSamp: when(x) }; return;
      case 'stddev_pop': fields[n] = { $stdDevPop: when(x) }; return;
      case 'variance': fields[n] = { $stdDevSamp: when(x) }; after.set(key, { $pow: [ref, 2] }); return;
      case 'var_pop': fields[n] = { $stdDevPop: when(x) }; after.set(key, { $pow: [ref, 2] }); return;
      case 'string_agg': case 'array_agg': {
        const text = e.name === 'string_agg'; const v = text ? this.text(e.a) : this.maybeNull(e.a) ? { $ifNull: [x, null] } : x;
        const skip = [...(e.filter ? [this.yes(e.filter)] : []), ...(text && this.maybeNull(e.a) ? [isset(x)] : [])];
        const item = e.order?.length ? { v, ...Object.fromEntries(e.order.map((o, i) => [`k${i}`, this.sortable(o)])) } : v;
        fields[n] = { $push: skip.length ? { $cond: [and(skip), item, '$$REMOVE'] } : item };
        let list = ref;
        if (e.order?.length) { this.say.hint('$sortArray needs MongoDB 5.2 or newer.'); list = { $map: { input: { $sortArray: { input: ref, sortBy: Object.fromEntries(e.order.map((o, i) => [`k${i}`, o.desc ? -1 : 1])) } }, in: '$$this.v' } }; }
        after.set(key, text ? this.joined(list, e.sep) : list);
        return;
      }
      case 'mode': {
        fields[n] = { $push: this.maybeNull(e.a) ? { $cond: [isset(x), x, '$$REMOVE'] } : x };
        this.say.hint('$sortArray needs MongoDB 5.2 or newer.');
        after.set(key, { $getField: { field: 'v', input: { $first: { $sortArray: { input: { $map: { input: { $setUnion: [ref, []] }, as: 'v', in: { v: '$$v', n: { $size: { $filter: { input: ref, cond: { $eq: ['$$this', '$$v'] } } } } } } }, sortBy: { n: -1, v: 1 } } } } } });
        return;
      }
      case 'percentile_cont': case 'percentile_disc': {
        fields[n] = { $push: this.maybeNull(e.a) ? { $cond: [isset(x), x, '$$REMOVE'] } : x };
        this.say.hint('$sortArray needs MongoDB 5.2 or newer.');
        const p = e.desc ? 1 - e.at : e.at, list = { $sortArray: { input: ref, sortBy: 1 } };
        if (typeof p !== 'number') no(`${e.name.toUpperCase()} without a plain number`);
        after.set(key, { $let: { vars: { s: list, n: { $size: ref } }, in: e.name === 'percentile_disc'
          ? { $arrayElemAt: ['$$s', { $max: [{ $subtract: [{ $toInt: { $ceil: { $multiply: ['$$n', p] } } }, 1] }, 0] }] }
          : { $let: { vars: { at: { $multiply: [{ $subtract: ['$$n', 1] }, p] } }, in: { $cond: [{ $eq: ['$$n', 0] }, null, { $add: [
            { $multiply: [{ $arrayElemAt: ['$$s', { $toInt: { $floor: '$$at' } }] }, { $subtract: [1, { $mod: ['$$at', 1] }] }] },
            { $multiply: [{ $arrayElemAt: ['$$s', { $toInt: { $ceil: '$$at' } }] }, { $mod: ['$$at', 1] }] }] }] } } } } });
        return;
      }
      default: no(e.name.replace(/_/g, ' ').toUpperCase());
    }
  }
  joined(list, sep) {
    return { $cond: [{ $eq: [list, []] }, null, { $reduce: { input: list, initialValue: '', in: { $concat: ['$$value', { $cond: [{ $eq: ['$$value', ''] }, '', sep] }, '$$this'] } } }] };
  }
  /** One value that sorts as SQL would, with its NULLs at the right end. */
  sortable(o) {
    const x = this.val(o.e), last = o.nullsFirst === o.desc;   // null is the lowest here, so ascending puts it first
    return this.maybeNull(o.e) && last ? { null: unset(x), v: x } : x;
  }

  windows() {
    const { q } = this; const list = new Map();
    const find = (e) => { if (Array.isArray(e)) { e.forEach(find); return; } if (!e || typeof e !== 'object' || e.select || e.union) return; if (e.is === 'win') { list.set(same(e), e); return; } for (const k in e) if (typeof e[k] === 'object') find(e[k]); };
    find([q.select.map((s) => s.e), q.order.map((o) => o.e)]);
    const sets = new Map();
    for (const e of list.values()) { const k = `${same(e.by)}|${same(e.order)}`; if (!sets.has(k)) sets.set(k, []); sets.get(k).push(e); }
    for (const group of sets.values()) {
      const [{ by }] = group, before = {}, sortBy = {};
      // What the rows are split by is the same in all of them.
      const order = group[0].order.filter((o) => !by.some((b) => same(b) === same(o.e)));
      if (!order.length && group[0].order.length) order.push(group[0].order[0]);
      const key = (x, desc) => { let p = plainPath(x); if (!p) { p = this.name(`key_${++this.n}`); this.temp.push(p); before[p] = shown(x); } sortBy[p] = desc ? -1 : 1; };
      if (order.length > 1 && group.some((e) => /^(rank|dense_rank)$/.test(e.fn.name))) {
        // These take one key: a document of all of them, compared part by part.
        if (order.some((o) => o.desc !== order[0].desc)) no('RANK with ascending and descending columns together');
        key(Object.fromEntries(order.map((o, i) => [`k${i}`, this.maybeNull(o.e) ? { $ifNull: [this.sortable(o), null] } : this.sortable(o)])), order[0].desc);
      } else order.forEach((o) => key(this.sortable(o), o.desc));
      const outs = {};
      for (const e of group) {
        const named = q.select.find((s) => s.e && same(s.e) === same(e))?.as;
        const n = this.name(NAME.test(named ?? '') && !this.temp.includes(named) ? named : `win_${++this.n}`);
        this.temp.push(n);
        const f = e.fn, a = f.args?.[0] ?? f.a; let x = a && this.val(a);
        if (f.filter) x = { $cond: [this.yes(f.filter), x ?? 1, null] };
        const w = e.frame ? { documents: [e.frame.from, e.frame.to].map((s) => (s === 0 ? 'current' : s)) } : order.length ? { documents: ['unbounded', 'current'] } : undefined;
        if (e.frame && !e.frame.rows && ![e.frame.from, e.frame.to].every((s) => s === 'unbounded')) this.say('This window counts by rows in MongoDB; rows that are equal in the ORDER BY can give another value.');
        if (!e.frame && order.length && !/rank|row_number|lag|lead|first/.test(f.name)) this.say.hint('A running total counts row by row in MongoDB; SQL gives rows that are equal in the ORDER BY the same total.');
        const out = {
          row_number: () => (order.length === 1 ? { $documentNumber: {} } : { $sum: 1, window: { documents: ['unbounded', 'current'] } }),
          ntile: () => {
            const c = this.name(`${n}_of`); this.temp.push(c); outs[c] = { $sum: 1, window: { documents: ['unbounded', 'unbounded'] } };
            return { $sum: 1, window: { documents: ['unbounded', 'current'] } };
          }, rank: () => ({ $rank: {} }), dense_rank: () => ({ $denseRank: {} }),
          lag: () => this.shift(e, -1, x), lead: () => this.shift(e, 1, x), first_value: () => ({ $first: x, window: w ?? { documents: ['unbounded', 'unbounded'] } }), last_value: () => ({ $last: x, window: w ?? { documents: ['unbounded', 'unbounded'] } }),
          count: () => ({ $sum: a && this.maybeNull(a) ? { $cond: [isset(x), 1, 0] } : f.filter ? { $cond: [this.yes(f.filter), 1, 0] } : 1 }), sum: () => ({ $sum: x }), avg: () => ({ $avg: x }), min: () => ({ $min: x }), max: () => ({ $max: x }),
          stddev: () => ({ $stdDevSamp: x }), stddev_pop: () => ({ $stdDevPop: x }), bool_or: () => ({ $max: x }), bool_and: () => ({ $min: x }),
        }[f.name]?.() ?? no(`${f.name.toUpperCase()} OVER`);
        if (f.distinct) no(`${f.name.toUpperCase()}(DISTINCT …) OVER`);
        outs[n] = { ...out, ...(w && !out.window && !/rank|row_number|lag|lead/.test(f.name) ? { window: w } : {}) };
        let ref = `$${n}`;
        if (f.name === 'sum' && this.maybeNull(a)) { const c = this.name(`${n}_count`); this.temp.push(c); outs[c] = { $sum: { $cond: [isset(x), 1, 0] }, ...(w ? { window: w } : {}) }; ref = { $cond: [{ $gt: [`$${c}`, 0] }, ref, null] }; }
        if (f.name === 'ntile') {
          // The first groups are one larger when the rows do not divide evenly.
          const parts1 = f.args[0].v ?? no('NTILE of something other than a number'), of = `$${n}_of`, small = { $floor: { $divide: [of, parts1] } }, more = { $mod: [of, parts1] };
          const first = { $multiply: [more, { $add: [small, 1] }] };
          ref = { $cond: [{ $lte: [ref, first] }, { $ceil: { $divide: [ref, { $add: [small, 1] }] } }, { $add: [more, { $ceil: { $divide: [{ $subtract: [ref, first] }, { $max: [small, 1] }] } }] }] };
        }
        this.done.set(same(e), ref);
      }
      if (Object.keys(before).length) this.put({ $set: before });
      const keys = by.map((b) => this.val(b));
      this.put({ $setWindowFields: { ...(by.length ? { partitionBy: by.length === 1 ? keys[0] : Object.fromEntries(keys.map((x, i) => [`p${i + 1}`, x])) } : {}), ...(order.length ? { sortBy } : {}), output: outs } });
    }
    if (sets.size && !this.keyed) { const old = this.val; this.val = (e) => this.done.get(same(e)) ?? old.call(this, e); }
  }
  shift(e, way, x) {
    const [, by, other] = e.fn.args;
    if (!Number.isInteger(by.v) || other.is !== 'lit') no(`${e.fn.name.toUpperCase()} with a distance or a default that is not a plain value`);
    if (!e.order.length) no(`${e.fn.name.toUpperCase()} without ORDER BY`);
    // A field that is not there would give the default, and not NULL.
    return { $shift: { output: other.v === null || !this.maybeNull(e.fn.args[0]) ? x : { $ifNull: [x, null] }, by: way * by.v, default: constant(other) } };
  }

  /** $sort, and before it whatever has to be worked out for it. */
  sort(order, value = (o) => this.val(o.e), nullable = (o) => this.maybeNull(o.e)) {
    if (!order.length) return;
    const set = {}, by = {};
    order.forEach((o) => {
      const x = value(o); const temp = (y) => { const n = this.name(`sort_${++this.n}`); this.temp.push(n); set[n] = shown(y); return n; };
      const p = plainPath(x) ?? temp(x);
      if (nullable(o) && o.nullsFirst === o.desc) by[temp(unset(`$${p}`))] = o.nullsFirst ? -1 : 1;
      by[p] = o.desc ? -1 : 1;
      if (o.e?.type === 'text') this.say.hint('MongoDB sorts capital letters before small ones.');
    });
    // One $set cannot use what it makes itself.
    const uses = Object.entries(set).filter(([, x]) => x.$lte && set[plainPath(x.$lte[0])] !== undefined);
    if (uses.length) { const first = Object.fromEntries(Object.entries(set).filter(([k]) => !uses.some(([u]) => u === k))); this.put({ $set: first }, { $set: Object.fromEntries(uses) }); } else if (Object.keys(set).length) this.put({ $set: set });
    this.put({ $sort: by });
  }
  cut({ limit, offset }) {
    if (offset) this.put({ $skip: offset });
    if (limit === 0) this.put({ $match: { $expr: { $literal: false } } }); else if (limit !== undefined) this.put({ $limit: limit });
  }

  finish(joins) {
    const { q } = this;
    if (!q.distinct) { this.sort(q.order); this.cut(q); }
    const before = this.stages.length;
    const star = q.select.filter((s) => s.star);
    let items = q.select;
    if (star.length && !(items.length === 1 && !joins.length)) {
      const open = output(q);
      if (open && (joins.length || !star.every((s) => s.star))) { const used = new Set(); items = open.map((s) => { let n = s.as; for (let i = 2; used.has(n); i++) n = `${s.as}_${i}`; used.add(n); return { ...s, as: n }; }); }
    }
    if (items.every((s) => !s.star)) {
      const id = !items.some((s) => s.as === '_id');
      const project = {};
      for (const s of items) { const x = this.val(s.e); const p = plainPath(x); project[field(s.as)] = p === s.as ? 1 : shown(x); }
      this.put({ $project: { ...(id ? { _id: 0 } : {}), ...project } });
      // A subquery in the list was looked up first.
    } else {
      if (joins.length && items.some((s) => s.star)) {
        const names = joins.map((j) => this.paths.get(j.src.id));
        const want = (id) => star.some((s) => !s.of || s.of === id);
        this.say('Fields of one name in both collections: only the last one is kept. Name the columns to keep both.');
        this.put({ $replaceWith: { $mergeObjects: [...(want(q.from.id) || !names.length ? ['$$ROOT'] : []), ...joins.filter((j) => want(j.src.id)).map((j) => `$${this.paths.get(j.src.id)}`), Object.fromEntries(items.filter((s) => !s.star).map((s) => [field(s.as), this.val(s.e)]))] } });
        this.put({ $unset: names.length === 1 ? names[0] : names });
      } else {
        const extra = items.filter((s) => !s.star);
        if (extra.length) this.put({ $set: Object.fromEntries(extra.map((s) => [field(s.as), shown(this.val(s.e))])) });
      }
      const gone = this.temp.filter((t) => !items.some((s) => s.as === t));
      if (gone.length) this.put({ $unset: gone.length === 1 ? gone[0] : gone });
    }
    this.temp = []; this.fields = output(q)?.map((s) => s.as);
    this.filled = new Set(items.filter((s) => s.e && !this.maybeNull(s.e)).map((s) => s.as));
    if (q.distinct) {
      if (q.order.some((o) => o.at === undefined)) no('DISTINCT with an ORDER BY that is not in the list');
      this.unique(items);
      this.sort(q.order, (o) => `$${items[o.at].as}`, (o) => this.maybeNull(o.e));
      if (this.temp.length) { const t = this.temp; this.cut(q); this.put({ $unset: t.length === 1 ? t[0] : t }); } else this.cut(q);
    }
    return before;
  }
  unique(items) {
    if (items.some((s) => s.star)) {
      this.put({ $unset: '_id' }, { $group: { _id: '$$ROOT' } }, { $replaceWith: '$_id' });
      this.say.hint('Two documents are the same here only if their fields are in the same order.');
      return;
    }
    this.put({ $group: { _id: Object.fromEntries(items.map((s) => [field(s.as), { $ifNull: [`$${s.as}`, null] }])) } }, { $replaceWith: '$_id' });
  }

  union() {
    const { q } = this;
    const left = new Pipeline(q.left, this.say, this.outer).build(), right = new Pipeline(q.right, this.say, this.outer).build();
    this.coll = left.coll; this.put(...left.stages);
    const names = output(q.left), other = output(q.right);
    const stages = [...right.stages];
    if (names && other && names.some((s, i) => s.as !== other[i].as)) {
      // The second list takes the names of the first.
      const last = stages.at(-1)?.$project;
      if (!last) stages.push({ $project: { _id: 0, ...Object.fromEntries(names.map((s, i) => [s.as, s.as === other[i].as ? 1 : `$${other[i].as}`])) } });
      const at = (s) => (last[s.as] === 1 ? `$${s.as}` : last[s.as]);
      if (last) stages[stages.length - 1] = { $project: { ...('_id' in last ? { _id: 0 } : {}), ...Object.fromEntries(names.map((s, i) => [s.as, names[i].as === other[i].as ? last[other[i].as] : at(other[i])])) } };
    }
    if (!right.coll) this.say.hint('$documents needs MongoDB 5.1 or newer.');
    if (q.union === 'intersect' || q.union === 'except') {
      if (!names) no(`${q.union.toUpperCase()} of SELECT *`);
      const keys = Object.fromEntries(names.map((s) => [field(s.as), { $ifNull: [`$${s.as}`, null] }]));
      this.put({ $set: { side: 1 } }, { $unionWith: { ...(right.coll ? { coll: right.coll } : {}), pipeline: [...stages, { $set: { side: 2 } }] } }, { $group: { _id: keys, sides: { $addToSet: '$side' } } }, { $match: q.union === 'intersect' ? { sides: { $size: 2 } } : { sides: [1] } }, { $replaceWith: '$_id' });
    } else this.put({ $unionWith: { ...(right.coll ? { coll: right.coll } : {}), pipeline: stages } });
    if (q.union === 'distinct') this.unique(names ?? [{ star: true }]);
    this.sort(q.order, (o) => `$${names[o.at].as}`, () => true);
    const t = this.temp; this.cut(q);
    if (t.length) this.put({ $unset: t.length === 1 ? t[0] : t });
    return this;
  }
}

/* ── the text ────────────────────────────────────────────────────────────── */

/** JSON with what fits on a line on one line. */
export function pretty(v, indent = '', width = 96) {
  const flat = JSON.stringify(v, null, 1).replace(/\n\s*/g, ' ').replace(/([{[]) ([}\]])/g, '$1$2');
  if (flat.length + indent.length <= width || !v || typeof v !== 'object') return flat;
  const deeper = `${indent}  `;
  const inner = Array.isArray(v) ? v.map((x) => deeper + pretty(x, deeper, width)) : Object.entries(v).map(([k, x]) => `${deeper}${JSON.stringify(k)}: ${pretty(x, deeper, width)}`);
  return `${Array.isArray(v) ? '[' : '{'}\n${inner.join(',\n')}\n${indent}${Array.isArray(v) ? ']' : '}'}`;
}

/** @returns {{ text: string, fields?: string[] }} the query as the app's MongoDB editor takes it */
export function toMongo(q, say) {
  // COUNT(*) alone has a call of its own, which also says 0.
  if (q.select?.length === 1 && q.grouped && !q.group.length && !q.having && !q.joins.length && q.from?.table && q.select[0].as === 'count' && q.select[0].e.is === 'agg' && !q.select[0].e.a && !q.select[0].e.filter && !q.limit && !q.offset && !some(q.where, (e) => e.query)) {
    const p = new Pipeline(q, say, null); p.base(q.from);
    const f = q.where ? p.filter(q.where) : {};
    return { text: call(p.coll, 'countDocuments', f), fields: ['count'] };
  }
  const p = new Pipeline(q, say, null).build();
  return { text: call(p.coll, 'aggregate', p.stages), fields: p.fields ?? output(q)?.map((s) => s.as) };
}
const call = (coll, op, arg) => (!coll ? `db.${op}(${pretty(arg)})` : /^[\w-]+$/.test(coll) ? `db.${coll}.${op}(${pretty(arg)})` : pretty(op === 'aggregate' ? { aggregate: coll, pipeline: arg } : { [op]: coll, filter: arg }));
