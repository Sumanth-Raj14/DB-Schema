/**
 * CQL as PostgreSQL's SQL. The two look alike, and differ in what Cassandra does
 * without being asked: rows come as the table is sorted, a column next to a
 * result is that of the first row, sum() of nothing is 0, and the average of
 * whole numbers is whole. Which columns are the primary key is known from
 * `required` in the columns; how they sort is not, so that comes with a note.
 */
import { No, family, isDay, isNumber } from './translatePlain.js';
import { ident, text } from './translateFromMongo.js';
import { bucket, inside, render, stamp } from './translateFromInflux.js';

const no = (what) => { throw new No(what); };

/* ── reading ─────────────────────────────────────────────────────────────── */

const TOKEN = /\s+|(?:--|\/\/)[^\n]*|\/\*[^]*?\*\/|(?<str>'(?:[^']|'')*'|\$\$[^]*?\$\$)|(?<name>"(?:[^"]|"")*")|(?<uuid>[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})|(?<blob>0x[0-9a-f]*)|(?<dur>(?:\d+(?:mo|ms|us|µs|ns|[ywdhms]))+(?!\w))|(?<num>(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)|(?<bind>\?|:\s*[a-z_]\w*)|(?<id>[a-z_]\w*)|(?<op>!=|<>|<=|>=|[-+*/%<>=(),;.[\]{}:])/giy;
const UNIT = { y: 'year', mo: 'month', w: 'week', d: 'day', h: 'hour', m: 'minute', s: 'second', ms: 'millisecond' };
const LEVEL = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2 };
const TYPE = { ascii: 'text', varchar: 'text', text: 'text', tinyint: 'int', smallint: 'int', int: 'int', bigint: 'bigint', varint: 'numeric', counter: 'bigint', float: 'real', double: 'double precision', decimal: 'numeric', boolean: 'boolean', timestamp: 'timestamp', date: 'date', uuid: 'uuid', timeuuid: 'uuid' };

