/**
 * A SELECT in its plainest form, for the engines without SQL.
 *
 * PostgreSQL's tree has a shape for every way to write a thing. Here each thing
 * has one shape, every column knows its table and, where it can be seen, its
 * type. Whatever has no place here is refused by name, never dropped.
 *
 *   query  { select: [{ e, as } | { star, of }], distinct, from, joins: [{ how, src, on }], where,
 *            group: [e], having, order: [{ e, at, desc, nullsFirst }], limit, offset, grouped }
 *          or { union: 'all' | 'distinct', left, right, order, limit, offset }
 *   source { id, as, table | query | rows, cols: Map name → type, or undefined when not known, filled: Set of names never NULL }
 *   rows   { values: [[e]] } | { series: [from, to, step] } | { list: e, nth }, for rows that come from no table
 *   e      { is, type, … }: see the makers in expression()
 */
import { isText, kind, parse, value } from './translateTree.js';

/** Something the plain form or an engine has no words for. */
export class No extends Error {}
const no = (what) => { throw new No(what); };

const META = /comments|span|^quoted$|inferred|^pre_alias|_text$|syntax$|^trailing_comma|^original_|_explicit(_as)?$|^alias_first$|^nesting_group$|^kind_text$|^alias_keyword$|^name$|^return_mysql|^ignore_nulls$/;
const empty = (v) => v === null || v === undefined || v === false || (Array.isArray(v) && !v.length);
const said = (k) => k.replace(/_clause$/, '').replace(/_/g, ' ').toUpperCase();
/** Refuses a node with anything set that is not named here. */
function only(what, body, ...keys) {
  for (const k in body) if (!keys.includes(k) && !META.test(k) && !empty(body[k])) no(`${said(k)} in ${what}`);
  return body;
}

export const family = (type) => {
  const t = String(type).toLowerCase();
  return /^date\b/.test(t) && !/time/.test(t) ? 'date' : /timestamp|datetime|isodate/.test(t) ? 'timestamp' : /bool|^bit(\(1\))?$|^tinyint\(1\)/.test(t) ? 'bool' : /^tag$|char|text|clob|string|uuid|enum|objectid|keyword/.test(t) ? 'text'
    : /int|serial|long|counter/.test(t) ? 'int' : /num|dec|float|double|real|money/.test(t) ? 'number' : undefined;
};
export const isNumber = (t) => t === 'int' || t === 'number';
export const isDay = (t) => t === 'date' || t === 'timestamp';
const both = (a, b) => (a === 'int' && b === 'int' ? 'int' : isNumber(a) && isNumber(b) ? 'number' : undefined);
const UNITS = { y: 'year', yr: 'year', year: 'year', mon: 'month', month: 'month', week: 'week', w: 'week', day: 'day', d: 'day', hour: 'hour', h: 'hour', hr: 'hour', min: 'minute', minute: 'minute', m: 'minute', sec: 'second', second: 'second', s: 'second', quarter: 'quarter', millisecond: 'millisecond', ms: 'millisecond' };
const PARTS = { Year: 'year', Month: 'month', Day: 'day', Hour: 'hour', Minute: 'minute', Second: 'second', Quarter: 'quarter', Week: 'week', DayOfWeek: 'dow', DayOfYear: 'doy', Epoch: 'epoch', IsoDow: 'isodow' };
const DAY = /^\d{4}-\d\d-\d\d$/, TIME = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d(:?\d\d)?)?$/;

export const lit = (v, type = v === null ? 'none' : typeof v === 'string' ? 'text' : typeof v === 'boolean' ? 'bool' : Number.isInteger(v) ? 'int' : 'number') => ({ is: 'lit', v, type });
/** The same expression, wherever it stands. */
export const same = (e) => JSON.stringify(e, (k, v) => (k === 'type' ? undefined : v));
/** Every expression inside one, itself first; not into queries. */
export function each(e, f) {
  if (Array.isArray(e)) { e.forEach((x) => each(x, f)); return; }
  if (!e || typeof e !== 'object' || e.select || e.union) return;
  if (e.is) f(e);
  for (const k in e) if (typeof e[k] === 'object') each(e[k], f);
}
export const some = (e, test) => { let found = false; each(e, (x) => { found ||= test(x); }); return found; };
/** The parts of `a AND b AND c`. */
export const parts = (e) => (!e ? [] : e.is === 'and' ? e.list.flatMap(parts) : [e]);
export const all = (list) => (list.length < 2 ? list[0] : { is: 'and', type: 'bool', list });

/* ── one query ───────────────────────────────────────────────────────────── */

/**
 * @param {string} sql in PostgreSQL's words
 * @param {{columns?: [string,string,string?,string?][]}} [given] name, type, table, and 'required' for one that is never NULL
 * @param {(text: string) => void} say
 */
export function plain(sql, given = {}, say = () => {}) {
  const trees = parse(sql, 'postgresql');
  if (trees.length !== 1) no('several statements at once');
  const tables = new Map();
  for (const [c, type, owner = '', required] of given.columns ?? []) {
    const at = owner.toLowerCase();
    if (!tables.has(at)) tables.set(at, { cols: new Map(), filled: new Set() });
    tables.get(at).cols.set(c, family(type));
    if (required) tables.get(at).filled.add(c);
  }
  // The writers take 08:00+02:00 for 06:00 UTC, which is right for a column with a time zone.
  const times = (given.columns ?? []).filter(([, type]) => family(type) === 'timestamp');
  if (!times.length || !times.every(([, type]) => /tz|with time zone|offset/i.test(type))) for (const [, at] of sql.matchAll(/'(\d{4}-\d\d-\d\d[ T]\d\d:[\d:.]+[+-](?!00)\d\d(?::?\d\d)?)'/g)) say(`The time zone in '${at}' counts here; in SQL a TIMESTAMP without time zone ignores it.`);
  const ctx = { tables, say, next: 0, ctes: new Map() };
  const k = kind(trees[0]);
  if (!['select', 'union', 'intersect', 'except', 'subquery', 'paren', 'values'].includes(k)) no(`${said(k)} (only queries that read are translated)`);
  return query(trees[0], ctx, null);
}

