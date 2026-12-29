/** OpenTSDB's metric queries and SQL. A metric is a table with the columns time, its tags and value. */
import { No } from './translatePlain.js';
import { samples } from './translateSamples.js';
import { ident } from './translateFromMongo.js';

const no = (what) => { throw new No(what); };
const quote = (s) => `'${String(s).replaceAll("'", "''")}'`;
const UNIT = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
const span = (s) => { const [u, n] = [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]].find(([, x]) => s % x === 0) ?? ['ms', 0.001]; return `${s / n}${u}`; };
// zimsum, mimmin and mimmax add up what is there; sum, min and max also make up the samples between two others.
const COMBINE = { sum: ['zimsum', 'sum'], count: ['zimsum', 'count'], min: ['mimmin', 'min'], max: ['mimmax', 'max'], avg: ['avg', 'avg'] };

export function toTsdb(q, say) {
  const s = samples(q, say, 'OpenTSDB');
  if (!/^[\w./-]+$/.test(s.metric)) no(`the name ${s.metric}`);
  if (s.having.length) no('HAVING');
  if (!s.lo) say('OpenTSDB always needs a time range. The last hour was taken: write the range you need.');
  const lo = s.lo ?? { ago: 36e5 }, moment = (m, more) => (m.at === undefined ? `${span(m.ago / 1000)}-ago` : m.at + more);
  const alone = s.labels && s.labels.every((l) => s.by.includes(l) || s.where.some((m) => m.label === l && m.op === '='));
  let how = 'none';
  if (s.grouped || s.last) {
    if (s.value?.is !== (s.last ? 'value' : 'agg')) no(s.value ? 'arithmetic with totals' : 'the names of the tags without a total');
    const [outer, inner] = s.last ? ['none', 'last'] : COMBINE[s.value.name] ?? no(`${s.value.name.toUpperCase()} of a metric`);
    if (s.value.name === 'avg' && !alone) say('OpenTSDB takes the average of the averages of the series. It is the same when all of them have as many samples.');
    how = `${alone || s.last ? 'none' : outer}:${s.step ? span(s.step) : '0all'}-${inner}`;
  } else if (s.value && s.value.is !== 'value') no('arithmetic with single samples');
  const test = (m) => (m.op === '=' ? (m.v === '' ? 'not_key()' : `literal_or(${m.v})`) : m.op === '!=' ? (m.v === '' ? 'wildcard(*)' : `not_literal_or(${m.v})`) : m.op === '=~' ? `regexp(^(${m.v.replaceAll('(?:', '(')})$)` : no('NOT of a pattern'));
  // It reads a query by splitting it at these, also inside a filter. No tag of its own can have one.
  if (s.where.some((m) => /[:{},]/.test(m.v.replaceAll('(?:', '(')))) no('a value or a pattern with a colon, a comma or a brace in it');
  if (s.where.some((m) => /[|]/.test(m.v) && m.op !== '=~')) no('a value with | in it');
  // `m <> 'x'` also says that there is one, and so does not_literal_or.
  const tests = s.where.filter((m) => !(m.op === '!=' && m.v === '' && s.where.some((x) => x !== m && x.label === m.label)));
  for (const l of s.last || !s.grouped ? [] : s.by) if (!q.from.filled.has(l) && !s.where.some((m) => m.label === l && m.v !== '')) say.hint(`OpenTSDB leaves out the series without the tag ${l}, where SQL has a group for NULL.`);
  const groups = s.last || !s.grouped ? [] : s.by.map((l) => `${l}=*`), braces = tests.length ? `{${groups.join(',')}}{${tests.map((m) => `${m.label}=${test(m)}`).join(',')}}` : groups.length ? `{${groups.join(',')}}` : '';
  if (s.limit !== undefined) { if (s.grouped || s.last) no('LIMIT of totals'); say('OpenTSDB has no LIMIT, so all of the time range is shown. Shorten the range for fewer.'); }
  if (s.order.length && !(s.order.length === 1 && s.order[0].on === 'time' && !s.order[0].desc && !s.by.length && (s.grouped || !s.labels?.length))) say.hint('OpenTSDB gives the result series by series, oldest first. Sort it in the result.');
  if (s.step) say.hint('In SQL the time range can cut off a part of the first and the last bucket.');
  if (s.last && s.out.some((c) => c.is === 'time')) say('The time in the result is the start of the time range, not that of the sample.');
  const text = `start=${moment(lo, 1)}${s.hi && s.hi.ago !== 0 ? `&end=${moment(s.hi, 0)}` : ''}&m=${how}:${s.metric}${braces}`.replace(/[%+]/g, encodeURIComponent);
  return { text, ...(s.every ? {} : { fields: s.out.map((c) => (c.is === 'label' ? c.label : c.is)) }) };
}

