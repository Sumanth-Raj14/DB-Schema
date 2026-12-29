/**
 * A plain query (translatePlain.js) over samples: rows of a time, labels and one
 * value, as Prometheus, Graphite and OpenTSDB keep them.
 *
 *   { metric, labels: Map name → always filled, or undefined when not known,
 *     where: [{ label, op: '=' | '!=' | '=~' | '!~', v }],        a regular expression stands for the whole text
 *     lo, hi: { ago } | { at } in milliseconds or undefined,      after lo, up to and with hi
 *     step: seconds, by: [label], last: the newest sample of each series only,
 *     out: [{ as, is: 'time' | 'label' | 'value', label }],
 *     value: tree of { is: 'agg', name, q } | { is: 'value' } | { is: 'lit' } | { is: 'bin' }, having: [cmp], order: [{ on, label, desc }], limit }
 */
import { No, each, isDay, isNumber, parts, same, some } from './translatePlain.js';

const no = (what) => { throw new No(what); };
const FIXED = { second: 1, minute: 60, hour: 3600, day: 86400 };
export const escaped = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What LIKE finds, as a regular expression for the whole text. */
const likeAsRegex = (e) => {
  let out = '';
  for (let i = 0; i < e.pattern.length; i++) { const c = e.pattern[i]; out += c === e.escape && i + 1 < e.pattern.length ? escaped(e.pattern[++i]) : c === '%' ? '.*' : c === '_' ? '.' : escaped(c); }
  return `${e.any ? '(?i)' : ''}${out}`;
};

/** A moment: so long ago, or fixed. */
function moment(e) {
  if (e.is === 'fn' && e.name === 'now') return { ago: 0 };
  if (e.is === 'lit' && typeof e.v === 'string') { const at = Date.parse(`${e.v.replace(' ', 'T')}${/T|:/.test(e.v) ? (/(Z|[+-]\d\d(:?\d\d)?)$/.test(e.v) ? '' : 'Z') : 'T00:00:00Z'}`); if (!Number.isNaN(at)) return { at }; }
  if (e.is === 'cast') return moment(e.a);
  if (e.is === 'shift' && e.parts.every(([n, u]) => typeof n === 'number' && FIXED[u])) {
    const m = moment(e.a), ms = e.parts.reduce((s, [n, u]) => s + n * FIXED[u] * 1000, 0);
    return m.at === undefined ? { ago: m.ago - ms } : { at: m.at + ms };
  }
  return no('a time that is not a fixed one or so long before now');
}