function parse(source) {
  const tokens = []; TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const from = TOKEN.lastIndex, m = TOKEN.exec(source) ?? no(`this at character ${from + 1}: ${source.slice(from, from + 20)}`);
    const [k, v] = Object.entries(m.groups).find(([, x]) => x !== undefined) ?? []; if (k) tokens.push({ k, v });
  }
  while (tokens.at(-1)?.v === ';') tokens.pop();
  let i = 0;
  const is = (v) => tokens[i]?.k === 'op' && tokens[i].v === v, word = (...l) => l.every((w, n) => tokens[i + n]?.k === 'id' && tokens[i + n].v.toLowerCase() === w), eat = (v) => is(v) && !!++i, eatWord = (...l) => word(...l) && !!(i += l.length);
  const here = () => tokens[i]?.v ?? 'the end', need = (v) => eat(v) || no(`${here()} where ${v} was expected`), needWord = (...l) => eatWord(...l) || no(`${here()} where ${l.join(' ').toUpperCase()} was expected`);
  const plain = (t) => (t.k === 'name' ? t.v.slice(1, -1).replaceAll('""', '"') : t.v.toLowerCase());
  const name = () => { const t = tokens[i++]; return t?.k === 'name' || t?.k === 'id' ? plain(t) : no(`${t?.v ?? 'the end'} where a name was expected`); };
  const list = (one) => { const l = [one()]; while (eat(',')) l.push(one()); return l; };
  const type = () => { const t = name(); if (is('<')) no(`the type ${t}<…>`); return t; };
  const whole = () => { const t = tokens[i++]; return t?.k === 'num' ? Number(t.v) : no(t?.k === 'bind' ? marker(t) : `${t?.v ?? 'the end'} where a number was expected`); };
  const marker = (t) => `${t.v}, which a program fills in. Put a value in its place`;

  function unit() {
    const t = tokens[i++] ?? no('an unfinished query');
    if (t.k === 'num') return { is: 'num', v: t.v };
    if (t.k === 'str') return { is: 'str', v: t.v[0] === '$' ? t.v.slice(2, -2) : t.v.slice(1, -1).replaceAll("''", "'") };
    if (t.k === 'uuid') return { is: 'uuid', v: t.v.toLowerCase() };
    if (t.k === 'dur') return { is: 'dur', parts: [...t.v.matchAll(/(\d+)([a-zµ]+)/gi)].map(([, n, u]) => [Number(n), UNIT[u.toLowerCase()] ?? no(`the length of time ${t.v}`)]) };
    if (t.k === 'blob') return no(`the bytes ${t.v}`);
    if (t.k === 'bind') return no(marker(t));
    if (t.v === '-') { const e = unit(); return e.is === 'num' ? { is: 'num', v: `-${e.v}` } : { is: 'bin', op: '*', a: { is: 'num', v: '-1' }, b: e }; }
    if (t.v === '(') {
      if (tokens[i]?.k === 'id' && TYPE[tokens[i].v.toLowerCase()] && tokens[i + 1]?.v === ')' && !(tokens[i + 2]?.k === 'op' && tokens[i + 2].v !== '(' && tokens[i + 2].v !== '-') && tokens[i + 2]) { const to = type(); need(')'); return { is: 'hint', to, a: unit() }; }
      const l = list(() => expr(1)); need(')'); return l.length > 1 ? { is: 'tuple', list: l } : l[0];
    }
    if (t.k !== 'id' && t.k !== 'name') return no(t.v === '[' || t.v === '{' ? 'a list, set or map written out' : `${t.v} at this place`);
    const low = plain(t);
    if (t.k === 'id' && low === 'cast' && eat('(')) { const a = expr(1); needWord('as'); const to = type(); need(')'); return { is: 'cast', a, to }; }
    if (t.k === 'id' && /^(true|false)$/.test(low)) return { is: 'bool', v: low === 'true' };
    if (t.k === 'id' && low === 'null') return { is: 'null' };
    if (eat('(')) { const args = is(')') ? [] : eat('*') ? [{ is: 'star' }] : list(() => expr(1)); need(')'); return { is: 'call', name: low, args }; }
    let e = { is: 'col', name: low };
    while (is('[') || is('.')) {
      if (eat('.')) { if (tokens[i + 1]?.v === '(') { i++; continue; } no(`the field ${low}.${name()} of a type of its own`); }
      i++; e = { is: 'at', a: e, key: expr(1) }; need(']');
    }
    return e;
  }
  function expr(level) {
    let a = unit();
    for (;;) { const op = tokens[i]?.k === 'op' ? tokens[i].v : '', l = LEVEL[op]; if (!l || l < level) return a; i++; a = { is: 'bin', op, a, b: expr(l + 1) }; }
  }
  const relation = () => {
    const a = expr(1);
    if (eatWord('in')) { need('('); const l = is(')') ? no('IN with an empty list') : list(() => expr(1)); need(')'); return { is: 'in', a, list: l }; }
    if (eatWord('contains')) return { is: 'contains', key: eatWord('key'), a, b: expr(1) };
    if (eatWord('like')) return { is: 'like', a, b: expr(1) };
    if (eatWord('is')) { needWord('not', 'null'); return { is: 'there', a }; }
    const op = tokens[i++]; if (!/^(=|!=|<>|<|>|<=|>=)$/.test(op?.v)) no(`${op?.v ?? 'the end'} where a comparison was expected`);
    return { is: 'cmp', op: op.v === '!=' ? '<>' : op.v, a, b: expr(1) };
  };

  if (!word('select')) no(`${here().toUpperCase()}, as only SELECT can be translated`);
  i++;
  const s = { json: tokens[i + 1]?.v !== ',' && !(tokens[i + 1]?.k === 'id' && /^(from|as)$/i.test(tokens[i + 1].v)) && eatWord('json'), distinct: eatWord('distinct'), where: [], group: [], order: [] };
  s.items = list(() => { const e = eat('*') ? { is: 'star' } : expr(1); return { e, as: eatWord('as') ? name() : undefined }; });
  needWord('from'); s.table = name(); if (eat('.')) { s.keyspace = s.table; s.table = name(); }
  if (eatWord('where')) do s.where.push(relation()); while (eatWord('and'));
  if (word('or')) no('OR, which CQL does not have');
  if (eatWord('group', 'by')) s.group = list(() => expr(1));
  if (eatWord('order', 'by')) s.order = list(() => { const n = name(); if (word('ann')) no('ORDER BY … ANN OF, a search for near vectors'); const desc = eatWord('desc'); if (!desc) eatWord('asc'); return { name: n, desc }; });
  if (eatWord('per', 'partition', 'limit')) s.each = whole();
  if (eatWord('limit')) s.limit = whole();
  eatWord('allow', 'filtering');
  if (is(';')) no('several statements at once');
  if (i < tokens.length) no(`${here()} at this place`);
  return s;
}