function query(tree, ctx, outer) {
  const k = kind(tree), b = tree[k];
  if (k === 'subquery' || k === 'paren') return query(only('a query in brackets', b, 'this').this, ctx, outer);
  if (k === 'values') return { select: [{ star: true }], joins: [], group: [], order: [], from: source({ subquery: { this: tree, alias: { name: 'list' } } }, ctx, { sources: [], outer }) };
  if (k === 'union' || k === 'intersect' || k === 'except') {
    only(said(k), b, 'left', 'right', 'all', 'with', 'order_by', 'limit', 'offset');
    const inner = withCtes(b.with, ctx);
    if (b.all && k !== 'union') no(`${said(k)} ALL`);
    const q = { union: k !== 'union' ? k : b.all ? 'all' : 'distinct', left: query(b.left, inner, outer), right: query(b.right, inner, outer) };
    const names = output(q);
    if (names && names.length !== (output(q.right) ?? names).length) no(`${said(k)} of two different lists of columns`);
    q.order = (b.order_by?.expressions ?? []).map((o) => {
      const e = only('ORDER BY', o, 'this', 'desc', 'nulls_first', 'nulls', 'explicit_asc').this;
      const at = typeof value(e) === 'number' ? value(e) - 1 : names?.findIndex((n) => n.as.toLowerCase() === e.column?.name.name.toLowerCase());
      if (!(at >= 0) || !names[at]) no(`this ORDER BY of ${said(k)}`);
      return { at, e: names[at].e, desc: !!o.desc, nullsFirst: o.nulls_first ?? !!o.desc };
    });
    return Object.assign(q, cut(b));
  }
  if (k !== 'select') no(said(k ?? 'this query'));
  only('SELECT', b, 'expressions', 'from', 'joins', 'where_clause', 'group_by', 'having', 'order_by', 'limit', 'offset', 'fetch', 'distinct', 'distinct_on', 'with', 'windows');
  const inner = withCtes(b.with, ctx);
  const scope = { sources: [], outer, windows: b.windows ?? [] };
  const q = { select: [], distinct: !!b.distinct && !b.distinct_on, joins: [] };
  let from = b.from?.expressions ?? [];
  // SELECT unnest(…) AS x: rows made in the list are rows of a table.
  const maker = b.expressions.length === 1 && !from.length && (b.expressions[0].alias?.this ?? b.expressions[0]);
  if (maker && MAKES_ROWS.test(maker.function?.name ?? kind(maker))) {
    const as = b.expressions[0].alias?.alias ?? { name: (maker.function?.name ?? kind(maker)).toLowerCase() };
    from = [{ alias: { this: maker, alias: as } }];
    b.expressions = [{ column: { name: as } }];
  }
  q.from = from.length ? source(from[0], inner, scope) : { id: ++ctx.next, as: 'one', cols: new Map(), filled: new Set(), rows: { values: [[]] } };
  if (!from.length) scope.sources.push(q.from);
  for (const extra of from.slice(1)) q.joins.push({ how: 'inner', src: source(extra, inner, scope) });
  for (const j of b.joins ?? []) {
    only('JOIN', j, 'this', 'on', 'using', 'kind', 'use_inner_keyword', 'use_outer_keyword');
    const how = { Inner: 'inner', Left: 'left', Right: 'right', Full: 'full', Cross: 'inner', Implicit: 'inner' }[j.kind] ?? no(`${String(j.kind).replace(/([a-z])([A-Z])/g, '$1 $2').toUpperCase()} JOIN`);
    const before = [...scope.sources];
    const src = source(j.this, inner, scope);
    let on = j.on && expression(j.on, inner, scope);
    if (j.using?.length) on = all(j.using.map(({ name }) => ({ is: 'cmp', type: 'bool', op: '=', a: col(before.find((s) => s.cols?.has(name)) ?? before[0], name), b: col(src, name) })));
    q.joins.push({ how, src, on });
  }
  // WHERE cond on a joined list of tables is the join's condition too; the engines sort that out.
  q.where = b.where_clause && expression(b.where_clause.this, inner, scope);
  for (const x of b.expressions) {
    if (x.star) { only('*', x.star, 'table'); q.select.push({ star: true, of: x.star.table && named(scope, x.star.table.name).id }); continue; }
    const a = x.alias; const tree1 = a ? a.this : x;
    const e = expression(tree1, inner, scope);
    q.select.push({ e, as: a?.alias?.name ?? naming(tree1, e) });
  }
  // Two columns of one name would be one field.
  const used = new Set(), next = new Map();
  for (const s of q.select) if (s.as) { let n = s.as, i = next.get(n) ?? 2; while (used.has(n)) n = `${s.as}_${i++}`; next.set(s.as, i); used.add(n); s.as = n; }
  const bare = (n) => (n.column && !n.column.table ? n.column.name.name : undefined);
  const byName = (n) => (n === undefined ? -1 : q.select.findIndex((s) => s.as?.toLowerCase() === n.toLowerCase()));
  const nth = (n) => { const i = value(n); if (typeof i !== 'number') return undefined; if (q.select.some((s) => s.star) && output(q)) q.select = output(q).map((s) => ({ ...s })); if (!q.select[i - 1]?.e) no(`position ${i} with SELECT *`); return i - 1; };
  only('GROUP BY', b.group_by ?? {}, 'expressions');
  const sets = groupings(b.group_by?.expressions ?? []);
  const key = (n) => {
    const at = nth(n) ?? (bare(n) && !scope.sources.some((s) => s.cols?.has(bare(n))) ? byName(bare(n)) : -1);
    return at >= 0 ? q.select[at].e : expression(n, inner, scope);
  };
  q.group = sets.length === 1 ? sets[0].map(key) : [];
  q.having = b.having && expression(b.having.this, inner, scope, q);
  q.order = (b.order_by?.expressions ?? []).map((o) => {
    only('ORDER BY', o, 'this', 'desc', 'nulls_first', 'nulls', 'explicit_asc');
    let at = nth(o.this) ?? byName(bare(o.this));
    const e = at >= 0 ? q.select[at].e : expression(o.this, inner, scope);
    if (at < 0) at = q.select.findIndex((s) => s.e && same(s.e) === same(e));
    return { e, at: at < 0 ? undefined : at, desc: !!o.desc, nullsFirst: o.nulls_first ?? !!o.desc };
  });
  Object.assign(q, cut(b));
  const isAgg = (x) => x.is === 'agg';
  const outside = (e) => some(e, isAgg) && !(e.is === 'win' && !some([e.by, e.order, e.fn.a], isAgg));
  q.grouped = q.group.length > 0 || !!q.having || q.select.some((s) => s.e && aggregates(s.e).length > 0) || q.order.some((o) => outside(o.e));
  if (sets.length > 1) return perSet(q, sets.map((l) => l.map(key)), ctx);
  if (b.distinct_on) return onePer(q, b.distinct_on.map((n) => { const at = nth(n) ?? byName(bare(n)); return at >= 0 ? q.select[at].e : expression(n, inner, scope); }), ctx);
  return q;
}

/** The aggregates of an expression that are worked out per group: not those of a window. */
export function aggregates(e, out = []) {
  if (Array.isArray(e)) { e.forEach((x) => aggregates(x, out)); return out; }
  if (!e || typeof e !== 'object' || e.select || e.union) return out;
  if (e.is === 'agg') { if (!out.some((x) => same(x) === same(e))) out.push(e); return out; }
  if (e.is === 'win') { aggregates([e.by, e.order, e.fn.a, e.fn.filter], out); return out; }
  for (const k in e) if (typeof e[k] === 'object') aggregates(e[k], out);
  return out;
}