export function samples(q, say, engine) {
  if (q.union) no('UNION');
  // The first of the numbered rows, and what else is asked of them.
  const conds = q.from?.query ? parts(q.where) : [], one = conds.find((e) => e.is === 'cmp' && e.op === '=' && e.b.v === 1 && q.from.query.select.some((c) => c.as === e.a.name && c.e?.is === 'win'));
  const newest = one && q.from.query.select.find((c) => c.as === one.a.name).e;
  if (newest?.fn.name === 'row_number' && !q.grouped && !q.joins.length) return latest(q, newest, conds.filter((e) => e !== one), say, engine);
  if (q.joins.length) no('JOIN');
  if (!q.from?.table) no(q.from ? 'a query in FROM' : 'a query without a table');
  if (q.offset) no('OFFSET');
  const cols = q.from.cols, time = cols && [...cols].filter(([, t]) => isDay(t)).map(([n]) => n);
  const isTime = (e) => e.is === 'col' && (time?.length ? e.name === (time.includes('time') ? 'time' : time[0]) : isDay(e.type) || /^(time|ts|timestamp|datetime)$|(_time|_at|_ts)$/i.test(e.name));
  let holds;   // the column with the value
  const isValue = (e) => {
    if (e.is !== 'col' || isTime(e) || e.type === 'text') return false;
    if (holds === undefined) holds = cols?.has('value') || e.name === 'value' ? 'value' : e.name;
    return e.name === holds;
  };
  const label = (e, what) => (e.is === 'col' && !isTime(e) && e.name !== holds ? e.name : no(what));
  const s = { where: [], by: [], out: [], having: [], order: [], limit: q.limit, last: false };

  /* The value first: it says which column is the value and not a label. */
  const value = (e) => {
    if (e.is === 'agg') {
      if (e.order?.length) no(`${e.name.toUpperCase()} with ORDER BY`);
      if (e.filter) no('FILTER');
      if (e.name === 'count' && !e.a) return { is: 'agg', name: 'count' };
      if (e.distinct) return e.name === 'count' && !isTime(e.a) && !isNumber(e.a.type) && e.a.is === 'col' ? { is: 'agg', name: 'distinct', label: e.a.name } : no(`${e.name.toUpperCase()}(DISTINCT …)`);
      return isValue(e.a) ? { is: 'agg', name: e.name, q: e.at } : no(`${e.name.toUpperCase()} of something other than the value of the metric`);
    }
    if (isValue(e)) return { is: 'value' };
    if (e.is === 'lit' && typeof e.v === 'number') return e;
    if (e.is === 'bin') return { is: 'bin', op: e.op, type: e.type, a: value(e.a), b: value(e.b) };
    if (e.is === 'cast' && isNumber(e.type)) return value(e.a);
    if (e.is === 'fn' && /^(abs|ceil|floor|round|sqrt|exp|ln)$/.test(e.name)) return { is: 'fn', name: e.name, args: e.args.map(value) };
    return no(e.is === 'fn' ? `the function ${e.name.toUpperCase()}` : `this value (${e.is.toUpperCase()})`);
  };
  const all = q.select.flatMap((c) => (!c.star ? [c] : cols ? [...cols].map(([name, type]) => ({ e: { is: 'col', name, type, of: q.from.id }, as: name })) : [{ e: { is: 'col', name: 'time', type: 'timestamp' }, as: 'time' }, { every: true }]));
  const shown = all.filter((c) => c.e && !isTime(c.e) && c.e.is !== 'trunc' && c.e.name !== 'date_bin');
  const isNumeric = (e) => e.is === 'agg' || e.type === 'number' || (e.is !== 'col' && isNumber(e.type)) || (e.is === 'col' && (e.name === 'value' || (e.type === 'int' && !q.group.some((g) => same(g) === same(e)))));
  const numbers = shown.filter((c) => isNumeric(c.e));
  if (numbers.length > 1) no(`${numbers.length} values in one row: ${engine} gives one value for each time and label. Translate them one by one`);
  if (numbers.length) s.value = value(numbers[0].e);
  each(q.where, (e) => { if (isNumeric(e) && e.is === 'col') isValue(e); });

  /* The time buckets and the labels. */
  const bucket = (e) => (e.is === 'trunc' && isTime(e.a) ? FIXED[e.unit] ?? no(`DATE_TRUNC by ${e.unit}: ${engine} has no calendar`) : e.is === 'fn' && e.name === 'date_bin' && isTime(e.args[1]) ? binned(e.args) : undefined);
  const binned = ([step, , from]) => {
    const [n, u] = step.v.split(' '), size = Number(n) * FIXED[u.replace(/s$/, '')];
    return Date.parse(`${from.v.replace(' ', 'T')}Z`) / 1000 % size ? no('DATE_BIN with this start') : size;
  };
  for (const g of q.group) { const size = bucket(g); if (size) { if (s.step) no('two time buckets'); s.step = size; } else s.by.push(label(g, 'GROUP BY something other than time buckets and labels')); }
  const grouped = q.grouped || q.group.length > 0;
  for (const c of all) {
    if (c.every) { s.every = true; continue; }
    if (isTime(c.e)) { if (grouped) no('the time beside a total'); s.out.push({ as: c.as, is: 'time' }); } else if (bucket(c.e)) s.out.push({ as: c.as, is: 'time' });
    else if (c === numbers[0]) s.out.push({ as: c.as, is: 'value' });
    else s.out.push({ as: c.as, is: 'label', label: label(c.e, `this column (${c.as})`) });
  }
  if (q.distinct) { if (s.out.some((c) => c.is !== 'label')) no('DISTINCT with the time or the value'); s.by = s.out.map((c) => c.label); }
  s.grouped = grouped || q.distinct;

  /* The conditions. */
  const matcher = (e) => {
    const on = e.a && e.a.is === 'col' ? e.a.name : undefined, text = (v) => String(v);
    if (e.is === 'cmp' && on && e.b.is === 'lit' && (e.op === '=' || e.op === '<>')) return [{ label: on, op: e.op === '=' ? '=' : '!=', v: text(e.b.v) }];
    if (e.is === 'in' && on && e.list?.every((x) => x.is === 'lit' && x.v !== null)) return [e.list.length === 1 ? { label: on, op: e.not ? '!=' : '=', v: text(e.list[0].v) } : { label: on, op: e.not ? '!~' : '=~', v: e.list.map((x) => escaped(x.v)).join('|') }];
    if (e.is === 'like' && on && typeof e.pattern === 'string') return [{ label: on, op: e.not ? '!~' : '=~', v: likeAsRegex(e) }];
    if (e.is === 'regex' && on && typeof e.pattern === 'string') return [{ label: on, op: e.not ? '!~' : '=~', v: `${e.any ? '(?i)' : ''}${/^\^/.test(e.pattern) ? '' : '.*'}(?:${e.pattern.replace(/^\^|\$$/g, '')})${/(^|[^\\])\$$/.test(e.pattern) ? '' : '.*'}` }];
    if (e.is === 'null' && on) return [{ label: on, op: e.not ? '!=' : '=', v: '' }];
    if (e.is === 'not') return matcher(e.a.is === 'cmp' ? { ...e.a, op: { '=': '<>', '<>': '=' }[e.a.op] ?? no('NOT of this condition') } : /^(in|like|regex|null)$/.test(e.a.is) ? { ...e.a, not: !e.a.not } : no('NOT of this condition'));
    if (e.is === 'or') {
      const list = e.list.map((x) => matcher(x)[0]);
      if (new Set(list.map((m) => m.label)).size === 1 && list.every((m) => m.v !== '' && /^=/.test(m.op))) return [{ label: list[0].label, op: '=~', v: list.map((m) => (m.op === '=' ? escaped(m.v) : m.v)).join('|') }];
      return no('OR between different columns');
    }
    return no(e.is === 'cmp' && on ? `${e.op} on a label, which is text in ${engine}` : 'this condition in WHERE');
  };
  const bound = (op, m) => { const ms = op === '>' || op === '<=' ? 0 : -1; return m.at === undefined ? m : { at: m.at + ms }; };
  const tighter = (a, b, more) => (!a ? b : (a.at === undefined) !== (b.at === undefined) ? no('a fixed time and one before now together') : (a.at === undefined ? b.ago < a.ago : b.at > a.at) === more ? b : a);
  for (const e of parts(q.where)) {
    if (!some(e, (x) => x.is === 'col' && isTime(x))) {
      if (some(e, (x) => x.is === 'col' && x.name === holds)) no(`a condition on the value in WHERE: ${engine} can only drop whole results`);
      for (const m of matcher(e)) {
        s.where.push(m);
        // In SQL, a condition is never true for a row without the label.
        if (/^!/.test(m.op) && m.v !== '' && !q.from.filled.has(m.label)) s.where.push({ label: m.label, op: '!=', v: '' });
      }
      continue;
    }
    if (e.is !== 'cmp' || e.op === '<>') no('this condition on the time');
    const turned = isTime(e.b), op = turned ? { '<': '>', '>': '<', '<=': '>=', '>=': '<=', '=': '=' }[e.op] : e.op, other = turned ? e.a : e.b;
    if (!isTime(turned ? e.b : e.a) || op === '=') no('this condition on the time');
    if (/^>/.test(op)) s.lo = tighter(s.lo, bound(op, moment(other)), true); else s.hi = tighter(s.hi, bound(op, moment(other)), false);
  }
  if (s.lo && s.hi && (s.lo.at === undefined) !== (s.hi.at === undefined)) no('a fixed time and one before now together');

  /* HAVING, ORDER BY and what is left. */
  const isResult = (e) => s.value && some(e, (x) => x.is === 'agg' || (x.is === 'col' && x.name === holds));
  for (const e of parts(q.having)) s.having.push(e.is === 'cmp' && isResult(e.a) ? { op: e.op, a: value(e.a), b: value(e.b) } : no('this condition in HAVING'));
  for (const o of q.order) {
    const c = o.at === undefined ? undefined : s.out[o.at];
    s.order.push({ desc: o.desc, ...(c?.is === 'time' || (o.e && (isTime(o.e) || bucket(o.e))) ? { on: 'time' } : c?.is === 'label' || (o.e?.is === 'col' && o.e.name !== holds) ? { on: 'label', label: c?.label ?? o.e.name }
      : c?.is === 'value' || same(value(o.e)) === same(s.value) ? { on: 'value' } : no('ORDER BY something that is not in the result')) });
  }
  // The newest row of all is the newest sample.
  if (!s.grouped && s.limit === 1 && s.order.length === 1 && s.order[0].on === 'time' && s.order[0].desc && s.value) { s.last = true; s.limit = undefined; s.order = []; s.single = true; }
  s.metric = q.from.table;
  if (holds && holds !== 'value') { s.metric = `${s.metric}_${holds}`; say(`${engine} keeps one value per metric. ${holds} of ${q.from.table} is called ${s.metric} here: write the name of your metric.`); }
  if (cols) s.labels = [...cols.keys()].filter((n) => !isTime({ is: 'col', name: n, type: cols.get(n) }) && n !== holds && n !== 'value' && !(holds !== 'value' && isNumber(cols.get(n))));
  if (s.single && !s.labels?.every((l) => s.where.some((m) => m.label === l && m.op === '='))) say(`${engine} gives the newest value of every series that fits, not of all of them together. Name every label if you need one.`);
  return s;
}

