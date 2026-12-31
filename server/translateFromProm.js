/**
 * PromQL as PostgreSQL's SQL. A metric is read as a table with the columns time,
 * its labels and value, the way the app shows it; a label that is not there is a
 * NULL. A query stands for its answer now, as in the app's editor.
 *
 * vector { from, where: [sql], labels: [name], value: sql, type, group, having: [sql], newest, order: 'ASC' | 'DESC', limit }
 * scalar { n: number } or { scalar: sql }
 */
import { No } from './translatePlain.js';
import { ident } from './translateFromMongo.js';

const no = (what) => { throw new No(what); };
const quote = (s) => `'${String(s).replaceAll("'", "''")}'`;
const list = (l) => l.map(ident).join(', ');

/* ── reading ─────────────────────────────────────────────────────────────── */

const TOKEN = /\s+|#[^\n]*|(?<str>"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`)|(?<dur>(?:\d+(?:ms|[smhdwy]))+(?!\w))|(?<num>0x[\da-f]+|(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)|(?<id>[a-z_:][\w:]*)|(?<op>=~|!~|!=|==|<=|>=|[-+*/%^<>=(){}[\],:@])/giy;
const AGG = { sum: 'SUM', avg: 'AVG', min: 'MIN', max: 'MAX', count: 'COUNT', stddev: 'STDDEV_POP', stdvar: 'VAR_POP', group: '', topk: '', bottomk: '', quantile: '' };
const LEVEL = { or: 1, and: 2, unless: 2, '==': 3, '!=': 3, '<=': 3, '>=': 3, '<': 3, '>': 3, '+': 4, '-': 4, '*': 5, '/': 5, '%': 5, '^': 6 };
const MS = { ms: 1, s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5, y: 31536e6 };
const span = (t) => [...t.matchAll(/(\d+)(ms|[smhdwy])/g)].reduce((s, [, n, u]) => s + n * MS[u], 0);

