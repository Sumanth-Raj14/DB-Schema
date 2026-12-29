/**
 * Whole-query shapes that only some databases have: pivots, number series,
 * lateral joins, ROLLUP, ASOF, CONNECT BY, TOP … WITH TIES, recursive queries,
 * limited updates. Each is said again with what every database has, on the tree
 * of the first database, before translate.js looks at single functions.
 */
import { RESERVED } from './translateFunctions.js';
import { call, fill, isText, kind, name, node, num, one, parse, rewrite, shape, str, value } from './translateTree.js';

const PG = 'postgresql';
const shells = new Map();
const shell = (text) => { if (!shells.has(text)) shells.set(text, parse(text, PG)[0]); return shells.get(text); };
const SELECT = () => shell('SELECT 1').select;
const expr = (text, ...args) => fill(text, PG, args);
/** A query as a tree, $1 … being expressions. */
const query = (text, ...args) => fill(`(${text})`, PG, args.map(node)).subquery.this;

const id = (x) => (typeof x === 'string' ? { ...one('a', PG).column.name, name: x, quoted: !/^[a-z_][a-z0-9_]*$/i.test(x) } : x);
const col = (x, table) => ({ column: { ...one('a', PG).column, name: id(x), table: table ? id(table) : null } });
const as = (x, label) => ({ alias: { ...one('1 AS a', PG).alias, this: x, alias: id(label) } });
const derived = (q, label, lateral = false) => ({ subquery: { ...shell('SELECT 1 FROM (SELECT 1) AS q').select.from.expressions[0].subquery, this: q, alias: id(label), lateral } });
const table = (label, alias) => ({ table: { ...shell('SELECT 1 FROM t').select.from.expressions[0].table, name: id(label), alias: alias ? id(alias) : null } });
const from = (...items) => ({ ...shell('SELECT 1 FROM t').select.from, expressions: items });
const where = (x) => (x ? { ...shell('SELECT 1 WHERE 1 = 1').select.where_clause, this: x } : null);
const groupBy = (list) => (list.length ? { ...shell('SELECT 1 GROUP BY a').select.group_by, expressions: list } : null);
const orderBy = (list) => (list?.length ? { ...shell('SELECT 1 ORDER BY a').select.order_by, expressions: list } : null);
const sorted = (x, desc) => ({ ...shell('SELECT 1 ORDER BY a').select.order_by.expressions[0], this: x, desc: !!desc });
const limit = (n) => ({ ...shell('SELECT 1 LIMIT 1').select.limit, this: node(n) });
const paren = (x) => ({ paren: { this: x, trailing_comments: [] } });
export const conj = (a, b) => (a && b ? { and: { ...one('1 = 1 AND 2 = 2', PG).and, left: kind(a) === 'or' ? paren(a) : a, right: kind(b) === 'or' ? paren(b) : b } } : a ?? b);
const split = (x) => (kind(x) === 'and' ? [...split(x.and.left), ...split(x.and.right)] : kind(x) === 'paren' && kind(x.paren.this) === 'and' ? split(x.paren.this) : x ? [x] : []);
export const union = (list) => list.reduce((left, right) => ({ union: { ...shell('SELECT 1 UNION ALL SELECT 2').union, left, right } }));

const low = (x) => (typeof x === 'string' ? x : x?.name)?.toLowerCase();
const called = (x) => low(x?.table?.alias ?? x?.subquery?.alias ?? x?.alias?.alias ?? x?.lateral?.alias) ?? low(x?.table?.name);
const bare = (e) => (e.alias ? e.alias.this : e);
const label = (e) => e.alias?.alias ?? e.column?.name;
const used = (n) => { const out = []; rewrite(n, (k, b) => { if (k === 'column') out.push(b); }); return out; };
const uses = (n, t) => used(n).some((c) => low(c.table) === t);

const AGGREGATE = /^(j_s_o_n_(array|object)_agg|jsonb?_(object_)?agg|json_group_(array|object)|json_(array|object)agg|list|count|count_if|arg_max|arg_min|max_by|min_by|first|last|mode|sum|avg|min|max|string_agg|group_concat|list_agg|array_agg|any_value|median|logical_(and|or)|bitwise_\w+_agg|bool_(and|or)|std\w*|var\w*|aggregate_function|within_group|XQ_JOIN|XQ_ARGMAX|XQ_PCTL|XQ_MODE|XQ_ANYVAL|quantile\w*|percentile\w*|approx\w*|total)$/i;
/** MAX(a, b) of SQLite is no aggregate: it picks from the row. */
const isAggregate = (n) => AGGREGATE.test(kind(n)) || (AGGREGATE.test(name(n) ?? '') && !(/^(MAX|MIN)$/.test(name(n)) && n.function.args.length > 1));
export const aggregates = (n) => (Array.isArray(n) ? n.some(aggregates) : !!n && typeof n === 'object' && (n.window_function ? aggregates([Object.values(n.window_function.this ?? {}).map((x) => [x?.this, x?.args]), n.window_function.over]) : (Object.keys(n).length === 1 && kind(n) !== 'var' && isAggregate(n)) || Object.values(n).some(aggregates)));

/** `f` on each node from the top down; what it returns takes the node's place. Queries inside stay as they are. */
function outside(n, f) {
  if (Array.isArray(n)) return n.map((x) => outside(x, f));
  if (!n || typeof n !== 'object') return n;
  if (Object.keys(n).length === 1 && n[kind(n)] && typeof n[kind(n)] === 'object') { const out = f(kind(n), n[kind(n)], n); if (out !== undefined) return out; if (/^(select|subquery)$/.test(kind(n))) return n; }
  return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, outside(v, f)]));
}
/** The databases these rewrites were run on. The others keep what the parser makes of it. */
const TRIED = [PG, 'duckdb', 'mysql', 'sqlite', 'tsql', 'oracle'];
const ROW = { sqlite: 'rowid', postgresql: 'ctid', duckdb: 'rowid', oracle: 'rowid' };