/** GROUP BY's list as the sets it stands for: one, unless there is a ROLLUP, CUBE or GROUPING SETS. */
function groupings(list) {
  const listed = (n) => (n.tuple ? n.tuple.expressions ?? [] : n.paren ? [n.paren.this] : [n]);
  return list.reduce((sets, n) => {
    const f = n.function?.name?.toUpperCase(), args = (n.function?.args ?? []).map(listed);
    const more = f === 'ROLLUP' ? args.map((_, i) => args.slice(0, args.length - i).flat()).concat([[]])
      : f === 'CUBE' ? Array.from({ length: 2 ** args.length }, (_, i) => args.filter((__, j) => !(i & (1 << j))).flat())
        : f === 'GROUPING SETS' ? args : [listed(n)];
    return sets.flatMap((s) => more.map((m) => [...s, ...m]));
  }, [[]]);
}
/** One query per set of keys, one under the other; a key that is not in the set is NULL there. */
function perSet(q, sets, ctx) {
  const keys = sets.flat().filter((k, i, l) => l.findIndex((x) => same(x) === same(k)) === i);
  const { order, limit, offset } = q; const items = q.select.map((s) => ({ ...s }));
  if (items.some((s) => s.star)) no('SELECT * with GROUPING SETS');
  order.forEach((o, i) => { if (o.at === undefined) { items.push({ e: o.e, as: `sort_${i}`, hidden: true }); o.at = items.length - 1; } });
  const within = (e, set) => {
    if (Array.isArray(e)) return e.map((x) => within(x, set));
    if (!e || typeof e !== 'object') return e;
    if (e.is === 'agg') return e;
    if (e.is === 'fn' && e.name === 'grouping') return lit(Number(e.args.reduce((n, a) => n * 2 + (set.some((k) => same(k) === same(a)) ? 0 : 1), 0)));
    if (e.is && keys.some((k) => same(k) === same(e)) && !set.some((k) => same(k) === same(e))) return { ...lit(null), type: e.type };
    return Object.fromEntries(Object.entries(e).map(([k, v]) => [k, within(v, set)]));
  };
  const each1 = sets.map((set) => ({ ...q, order: [], limit: undefined, offset: undefined, grouped: true, group: set, having: within(q.having, set), select: items.map((s) => ({ as: s.as, e: within(s.e, set) })) }));
  const query1 = each1.reduce((left, right) => ({ union: 'all', left, right, order: [] }));
  const src = { id: ++ctx.next, as: 'sets', query: query1, cols: new Map(items.map((s) => [s.as, s.e.type])), filled: new Set() };
  const shown = items.filter((s) => !s.hidden);
  return { select: shown.map((s) => ({ as: s.as, e: col(src, s.as) })), distinct: q.distinct, from: src, joins: [], group: [], limit, offset, order: order.map((o) => ({ ...o, e: col(src, items[o.at].as), at: items[o.at].hidden ? undefined : o.at })) };
}

/** The last one of each: DISTINCT ON as the first of its numbered rows. */
function onePer(q, keys, ctx) {
  if (q.grouped || q.select.some((s) => s.star)) no('DISTINCT ON with * or GROUP BY');
  const src = { id: ++ctx.next, as: 'first_rows', cols: new Map(q.select.map((s) => [s.as, s.e.type])), filled: new Set() };
  const { order, limit, offset } = q;
  if (order.some((o) => o.at === undefined)) order.forEach((o, i) => { if (o.at === undefined) { q.select.push({ e: o.e, as: `sort_${i}`, hidden: true }); src.cols.set(`sort_${i}`, o.e.type); o.at = q.select.length - 1; } });
  src.query = { ...q, order: [], limit: undefined, offset: undefined, select: [...q.select, { as: 'nth_row', e: { is: 'win', type: 'int', fn: { is: 'fn', name: 'row_number', args: [] }, by: keys, order } }] };
  return {
    select: q.select.filter((s) => !s.hidden).map((s) => ({ as: s.as, e: col(src, s.as) })), from: src, joins: [], group: [],
    where: { is: 'cmp', type: 'bool', op: '=', a: { is: 'col', of: src.id, name: 'nth_row', type: 'int' }, b: lit(1) },
    order: order.map((o) => { const e = col(src, q.select[o.at].as); const at = q.select.filter((s) => !s.hidden).findIndex((s) => s.as === e.name); return { ...o, e, at: at < 0 ? undefined : at }; }), limit, offset,
  };
}

function cut(b) {
  const number = (x, what) => {
    if (!x) return undefined;
    const n = value(only(what, x, 'this', 'rows').this);
    return typeof n === 'number' ? n : isText(x.this) ? Number(value(x.this)) : kind(x.this) === 'null' ? undefined : no(`${what} with something other than a number`);
  };
  if (b.fetch) only('FETCH', b.fetch, 'direction', 'count', 'rows');
  return { limit: number(b.limit ?? (b.fetch && { this: b.fetch.count ?? { literal: { literal_type: 'number', value: '1' } } }), 'LIMIT'), offset: number(b.offset, 'OFFSET') };
}

function withCtes(w, ctx) {
  if (!w) return ctx;
  only('WITH', w, 'ctes');
  if (w.recursive) no('WITH RECURSIVE');
  const inner = { ...ctx, ctes: new Map(ctx.ctes) };
  for (const c of w.ctes) {
    only('WITH', c, 'alias', 'this', 'columns', 'materialized');
    const known = { ...inner, ctes: new Map(inner.ctes) };
    // Read again wherever it is named, so that each has tables of its own.
    inner.ctes.set(c.alias.name.toLowerCase(), () => { const q = query(c.this, known, null); if (c.columns?.length) rename(q, c.columns.map((x) => x.name)); return q; });
  }
  Object.defineProperty(inner, 'next', { get: () => ctx.next, set: (v) => { ctx.next = v; } });
  return inner;
}
function rename(q, names) {
  if (q.union) { rename(q.left, names); return; }
  if (q.select.some((s) => s.star)) no('names given to the columns of SELECT *');
  q.select.forEach((s, i) => { if (names[i]) s.as = names[i]; });
}

/** What a query gives: [{ as, e }], or undefined when * hides it. */
export function output(q) {
  if (q.union) return output(q.left);
  const out = [];
  for (const s of q.select) {
    if (!s.star) { out.push(s); continue; }
    for (const src of [q.from, ...q.joins.map((j) => j.src)]) {
      if (s.of && s.of !== src.id) continue;
      if (!src.cols) return undefined;
      for (const [name, type] of src.cols) out.push({ as: name, e: { is: 'col', of: src.id, name, type } });
    }
  }
  return out;
}

