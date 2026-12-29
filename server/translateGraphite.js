/** Graphite's targets and SQL. A metric is a table with a time and a value, named by its whole path; there are no labels. */
import { No } from './translatePlain.js';
import { samples } from './translateSamples.js';
import { ident } from './translateFromMongo.js';

const no = (what) => { throw new No(what); };
const UNIT = { s: 1, sec: 1, second: 1, min: 60, minute: 60, h: 3600, hour: 3600, d: 86400, day: 86400, w: 604800, week: 604800 };
const span = (s) => { const [u, n] = [['d', 86400], ['h', 3600], ['min', 60], ['s', 1]].find(([, x]) => s % x === 0); return `${s / n}${u}`; };
const AS = { avg: 'avg', sum: 'sum', min: 'min', max: 'max', count: 'count', stddev_pop: 'stddev' };

export function toGraphite(q, say) {
  const s = samples(q, say, 'Graphite');
  if (s.by.length || s.where.length || s.out.some((c) => c.is === 'label')) no('columns besides the time and the value: a Graphite metric has none. Its whole path is the name of the table');
  if (!/^[\w.:-]+$/.test(s.metric)) no(`the name ${s.metric}`);
  if (s.having.length) no('HAVING');
  if (!s.lo) say('Graphite always needs a time range. The last 24 hours were taken: write the range you need.');
  const lo = s.lo ?? { ago: 864e5 }, sec = (m) => (m.at === undefined ? (m.ago ? `-${span(Math.round(m.ago / 1000))}` : 'now') : Math.floor(m.at / 1000));
  const range = lo.at === undefined ? Math.round((lo.ago - (s.hi?.ago ?? 0)) / 1000) : s.hi ? Math.round((s.hi.at - lo.at) / 1000) : undefined;
  if (s.grouped && !s.step && !range) no('a fixed start without an end: add the end of the time range');
  const put = (e) => {
    if (e.is === 'value') return s.grouped ? no('single samples beside a total') : s.metric;
    if (e.is === 'agg') return `summarize(${s.metric},"${span(s.step ?? range)}","${AS[e.name] ?? no(`${e.name.toUpperCase()} of a metric`)}"${s.step ? '' : ',true'})`;
    if (e.is === 'fn') return `${{ abs: 'absolute', sqrt: 'squareRoot' }[e.name] ?? no(`the function ${e.name.toUpperCase()}`)}(${put(e.args[0])})`;
    if (e.is !== 'bin') return no('this value');
    const [a, b] = [e.a, e.b], n = b.is === 'lit' ? b.v : a.is === 'lit' && /[+*]/.test(e.op) ? a.v : undefined, x = b.is === 'lit' ? a : b;
    if (n !== undefined && x.is !== 'lit') return e.op === '*' ? `scale(${put(x)},${n})` : e.op === '/' && n ? `scale(${put(x)},${1 / n})` : e.op === '+' ? `offset(${put(x)},${n})` : e.op === '-' ? `offset(${put(x)},${-n})` : no(e.op);
    if (a.is === 'lit' || b.is === 'lit') no('this arithmetic');
    return `${{ '/': 'divideSeries', '-': 'diffSeries', '+': 'sumSeries' }[e.op] ?? no(e.op)}(${put(a)},${put(b)})`;
  };
  if (s.last && !s.single) no('the newest sample only');
  if (s.single) say('Graphite gives all points of the time range. The last one that is not empty is the newest.');
  if (s.limit !== undefined) say('Graphite has no LIMIT, so all of the time range is shown. Shorten the range for fewer.');
  if (s.order.some((o) => o.on !== 'time' || o.desc)) say.hint('Graphite gives the oldest sample first. Sort the result.');
  if (s.step) say.hint('In SQL the time range can cut off a part of the first and the last bucket. Graphite does too, but its samples are as coarse as its storage keeps them.');
  const text = `target=${put(s.value ?? { is: 'value' }).replace(/[%&+]/g, encodeURIComponent)}&from=${sec(lo)}${s.hi && sec(s.hi) !== 'now' ? `&until=${sec(s.hi)}` : ''}`;
  return { text, ...(s.every ? {} : { fields: s.out.map((c) => c.is) }) };
}