/** DISTINCT ON (labels) … ORDER BY time DESC: the newest sample of each. */
function latest(q, win, rest, say, engine) {
  const inner = q.from.query, [first] = win.order.filter((o) => !win.by.some((b) => same(b) === same(o.e)));
  const s = samples({ ...inner, select: inner.select.filter((c) => c.e !== win && !c.hidden), order: [] }, say, engine);
  if (!first || !isDay(first.e.type) || !first.desc || win.by.some((b) => b.is !== 'col')) no('the first row of each group, except the newest');
  const more = s.labels?.filter((l) => !win.by.some((b) => b.name === l) && !s.where.some((m) => m.label === l && m.op === '='));
  if (more?.length) say(`${engine} has a newest value for each set of labels: where one ${win.by.map((b) => b.name).join(', ')} has several of ${more.join(', ')}, it shows them all.`);
  const at = (c) => s.out.find((o) => o.as === c.e.name) ?? no('this column');
  for (const e of rest) { if (e.is !== 'cmp' || e.b.is !== 'lit' || typeof e.b.v !== 'number' || at({ e: e.a }).is !== 'value') no('this condition on the newest rows'); s.having.push({ op: e.op, a: { is: 'value' }, b: e.b }); }
  return { ...s, last: true, limit: q.limit, out: q.select.map((c) => ({ ...at(c), as: c.as })), order: q.order.filter((o) => o.at !== undefined || !isDay(o.e.type)).map((o) => ({ desc: o.desc, on: at(o).is, label: at(o).label })) };
}