function source(n, ctx, scope) {
  if (n.lateral) n = { alias: { this: only('LATERAL', n.lateral, 'this', 'alias', 'ordinality', 'column_aliases').this, alias: { name: n.lateral.alias }, column_aliases: (n.lateral.column_aliases ?? []).map((x) => ({ name: x })) } };
  const k = kind(n), b = n[k];
  const src = { id: ++ctx.next };
  if (k === 'table') {
    only('FROM', b, 'name', 'schema', 'catalog', 'alias', 'column_aliases');
    if (b.column_aliases?.length) no('names given to the columns of a table');
    const cte = !b.schema && ctx.ctes.get(b.name.name.toLowerCase());
    src.as = b.alias?.name ?? b.name.name;
    if (cte) src.query = cte();
    else {
      const about = ctx.tables.get(b.name.name.toLowerCase()) ?? (ctx.tables.size === 1 ? ctx.tables.get('') : undefined);
      src.table = b.name.name; src.cols = about?.cols; src.filled = about?.filled;
    }
  } else if ((k === 'subquery' && b.this.values) || k === 'values') {
    const at = (x) => expression(x, ctx, { sources: [], outer: scope });
    const list = (b.this?.values ?? b).expressions.map((x) => (x.expressions ?? x.tuple?.expressions ?? [x.paren?.this ?? x]).map(at));
    src.as = b.alias?.name ?? 'list'; src.rows = { values: list };
    src.cols = new Map(list[0].map((e, i) => [b.column_aliases?.[i]?.name ?? `column${i + 1}`, list.map((l) => l[i].type).find((t) => t !== 'none')]));
  } else if (k === 'alias' || k === 'function' || k === 'unnest') {
    const f = k === 'alias' ? b.this : n; let nth = !!f.unnest?.with_ordinality;
    nth ||= / WITH ORDINALITY$/i.test(f.function?.name);
    const called = (f.function?.name ?? kind(f)).toLowerCase().replace(/ with ordinality$/, ''), args = f.function?.args ?? [f[kind(f)].this];
    if (!MAKES_ROWS.test(called)) no(`rows made by ${called.toUpperCase()} in FROM`);
    const at = (x) => expression(x, ctx, { sources: scope.sources, outer: scope.outer });
    src.as = b.alias?.name ?? called;
    const names = (b.column_aliases ?? []).map((c) => c.name); const first = names[0] ?? (/^json/.test(called) ? 'value' : src.as);
    src.cols = new Map();
    if (called === 'generate_series') {
      let [from, to] = pair(args[0], args[1], ctx, { sources: scope.sources, outer: scope.outer });
      const step = args[2] ? at(args[2]) : lit(1);
      if (step.is === 'interval') { from = fit(from, 'timestamp', ctx); to = fit(to, 'timestamp', ctx); if (step.parts.length !== 1) no('GENERATE_SERIES with a step of several units'); } else if (typeof step.v !== 'number' || !step.v) no('GENERATE_SERIES with a step that is not a plain number');
      src.rows = { series: [from, to, step] }; src.cols.set(first, step.is === 'interval' ? 'timestamp' : from.type);
    } else {
      const list = at(args[0]);
      src.rows = { list, nth: nth ? names[1] ?? 'ordinality' : undefined }; src.cols.set(first, list.of_type);
      if (nth) src.cols.set(src.rows.nth, 'int');
    }
    src.filled = new Set(src.rows.series || src.rows.nth ? [src.rows.series ? first : src.rows.nth] : []);
  } else if (k === 'subquery') {
    only('FROM', b, 'this', 'alias', 'column_aliases', 'lateral');
    src.as = b.alias?.name ?? 'part';
    src.lateral = b.lateral;
    src.query = query(b.this, ctx, b.lateral ? scope : null);
    if (b.column_aliases?.length) rename(src.query, b.column_aliases.map((c) => c.name));
  } else no(`${said(k ?? '')} in FROM`);
  if (src.query) { const out = output(src.query); src.cols = out && new Map(out.map((s) => [s.as, s.e.type])); }
  scope.sources.push(src);
  return src;
}

const col = (src, name) => ({ is: 'col', of: src.id, name: src.cols?.has(name) ? name : [...(src.cols?.keys() ?? [])].find((c) => c.toLowerCase() === name.toLowerCase()) ?? name, type: src.cols?.get(name) ?? [...(src.cols ?? [])].find(([c]) => c.toLowerCase() === name.toLowerCase())?.[1] });
const holds = (src, name) => src.cols && [...src.cols.keys()].some((c) => c.toLowerCase() === name.toLowerCase());
function named(scope, table) {
  for (let s = scope; s; s = s.outer) { const src = s.sources.find((x) => x.as.toLowerCase() === table.toLowerCase()); if (src) return src; }
  return no(`the name ${table}, which stands for no table here`);
}
function column(b, scope) {
  only('a column', b, 'name', 'table');
  const name = b.name.name;
  if (b.table) return col(named(scope, b.table.name), name);
  for (let s = scope; s; s = s.outer) {
    const having = s.sources.filter((x) => holds(x, name));
    if (having.length === 1) return col(having[0], name);
    if (having.length > 1) no(`the column ${name}, which is in several tables: write the table before it`);
    // unnest(…) AS x is a table x and its column.
    const made = s.sources.find((x) => x.rows && x.as.toLowerCase() === name.toLowerCase());
    if (made) return col(made, [...made.cols.keys()][0]);
    const unknown = s.sources.filter((x) => !x.cols);
    if (unknown.length === 1 && (s.sources.length === 1 || !s.outer)) return col(unknown[0], name);
    if (unknown.length > 1) no(`the column ${name}: write which table it is from`);
    if (!s.outer && s.sources.length === 1) return col(s.sources[0], name);
  }
  return no(`the column ${name}, which none of the tables has`);
}

/** The name PostgreSQL gives a column that got none. */
function naming(n, e) {
  if (n.column) return n.column.name.name;
  if (n.cast) return n.cast.this.column ? n.cast.this.column.name.name : { int: 'int4', number: 'numeric' }[e.type] ?? e.type ?? 'value';
  if (n.paren) return naming(n.paren.this, e);
  if (e.is === 'agg' || e.is === 'fn') return e.name;
  if (e.is === 'win') return e.fn.name;
  return { case: 'case', exists: 'exists' }[e.is] ?? (e.is === 'scalar' ? output(e.query)?.[0]?.as : undefined) ?? 'value';
}

/* ── one expression ──────────────────────────────────────────────────────── */

const MAKES_ROWS = /^(generate_series|unnest|jsonb?_array_elements(_text)?|string_to_table|regexp_split_to_table)$/i;
const CMP = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
const MATH = { add: '+', sub: '-', mul: '*', div: '/', mod: '%' };
const AGG = { count: 'int', sum: 0, avg: 'number', min: 0, max: 0, stddev: 'number', stddev_samp: 'number', stddev_pop: 'number', variance: 'number', var_samp: 'number', var_pop: 'number', logical_or: 'bool', logical_and: 'bool', string_agg: 'text', array_agg: undefined, any_value: 0 };
const AGG_NAME = { stddev_samp: 'stddev', var_samp: 'variance', logical_or: 'bool_or', logical_and: 'bool_and' };
// Functions with one name and their type; 0 is the type of the first argument.
const FN = {
  upper: 'text', lower: 'text', length: 'int', trim: 'text', btrim: 'text', ltrim: 'text', rtrim: 'text', left: 'text', right: 'text', concat: 'text', concat_ws: 'text', replace: 'text', split_part: 'text',
  initcap: 'text', lpad: 'text', rpad: 'text', repeat: 'text', reverse: 'text', md5: 'text', chr: 'text', abs: 0, ceil: 'int', floor: 'int', round: 0, trunc: 0, power: 'number', sqrt: 'number', exp: 'number', ln: 'number', log10: 'number', sign: 'int',
  greatest: 0, least: 0, nullif: 0, now: 'timestamp', current_timestamp: 'timestamp', localtimestamp: 'timestamp', current_date: 'date', to_char: 'text', make_date: 'date', random: 'number', age: 'interval', date_bin: 'timestamp', regexp_replace: 'text',
  to_date: 'date', to_timestamp: 'timestamp', octet_length: 'int', string_to_array: undefined, array_to_string: 'text', array_length: 'int', cardinality: 'int', grouping: 'int', regexp_count: 'int', ascii: 'int',
  json_build_object: undefined, jsonb_build_object: undefined, json_build_array: undefined, jsonb_build_array: undefined,
};
const FN_NAME = { btrim: 'trim', l_trim: 'ltrim', r_trim: 'rtrim', current_timestamp: 'now', localtimestamp: 'now', pow: 'power', character_length: 'length', array_length: 'cardinality', jsonb_build_object: 'json_build_object', jsonb_build_array: 'array', json_build_array: 'array' };
/** A year and two months are 14 months: the end of the month is looked for once. */
const together = (list) => {
  if (list.some(([v]) => typeof v !== 'number')) return list;
  const months = list.reduce((n, [v, u]) => n + (u === 'year' ? v * 12 : u === 'month' ? v : 0), 0);
  return [...(months ? [months % 12 ? [months, 'month'] : [months / 12, 'year']] : []), ...list.filter(([, u]) => u !== 'year' && u !== 'month')];
};
const bool = (is, more) => ({ is, type: 'bool', ...more });

