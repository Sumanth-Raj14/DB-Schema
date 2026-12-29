/**
 * The plain form of a query (translatePlain.js) as CQL, for Cassandra 3.11 and
 * later and what speaks its language.
 *
 * Cassandra reads one table, joins conditions with AND only, and sorts and
 * groups only by the columns of the primary key. Which ones those are is not
 * known here, so everything that depends on it comes with a note.
 */
import { No, each, isDay, isNumber, parts, same, some } from './translatePlain.js';
import { later, moment, named as called, start } from './translateToInflux.js';

const no = (what) => { throw new No(what); };
const WORDS = new Set('add allow alter and apply asc authorize batch begin by columnfamily create default delete desc describe drop entries execute from full grant if in index infinity insert into is keyspace limit materialized mbean mbeans modify nan norecursive not null of on or order primary rename replace revoke schema select set table to token truncate unlogged unset update use using view where with'.split(' '));
const id = (n) => (/^[a-z][a-z0-9_]*$/.test(n) && !WORDS.has(n) ? n : `"${n.replaceAll('"', '""')}"`);
const text = (v) => `'${v.replaceAll("'", "''")}'`;
const FLIP = { '=': '<>', '<>': '=', '<': '>=', '>=': '<', '>': '<=', '<=': '>' };
const TURN = { '=': '=', '<>': '<>', '<': '>', '>': '<', '<=': '>=', '>=': '<=' };
const named = (e) => (e.is === 'trunc' || e.name === 'date_bin' ? 'the start of an hour, a week or a month. Before version 4.1 Cassandra knows only whole days' : called(e));
const DAY = /^\d{4}-\d\d-\d\d$/, TIME = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/, UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const time = (ms) => `${new Date(ms).toISOString().replace('T', ' ').replace(/(\.000)?Z$/, '')}+0000`;
/** The least value a column can have: every value is as great, and a missing one is not. */
const LEAST = { text: "''", int: '-2147483648', number: '-1e308', timestamp: "'0001-01-01 00:00:00+0000'", date: "'0001-01-01'" };

/** A query that only picks rows and columns of a table, together with the one around it. */
function merged(q) {
  const inner = q.from?.query; if (!inner) return q;
  if (inner.union || inner.joins.length || inner.grouped || inner.distinct || inner.limit !== undefined || inner.offset) no('a query in FROM');
  const all = inner.select.some((s) => s.star), src = merged({ ...inner, say: q.say }), nth = src.select.filter((s) => s.e?.is === 'win');
  const put = (e) => {
    if (Array.isArray(e)) return e.map(put);
    if (!e || typeof e !== 'object') return e;
    if (e.is === 'col' && e.of === q.from.id) return src.select.find((s) => s.as === e.name)?.e ?? (all ? { ...e, of: src.from.id } : no(`the column ${e.name}`));
    return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, put(v)]));
  };
  const outer = parts(put(q.where));
  // Cassandra looks at the conditions before it takes the first rows, so only what holds for a whole partition can stand there.
  if (nth.length) for (const c of outer) if (!some(c, (x) => x.is === 'win')) each(c, (x) => { if (x.is === 'col' && !nth[0].e.by.some((b) => b.name === x.name)) no(`a condition on ${x.name} after the first rows of each group were taken`); });
  if (nth.length && q.select.some((s) => s.star)) q.say.hint(`The result has no column ${nth[0].as}.`);
  return {
    ...q, from: src.from, group: put(q.group), having: put(q.having), order: put(q.order),
    select: q.select.flatMap((s) => (s.star ? src.select.filter((x) => !nth.includes(x)) : [{ ...s, e: put(s.e) }])),
    where: { is: 'and', type: 'bool', list: [...parts(src.where), ...outer] },
  };
}

