/**
 * A MongoDB query as PostgreSQL's SQL. A collection becomes the table of its name.
 *
 * Stage by stage: each goes into the SELECT at hand while SQL's own order of
 * work allows it, and around it as a new one when not. A filter of MongoDB is
 * true or false, never NULL, so its opposite also finds the rows without a value.
 */
import { No, family } from './translatePlain.js';
import { parseMongoQuery } from './drivers/mongoQuery.js';

const no = (what) => { throw new No(what); };
const RESERVED = new Set('all analyze and any array as asc both case cast check collate column constraint create current_date current_time current_timestamp current_user default desc distinct do else end except false fetch for foreign from grant group having in initially intersect into is join left like limit not null offset on only or order outer primary references returning right select session_user some table then to trailing true union unique user using when where window with'.split(' '));
export const ident = (n) => (/^[a-z_][a-z0-9_]*$/.test(n) && !RESERVED.has(n) ? n : `"${String(n).replaceAll('"', '""')}"`);
export const text = (v) => `'${String(v).replaceAll("'", "''")}'`;
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const operator = (v) => (isObject(v) && Object.keys(v).length && Object.keys(v)[0].startsWith('$') ? Object.keys(v)[0] : undefined);

/** A plain value of a query as { sql, type }, or undefined. */
function literal(v) {
  if (v === null) return { sql: 'NULL', type: 'none' };
  if (typeof v === 'string') return { sql: text(v), type: 'text' };
  if (typeof v === 'number') return { sql: String(v), type: Number.isInteger(v) ? 'int' : 'number', v };
  if (typeof v === 'boolean') return { sql: v ? 'TRUE' : 'FALSE', type: 'bool', v };
  const [k] = Object.keys(v ?? {});
  if (k === '$date') {
    const t = new Date(isObject(v.$date) ? Number(v.$date.$numberLong) : v.$date); if (Number.isNaN(+t)) no(`the date ${JSON.stringify(v.$date)}`);
    return { sql: `TIMESTAMP '${t.toISOString().replace('T', ' ').replace(/(\.000)?Z$/, '')}'`, type: 'timestamp' };
  }
  if (k === '$oid' || k === '$uuid') return { sql: text(v[k]), type: 'text' };
  if (/^\$number(Long|Int|Double|Decimal)$/.test(k)) return { sql: String(v[k]), type: /Long|Int/.test(k) ? 'int' : 'number', v: Number(v[k]) };
  return undefined;
}

/** In an expression, a text that starts with $ is a field, not a text. */
const constant = (v) => (typeof v === 'string' && v.startsWith('$') ? undefined : literal(v));

const PARTS = { $year: 'YEAR', $month: 'MONTH', $dayOfMonth: 'DAY', $hour: 'HOUR', $minute: 'MINUTE', $isoWeek: 'WEEK', $dayOfYear: 'DOY', $isoDayOfWeek: 'ISODOW', $isoWeekYear: 'ISOYEAR' };
const COMPARE = { $eq: '=', $ne: '<>', $gt: '>', $gte: '>=', $lt: '<', $lte: '<=' };
const FORMAT = { Y: 'YYYY', m: 'MM', d: 'DD', H: 'HH24', M: 'MI', S: 'SS', L: 'MS', j: 'DDD', G: 'IYYY', V: 'IW', b: 'Mon', B: 'FMMonth', u: 'ID' };
const CAST = { $toString: ['TEXT', 'text'], $toInt: ['INTEGER', 'int'], $toLong: ['BIGINT', 'int'], $toDouble: ['DOUBLE PRECISION', 'number'], $toDecimal: ['NUMERIC', 'number'], $toBool: ['BOOLEAN', 'bool'], $toDate: ['TIMESTAMP', 'timestamp'] };
const NAMES = { string: '$toString', int: '$toInt', long: '$toLong', double: '$toDouble', decimal: '$toDecimal', bool: '$toBool', date: '$toDate' };

/** One SELECT being put together. */
class Select {
  constructor(ctx, table, outer) {
    this.ctx = ctx; this.outer = outer; this.vars = {};
    this.table = table; this.from = table && ident(table); this.as = undefined;
    this.cols = ctx.tables.get(table?.toLowerCase());
    this.where = []; this.joins = []; this.lookups = new Map(); this.made = undefined; this.added = new Map(); this.order = [];
    Object.assign(this, { keys: [], having: [], limit: undefined, offset: undefined, distinct: false, grouped: false, on: undefined, windowed: false });
  }

  /** Put what there is into brackets and start again around it. */
  wrap() {
    // The documents of a $lookup go along as columns of their own: m.name as m_name.
    const all = this.made ?? this.added, rows = this.made ? [...this.made].filter(([, e]) => e.row).map(([n, e]) => [n, e.row]) : [...this.lookups].filter(([, j]) => j.used && !j.hidden);
    const later = JSON.stringify(this.ctx.rest), listed = (x) => isObject(x) && !operator(x);
    const shut = this.ctx.rest.some((s) => s.$group || listed(s.$replaceRoot?.newRoot) || listed(s.$replaceWith) || (s.$project && !Object.values(s.$project).every((x) => x === 0)));
    // What no later step names is not needed, once one of them says which fields stay.
    if (shut) for (const n of [...all.keys()]) if (!rows.some(([r]) => r === n) && all.size > 1 && !new RegExp(`"\\$?${n.replace(/\W/g, '\\$&')}["._]`).test(later)) all.delete(n);
    const whole = rows.map(([n, j]) => {
      const known = this.ctx.tables.get(j.table?.toLowerCase());
      const names = known && (!shut || later.includes(`"$${n}"`)) ? [...known.keys()] : [...new Set([...later.matchAll(new RegExp(`"\\$?${n}\\.([\\w.]+)"`, 'g'))].map((m) => m[1]))];
      if (!known && !shut) no(`the documents of ${n} after this step, without knowing their columns`);
      all.delete(n); j.hidden = true;
      return [n, j, names.map((f) => { const e = j.select(f); all.set(`${n}_${f}`, e); return [f, e.type]; })];
    });
    const split = new Map();
    for (const [n, e] of [...all]) {
      if (!e.parts || !later.includes(`"$${n}.`) && !later.includes(`"${n}"`) && !later.includes(`"${n}.`)) continue;
      all.delete(n); split.set(n, [...e.parts].map(([p, x]) => { all.set(`${n}_${p}`, x); return [p, x]; }));
    }
    const sql = this.sql();
    const names = this.made ? [...this.made] : undefined;
    const before = this.made ? undefined : this.added;
    const as = `t${++this.ctx.next}`;
    const lookups = new Map(whole.map(([n, j, list]) => { const types = new Map(list); return [n, { ...j, hidden: false, used: true, as, all: list.map(([f]) => f), select: (f) => ({ sql: `${as}.${ident(`${n}_${f}`)}`, type: types.get(f) }) }]; }));
    Object.assign(this, { from: `(${sql})`, as, where: [], joins: [], lookups, order: [], keys: [], having: [], limit: undefined, offset: undefined, distinct: false, grouped: false, on: undefined });
    this.cols = names ? new Map(names.map(([n, e]) => [n, e.type])) : new Map([...(this.cols ?? []), ...[...before].map(([n, e]) => [n, e.type])]);
    this.split = new Map([...split].map(([n, l]) => [n, { sql: `${as}.*`, parts: new Map(l.map(([p, x]) => [p, { sql: `${as}.${ident(`${n}_${p}`)}`, type: x.type, count: x.count }])) }]));
    this.closed = !!names; this.made = undefined; this.added = new Map(); this.table = undefined; this.compound = undefined;
  }
  get cut() { return this.limit !== undefined || this.offset !== undefined; }
  /** A field as { sql, type }. */
  field(path) {
    const f = this.lookFor(path);
    if (f.sql && !this.ctx.required.has(f.col) && !f.count) this.ctx.open = true;
    return f;
  }
  lookFor(path) {
    const set = this.made ?? this.added;
    if (set.has(path)) return set.get(path);
    const [first, ...rest] = path.split('.');
    if (this.compound && first === '_id' && rest.length) return this.compound.get(rest.join('.')) ?? no(`the field ${path}, which the group does not have`);
    const doc = !this.made && this.split?.get(first); if (doc) return rest.length ? doc.parts.get(rest.join('.')) ?? { sql: 'NULL', type: 'none' } : doc;
    const join = this.lookups.get(first);
    if (join && !this.made) {
      if (!rest.length) return join.used ? { row: join, sql: join.as } : { list: join };
      if (!join.used) return { list: join, of: rest.join('.') };
      return join.select ? join.select(rest.join('.')) : no(`the field ${path}`);
    }
    if (this.made) {
      const whole = this.made.get(first);
      if (whole && rest.length) return whole.row ? whole.row.select(rest.join('.')) : whole.parts?.get(rest.join('.')) ?? this.json(whole, rest);
      return { sql: 'NULL', type: 'none' };   // a field that an earlier stage left out
    }
    const base = this.joins.length || this.outer || this.as ? `${ident(this.as ?? this.name())}.` : '';
    const known = this.cols && [...this.cols.keys()].find((c) => c === path);
    if (known || !rest.length) return { sql: base + ident(path), type: this.cols?.get(path), col: path };
    return this.json({ sql: base + ident(first) }, rest);
  }
  json(of, rest) {
    if (rest.some((r) => /^\d+$/.test(r))) no(`a position in a list (${rest.join('.')})`);
    this.ctx.say(`Fields inside ${of.sql.replace(/^.*\./, '').replaceAll('"', '')} are read from a JSON column of that name. Check that your table has one.`);
    return { sql: [of.sql, ...rest.slice(0, -1).map(text)].join('->') + `->>${text(rest.at(-1))}`, type: 'text', json: true };
  }
  name() { return this.alias ?? this.table; }

  /* ── values ────────────────────────────────────────────────────────────── */