/** An expression as Cassandra writes it over a column without a name of its own; as a name, in letters. */
const printed = (e) => ({
  col: () => e.name, star: () => '*', num: () => e.v, bool: () => String(e.v), str: () => `'${e.v}'`, at: () => `${printed(e.a)}[${printed(e.key)}]`, bin: () => `${printed(e.a)} ${e.op} ${printed(e.b)}`, cast: () => `cast(${printed(e.a)} as ${e.to})`, hint: () => `(${e.to})${printed(e.a)}`,
  call: () => (e.name === 'count' && e.args[0]?.is !== 'col' ? 'count' : `${e.name}(${e.args.map(printed).join(', ')})`),
}[e.is] ?? (() => 'value'))();
const nameOf = (e) => (e.is === 'col' ? e.name : printed(e).replace(/\W+/g, '_').replace(/^_|_$/g, '') || 'value');
const each = (e, f) => { if (!e) return; f(e); [e.a, e.b, ...(e.args ?? [])].forEach((x) => each(x, f)); };
const RESULT = /^(count|min|max|sum|avg)$/;
const TIMES = /^(time|ts|timestamp|datetime)$|(_time|_at|_ts)$/;

/** What is written '2026-03-01 06:00+0100' in Cassandra, in milliseconds. */
function moment(v, say) {
  const [, day, time = '00:00', zone] = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d(?::\d\d(?:\.\d+)?)?))? ?(Z|[+-]\d\d(?::?\d\d)?)?$/i.exec(v) ?? []; if (!day) return undefined;
  if (!zone) say.hint(`Cassandra reads '${v}' in the time zone of its server. Here it is UTC.`);
  const ms = Date.parse(`${day}T${time}${zone && !/z/i.test(zone) ? zone.replace(/^(...):?(\d\d)?$/, (_, h, m) => `${h}:${m ?? '00'}`) : 'Z'}`);
  return Number.isNaN(ms) ? no(`the time '${v}'`) : ms;
}