/** 'x' beside a number, a date or a yes/no is one. */
function fit(e, type, ctx) {
  if (e?.is !== 'lit' || typeof e.v !== 'string') return e;
  if (isNumber(type) && e.v.trim() && Number.isFinite(Number(e.v))) return lit(Number(e.v));
  if (type === 'bool' && /^(t|true|yes|on|1|f|false|no|off|0)$/i.test(e.v)) return lit(/^(t|y|on|1)/i.test(e.v));
  if (isDay(type) && (DAY.test(e.v) || TIME.test(e.v))) return { is: 'lit', v: e.v, type: DAY.test(e.v) ? 'date' : 'timestamp' };
  if (type === undefined && e.type === 'text' && (DAY.test(e.v) || TIME.test(e.v))) {
    ctx.say(`'${e.v}' was taken for a date, as the type of what it is compared with is not known.`);
    return { is: 'lit', v: e.v, type: DAY.test(e.v) ? 'date' : 'timestamp' };
  }
  return e;
}
/** The time between two dates, or a fixed interval, in seconds: that way they compare. */
const LONG = { day: 86400, hour: 3600, minute: 60, second: 1, millisecond: 0.001 };
const START = Date.parse('2000-01-01T00:00:00Z');
/** DATE_BIN and TimescaleDB's TIME_BUCKET: the step as '5 minutes', and the first start since 2000. Whole hours, days and weeks are a DATE_TRUNC. */
function bucket([step, x, from = lit('2000-01-03')], ctx) {
  const m = step.is === 'interval' && step.parts.length === 1 ? [0, ...step.parts[0]] : /^\s*(\d+)\s*([a-z]+?)s?\s*$/i.exec(step.v ?? '') ?? no('DATE_BIN with this step');
  const [n, u] = [Number(m[1]), UNITS[m[2].toLowerCase()]], a = fit(x, 'timestamp', ctx), first = Date.parse(`${String(from.v).replace(' ', 'T')}${/:/.test(from.v) ? 'Z' : 'T00:00:00Z'}`);
  if (n === 1 && /month|quarter|year/.test(u)) return { is: 'trunc', type: 'timestamp', unit: u, a };
  if (!LONG[u] || !(n > 0) || Number.isNaN(first)) no('DATE_BIN with this step or start');
  const size = n * LONG[u] * 1000, late = (((first - START) % size) + size) % size;
  const unit = size === 6048e5 && late === 1728e5 ? 'week' : late ? undefined : ['day', 'hour', 'minute', 'second'].find((k) => LONG[k] * 1000 === size);
  return unit ? { is: 'trunc', type: 'timestamp', unit, a } : { is: 'fn', name: 'date_bin', type: 'timestamp', args: [lit(`${n} ${u}s`), a, lit(new Date(START + late).toISOString().slice(0, 19).replace('T', ' '), 'timestamp')] };
}
const seconds = (e) => (e.is === 'interval' && e.parts.every(([v, u]) => LONG[u] && typeof v === 'number') ? lit(e.parts.reduce((n, [v, u]) => n + v * LONG[u], 0)) : { is: 'part', type: 'number', part: 'epoch', a: e });
function pair(l, r, ctx, scope) {
  let a = expression(l, ctx, scope), b = expression(r, ctx, scope);
  if (a.type === 'interval' && b.type === 'interval') [a, b] = [seconds(a), seconds(b)];
  return a.is === 'lit' ? [fit(a, b.type, ctx), b] : [a, fit(b, a.type, ctx)];
}