  ex(e) {
    if (typeof e === 'string') {
      if (e.startsWith('$$')) {
        const [name, ...rest] = e.slice(2).split('.');
        if (name === 'NOW') return { sql: 'NOW()', type: 'timestamp' };
        if (name === 'ROOT' || name === 'CURRENT') return rest.length ? this.field(rest.join('.')) : { root: true, sql: '*' };
        if (name === 'REMOVE') return { sql: 'NULL', type: 'none' };
        for (let s = this; s; s = s.outer) if (name in s.vars) { const v = s.vars[name]; return rest.length ? v.at?.(rest.join('.')) ?? no(`$$${e.slice(2)}`) : v; }
        return no(`the variable $$${name}`);
      }
      return e.startsWith('$') ? this.field(e.slice(1)) : literal(e);
    }
    const plain = literal(e);
    if (plain) return plain;
    if (Array.isArray(e)) { const l = e.map((x) => this.ex(x)); return { sql: `ARRAY[${l.map((x) => x.sql).join(', ')}]`, items: l }; }
    const op = operator(e);
    if (!op) { const l = Object.entries(e).map(([k, v]) => [k, this.ex(v)]); return { sql: `json_build_object(${l.flatMap(([k, v]) => [text(k), v.sql]).join(', ')})`, parts: new Map(l) }; }
    const a = e[op], args = Array.isArray(a) ? a : [a], x = (i = 0) => this.value(args[i]);
    const each = (f) => args.map((_, i) => f(x(i)));
    const type = (l) => (l.every((y) => y.type === 'int') ? 'int' : l.every((y) => y.type === 'int' || y.type === 'number') ? 'number' : undefined);
    if (op === '$literal') return literal(a) ?? no('this $literal');
    if (COMPARE[op] || /^\$(and|or|not|in|regexMatch|setIsSubset|allElementsTrue|anyElementTrue)$/.test(op)) {
      const kept = this.ctx.open; this.ctx.open = false;
      const cond = this.yes({ $expr: e }), open = this.ctx.open; this.ctx.open = kept || open;
      // Where a condition is a value, it is false without its fields, not NULL.
      return { sql: open ? `CASE WHEN ${cond} THEN TRUE ELSE FALSE END` : cond, cond, type: 'bool', count: true };
    }
    if (op === '$toDate' && operator(a) === '$multiply') {
      // Seconds since 1970, made into the milliseconds that MongoDB counts in.
      const rest = a.$multiply.filter((y) => y !== 1000); if (rest.length === 1 && a.$multiply.length === 2) return { sql: `TO_TIMESTAMP(${this.value(rest[0]).sql})`, type: 'timestamp' };
    }
    if (op === '$toDouble' && operator(a) === '$trunc') { const r = this.halfUp(a.$trunc); if (r) return r; }
    if (CAST[op]) return this.cast(x(), op);
    if (op === '$convert') return a.onError !== undefined ? no('$convert with onError') : this.cast(this.value(a.input), NAMES[a.to] ?? no(`$convert to ${JSON.stringify(a.to)}`));
    if (PARTS[op]) return { sql: `EXTRACT(${PARTS[op]} FROM ${this.date(a)})`, type: 'int' };
    switch (op) {
      case '$add': {
        const l = each((y) => y), day = l.findIndex((y) => y.type === 'date' || y.type === 'timestamp');
        if (day >= 0) return { sql: [this.tight(l[day]), ...args.filter((_, i) => i !== day).map((y) => this.span(y))].join(' + '), type: 'timestamp', loose: true };
        this.perhapsDay(l, args);
        return { sql: l.map((y) => this.tight(y)).join(' + '), type: type(l), loose: true };
      }
      case '$subtract': {
        let [p, q] = [x(0), x(1)]; const isDay = (y) => y.type === 'date' || y.type === 'timestamp';
        if (isDay(p) && q.col && !q.type) q = this.taken(q, 'date'); else if (isDay(q) && p.col && !p.type) p = this.taken(p, 'date');
        const days = [p, q].map(isDay);
        if (days[0] && days[1]) return { sql: `EXTRACT(EPOCH FROM (${p.sql} - ${q.sql})) * 1000`, type: 'number', loose: true };
        if (days[0]) return { sql: `${this.tight(p)} - ${this.span(args[1])}`, type: 'timestamp', loose: true };
        this.perhapsDay([p, q], args);
        return { sql: `${this.tight(p)} - ${this.tight(q)}`, type: type([p, q]), loose: true };
      }
      case '$multiply': { const l = each((y) => y); return { sql: l.map((y) => this.tight(y)).join(' * '), type: type(l), loose: true }; }
      case '$divide': {
        const [p, q] = [x(0), x(1)];
        // Two whole numbers keep their fraction in MongoDB.
        const whole = p.type !== 'number' && q.type !== 'number';
        return { sql: `${whole ? `CAST(${p.sql} AS DOUBLE PRECISION)` : this.tight(p)} / ${this.tight(q)}`, type: 'number', loose: true };
      }
      case '$mod': return { sql: `${this.tight(x(0))} % ${this.tight(x(1))}`, type: type([x(0), x(1)]), loose: true };
      case '$abs': case '$ceil': case '$floor': case '$sqrt': case '$exp': case '$ln': return { sql: `${op.slice(1).toUpperCase()}(${x().sql})`, type: /ceil|floor/.test(op) ? 'int' : /abs/.test(op) ? x().type : 'number', whole: /ceil|floor/.test(op) };
      case '$log10': return { sql: `LOG(${x().sql})`, type: 'number' };
      case '$pow': return { sql: `POWER(${x(0).sql}, ${x(1).sql})`, type: 'number' };
      case '$round': case '$trunc': {
        const same = op === '$trunc' && this.halfUp(args); if (same) return same;
        const n = args.length > 1 ? args[1] : 0; if (!Number.isInteger(n)) no(`${op} to a number of places that is worked out`);
        if (op === '$round') this.ctx.say.hint('MongoDB rounds a half to the even number, 2.5 to 2; SQL rounds it to 3.');
        const v = x(), as = v.sql;
        return { sql: `${op.slice(1).toUpperCase()}(${n && !/^CAST\(.* AS NUMERIC\)$/.test(as) ? `CAST(${as} AS NUMERIC)` : as}${n ? `, ${n}` : ''})`, type: n ? 'number' : 'int', whole: !n };
      }
      case '$concat': return { sql: each((y) => (y.type === 'text' || !y.type ? this.tight(y) : `CAST(${y.sql} AS TEXT)`)).join(' || '), type: 'text', loose: true };
      // Of nothing, these make an empty text.
      case '$toLower': case '$toUpper': return { sql: this.filled(`${op === '$toLower' ? 'LOWER' : 'UPPER'}(${this.textOf(x())})`, x()), type: 'text' };
      case '$substrCP': case '$substr': case '$substrBytes': { const from = x(1), len = x(2); return { sql: this.filled(`SUBSTRING(${this.textOf(x())}, ${from.v === undefined ? `${this.tight(from)} + 1` : from.v + 1}${len.v < 0 ? '' : `, ${len.sql}`})`, x()), type: 'text' }; }
      case '$strLenCP': return { sql: `LENGTH(${this.textOf(x())})`, type: 'int' };
      case '$strLenBytes': return { sql: `OCTET_LENGTH(${this.textOf(x())})`, type: 'int' };
      case '$trim': case '$ltrim': case '$rtrim': { const v = this.value(a.input); return { sql: a.chars === undefined || a.chars === ' ' ? `${op.slice(1).toUpperCase()}(${v.sql})` : `${op === '$trim' ? 'BTRIM' : op.slice(1).toUpperCase()}(${v.sql}, ${this.value(a.chars).sql})`, type: 'text' }; }
      case '$replaceAll': return { sql: `REPLACE(${['input', 'find', 'replacement'].map((k) => this.value(a[k]).sql).join(', ')})`, type: 'text' };
      case '$split': return { sql: `STRING_TO_ARRAY(${x(0).sql}, ${x(1).sql})`, split: [x(0), x(1)] };
      case '$indexOfCP': return args.length > 2 ? no('$indexOfCP from a place') : { sql: `POSITION(${x(1).sql} IN ${x(0).sql}) - 1`, type: 'int', loose: true };
      case '$ifNull': { const l = each((y) => y).filter((y) => y.sql !== 'NULL'); if (l.length === 1) return l[0]; return { sql: `COALESCE(${l.map((y) => y.sql).join(', ')})`, type: l.map((y) => y.type).find((t) => t && t !== 'none') }; }
      case '$cond': {
        const [c, yes, other] = Array.isArray(a) ? a : [a.if, a.then, a.else]; const [p, q] = [this.value(yes), this.value(other)];
        return { sql: `CASE WHEN ${this.yes({ $expr: c })} THEN ${p.sql} ELSE ${q.sql} END`, type: p.type === 'none' ? q.type : p.type };
      }
      case '$switch': {
        const l = a.branches.map((b) => [this.yes({ $expr: b.case }), this.value(b.then)]);
        return { sql: `CASE ${l.map(([c, v]) => `WHEN ${c} THEN ${v.sql}`).join(' ')}${a.default === undefined ? '' : ` ELSE ${this.value(a.default).sql}`} END`, type: l.map(([, v]) => v.type).find((t) => t && t !== 'none') };
      }
      case '$cmp': return { sql: `CASE WHEN ${this.yes({ $expr: { $gt: a } })} THEN 1 WHEN ${this.yes({ $expr: { $lt: a } })} THEN -1 ELSE 0 END`, type: 'int' };
      case '$max': case '$min': case '$sum': case '$avg': {
        if (args.length === 1 && typeof a === 'string') { const v = this.field(a.slice(1)); if (v.list) return this.over(v, op); no(`${op} over a list`); }
        const l = (args.length === 1 && Array.isArray(args[0]) ? args[0] : args).map((y) => this.value(y));
        if (op === '$sum') return { sql: l.map((y) => `COALESCE(${y.sql}, 0)`).join(' + '), type: type(l), loose: true };
        if (op === '$avg') return no('$avg over several fields');
        return { sql: `${op === '$max' ? 'GREATEST' : 'LEAST'}(${l.map((y) => y.sql).join(', ')})`, type: l[0].type };
      }
      case '$size': {
        const v = this.ex(args[0]);
        if (v.list) return this.over(v, '$size');
        if (v.set) return { sql: `COUNT(DISTINCT ${v.set})`, type: 'int' };
        if (v.items) return { sql: String(v.items.length), type: 'int', v: v.items.length };
        return { sql: `CARDINALITY(${v.sql})`, type: 'int' };
      }
      case '$filter': {
        const { list: j, of } = this.ex(a.input); if (!j || of) no('$filter, except of what $lookup found');
        // The fields of this row need their table's name inside the other query.
        const keep = this.vars; this.vars = { ...keep, [a.as ?? 'this']: { at: (f) => j.select(f), root: true } }; this.alias ??= this.as ?? this.table; this.joins.push(null);
        try { const made = { ...j, conds: [...j.conds, this.yes({ $expr: a.cond })] }; made.where = () => ` WHERE ${made.conds.map(bracket).join(' AND ')}`; return { list: made }; } finally { this.joins.pop(); this.vars = keep; }
      }
      case '$first': case '$last': case '$arrayElemAt': {
        const v = this.ex(args[0]), at = op === '$first' ? 0 : op === '$last' ? -1 : args[1];
        if (!Number.isInteger(at)) no('$arrayElemAt at a place that is worked out');
        if (v.list) return at !== 0 ? no(`${op} of what $lookup found`) : v.of ? this.over(v, '$first') : { one: v.list };
        if (v.split) return at >= 0 ? { sql: `NULLIF(SPLIT_PART(${v.split[0].sql}, ${v.split[1].sql}, ${at + 1}), '')`, type: 'text' } : no('the last part of a $split');
        if (at < 0) no(`${op} of a list`);
        return { sql: `(${v.sql})[${at + 1}]`, type: v.items?.[0].type };
      }
      case '$dateToString': {
        const f = a.format ?? '%Y-%m-%dT%H:%M:%S.%LZ'; if (a.timezone && !/^(UTC|GMT|Z|\+00:?00)$/.test(a.timezone)) no('$dateToString in a time zone');
        const out = f.replace(/%(.)|[A-Za-z]+/g, (m, c) => (c === undefined ? `"${m}"` : c === '%' ? '%' : FORMAT[c] ?? no(`$dateToString with %${c}`)));
        const sql = `TO_CHAR(${this.date(a.date)}, ${text(out)})`;
        return { sql: a.onNull === undefined ? sql : `COALESCE(${sql}, ${this.value(a.onNull).sql})`, type: 'text' };
      }
      case '$dateTrunc': {
        if (a.timezone) no('$dateTrunc in a time zone');
        if (a.binSize && a.binSize !== 1) { const u = { second: 1, minute: 60, hour: 3600, day: 86400 }[a.unit] ?? no(`$dateTrunc by ${a.binSize} ${a.unit}s`); return { sql: `DATE_BIN(INTERVAL '${a.binSize} ${a.unit}s', ${this.date(a.date)}, TIMESTAMP '2000-01-01 00:00:00')`, type: 'timestamp', u }; }
        if (a.unit === 'week' && !/^mon/i.test(a.startOfWeek ?? '')) { if (a.startOfWeek && !/^sun/i.test(a.startOfWeek)) no('$dateTrunc with this first day of the week'); return { sql: `DATE_TRUNC('week', ${this.date(a.date)} + INTERVAL '1 day') - INTERVAL '1 day'`, type: 'timestamp', loose: true }; }
        return { sql: `DATE_TRUNC(${text(this.unit(a.unit))}, ${this.date(a.date)})`, type: 'timestamp' };
      }
      case '$dateAdd': case '$dateSubtract': {
        if (a.timezone) no(`${op} in a time zone`);
        const n = this.value(a.amount), s = op === '$dateAdd' ? '+' : '-', u = this.unit(a.unit);
        const by = n.v === undefined ? `${this.tight(n)} * INTERVAL '1 ${u}'` : `INTERVAL '${Math.abs(n.v)} ${u}${Math.abs(n.v) === 1 ? '' : 's'}'`;
        return { sql: `${this.date(a.startDate)} ${n.v < 0 ? (s === '+' ? '-' : '+') : s} ${by}`, type: 'timestamp', loose: true };
      }
      case '$dateDiff': {
        if (a.timezone) no('$dateDiff in a time zone');
        const [p, q] = [this.date(a.startDate), this.date(a.endDate)], u = this.unit(a.unit);
        const y = `EXTRACT(YEAR FROM ${q}) - EXTRACT(YEAR FROM ${p})`;
        if (u === 'year') return { sql: y, type: 'int', loose: true };
        if (u === 'month') return { sql: `(${y}) * 12 + EXTRACT(MONTH FROM ${q}) - EXTRACT(MONTH FROM ${p})`, type: 'int', loose: true };
        if (u === 'day') return { sql: `CAST(${q} AS DATE) - CAST(${p} AS DATE)`, type: 'int', loose: true };
        const n = { hour: 3600, minute: 60, second: 1 }[u] ?? no(`$dateDiff in ${a.unit}s`);
        const s = `EXTRACT(EPOCH FROM (DATE_TRUNC('${u}', ${q}) - DATE_TRUNC('${u}', ${p})))`;
        return { sql: n === 1 ? s : `${s} / ${n}`, type: 'int', loose: true };
      }
      case '$dayOfWeek': return { sql: `EXTRACT(DOW FROM ${this.date(a)}) + 1`, type: 'int', loose: true };
      case '$second': return { sql: `FLOOR(EXTRACT(SECOND FROM ${this.date(a)}))`, type: 'int' };
      case '$millisecond': return { sql: `CAST(EXTRACT(MILLISECOND FROM ${this.date(a)}) AS INTEGER) % 1000`, type: 'int', loose: true };
      case '$week': return no('$week, which counts from Sunday. Use $isoWeek');
      case '$dateFromString': {
        if (a.format) return { sql: `TO_TIMESTAMP(${this.value(a.dateString).sql}, ${text(a.format.replace(/%(.)/g, (m, c) => FORMAT[c] ?? no(`$dateFromString with %${c}`)))})`, type: 'timestamp' };
        return this.cast(this.value(a.dateString), '$toDate');
      }
      case '$dateFromParts': { const p = ['year', 'month', 'day'].map((k) => (a[k] === undefined ? '1' : this.value(a[k]).sql)); if (a.hour !== undefined || a.minute !== undefined) no('$dateFromParts with a time'); return { sql: `MAKE_DATE(${p.join(', ')})`, type: 'date' }; }
      case '$sortArray': {
        const v = this.ex(a.input), way = a.sortBy; if (typeof way !== 'number' || !v.of) no('$sortArray');
        const by = (y) => `${y}${way < 0 ? ' DESC NULLS LAST' : ' NULLS FIRST'}`, of = v.set ?? v.pushed.sql;
        return { ...v, sql: `ARRAY_AGG(${v.set ? 'DISTINCT ' : ''}${of} ORDER BY ${by(of)})`, sorted: by(v.set ? v.text : of) };
      }
      case '$reduce': {
        // The usual way to put texts together: the separator goes between, not before the first.
        const l = a.initialValue === '' && operator(a.in) === '$concat' ? a.in.$concat : [], cond = l.length === 3 && operator(l[1]) === '$cond' ? (Array.isArray(l[1].$cond) ? l[1].$cond : [l[1].$cond.if, l[1].$cond.then, l[1].$cond.else]) : [];
        const sep = JSON.stringify(cond[0]) === '{"$eq":["$$value",""]}' && cond[1] === '' ? cond[2] : undefined;
        if (l[0] !== '$$value' || !(l[2] === '$$this' || JSON.stringify(l[2]) === '{"$toString":"$$this"}') || typeof sep !== 'string' || sep.startsWith('$')) no('$reduce, except to put texts together');
        const v = this.ex(a.input);
        if (v.of) return { sql: `STRING_AGG(${v.of}, ${text(sep)}${v.sorted ? ` ORDER BY ${v.sorted}` : ''})`, type: 'text' };
        return v.list ? no('$reduce over what $lookup found') : { sql: `ARRAY_TO_STRING(${v.sql}, ${text(sep)})`, type: 'text' };
      }
      case '$rand': return { sql: 'RANDOM()', type: 'number' };
      case '$let': {
        const keep = this.vars; const vars = Object.fromEntries(Object.entries(a.vars).map(([k, v]) => [k, this.ex(v)]));
        for (const v of Object.values(vars)) if (v.row) v.at = v.row.select;
        this.vars = { ...keep, ...vars };
        try { return this.ex(a.in); } finally { this.vars = keep; }
      }
      case '$getField': return typeof a === 'string' ? this.field(a) : a.input === undefined || a.input === '$$CURRENT' || a.input === '$$ROOT' ? this.field(a.field) : this.json(this.ex(a.input), [a.field]);
      case '$mergeObjects': return no('$mergeObjects');
      default: return no(op);
    }
  }
  /** Half away from zero, spelled out: what ROUND does in SQL. */
  halfUp(args) {
    const [sum, n = 0] = Array.isArray(args) ? args : [args], half = operator(sum) === '$add' && sum.$add, h = 0.5 * 10 ** -n;
    if (!half) return undefined;
    const x = operator(half[0]) === '$toDecimal' ? half[0].$toDecimal : half[0];
    if (JSON.stringify(half[1]) !== JSON.stringify({ $cond: [{ $lt: [x, 0] }, -h, h] })) return undefined;
    const v = this.value(x);
    return { sql: n ? `ROUND(CAST(${v.sql} AS NUMERIC), ${n})` : `ROUND(${v.sql})`, type: n ? 'number' : 'int', whole: !n };
  }
  /** A column of unknown type that is used like one of a certain type. */
  taken(v, as) {
    this.ctx.say(`${v.col} is taken for a ${as} column. Its type is not known.`);
    return { ...v, type: as === 'date' ? 'timestamp' : 'bool' };
  }
  /** Whole seconds or more beside a column of unknown type look like time added to a date. */
  perhapsDay(l, args) {
    const ms = (e) => constant(e)?.v ?? (operator(e) === '$multiply' ? e.$multiply.reduce((n, x) => n * (constant(x)?.v ?? 1), 1) : 0);
    if (l.some((y) => y.col && !y.type) && args.some((e) => ms(e) >= 1000 && ms(e) % 1000 === 0)) this.ctx.say('If this is a date with milliseconds added to it, write INTERVAL in SQL. The type of the column is not known.');
  }
  /** Milliseconds beside a date: { $multiply: ["$hours", 3600000] } is a number of hours. */
  span(e) {
    const v = this.value(e); if (v.v !== undefined) return span(v.v);
    const factors = operator(e) === '$multiply' ? e.$multiply : [e], ms = factors.reduce((n, x) => n * (constant(x)?.v ?? 1), 1);
    const [unit, n] = UNITS.find(([, u]) => ms % u === 0) ?? UNITS.at(-1), rest = factors.filter((x) => constant(x)?.v === undefined);
    const of = rest.length === 1 ? this.tight(this.value(rest[0])) : `(${rest.map((x) => this.tight(this.value(x))).join(' * ')})`;
    return `${of} * ${ms === n ? '' : `${ms / n} * `}INTERVAL '1 ${unit}'`;
  }
  /** One value, not a list or a whole document. */
  value(e) { const v = this.ex(e); if (v.one) no('the first document that $lookup found, as a value'); if (v.list) no('the list that $lookup made, as a value'); if (v.root || v.row) no('a whole document as a value'); if (v.set) no('$addToSet, except to count it'); return v; }
  tight(v) { return v.loose ? `(${v.sql})` : v.sql; }
  textOf(v) { return v.type && v.type !== 'text' && v.type !== 'none' ? `CAST(${v.sql} AS TEXT)` : v.sql; }
  filled(sql, v) { return /^'/.test(v.sql) || this.ctx.required.has(v.col) ? sql : `COALESCE(${sql}, '')`; }
  unit(u) { return /^(year|quarter|month|week|day|hour|minute|second|millisecond)$/.test(u) ? u : no(`the unit ${JSON.stringify(u)}`); }
  date(e) { const v = this.value(isObject(e) && 'date' in e ? (e.timezone ? no('a time zone') : e.date) : e); return v.loose ? `(${v.sql})` : v.sql; }
  cast(v, op) {
    const [name, type] = CAST[op];
    if (v.type === type && !v.whole) return v;
    if (op === '$toDate' && (v.type === 'int' || v.type === 'number')) return { sql: `TO_TIMESTAMP(${this.tight(v)} / 1000.0)`, type };
    if (op === '$toDate' && v.type === 'date') return { ...v, type };
    if (/^\$to(Long|Double|Decimal)$/.test(op) && /^(date|timestamp)$/.test(v.type)) return { sql: `${op === '$toLong' ? 'CAST(' : ''}EXTRACT(EPOCH FROM ${v.sql}) * 1000${op === '$toLong' ? ' AS BIGINT)' : ''}`, type, loose: op !== '$toLong' };
    if ((op === '$toInt' || op === '$toLong') && v.type !== 'text' && v.type !== 'bool' && !v.whole) return { sql: `CAST(TRUNC(${v.sql}) AS ${name})`, type };
    if (op === '$toString' && (v.type === 'timestamp' || v.type === 'date')) return { sql: `TO_CHAR(${v.sql}, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`, type };
    return { sql: `CAST(${v.sql} AS ${name})`, type };
  }
  /** What was found by a $lookup, without spreading it out: a query of its own. */
  over(v, op) {
    const j = v.list, source = j.source.replace(/^LATERAL /, '');
    if (op === '$size') return { sql: `(SELECT COUNT(*) FROM ${source}${j.where()})`, type: 'int', loose: false };
    const f = j.select(v.of ?? no(`${op} of whole documents`));
    if (op === '$first') return { sql: `(SELECT ${f.sql} FROM ${source}${j.where()} LIMIT 1)`, type: f.type };
    const s = `(SELECT ${op.slice(1).toUpperCase()}(${f.sql}) FROM ${source}${j.where()})`;
    return { sql: op === '$sum' ? `COALESCE(${s}, 0)` : s, type: op === '$avg' ? 'number' : f.type };
  }

  /* ── filters ───────────────────────────────────────────────────────────── */

  /** SQL that holds exactly when the filter matches, or with `want` false, when it does not. */
  yes(f, want = true) {
    const list = Object.entries(f).map(([k, v]) => this.test(k, v, want));
    if (!list.length) return want ? 'TRUE' : 'FALSE';
    return want ? join(list, 'AND') : join(list, 'OR');
  }
  test(k, v, want) {
    if (k === '$and' || k === '$or') return join(v.map((x) => this.yes(x, want)), (k === '$and') === want ? 'AND' : 'OR');
    if (k === '$nor') return join(v.map((x) => this.yes(x, !want)), want ? 'AND' : 'OR');
    if (k === '$expr') return this.holds(v, want);
    if (k === '$comment') return want ? 'TRUE' : 'FALSE';
    if (k.startsWith('$')) no(k);
    const c = this.field(k);
    if (c.list) {
      const size = isObject(v) ? v : { $eq: v };
      const some = 'EXISTS', q = c.list.lateral ? `(${c.list.sql})` : `(SELECT 1 FROM ${c.list.source}${c.list.where()})`;
      if (!c.of && ((Array.isArray(size.$ne) && !size.$ne.length))) return `${want ? '' : 'NOT '}${some} ${q}`;
      if (!c.of && ((Array.isArray(size.$eq) && !size.$eq.length) || size.$size === 0)) return `${want ? 'NOT ' : ''}${some} ${q}`;
      no(`a filter on ${k}, which $lookup made`);
    }
    if (c.row && v !== null && !('$exists' in (v ?? {})) && !('$ne' in (v ?? {}))) no(`a filter on the whole of ${k}`);
    if (c.row) return this.ops(c.row.key(), v === null ? { $eq: null } : v, want);
    return this.ops(c, operator(v) && !literal(v) ? v : { $eq: v }, want);
  }
  ops(c, v, want) {
    const none = `${c.sql} IS NULL`, some = `${c.sql} IS NOT NULL`;
    const must = this.ctx.required.has(c.col);
    const orNone = (sql) => (must ? sql : `(${sql} OR ${none})`);
    const list = Object.entries(v).filter(([k]) => k !== '$options').map(([k, x]) => {
      const lit = Array.isArray(x) ? undefined : literal(x);
      const side = lit && c.json && lit.type !== 'text' && lit.type !== 'none' ? `CAST(${c.sql} AS ${{ int: 'NUMERIC', number: 'NUMERIC', bool: 'BOOLEAN', timestamp: 'TIMESTAMP' }[lit.type]})` : this.tight(c);
      const yes = k === '$ne' || k === '$nin' ? !want : want;
      switch (k) {
        case '$eq': case '$ne':
          if (x instanceof RegExp) no('a regular expression');
          if (!lit) no(`${k} with ${Array.isArray(x) ? 'a list' : 'a document'}`);
          if (x === null) return yes ? none : some;
          if (lit.type === 'bool' && c.type === 'bool') return yes ? (x ? c.sql : `NOT ${c.sql}`) : orNone(x ? `NOT ${c.sql}` : c.sql);
          return yes ? `${side} = ${lit.sql}` : orNone(`${side} <> ${lit.sql}`);
        case '$gt': case '$gte': case '$lt': case '$lte': {
          if (!lit || x === null) no(`${k} with this value`);
          const flip = { '>': '<=', '>=': '<', '<': '>=', '<=': '>' };
          return want ? `${side} ${COMPARE[k]} ${lit.sql}` : orNone(`${side} ${flip[COMPARE[k]]} ${lit.sql}`);
        }
        case '$in': case '$nin': {
          if (!Array.isArray(x)) no(`${k} without a list`);
          const items = x.filter((y) => y !== null).map((y) => literal(y) ?? no(`${k} with ${isObject(y) ? 'a pattern or a document' : 'a list'}`)), withNone = x.includes(null);
          const cast = c.json && items[0] && items[0].type !== 'text' ? `CAST(${c.sql} AS NUMERIC)` : this.tight(c);
          const is = items.length ? `${cast} ${yes ? '' : 'NOT '}IN (${items.map((i) => i.sql).join(', ')})` : yes ? 'FALSE' : 'TRUE';
          if (yes) return withNone ? (items.length ? `(${is} OR ${none})` : none) : is;
          return withNone ? (items.length ? `(${is} AND ${some})` : some) : items.length ? orNone(is) : 'TRUE';
        }
        case '$exists': return (!!x) === want ? some : none;
        case '$not': return this.ops(c, operator(x) ? x : no('$not with this'), !want);
        case '$regex': return this.like(c, x, v.$options ?? '', want, orNone);
        case '$mod': return want ? `${this.tight(c)} % ${x[0]} = ${x[1]}` : orNone(`${this.tight(c)} % ${x[0]} <> ${x[1]}`);
        case '$size': if (c.set) return `COUNT(DISTINCT ${c.set}) ${want ? '=' : '<>'} ${x}`;
          return want ? `CARDINALITY(${c.sql}) = ${x}` : orNone(`CARDINALITY(${c.sql}) <> ${x}`);
        default: return no(k);
      }
    });
    return want ? join(list, 'AND') : join(list, 'OR');
  }
  /** A pattern that LIKE can say is a LIKE: every database has that. */
  like(c, pattern, options, want, orNone) {
    if (typeof pattern !== 'string') no('this $regex');
    const any = options.includes('i'), not = want ? '' : 'NOT ';
    if (/[xu]/.test(options)) no(`$regex with the option ${options}`);
    const bare = /^(\^)?((?:[^\\.*+?()[\]{}|^$]|\\[^A-Za-z0-9]|\.\*)*)(\$)?$/.exec(pattern);
    const of = this.textOf(c);
    if (bare && !options.includes('m')) {
      const [, start, middle, end] = bare;
      const body = middle.split('.*').map((p) => p.replace(/\\(.)/g, '$1').replace(/[\\%_]/g, '\\$&')).join('%');
      if (start && end && !body.includes('%') && !any) return want ? `${of} = ${text(body.replace(/\\(.)/g, '$1'))}` : orNone(`${of} <> ${text(body.replace(/\\(.)/g, '$1'))}`);
      const p = `${start ? '' : '%'}${body}${end ? '' : '%'}`.replace(/%{2,}/g, '%');
      const sql = `${of} ${not}${any ? 'ILIKE' : 'LIKE'} ${text(p)}`;
      return want ? sql : orNone(sql);
    }
    const sql = `${of} ${want ? '' : '!'}~${any ? '*' : ''} ${text(pattern)}`;
    return want ? sql : orNone(sql);
  }
  /** The same for an expression, where NULL is a value: the lowest one, equal to itself. */
  holds(e, want) {
    const was = this.ctx.open;
    const op = operator(e), a = e?.[op], args = Array.isArray(a) ? a : [a];
    if (op === '$and' || op === '$or') return join(args.map((x) => this.holds(x, want)), (op === '$and') === want ? 'AND' : 'OR');
    if (op === '$not') return this.holds(args[0], !want);
    if (COMPARE[op]) {
      let [p, q] = args.map((x) => this.ex(x)); let sign = COMPARE[op];
      if ((p.list || q.list) && [p, q].some((y) => y.items?.length === 0)) return this.test(args[p.list ? 0 : 1].slice(1), { [op]: [] }, want);
      if (p.list || q.list || p.root || q.root || p.set || q.set || p.row || q.row) no(`${op} with a list or a document`);
      if (p.v !== undefined || /^'|^TIMESTAMP '|^NULL$/.test(p.sql)) { [p, q] = [q, p]; sign = { '<': '>', '>': '<', '<=': '>=', '>=': '<=' }[sign] ?? sign; }
      if (!want) sign = { '=': '<>', '<>': '=', '<': '>=', '>=': '<', '>': '<=', '<=': '>' }[sign];
      const l = this.tight(p), r = this.tight(q), some = `${p.sql} IS NOT NULL`, none = `${p.sql} IS NULL`;
      if (q.sql === 'NULL') this.ctx.open = was;
      if (q.sql === 'NULL') return { '=': none, '<>': some, '>': some, '<=': none, '<': 'FALSE', '>=': 'TRUE' }[sign];
      const must = this.ctx.required.has(p.col) || p.count, fixed = q.v !== undefined || /^'|^TIMESTAMP '|^NOW\(\)$/.test(q.sql) || this.ctx.required.has(q.col) || q.count;
      if (q.type === 'bool' && p.cond) return this.holds(args.find((x) => operator(x)), q.v === (sign === '='));
      if (sign === '=') return fixed || must ? `${l} = ${r}` : `${l} IS NOT DISTINCT FROM ${r}`;
      if (sign === '<>') return fixed && must ? `${l} <> ${r}` : `${l} IS DISTINCT FROM ${r}`;
      const low = sign.startsWith('<');
      const extra = low ? (must ? undefined : sign === '<' && !fixed ? `(${none} AND ${q.sql} IS NOT NULL)` : none) : (fixed ? undefined : sign === '>' && !must ? `(${q.sql} IS NULL AND ${some})` : `${q.sql} IS NULL`);
      return extra ? `(${l} ${sign} ${r} OR ${extra})` : `${l} ${sign} ${r}`;
    }
    if (op === '$in') {
      const list = this.ex(args[1]), p = this.value(args[0]);
      if (!list.items) return no('$in with a list that is a field');
      const is = `${this.tight(p)} IN (${list.items.map((y) => y.sql).join(', ')})`;
      return want ? is : `(NOT ${is} OR ${p.sql} IS NULL)`;
    }
    if (op === '$regexMatch') { const c = this.value(a.input); const p = isObject(a.regex) ? a.regex : { $regex: a.regex, $options: a.options }; return this.like(c, p.$regex, p.$options ?? '', want, (sql) => `(${sql} OR ${c.sql} IS NULL)`); }
    if (typeof e === 'boolean') return e === want ? 'TRUE' : 'FALSE';
    let v = this.value(e);
    if (v.col && !v.type) v = this.taken(v, 'yes/no');
    // Anything but false, 0 and nothing is a yes.
    if (v.type === 'bool') return want ? v.sql : `(NOT ${this.tight(v)} OR ${v.sql} IS NULL)`;
    if (v.type === 'int' || v.type === 'number') return want ? `${this.tight(v)} <> 0` : `(${this.tight(v)} = 0 OR ${v.sql} IS NULL)`;
    return want ? `${v.sql} IS NOT NULL` : `${v.sql} IS NULL`;
  }

  /* ── stages ────────────────────────────────────────────────────────────── */

  stage(s) {
    const op = operator(s) ?? no('a stage without a name'); const v = s[op];
    if (Object.keys(s).length !== 1) no(`a stage with several names: ${Object.keys(s).join(', ')}`);
    switch (op) {
      case '$match': {
        if (this.cut || this.distinct || this.windowed) this.wrap();
        if (this.on) this.wrap();
        const parts = Object.entries(v).map(([k, x]) => this.test(k, x, true));
        (this.grouped ? this.having : this.where).push(...parts);
        return;
      }
      case '$sort': {
        if (this.cut) this.wrap();
        this.order = this.by(v);
        return;
      }
      case '$limit': if (this.on) this.wrap(); this.limit = Math.min(this.limit ?? Infinity, this.num(v, op)); return;
      case '$skip': if (this.cut || this.on) this.wrap(); this.offset = this.num(v, op); return;
      case '$sample': if (this.cut || this.on) this.wrap(); this.order = [{ sql: 'RANDOM()', plain: true }]; this.limit = this.num(v.size, op); return;
      case '$project': return this.project(v);
      case '$set': case '$addFields': return this.add(v);
      case '$unset': {
        const names = Array.isArray(v) ? v : [v];
        if (names.every((n) => this.lookups.has(n) && !this.made)) { names.forEach((n) => { this.lookups.get(n).hidden = true; }); return; }
        return this.project(Object.fromEntries(names.map((n) => [n, 0])));
      }
      case '$group': return this.group(v);
      case '$count': if (this.grouped || this.cut || this.distinct || this.on) this.wrap(); this.group({ _id: null, [v]: { $sum: 1 } }); this.made.delete('_id'); return;
      case '$sortByCount': this.stage({ $group: { _id: v, count: { $sum: 1 } } }); return this.stage({ $sort: { count: -1 } });
      case '$bucket': {
        const b = v.boundaries; const branches = b.slice(0, -1).map((low, i) => ({ case: { $and: [{ $gte: [v.groupBy, low] }, { $lt: [v.groupBy, b[i + 1]] }] }, then: low }));
        this.stage({ $group: { _id: { $switch: { branches, ...(v.default === undefined ? {} : { default: v.default }) } }, ...(v.output ?? { count: { $sum: 1 } }) } });
        if (v.default !== undefined && typeof v.default !== typeof b[0]) no('$bucket whose default is of another type than its boundaries');
        return this.stage({ $sort: { _id: 1 } });
      }
      case '$lookup': return this.lookup(v);
      case '$unwind': return this.unwind(v);
      case '$replaceRoot': return this.root(v.newRoot);
      case '$replaceWith': return this.root(v);
      case '$unionWith': return this.union(typeof v === 'string' ? { coll: v, pipeline: [] } : v);
      case '$setWindowFields': return this.windows(v);
      case '$documents': return this.documents(v);
      case '$out': case '$merge': return no(`${op}, which writes a collection`);
      default: return no(op);
    }
  }
  by(v) {
    return Object.entries(v).flatMap(([k, way]) => {
      if (isObject(way)) no('$sort by $meta');
      const f = this.field(k); if (f.list || f.row || f.set) no(`$sort by ${k}`);
      // A document is compared part by part.
      return f.parts ? [...f.parts].map(([p, e]) => ({ ...e, desc: way < 0, path: `${k}.${p}` })) : [{ ...f, desc: way < 0, path: k }];
    });
  }
  num(v, op) { const n = literal(v)?.v; return Number.isInteger(n) ? n : no(`${op} with something other than a number`); }

  /** The columns a SELECT * stands for, when they are known. */
  open() {
    if (this.made) return this.made;
    if (this.from === undefined || !this.cols) return undefined;
    const out = new Map([...this.cols.keys()].map((c) => [c, this.field(c)]));
    for (const [n, e] of this.added) out.set(n, e);
    for (const [n, j] of this.lookups) if (!j.hidden) out.set(n, j.used ? { row: j, sql: j.as } : { list: j });
    return out;
  }
  project(v) {
    if (this.distinct || this.on) this.wrap();
    const flat = {};
    const spread = (o, at) => { for (const [k, x] of Object.entries(o)) { const p = at ? `${at}.${k}` : k; if (isObject(x) && !operator(x) && Object.keys(x).length) spread(x, p); else flat[p] = x; } };
    spread(v, '');
    const names = Object.keys(flat);
    const drops = names.filter((k) => flat[k] === 0 || flat[k] === false);
    if (drops.length === names.length) {
      const all = this.open();
      if (!all) {
        if (drops.length === 1 && drops[0] === '_id') { this.ctx.say.hint('_id is left out in MongoDB. SELECT * also gives a column of that name, if the table has one.'); return; }
        no(`leaving out ${drops.join(', ')} without knowing the other columns`);
      }
      this.made = new Map([...all].filter(([n]) => !drops.includes(n)));
      if (drops.some((d) => d.includes('.'))) no('leaving out a part of a document');
      return;
    }
    const out = new Map();
    if (!drops.includes('_id') && !('_id' in flat)) { const id = this.id(); if (id) out.set('_id', id); }
    for (const k of names) {
      if (drops.includes(k)) { if (k !== '_id') no('a list that both takes and leaves out fields'); continue; }
      const x = flat[k] === 1 || flat[k] === true ? this.field(k) : this.first(this.ex(flat[k]));
      if (x.list) no(`the list ${k} that $lookup made, as a column`);
      if (x.root) no('$$ROOT as a column');
      out.set(k, x);
    }
    this.made = out;
  }
  auto() { return this.table && this.ctx.auto.has(this.table.toLowerCase()); }
  noId() { this.ctx.say.hint('MongoDB also gives _id here. It is left out, as an SQL table often has no such column.'); }
  /** `_id` comes along unless it is left out. */
  id() {
    if (this.made) return this.made.get('_id');
    if (this.added.has('_id')) return this.added.get('_id');
    if (!this.cols || (!this.cols.has('_id') && this.auto())) this.noId();
    if (!this.cols?.has('_id')) return undefined;
    return this.field('_id');
  }
  add(v) {
    if (this.distinct || this.on) this.wrap();
    const made = Object.entries(v).map(([k, x]) => [k, this.first(this.ex(x))]);
    if (made.length === 1 && made[0][1].row?.name === made[0][0]) return;
    for (const [k, x] of made) {
      if (k.includes('.') || x.root) no(`$set of ${k}`);
      if (x.list && !x.of) { this.lookups.set(k, x.list); continue; }
      if (this.made) this.made.set(k, x); else {
        this.added.set(k, x);
        // A new value for a column takes its place, which needs the others by name.
        if (this.cols?.has(k)) this.made = this.open(); else if (!this.cols) this.ctx.say.hint(`If the table already has a column ${k}, it appears twice.`);
      }
    }
  }

  group(v) {
    if (this.grouped || this.cut || this.distinct || this.on || this.windowed || [...this.added.values(), ...(this.made?.values() ?? [])].some((e) => /\bOVER\b/.test(e.sql ?? ''))) { const o = this.order; this.wrap(); if (o.length && !o.some((x) => x.plain)) this.order = o.map((x) => ({ ...this.field(x.path), desc: x.desc, path: x.path })); }
    const { _id: id, ...rest } = v; const out = new Map(); const keys = [];
    this.compound = undefined;
    if (isObject(id) && !operator(id)) {
      this.compound = new Map();
      for (const [k, x] of Object.entries(id)) { const e = this.value(x); this.compound.set(k, e); keys.push(e); }
    } else if (id !== null && id !== undefined) { const e = this.value(id); if (constant(id) === undefined) keys.push(e); out.set('_id', e); }
    const firsts = Object.values(rest).length > 0 && Object.values(rest).every((x) => operator(x) === '$first' || operator(x) === '$last') && new Set(Object.values(rest).map(operator)).size === 1;
    if (firsts && keys.length) {
      // The first of each group, all from one row: DISTINCT ON says just that.
      const back = operator(Object.values(rest)[0]) === '$last';
      if (back && !this.order.length) no('$last without a $sort before it');
      const order = this.order.map((o) => ({ ...o, desc: back ? !o.desc : o.desc }));
      if (!order.length) this.ctx.say('Without a $sort, which document is the first of its group is left to chance.');
      const whole = Object.entries(rest).filter(([, x]) => Object.values(x)[0] === '$$ROOT');
      for (const [k, x] of Object.entries(rest)) {
        if (Object.values(x)[0] === '$$ROOT') continue;
        out.set(k, this.value(Object.values(x)[0]));
      }
      const cols = whole.length ? this.open() : undefined;
      if (whole.length && (whole.length > 1 || out.size > 1)) no('$first: "$$ROOT" together with other fields');
      if (this.compound) { for (const [k, e] of this.compound) if (!whole.length) out.set(k, e); }
      this.on = { keys, order };
      if (whole.length) { this.made = cols; this.whole = whole[0][0]; this.star = !cols; } else this.made = out;
      this.order = []; this.having = [];
      const kept = this.compound, sub = !kept && out.has('_id') ? undefined : kept;
      if (!whole.length) { this.wrap(); if (sub) this.compound = new Map([...sub.keys()].map((k) => [k, this.field(k)])); }
      return;
    }
    if (this.compound) for (const [k, e] of this.compound) out.set(k, e);
    for (const [k, x] of Object.entries(rest)) { if (out.has(k) && this.compound?.has(k)) no(`${k}, which is both a key and a value of the group`); out.set(k, this.accumulate(x)); }
    if (!keys.length && (id === null || id === undefined)) out.delete('_id');
    this.grouped = true; this.keys = keys; this.having = []; this.made = out; this.order = []; this.added = new Map();
  }
  accumulate(x) {
    const op = operator(x) ?? no('a group field without an accumulator'), a = x[op];
    const v = () => this.value(a);
    switch (op) {
      case '$count': return { sql: 'COUNT(*)', type: 'int', count: true };
      case '$sum': {
        const n = constant(a);
        if (n) return n.type === 'int' || n.type === 'number' ? (n.v === 1 ? { sql: 'COUNT(*)', type: 'int', count: true } : { sql: `COUNT(*) * ${n.sql}`, type: n.type, loose: true, count: true }) : { sql: '0', type: 'int' };
        const [c, one, zero] = operator(a) === '$cond' ? (Array.isArray(a.$cond) ? a.$cond : [a.$cond.if, a.$cond.then, a.$cond.else]) : [];
        if (zero === 0 && typeof one === 'number') return { sql: `COALESCE(SUM(CASE WHEN ${this.yes({ $expr: c })} THEN ${one} ELSE 0 END), 0)`, type: 'int', count: true };
        const e = v(); return { sql: `COALESCE(SUM(${e.sql}), 0)`, type: e.type, count: true };
      }
      case '$avg': return { sql: `AVG(${v().sql})`, type: 'number' };
      case '$min': case '$max': { const e = v(); if (e.type === 'bool') return { sql: `BOOL_${op === '$max' ? 'OR' : 'AND'}(${e.sql})`, type: 'bool' }; return { sql: `${op.slice(1).toUpperCase()}(${e.sql})`, type: e.type }; }
      case '$stdDevPop': return { sql: `STDDEV_POP(${v().sql})`, type: 'number' };
      case '$stdDevSamp': return { sql: `STDDEV_SAMP(${v().sql})`, type: 'number' };
      case '$addToSet': { const e = v(); return { sql: `ARRAY_AGG(DISTINCT ${e.sql})`, set: e.sql, of: `DISTINCT ${this.textOf(e)}`, text: this.textOf(e) }; }
      case '$push': { const e = this.ex(a); if (e.root || e.list || e.row) no('$push of whole documents'); return { sql: `${e.parts ? 'JSON_AGG' : 'ARRAY_AGG'}(${e.sql}${this.order.length ? ` ORDER BY ${this.sorts(this.order)}` : ''})`, ...(e.parts ? {} : { of: this.textOf(e), pushed: e, sorted: this.order.length ? this.sorts(this.order) : undefined }) }; }
      case '$first': case '$last': {
        const e = v(); if (!this.order.length) this.ctx.say(`Without a $sort, which document is the ${op.slice(1)} is left to chance.`);
        const order = this.order.map((o) => ({ ...o, desc: op === '$last' ? !o.desc : o.desc }));
        return { sql: `(ARRAY_AGG(${e.sql}${order.length ? ` ORDER BY ${this.sorts(order)}` : ''}))[1]`, type: e.type };
      }
      case '$median': return { sql: `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ${this.value(a.input).sql})`, type: 'number' };
      case '$top': case '$bottom': {
        const e = this.value(Array.isArray(a.output) ? no(`${op} with several fields`) : a.output);
        return { sql: `(ARRAY_AGG(${e.sql} ORDER BY ${this.sorts(this.by(a.sortBy).map((o) => ({ ...o, desc: op === '$bottom' ? !o.desc : o.desc })))}))[1]`, type: e.type };
      }
      default: return no(op);
    }
  }
  sorts(order) {
    return order.filter((o, i) => order.findIndex((x) => x.sql === o.sql) === i).map((o) => (o.plain ? o.sql : `${o.sql}${o.desc ? ' DESC' : ''}${this.ctx.required.has(o.col) || o.count ? '' : o.desc ? ' NULLS LAST' : ' NULLS FIRST'}`)).join(', ');
  }

  /** $group with a $push that the next stage takes apart again: the rows stay, each beside the totals of its group. */
  beside(v, name) {
    const { _id: id, [name]: { $push: doc }, ...rest } = v;
    const taken = this.open(), free = (k) => (taken && !taken.has(k) ? k : `all_${k}`);
    if (Object.keys(rest).length) this.windows({ partitionBy: id, output: Object.fromEntries(Object.entries(rest).map(([k, x]) => [free(k), x])) });
    const totals = Object.keys(rest).map((k) => [k, this.field(free(k))]), out = new Map();
    const all = doc === '$$ROOT' && (this.open() ?? no('$push of whole documents without knowing the columns')), mine = new Set(totals.map(([, e]) => e.col));
    const one = all ? { parts: new Map([...all].filter(([k]) => !mine.has(k))) } : this.ex(doc);
    if (one.list || one.row) no('$push of whole documents');
    this.compound = isObject(id) && !operator(id) ? new Map(Object.entries(id).map(([k, x]) => [k, this.value(x)])) : undefined;
    if (this.compound) for (const [k, e] of this.compound) out.set(k, e); else if (id !== null && id !== undefined) out.set('_id', this.value(id));
    for (const [k, e] of totals) out.set(k, e);
    out.set(name, one.parts ? { ...one, sql: 'NULL' } : one);
    this.made = out; this.added = new Map(); this.order = [];
  }
  /** The other collection, kept until it is known whether its documents are spread out, counted or only looked for. */
  lookup(v) {
    if (this.grouped || this.cut || this.distinct || this.on || this.made) this.wrap();
    const coll = v.from ?? no('$lookup without a collection');
    const table = isObject(coll) ? no('$lookup in another database') : coll;
    this.alias ??= this.as ?? this.table;
    const taken = new Set([this.as ?? this.table, ...[...this.lookups.values()].map((j) => j.as)]);
    let as = /^[A-Za-z_]\w*$/.test(v.as) && !taken.has(v.as) ? v.as : table; for (let i = 2; taken.has(as); i++) as = `${v.as}_${i}`;
    const inner = new Select(this.ctx, table, this); inner.alias = as;
    const cols = inner.cols, own = (f) => (cols && !cols.has(f) && f.includes('.') ? no(`the field ${v.as}.${f}`) : { sql: `${ident(as)}.${ident(f)}`, type: cols?.get(f), col: j.left === false ? f : undefined });
    const j = { as, name: v.as, by: v.foreignField, conds: [], source: `${ident(table)}${as === table ? '' : ` AS ${ident(as)}`}`, select: own, table };
    const joins = this.joins.length; this.joins.push(null);   // so that the fields of this one are written with their table
    if (v.localField !== undefined) {
      const l = this.field(v.localField), f = own(v.foreignField);
      if (l.list || l.row) no(`$lookup by ${v.localField}`);
      j.conds.push(`${f.sql} = ${this.tight(l)}`);
      if (!this.ctx.required.has(l.col)) this.ctx.say.hint('In MongoDB, a $lookup also puts documents without the field together. SQL never joins on NULL.');
    }
    if (v.let) inner.vars = Object.fromEntries(Object.entries(v.let).map(([k, x]) => [k, this.value(x)]));
    if (v.pipeline?.length) {
      let i = 0;
      for (; i < v.pipeline.length && operator(v.pipeline[i]) === '$match'; i++) j.conds.push(...Object.entries(v.pipeline[i].$match).map(([k, x]) => inner.test(k, x, true)));
      const rest = v.pipeline.slice(i), last = rest.length === 1 && rest[0].$project;
      if (rest.length && !(last && Object.values(last).every((x) => x === 1 || x === 0))) {
        // More than conditions: a query of its own, joined to this row by LATERAL.
        const q = new Select(this.ctx, table, this); q.vars = inner.vars; q.alias = as === table ? undefined : table;
        if (v.localField !== undefined) q.where.push(`${ident(q.name())}.${ident(v.foreignField)} = ${this.tight(this.field(v.localField))}`);
        v.pipeline.forEach((s) => q.stage(s));
        const names = q.open();
        const sql = q.sql(); const types = names && new Map([...names].map(([n, e]) => [n, e.type]));
        const lateral = Object.keys(v.let ?? {}).length || v.localField !== undefined;
        Object.assign(j, { conds: [], lateral, sql, source: `${lateral ? 'LATERAL ' : ''}(${sql}) AS ${ident(as)}`, select: (f) => ({ sql: `${ident(as)}.${ident(f)}`, type: types?.get(f) }) });
      }
    }
    this.joins.length = joins;
    j.where = () => (j.conds.length ? ` WHERE ${j.conds.map(bracket).join(' AND ')}` : '');
    j.key = () => (j.table && v.foreignField ? j.select(v.foreignField) : no(`a filter on the whole of ${v.as}`));
    this.lookups.set(v.as, j);
  }
  unwind(v) {
    const o = typeof v === 'string' ? { path: v } : v, path = o.path.slice(1);
    const f = this.made ? this.made.get(path) ?? this.field(path) : this.field(path);
    if (!f.list || f.of) {
      if (f.set) no('$unwind of an $addToSet');
      if (this.grouped || this.cut || this.distinct || this.on) this.wrap();
      if (path.includes('.')) no(`$unwind of ${path}`);
      const as = `${path}_item`, list = this.field(path).sql;
      this.alias ??= this.as ?? this.table;
      this.joins.push(`${o.preserveNullAndEmptyArrays ? 'LEFT' : 'CROSS'} JOIN LATERAL UNNEST(${list}) ${o.includeArrayIndex ? `WITH ORDINALITY ` : ''}AS ${ident(as)}(value${o.includeArrayIndex ? ', nr' : ''})${o.preserveNullAndEmptyArrays ? ' ON TRUE' : ''}`);
      this.ctx.say(`${path} is taken for a column that holds a list (an array). Check that your table has one.`);
      const item = { sql: `${ident(as)}.value` };
      if (this.cols) this.made = this.open();
      (this.made ?? this.added).set(path, item);
      if (o.includeArrayIndex) (this.made ?? this.added).set(o.includeArrayIndex, { sql: `${ident(as)}.nr - 1`, type: 'int', loose: true });
      return;
    }
    if (o.includeArrayIndex) no('$unwind with includeArrayIndex after a $lookup');
    if (this.cut) this.wrap();
    this.spread(f.list, o.preserveNullAndEmptyArrays);
  }
  /** The first of what $lookup found: a join that finds one row at most. */
  first(x) {
    if (!x.one) return x;
    const j = x.one;
    if (!/^_?id$/.test(j.by ?? '') && !j.lateral) { j.source = `LATERAL (SELECT * FROM ${ident(j.table)} AS ${ident(j.as)}${j.where()} LIMIT 1) AS ${ident(j.as)}`; j.conds = []; j.lateral = true; }
    this.spread(j, true);
    return { row: j, sql: j.as };
  }
  spread(j, left) {
    j.used = true; j.left = !!left;
    this.joins.push(`${left ? 'LEFT ' : j.conds.length || j.lateral ? '' : 'CROSS '}JOIN ${j.source}${j.conds.length ? ` ON ${j.conds.map(bracket).join(' AND ')}` : j.lateral || left ? ' ON TRUE' : ''}`);
  }

  root(v) {
    if (this.on && this.whole && v === `$${this.whole}`) { this.whole = undefined; const o = this.star; if (!o) this.wrap(); return; }
    if (typeof v === 'string') {
      const name = v.slice(1);
      if (name === '_id' && this.compound) { this.made = new Map(this.compound); return; }
      const f = this.field(name);
      if (f.row) { const cols = this.ctx.tables.get(f.row.table?.toLowerCase()); if (!cols) { this.starOf = f.row.as; return; } this.made = new Map([...cols.keys()].map((c) => [c, f.row.select(c)])); return; }
      if (f.parts) { this.made = new Map(f.parts); return; }
      no(`${v} as the whole document`);
    }
    if (operator(v) === '$mergeObjects') {
      const out = new Map();
      for (const x of v.$mergeObjects) {
        if (x === '$$ROOT') { const all = this.open(); if (!all) no('$mergeObjects with $$ROOT without knowing the columns'); for (const [k, e] of all) if (!e.row && !e.list) out.set(k, e); continue; }
        if (typeof x === 'string') { const f = this.field(x.slice(1)), cols = f.row && this.ctx.tables.get(f.row.table?.toLowerCase()); if (!cols) no(`$mergeObjects with ${x}`); for (const c of cols.keys()) out.set(c, f.row.select(c)); continue; }
        for (const [k, y] of Object.entries(x)) out.set(k, this.value(y));
      }
      this.made = out; return;
    }
    if (operator(v)) no(`$replaceWith with ${operator(v)}`);
    this.made = new Map(Object.entries(v).map(([k, x]) => [k, this.value(x)]));
  }

  union({ coll, pipeline = [] }) {
    const right = new Select(this.ctx, coll); pipeline.forEach((s) => right.stage(s));
    const names = this.open(), other = right.open();
    if (!names || !other) { if (names || other) no('$unionWith without knowing the columns of both'); } else if ([...names.keys()].join() !== [...other.keys()].join()) {
      if (new Set([...names.keys(), ...other.keys()]).size !== names.size || names.size !== other.size) no('$unionWith of documents with other fields');
      right.made = new Map([...names.keys()].map((k) => [k, other.get(k)]));
    }
    const side = (q) => (q.order.length || q.cut ? `(${q.sql()})` : q.sql());
    if (names) this.made = new Map(names);
    const sql = `${side(this)} UNION ALL ${side(right)}`;
    const cols = names && new Map([...names].map(([k, e]) => [k, e.type]));
    Object.assign(this, new Select(this.ctx, undefined, this.outer), { from: `(${sql})`, as: `t${++this.ctx.next}`, cols, closed: !!names, whole: undefined, bare: sql });
  }

  windows(v) {
    if (this.grouped || this.cut || this.distinct || this.on) this.wrap();
    const by = v.partitionBy === undefined || v.partitionBy === null ? [] : isObject(v.partitionBy) && !operator(v.partitionBy) ? Object.values(v.partitionBy) : [v.partitionBy];
    const order = this.by(v.sortBy ?? {});
    const inside = [by.length && `PARTITION BY ${by.map((x) => this.value(x).sql).join(', ')}`, order.length && `ORDER BY ${this.sorts(order)}`].filter(Boolean).join(' ');
    const out = {};
    for (const [name, spec] of Object.entries(v.output)) {
      const op = Object.keys(spec).find((k) => k !== 'window'), a = spec[op], w = spec.window;
      let frame = '';
      if (w) {
        if (w.unit) no('a window of days or hours');
        const side = (s, last) => (s === 'current' ? 'CURRENT ROW' : s === 'unbounded' ? `UNBOUNDED ${last ? 'FOLLOWING' : 'PRECEDING'}` : s < 0 ? `${-s} PRECEDING` : s === 0 ? 'CURRENT ROW' : `${s} FOLLOWING`);
        const f = w.documents ?? w.range;
        if (!(f[0] === 'unbounded' && f[1] === 'unbounded' && !order.length)) frame = ` ${w.documents ? 'ROWS' : 'RANGE'} BETWEEN ${side(f[0])} AND ${side(f[1], true)}`;
      } else if (order.length && !/^\$(rank|denseRank|documentNumber|shift)$/.test(op)) frame = ' ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING';
      const simple = { $rank: 'RANK()', $denseRank: 'DENSE_RANK()', $documentNumber: 'ROW_NUMBER()' }[op];
      let f = simple && { sql: simple, type: 'int', count: true };
      if (op === '$shift') { const x = this.value(a.output); f = { sql: `${a.by < 0 ? 'LAG' : 'LEAD'}(${x.sql}, ${Math.abs(a.by)}${a.default === undefined || a.default === null ? '' : `, ${this.value(a.default).sql}`})`, type: x.type }; } else if (op === '$first' || op === '$last') { const x = this.value(a); f = { sql: `${op === '$first' ? 'FIRST' : 'LAST'}_VALUE(${x.sql})`, type: x.type }; } else if (!f) f = this.accumulate({ [op]: a });
      if (f.set || /ARRAY_AGG|WITHIN/.test(f.sql)) no(`${op} over a window`);
      const over = ` OVER (${inside}${frame})`;
      const zero = /^COALESCE\((SUM\(.*\)), 0\)$/.exec(f.sql);
      out[name] = { ...f, sql: zero ? `COALESCE(${zero[1]}${over}, 0)` : f.sql.replace(/^(COUNT\(\*\))( \* .*)?$/, `$1${over}$2`).replace(/^(?!COUNT\(\*\)).*$/, `$&${over}`) };
    }
    for (const [k, x] of Object.entries(out)) { if (this.made) this.made.set(k, x); else { this.added.set(k, x); if (this.cols?.has(k)) this.made = this.open(); } }
    this.windowed = true;
    // What is worked out over the rows is a column like any other from here on.
    this.wrap(); this.windowed = false;
  }

  documents(v) {
    if (!Array.isArray(v) || !v.length || !v.every(isObject)) no('$documents that are worked out');
    const names = [...new Set(v.flatMap((d) => Object.keys(d)))];
    const rows = v.map((d) => names.map((n) => (n in d ? literal(d[n]) ?? no('$documents with lists or documents in them') : literal(null))));
    this.from = `(VALUES ${rows.map((r) => `(${r.map((x) => x.sql).join(', ')})`).join(', ')})`; this.as = 'list'; this.names = names;
    this.cols = new Map(names.map((n, i) => [n, rows.map((r) => r[i].type).find((t) => t !== 'none')]));
  }

  sql() {
    if (this.bare && !this.made && !this.added.size && !this.where.length && !this.joins.length && !this.cut && !this.grouped) return this.bare + (this.order.length ? ` ORDER BY ${this.sorts(this.order.map((o) => ({ ...o, sql: o.sql.replace(/^.*?\./, '') })))}` : '');
    if (this.made && !this.made.size) no('a query without any columns');
    const item = ([n, e]) => {
      if (e.list) return no(`the list ${n} that $lookup made, as a column. $unwind it first`);
      if (e.row) return e.row.all ? e.row.all.map((f) => e.row.select(f).sql).join(', ') : `${ident(e.row.as)}.*`;
      const bare = e.sql.replace(/^[\w"]+\./, '');
      return bare === ident(n) ? e.sql : `${e.sql} AS ${ident(n)}`;
    };
    const star = this.joins.length ? `${ident(this.starOf ?? this.as ?? this.name())}.*` : '*';
    const rows = this.made ? [...this.made] : undefined;
    const shown = rows ? rows.map(item) : [star, ...[...this.added].map(item), ...[...this.lookups].filter(([, j]) => !j.hidden && !this.starOf).map(([n, j]) => item([n, j.used ? { row: j } : { list: j }]))];
    const order = this.on ? [...this.on.keys.map((k) => ({ ...k, desc: false })), ...this.on.order.filter((o) => !this.on.keys.some((k) => k.sql === o.sql))] : this.order;
    return [
      `SELECT ${this.distinct ? 'DISTINCT ' : ''}${this.on ? `DISTINCT ON (${this.on.keys.map((k) => k.sql).join(', ')}) ` : ''}${shown.join(', ')}`,
      `FROM ${this.from}${this.as ? ` AS ${ident(this.as)}${this.names ? `(${this.names.map(ident).join(', ')})` : ''}` : this.alias && this.alias !== this.table ? ` AS ${ident(this.alias)}` : ''}`,
      ...this.joins,
      this.where.length && `WHERE ${this.where.map(bracket).join(' AND ')}`,
      this.grouped && this.keys.length && `GROUP BY ${this.keys.map((k) => k.sql).join(', ')}`,
      this.having?.length && `HAVING ${this.having.map(bracket).join(' AND ')}`,
      order.length && `ORDER BY ${this.sorts(order)}`,
      this.limit !== undefined && `LIMIT ${this.limit}`,
      this.offset && `OFFSET ${this.offset}`,
    ].filter(Boolean).join(' ');
  }
}

/** Milliseconds as the largest unit that holds them. */
const UNITS = [['day', 864e5], ['hour', 36e5], ['minute', 6e4], ['second', 1000], ['millisecond', 1]];
const span = (ms) => { const [u, n] = UNITS.find(([, s]) => ms % s === 0) ?? UNITS.at(-1); return `INTERVAL '${ms / n} ${u}${Math.abs(ms / n) === 1 ? '' : 's'}'`; };
/** An OR beside an AND needs brackets; what already has them, or has no OR, does not. */
const hasOr = (sql) => { let deep = 0; for (const [m] of sql.replace(/'(?:''|[^'])*'/g, "''").matchAll(/[()]|\bCASE\b|\bEND\b|\bOR\b/g)) { if (m === '(' || m === 'CASE') deep++; else if (m === ')' || m === 'END') deep--; else if (!deep) return true; } return false; };
const bracket = (sql) => (hasOr(sql) ? `(${sql})` : sql);
function join(list, word) {
  const l = list.filter((x) => x !== (word === 'AND' ? 'TRUE' : 'FALSE'));
  if (l.includes(word === 'AND' ? 'FALSE' : 'TRUE')) return word === 'AND' ? 'FALSE' : 'TRUE';
  if (!l.length) return word === 'AND' ? 'TRUE' : 'FALSE';
  return l.length === 1 ? l[0] : word === 'AND' ? l.map(bracket).join(' AND ') : `(${l.join(' OR ')})`;
}

export function fromMongo(source, given, say) {
  const cmd = parseMongoQuery(source);
  if (cmd.explain) no('explain()');
  const ctx = { say, rest: [], next: 0, tables: new Map(), required: new Set(), auto: new Set() };
  const loose = new Set();
  for (const [c, type, owner = '', required] of given.columns ?? []) {
    const at = owner.toLowerCase(); if (!ctx.tables.has(at)) ctx.tables.set(at, new Map());
    // The key MongoDB makes by itself: the same data in an SQL table seldom has it.
    if (c === '_id' && /^objectid$/i.test(type)) { ctx.auto.add(at); continue; }
    ctx.tables.get(at).set(c, family(type));
    if (required) ctx.required.add(c); else loose.add(c);
  }
  loose.forEach((c) => ctx.required.delete(c));   // required only where every table says so
  if (ctx.tables.size === 1 && ctx.tables.has('') && cmd.collection) ctx.tables.set(cmd.collection.toLowerCase(), ctx.tables.get(''));
  const q = new Select(ctx, cmd.collection);
  switch (cmd.op) {
    case 'find':
      if (cmd.filter && Object.keys(cmd.filter).length) q.stage({ $match: cmd.filter });
      if (cmd.sort && Object.keys(cmd.sort).length) q.stage({ $sort: cmd.sort });
      if (cmd.skip) q.stage({ $skip: cmd.skip });
      if (cmd.limit) q.stage({ $limit: cmd.limit }); else say.hint('The editor here shows the first 100 documents of a find() without a limit. The SQL gives all rows.');
      if (cmd.projection && Object.keys(cmd.projection).length) q.stage({ $project: cmd.projection });
      return q.sql();
    case 'aggregate': {
      const stages = cmd.pipeline;
      for (let i = 0; i < stages.length; i++) {
        ctx.rest = stages.slice(i);
        const group = stages[i]?.$group, lists = isObject(group) ? Object.keys(group).filter((k) => k !== '_id' && operator(group[k]) === '$push') : [];
        const next = stages[i + 1]?.$unwind, path = typeof next === 'string' ? next : next && !next.includeArrayIndex ? next.path : undefined;
        if (lists.length === 1 && path === `$${lists[0]}` && Object.keys(group).every((k) => k === '_id' || k === lists[0] || /^\$(sum|avg|min|max|count|stdDevPop|stdDevSamp)$/.test(operator(group[k])))) { q.beside(group, lists[0]); i++; } else q.stage(stages[i]);
      }
      return q.sql();
    }
    case 'count': case 'countDocuments': if (cmd.filter && Object.keys(cmd.filter).length) q.stage({ $match: cmd.filter }); q.stage({ $count: 'count' }); return q.sql();
    case 'distinct': if (cmd.filter) q.stage({ $match: cmd.filter }); q.stage({ $project: { _id: 0, [cmd.key]: 1 } }); q.distinct = true; return q.sql();
    default: return no(`${cmd.op} (only queries that read are translated)`);
  }
}