const TOTAL = { sum: 'SUM', zimsum: 'SUM', avg: 'AVG', min: 'MIN', mimmin: 'MIN', max: 'MAX', mimmax: 'MAX', count: 'COUNT' };

export function fromTsdb(text, given = {}, say = () => {}) {
  const src = String(text).trim().replace(/;$/, '');
  let start, end, m;
  if (src.startsWith('{')) {
    let body; try { body = JSON.parse(src); } catch (e) { no(`JSON that cannot be read (${e.message})`); }
    if (body.queries?.length !== 1) no('several metrics at once. Translate them one by one');
    const [x] = body.queries; ({ start, end } = body); m = x;
    for (const k in x) if (!['aggregator', 'metric', 'tags', 'filters', 'downsample', 'rate'].includes(k) && x[k]) no(`"${k}"`);
    if (x.rate) no('rate');
    m = { how: x.aggregator, ds: x.downsample, metric: x.metric, filters: [...Object.entries(x.tags ?? {}).map(([tag, v]) => ({ tag, v, by: true })), ...(x.filters ?? []).map((f) => ({ tag: f.tagk, v: `${f.type}(${f.filter})`, by: !!f.groupBy }))] };
  } else {
    const p = /(^|&)m=/.test(src) ? new URLSearchParams(src) : new URLSearchParams([['m', src]]);
    if (p.getAll('m').length !== 1) no(p.has('tsuid') ? 'a series named by its number' : 'several metrics at once. Translate them one by one');
    start = p.get('start'); end = p.get('end');
    const q = /^([a-z]\w*):(?:(rate\b[^:]*):)?(?:(\w+-[\w-]+):)?(?:(rate\b[^:]*):)?([\w./-]+)(?:\{([^{}]*)\})?(?:\{([^{}]*)\})?$/i.exec(p.get('m')) ?? no('this metric query');
    if (q[2] || q[4]) no('rate');
    const tags = (list, by) => (list ?? '').split(/,(?![^(]*\))/).filter(Boolean).map((f) => { const at = f.indexOf('='); return { tag: f.slice(0, at).trim(), v: f.slice(at + 1).trim(), by }; });
    m = { how: q[1], ds: q[3], metric: q[5], filters: [...tags(q[6], true), ...tags(q[7], false)] };
  }
  if (!start) { say('OpenTSDB always needs a start. The last hour was taken.'); start = '1h-ago'; }
  const cols = (given.columns ?? []).filter(([, , t]) => t === m.metric); if (cols.length && !cols.some(([c]) => c === 'value')) no(`${m.metric}, which is not a table with a time and a value`);
  const tags = cols.length ? cols.map(([c]) => c).filter((c) => c !== 'time' && c !== 'value') : undefined;
  const interval = (n, u) => { const w = { ms: 'millisecond', s: 'second', m: 'minute', h: 'hour', d: 'day', w: 'week' }[u] ?? no(`the unit ${u}`); return `${n} ${w}${n === 1 ? '' : 's'}`; };
  const moment = (v) => {
    const s = String(v), ago = /^(\d+)(ms|[smhdw])-ago$/.exec(s), day = /^(\d{4})\/(\d\d)\/(\d\d)(?:[- ](\d\d):(\d\d)(?::(\d\d))?)?$/.exec(s);
    if (ago) return `now() - INTERVAL '${interval(Number(ago[1]), ago[2])}'`;
    const at = /^\d{13}$/.test(s) ? Number(s) : /^\d{9,10}$/.test(s) ? s * 1000 : day ? Date.UTC(day[1], day[2] - 1, day[3], day[4] ?? 0, day[5] ?? 0, day[6] ?? 0) : no(`the time ${s}`);
    return `TIMESTAMP '${new Date(at).toISOString().slice(0, 23).replace('T', ' ').replace('.000', '')}'`;
  };
  const where = [`time >= ${moment(start)}`, ...(end ? [`time <= ${moment(end)}`] : [])], by = [];
  for (const f of m.filters) {
    if (tags && !tags.includes(f.tag)) no(`the tag ${f.tag}, which ${m.metric} has not got`);
    const c = ident(f.tag), [, type, v] = /^(\w+)\((.*)\)$/.exec(f.v) ?? [undefined, f.v.includes('*') ? 'wildcard' : 'literal_or', f.v], list = v.split('|').map((x) => x.trim());
    if (f.by && !by.includes(f.tag)) by.push(f.tag);
    if (type === 'literal_or') where.push(list.length > 1 ? `${c} IN (${list.map(quote).join(', ')})` : `${c} = ${quote(v)}`);
    else if (type === 'not_literal_or') where.push(list.length > 1 ? `${c} NOT IN (${list.map(quote).join(', ')})` : `${c} <> ${quote(v)}`);
    else if (/^i?wildcard$/.test(type)) where.push(v === '*' ? `${c} IS NOT NULL` : `${c} ${type[0] === 'i' ? 'I' : ''}LIKE ${quote(v.replace(/[\\%_]/g, '\\$&').replaceAll('*', '%'))}`);
    else if (type === 'regexp') where.push(`${c} ~ ${quote(v)}`);
    else if (type === 'not_key') where.push(`${c} IS NULL`);
    else no(`the filter ${type}()`);
  }
  say.hint('Each metric is read as a table with the columns time (in UTC), its tags and value.');
  const need = () => tags ?? no(`${m.metric}, because its tags are not known: choose the connection it is in`);
  let bucket = 'time', inner;
  if (m.ds) {
    const d = /^(0all|(\d+)(ms|[smhdw]))-(\w+?)(?:-(\w+))?$/.exec(m.ds) ?? no(`the interval ${m.ds}`);
    if (d[5] && d[5] !== 'none') no(`gaps filled with ${d[5]}`);
    inner = TOTAL[d[4]] ?? no(`${d[4]} of a time range`);
    if (d[1] === '0all') bucket = undefined; else {
      if (864e5 % (d[2] * UNIT[d[3]] * 1000)) no('intervals that do not fit into a day');
      const one = d[2] === '1' && { s: 'second', m: 'minute', h: 'hour', d: 'day' }[d[3]];
      bucket = one ? `date_trunc('${one}', time)` : `date_bin('${interval(Number(d[2]), d[3])}', time, TIMESTAMP '2000-01-01')`;
    }
  }
  const from = `FROM ${ident(m.metric)} WHERE ${where.join(' AND ')}`, t = bucket && (bucket === 'time' ? 'time' : `${bucket} AS time`), names = (l) => l.map(ident);
  const select = (labels, value, src, time = t, group = bucket) => `SELECT ${[time, ...names(labels), `${value} AS value`].filter(Boolean).join(', ')} ${src}${group || labels.length ? ` GROUP BY ${[group, ...names(labels)].filter(Boolean).join(', ')}` : ''}`;
  if (m.how === 'none') return m.ds ? select(need(), `${inner}(value)`, from) : `SELECT ${tags ? ['time', ...names(tags), 'value'].join(', ') : '*'} ${from}`;
  const outer = TOTAL[m.how] ?? no(`the aggregator ${m.how}`);
  if (!tags || tags.some((l) => !by.includes(l))) say.hint('OpenTSDB also shows the tags that all series of a group have in common. The SQL shows only those it groups by.');
  if (/^(sum|min|max|avg)$/.test(m.how) && !(tags && tags.every((l) => by.includes(l)))) say('OpenTSDB makes up a value for a series that has none at a time when others have one. SQL only takes what is there.');
  if (!m.ds || (outer === inner && inner !== 'AVG') || (outer === 'SUM' && inner === 'COUNT')) return select(by, `${inner ?? outer}(value)`, from);
  return select(by, `${outer}(value)`, `FROM (${select(need(), `${inner}(value)`, from)}) AS s`, bucket && 'time', bucket && 'time');
}