function parse(text) {
  const [variable] = /\$[a-z_]\w*|\$\{[a-z_]\w*[^}]*\}|\[\[\w+\]\]/i.exec(text) ?? [];
  if (variable) no(`a variable of Grafana (${variable}). Put a value in its place`);
  const tokens = []; TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) { const from = TOKEN.lastIndex, m = TOKEN.exec(text); if (!m) no(`this at character ${from + 1}: ${text.slice(from, from + 20)}`); const [k, v] = Object.entries(m.groups).find(([, x]) => x !== undefined) ?? []; if (k) tokens.push({ k, v }); }
  let i = 0;
  const is = (v) => tokens[i]?.v === v && tokens[i].k !== 'str', word = (v) => tokens[i]?.k === 'id' && tokens[i].v.toLowerCase() === v, eat = (v) => (is(v) ? (i++, true) : false);
  const need = (v) => eat(v) || no(`${tokens[i] ? tokens[i].v : 'the end'} where ${v} was expected`), take = (k) => (tokens[i]?.k === k ? tokens[i++].v : no(`${tokens[i]?.v ?? 'the end'} at this place`));
  const string = () => { const s = take('str'); return s[0] === '`' ? s.slice(1, -1) : s.slice(1, -1).replace(/\\(n|t|.)/g, (_, c) => ({ n: '\n', t: '\t' })[c] ?? c); };
  const names = () => { const l = []; need('('); while (!is(')')) { l.push(tokens[i]?.k === 'str' ? string() : take('id')); if (!eat(',')) break; } need(')'); return l; };
  const many = () => { const l = []; need('('); while (!is(')')) { l.push(expr(0)); if (!eat(',')) break; } need(')'); return l; };
  const duration = () => { const minus = eat('-'); const v = tokens[i]?.k === 'num' ? take('num') * 1000 : span(take('dur')); return minus ? -v : v; };
  const grouping = () => (word('by') || word('without') ? { [tokens[i++].v.toLowerCase()]: names() } : {});
  const matchers = (metric) => {
    const l = [];
    while (!is('}')) {
      if (!tokens[i]) no('a { that is not closed');
      if (tokens[i].k === 'str' && !/^[=!]/.test(tokens[i + 1]?.v)) { metric = string(); eat(','); continue; }
      const label = tokens[i].k === 'str' ? string() : take('id'), op = take('op'), v = string();
      if (label === '__name__') { if (op !== '=') no('a selection over several metrics'); metric = v; } else l.push({ label, op, v });
      if (!eat(',')) break;
    }
    need('}'); return { metric, where: l };
  };
  const after = (e) => {
    for (;;) {
      if (eat('[')) { const range = duration(); if (eat(':') || /^:/.test(tokens[i]?.v)) no('a subquery ([range:step])'); need(']'); if (e.is !== 'select' || e.range) no('a range of something other than a metric'); e.range = range; } else if (word('offset')) { i++; if (e.is !== 'select') no('offset after something other than a metric'); e.offset = duration(); } else if (eat('@')) { if (e.is !== 'select') no('@ after something other than a metric'); if (tokens[i]?.k === 'id') { i++; need('('); need(')'); } else e.at = (eat('-') ? -1 : 1) * take('num') * 1000; } else return e;
    }
  };
  const unit = () => {
    const t = tokens[i] ?? no('an unfinished query');
    if (eat('-')) { const e = expr(LEVEL['^']); return e.is === 'num' ? { is: 'num', v: -e.v } : { is: 'minus', e }; }
    if (eat('+')) return expr(LEVEL['^']);
    if (eat('(')) { const e = expr(0); need(')'); return after(e.is === 'select' ? e : { is: 'inner', e }); }
    if (is('{')) { i++; const s = matchers(); return after({ is: 'select', ...s }); }
    if (t.k === 'num') { i++; return { is: 'num', v: Number(t.v) }; }
    if (t.k === 'dur') { i++; return { is: 'num', v: span(t.v) / 1000 }; }
    if (t.k !== 'id') no(t.k === 'str' ? 'a text on its own' : `${t.v} at this place`);
    i++;
    const low = t.v.toLowerCase(), opens = is('(');
    if (/^(inf|nan)$/.test(low) && !opens) return no(t.v);
    if (low in AGG && (opens || word('by') || word('without'))) { let g = grouping(); const args = many(); if (!Object.keys(g).length) g = grouping(); return after({ is: 'agg', name: low, args, ...g }); }
    if (opens && /^label_/.test(low)) no(`${low}()`);
    if (opens) return after({ is: 'call', name: low, args: many() });
    return after({ is: 'select', ...(eat('{') ? matchers(t.v) : { metric: t.v, where: [] }) });
  };
  function expr(level) {
    let a = unit();
    for (;;) {
      const op = tokens[i] && tokens[i].k !== 'str' ? tokens[i].v.toLowerCase() : undefined, l = LEVEL[op];
      if (!l || l < level || (l === level && level && op !== '^')) return a;
      i++; const e = { is: 'bin', op, a };
      if (word('bool')) { i++; e.bool = true; }
      if (word('on') || word('ignoring')) e[tokens[i++].v.toLowerCase()] = names();
      if (word('group_left') || word('group_right')) { e.many = tokens[i++].v.toLowerCase().slice(6); e.also = is('(') ? names() : []; }
      e.b = expr(l); a = e;
    }
  }
  const e = expr(0); if (i < tokens.length) no(`${tokens[i].v} at this place`);
  return e;
}

/* ── writing ─────────────────────────────────────────────────────────────── */