/** What the parser stumbles over, said in a way it reads. */
export function readable(sql, dialect, ctx) {
  if (dialect === PG) sql = sql.replace(/^\s*TABLE\s+([\w."]+)/i, 'SELECT * FROM $1');
  if (dialect !== 'tsql') return sql;
  const top = /^\s*(DELETE|UPDATE)\s+TOP\s*\(?\s*(\d+)\s*\)?\s+(FROM\s+)?/i.exec(sql);
  if (top) { ctx.limit = Number(top[2]); sql = `${top[1]} ${/^d/i.test(top[1]) ? 'FROM ' : ''}${sql.slice(top[0].length)}`; }
  const unless = /^\s*IF\s+NOT\s+EXISTS\s*\(/i.exec(sql);
  if (unless) {
    let at = unless[0].length, depth = 1;
    for (; at < sql.length && depth; at++) depth += { '(': 1, ')': -1 }[sql[at]] ?? 0;
    const rest = /^\s*(?:BEGIN\s+)?(INSERT\s+(?:INTO\s+)?[\w.[\]"]+\s*\([^()]*\))\s*VALUES\s*\((.*)\)\s*;?\s*(?:END\s*;?\s*)?$/is.exec(sql.slice(at));
    if (rest && !/\)\s*,\s*\(/.test(rest[2])) sql = `${rest[1]} SELECT ${rest[2]} WHERE NOT EXISTS (${sql.slice(unless[0].length, at - 1)})`;
  }
  return sql.replace(/\b(TRY_)?PARSE\s*\(([^()]*?)\s+AS\s+(\w+(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?)(\s+USING\s+N?'[^']*')?\s*\)/gi, (m, safe, x, type) => `${safe ? 'TRY_' : ''}CAST(${x} AS ${type})`)
    .replace(/,\s*TYPE\s*\)\s*\.value\(\s*N?'[^']*'\s*,\s*N?'[^']*'\s*\)/gi, ')');
}

/**
 * @param {object} ctx from, to, say, tables (Map name → [[column, type]]), typeOf, later (what is done to the finished tree), limit (from DELETE TOP)
 */
export function wholeQueries(ast, ctx) {
  const { from: source, to, say, tables, typeOf } = ctx;
  if (source === to) return ast;
  let nr = 0;
  const fresh = (word) => `${word}${++nr === 1 ? '' : nr}`;
  /** Names of the columns something in FROM has, or null. */
  const columnsOf = (item, ctes = []) => {
    if (item?.table) {
      const cte = ctes.find((c) => low(c.alias) === low(item.table.name));
      return cte ? cte.columns?.length ? cte.columns.map((c) => c.name) : outputs(cte.this, ctes) : tables.get(low(item.table.name))?.map(([c]) => c) ?? null;
    }
    return item?.subquery ? (item.subquery.column_aliases?.length ? item.subquery.column_aliases.map((c) => c.name) : outputs(item.subquery.this, ctes)) : null;
  };
  const outputs = (q, ctes) => {
    while (q?.union || q?.intersect || q?.except) q = (q.union ?? q.intersect ?? q.except).left;
    const out = [];
    for (const e of q?.select?.expressions ?? [{}]) {
      if (e.star) {
        const items = [...(q.select.from?.expressions ?? []), ...(q.select.joins ?? []).map((j) => j.this)].filter((x) => !e.star.table || called(x) === low(e.star.table));
        for (const x of items) { const list = columnsOf(x, [...ctes, ...(q.select.with?.ctes ?? [])]); if (!list) return null; out.push(...list); }
      } else if (label(e)) out.push(label(e).name); else return null;
    }
    return out;
  };

  /* ── the select list and the sorting ── */

  const allOf = (b) => {
    let out = b;
    if (out.expressions.some((e) => e.star?.except?.length || e.star?.replace?.length)) {
      const items = [...(b.from?.expressions ?? []), ...(b.joins ?? []).map((j) => j.this)];
      const list = out.expressions.flatMap((e) => {
        if (!e.star?.except?.length && !e.star?.replace?.length) return [e];
        const mine = items.filter((x) => !e.star.table || called(x) === low(e.star.table));
        const cols = mine.map((x) => columnsOf(x, b.with?.ctes));
        if (cols.some((c) => !c)) return [null];
        const drop = new Set((e.star.except ?? []).map(low)), change = new Map((e.star.replace ?? []).map((r) => [low(r.alias ?? r.alias?.alias), r]));
        return mine.flatMap((x, i) => cols[i].filter((c) => !drop.has(low(c))).map((c) => (change.has(low(c)) ? as(change.get(low(c)).this, change.get(low(c)).alias) : col(c, items.length > 1 ? called(x) : null))));
      });
      if (list.includes(null)) say('The columns behind * are not known here. List them by name instead of leaving some out.');
      else out = { ...out, expressions: list };
    }
    const all = out.order_by?.expressions?.[0];
    if (/^ALL$/i.test(all?.this?.var?.this ?? '') && out.order_by.expressions.length === 1) out = { ...out, order_by: { ...out.order_by, expressions: out.expressions.map((e) => ({ ...all, this: label(e) ? col(label(e)) : bare(e) })) } };
    if (out.group_by?.all && !out.group_by.expressions?.length) out = { ...out, group_by: { ...out.group_by, all: null, expressions: out.expressions.map(bare).filter((e) => !aggregates(e)) } };
    return out;
  };

  /** The query as part of another, with its own columns by name, plus what it is sorted by. */
  const layered = (b, make, keep = () => null) => {
    if (b.expressions.some((e) => e.star)) return undefined;
    const names = b.expressions.map((e, i) => label(e) ?? id(`column${i + 1}`));
    if (new Set(names.map(low)).size < names.length) return undefined;
    const hidden = [];
    const order = (b.order_by?.expressions ?? []).map((o) => {
      const at = value(o.this), e = Number.isInteger(at) ? at - 1 : b.expressions.findIndex((x) => shape(bare(x)) === shape(o.this) || (o.this.column && !o.this.column.table && low(label(x)) === low(o.this.column.name)));
      if (e >= 0) return { ...o, this: col(names[e]) };
      hidden.push(o.this);
      return { ...o, this: col(`sort_${hidden.length}`) };
    });
    const plain = { ...b, expressions: [...b.expressions.map((e, i) => (label(e) ? e : as(e, names[i]))), ...hidden.map((x, i) => as(x, `sort_${i + 1}`))], order_by: null, limit: null, offset: null, fetch: null, top: null, with: null };
    return { ...SELECT(), expressions: names.map((n) => col(n)), from: from(derived(make(plain), fresh('part'))), where_clause: where(keep()), order_by: orderBy(order), limit: b.limit, offset: b.offset, fetch: b.fetch, top: b.top, with: b.with };
  };
  const ties = (b) => {
    const row = b.top?.with_ties || b.top?.percent ? b.top : b.fetch?.with_ties || b.fetch?.percent ? b.fetch : null;
    if (!row || !b.order_by || b.distinct || b.limit) return undefined;
    const n = row.this ?? row.count, rank = expr(row.with_ties ? 'RANK() OVER (ORDER BY a)' : 'ROW_NUMBER() OVER (ORDER BY a)');
    const mark = [as({ window_function: { ...rank.window_function, over: { ...rank.window_function.over, order_by: b.order_by.expressions } } }, 'place'), ...(row.percent ? [as(expr('COUNT(*) OVER ()'), 'of_all')] : [])];
    const most = row.percent ? expr('CEIL($1 * $2 / 100.0)', col('of_all'), n) : n;
    return layered({ ...b, top: null, fetch: null }, (q) => ({ select: { ...q, expressions: [...q.expressions, ...mark] } }), () => expr('$1 <= $2', col('place'), most));
  };

  /* ── GROUP BY ── */

  /** Columns that are neither grouped nor summarised. */
  const loose = (b) => {
    const groups = b.group_by?.expressions ?? [], by = new Set(), names = new Set();
    for (const g of groups) { const e = Number.isInteger(value(g)) ? bare(b.expressions[value(g) - 1] ?? {}) : bare(b.expressions.find((x) => x.alias && g.column && !g.column.table && low(x.alias.alias) === low(g.column.name)) ?? g); for (const x of [g, e]) { by.add(shape(x)); if (x?.column) names.add(low(x.column.name)); } }
    const out = new Map(), named = new Set(b.expressions.filter((e) => e.alias).map((e) => low(e.alias.alias)));
    // A column of the query around this one is fixed here.
    const near = [...(b.from?.expressions ?? []), ...(b.joins ?? []).map((j) => j.this)].map(called), outer = (c) => c.table && near.every(Boolean) && !near.includes(low(c.table));
    const look = (n, own) => outside(n, (k, v, whole) => {
      if (by.has(shape(whole))) return whole;
      if (k === 'window_function') { look(v.over, own); look(Object.values(v.this ?? {}).map((x) => [x?.this, x?.args]), own); return whole; }
      if (isAggregate(whole)) return whole;
      if (k === 'column' && !outer(v) && !names.has(low(v.name)) && !(own && !v.table && named.has(low(v.name)))) out.set(shape(whole), whole);
      return undefined;
    });
    look(b.expressions, false); look([b.having?.this, b.order_by?.expressions], true);
    return [...out.values()];
  };
  const grouped = (b) => {
    if (b.expressions.some((e) => e.star) || !['sqlite', 'mysql', PG].includes(source) || (to === 'mysql' && source === PG) || to === 'sqlite') return undefined;
    if (b.group_by?.expressions?.some((g) => /^(ROLLUP|CUBE|GROUPING SETS)$/.test(name(g)) || g.rollup) || (!b.group_by && !aggregates(b.expressions.filter((e) => !e.alias?.this.window_function && !e.window_function)))) return undefined;
    const free = loose(b);
    if (!free.length) return undefined;
    const more = () => ({ ...b, group_by: { ...b.group_by, expressions: [...b.group_by.expressions, ...free] } });
    // PostgreSQL and MySQL only allow this when the grouped key decides the value.
    if (source !== 'sqlite') return b.group_by ? more() : undefined;
    const tops = []; outside([b.expressions, b.having?.this], (k, v, whole) => { if (k === 'window_function') return whole; if (/^(min|max)$/.test(k)) tops.push(whole); return undefined; });
    const free1 = new Set(free.map(shape)), swap = (make) => { const go = (n) => outside(n, (k, v, whole) => (isAggregate(whole) ? whole : free1.has(shape(whole)) ? make(whole) : undefined)); return { ...b, expressions: b.expressions.map((e) => (e.column && free1.has(shape(e)) ? as(make(e), e.column.name) : go(e))), having: b.having && { ...b.having, this: go(b.having.this) }, order_by: b.order_by && { ...b.order_by, expressions: go(b.order_by.expressions) } }; };
    if (new Set(tops.map(shape)).size === 1) return swap((c) => call('XQ_ARGMAX', c, tops[0][kind(tops[0])].this, tops[0].max ? 'DESC' : 'ASC', ''));
    if (b.group_by?.expressions?.some((g) => g.column && low(g.column.name) === 'id')) return more();
    say(`${free[0].column.name.name} is neither grouped nor summarised. SQLite picks one of its values; the largest is taken here.`);
    return swap((c) => expr('MAX($1)', c));
  };

  const setsOf = (g) => {
    const items = (x) => (x.tuple ? x.tuple.expressions ?? [] : x.paren ? [x.paren.this] : [x]);
    const fn = name(g);
    if (fn === 'ROLLUP') return [...g.function.args.map((_, i) => g.function.args.slice(0, g.function.args.length - i).flatMap(items)), []];
    if (fn === 'CUBE') return g.function.args.reduce((acc, x) => acc.flatMap((s) => [[...s, ...items(x)], s]), [[]]);
    if (fn === 'GROUPING SETS') return g.function.args.flatMap((x) => (/^(ROLLUP|CUBE)$/.test(name(x)) ? setsOf(x) : [items(x)]));
    return [[g]];
  };
  const rolledUp = (b) => {
    let groups = b.group_by?.expressions ?? [];
    if (groups.at(-1)?.rollup && !groups.at(-1).rollup.expressions?.length) groups = [call('ROLLUP', ...groups.slice(0, -1))];
    const kinds = groups.map(name).filter((x) => /^(ROLLUP|CUBE|GROUPING SETS)$/.test(x));
    if (!kinds.length || !(to === 'sqlite' || (to === 'mysql' && (groups.length > 1 || kinds[0] !== 'ROLLUP')))) return undefined;
    const sets = groups.map(setsOf).reduce((acc, list) => acc.flatMap((a) => list.map((s) => [...a, ...s])), [[]]);
    const all = new Map(sets.flat().map((x) => [shape(x), x]));
    return layered({ ...b, group_by: { ...b.group_by, expressions: groups } }, (q) => union(sets.map((set) => {
      const own = new Set(set.map(shape));
      const put = (n) => outside(n, (k, v, whole) => {
        if (/^GROUPING(_ID)?$/.test(name(whole))) return num(v.args.reduce((acc, x) => acc * 2 + (own.has(shape(x)) ? 0 : 1), 0));
        if (isAggregate(whole)) return whole;
        return all.has(shape(whole)) && !own.has(shape(whole)) ? { null: null } : undefined;
      });
      return { select: { ...q, expressions: q.expressions.map((e) => (e.column ? as(put(e), e.column.name) : put(e))), group_by: groupBy(set), having: q.having && { ...q.having, this: put(q.having.this) } } };
    })));
  };

  /* ── what stands in FROM ── */

  const setItems = (b, f) => ({ ...b, from: b.from && { ...b.from, expressions: b.from.expressions.map((x) => f(x) ?? x) }, joins: b.joins?.map((j) => { const x = f(j.this, j); return x ? { ...j, this: x } : j; }) });
  const testOf = (c, v) => {
    const text = v.column ? v.column.name.name : undefined;
    return expr('$1 = $2', c, text === undefined ? v : typeOf(c) === 'int' || (typeOf(c) !== 'text' && /^\d+$/.test(text)) ? num(Number(text)) : str(text));
  };
  const pivoted = (p, ctes, wanted = new Map()) => {
    const item = p.this.column ? table(p.this.column.name) : p.this;
    const list = p.using?.length ? p.using : p.expressions, field = (p.fields?.[0] ?? p.expressions.find((x) => x.in))?.in;
    if (!field || p.fields?.length > 1) { say('This PIVOT finds its columns in the data. Name them with IN (…) and translate again.'); return undefined; }
    const taken = new Set(used([list, field.this]).map((c) => low(c.name)));
    const groups = p.group ? (p.group.group ?? p.group).expressions : columnsOf(item, ctes)?.filter((c) => !taken.has(low(c))).map((c) => col(c));
    if (!groups) { say('The columns of the table under PIVOT are not known here. Put a subquery with the columns there and translate again.'); return undefined; }
    const named = (x) => wanted.get(x.toLowerCase()) ?? { ...id(x), quoted: /[^a-z0-9_]/.test(x) };
    const cells = field.expressions.flatMap((v) => {
      const val = v.pivot_alias?.this ?? v.alias?.this ?? v, given = v.pivot_alias?.alias ?? v.alias?.alias;
      const word = given ? (given.column?.name.name ?? given.name ?? given.identifier?.name ?? given) : String(val.column ? val.column.name.name : value(val));
      return list.map((a) => {
        const agg = bare(a), k = kind(agg), body = agg[k], arg = body.star ? num(1) : body.this ?? body.args?.[0] ?? num(1);
        const cell = expr('CASE WHEN $1 THEN $2 END', testOf(field.this, val), arg);
        return as({ [k]: body.args ? { ...body, args: [cell, ...body.args.slice(1)] } : { ...body, star: false, this: cell } }, named(a.alias ? `${word}_${a.alias.alias.name}` : list.length > 1 ? `${word}_${k}` : word));
      });
    });
    return { select: { ...SELECT(), expressions: [...groups, ...cells], from: from(item), group_by: groupBy(groups) } };
  };
  const unpivoted = (item, columns, kindCol, valueCol, ctes) => {
    const taken = new Set(columns.map((c) => low(c.column?.name ?? c.identifier ?? c.name))), others = columnsOf(item, ctes)?.filter((c) => !taken.has(low(c)));
    if (!others) { say('The columns of the table under UNPIVOT are not known here. Put a subquery with the columns there and translate again.'); return undefined; }
    return union(columns.map((c) => { const at = c.column?.name ?? c.identifier ?? c.name; return { select: { ...SELECT(), expressions: [...others.map((x) => col(x)), as(str(at.name), kindCol), as(col(at), valueCol)], from: from(item), where_clause: where(expr('$1 IS NOT NULL', col(at))) } }; }));
  };
  const pivots = (b) => {
    const ctes = b.with?.ctes;
    return setItems(b, (x) => {
      const p = x.pivot ?? x.subquery?.this?.pivot;
      const q = x.unpivot ? unpivoted(x.unpivot.this, x.unpivot.columns, x.unpivot.name_column, x.unpivot.value_column, ctes) : p?.unpivot ? unpivotStatement(p, ctes) : p && pivoted(p, ctes, new Map(used([b.expressions, b.where_clause, b.group_by, b.having, b.order_by]).map((c) => [low(c.name), c.name])));
      return q && derived(q, x.unpivot?.alias ?? x.pivot?.alias ?? x.subquery?.alias ?? fresh('pivoted'));
    });
  };
  const unpivotStatement = (p, ctes) => { const into = p.into?.unpivot_columns, word = (x, other) => x?.var?.this ?? x?.column?.name ?? x?.identifier ?? other; return unpivoted(p.this.column ? table(p.this.column.name) : p.this, p.expressions, word(into?.this, 'name'), word(into?.expressions?.[0], 'value'), ctes); };

  const SERIES = /^(GENERATE_SERIES|RANGE)$/, SPLITS = /^(STRING_SPLIT|STRING_TO_TABLE|REGEXP_SPLIT_TO_TABLE|SPLIT_TO_TABLE)$/, TO_LIST = /^(STRING_TO_ARRAY|STRING_SPLIT|STR_SPLIT|SPLIT)$/, ITEMS = /^(JSON_EACH|JSONB?_ARRAY_ELEMENTS(_TEXT)?)$/, PAIRS = source === 'sqlite' || source === 'duckdb' ? /^$/ : /^(JSONB?_EACH(_TEXT)?|JSONB?_OBJECT_KEYS)$/;
  const plainJson = (x) => (/json/i.test(`${x?.cast?.to.data_type}${x?.cast?.to.name ?? ''}`) ? x.cast.this : x);
  /** JSON as rows with columns: OPENJSON … WITH, JSON_TABLE and jsonb_to_recordset say the same thing. */
  const records = (x) => {
    const inner = x.alias?.this ?? x;
    const at = (c) => `$${/^[A-Za-z_]\w*$/.test(c) ? `.${c}` : `."${c}"`}`, typed = (kindText) => (/^(TINY|SMALL|MEDIUM|BIG)?INT/i.test(kindText) ? one('CAST(1 AS SIGNED)', 'mysql').cast.to : parse(`CREATE TABLE t (a ${kindText})`, 'mysql')[0].create_table.columns[0].data_type);
    if (inner.open_j_s_o_n?.expressions?.length) {
      const o = inner.open_j_s_o_n, path = value(o.path) ?? o.path ?? '$';
      return { x: o.this, path: String(path), alias: x.alias?.alias, columns: o.expressions.map(({ open_j_s_o_n_column_def: c }) => { const n = c.this.var?.this ?? c.this.identifier?.name; return { name: n, path: value(c.path) ?? c.path ?? at(n), type: c.data_type, json: !!c.as_json }; }) };
    }
    if (inner.j_s_o_n_table) {
      const o = inner.j_s_o_n_table, list = (o.schema.j_s_o_n_schema ?? o.schema).expressions.map((c) => c.j_s_o_n_column_def), path = value(o.path) ?? '$';
      if (list.some((c) => c.nested_schema) || !/^\$[^*]*(\[\*\])?$/.test(path)) { say('A JSON_TABLE with lists inside lists was not translated.'); return undefined; }
      return { x: o.this, path: path.replace(/\[\*\]$/, ''), single: !path.endsWith('[*]'), alias: x.alias?.alias, columns: list.map((c) => ({ name: c.this.identifier.name, path: value(c.path), nr: !!c.ordinality, type: c.kind && !/^JSON$/i.test(c.kind) ? typed(c.kind) : null })) };
    }
    const [fn, names] = x.tuple?.expressions ?? [], known = /^JSONB?_TO_RECORD(SET)?$/.exec(name(fn) ?? '');
    if (known && names?.table_alias) return { x: fn.function.args[0], path: '$', single: !known[1], alias: names.table_alias.this.identifier, columns: names.table_alias.columns.map(({ column_def: c }) => ({ name: c.name.name, path: at(c.name.name), type: /^json/.test(c.data_type.data_type) ? null : c.data_type })) };
    return undefined;
  };
  const asRecords = (x, star, renames) => {
    const r = records(x);
    if (!r) return undefined;
    const json = plainJson(r.x);
    const text = isText(json) ? value(json).trim() : undefined, single = r.single || (r.path === '$' && text?.[0] === '{');
    if (!r.single && text === undefined && r.path === '$' && source === 'tsql') say('The JSON was read as a list of objects. If it holds one object and not a list, this gives nothing.');
    const list = r.path === '$' ? json : call('XQ_JSON', json, r.path, 'json'), whole = r.columns.every((c) => c.path !== '$'), alias = r.alias?.name ?? fresh('item'), row = single ? json : col('value', 'r');
    const make = (v, nr) => (c) => (c.nr ? nr : (() => { const p = single && r.path !== '$' ? r.path + c.path.slice(1) : c.path; const got = call('XQ_JSON', v, p, c.type && !c.json ? 'text' : 'json'); return p === '$' ? (c.type ? cast1(v, c.type) : v) : c.type && !c.json ? cast1(got, c.type) : got; })());
    const cast1 = (v, to1) => ({ cast: { ...one('CAST(1 AS INT)', PG).cast, this: v, to: to1 } });
    const items = (as1) => ({ alias: { ...shell('SELECT 1 FROM f(1) AS g(n)').select.from.expressions[0].alias, this: call('XQ_ITEMS', list, whole ? 'JSON' : 'TEXT'), alias: id(as1), column_aliases: [id('value'), ...(r.columns.some((c) => c.nr) ? [id('nr')] : [])] } });
    const nr = (as1) => ({ sqlite: expr('$1 + 1', col('key', as1)), tsql: expr('CAST($1 AS INT) + 1', col('key', as1)) }[to] ?? col('nr', as1));
    if (to === 'sqlite' && !single && !star && used(json).length) {
      for (const c of r.columns) renames.push([low(alias), low(c.name), make(col('value', alias), nr(alias))(c)]);
      return items(alias);
    }
    return derived({ select: { ...SELECT(), expressions: r.columns.map((c) => as(make(row, nr('r'))(c), c.name)), from: single ? null : from(items('r')) } }, r.alias ?? alias, used(json).length > 0);
  };
  const listed = (x) => (kind(x) === 'paren' ? listed(x.paren.this) : kind(x) === 'cast' && x.cast.to?.data_type === 'array' ? listed(x.cast.this) : x?.array_func?.expressions);
  const series = (args, exclusive, as1) => {
    let [a, b, step = num(1)] = args.length === 1 ? [num(0), args[0]] : args;
    const [amount, unit] = step.interval ? ctx.interval(step)?.[0] ?? [] : [value(step)];
    if (typeof (step.interval ? value(amount) : amount) !== 'number' || (step.interval && ctx.interval(step).length > 1)) return undefined;
    const n = step.interval ? value(amount) : amount;
    if (!step.interval && !unit) {
      if (exclusive) b = typeof value(b) === 'number' ? num(value(b) - Math.sign(n)) : expr(`$1 ${n > 0 ? '-' : '+'} 1`, b);
      if ([PG, 'duckdb'].includes(to)) return { native: [a, b, num(n)] };
      const [p, q] = [value(a), value(b)], known = typeof p === 'number' && typeof q === 'number', count = known ? Math.floor((q - p) / n) + 1 : undefined;
      if (count > 1000 && to === 'mysql') say(`MySQL stops a recursive query after 1000 steps. Run SET SESSION cte_max_recursion_depth = ${count} first.`);
      if (to === 'tsql') return query(`SELECT $1 + $2 * (ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) - 1) AS ${as1} FROM sys.all_columns AS a1${known && count <= 5000 ? '' : ' CROSS JOIN sys.all_columns AS a2'} LIMIT $3`.replace('$1 + $2 * (ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) - 1)', p === 1 && n === 1 ? 'ROW_NUMBER() OVER (ORDER BY (SELECT NULL))' : '$1 + $2 * (ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) - 1)'), a, num(n), known ? num(Math.max(count, 0)) : expr(`($1 - $2) / ${n} + 1`, b, a));
      return query(`WITH RECURSIVE series(${as1}) AS (SELECT $1${known && count > 0 ? '' : ` WHERE $1 ${n > 0 ? '<=' : '>='} $2`} UNION ALL SELECT ${as1} + $3 FROM series WHERE ${as1} + $3 ${n > 0 ? '<=' : '>='} $2) SELECT ${as1} FROM series`, a, b, num(n));
    }
    if ([PG, 'duckdb'].includes(to)) return { native: [a, exclusive && to === PG ? call('XQ_ADD', expr('CAST($1 AS TIMESTAMP)', b), -1, 'SECOND') : b, step] };
    const at = (x, by) => call('XQ_ADD', x, by, unit), stamp = (x) => (to === 'sqlite' ? call('XQ_ADD', x, 0, 'DAY') : expr('CAST($1 AS TIMESTAMP)', x)), test = exclusive ? '<' : '<=';
    if (/MONTH|YEAR|QUARTER/.test(unit) && !/-(0\d|1\d|2[0-8])( |$)/.test(value(bareDate(a)) ?? '')) say('Steps of a month from the 29th, 30th or 31st may land on another day here.');
    if (to === 'tsql') return query(`SELECT ${as1} FROM (SELECT $1 AS ${as1} FROM sys.all_columns AS a1 LIMIT $2) AS steps WHERE ${as1} ${test} $3`, at(stamp(a), expr(`$1 * (ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) - 1)`, num(n))), expr('$1 + 1', n === 1 ? call('XQ_DIFF', unit, a, b) : call('XQ_IDIV', call('XQ_DIFF', unit, a, b), n)), b);
    return query(`WITH RECURSIVE series(${as1}) AS (SELECT $1 UNION ALL SELECT $2 FROM series WHERE $2 ${test} $3) SELECT ${as1} FROM series`, stamp(a), at(col(as1), num(n)), stamp(b));
  };
  const bareDate = (x) => (x?.cast ? x.cast.this : x?.literal && x.literal.literal_type !== 'string' ? str(x.literal.value) : x);

  /** Functions that give rows. */
  const tableFunctions = (b) => {
    if (!TRIED.includes(to)) return undefined;
    const renames = [];
    let out = b;
    // SELECT unnest(…) beside other columns is a join to those rows.
    const spread = out.expressions.findIndex((e) => /^(UNNEST|GENERATE_SERIES|REGEXP_SPLIT_TO_TABLE|STRING_TO_TABLE|JSONB?_ARRAY_ELEMENTS(_TEXT)?)$/.test(name(bare(e)) ?? (bare(e).unnest ? 'UNNEST' : '')));
    if (spread >= 0) {
      const e = out.expressions[spread], as1 = label(e)?.name ?? low(name(bare(e)) ?? 'unnest');
      const item = { lateral: { ...shell('SELECT 1 FROM t CROSS JOIN LATERAL f(t.a) AS u(v)').select.joins[0].this.lateral, this: bare(e), alias: 'item', column_aliases: [as1] } };
      const join = { ...shell('SELECT 1 FROM t CROSS JOIN u').select.joins[0], this: item };
      out = { ...out, expressions: out.expressions.map((x, i) => (i === spread ? col(as1) : x)), ...(out.from ? { joins: [...(out.joins ?? []), join] } : { from: from(item) }) };
    }
    const star = out.expressions.some((e) => e.star);
    /** Something inside the values is asked for: they are objects or lists themselves. */
    const opened = (c, t) => { let found = false; rewrite(b, (k, v, whole) => { if (/json|arrow/i.test(k === 'function' ? v.name : k) && !/^XQ_/.test(v.name ?? '')) { const x = bare(k === 'function' ? v.args?.[0] : v.this)?.column; if (x && (low(x.name) === low(c) || (!x.table && low(x.name) === low(t)))) found = true; } return void whole; }); return found; };
    out = setItems(out, (x) => {
      const rowsOf = asRecords(x, star, renames);
      if (rowsOf) return rowsOf;
      const inner = x.alias?.this ?? x.lateral?.this ?? x, given = x.alias?.alias ?? x.lateral?.alias, cols = (x.alias?.column_aliases ?? x.lateral?.column_aliases ?? []).map((c) => c.name ?? c);
      const spelled = inner.unnest ? 'UNNEST' : inner.open_j_s_o_n ? 'OPENJSON' : name(inner), fn = spelled?.replace(/ WITH ORDINALITY$/, ''), args = inner.unnest ? [inner.unnest.this] : inner.open_j_s_o_n ? [inner.open_j_s_o_n.this] : inner.function?.args;
      if (!fn || !args) return undefined;
      const word = given?.name ?? given, as1 = cols[0] ?? (source === PG && word && !ITEMS.test(fn) ? word : { GENERATE_SERIES: source === 'tsql' ? 'value' : 'generate_series', RANGE: 'range', UNNEST: 'unnest', REGEXP_SPLIT_TO_TABLE: 'regexp_split_to_table', STRING_TO_TABLE: 'string_to_table' }[fn] ?? 'value');
      const list = fn === 'UNNEST' && listed(args[0]), apart = fn === 'UNNEST' && TO_LIST.test(name(args[0])) ? args[0].function.args : SPLITS.test(fn) ? args : null;
      const lateral = used(args).length > 0, numbered = fn !== spelled || inner.unnest?.with_ordinality || x.lateral?.ordinality ? cols[1] ?? 'ordinality' : fn === 'STRING_SPLIT' && args.length > 2 ? 'ordinal' : null;
      if (SERIES.test(fn)) {
        if (lateral && to === 'sqlite') { say('A series whose length differs per row has no counterpart in SQLite.'); return undefined; }
        const made = series(args, fn === 'RANGE', as1);
        if (!made) return undefined;
        if (!made.native) return derived(made, word ?? fresh('numbers'), lateral);
        return { alias: { ...shell('SELECT 1 FROM f(1) AS g(n)').select.from.expressions[0].alias, this: call('GENERATE_SERIES', ...made.native), alias: id(word ?? 'numbers'), column_aliases: [id(as1)] } };
      }
      if (list?.length) return derived(union(list.map((e, i) => ({ select: { ...SELECT(), expressions: [as(e, as1), ...(numbered ? [as(num(i + 1), numbered)] : [])] } }))), word ?? fresh('items'), lateral);
      // These three have no arrays; ARRAY_AGG makes a JSON list there.
      const held = fn === 'UNNEST' && args.length === 1 && !!bare(args[0])?.column && { sqlite: 'SQLite', tsql: 'SQL Server', mysql: 'MySQL' }[to];
      if (held && b.from?.expressions.some((t) => t.table)) say(`${held} has no arrays. The list is read as JSON text there.`);
      const rows = apart ? (fn !== 'REGEXP_SPLIT_TO_TABLE' || /^([^\\.*+?^${}()|[\]]|\\[.*+?^${}()|[\]])+$/.test(value(args[1]) ?? '') ? call('XQ_SPLITS', apart[0], isText(apart[1]) && fn === 'REGEXP_SPLIT_TO_TABLE' ? str(value(apart[1]).replaceAll('\\', '')) : apart[1]) : null) : ITEMS.test(fn) || held || (fn === 'OPENJSON' && !inner.open_j_s_o_n.expressions?.length) ? args.length === 1 && call('XQ_ITEMS', plainJson(args[0]), opened(as1, word) ? 'JSON' : 'TEXT') : null;
      const alias = word ?? fresh('item');
      const made = (call1, names) => ({ alias: { ...shell('SELECT 1 FROM f(1) AS g(n)').select.from.expressions[0].alias, this: call1, alias: id(alias), column_aliases: names.map(id) } });
      const asked = used([b.expressions, b.where_clause, b.group_by, b.order_by, b.joins?.map((j) => j.on)]).filter((c) => !c.table || low(c.table) === low(word)).map((c) => low(c.name));
      // The members of an object: names and values.
      const either = !PAIRS.test(fn) && /^(JSON_EACH|OPENJSON)$/.test(fn) && args.length === 1 && !inner.open_j_s_o_n?.expressions?.length, first = isText(args[0]) ? value(args[0]).trim()[0] : undefined;
      if (either && first === '[' && asked.includes('key')) {
        const names = ['sqlite', 'tsql'].includes(to) ? ['value'] : ['value', 'nr'], place = names[1] ? expr('$1 - 1', col('nr', alias)) : col('key', alias);
        renames.push([low(alias), 'key', source === 'tsql' && to !== 'tsql' ? expr('CAST($1 AS VARCHAR(10))', place) : to === 'tsql' ? expr('CAST($1 AS INT)', place) : place]);
        return made(call('XQ_ITEMS', args[0], 'TEXT'), names);
      }
      if (PAIRS.test(fn) || (either && (first === '{' || (first === undefined && asked.includes('key'))))) {
        const x = plainJson(args[0]);
        if (first === undefined && either) say(`${fn} was read as the members of one object, because the query uses their names.`);
        const [k = 'key', v = 'value'] = /KEYS$/.test(fn) ? [cols[0] ?? word ?? 'jsonb_object_keys'] : cols;
        const names = { sqlite: ['key', 'value'], tsql: ['key', 'value'] }[to] ?? [k, v];
        // SQLite and SQL Server count with the values as they are; elsewhere they come out as text.
        const known = isText(args[0]) && (() => { try { return Object.values(JSON.parse(value(args[0]))); } catch { return []; } })(), counted = () => { let found = false; rewrite(b, (kindOf, body) => { if (/^(add|sub|mul|div|sum|avg)$/.test(kindOf) && [body.left, body.right, body.this].some((y) => y?.column && low(y.column.name) === low(v) && (!y.column.table || low(y.column.table) === low(alias)))) found = true; }); return found; };
        const numeric = source !== PG && to !== 'sqlite' && !/KEYS$/.test(fn) && (known ? known.length > 0 && known.every((y) => typeof y === 'number') : counted());
        const asNumber = (y) => (numeric ? expr('CAST($1 AS DOUBLE PRECISION)', y) : y);
        if (names[0] !== k) renames.push([low(alias), low(k), col('key', alias)]);
        if (names[1] !== v) renames.push([low(alias), low(v), col('value', alias)]);
        if (['mysql', 'duckdb'].includes(to)) renames.push([low(alias), low(v), asNumber(call('XQ_PAIR', x, col(k, alias)))]);
        else if (numeric) renames.push([low(alias), low(v), asNumber(col(names[1], alias))]);
        return made(call('XQ_PAIRS', x), names);
      }
      if (!rows) return undefined;
      if (source === PG && word && !cols.length && ITEMS.test(fn)) renames.push([null, low(word), col(['sqlite', 'tsql'].includes(to) ? 'value' : as1, alias)]);
      if (name(rows) === 'XQ_ITEMS' && used([b.expressions, b.where_clause, b.order_by]).some((c) => /^(key|type|atom|fullkey|path)$/i.test(c.name.name) && low(c.table) === low(word))) { say('Only the values of a JSON list can be taken out this way, not their keys.'); return undefined; }
      // The name of the column cannot be chosen in SQLite and SQL Server.
      if (['sqlite', 'tsql'].includes(to) && as1.toLowerCase() !== 'value') renames.push([alias.toLowerCase(), as1.toLowerCase(), col('value', alias)]);
      if (numbered && ['sqlite', 'tsql'].includes(to)) renames.push([alias.toLowerCase(), low(numbered), expr(to === 'tsql' ? 'CAST($1 AS INT) + 1' : '$1 + 1', col('key', alias))]);
      return made(rows, [['sqlite', 'tsql'].includes(to) ? 'value' : as1, ...(numbered ? [numbered] : [])]);
    });
    // A subquery or function that looks at the tables beside it needs APPLY in SQL Server; one that does not is an ordinary join.
    if (out.joins) out = { ...out, joins: out.joins.map((j, i) => {
      if (j.this === b.joins?.[i]?.this) return j;
      const beside = j.this.subquery ? j.this.subquery.lateral : used(j.this.alias?.this).length > 0, left = /^(Left|OuterApply)$/.test(j.kind);
      if (to === 'tsql' && beside) return { ...j, kind: left ? 'OuterApply' : 'CrossApply', on: null };
      return /Apply$/.test(j.kind) && !(j.this.subquery?.lateral) ? { ...j, kind: left ? 'Left' : 'Cross', on: left ? one('TRUE', PG) : null } : j;
    }) };
    for (const [t, c, now] of renames) {
      const mine = (v) => low(v.name) === c && (!v.table || low(v.table) === t);
      const go = (n) => outside(n, (k, v, whole) => (k === 'column' && mine(v) ? (now.add ? paren(now) : now) : k === 'subquery' ? whole : undefined));
      out = { ...out, expressions: out.expressions.map((e) => (e.column && mine(e.column) ? as(go(e), e.column.name) : go(e))), where_clause: go(out.where_clause), group_by: go(out.group_by), having: go(out.having), order_by: go(out.order_by), joins: out.joins?.map((j) => ({ ...j, on: go(j.on) })) };
    }
    return out;
  };

  /* ── joins ── */

  const asof = (b) => (b.joins?.some((j) => /^AsOf/.test(j.kind)) ? { ...b, joins: b.joins.map((j) => {
    if (!/^AsOf/.test(j.kind) || !j.this.table || !j.on) return j;
    const mine = called(j.this), near = split(j.on).find((c) => /^[gl]te?$/.test(kind(c)));
    if (!near) { say('This ASOF JOIN was not translated.'); return j; }
    const k = kind(near), right = uses(near[k].right, mine), desc = right === /^gt/.test(k), left = /Left/.test(j.kind);
    if (to === 'sqlite' && b.with?.ctes?.some((c) => low(c.alias) === low(j.this.table.name))) {
      // A WITH query has no rowid to find the row by; the nearest value does it, as long as no two rows share it.
      const key = right ? near[k].right : near[k].left;
      const best = { subquery: { ...expr('(SELECT 1)').subquery, this: { select: { ...SELECT(), expressions: [expr(desc ? 'MAX($1)' : 'MIN($1)', key)], from: from(j.this), where_clause: where(j.on) } } } };
      return { ...j, kind: left ? 'Left' : 'Inner', on: conj(j.on, expr('$1 = $2', key, best)) };
    }
    const inner = { select: { ...SELECT(), expressions: [{ star: one('*', PG).star }], from: from(j.this), where_clause: where(j.on), order_by: orderBy([sorted(right ? near[k].right : near[k].left, desc)]), limit: limit(1) } };
    return { ...j, kind: left ? 'Left' : 'Cross', this: derived(inner, mine, true), on: left ? one('TRUE', PG) : null };
  }) } : undefined);

  /** VALUES (…), (…) as a query by itself: only PostgreSQL, SQLite and DuckDB read that. */
  const rowsAlone = (k, b) => {
    const rowsIn = (x) => (x?.values && !x.values.alias ? x.values.expressions : x?.select?.expressions.length === 1 && x.select.expressions[0].star && !x.select.joins?.length && !x.select.where_clause ? (x.select.from?.expressions[0]?.values ?? x.select.from?.expressions[0]?.subquery?.this?.values)?.expressions : undefined);
    const said = (x) => (rowsIn(x) ? union(rowsIn(x).map((r, i) => ({ select: { ...SELECT(), expressions: r.expressions.map((e, j) => (i ? e : as(e, `column${j + 1}`))) } }))) : x);
    if (!['mysql', 'tsql', 'oracle'].includes(to)) return undefined;
    if (b.with?.ctes?.some((c) => rowsIn(c.this))) return { [k]: { ...b, with: { ...b.with, ctes: b.with.ctes.map((c) => ({ ...c, this: said(c.this) })) } } };
    return /^(union|intersect|except)$/.test(k) && (rowsIn(b.left) || rowsIn(b.right)) ? { [k]: { ...b, left: said(b.left), right: said(b.right) } } : undefined;
  };

  const spelledUsing = (b) => {
    if (to !== 'tsql' || !b.joins?.some((j) => j.using?.length)) return undefined;
    const placed = [b.from.expressions.at(-1)], first = new Map();
    const has = (x, c) => columnsOf(x, b.with?.ctes)?.some((n) => low(n) === low(c));
    const joins = b.joins.map((j) => {
      const on = (j.using ?? []).map((c) => { const left = called(placed.find((x) => has(x, c)) ?? placed[0]); if (!first.has(low(c))) first.set(low(c), j.kind === 'Right' ? called(j.this) : j.kind === 'Full' ? [left, called(j.this)] : left); return expr('$1 = $2', col(c, left), col(c, called(j.this))); }).reduce(conj, null);
      placed.push(j.this);
      return on ? { ...j, using: [], on } : j;
    });
    if (b.expressions.some((e) => e.star)) say('A join with USING shows the shared column once; with ON it appears in both tables.');
    const own = (n) => outside(n, (k, v) => { const t = k === 'column' && !v.table && first.get(low(v.name)); return t ? (Array.isArray(t) ? expr('COALESCE($1, $2)', col(v.name, t[0]), col(v.name, t[1])) : { column: { ...v, table: id(t) } }) : undefined; });
    return { ...b, joins, expressions: b.expressions.map((e) => (e.column && Array.isArray(first.get(low(e.column.name))) && !e.column.table ? as(own(e), e.column.name) : own(e))), where_clause: own(b.where_clause), group_by: own(b.group_by), having: own(b.having), order_by: own(b.order_by) };
  };

  /** SQLite cannot look sideways in FROM, but a subquery in the select list or in ON can. */
  const sideways = (b) => {
    if (to !== 'sqlite') return undefined;
    let out = b;
    const extra = (b.from?.expressions ?? []).slice(1).filter((x) => x.subquery?.lateral).map((x) => ({ ...shell('SELECT 1 FROM t CROSS JOIN u').select.joins[0], this: x }));
    if (extra.length) out = { ...out, from: { ...out.from, expressions: out.from.expressions.filter((x) => !x.subquery?.lateral) }, joins: [...extra, ...(out.joins ?? [])] };
    const at = (out.joins ?? []).findIndex((j) => j.this.subquery && (j.this.subquery.lateral || /Apply$/.test(j.kind)));
    if (at < 0) return extra.length ? out : undefined;
    const j = out.joins[at], s = j.this.subquery, mine = low(s.alias), left = /^(Left|OuterApply)$/.test(j.kind), inner = s.this.select;
    const refuse = () => { say(`The lateral join to ${s.alias?.name ?? 'a subquery'} was not translated: SQLite has none.`); return undefined; };
    if (!mine) return refuse();
    const rest = { ...out, joins: out.joins.filter((_, i) => i !== at) };
    const swap = (map, base, more) => {
      const go = (n) => outside(n, (k, v) => { if (k !== 'column') return undefined; const e = low(v.table) === mine ? map(low(v.name)) : v.table ? undefined : map(low(v.name), true); return e && (/^(column|function|subquery|literal|case)$/.test(kind(e)) ? e : paren(e)); });
      const deep = (n) => rewrite(n, (k, v) => (k === 'column' && low(v.table) === mine ? map(low(v.name)) : undefined));
      return { ...base, expressions: base.expressions.map((e) => (e.column && (low(e.column.table) === mine || (!e.column.table && map(low(e.column.name), true))) ? as(go(e), e.column.name) : deep(go(e)))), where_clause: where(conj(deep(go(base.where_clause?.this)), more)), group_by: go(base.group_by), having: go(base.having), order_by: go(base.order_by), joins: base.joins.map((x) => ({ ...x, this: deep(x.this), on: deep(go(x.on)) })) };
    };
    if (out.expressions.some((e) => e.star && (!e.star.table || low(e.star.table) === mine))) return refuse();
    // (VALUES (…), (…)) and SELECT without a table: worked out from the row beside it.
    const rows = s.this.values ? s.this.values.expressions.map((r) => r.expressions) : (function list(q) { return q.union?.all ? (list(q.union.left) && list(q.union.right) ? [...list(q.union.left), ...list(q.union.right)] : null) : q.select && !q.select.from && !q.select.where_clause ? [q.select.expressions] : null; })(s.this);
    if (rows) {
      const names = s.column_aliases?.length ? s.column_aliases.map(low) : rows[0].map((e) => low(label(e))), nth = (c) => names.indexOf(c);
      if (rows.length === 1) return sideways(swap((c) => (nth(c) < 0 ? undefined : bare(rows[0][nth(c)])), rest)) ?? swap((c) => (nth(c) < 0 ? undefined : bare(rows[0][nth(c)])), rest);
      const numbers = derived(union(rows.map((_, i) => ({ select: { ...SELECT(), expressions: [as(num(i + 1), 'nr')] } }))), s.alias);
      const pick = (c) => (nth(c) < 0 ? undefined : expr(`CASE $1 ${rows.map((_, i) => `WHEN ${i + 1} THEN $${i + 2}`).join(' ')} END`, col('nr', mine), ...rows.map((r) => bare(r[nth(c)]))));
      const made = swap(pick, { ...rest, joins: rest.joins }); made.joins = [...made.joins.slice(0, at), { ...shell('SELECT 1 FROM t CROSS JOIN u').select.joins[0], this: numbers }, ...made.joins.slice(at)];
      return sideways(made) ?? made;
    }
    if (!inner) return refuse();
    const whole = !inner.group_by && aggregates(inner.expressions), single = whole || value(inner.limit?.this ?? inner.top?.this) === 1, only = inner.from?.expressions.length === 1 && !inner.joins?.length && inner.from.expressions[0].table;
    const named = new Map(inner.expressions.filter((e) => !e.star).map((e, i) => [low(s.column_aliases?.[i] ?? label(e)), bare(e)]));
    const star = inner.expressions.some((e) => e.star);
    if (only && !aggregates(inner.expressions) && !inner.group_by && !inner.distinct && !aggregates(out.expressions.length ? [] : [])) {
      // JOIN t AS x ON x.rowid IN (SELECT t.rowid … LIMIT n)
      const old = low(only.alias ?? only.name), key = { select: { ...inner, expressions: [col('rowid', only.alias ?? only.name)] } };
      const mineNow = (e) => rewrite(e, (k, v) => (k === 'column' && (low(v.table) === old || !v.table) ? { column: { ...v, table: s.alias } } : undefined));
      const map = (c, unsaid) => (named.has(c) ? mineNow(named.get(c)) : star && !unsaid ? col(c, s.alias) : undefined);
      const on = { in: { ...one('a IN (SELECT 1)', PG).in, this: col('rowid', s.alias), query: key, expressions: [] } };
      const made = swap(map, rest);
      made.joins = [...made.joins.slice(0, at), { ...shell(`SELECT 1 FROM t ${left ? 'LEFT ' : ''}JOIN u ON 1 = 1`).select.joins[0], this: { table: { ...only, alias: s.alias } }, on: conj(on, j.on && !j.on.boolean?.value ? j.on : null) }, ...made.joins.slice(at)];
      return sideways(made) ?? made;
    }
    if (!single || star) return refuse();
    const cell = (c) => (named.has(c) ? { subquery: { ...expr('(SELECT 1)').subquery, this: { select: { ...inner, expressions: [named.get(c)] } } } } : undefined);
    const made = swap(cell, rest, left || whole ? null : expr('EXISTS (SELECT 1)').exists && { exists: { ...expr('EXISTS (SELECT 1)').exists, this: { select: inner } } });
    return sideways(made) ?? made;
  };

  const fullJoin = (b) => {
    if (to !== 'mysql' || b.group_by || b.distinct || aggregates(b.expressions) || b.joins?.filter((j) => j.kind === 'Full').length !== 1 || b.joins.at(-1).kind !== 'Full' || b.from.expressions.length > 1) return undefined;
    const j = b.joins.at(-1), mine = called(j.this), eq = split(j.on).find((c) => c.eq?.left.column && c.eq.right.column);
    if (!eq) return undefined;
    const key = low(eq.eq.left.column.table) === mine ? eq.eq.right : eq.eq.left, side = (q, kindOf, more) => ({ select: { ...q, joins: [...q.joins.slice(0, -1), { ...j, kind: kindOf }], where_clause: where(conj(q.where_clause?.this, more)) } });
    return layered(b, (q) => union([side(q, 'Left'), side(q, 'Right', expr('$1 IS NULL', key))]));
  };

  /** PERCENTILE_CONT … OVER (PARTITION BY …): a subquery over the same rows. */
  const windowed = (b) => {
    if (![PG, 'mysql', 'sqlite'].includes(to)) return undefined;
    const wants = (w) => w.over && !w.over.order_by?.length && (w.this.median || /^PERCENTILE_/i.test(w.this.within_group?.this.aggregate_function?.name ?? '') || /^QUANTILE/i.test(w.this.aggregate_function?.name ?? ''));
    let found = false;
    const only = b.from?.expressions.length === 1 && !b.joins?.length && !b.group_by && b.from.expressions[0].table;
    const go = (n) => outside(n, (k, w) => {
      if (k !== 'window_function' || !wants(w)) return undefined;
      if (!only) { say('A percentile over a window was not translated here. Group the rows in a subquery first.'); return undefined; }
      found = true;
      const near = (x) => rewrite(x, (kk, v) => (kk === 'column' && (!v.table || low(v.table) === low(only.alias ?? only.name)) ? { column: { ...v, table: id('same') } } : undefined));
      const far = (x) => rewrite(x, (kk, v) => (kk === 'column' && !v.table ? { column: { ...v, table: only.alias ?? only.name } } : undefined));
      const match = (w.over.partition_by ?? []).map((p) => expr('$1 IS NOT DISTINCT FROM $2', near(p), far(p))).reduce(conj, null);
      return { subquery: { ...expr('(SELECT 1)').subquery, this: { select: { ...SELECT(), expressions: [near(w.this)], from: from({ table: { ...only, alias: id('same') } }), where_clause: where(conj(match, near(b.where_clause?.this))) } } } };
    });
    const expressions = go(b.expressions);
    return found ? { ...b, expressions } : undefined;
  };

  /* ── recursive queries ── */

  const recursive = (b) => {
    if (!b.with?.ctes?.length) return undefined;
    let any = false;
    const ctes = b.with.ctes.map((c) => {
      const mine = low(c.alias), u = c.this.union;
      const self = u && JSON.stringify(rewrite(u.right, (k, v) => (k === 'table' && low(v.name) === mine ? { literal: { literal_type: 'string', value: '\u0001self' } } : undefined))).includes('\\u0001self');
      if (!self) return c;
      any = true;
      let { left, right } = u;
      // (VALUES (…)) as the first half: a SELECT can be given types.
      const row = left.select?.expressions.length === 1 && left.select.expressions[0].star && left.select.from?.expressions[0]?.values?.expressions;
      if (row?.length === 1) left = { select: { ...SELECT(), expressions: row[0].expressions.map((e, i) => (c.columns?.[i] ? as(e, c.columns[i]) : e)) } };
      let columns = c.columns?.length ? c.columns : (left.select?.expressions ?? []).map(label), body = u;
      if (!left.select || !right.select) return c;
      if (u.limit && to !== 'sqlite') {
        // One row leads to one row, so the limit is a number of steps.
        if (left.select.from || right.select.joins?.length || right.select.from.expressions.length > 1 || columns.some((x) => !x)) say('A LIMIT inside a recursive query was not translated.');
        else {
          left = { select: { ...left.select, expressions: [...left.select.expressions, as(num(1), 'step')] } };
          right = { select: { ...right.select, expressions: [...right.select.expressions, expr('$1 + 1', col('step'))], where_clause: where(conj(right.select.where_clause?.this, expr('$1 < $2', col('step'), u.limit.this ?? u.limit))) } };
          columns = [...columns, id('step')]; body = { ...u, limit: null };
        }
      }
      if (to !== 'sqlite') {
        const [ls, rs] = [left.select.expressions, right.select.expressions];
        const types = ls.map((e, i) => { const [p, q] = [typeOf(bare(e)), typeOf(bare(rs[i] ?? e))]; return bare(rs[i] ?? e).column ? undefined : p === 'text' && ['date', 'timestamp'].includes(q) ? q.toUpperCase() : p === 'text' || q === 'text' ? (to === 'mysql' ? 'CHAR(1000)' : 'TEXT') : p === 'int' && q === 'number' ? 'DECIMAL(38, 10)' : undefined; });
        // The first row decides how long the text may grow, and SQLite has no way to write that length down.
        if (types.includes('CHAR(1000)')) ctx.later.push((tree) => rewrite(tree, (k, v) => (k === 'cast' && /^(char|var_char|text)$/i.test(v.to.data_type) && !v.to.length ? { cast: { ...v, to: { data_type: 'char', length: 1000 } } } : undefined)));
        const cast = (list) => list.map((e, i) => { const x = types[i] && expr(`CAST($1 AS ${types[i]})`, bare(e)); return !x ? e : label(e) ? as(x, label(e)) : x; });
        left = { select: { ...left.select, expressions: cast(ls) } };
        if (to !== 'mysql') right = { select: { ...right.select, expressions: cast(rs) } };
      }
      return { ...c, ...(c.columns?.length || columns.length > left.select.expressions.length - (body === u ? 0 : 1) ? { columns } : {}), this: { union: { ...body, left, right } } };
    });
    if (any && to === 'tsql') ctx.unlimited = true;
    else if (any && source === 'tsql' && to !== 'oracle') ctx.later.push((tree) => rewrite(tree, (k, v) => ((k === 'select' || k === 'insert') && v.with?.ctes?.some((c) => ctes.some((d) => low(d.alias) === low(c.alias))) ? { [k]: { ...v, with: { ...v.with, recursive: true } } } : undefined)));
    return any ? { ...b, with: { ...b.with, recursive: true, ctes } } : undefined;
  };

  /** Oracle's START WITH … CONNECT BY PRIOR. */
  const connected = (b) => {
    if (!b.connect || to === 'oracle') return undefined;
    const isLevel = (x) => x?.pseudocolumn?.kind === 'Level', c = b.connect.connect, item = b.from.expressions[0];
    const most = c && (c.lte && isLevel(c.lte.left) ? c.lte.right : c.lt && isLevel(c.lt.left) ? expr('$1 - 1', c.lt.right) : null);
    if (most && low(item.table?.name) === 'dual') {
      const rows = series([num(1), most], false, 'level_nr');
      const item1 = rows.native ? { alias: { ...shell('SELECT 1 FROM f(1) AS g(n)').select.from.expressions[0].alias, this: call('GENERATE_SERIES', ...rows.native), alias: id('steps'), column_aliases: [id('level_nr')] } } : derived(rows, 'steps');
      return rewrite([{ select: { ...b, connect: null, from: from(item1) } }], (k, v, n) => (isLevel(n) ? col('level_nr') : undefined))[0].select;
    }
    const t = item.table;
    if (!t || b.from.expressions.length > 1 || b.joins?.length || b.connect.nocycle) { say('CONNECT BY was not translated. Write it as a recursive WITH.'); return undefined; }
    const cols = columnsOf(item), mine = low(t.alias ?? t.name), paths = [];
    if (!cols) { say('CONNECT BY needs the columns of the table, which are not known here.'); return undefined; }
    const side = (x, to1) => rewrite(x, (k, v) => (k === 'column' ? { column: { ...v, table: id(to1) } } : undefined));
    const step = rewrite(rewrite(c, (k, v) => (k === 'prior' ? { prior: { ...v, this: side(v.this, 'up') } } : undefined)), (k, v) => (k === 'column' && low(v.table) !== 'up' ? { column: { ...v, table: id('down') } } : k === 'prior' ? v.this : undefined));
    const cooked = (n) => rewrite(n, (k, v, whole) => {
      if (isLevel(whole)) return col('level_nr');
      if (name(whole) === 'SYS_CONNECT_BY_PATH') { paths.push(['path', v.args[0], v.args[1]]); return col(`path_${paths.length}`); }
      if (k === 'connect_by_root') { paths.push(['root', v.this.var ? col(v.this.var.this) : v.this]); return col(`root_${paths.length}`); }
      return k === 'column' && low(v.table) === mine ? { column: { ...v, table: null } } : undefined;
    });
    const expressions = cooked(b.expressions).map((e, i) => (b.expressions[i].column || e.alias ? e : as(e, isLevel(b.expressions[i]) ? 'level' : `column${i + 1}`)));
    const after = cooked(b.where_clause?.this), order = b.order_by && { ...b.order_by, siblings: false, expressions: b.order_by.expressions.map((o) => ({ ...o, this: cooked(o.this) })) };
    if (b.order_by?.siblings) { paths.push(['path', b.order_by.expressions[0].this, str('/')]); order.expressions = [sorted(col(`path_${paths.length}`))]; say('ORDER SIBLINGS BY became an order by the path from the top. Check it when names contain a slash or are numbers.'); }
    const extra = (up) => paths.map(([what, x, sep], i) => as(what === 'root' ? (up ? col(`root_${i + 1}`, 'up') : side(x, 'down')) : up ? expr('$1 || $2 || $3', col(`path_${i + 1}`, 'up'), sep, side(x, 'down')) : expr('$1 || $2', sep, side(x, 'down')), `${what}_${i + 1}`));
    const down = { table: { ...t, alias: id('down') } }, join = { ...shell('SELECT 1 FROM t JOIN u ON 1 = 1').select.joins[0], this: table('tree', 'up'), on: step };
    const tree = { ...shell('WITH RECURSIVE t AS (SELECT 1) SELECT 1').select.with.ctes[0], alias: id('tree'), columns: [], this: union([
      { select: { ...SELECT(), expressions: [...cols.map((x) => col(x, 'down')), as(num(1), 'level_nr'), ...extra(false)], from: from(down), where_clause: where(side(b.connect.start, 'down')) } },
      { select: { ...SELECT(), expressions: [...cols.map((x) => col(x, 'down')), as(expr('$1 + 1', col('level_nr', 'up')), 'level_nr'), ...extra(true)], from: from(down), joins: [join] } }]) };
    return { ...b, connect: null, expressions, from: from(table('tree')), where_clause: where(after), order_by: order, with: { ...shell('WITH RECURSIVE t AS (SELECT 1) SELECT 1').select.with, ctes: [...(b.with?.ctes ?? []), tree] } };
  };

  /* ── statements that change rows ── */

  const limited = (k, b) => {
    const most = b.limit ? b.limit.this ?? b.limit : ctx.limit ? num(ctx.limit) : null;
    const cte = k === 'delete' && b.with?.ctes?.find((c) => low(c.alias) === low(b.table?.name));
    const pick = (inner, key) => ({ in: { ...one('a IN (SELECT 1)', PG).in, this: col(key), query: inner, expressions: [] } });
    const key = ROW[to] ?? (tables.get(low((cte ? cte.this.select?.from?.expressions[0].table : b.table)?.name))?.some(([c]) => low(c) === 'id') ? 'id' : undefined);
    if (cte && to !== 'tsql') {
      const q = cte.this.select, t = q?.from?.expressions.length === 1 && !q.joins?.length && q.from.expressions[0].table;
      if (!t || !key) { say('Deleting through a WITH query was not translated.'); return undefined; }
      if (!ROW[to]) say('The id column was taken to be different in every row.');
      const rows = { select: { ...SELECT(), expressions: [col('row_key')], from: from(derived({ select: { ...q, expressions: [as(col(key), 'row_key'), ...q.expressions] } }, b.table.name)), where_clause: b.where_clause } };
      const others = b.with.ctes.filter((c) => c !== cte);
      return { delete: { ...b, table: { ...t, alias: null }, with: others.length ? { ...b.with, ctes: others } : null, where_clause: where(pick(rows, key)) } };
    }
    if (!most) return undefined;
    if (to === 'mysql') { ctx.later.push((tree) => tree.map((s) => (s[k] ? { [k]: { ...s[k], limit: most, order_by: b.order_by } } : s))); return { [k]: { ...b, limit: null, order_by: null } }; }
    const rows = (cols) => ({ select: { ...SELECT(), expressions: cols, from: from({ table: b.table }), where_clause: b.where_clause, order_by: b.order_by, limit: limit(most) } });
    if (to === 'tsql') {
      const some = { ...shell('WITH t AS (SELECT 1) SELECT 1').select.with, ctes: [{ ...shell('WITH t AS (SELECT 1) SELECT 1').select.with.ctes[0], alias: id('chosen'), this: rows([{ star: one('*', PG).star }]) }] };
      return { [k]: { ...b, table: table('chosen').table, limit: null, order_by: null, where_clause: null, with: some } };
    }
    if (!key) { say(`${k.toUpperCase()} … LIMIT was not translated.`); return undefined; }
    return { [k]: { ...b, limit: null, order_by: null, where_clause: where(pick(rows([col(key)]), key)) } };
  };
  const givesBack = (k, b) => {
    const list = b.output?.columns ?? (b.returning?.length ? b.returning : null);
    if (!list || (source !== 'tsql' && to !== 'tsql' && to !== 'mysql')) return undefined;
    const none = { [k]: { ...b, output: null, returning: [] } };
    if (to === 'mysql') { say(`MySQL does not give back the rows it ${{ insert: 'inserts (a new number is in LAST_INSERT_ID())', update: 'changes', delete: 'deletes' }[k]}. Read them in a query of their own.`); return none; }
    const old = k === 'delete' ? 'deleted' : 'inserted';
    if (k === 'update' && used(list).some((c) => low(c.table) === 'deleted')) say('The values from before the update cannot be given back here; the new ones are.');
    const own = (n) => rewrite(n, (kk, v) => (kk === 'column' ? { column: { ...v, table: to === 'tsql' ? id(old) : null } } : kk === 'star' ? { star: { ...v, table: to === 'tsql' ? id(old) : null } } : undefined));
    const out = own(list);
    ctx.later.push((tree) => tree.map((s) => (s[k] ? { [k]: { ...s[k], ...(to === 'tsql' ? { output: { ...shellOutput(), columns: out } } : { returning: out }) } } : s)));
    return none;
  };
  const shellOutput = () => parse('DELETE FROM t OUTPUT deleted.id', 'tsql')[0].delete.output;

  /** MERGE for databases without it: change what is there, then add what is not. */
  const merged = (b) => {
    if (!['sqlite', 'mysql'].includes(to)) return to === 'tsql' ? undefined : [{ merge: rewrite(b, (k, v) => (k === 'when' && v.then?.tuple ? { when: { ...v, then: rewrite(v.then, (kk, e) => (kk === 'eq' && e.left.column?.table ? { eq: { ...e, left: { column: { ...e.left.column, table: null } } } } : undefined)) } } : undefined)) }];
    const whens = (b.whens?.whens?.expressions ?? []).map((w) => w.when), target = b.this.alias?.this ?? b.this, alias = low(b.this.alias?.alias ?? target.table?.alias ?? target.table?.name ?? target.column?.name);
    const t = target.table ?? table(target.column?.name ?? target.identifier).table, other = b.using.alias && !b.using.table && !b.using.subquery ? { ...(b.using.alias.this.table || b.using.alias.this.subquery ? b.using.alias.this : table(b.using.alias.this.column?.name)) } : b.using;
    const s = b.using.alias && !b.using.table ? { [kind(other)]: { ...other[kind(other)], alias: b.using.alias.alias, column_aliases: b.using.alias.column_aliases ?? other[kind(other)].column_aliases } } : other;
    const own = (n) => rewrite(n, (k, v) => (k === 'column' && low(v.table) === alias ? { column: { ...v, table: t.name } } : undefined));
    const out = [], last = [], before = [];
    for (const w of whens) {
      const parts = w.then?.tuple?.expressions, act = parts?.[0]?.var?.this?.toUpperCase() ?? w.then?.var?.this?.toUpperCase(), test = own([b.on.paren?.this ?? b.on, w.condition ?? null, ...(w.matched?.boolean?.value ?? w.matched ? before.map((c) => expr('CASE WHEN $1 THEN 0 ELSE 1 END = 1', c)) : [])].reduce(conj));
      if ((w.matched?.boolean?.value ?? w.matched) && w.condition) before.push(w.condition);
      const matched = w.matched?.boolean?.value ?? w.matched, source1 = w.source?.boolean?.value ?? w.source;
      if ((!matched && !source1 && act !== 'INSERT') || !act) return undefined;
      if (source1 && !matched) {
        // Rows of the target that the source does not have. They go first: later steps do not touch them.
        const gone = where(conj({ not: { ...expr('NOT 1 = 1').not, this: { exists: { ...expr('EXISTS (SELECT 1)').exists, this: { select: { ...SELECT(), from: from(s), where_clause: where(own(b.on.paren?.this ?? b.on)) } } } } } }, own(w.condition ?? null)));
        if (act === 'DELETE') out.unshift({ delete: { ...shell('DELETE FROM t WHERE 1 = 1').delete, table: { ...t, alias: null }, where_clause: gone } });
        else if (act === 'UPDATE') out.unshift({ update: { ...shell('UPDATE t SET a = 1 WHERE 1 = 1').update, table: { ...t, alias: null }, set: (parts[1].tuple?.expressions ?? [parts[1]]).map((x) => [(x.eq.left.column?.name ?? x.eq.left.identifier), own(x.eq.right)]), where_clause: gone } });
        else return undefined;
        continue;
      }
      if (act === 'UPDATE') out.push({ update: { ...shell('UPDATE t SET a = 1 FROM s WHERE 1 = 1').update, table: { ...t, alias: null }, set: (parts[1].tuple?.expressions ?? [parts[1]]).map((x) => [(x.eq.left.column?.name ?? x.eq.left.identifier), own(x.eq.right)]), from_clause: from(s), where_clause: where(test) } });
      else if (act === 'DELETE') last.push({ delete: { ...shell('DELETE FROM t WHERE 1 = 1').delete, table: { ...t, alias: null }, where_clause: where({ exists: { ...expr('EXISTS (SELECT 1)').exists, this: { select: { ...SELECT(), from: from(s), where_clause: where(test) } } } }) } });
      else if (act === 'INSERT') {
        const cols = (parts[1].tuple?.expressions ?? [parts[1]]).map((x) => x.column?.name ?? x.identifier), vals = parts[2].tuple?.expressions ?? [parts[2]];
        out.push({ insert: { ...shell('INSERT INTO t (a) SELECT 1').insert, table: { ...t, alias: null }, columns: cols, query: { select: { ...SELECT(), expressions: vals, from: from(s), where_clause: where({ not: { ...expr('NOT 1 = 1').not, this: { exists: { ...expr('EXISTS (SELECT 1)').exists, this: { select: { ...SELECT(), from: from({ table: { ...t, alias: null } }), where_clause: where(test) } } } } } }) } } } });
      } else return undefined;
    }
    if (last.length && whens.some((w) => w.condition)) say('MERGE looks at every row once, as it was before. These steps look at what the step before left: check the rows that are deleted.');
    out.push(...last);
    if (out.length > 1) say(`${ctx.label(to)} has no MERGE. It became ${out.length} statements; run them in one transaction.`);
    return out;
  };

  /* ── STUFF((SELECT ', ' + x … FOR XML PATH('')), 1, 2, '') joins values ── */
  const joinedText = (q, cut) => {
    const s = q?.select;
    if (!s?.for_xml?.length || s.expressions.length !== 1) return undefined;
    const parts = (function flat(x) { return kind(x) === 'add' ? [...flat(x.add.left), ...flat(x.add.right)] : [x]; })(bare(s.expressions[0]));
    const [first, last] = [parts[0], parts.at(-1)], sep = cut ? first : isText(last) && parts.length > 1 ? last : isText(first) && parts.length > 1 ? first : str('');
    if (cut && (!isText(first) || value(first).length !== cut)) return undefined;
    const x = parts.filter((p) => p !== sep).reduce((a, c) => ({ add: { ...one('1 + 1', PG).add, left: a, right: c } }));
    const made = expr('STRING_AGG($1, $2)', x, sep).string_agg;
    return { value: { subquery: { ...expr('(SELECT 1)').subquery, this: { select: { ...s, distinct: false, for_xml: [], order_by: null, expressions: [{ string_agg: { ...made, distinct: !!s.distinct, order_by: s.order_by?.expressions } }] } } } }, cut, end: sep === last && parts.length > 1, sep };
  };

  /** (a, b) = (1, 2) and (a, b) IN (…), for SQL Server. */
  const rowValues = (k, b) => {
    const list = (x) => x?.tuple?.expressions, pairs = (p, q) => p.map((x, i) => expr('$1 = $2', x, q[i])).reduce(conj);
    if ((k === 'eq' || k === 'neq') && list(b.left) && list(b.right)) { const all = pairs(list(b.left), list(b.right)); return k === 'eq' ? paren(all) : expr('NOT ($1)', all); }
    if (k !== 'in' || !list(b.this)) return undefined;
    const mine = list(b.this);
    if (b.expressions?.length && b.expressions.every(list)) { const any = b.expressions.map((x) => paren(pairs(mine, list(x)))).reduce((p, q) => ({ or: { ...one('1 = 1 OR 2 = 2', PG).or, left: p, right: q } })); return b.not ? expr('NOT ($1)', any) : paren(any); }
    const names = b.query && outputs(b.query, []);
    if (!names || names.length !== mine.length) return undefined;
    const there = { exists: { ...expr('EXISTS (SELECT 1)').exists, this: { select: { ...SELECT(), from: from(derived(b.query, 'found')), where_clause: where(pairs(mine, names.map((c) => col(c, 'found')))) } } } };
    return b.not ? { not: { ...expr('NOT 1 = 1').not, this: there } } : there;
  };

  return rewrite(ast, (k, b) => {
    if (to === 'tsql') { const made = rowValues(k, b); if (made) return made; }
    if (k === 'subscript' && source === PG && ['mysql', 'tsql', 'sqlite'].includes(to) && value(b.index) === 1) {
      // The first of an ordered list, without making the list. NULLs in the order come last there.
      const { array_agg: a } = kind(b.this) === 'paren' ? b.this.paren.this : b.this, [o] = a?.order_by ?? [];
      if (!o || a.order_by.length > 1 || a.distinct) return undefined;
      if ((o.nulls_first ?? o.desc) && !(kind(o.this) === 'column' && ctx.must?.has(o.this.column.name.name.toLowerCase()))) say(`A row without a value to sort by comes first in PostgreSQL. The translation leaves it out.`);
      return call('XQ_ARGMAX', a.this, a.filter ? expr('CASE WHEN $1 THEN $2 END', a.filter, o.this) : o.this, o.desc ? 'DESC' : 'ASC', '');
    }
    if (k === 'function' && b.name.toUpperCase() === 'STUFF') {
      const made = value(b.args[1]) === 1 && value(b.args[3]) === '' && joinedText(b.args[0].subquery?.this, value(b.args[2]));
      return made ? made.value : undefined;
    }
    if (k === 'function' && /^(ARRAY_TO_STRING|LIST_TO_STRING|ARRAY_JOIN)$/i.test(b.name) && b.args.length === 2) {
      let [list] = b.args, order = null;
      if (/^(LIST|ARRAY)_(REVERSE_)?SORT$/.test(name(list)) && list.function.args.length === 1) { order = /REVERSE/.test(name(list)); [list] = list.function.args; }
      const agg = list?.array_agg ?? (/^(LIST|ARRAY_AGG)$/i.test(list?.aggregate_function?.name ?? '') ? { ...list.aggregate_function, this: list.aggregate_function.args[0] } : null);
      if (agg?.this && !agg.limit) {
        const text = typeOf(agg.this) === 'text' ? agg.this : expr('CAST($1 AS VARCHAR)', agg.this);
        const by = order === null ? agg.order_by : [sorted(agg.this, order)];
        return { string_agg: { ...expr('STRING_AGG($1, $2)', text, b.args[1]).string_agg, distinct: !!agg.distinct, filter: agg.filter ?? null, order_by: agg.distinct && by?.length ? by.map((o) => (shape(o.this) === shape(agg.this) ? { ...o, this: text } : o)) : by ?? null } };
      }
    }
    if (k === 'pivot' && !b.fields?.length) { const q = b.unpivot ? unpivotStatement(b) : pivoted(b); return q; }
    if (k === 'update' || k === 'delete') { const a = limited(k, b); const now = a?.[k] ?? b; return givesBack(k, now) ?? a; }
    if (k === 'insert') { const a = recursive(b); return givesBack(k, a ?? b) ?? (a && { insert: a }); }
    if (k !== 'select') return undefined;
    let out = b;
    for (const f of [connected, allOf, pivots, tableFunctions, asof, spelledUsing, grouped, windowed, sideways, rolledUp, ties, fullJoin, recursive]) out = f(out) ?? out;
    return out === b ? undefined : { select: out };
  }).flatMap((s) => (s.merge ? merged(s.merge) ?? [s] : [s])).map((s) => rewrite(s, rowsAlone));
}

/** XQ_SPLITS, XQ_ITEMS and XQ_PAIRS in FROM, in the words of the second database: t is the alias, c and n its columns. */
const nth = (made) => (t, c, n) => `${made}${n ? ' WITH ORDINALITY' : ''} AS ${t}(${c}${n ? `, ${n}` : ''})`;
const asTable = (x, type = 'TEXT') => (t, c, n) => `JSON_TABLE(${x}, '$[*]' COLUMNS (${n ? `${n} FOR ORDINALITY, ` : ''}${c} ${type} PATH '$')) AS ${t}`;
const ROWS = {
  postgresql: { SPLITS: nth('UNNEST(STRING_TO_ARRAY($1, $2))'), ITEMS: nth('JSONB_ARRAY_ELEMENTS_TEXT(CAST($1 AS JSONB))'), PAIRS: (t, k, v) => (v ? `JSONB_EACH_TEXT(CAST($1 AS JSONB)) AS ${t}(${k}, ${v})` : `JSONB_OBJECT_KEYS(CAST($1 AS JSONB)) AS ${t}(${k})`) },
  duckdb: { SPLITS: nth('UNNEST(STRING_SPLIT($1, $2))'), ITEMS: nth(`UNNEST(FROM_JSON($1, '["VARCHAR"]'))`), PAIRS: (t, k) => `UNNEST(JSON_KEYS($1)) AS ${t}(${k})` },
  mysql: { SPLITS: asTable(`CONCAT('["', REPLACE($1, $2, '","'), '"]')`), ITEMS: (t, c, n, as) => asTable('$1', as)(t, c, n), PAIRS: (t, k) => `JSON_TABLE(JSON_KEYS($1), '$[*]' COLUMNS (${k} VARCHAR(255) PATH '$')) AS ${t}` },
  sqlite: { SPLITS: (t) => `JSON_EACH('[' || REPLACE(JSON_QUOTE($1), $2, '","') || ']') AS ${t}`, ITEMS: (t) => `JSON_EACH($1) AS ${t}`, PAIRS: (t) => `JSON_EACH($1) AS ${t}` },
  tsql: { SPLITS: (t, c, n) => (n ? `OPENJSON('["' + REPLACE(STRING_ESCAPE($1, 'json'), $2, '","') + '"]') AS ${t}` : `STRING_SPLIT($1, $2) AS ${t}`), ITEMS: (t) => `OPENJSON($1) AS ${t}`, PAIRS: (t) => `(SELECT [key] COLLATE DATABASE_DEFAULT AS [key], value, type FROM OPENJSON($1)) AS ${t}` },
};
export const givesRows = (to) => (k, b) => {
  const inner = k === 'alias' || k === 'lateral' ? b.this : null, op = /^XQ_(SPLITS|ITEMS|PAIRS)$/i.exec(name(inner) ?? '')?.[1];
  if (!op || !ROWS[to]) return undefined;
  const word = (x) => { const w = typeof x === 'string' ? x : x?.name; return w && (!/^[a-z_]\w*$/i.test(w) || /^(ordinality|key)$/i.test(w) || RESERVED[to]?.has(w.toUpperCase())) ? { mysql: `\`${w}\``, tsql: `[${w}]` }[to] ?? `"${w}"` : w; }, [c = 'value', n] = (b.column_aliases ?? []).map(word);
  const made = fill(`(SELECT 1 FROM ${ROWS[to][op](word(b.alias), c, n, value(inner.function.args[1]))})`, to, inner.function.args).subquery.this.select.from.expressions[0];
  return made;
};