/** What a target's functions only change on the picture. */
const LOOKS = /^(alias\w*|color|dashed|lineWidth|secondYAxis|cactiStyle|legendValue|stacked|alpha|sortBy\w*)$/;
const COMBINE = { sumSeries: 'SUM', sum: 'SUM', averageSeries: 'AVG', avg: 'AVG', minSeries: 'MIN', min: 'MIN', maxSeries: 'MAX', max: 'MAX', countSeries: 'COUNT' };
const TOTAL = { avg: 'AVG(value)', average: 'AVG(value)', sum: 'SUM(value)', total: 'SUM(value)', min: 'MIN(value)', max: 'MAX(value)', count: 'COUNT(value)', stddev: 'STDDEV_POP(value)' };

export function fromGraphite(text, _given, say) {
  const src = String(text).trim().replace(/;$/, ''), params = /(^|&)target=/.test(src) ? new URLSearchParams(src) : new URLSearchParams(src.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => ['target', l]));
  const targets = params.getAll('target');
  if (targets.length !== 1) no('several targets at once. Translate them one by one');
  const time = (v, start) => {
    const r = /^(?:now)?-(\d+)\s*([a-z]+?)s?$/i.exec(v), fixed = /^(\d\d):(\d\d)_(\d{4})(\d\d)(\d\d)$/.exec(v);
    if (r) return `now() - INTERVAL '${r[1]} ${Object.entries({ second: 1, minute: 60, hour: 3600, day: 86400, week: 604800 }).find(([, n]) => n === (UNIT[r[2].toLowerCase()] ?? no(`the time ${v}`)))[0]}${r[1] === '1' ? '' : 's'}'`;
    if (/^now$/i.test(v)) return start ? 'now()' : undefined;
    const at = /^\d{9,10}$/.test(v) ? Number(v) * 1000 : fixed ? Date.UTC(fixed[3], fixed[4] - 1, fixed[5], fixed[1], fixed[2]) : /^\d{8}$/.test(v) ? Date.UTC(v.slice(0, 4), v.slice(4, 6) - 1, v.slice(6)) : no(`the time ${v}`);
    return `TIMESTAMP '${new Date(at).toISOString().slice(0, 19).replace('T', ' ')}'`;
  };
  const until = params.has('until') ? time(params.get('until')) : undefined, where = [`time > ${time(params.get('from') ?? '-24h', true)}`, ...(until ? [`time <= ${until}`] : [])].join(' AND ');

  let i = 0; const t = targets[0];
  const gap = () => { while (/\s/.test(t[i])) i++; };
  function read() {
    gap();
    if (t[i] === '"' || t[i] === "'") { const end = t.indexOf(t[i], i + 1); if (end < 0) no('a quote that is not closed'); const v = t.slice(i + 1, end); i = end + 1; gap(); return { text: v }; }
    const word = /^(?:[^\s(),"'{}]|\{[^}]*\})+/.exec(t.slice(i))?.[0] ?? no(`this at character ${i + 1}: ${t.slice(i, i + 20)}`);
    i += word.length; gap();
    if (t[i] !== '(') return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(word) ? { n: Number(word) } : /^(true|false)$/i.test(word) ? { on: /true/i.test(word) } : { metric: word };
    i++; const args = [];
    for (gap(); t[i] !== ')'; gap()) { args.push(read()); if (t[i] === ',') i++; else if (t[i] !== ')') no('a bracket that is not closed'); }
    i++; gap(); return { fn: word, args };
  }
  const tree = read(); if (i < t.length) no(`this at character ${i + 1}: ${t.slice(i, i + 20)}`);

  /* One series: { from, where, time, value, group } */
  const render = (s) => `SELECT ${s.time === 'time' ? 'time' : `${s.time} AS time`}, ${s.value === 'value' ? 'value' : `${s.value} AS value`} FROM ${s.from}${s.where ? ` WHERE ${s.where}` : ''}${s.group ? ` GROUP BY ${s.time}` : ''}`;
  const wrap = (s, as = 's') => ({ from: `(${render(s)}) AS ${as}`, time: 'time', value: 'value' });
  const plain = (s) => (s.value === 'value' && !s.group ? s : wrap(s));
  const change = (s, f) => ({ ...s, value: f(/^[\w.]+$|^\w+\([^()]*\)$/.test(s.value) ? s.value : `(${s.value})`) });
  const num = (a) => (a && 'n' in a ? a.n : no('a number that is not written out'));
  function at(e) {
    if (e.metric) { if (/[*?[{]/.test(e.metric)) no(`${e.metric}, which can be several metrics: their names are not known here`); return { from: ident(e.metric), where, time: 'time', value: 'value' }; }
    if (!e.fn) no('a target that is not a metric');
    const { fn, args } = e, x = () => at(args[0] ?? no(`${fn}() of nothing`));
    if (LOOKS.test(fn)) return x();
    const MATH = { scale: () => (v) => `${v} * ${num(args[1])}`, offset: () => (v) => `${v} ${num(args[1]) < 0 ? '-' : '+'} ${Math.abs(num(args[1]))}`, absolute: () => (v) => `ABS(${v})`, squareRoot: () => (v) => `SQRT(${v})`, invert: () => (v) => `1 / NULLIF(${v}, 0)`, pow: () => (v) => `POWER(${v}, ${num(args[1])})` }[fn];
    if (MATH) return change(x(), MATH());
    if (fn === 'summarize') {
      if (args[3]?.on) no('summarize() that starts at the time range');
      const m = /^(\d+)\s*([a-z]+?)s?$/i.exec(args[1]?.text ?? '') ?? no('summarize() with this interval'), size = m[1] * (UNIT[m[2].toLowerCase()] ?? no(`summarize() by ${m[2]}`));
      if (864e5 % (size * 1000)) no('summarize() by more than a day');
      const [u, n] = [['day', 86400], ['hour', 3600], ['minute', 60], ['second', 1]].find(([, k]) => size % k === 0), how = args[2]?.text ?? 'sum';
      return { ...plain(x()), time: size === n ? `date_trunc('${u}', time)` : `date_bin('${size / n} ${u}s', time, TIMESTAMP '2000-01-01')`, value: TOTAL[how] ?? no(`summarize() with ${how}`), group: true };
    }
    if (COMBINE[fn]) { const l = args.map(at); return l.length === 1 ? l[0] : { from: `(${l.map(render).join(' UNION ALL ')}) AS s`, time: 'time', value: `${COMBINE[fn]}(value)`, group: true }; }
    if (/^(diffSeries|divideSeries)$/.test(fn) && args.length === 2) { const [a, b] = args.map(at); return { from: `(${render(a)}) AS a JOIN (${render(b)}) AS b ON a.time = b.time`, time: 'a.time', value: fn === 'diffSeries' ? 'a.value - b.value' : 'a.value / NULLIF(b.value, 0)', joined: true }; }
    if (/^(derivative|nonNegativeDerivative|perSecond)$/.test(fn)) {
      const s = wrap({ ...plain(x()), value: 'value, LAG(value) OVER (ORDER BY time) AS before, LAG(time) OVER (ORDER BY time) AS since' });
      s.from = s.from.replace(' AS since AS value', ' AS since');
      return { ...s, where: fn === 'derivative' ? 'before IS NOT NULL' : 'value >= before', value: fn === 'perSecond' ? '(value - before) / EXTRACT(EPOCH FROM time - since)' : 'value - before' };
    }
    const keep = { removeAboveValue: '<=', removeBelowValue: '>=' }[fn];
    if (keep) { const s = plain(x()); return { ...s, where: [s.where, `value ${keep} ${num(args[1])}`].filter(Boolean).join(' AND ') }; }
    return no(`${fn}()`);
  }
  say.hint('Each metric is read as a table with the columns time (in UTC) and value.');
  return render(at(tree));
}