export function fromCql(source, given = {}, say = () => {}) {
  const s = parse(source), mine = [...new Map((given.columns ?? []).filter(([, , t]) => !t || t.toLowerCase() === s.table.toLowerCase()).map((c) => [c[0], c])).values()], raw = new Map(mine.map(([n, t]) => [n, t]));
  const told = new Set(s.where.filter((r) => r.is === 'cmp' && r.b.is === 'bool').map((r) => r.a.name));
  const typeOf = (n) => (raw.has(n) ? family(raw.get(n)) : told.has(n) ? 'bool' : TIMES.test(n) ? 'timestamp' : undefined), isUuid = (n) => /uuid/i.test(raw.get(n));
  // The primary key. A time alone is not one: then the columns are those of another database.
  const required = mine.filter((c) => c[3]).map(([n]) => n), keys = isDay(typeOf(required[0])) ? [] : required;
  if (s.keyspace) say.hint(`The keyspace ${s.keyspace} is left out.`);

  /* ── values: { sql, type } ─────────────────────────────────────────────── */

  const now = (e) => e?.is === 'call' && e.name === 'now' && !e.args.length;
  const later = (a, op, d) => ({ sql: `${a.sql}${d.parts.map(([n, u]) => ` ${op} INTERVAL '${n} ${u}${n === 1 ? '' : 's'}'`).join('')}`, type: a.type });
  function call(e) {
    const { name, args: [x, y] } = e, at = () => (x ? value(x) : no(`${name}() without a value`));
    if (name === 'count') return { sql: x?.is === 'star' || x?.is === 'num' ? 'COUNT(*)' : `COUNT(${at().sql})`, type: 'int' };
    if (name === 'min' || name === 'max') { const c = at(); if (c.type === 'text') say.hint('Cassandra puts capitals before small letters.'); if (!c.type) say(`If ${printed(x)} is true or false, write BOOL_AND for MIN and BOOL_OR for MAX.`); return { sql: `${c.type === 'bool' ? { min: 'BOOL_AND', max: 'BOOL_OR' }[name] : name.toUpperCase()}(${c.sql})`, type: c.type }; }
    if (name === 'sum') return { sql: `COALESCE(SUM(${at().sql}), 0)`, type: x.type };
    if (name === 'avg') {
      const c = at(); if (!c.type) say.hint(`If ${printed(x)} holds whole numbers, Cassandra drops the fraction of the average.`);
      if (/num|dec/i.test(raw.get(x.name))) say.hint(`In Cassandra, the average of ${x.name} has only as many decimals as its values.`);
      return { sql: `COALESCE(${c.type === 'int' ? `TRUNC(AVG(${c.sql}))` : `AVG(${c.sql})`}, 0)`, type: c.type };
    }
    if (/^(to_?date|to_?timestamp|date_?of|to_?unix_?timestamp|unix_?timestamp_?of)$/.test(name)) {
      const how = name.replaceAll('_', ''), c = now(x) ? { sql: 'NOW()', type: 'timestamp' } : at();
      if (!now(x) && (/of$/.test(how) || isUuid(x.name))) no(`${name}(), the time inside a TIMEUUID`);
      if (how === 'todate') return { sql: now(x) ? 'CURRENT_DATE' : `CAST(${c.sql} AS date)`, type: 'date' };
      if (how === 'totimestamp' || how === 'dateof') return { sql: c.type === 'timestamp' ? c.sql : `CAST(${c.sql} AS timestamp)`, type: 'timestamp' };
      return { sql: `CAST(EXTRACT(EPOCH FROM ${c.sql}) * 1000 AS bigint)`, type: 'int' };
    }
    if (/^current_?(timestamp|date)$/.test(name)) return /date$/.test(name) ? { sql: 'CURRENT_DATE', type: 'date' } : { sql: 'NOW()', type: 'timestamp' };
    if (name === 'uuid') return { sql: 'GEN_RANDOM_UUID()', type: 'text' };
    if (name === 'floor' && y?.is === 'dur') {
      const [[n, u], more] = y.parts, step = { week: 6048e5, day: 864e5, hour: 36e5, minute: 6e4, second: 1e3 }[u]; if (more || !step) no(`floor() to ${n} ${u}s`);
      return { sql: bucket(at().sql, { step: n * step, late: 0 }), type: 'timestamp' };
    }
    if (/^(abs|exp|log|log10|round)$/.test(name)) { const c = at(); return { sql: `${name === 'log' ? 'LN' : name.toUpperCase()}(${c.sql})`, type: c.type }; }
    return no({
      now: 'now() as a TIMEUUID. Write toTimestamp(now()) for the time', token: 'token(), the place of a row among the servers', ttl: 'TTL(), as SQL does not keep when a value ends', writetime: 'WRITETIME(), as SQL does not keep when a value was written', maxwritetime: 'MAXWRITETIME(), as SQL does not keep when a value was written',
    }[name] ?? (/timeuuid/.test(name) ? `${name}(), a comparison with TIMEUUIDs` : `the function ${name}()`));
  }
  function cast(e) {
    const c = value(e.a), type = TYPE[e.to] ?? no(`CAST to ${e.to}`), to = family(type);
    if (to === 'text') { if (c.type !== 'text' && c.type !== 'int' && c.type !== 'bool' && c.type !== 'date') say.hint('Cassandra writes a time and a number with a fraction in another form as a text.'); return c.type === 'text' ? c : { sql: c.type === 'bool' ? `CASE WHEN ${c.sql} THEN 'true' WHEN NOT ${c.sql} THEN 'false' END` : `CAST(${c.sql} AS text)`, type: 'text' }; }
    if (to === c.type && (to !== 'number' || c.sql.startsWith('CAST'))) return c;
    return { sql: `CAST(${to === 'int' && c.type !== 'int' && c.type !== 'text' ? `TRUNC(${c.sql})` : c.sql} AS ${type})`, type: to };
  }
  function value(e) {
    if (e.is === 'col') return { sql: ident(e.name), type: typeOf(e.name) };
    if (e.is === 'num') return { sql: e.v, type: /^-?\d+$/.test(e.v) ? 'int' : 'number' };
    if (e.is === 'str' || e.is === 'uuid') return { sql: text(e.v), type: 'text' };
    if (e.is === 'bool') return { sql: String(e.v).toUpperCase(), type: 'bool' };
    if (e.is === 'null') return { sql: 'NULL' };
    if (e.is === 'call') return call(e);
    if (e.is === 'cast') return cast(e);
    if (e.is === 'hint') return isDay(family(e.to)) && e.a.is === 'str' ? as(family(e.to), e.a) : cast(e);
    if (e.is === 'at') { say(`${e.a.name} is read as JSON here. In SQL a map can be a table of its own.`); return { sql: `CAST(${ident(e.a.name)} AS jsonb) ->> ${e.key.is === 'str' ? text(e.key.v) : no('a key that is not a text')}`, type: 'json' }; }
    if (e.is === 'bin') {
      if (e.b.is === 'dur' && /[-+]/.test(e.op)) return later(value(e.a), e.op, e.b);
      const [a, b] = [e.a, e.b].map(value), wrap = (c, x, right) => (x.is === 'bin' && LEVEL[x.op] < LEVEL[e.op] + Number(right) ? `(${c.sql})` : c.sql);
      return { sql: `${wrap(a, e.a, false)} ${e.op} ${wrap(b, e.b, true)}`, type: a.type === b.type ? a.type : isNumber(a.type) && isNumber(b.type) ? 'number' : undefined };
    }
    return no(e.is === 'dur' ? 'a length of time by itself' : e.is === 'tuple' ? 'a tuple' : `${printed(e)} at this place`);
  }
  /** A value next to a column of this type. */
  function as(type, e) {
    const v = e.is === 'str' && (type === 'date' || type === 'timestamp' || (!type && /\d\d:\d\d.*(Z|[+-]\d{4})$/.test(e.v))) ? moment(e.v, type === 'date' ? { hint() {} } : say) : e.is === 'num' && type === 'timestamp' ? Number(e.v) : undefined;
    if (v !== undefined) return { sql: type === 'date' ? `DATE '${e.v.slice(0, 10)}'` : stamp(v), type: type ?? 'timestamp' };
    if (type === 'date' && e.is === 'num') no('a day written as a number');
    if (!type && Number(e.v) > 1e11) say(`If ${e.v} is a time in milliseconds, write ${stamp(Number(e.v))}.`);
    return value(e);
  }

  /* ── conditions ────────────────────────────────────────────────────────── */

  const fixed = new Set();
  const compare = (op, a, b) => {
    if (a.is === 'tuple') {
      // (a, b) > (1, 2) is a > 1 OR (a = 1 AND b > 2).
      if (b.is !== 'tuple' || a.list.length !== b.list.length) no('tuples of different lengths');
      const pairs = a.list.map((x, n) => [x, b.list[n]]); if (op === '=') return pairs.map(([x, y]) => compare('=', x, y)).join(' AND ');
      const or = pairs.map(([x, y], n) => [...pairs.slice(0, n).map(([p, q]) => compare('=', p, q)), compare(n < pairs.length - 1 ? op[0] : op, x, y)].join(' AND ')); return `(${or.map((x) => (/ AND /.test(x) ? `(${x})` : x)).join(' OR ')})`;
    }
    const x = value(a); if (b.is === 'null') no('a comparison with null');
    if (x.type === 'text' && /[<>]/.test(op) && op !== '<>') say.hint('Cassandra compares texts with capitals before small letters.');
    const y = as(x.type, b); return `${x.type === 'json' && b.is === 'num' ? `CAST(${x.sql} AS numeric)` : x.sql} ${op} ${y.sql}`;
  };
  const relation = (r) => {
    if (r.is === 'cmp') { if (r.op === '=') (r.a.list ?? [r.a]).forEach((x) => fixed.add(x.name)); return compare(r.op, r.a, r.b); }
    if (r.is === 'in' && r.a.is === 'tuple') return `(${r.list.map((x) => `(${compare('=', r.a, x)})`).join(' OR ')})`;
    if (r.is === 'in') { const x = value(r.a); return `${x.sql} IN (${r.list.map((v) => as(x.type, v).sql).join(', ')})`; }
    if (r.is === 'there') return `${value(r.a).sql} IS NOT NULL`;
    if (r.is === 'like') { say.hint('Whether LIKE looks at capitals depends on the index in Cassandra. Here it does.'); return `${value(r.a).sql} LIKE ${value(r.b).sql.replace(/[\\_]/g, '\\$&')}`; }
    const c = ident(r.a.name ?? no('CONTAINS on something other than a column')); say(`${r.a.name} is read as JSON here. In SQL a set, list or map can be an array or a table of its own.`);
    if (r.b.is !== 'str') no(`CONTAINS with something other than a text`);
    return r.key ? `CAST(${c} AS jsonb) ->> ${text(r.b.v)} IS NOT NULL` : `CAST(${c} AS text) LIKE ${text(`%${JSON.stringify(r.b.v).replace(/[\\%_]/g, '\\$&')}%`)}`;
  };
  const where = s.where.map(relation);

  /* ── the whole ─────────────────────────────────────────────────────────── */

  const known = mine.map(([n]) => n), star = s.items.some((x) => x.e.is === 'star'), named = (n) => (known.length ? known.map((name) => ({ e: { is: 'col', name } })) : no(`${n}, as the columns of ${s.table} are not known`));
  if (star && (s.items.length > 1 || s.json)) s.items = s.items.flatMap((x) => (x.e.is === 'star' ? named(s.json ? 'SELECT JSON *' : '* next to other columns') : [x]));
  const calls = (e) => { let found = false; each(e, (x) => { found ||= x.is === 'call' && RESULT.test(x.name); }); return found; };
  const results = s.items.some((x) => calls(x.e)), group = s.group.map(printed);
  const loose = (e) => { const l = new Set(); if (!group.includes(printed(e))) each(e, (x) => { if (x.is === 'col' && !group.includes(x.name)) l.add(x.name); }); return [...l]; };
  /** The columns after the partition key, as such a table is mostly sorted: the newest first. */
  const rest = (by) => keys.filter((k) => !by.includes(k) && !fixed.has(k)).map((k) => `${ident(k)}${isDay(typeOf(k)) || isUuid(k) ? ' DESC' : ''}`);
  const asSorted = (by, l) => say(`CQL gives the first rows as the table is sorted. That is taken to be ${l.join(', ')} for each ${by.join(', ')}. If CLUSTERING ORDER BY of the table says something else, change it here. If the partition key has more columns, add them.`);

  let first = s.each && { n: s.each, by: keys.slice(0, 1) }, { limit } = s;
  if (first && results) no('PER PARTITION LIMIT with a result over several rows');
  if (first && !keys.length) no(`PER PARTITION LIMIT, as the primary key of ${s.table} is not known`);
  // A column that is not in GROUP BY is that of the first row.
  if (group.length && !results && s.items.some((x) => star || loose(x.e).length)) first = { n: 1, by: s.group.map((g) => g.name ?? no('the first row of each step of time')) };
  if (first && first.by.every((k) => fixed.has(k))) { limit = Math.min(first.n, limit ?? Infinity); first = undefined; }

  const items = s.items.map((x) => {
    if (x.e.is === 'star') return ['*'];
    const as = x.as ?? nameOf(x.e), c = value(x.e), l = results && !calls(x.e) ? loose(x.e) : [];
    if (l.some((n) => !fixed.has(n))) no(`${l[0]} next to a result over several rows, where Cassandra gives that of the first row`);
    return [l.length ? `${c.type === 'bool' ? 'BOOL_OR' : 'MAX'}(${c.sql})` : c.sql, as];
  });
  if (s.json && s.distinct) no('SELECT JSON DISTINCT');
  if (s.json) { say.hint('Cassandra writes times and true and false in its own form in JSON.'); items.splice(0, items.length, [`JSON_BUILD_OBJECT(${items.map(([sql, as]) => `${text(as)}, ${sql}`).join(', ')})`, 'json']); }

  const q = { select: items, from: ident(s.table), where, group: first ? [] : s.group.map((g) => value(g).sql), distinct: s.distinct };
  let order = results && !group.length ? [] : s.order.filter((o) => !fixed.has(o.name)).map((o) => { if (typeOf(o.name) === 'text') say.hint('Cassandra sorts capitals before small letters.'); return `${ident(o.name)}${o.desc ? ' DESC' : ''}`; });
  // The columns that follow turn round with the ones that are named.
  if (order.length && !group.length) { if (keys.length) order.push(...keys.filter((k) => !fixed.has(k) && !s.order.some((o) => o.name === k)).map((k) => `${ident(k)}${s.order[0].desc ? ' DESC' : ''}`)); else say.hint(`Rows with the same ${s.order.at(-1).name} can come in another order.`); }
  const whole = keys.length > 0 && keys.every((k) => fixed.has(k));
  if (!order.length && !results && !group.length && !s.distinct && !whole && !first && fixed.size) {
    if (limit === undefined) say.hint('Cassandra gives the rows of a partition as the table is sorted. If you need that order, add an ORDER BY.');
    else if (keys.length > 1 && fixed.has(keys[0])) { order = rest([]); asSorted([keys[0]], order); } else say('LIMIT without ORDER BY gives the first rows as the table is sorted in Cassandra. Add the ORDER BY that the table has.');
  } else if (limit !== undefined && !order.length && !whole && (!results || group.length)) say.hint('Without ORDER BY, LIMIT gives any rows, here as in Cassandra.');
  if (!first) return render({ ...q, order, limit });
  const inner = rest(first.by), shown = !star ? items.map(([, as]) => [ident(as)]) : known.length ? known.map((n) => [ident(n)]) : [['*']];
  if (inner.length) asSorted(first.by, inner); else say(`${first.by.join(', ')} is taken for the whole primary key: there is one row for each.`);
  if (star && !known.length) say.hint('The result also has the column row_nr.');
  const nth = `ROW_NUMBER() OVER (PARTITION BY ${first.by.map(ident).join(', ')}${inner.length ? ` ORDER BY ${inner.join(', ')}` : ''}) AS row_nr`;
  return render({ select: shown, from: inside({ ...q, distinct: false, select: [...items, [nth]] }, 'r'), where: [`row_nr ${first.n === 1 ? '= 1' : `<= ${first.n}`}`], limit });
}
