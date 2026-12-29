/**
 * SQL as PromQL, for the app's Prometheus editor, which asks for the value now.
 *
 * What SQL adds up over rows is first added up over each series and then over
 * the series, so that a total or an average is that of the samples. Time buckets
 * are a subquery whose steps start where date_trunc starts them.
 */
import { No, same } from './translatePlain.js';
import { samples } from './translateSamples.js';

const no = (what) => { throw new No(what); };
const text = (v) => JSON.stringify(String(v));
/** 5400000 → 1h30m */
export const span = (ms) => { let left = Math.abs(ms), out = ''; for (const [u, n] of [['d', 864e5], ['h', 36e5], ['m', 6e4], ['s', 1e3], ['ms', 1]]) { const k = Math.floor(left / n); if (k) out += `${k}${u}`; left -= k * n; } return `${ms < 0 ? '-' : ''}${out || '0s'}`; };
const COMBINE = { sum: ['sum', 'sum_over_time'], count: ['sum', 'count_over_time'], min: ['min', 'min_over_time'], max: ['max', 'max_over_time'] };
const ALONE = { avg: 'avg_over_time', stddev_pop: 'stddev_over_time', var_pop: 'stdvar_over_time' };
const LEVEL = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2 };

export function toProm(q, say, type) {
  const s = samples(q, say, 'PromQL');
  if (!s.lo) { s.lo = { ago: 36e5 }; if (s.hi) no('a time range without a start'); say('PromQL always needs a time range. The last hour was taken: write the range you need.'); }
  const hi = s.hi ?? (s.lo.at === undefined ? { ago: 0 } : { at: undefined });
  if (s.lo.at !== undefined && hi.at === undefined) no('a fixed start without an end: add the end of the time range');
  const range = s.lo.at === undefined ? s.lo.ago - hi.ago : hi.at - s.lo.at;
  if (range <= 0) no('a time range that ends before it starts');
  const until = hi.at !== undefined ? ` @ ${hi.at / 1000}` : hi.ago ? ` offset ${span(hi.ago)}` : '';
  const labels = [...s.where].map((m) => `${/^[a-zA-Z_]\w*$/.test(m.label) ? m.label : text(m.label)}${m.op}${text(m.v)}`), plain = /^[a-zA-Z_:][\w:]*$/.test(s.metric);
  const metric = `${plain ? s.metric : ''}${labels.length || !plain ? `{${[...(plain ? [] : [`__name__=${text(s.metric)}`]), ...labels].join(', ')}}` : ''}`;
  // A step holds what comes after it: [12:00, 13:00) as in SQL, not (11:00, 12:00].
  const held = s.step ? `${metric}[${span(s.step * 1000)}] offset ${span(1 - s.step * 1000)}` : `${metric}[${span(range)}]${until}`;
  const by = s.by.length ? ` by (${s.by.join(', ')}) ` : '', alone = s.labels && s.labels.every((l) => s.by.includes(l) || s.where.some((m) => m.label === l && m.op === '='));

  const total = (e) => {
    if (e.name === 'distinct') return `count${by || ' '}(group by (${[...s.by, e.label].join(', ')}) (count_over_time(${held})))`.replace('count (', 'count(');
    if (COMBINE[e.name]) { const [outer, inner] = COMBINE[e.name]; return `${outer}${by}(${inner}(${held}))`; }
    if (e.name === 'avg' && !alone) return `${total({ name: 'sum' })} / ${total({ name: 'count' })}`;
    if (!alone) {
      if (!s.labels) no(`${e.name.toUpperCase()} over several series`);
      say(`PromQL works out ${e.name.toUpperCase()} for each series. Where a group has several (${s.labels.filter((l) => !s.by.includes(l)).join(', ')}), the highest of them is shown, not that of all samples together.`);
    }
    // Every series is a group of its own; a label that is only in WHERE goes.
    const wrap = (x) => (s.labels.length === s.by.length ? x : `max${by || ' '}(${x})`.replace('max (', 'max('));
    if (ALONE[e.name]) return wrap(`${ALONE[e.name]}(${held})`);
    if (/^(percentile_cont|median)$/.test(e.name)) return wrap(`quantile_over_time(${e.q ?? 0.5}, ${held})`);
    return no(`${e.name.toUpperCase()} of a metric`);
  };
  const FN = { ln: 'ln', log10: 'log10', abs: 'abs', ceil: 'ceil', floor: 'floor', sqrt: 'sqrt', exp: 'exp' };
  const put = (e, level = 0) => {
    if (e.is === 'agg') { const t = total(e); return level && / \/ /.test(t) && e.name === 'avg' && !alone ? `(${t})` : t; }
    if (e.is === 'value') return s.last ? `last_over_time(${held})` : no('arithmetic with single samples');
    if (e.is === 'lit') return String(e.v);
    if (e.is === 'fn') return e.name === 'round' ? `round(${put(e.args[0])}${e.args[1] ? `, ${10 ** -(e.args[1].v ?? no('ROUND to a number of places that is not fixed'))}` : ''})` : `${FN[e.name]}(${put(e.args[0])})`;
    if (e.op === '/' && e.type === 'int') say('Dividing two whole numbers drops the fraction in SQL. PromQL keeps it.');
    const out = `${put(e.a, LEVEL[e.op])} ${e.op} ${put(e.b, LEVEL[e.op] + 1)}`;
    return LEVEL[e.op] < level ? `(${out})` : out;
  };

  let made;
  if (type === 'victoriametrics' && hi.at !== undefined && (s.step || (!s.grouped && !s.last))) no('fixed dates for samples or time buckets, because VictoriaMetrics leaves them out and shows the last hours. Use a time range up to now, such as time > now() - interval \'1 day\'');
  if (!s.grouped && !s.last) {
    if (s.value && s.value.is !== 'value') no('arithmetic with single samples');
    if (s.limit !== undefined || s.having.length) { if (s.limit !== undefined) say('PromQL has no LIMIT for samples, so all of the time range is shown. Shorten the range for fewer.'); }
    if (s.order.length && !(s.order.length === 1 && s.order[0].on === 'time' && !s.order[0].desc && s.labels && !s.labels.length)) say.hint('PromQL gives the samples series by series, oldest first. Sort them in the result.');
    made = held;
  } else {
    made = s.value ? put(s.value) : `group${by || ' '}(${s.last ? 'last' : 'count'}_over_time(${held}))`.replace('group (', 'group(');
    for (const h of s.having) made = same(h.a) === same(s.value) ? `${/ [-+*/%] /.test(made) && /^[^(]* [-+*/%] /.test(made) ? `(${made})` : made} ${{ '=': '==', '<>': '!=' }[h.op] ?? h.op} ${put(h.b)}` : `(${made}) and (${put(h.a)} ${{ '=': '==', '<>': '!=' }[h.op] ?? h.op} ${put(h.b)})`;
    const [first, ...more] = s.order;
    if (s.step) {
      if (s.limit !== undefined) no('LIMIT with time buckets');
      if (hi.at !== undefined && (hi.at + 1) % (s.step * 1000)) say('The end of the time range is inside a bucket. PromQL fills that bucket to its end.');
      if (s.lo.ago !== undefined || (s.lo.at + 1) % (s.step * 1000)) say.hint('In SQL the time range cuts off a part of the first bucket. Here that bucket is left out.');
      if (first && (s.by.length || first.on !== 'time' || first.desc)) say.hint('PromQL gives the result series by series, oldest first. Sort it in the result.');
      made = `${/^\w+( by \([^)]*\) )?\((?:[^()]|\([^()]*\))*\)$/.test(made) ? made : `(${made})`}[${span(range)}:${span(s.step * 1000)}]${until}`;
    } else if (s.limit !== undefined) {
      if (first?.on !== 'value' || more.length > 1) no('LIMIT without ORDER BY the value first');
      made = `${first.desc ? 'topk' : 'bottomk'}(${s.limit}, ${made})`;
      if (more.length) say.hint('Of equal values, PromQL takes and shows any one first.');
    } else if (first?.on === 'value') { made = `sort${first.desc ? '_desc' : ''}(${made})`; if (more.length) say.hint('PromQL sorts by the value only. Equal values come in any order.'); }
    else if (first) say.hint('PromQL does not sort by labels. Sort the result.');
    if (s.grouped && !s.by.length && !s.step) say.hint('Without any samples PromQL gives no row here, and SQL gives one.');
    if (s.last && s.out.some((c) => c.is === 'time')) say('The time in the result is the time of the query, not that of the sample.');
  }
  return { text: made, ...(s.every ? {} : { fields: s.out.map((c) => (c.is === 'label' ? ({ time: 'label_time', value: 'label_value' }[c.label] ?? c.label) : c.is)) }) };
}