function expression(n, ctx, scope) {
  const k = kind(n), b = n[k];
  const at = (x) => expression(x, ctx, scope);
  const sub = (q) => query(q, ctx, scope);
  if (k === 'paren') return at(b.this);
  if (k === 'column') return column(b, scope);
  if (k === 'null') return lit(null);
  if (k === 'boolean') return lit(b.value);
  if (k === 'literal') {
    const t = b.literal_type;
    if (t === 'number') return lit(Number(b.value), /[.e]/i.test(b.value) ? 'number' : 'int');
    if (t === 'string') return lit(b.value);
    if (/^(date|timestamp)/.test(t)) return { is: 'lit', v: b.value, type: t === 'date' ? 'date' : 'timestamp' };
    return no(`this kind of value: ${t.replace(/_/g, ' ')}`);
  }
  if (k === 'neg') { const a = at(b.this); return a.is === 'lit' ? lit(-a.v, a.type) : { is: 'bin', op: '-', type: a.type, a: lit(0), b: a }; }
  if (k === 'interval') {
    only('INTERVAL', b, 'this', 'unit');
    const text = String(value(b.this) ?? '').trim();
    const list = b.unit ? [[Number(text), UNITS[String(b.unit.simple?.unit ?? b.unit.unit ?? '').toLowerCase()]]]
      : [...text.matchAll(/([+-]?\d+(?:\.\d+)?)\s*([a-z]+)\s*/gi)].map(([, v, u]) => [Number(v), UNITS[u.toLowerCase()] ?? UNITS[u.toLowerCase().replace(/s$/, '')]]);
    if (!list.length || list.some(([v, u]) => !Number.isFinite(v) || !u)) no(`the interval '${text}'`);
    return { is: 'interval', type: 'interval', parts: list.map(([v, u]) => (u === 'week' ? [v * 7, 'day'] : u === 'quarter' ? [v * 3, 'month'] : [v, u])) };
  }
  if (CMP[k]) {
    only('a comparison', b, 'left', 'right');
    if (b.left.tuple) {
      if (!b.right.tuple || !/^n?eq$/.test(k)) no('a comparison of several values at once');
      const list = b.left.tuple.expressions.map((x, i) => { const [a, c] = pair(x, b.right.tuple.expressions[i], ctx, scope); return bool('cmp', { op: '=', a, b: c }); });
      return k === 'eq' ? all(list) : bool('not', { a: all(list) });
    }
    const [a, c] = pair(b.left, b.right, ctx, scope);
    return bool('cmp', { op: CMP[k], a, b: c });
  }
  if (k === 'and' || k === 'or') return bool(k, { list: [at(b.left), at(b.right)].flatMap((e) => (e.is === k ? e.list : [e])) });
  if (k === 'not') return bool('not', { a: at(b.this) });
  if (k === 'null_safe_eq') { const [a, c] = pair(b.left, b.right, ctx, scope); return bool('same', { a, b: c }); }
  if (k === 'null_safe_neq') { const [a, c] = pair(b.left, b.right, ctx, scope); return bool('not', { a: bool('same', { a, b: c }) }); }
  if (k === 'is_null') { const e = bool('null', { a: at(b.this) }); return b.not ? bool('not', { a: e }) : e; }
  if (k === 'is_true' || k === 'is_false') { const e = bool('truth', { a: at(b.this), v: k === 'is_true' }); return b.not ? bool('not', { a: e }) : e; }
  if (k === 'between') {
    only('BETWEEN', b, 'this', 'low', 'high', 'not');
    const [a, low] = pair(b.this, b.low, ctx, scope), [, high] = pair(b.this, b.high, ctx, scope);
    const e = bool('and', { list: [bool('cmp', { op: '>=', a, b: low }), bool('cmp', { op: '<=', a, b: high })] });
    return b.not ? bool('not', { a: e }) : e;
  }
  if (k === 'in') {
    only('IN', b, 'this', 'expressions', 'query', 'not');
    if (b.this.tuple) {
      const left = b.this.tuple.expressions.map(at);
      const eq = (list) => all(list.map((x, i) => bool('cmp', { op: '=', a: left[i], b: fit(x, left[i].type, ctx) })));
      let e;
      if (b.query) {
        // (a, b) IN (SELECT …) is an EXISTS that compares them.
        const inner = query(b.query, ctx, scope), out = output(inner);
        if (out?.length !== left.length) no('IN with several values at once');
        const src = { id: ++ctx.next, as: 'list', query: inner, cols: new Map(out.map((s) => [s.as, s.e.type])), filled: new Set() };
        e = bool('exists', { query: { select: [{ e: lit(1), as: 'found' }], joins: [], group: [], order: [], from: src, where: eq(out.map((s) => col(src, s.as))) } });
      } else e = bool('or', { list: b.expressions.map((x) => eq(x.tuple.expressions.map(at))) });
      return b.not ? bool('not', { a: e }) : e;
    }
    const a = at(b.this);
    const e = b.query ? bool('in', { a, query: sub(b.query) }) : bool('in', { a, list: b.expressions.map((x) => fit(at(x), a.type, ctx)) });
    return b.not ? bool('not', { a: e }) : e;
  }
  if (k === 'any') {
    if (b.op !== 'Eq') no('ANY with something other than =');
    const a = at(b.this);
    if (kind(b.subquery) === 'select' || b.subquery.subquery) return bool('in', { a, query: sub(b.subquery) });
    const list = at(b.subquery);
    return list.name === 'array' ? bool('in', { a, list: list.args.map((x) => fit(x, a.type, ctx)) }) : bool('in', { a, array: list });
  }
  if (k === 'exists') { const e = bool('exists', { query: sub(only('EXISTS', b, 'this', 'not').this) }); return b.not ? bool('not', { a: e }) : e; }
  if (k === 'subquery' || k === 'select') { const q = sub(n); const out = output(q); if (out && out.length !== 1) no('a subquery with several columns as one value'); return { is: 'scalar', type: out?.[0].e.type, query: q }; }
  if (k === 'like' || k === 'i_like') {
    only('LIKE', b, 'left', 'right', 'escape');
    const p = at(b.right);
    if (typeof p.v !== 'string') no('LIKE with a pattern that is not a plain text');
    return bool('like', { a: at(b.left), pattern: p.v, escape: b.escape ?? '\\', any: k === 'i_like' });
  }
  if (k === 'regexp_like' || k === 'regexp_i_like') {
    const p = at(b.pattern ?? b.expression);
    if (typeof p.v !== 'string') no('a regular expression that is not a plain text');
    const flags = b.flags ? at(b.flags).v : '';
    return bool('regex', { a: at(b.this), pattern: p.v, any: k === 'regexp_i_like' || /i/.test(flags) });
  }
  if (k === 'similar_to') {
    const p = at(b.pattern).v;
    if (typeof p !== 'string') no('SIMILAR TO with a pattern that is not a plain text');
    const e = bool('regex', { a: at(b.this), pattern: `^(?:${p.replace(/[.^$\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')})$`, any: false });
    return b.not ? bool('not', { a: e }) : e;
  }
  if (k === 'starts_with') { const p = at(b.expression); return typeof p.v === 'string' ? bool('like', { a: at(b.this), pattern: `${p.v.replace(/[\\%_]/g, '\\$&')}%`, escape: '\\', any: false }) : no('STARTS_WITH with something other than a plain text'); }
  if (k === 'array_func' || k === 'array') { const args = (b.expressions ?? []).map(at); return { is: 'fn', name: 'array', args, of_type: args[0]?.type }; }
  if (k === 'subscript') { const a = at(b.this); return { is: 'fn', name: 'element', type: a.of_type, args: [a, at(b.index)] }; }
  if (k === 'overlay') {
    const [a, x, from] = [b.this, b.replacement, b.from].map(at), len = b.length ? at(b.length).v : x.v?.length;
    if (typeof from.v !== 'number' || typeof len !== 'number') no('OVERLAY at a place that is not a plain number');
    return { is: 'fn', name: 'join', type: 'text', args: [{ is: 'fn', name: 'left', type: 'text', args: [a, lit(from.v - 1)] }, x, { is: 'fn', name: 'substr', type: 'text', args: [a, lit(from.v + len)] }] };
  }
  if (k === 'at_time_zone') { const a = at(b.this); return /^(utc|gmt|etc\/utc)$/i.test(at(b.zone).v ?? '') ? { ...a, type: 'timestamp' } : no('AT TIME ZONE'); }
  if (k === 'mul' && [b.left, b.right].some((x) => x.interval)) {
    const [iv, by] = b.left.interval ? [at(b.left), at(b.right)] : [at(b.right), at(b.left)];
    return { ...iv, parts: iv.parts.map(([v, u]) => [by.is === 'lit' ? v * by.v : v === 1 ? by : { is: 'bin', op: '*', type: 'number', a: by, b: lit(v) }, u]) };
  }
  if (k === 'function' && /^make_interval$/i.test(b.name)) return { is: 'interval', type: 'interval', parts: b.args.map((x) => { const u = UNITS[x.named_argument?.name.name.replace(/s$/, '')] ?? no('MAKE_INTERVAL without the names of its parts'); const v = at(x.named_argument.value); return [v.is === 'lit' ? v.v : v, u]; }).map(([v, u]) => (u === 'week' && typeof v === 'number' ? [v * 7, 'day'] : [v, u])) };
  if (MATH[k]) {
    let [a, c] = [at(b.left), at(b.right)];
    if (a.type === 'interval' && k === 'add') [a, c] = [c, a];
    if (c.is === 'interval' && a.is === 'lit') a = fit(a, 'timestamp', ctx);
    if (c.is === 'interval' && a.is === 'interval') no('two intervals together');
    if (c.is === 'interval') return k === 'add' || k === 'sub' ? { is: 'shift', type: a.type === 'date' && c.parts.every(([, u]) => /day|month|year/.test(u)) ? (a.type) : 'timestamp', a, parts: together(k === 'sub' ? c.parts.map(([v, u]) => [typeof v === 'number' ? -v : { is: 'bin', op: '-', type: v.type, a: lit(0), b: v }, u]) : c.parts) } : no('an interval times or divided by something');
    if (a.is === 'interval' || c.type === 'interval') no('arithmetic with intervals');
    if (isDay(a.type) || isDay(c.type)) {
      if (k === 'sub' && a.is === 'lit') a = fit(a, c.type, ctx);
      if (k === 'sub' && c.is === 'lit') c = fit(c, 'timestamp', ctx);
      if (k === 'sub' && isDay(a.type) && isDay(c.type)) return a.type === 'date' && c.type === 'date' ? { is: 'fn', name: 'days_between', type: 'int', args: [a, c] } : { is: 'fn', name: 'time_between', type: 'interval', args: [a, c] };
      if (a.type === 'date' && c.type === 'int' && c.is === 'lit') return { is: 'shift', type: 'date', a, parts: [[k === 'sub' ? -c.v : c.v, 'day']] };
      no('this arithmetic with dates');
    }
    if (a.is === 'lit') a = fit(a, isNumber(c.type) ? c.type : 'number', ctx);
    if (c.is === 'lit') c = fit(c, isNumber(a.type) ? a.type : 'number', ctx);
    return { is: 'bin', op: MATH[k], type: both(a.type, c.type), a, b: c };
  }
  if (k === 'concat') { const l = [at(b.left), at(b.right)].flatMap((e) => (e.is === 'fn' && e.name === 'join' ? e.args : [e])); return { is: 'fn', name: 'join', type: 'text', args: l }; }
  if (k === 'case') {
    const of = b.operand && at(b.operand);
    const whens = b.whens.map(([c, v]) => [of ? bool('cmp', { op: '=', a: of, b: fit(at(c), of.type, ctx) }) : at(c), at(v)]);
    const other = b.else_ ? at(b.else_) : lit(null);
    return { is: 'case', type: [...whens.map(([, v]) => v), other].map((v) => v.type).find((t) => t && t !== 'none'), whens, else: other };
  }
  if (k === 'cast' || k === 'try_cast') {
    only('CAST', b, 'this', 'to', 'format');
    const a = at(b.this), d = b.to;
    if (/^json_?b?$/.test(d.data_type)) { if (typeof a.v === 'string') try { return { is: 'lit', type: 'json', v: JSON.parse(a.v) }; } catch { no('JSON that is not valid'); } return a.name === 'json_build_object' || a.name === 'array' ? a : no('CAST to JSON'); }
    if (d.data_type === 'time') return { is: 'fn', name: 'to_char', type: 'text', args: [fit(a, 'timestamp', ctx), lit('HH24:MI:SS')] };
    if (d.data_type === 'array') { const l = /^\{(.*)\}$/.exec(a.v ?? '')?.[1]; return l === undefined ? (a.name === 'array' ? a : no('CAST to an array')) : { is: 'fn', name: 'array', args: l === '' ? [] : l.split(',').map((x) => fit(lit(x.trim()), family(d.element_type?.data_type ?? ''), ctx)) }; }
    if (d.data_type === 'interval') return typeof a.v === 'string' ? at({ interval: { this: { literal: { literal_type: 'string', value: a.v } } } }) : no('CAST to INTERVAL');
    const type = family(`${d.data_type} ${d.name ?? ''}`.replace('var_char', 'varchar').trim());
    if (!type) no(`CAST to ${String(d.name ?? d.data_type).toUpperCase()}`);
    if (d.length && type === 'text') return { is: 'fn', name: 'left', type, args: [{ is: 'cast', type, a, to: type }, lit(d.length)] };
    const fits = fit(a, type, ctx);
    if (fits.is === 'lit' && (fits.type === type || (isDay(type) && isDay(fits.type)) || (isNumber(type) && fits.type === 'int'))) return type === 'date' && fits.type === 'timestamp' ? { ...fits, v: fits.v.slice(0, 10), type } : { ...fits, type };
    return { is: 'cast', type, a, to: type, scale: d.scale ?? (type === 'number' && d.precision ? 0 : undefined) };
  }
  if (k === 'extract' || (k === 'function' && /^date_part$/i.test(b.name))) {
    const part = k === 'extract' ? PARTS[b.field?.custom ?? b.field] ?? UNITS[String(b.field?.Custom ?? b.field?.custom ?? '').toLowerCase()] ?? { isodow: 'isodow', isoyear: 'isoyear' }[String(b.field?.Custom ?? b.field?.custom ?? '').toLowerCase()] : { ...UNITS, dow: 'dow', isodow: 'isodow', doy: 'doy', epoch: 'epoch' }[String(value(b.args[0])).toLowerCase()];
    if (!part) no(`EXTRACT of ${JSON.stringify(b.field ?? value(b.args?.[0]))}`);
    const a = fit(at(k === 'extract' ? b.this : b.args[1]), 'timestamp', ctx);
    return { is: 'part', type: part === 'epoch' || part === 'second' ? 'number' : 'int', part, a };
  }
  if (k === 'timestamp_trunc' || k === 'date_trunc') return { is: 'trunc', type: 'timestamp', unit: UNITS[String(b.original_unit ?? b.unit).toLowerCase().replace(/s$/, '')] ?? no(`DATE_TRUNC to ${b.original_unit ?? b.unit}`), a: fit(at(b.this), 'timestamp', ctx) };
  if (k === 'coalesce') { let l = b.expressions.map(at); const type = l.map((e) => e.type).find((t) => t && t !== 'none'); l = l.map((e) => fit(e, type, ctx)); return { is: 'fn', name: 'coalesce', type, args: l }; }
  if (k === 'substring' && isText(b.start)) return { is: 'fn', name: 'regexp_substr', type: 'text', args: [at(b.this), at(b.start)] };
  if (k === 'substring') { only('SUBSTRING', b, 'this', 'start', 'length'); return { is: 'fn', name: 'substr', type: 'text', args: [b.this, b.start, b.length].filter(Boolean).map(at) }; }
  if (k === 'log') {
    const fn = (name, x) => ({ is: 'fn', name, type: 'number', args: [at(x)] });
    return b.base ? { is: 'bin', op: '/', type: 'number', a: fn('ln', b.this), b: fn('ln', b.base) } : fn('log10', b.this);
  }
  if (k === 'str_position') { only('POSITION', b, 'this', 'substr'); return { is: 'fn', name: 'position', type: 'int', args: [at(b.this), at(b.substr)] }; }
  if (k === 'mod_func') { const a = at(b.this), c = at(b.expression); return { is: 'bin', op: '%', type: both(a.type, c.type), a, b: c }; }
  if (k === 'trim') { only('TRIM', b, 'this', 'characters', 'position'); return { is: 'fn', type: 'text', name: { Both: 'trim', Leading: 'ltrim', Trailing: 'rtrim' }[b.position] ?? 'trim', args: [b.this, b.characters].filter(Boolean).map(at) }; }
  if (k === 'json_extract_scalar' || k === 'json_extract') {
    const path = value(b.path);
    if (path === undefined) no('a JSON path that is not a plain value');
    const steps = b.hash_arrow_syntax ? String(path).replace(/^\{|\}$/g, '').split(',') : [path];
    const a = at(b.this);
    return { is: 'json', type: k === 'json_extract' ? undefined : 'text', a: a.is === 'json' ? a.a : a, path: [...(a.is === 'json' ? a.path : []), ...steps] };
  }
  if (k === 'window_function') {
    const over = only('OVER', b.over, 'partition_by', 'order_by', 'frame', 'window_name');
    const def = over.window_name ? scope.windows.find((w) => w.name.name.toLowerCase() === over.window_name.name.toLowerCase())?.spec ?? no(`the window ${over.window_name.name}`) : over;
    const wk = kind(b.this), w = b.this[wk];
    let fn;
    if (/^(row_number|rank|dense_rank|percent_rank|cume_dist)$/.test(wk)) fn = { is: 'fn', name: wk, type: /percent|cume/.test(wk) ? 'number' : 'int', args: [] };
    else if (wk === 'n_tile') fn = { is: 'fn', name: 'ntile', type: 'int', args: [at(w.num_buckets)] };
    else if (/^(lag|lead)$/.test(wk)) { const a = at(w.this); fn = { is: 'fn', name: wk, type: a.type, args: [a, w.offset ? at(w.offset) : lit(1), w.default ? at(w.default) : lit(null)] }; }
    else if (/^(first_value|last_value)$/.test(wk)) { const a = at(w.this); fn = { is: 'fn', name: wk, type: a.type, args: [a] }; }
    else { fn = at(b.this); if (fn.is !== 'agg') no(`${said(fn.name ?? wk)} OVER`); }
    const side = (s) => (s === 'CurrentRow' ? 0 : s?.Preceding ? -Number(value(s.Preceding)) : s?.Following ? Number(value(s.Following)) : s === 'UnboundedPreceding' || s === 'UnboundedFollowing' ? 'unbounded' : no('this window frame'));
    const f = def.frame && only('a window frame', def.frame, 'kind', 'start', 'end', 'start_side', 'end_side');
    const order = (def.order_by ?? []).map((o) => ({ e: at(only('ORDER BY', o, 'this', 'desc', 'nulls_first', 'nulls', 'explicit_asc').this), desc: !!o.desc, nullsFirst: o.nulls_first ?? !!o.desc }));
    return { is: 'win', type: fn.type, fn, by: (def.partition_by ?? []).map(at), order, frame: f ? { rows: /rows/i.test(f.kind), from: side(f.start), to: f.end ? side(f.end) : 0 } : undefined };
  }
  if (k === 'within_group') {
    const f = b.this.aggregate_function ?? {}, fk = b.this.mode ? 'mode' : String(f.name).toLowerCase();
    if (!/^(percentile_cont|percentile_disc|mode)$/.test(fk) || b.order_by.length !== 1) no(`${said(fk)} WITHIN GROUP`);
    const a = at(b.order_by[0].this);
    return { is: 'agg', name: fk, type: fk === 'percentile_cont' ? 'number' : a.type, a, at: f.args?.length ? value(f.args[0]) : undefined, desc: !!b.order_by[0].desc };
  }
  if (k === 'aggregate_function' && /^jsonb?_agg$/i.test(b.name)) return at({ array_agg: { this: b.args[0], order_by: b.order_by, filter: b.filter, distinct: b.distinct } });
  if (k === 'aggregate_function' && /^corr$/i.test(b.name)) {
    // Over the pairs where both are there: (avg(xy) - avg(x)avg(y)) / (sd(x)sd(y))
    only('CORR', b, 'args');
    const [x, y] = b.args.map(at), op = (o, a, c) => ({ is: 'bin', op: o, type: 'number', a, b: c });
    const filter = all([x, y].map((e) => bool('not', { a: bool('null', { a: e }) }))), agg = (name, a) => ({ is: 'agg', name, type: 'number', a, filter });
    return op('/', op('-', agg('avg', op('*', x, y)), op('*', agg('avg', x), agg('avg', y))), op('*', agg('stddev_pop', x), agg('stddev_pop', y)));
  }
  if (k in AGG) {
    only(said(k), b, 'this', 'star', 'distinct', 'filter', 'separator', 'order_by');
    const nm = AGG_NAME[k] ?? k;
    const a = b.star || !b.this ? undefined : at(b.this);
    const star = !a || (k === 'count' && a.is === 'lit' && a.v !== null);
    if (k === 'sum' && a?.type === 'interval') no('SUM of intervals');
    return {
      is: 'agg', name: nm, type: AGG[k] === 0 ? a.type : AGG[k], ...(star ? {} : { a }), ...(b.distinct ? { distinct: true } : {}), ...(b.filter ? { filter: at(b.filter) } : {}), ...(k === 'array_agg' ? { of_type: a?.type } : {}),
      ...(k === 'string_agg' ? { sep: b.separator ? at(b.separator).v ?? no('STRING_AGG with a separator that is not a plain text') : '' } : {}),
      ...(b.order_by?.length ? { order: b.order_by.map((o) => ({ e: at(o.this), desc: !!o.desc, nullsFirst: o.nulls_first ?? !!o.desc })) } : {}),
    };
  }
  const called = k === 'function' ? b.name.toLowerCase() : k;
  if (called === 'width_bucket' && b.args.length === 4) {
    const [x, low, high, n] = b.args.map(at), op = (o, a, c) => ({ is: 'bin', op: o, type: 'number', a, b: c });
    return { is: 'case', type: 'int', whens: [[bool('null', { a: x }), lit(null)], [bool('cmp', { op: '<', a: x, b: low }), lit(0)], [bool('cmp', { op: '>=', a: x, b: high }), op('+', n, lit(1))]], else: op('+', { is: 'fn', name: 'floor', type: 'int', args: [op('/', op('*', op('-', x, low), n), op('-', high, low))] }, lit(1)) };
  }
  if (called === 'format' && isText(b.args[0])) {
    const args = b.args.slice(1).map(at), text = value(b.args[0]);
    if (/%(?![s%])/.test(text)) no('FORMAT with something other than %s');
    let i = 0;
    return { is: 'fn', name: 'concat', type: 'text', args: text.split(/(%s|%%)/).filter(Boolean).map((t) => (t === '%s' ? args[i++] : lit(t === '%%' ? '%' : t))) };
  }
  if (called === 'translate') {
    const [a, from, to] = b.args.map(at);
    if (typeof from.v !== 'string' || typeof to.v !== 'string' || [...to.v].some((c) => from.v.includes(c))) no('TRANSLATE with these letters');
    return [...from.v].reduce((e, c, i) => ({ is: 'fn', name: 'replace', type: 'text', args: [e, lit(c), lit(to.v[i] ?? '')] }), a);
  }
  if (called === 'regexp_match') return { is: 'fn', name: 'regexp_match', of_type: 'text', args: b.args.map(at) };
  // Without a fraction, and the same for numbers that are not whole.
  if (called === 'div') { const [a, c] = b.args.map(at), whole = a.type === 'int' && c.type === 'int', by = { is: 'bin', op: '/', type: whole ? 'int' : 'number', a, b: c }; return whole ? by : { is: 'fn', name: 'trunc', type: 'int', args: [by] }; }
  if (called === 'date_bin' || called === 'time_bucket') return bucket(b.args.map(at), ctx);
  const fn = FN_NAME[called] ?? called;
  if (fn in FN) {
    if (b && fn !== 'grouping') only(said(fn), b, 'this', 'args', 'expression', 'expressions', 'no_parens', 'decimals', 'to');
    let args = b ? (k === 'function' ? b.args ?? [] : [b.this, b.expression, b.decimals, b.to, ...(b.expressions ?? [])].filter(Boolean)).map(at) : [];
    const type = args.map((a) => a.type).find((t) => t && t !== 'none' && t !== 'text') ?? args[0]?.type;
    if (/^(greatest|least|nullif)$/.test(fn)) args = args.map((a) => fit(a, type, ctx));
    if (fn === 'string_to_array') return { is: 'fn', name: fn, of_type: 'text', args };
    if (/^(lower|upper)$/.test(fn) && typeof args[0]?.v === 'string') return lit(fn === 'lower' ? args[0].v.toLowerCase() : args[0].v.toUpperCase());
    return { is: 'fn', name: fn, type: FN[called] === 0 || FN[fn] === 0 ? (fn === 'round' && args.length === 1 && args[0].type ? 'number' : type) : FN[fn] ?? FN[called], args };
  }
  return no(k === 'function' ? `the function ${b.name.toUpperCase()}` : said(k ?? 'this expression'));
}