const interval = (ms) => { const [u, n] = [['day', 864e5], ['hour', 36e5], ['minute', 6e4], ['second', 1e3]].find(([, x]) => ms % x === 0) ?? ['second', 1e3]; const k = ms / n; return `INTERVAL '${k} ${u}${k === 1 ? '' : 's'}'`; };
/** A formula without what is inside its brackets. */
const outside = (s) => { const t = s.replace(/\([^()]*\)/g, ''); return t === s ? t : outside(t); };
const atom = (s) => (/^[\w."]+$|^[A-Z_]+\([^()]*\)$|^CASE [^]*END$/.test(s) ? s : `(${s})`);

export function fromProm(text, given = {}, say = () => {}, engine = '') {
  const known = new Map();
  for (const [c, , t, filled] of given.columns ?? []) { if (!known.has(t)) known.set(t, new Map()); known.get(t).set(c, !!filled); }
  const own = (label) => (label === 'time' || label === 'value' ? `label_${label}` : label);

  const render = (v) => {
    const select = [...v.labels.map(ident), v.value === 'value' ? 'value' : `${v.value} AS value`].join(', '), only1 = v.newest && !v.labels.length;
    return [`SELECT ${v.newest && v.labels.length ? `DISTINCT ON (${list(v.labels)}) ` : ''}${select}`, v.from && `FROM ${v.from}`, v.where.length && `WHERE ${v.where.join(' AND ')}`, v.group && v.labels.length && `GROUP BY ${list(v.labels)}`, v.having?.length && `HAVING ${v.having.join(' AND ')}`,
      v.newest ? `ORDER BY ${only1 ? '' : `${list(v.labels)}, `}time DESC${only1 ? ' LIMIT 1' : ''}` : v.order && `ORDER BY value ${v.order}`, v.limit !== undefined && `LIMIT ${v.limit}`].filter(Boolean).join(' ');
  };
  const wrap = (v, as = 's') => ({ from: `(${render(v)}) AS ${as}`, where: [], labels: v.labels, filled: v.filled, value: 'value', type: v.type });
  const loose = (v) => (v.group || v.newest || v.order ? wrap(v) : v);
  const vector = (e) => { const v = at(e); return v.labels ? v : no('a number where a metric is needed'); };
  const number = (e) => { const v = at(e); return 'n' in v ? v.n : no('a number that is not written out'); };
  const put = (s) => ('n' in s ? String(s.n) : s.scalar);

  /** The samples of a metric in a time range. */
  function samples(e, ms) {
    if (!e.metric) no('a selection without the name of a metric');
    const cols = known.get(e.metric), offset = e.offset ?? 0, now = e.at === undefined ? 'now()' : `TIMESTAMP ${quote(new Date(e.at).toISOString().slice(0, 23).replace('T', ' ').replace('.000', ''))}`, back = (x) => (x ? `${now} ${x < 0 ? '+' : '-'} ${interval(Math.abs(x))}` : now);
    const labels = cols && [...cols.keys()].filter((c) => c !== 'time' && c !== 'value'), filled = new Set(labels?.filter((c) => cols.get(c)));
    if (cols && !(cols.has('time') && cols.has('value'))) no(`${e.metric}, which is not a table with a time and a value`);
    const where = [`time > ${back(offset + ms)}`, ...(offset || e.at !== undefined ? [`time <= ${back(offset)}`] : []), ...e.where.map((m) => match(m, own(m.label), labels, filled, e.metric)).filter(Boolean)];
    say.hint(`Each metric is read as a table with the columns time (in UTC), its labels and value.`);
    return { from: ident(e.metric), where, filled, get labels() { return labels ?? no(`${e.metric}, because its labels are not known: choose the connection it is in`); } };
  }
  function match({ op, v }, label, labels, filled, metric) {
    const c = ident(label), always = filled.has(label);
    if (labels && !labels.includes(label)) no(`the label ${label}, which ${metric} has not got`);
    if (op === '=') return v === '' ? `${c} IS NULL` : `${c} = ${quote(v)}`;
    if (op === '!=') return v === '' ? `${c} IS NOT NULL` : always ? `${c} <> ${quote(v)}` : `${c} IS DISTINCT FROM ${quote(v)}`;
    const not = op === '!~', any = /^\(\?i\)/.test(v), re = v.replace(/^\(\?i\)/, '').replace(/^\^|\$$/g, ''), plain = (s) => !/[.*+?^${}()|[\]\\]/.test(s.replace(/\\[^\w]/g, '')), bare = (s) => s.replace(/\\(.)/g, '$1');
    let empty; try { empty = new RegExp(`^(?:${re})$`).test(''); } catch { no('this regular expression'); }
    if (re === '.*') return not ? 'FALSE' : '';
    if (re === '.+') return `${c} IS ${not ? '' : 'NOT '}NULL`;
    const parts = re.replace(/^\(([^()]*)\)$/, '$1').split('|'), pieces = re.split('.*');
    const test = !any && re && parts.every(plain) ? (parts.length > 1 ? `${c} ${not ? 'NOT ' : ''}IN (${parts.map((p) => quote(bare(p))).join(', ')})` : `${c} ${not ? '<>' : '='} ${quote(bare(re))}`)
      : re && pieces.every(plain) ? `${c} ${not ? 'NOT ' : ''}${any ? 'I' : ''}LIKE ${quote(pieces.map((p) => bare(p).replace(/[\\%_]/g, '\\$&')).join('%'))}` : `${c} ${not ? '!' : ''}~${any ? '*' : ''} ${quote(`^(?:${re})$`)}`;
    return !always && empty !== not ? `(${test} OR ${c} IS NULL)` : test;
  }

  const grouped = (s, value, type) => ({ ...s, labels: s.labels, group: true, value, type });
  const OVER = { avg: 'AVG(value)', sum: 'SUM(value)', min: 'MIN(value)', max: 'MAX(value)', count: 'COUNT(value)', stddev: 'STDDEV_POP(value)', stdvar: 'VAR_POP(value)', present: '1' };
  /** Functions of one sample and the one before it. */
  function steps(name, s, ms) {
    const by = s.labels.length ? `PARTITION BY ${list(s.labels)} ` : '', lag = (c, as) => `LAG(${c}) OVER (${by}ORDER BY time) AS ${as}`, last = /^i(rate|delta)$/.test(name);
    const from = `(SELECT ${[...s.labels.map(ident), 'time', 'value', lag('value', 'before'), ...(last ? [lag('time', 'since'), `ROW_NUMBER() OVER (${by}ORDER BY time DESC) AS nr`] : [])].join(', ')} FROM ${s.from} WHERE ${s.where.join(' AND ')}) AS s`;
    const step = /delta$/.test(name) ? 'value - before' : 'CASE WHEN value < before THEN value ELSE value - before END', v = { from, where: [], labels: s.labels, filled: s.filled };
    if (last) return { ...v, where: ['nr = 1', 'since IS NOT NULL'], value: name === 'irate' ? `${step} / EXTRACT(EPOCH FROM time - since)` : step };
    if (/^(changes|resets)$/.test(name)) return grouped(v, `SUM(CASE WHEN value ${name === 'changes' ? '<>' : '<'} before THEN 1 ELSE 0 END)`, 'int');
    if (engine !== 'victoriametrics') say(`${name}() stretches what it counted to the whole time range. Here it does so for every series: for one that starts or ends inside the range the number is too high.`);
    const elapsed = 'EXTRACT(EPOCH FROM MAX(time) - MIN(time))';
    return { ...grouped(v, `SUM(${step})${name === 'rate' ? '' : ` * ${ms / 1000}`} / ${elapsed}`), having: ['COUNT(*) > 1'] };
  }

  function call({ name, args }) {
    const over = /^(\w+)_over_time$/.exec(name)?.[1], range = (e) => (e?.is === 'select' && e.range ? samples(e, e.range) : no(`${name}() of something other than a metric with a time range`));
    if (over === 'quantile') return grouped(range(args[1]), `PERCENTILE_CONT(${number(args[0])}) WITHIN GROUP (ORDER BY value)`);
    if (over === 'last') return { ...range(args[0]), value: 'value', newest: true };
    if (over && OVER[over]) return { ...grouped(range(args[0]), OVER[over], /count|present/.test(over) ? 'int' : undefined), over };
    if (engine === 'victoriametrics' && /^(rate|increase|delta|changes|resets)$/.test(name)) say(`${name}(): VictoriaMetrics also counts the step from the last value before the time range and does not stretch the result. The SQL counts only the steps inside the range${/^(changes|resets)$/.test(name) ? '' : ' and stretches them to all of it'}.`);
    if (/^(rate|increase|delta|irate|idelta|changes|resets)$/.test(name)) return steps(name, range(args[0]), args[0].range);
    if (name === 'time') return { scalar: 'EXTRACT(EPOCH FROM now())' };
    if (name === 'vector') { const s = at(args[0]); return { where: [], labels: [], value: put(s) }; }
    // The time of the sample itself.
    if (name === 'timestamp' && args[0]?.is === 'select' && !args[0].range) return { ...samples(args[0], 3e5), value: 'EXTRACT(EPOCH FROM time)', newest: true };
    if (name === 'absent' && args[0]?.is === 'select' && !args[0].range) {
      const s = samples(args[0], 3e5), named = args[0].where.filter((m) => m.op === '=' && m.v !== '');
      return { from: `(SELECT ${[...named.map((m) => `${quote(m.v)} AS ${ident(own(m.label))}`), '1 AS value'].join(', ')} WHERE NOT EXISTS (SELECT 1 FROM ${s.from} WHERE ${s.where.join(' AND ')})) AS s`, whole: true, where: [], labels: named.map((m) => own(m.label)), filled: new Set(), value: 'value', type: 'int' };
    }
    if (name === 'scalar') { const v = vector(args[0]); return v.labels.length ? no('scalar() of something with labels') : { scalar: `(${render(v)})` }; }
    const sort = /^sort(_desc)?$/.exec(name);
    if (sort) { const v = vector(args[0]); return { ...(v.newest || v.order ? wrap(v) : v), order: sort[1] ? 'DESC' : 'ASC' }; }
    const v = /^(abs|ceil|floor|exp|ln|log2|log10|sqrt|sgn|round|clamp|clamp_min|clamp_max)$/.test(name) ? vector(args[0]) : no(`${name}()`), u = v.order ? wrap(v) : v, x = u.value, [a, b] = args.slice(1).map(number);
    const made = { log2: `LOG(2, CAST(${x} AS NUMERIC))`, log10: `LOG(10, CAST(${x} AS NUMERIC))`, sgn: `SIGN(${x})`, clamp_min: `GREATEST(${x}, ${a})`, clamp_max: `LEAST(${x}, ${a})`, clamp: `GREATEST(LEAST(${x}, ${b}), ${a})`, round: `FLOOR(${a === undefined ? x : `${atom(x)} / ${a}`} + 0.5)${a === undefined ? '' : ` * ${a}`}` }[name] ?? `${name.toUpperCase()}(${x})`;
    return { ...u, value: made, over: undefined, type: /^(abs|clamp)/.test(name) ? u.type : undefined };
  }

  function aggregate(e) {
    const inner = vector(e.args.at(-1)), labels = (e.by ? e.by.map(own) : e.without ? inner.labels.filter((l) => !e.without.map(own).includes(l)) : []), k = e.args.length > 1 ? number(e.args[0]) : undefined;
    for (const l of labels) if (!inner.labels.includes(l)) no(`the label ${l}, which the inner part has not got`);
    if (/k$/.test(e.name)) {
      const order = e.name === 'topk' ? 'DESC' : 'ASC';
      if (!labels.length) return { ...(inner.newest || inner.order ? wrap(inner) : inner), order, limit: k };
      return { ...wrap(inner), from: `(SELECT ${[...inner.labels.map(ident), 'value'].join(', ')}, ROW_NUMBER() OVER (PARTITION BY ${list(labels)} ORDER BY value ${order}) AS nr FROM (${render(inner)}) AS s) AS t`, where: [`nr <= ${k}`] };
    }
    if (!labels.length) say.hint('Without any samples PromQL gives no row here, and SQL gives one.');
    // A total of totals is one total.
    const flat = { sum: /^(sum|count)$/, min: /^min$/, max: /^max$/, group: /./ }[e.name]?.test(inner.over ?? '') && !inner.having?.length;
    const v = flat ? inner : loose(inner), x = v.value;
    const value = flat ? (e.name === 'group' ? '1' : inner.value) : e.name === 'count' ? (x === 'value' ? 'COUNT(value)' : 'COUNT(*)') : e.name === 'group' ? '1' : e.name === 'quantile' ? `PERCENTILE_CONT(${k}) WITHIN GROUP (ORDER BY ${x})` : `${AGG[e.name]}(${x})`;
    return { ...v, labels, group: true, value, over: undefined, type: e.name === 'count' || e.name === 'group' || inner.type === 'int' && !/avg|std|quantile/.test(e.name) ? 'int' : undefined };
  }

  const MATH = { '+': 1, '-': 1, '*': 2, '/': 2 }, SAME = { '==': '=', '!=': '<>' };
  const math = (op, x, y, int, never0) => {
    if (op === '^') return `POWER(${x}, ${y})`;
    if (op === '%') return `CAST(${x} AS NUMERIC) % ${never0 ? y : `NULLIF(CAST(${y} AS NUMERIC), 0)`}`;
    if (!MATH[op]) no(op);
    if (op === '/' && !never0) say.hint('PromQL gives Inf or NaN when it divides by zero. Here it is NULL.');
    const left = op === '/' && int ? `CAST(${x} AS DOUBLE PRECISION)` : op === '+' || !/ [-+] |CASE/.test(outside(x)) ? x : atom(x);
    return `${left} ${op} ${op === '/' && !never0 ? `NULLIF(${y}, 0)` : atom(y)}`;
  };
  const NUM = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b, '%': (a, b) => a % b, '^': (a, b) => a ** b, '==': (a, b) => +(a === b), '!=': (a, b) => +(a !== b), '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '<=': (a, b) => +(a <= b), '>=': (a, b) => +(a >= b) };

  function binary(e) {
    const a = at(e.a), b = at(e.b), { op } = e, compares = LEVEL[op] === 3, sql = SAME[op] ?? op, bool = (x, y) => `CASE WHEN ${x} ${sql} ${y} THEN 1 ELSE 0 END`;
    if (!a.labels && !b.labels) { if ('n' in a && 'n' in b) { const n = (NUM[op] ?? no(op))(a.n, b.n); return Number.isFinite(n) ? { n } : no('Inf or NaN'); } return { scalar: compares ? bool(put(a), put(b)) : math(op, atom(put(a)), atom(put(b)), false, b.n) }; }
    if (!a.labels || !b.labels) {
      const left = !!a.labels; let v = left ? a : b; const s = put(left ? b : a);
      if (v.limit !== undefined || v.order) v = wrap(v);
      if (compares && !e.bool) {
        const u = v.newest ? wrap(v) : v, test = left ? `${u.value} ${sql} ${s}` : `${s} ${sql} ${u.value}`;
        return u.group ? { ...u, having: [...(u.having ?? []), test], over: undefined } : { ...u, where: [...u.where, test] };
      }
      return { ...v, over: undefined, ...(compares ? { value: left ? bool(v.value, s) : bool(s, v.value), type: 'int' } : { value: left ? math(op, v.value, s, v.type === 'int', 'n' in b && b.n !== 0) : math(op, s, v.value, false), type: undefined }) };
    }
    // Two results of the same samples are one query.
    const alike = (v) => JSON.stringify([v.from, v.where, v.labels, v.group, v.newest]);
    if (!e.on && !e.ignoring && !e.many && !/^(and|or|unless)$/.test(op) && a.group && alike(a) === alike(b) && !a.order && !b.order) {
      const having = [...new Set([...(a.having ?? []), ...(b.having ?? [])])];
      return compares && !e.bool ? { ...a, over: undefined, having: [...having, `${a.value} ${sql} ${b.value}`] } : { ...a, having, over: undefined, type: undefined, value: compares ? bool(a.value, b.value) : math(op, a.value, b.value, a.type === 'int', false) };
    }
    // sum(…) or vector(0): the number where there is nothing to add up.
    if (op === 'or' && a.group && !a.labels.length && !a.having?.length && !b.from && !b.labels.length && !/^COUNT/.test(a.value)) return { ...a, over: undefined, value: `COALESCE(${a.value}, ${b.value})` };
    if (op === 'or') no('or between two results');
    const on = e.on?.map(own) ?? (e.ignoring ? [...new Set([...a.labels, ...b.labels])].filter((l) => !e.ignoring.map(own).includes(l)) : a.labels);
    if (on.some((l) => !a.labels.includes(l) || !b.labels.includes(l)) || (!e.on && !e.ignoring && a.labels.length !== b.labels.length)) no(`two sides with different labels (${a.labels.join(', ') || 'none'} and ${b.labels.join(', ') || 'none'}): say which belong together with on (…)`);
    const filled = (l) => a.filled?.has(l) && b.filled?.has(l), join = on.map((l) => `a.${ident(l)} ${filled(l) ? '=' : 'IS NOT DISTINCT FROM'} b.${ident(l)}`).join(' AND '), [x, y] = [a, b].map((v) => (v.from && !v.group && !v.newest && !v.where.length && /^\w+$/.test(v.from) && v.value === 'value' ? v.from : `(${render(v)})`));
    if (op === 'and' || op === 'unless') return { from: `${x} AS a`, where: [`${op === 'and' ? '' : 'NOT '}EXISTS (SELECT 1 FROM ${y} AS b${join ? ` WHERE ${join}` : ''})`], labels: a.labels, filled: a.filled, value: 'value', type: a.type };
    const big = e.many === 'right' ? b : a, side = e.many === 'right' ? 'b' : 'a', small = side === 'a' ? 'b' : 'a', keep = e.many ? [...big.labels] : compares && !e.bool ? big.labels : on, also = (e.also ?? []).map(own).filter((l) => !keep.includes(l));
    const picked = [...keep.map((l) => `${side}.${ident(l)}`), ...also.map((l) => `${small}.${ident(l)}`)];
    const value = compares ? (e.bool ? bool('a.value', 'b.value') : `${side}.value`) : math(op, 'a.value', 'b.value', a.type === 'int', false);
    return { from: `(SELECT ${[...picked, `${value}${/^\w\.value$/.test(value) ? '' : ' AS value'}`].join(', ')} FROM ${x} AS a ${join ? `JOIN ${y} AS b ON ${join}` : `CROSS JOIN ${y} AS b`}${compares && !e.bool ? ` WHERE a.value ${sql} b.value` : ''}) AS s`, whole: true, where: [], labels: [...keep, ...also], filled: big.filled, value: 'value' };
  }

  function at(e) {
    if (e.is === 'inner') return at(e.e);
    if (e.is === 'num') return { n: e.v };
    if (e.is === 'minus') { const v = at(e.e); return !v.labels ? { scalar: `-${atom(put(v))}` } : { ...(v.order ? wrap(v) : v), value: `-${atom(v.order ? 'value' : v.value)}`, over: undefined }; }
    if (e.is === 'select') return e.range ? no('a time range without a function around it') : { ...samples(e, 3e5), value: 'value', newest: true };
    return e.is === 'agg' ? aggregate(e) : e.is === 'call' ? call(e) : binary(e);
  }

  let e = parse(String(text).trimEnd().replace(/;$/, ''));
  while (e.is === 'inner') e = e.e;
  if (e.is === 'select' && e.range) { const s = samples(e, e.range); return `SELECT ${known.get(e.metric) ? ['time', ...s.labels.map(ident), 'value'].join(', ') : '*'} FROM ${s.from} WHERE ${s.where.join(' AND ')}`; }
  const v = at(e);
  if (!v.labels) return `SELECT ${put(v)} AS value`;
  return v.whole && !v.where.length && !v.group && !v.order && v.value === 'value' ? v.from.replace(/^\(([^]*)\) AS s$/, '$1') : render(v);
}