export function toCql(query, say) {
  if (query.union) no('UNION');
  if (query.joins.length) no('a JOIN, as Cassandra reads one table at a time');
  const q = merged({ ...query, say });
  if (q.joins.length) no('a JOIN, as Cassandra reads one table at a time');
  if (!q.from?.table) no(q.from ? 'rows that come from no table' : 'a query without a table');
  if (q.having) no('HAVING');
  if (q.offset) no('OFFSET. Cassandra gives a next page only to a program that asks for it');
  if (q.limit === 0) no('LIMIT 0');
  const src = q.from, filled = (e) => !!src.filled?.has(e.name), list = (l) => l.join(', ');
  const col = (e, what) => (e.is !== 'col' ? no(`${what} ${named(e)}, as Cassandra has only columns there`) : e.of !== src.id ? no('a query inside a query that uses the row around it') : e);
  /** A column of the primary key, as far as that can be seen. */
  const key = (e, what) => { col(e, what); return (e.type === 'number' || e.type === 'bool') && !filled(e) ? no(`${what} ${e.name}, which only works for columns of the primary key`) : e; };

  /* ── conditions: for each column its values or its limits ──────────────── */

  const found = new Map(); let nth, never = false;
  const about = (e) => found.get(e.name) ?? found.set(e.name, { e, limits: [] }).get(e.name);
  const isTime = (e) => e.type === 'timestamp' || (!e.type && /^(time|ts|timestamp|datetime)$|(_time|_at|_ts)$/i.test(e.name));

  /** A moment, as the column has it: a day or a time. */
  function stamp(e, ms) {
    if (isDay(e.type) || isTime(e) || ms % 864e5) return { v: ms, sql: text(e.type === 'date' ? day(ms) : time(ms)) };
    say(`If ${e.name} is a TIMESTAMP, write '${day(ms)} 00:00:00+0000': without +0000 Cassandra takes the time zone of its server.`);
    return { v: ms, sql: text(day(ms)) };
  }
  /** One value as { v, sql }; `v` is only for comparing it with others. */
  function written(e, b) {
    const { v } = b;
    if (b.is === 'col') no('two columns compared with each other');
    if (isDay(e.type) || isTime(e) || isDay(b.type) || (!e.type && (TIME.test(v) || DAY.test(v)))) {
      const m = moment(b, say, 'CQL') ?? no(b.is === 'scalar' ? 'a query inside a query' : `${e.name} compared with ${named(b)}`);
      if (m.now && !m.ms && e.type !== 'date') return { v: Date.now(), sql: 'toTimestamp(now())' };
      if (m.now) say('Cassandra has no arithmetic with the time before version 4: the query has a time in it that was worked out now.');
      return stamp(e, m.now ? Date.now() + m.ms : m.ms);
    }
    if (b.is !== 'lit') return no(named(b));
    if (!e.type && typeof v === 'number' && !Number.isInteger(v)) say(`If ${e.name} holds whole numbers, Cassandra refuses to compare it with ${v}. Write a whole number.`);
    if (!e.type && (v === 0 || v === 1)) say(`If ${e.name} is true or false, write ${v === 1} in the place of ${v}.`);
    if (typeof v !== 'string') return { v, sql: String(v) };
    if (UUID.test(v)) { say(`${v} is written as a UUID. If ${e.name} is a text, put it in quotes.`); return { v, sql: v }; }
    if (!e.type && /^-?\d+$/.test(v)) say(`If ${e.name} is a number, write ${v} without quotes.`);
    return { v, sql: text(v) };
  }
  const limit = (e, op, value) => about(e).limits.push({ op, ...value });
  const oneOf = (e, values) => { const c = about(e); c.values = c.values ? c.values.filter((x) => values.some((y) => y.v === x.v)) : values; };
  function compare(op, a, b) {
    if (a.is === 'lit' && b.is === 'lit') { never ||= a.v === null || b.v === null || !{ '=': a.v === b.v, '<>': a.v !== b.v, '<': a.v < b.v, '>': a.v > b.v, '<=': a.v <= b.v, '>=': a.v >= b.v }[op]; return; }
    if (a.is === 'win' || b.is === 'win') {
      const [w, n] = a.is === 'win' ? [a, b] : [b, a], up = a.is === 'win' ? op : TURN[op];
      nth = !nth && w.fn.name === 'row_number' && Number.isInteger(n.v) && (up === '=' && n.v === 1 ? 1 : up === '<=' ? n.v : up === '<' ? n.v - 1 : 0) || no(`${named(w)} compared like this`);
      if (nth < 1) never = true;
      nth = { n: nth, by: w.by, order: w.order }; return;
    }
    if (a.is === 'lit' || (moment(a, () => {}) && !moment(b, () => {}))) { compare(TURN[op], b, a); return; }
    if (b.is === 'lit' && b.v === null) { never = true; return; }
    const unit = a.is === 'trunc' ? a.unit : a.is === 'cast' && a.to === 'date' ? 'day' : a.part === 'year' ? 'year' : undefined;
    if (unit && a.a.is === 'col' && (isDay(a.a.type) || !a.a.type)) {
      const m = moment(a.part ? { is: 'lit', v: `${b.v}-01-01` } : b, say, 'CQL') ?? no(`${named(a)} compared with something that is not one moment`);
      if (m.now) say('CQL cannot work out the start of a day or an hour: the query has the time of its translation in it.');
      const at = m.now ? Date.now() + m.ms : m.ms, from = start(at, unit), to = later(from, 1, unit), put = (o, ms) => limit(a.a, o, stamp(a.a, ms));
      if (op === '<>') no(`<> with ${named(a)}`);
      if (op === '=') { if (from !== at) never = true; put('>=', from); put('<', to); } else if (op === '<' || op === '>=') put(op, from === at ? from : to); else put(op === '<=' ? '<' : '>=', to);
      return;
    }
    if (a.is !== 'col') no(`a condition on ${named(a)}, as Cassandra compares only columns`);
    col(a);
    if (typeof b.v === 'boolean' && op !== '=' && op !== '<>') no('true and false compared with < or >');
    if (op === '<>') { if (typeof b.v !== 'boolean') no(`${a.name} <> …, as Cassandra finds only what is equal, less or more`); oneOf(a, [written(a, { ...b, v: !b.v })]); return; }
    let value = written(a, b);
    // Between two whole numbers or two days there is nothing.
    const step = a.type === 'date' ? 864e5 : a.type === 'int' ? 1 : 0, low = step && typeof value.v === 'number' ? Math.floor(value.v / step) * step : value.v;
    if (low !== value.v) { if (op === '=') never = true; op = op[0] === '<' ? '<=' : '>'; value = { v: low, sql: step > 1 ? text(day(low)) : String(low) }; }
    if (typeof b.v === 'string' && op !== '=' && a.type === 'text' && !UUID.test(b.v)) say.hint('Cassandra puts capitals before small letters when it compares texts.');
    if (op === '=') oneOf(a, [value]); else limit(a, op, value);
  }
  function condition(e, want = true) {
    if (e.is === 'and' && want) { e.list.forEach((x) => condition(x)); return; }
    if (e.is === 'or' && !want) { e.list.forEach((x) => condition(x, false)); return; }
    if (e.is === 'not') { condition(e.a, !want); return; }
    if (e.is === 'lit') { never ||= e.v !== want; return; }
    if (e.is === 'col') { oneOf(col(e), [{ v: want, sql: String(want) }]); return; }
    if (e.is === 'truth') { if (!want && !(e.a.is === 'col' && filled(e.a))) no('IS NOT TRUE, as Cassandra cannot look for a missing value'); condition(e.a, e.v === want); return; }
    if (e.is === 'cmp') { compare(want ? e.op : FLIP[e.op], e.a, e.b); return; }
    if (e.is === 'same' && want && e.b.is === 'lit' && e.b.v !== null) { compare('=', e.a, e.b); return; }
    if (e.is === 'or') {
      const [first] = e.list.map((x) => x.a), eq = e.list.every((x) => (x.is === 'in' ? x.list : x.is === 'cmp' && x.op === '=' && x.b.is === 'lit') && same(x.a) === same(first));
      if (!eq) no('OR. Cassandra joins conditions with AND only, so ask a query for each side');
      condition({ is: 'in', a: first, list: e.list.flatMap((x) => x.list ?? [x.b]) }); return;
    }
    if (e.is === 'in' && want) { oneOf(col(e.a, 'IN for'), (e.list ?? no('IN with a query')).filter((x) => x.v !== null).map((x) => written(e.a, x)).filter((x, i, l) => l.findIndex((y) => y.v === x.v) === i)); return; }
    if (e.is === 'null' && !want) { if (!filled(col(e.a, 'IS NOT NULL for'))) about(e.a).there = true; return; }
    if (e.is === 'null') { if (!filled(e.a)) no('IS NULL, as Cassandra cannot look for a missing value'); never = true; return; }
    if (e.is === 'like' && want && !e.any) {
      let start = '', rest = '';
      for (let i = 0; i < e.pattern.length; i++) { const c = e.pattern[i]; if (c === '%' || c === '_') { rest = e.pattern.slice(i); break; } start += c === e.escape ? e.pattern[++i] ?? '' : c; }
      if (/^%*$/.test(rest)) {
        col(e.a, 'LIKE for');
        if (!rest) oneOf(e.a, [{ v: start, sql: text(start) }]);
        else if (!start) { if (!filled(e.a)) about(e.a).there = true; } else { const end = [...start], to = end.slice(0, -1).join('') + String.fromCodePoint(end.at(-1).codePointAt(0) + 1); limit(e.a, '>=', { v: start, sql: text(start) }); limit(e.a, '<', { v: to, sql: text(to) }); }
        return;
      }
      no(`LIKE '${e.pattern}'. Without an index for it, Cassandra finds only the start of a text`);
    }
    no({ in: 'NOT IN', and: 'NOT with several conditions', like: `${want ? 'I' : 'NOT '}LIKE`, regex: 'a regular expression', same: 'IS DISTINCT FROM' }[e.is] ?? named(e));
  }
  if (q.where) condition(q.where);

  const where = [], fixed = new Set();
  for (const { e, values, limits, there } of found.values()) {
    const fits = (v) => limits.every(({ op, v: w }) => ({ '<': v < w, '>': v > w, '<=': v <= w, '>=': v >= w }[op])), name = id(e.name);
    if (values) {
      const l = values.filter((x) => fits(x.v)); if (!l.length) never = true;
      if (l.length === 1) { fixed.add(e.name); where.push(`${name} = ${l[0].sql}`); continue; }
      key(e, 'IN for'); say(`Before version 4, Cassandra has IN only for columns of the primary key. If ${e.name} is none, ask a query for each value.`);
      where.push(`${name} IN (${list(l.map((x) => x.sql))})`); continue;
    }
    for (const side of ['>', '<']) {
      const l = limits.filter((x) => x.op[0] === side), best = l.reduce((x, y) => (!x || (side === '>' ? y.v > x.v : y.v < x.v) || (y.v === x.v && y.op.length < x.op.length) ? y : x), undefined);
      if (best) where.push(`${name} ${best.op} ${best.sql}`);
    }
    if (there && !limits.length) {
      where.push(`${name} >= ${LEAST[e.type] ?? no(`${e.name} IS NOT NULL, as Cassandra has no such condition`)}`);
      say.hint(`Cassandra has no IS NOT NULL. ${where.at(-1)} finds every value that is there.`);
    }
  }
  if (never) no('a condition that is never true');

  /* ── values ────────────────────────────────────────────────────────────── */

  const zero = (e, tell) => { if (!(q.group.length && filled(e))) tell('Without any values, sum() and avg() are 0 in Cassandra. In SQL they are NULL.'); };
  function value(e) {
    if (e.is === 'col') return id(col(e).name);
    if (e.is === 'agg') {
      const { a } = e;
      if (e.distinct) no(`${e.name.toUpperCase()}(DISTINCT …)`);
      if (e.filter) no('FILTER');
      if (e.name === 'count' && !a) return 'count(*)';
      if (/^(count|min|max)$/.test(e.name)) return `${e.name}(${value(a)})`;
      if (!/^(sum|avg)$/.test(e.name)) no(named(e));
      zero(a, e.name === 'avg' ? say : say.hint);
      // Whole numbers give a whole average, and their sum starts again below zero when it is too large.
      const as = e.name === 'avg' ? 'double' : a.type === 'int' ? 'bigint' : a.type ? undefined : 'decimal';
      return `${e.name}(${as ? `CAST(${value(a)} AS ${as})` : value(a)})`;
    }
    if (e.is === 'lit') return e.v === null ? no('NULL as a column') : typeof e.v === 'string' ? (isDay(e.type) ? no('a fixed date as a column') : `(text)${text(e.v)}`) : `(${typeof e.v === 'boolean' ? 'boolean' : Number.isInteger(e.v) ? (Math.abs(e.v) < 2 ** 31 ? 'int' : 'bigint') : 'double'})${e.v}`;
    if (e.is === 'fn' && e.name === 'now') return 'toTimestamp(now())';
    if (e.is === 'fn' && e.name === 'current_date') return 'toDate(now())';
    if (e.name === 'to_char' && e.args[1].v === 'YYYY-MM-DD') return `CAST(toDate(${value(e.args[0])}) AS text)`;
    // Without any values it is 0 as it is.
    if (e.name === 'coalesce' && e.args.length === 2 && /^(sum|avg|count)$/.test(e.args[0].name) && e.args[1].v === 0) return value(e.args[0]);
    if (e.is === 'trunc' && e.unit === 'day') return e.a.type === 'date' ? value(e.a) : `toTimestamp(toDate(${value(e.a)}))`;
    if (e.is === 'cast' && e.scale === undefined) {
      const of = e.a.type;
      if (of === e.to) return value(e.a);
      if (e.to === 'date' && of !== 'text') return `toDate(${value(e.a)})`;
      if (e.to === 'timestamp' && of === 'date') return `toTimestamp(${value(e.a)})`;
      if (e.to === 'number' && of === 'int') return `CAST(${value(e.a)} AS double)`;
      if (e.to === 'text' && of !== 'timestamp') { if (of !== 'int' && of !== 'bool' && of !== 'date') say.hint("Cassandra writes 104 as '104.0' when the column can have a fraction."); return `CAST(${value(e.a)} AS text)`; }
    }
    return no(e.is === 'bin' ? 'arithmetic, which Cassandra does not have before version 4' : e.is === 'cast' && isNumber(e.to) ? 'rounding, which Cassandra does not do' : named(e));
  }

  /* ── the whole ─────────────────────────────────────────────────────────── */

  let { select, group } = q, distinct = '';
  if (select.length > 1 && select.some((s) => s.star)) select = select.flatMap((s) => (s.star ? (src.cols ? [...src.cols].map(([name, type]) => ({ as: name, e: { is: 'col', of: src.id, name, type } })) : no('* next to other columns')) : [s]));
  const items = select.map((s) => { if (s.star) return '*'; const sql = value(s.e); return sql === id(s.as) || (sql === 'count(*)' && s.as === 'count') ? sql : `${sql} AS ${id(s.as)}`; });
  const { grouped } = q;
  if (q.distinct && !(grouped && group.every((g) => select.some((s) => same(s.e) === same(g))))) {
    if (grouped || nth) no('DISTINCT on groups');
    const keys = select.map((s) => key(s.e ?? no('SELECT DISTINCT *'), 'DISTINCT').name);
    // DISTINCT takes no conditions on other columns, GROUP BY does.
    if (where.length) group = select.map((s) => s.e); else { distinct = 'DISTINCT '; say(`Cassandra has DISTINCT only for the partition key of the table, as a whole. Is that ${list(keys)}?`); }
  }
  if (group.length) say(`Cassandra has GROUP BY only for the first columns of the primary key, in their order. Is that ${list(group.map((g) => key(g, 'GROUP BY').name))}?`);

  let order = grouped && !group.length ? [] : q.order.filter((o) => !fixed.has(o.e.name)), first = '';
  if (nth) {
    if (grouped) no('groups of the first rows of each group');
    const by = nth.by.map((e) => key(e, 'PARTITION BY').name), inside = nth.order.filter((o) => !by.includes(o.e.name)).map((o) => `${key(o.e, 'ORDER BY').name}${o.desc ? ' DESC' : ''}`);
    if (order.length && !by.includes(order[0].e.name)) no(`ORDER BY over several ${by[0] ?? 'rows'}`);
    say(`PER PARTITION LIMIT gives the first rows of each partition as the table is sorted. It is right when ${list(by)} is the partition key and the table has CLUSTERING ORDER BY (${list(inside)}). The partitions come in no order.`);
    first = `PER PARTITION LIMIT ${nth.n}`; order = [];
  }
  if (order.length) {
    const names = order.map((o) => key(o.e, 'ORDER BY').name);
    if (!fixed.size) no(`ORDER BY ${names[0]}. Cassandra sorts only inside one partition, so it needs a condition like machine = 'press-1' on the partition key. Leave ORDER BY out and sort the result`);
    if (where.some((w) => / IN \(/.test(w))) no('ORDER BY together with IN');
    say(`Cassandra sorts only inside one partition, and only by the columns the table is sorted by. This works when ${list([...fixed])} is the partition key and ${list(names)} the next column${names.length > 1 ? 's' : ''} of the primary key.`);
  } else if (q.limit !== undefined && !grouped) say.hint('Without ORDER BY, LIMIT gives the first rows in the order of the table.');
  if (where.length) say.hint('ALLOW FILTERING lets Cassandra read the whole table. Leave it out when the conditions name the partition key: then it is not needed.');
  const l = [
    `SELECT ${distinct}${list(items)}`, `FROM ${id(src.table)}`, where.length && `WHERE ${where.join(' AND ')}`, group.length && `GROUP BY ${list(group.map((g) => id(g.name)))}`,
    order.length && `ORDER BY ${list(order.map((o) => `${id(o.e.name)}${o.desc ? ' DESC' : ''}`))}`, first, q.limit !== undefined && !(grouped && !group.length) && `LIMIT ${q.limit}`, where.length && 'ALLOW FILTERING',
  ].filter(Boolean);
  if (some(q.select.map((s) => s.e).filter(Boolean), (x) => x.is === 'win')) no('ROW_NUMBER() as a column');
  return { text: l.join(l.join(' ').length > 100 ? '\n' : ' ') };
}
