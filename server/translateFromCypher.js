/**
 * A Cypher query as PostgreSQL's SQL. A label becomes the table of its name, a
 * property a column, and a relationship the join over the one column that looks
 * like a foreign key, always with a note that names it.
 *
 * Clause by clause: each goes into the SELECT at hand while SQL's own order of
 * work allows it, and around it as a new one when not. A property is only asked
 * for when it is used, so an inner SELECT gets its columns while the outer one
 * is written.
 */
import { No, family, isDay, isNumber } from './translatePlain.js';
import { ident, text } from './translateFromMongo.js';

const no = (what) => { throw new No(what); };

/* ── reading ─────────────────────────────────────────────────────────────── */

const TOKEN = /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|(?<str>'(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*")|(?<quoted>`(?:[^`]|``)*`)|(?<num>0x[\da-f]+|(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)|(?<id>[\p{L}_][\p{L}\p{N}_]*)|(?<op>\$\w+|<>|<=|>=|=~|\.\.|\|\||[-+*/%^<>=(){}[\],.:;|!&])/giuy;
const ESCAPE = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };
const WRITES = 'only queries that read are translated';
const REFUSED = { CREATE: WRITES, MERGE: WRITES, SET: WRITES, DELETE: WRITES, DETACH: WRITES, REMOVE: WRITES, FOREACH: WRITES, LOAD: WRITES, DROP: WRITES };

class Parser {
  constructor(source) {
    this.source = source; this.toks = []; this.i = 0; let end = 0;
    for (const m of source.matchAll(TOKEN)) {
      const g = m.groups; end = m.index + m[0].length;
      if (g.str) this.toks.push({ str: g.str.slice(1, -1).replace(/\\(?:u([\da-f]{4})|([\s\S]))/gi, (_, u, c) => (u ? String.fromCharCode(parseInt(u, 16)) : ESCAPE[c] ?? c)), at: m.index, end });
      else if (g.quoted) this.toks.push({ id: g.quoted.slice(1, -1).replaceAll('``', '`'), at: m.index, end });
      else if (g.num) this.toks.push({ num: /^0x/i.test(g.num) ? String(Number(g.num)) : g.num, at: m.index, end });
      else if (g.id) this.toks.push({ id: g.id, word: g.id.toUpperCase(), at: m.index, end });
      else if (g.op) this.toks.push({ op: g.op, at: m.index, end });
    }
    if (end < source.length) this.stop(end);
    this.toks.push({ at: source.length, end: source.length });
  }
  get t() { return this.toks[this.i]; }
  stop(at = this.t.at) { throw new Error(at >= this.source.length ? 'The Cypher query is not complete.' : `The Cypher query cannot be read from here: ${this.source.slice(at, at + 40).trim()}`); }
  at(op, i = 0) { return this.toks[this.i + i]?.op === op; }
  op(op) { if (!this.at(op)) return false; this.i++; return true; }
  need(op) { if (!this.op(op)) this.stop(); }
  word(...words) { if (!words.every((w, k) => this.toks[this.i + k]?.word === w)) return false; this.i += words.length; return true; }
  name() { const { id } = this.t; if (id === undefined) this.stop(); this.i++; return id; }
  list(one, end) { const out = []; if (this.op(end)) return out; do out.push(one()); while (this.op(',')); this.need(end); return out; }

  whole() { const q = this.query(); this.op(';'); if (this.i < this.toks.length - 1) this.stop(); return q; }
  query() {
    let left = this.single();
    while (this.word('UNION')) { const all = this.word('ALL'); if (!all) this.word('DISTINCT'); left = { union: all ? 'UNION ALL' : 'UNION', left, right: this.single() }; }
    return left;
  }
  single() {
    const clauses = [];
    while (this.t.word && this.t.word !== 'UNION') { clauses.push(this.clause()); if (clauses.at(-1).is === 'RETURN') break; }
    if (!clauses.length) this.stop();
    return { clauses };
  }
  clause() {
    const optional = this.word('OPTIONAL'), w = this.t.word;
    if (this.word('MATCH')) return { is: 'MATCH', optional, chains: this.chains(), where: this.where() };
    if (this.word('UNWIND')) { const e = this.expr(); if (!this.word('AS')) this.stop(); return { is: 'UNWIND', e, as: this.name() }; }
    if (this.word('WITH')) return this.projection('WITH');
    if (this.word('RETURN')) return this.projection('RETURN');
    if (this.word('CALL')) {
      const sees = this.op('(') ? this.list(() => (this.op('*') ? '*' : this.name()), ')') : this.at('{') ? 'WITH' : no('CALL of a procedure');
      this.need('{'); const query = this.query(); this.need('}'); return { is: 'CALL', optional, query, sees };
    }
    return no(REFUSED[w] ? `${w} (${REFUSED[w]})` : w);
  }
  where() { return this.word('WHERE') ? this.expr() : undefined; }
  chains() { const out = []; do out.push(this.chain()); while (this.op(',')); return out; }
  projection(is) {
    const c = { is, distinct: this.word('DISTINCT'), items: [], order: [] };
    do {
      if (this.op('*')) { c.star = true; continue; }
      const from = this.t.at, e = this.expr(), written = this.source.slice(from, this.toks[this.i - 1].end);
      c.items.push({ e, as: this.word('AS') ? this.name() : e.is === 'var' ? e.name : undefined, written });
    } while (this.op(','));
    if (this.word('ORDER', 'BY')) do { const e = this.expr(); const desc = this.word('DESC') || this.word('DESCENDING'); if (!desc && !this.word('ASC')) this.word('ASCENDING'); c.order.push({ e, desc }); } while (this.op(','));
    if (this.word('SKIP') || this.word('OFFSET')) c.offset = this.count();
    if (this.word('LIMIT')) c.limit = this.count();
    if (is === 'WITH') c.where = this.where();
    return c;
  }
  count() { const { num } = this.t; if (!/^\d+$/.test(num)) no('SKIP or LIMIT with something other than a number'); this.i++; return num; }

  /* ── patterns ──────────────────────────────────────────────────────────── */

  chain() {
    const path = this.t.id && this.at('=', 1) ? this.name() : undefined; if (path) this.i++;
    if (/^(ALL)?SHORTESTPATHS?$|^SHORTEST$/.test(this.t.word)) no('shortestPath');
    const c = { path, nodes: [this.node()], rels: [] };
    while (this.at('-') || this.at('<')) { c.rels.push(this.rel()); c.nodes.push(this.node()); }
    return c;
  }
  node() {
    this.need('(');
    if (this.at('(')) no('a path of variable length');
    const n = { v: this.t.id !== undefined && this.t.word !== 'WHERE' ? this.name() : undefined, labels: this.op(':') ? this.labels() : [] };
    if (this.at('{')) n.map = this.map();
    n.where = this.where(); this.need(')');
    if (this.at('+') || this.at('*') || this.at('{')) no('a path of variable length');
    return n;
  }
  labels() { const out = [this.name()]; while (this.op('|') || this.op(':') || this.op('&')) { this.op(':'); out.push(this.name()); } if (this.at('%') || this.at('!')) no('labels with ! or %'); return out; }
  rel() {
    this.op('<'); this.need('-'); const r = { types: [] };
    if (this.op('[')) {
      if (this.t.id !== undefined) r.v = this.name();
      if (this.op(':')) r.types = this.labels();
      if (this.at('*')) no('a path of variable length');
      if (this.at('{') || this.word('WHERE')) no('a condition on a relationship');
      this.need(']');
    }
    this.need('-'); this.op('>');
    if (this.at('+') || this.at('*') || this.at('{')) no('a path of variable length');
    return r;
  }
  /** Is this ( the start of a pattern, and not of an expression in brackets? */
  pattern() {
    let deep = 0, k = this.i;
    do { const { op } = this.toks[k]; if (/^[([{]$/.test(op)) deep++; else if (/^[)\]}]$/.test(op)) deep--; k++; } while (deep && k < this.toks.length);
    const next = this.toks.slice(k, k + 3).map((x) => x.op ?? 'x').join('');
    return /^<?-\[|^<--|^--[>(]/.test(next);
  }

  /* ── expressions ───────────────────────────────────────────────────────── */

  expr() { return this.joined('or', 'OR', () => this.xor()); }
  joined(is, word, next) { const list = [next()]; while (this.word(word)) list.push(next()); return list.length > 1 ? { is, list } : list[0]; }
  xor() { let a = this.and(); while (this.word('XOR')) a = { is: 'xor', a, b: this.and() }; return a; }
  and() { return this.joined('and', 'AND', () => this.not()); }
  not() { return this.word('NOT') ? { is: 'not', a: this.not() } : this.compare(); }
  compare() {
    let a = this.special(); const list = [];
    while (['=', '<>', '<', '<=', '>', '>='].includes(this.t.op)) { const { op } = this.t; this.i++; const b = this.special(); list.push({ is: 'cmp', op, a, b }); a = b; }
    return list.length > 1 ? { is: 'and', list } : list[0] ?? a;   // 1 < x < 5 is both of them
  }
  special() {
    let a = this.sum();
    for (;;) {
      if (this.word('IS', 'NOT', 'NULL')) a = { is: 'null', a, not: true };
      else if (this.word('IS', 'NULL')) a = { is: 'null', a };
      else if (this.word('IS')) no('IS with something other than NULL');
      else if (this.word('IN')) a = { is: 'in', a, b: this.sum() };
      else if (this.op('=~')) a = { is: 'regex', a, b: this.sum() };
      else if (this.word('STARTS', 'WITH')) a = { is: 'has', how: 'starts', a, b: this.sum() };
      else if (this.word('ENDS', 'WITH')) a = { is: 'has', how: 'ends', a, b: this.sum() };
      else if (this.word('CONTAINS')) a = { is: 'has', how: 'contains', a, b: this.sum() };
      else return a;
    }
  }
  binary(ops, next) { let a = next(); while (ops.includes(this.t.op)) { const { op } = this.t; this.i++; a = { is: 'bin', op: op === '||' ? '+' : op, a, b: next() }; } return a; }
  sum() { return this.binary(['+', '-', '||'], () => this.binary(['*', '/', '%'], () => this.binary(['^'], () => this.unary()))); }
  unary() { if (this.op('+')) return this.unary(); if (!this.op('-')) return this.postfix(); if (this.t.num) { this.t.num = `-${this.t.num}`; return this.postfix(); } return { is: 'neg', a: this.unary() }; }
  postfix() {
    let a = this.atom();
    for (;;) {
      if (this.op('.')) a = { is: 'prop', a, name: this.name() };
      else if (this.op('[')) { const from = this.at('..') ? undefined : this.expr(); if (this.op('..')) { a = { is: 'slice', a, from, to: this.at(']') ? undefined : this.expr() }; } else a = { is: 'at', a, i: from }; this.need(']'); } else if (a.is === 'var' && this.at(':')) { this.i++; a = { is: 'label', a, labels: this.labels() }; } else return a;
    }
  }
  map() { this.need('{'); return this.list(() => { const k = this.name(); this.need(':'); return [k, this.expr()]; }, '}'); }
  body() { this.need('{'); const q = this.at('(') ? { clauses: [{ is: 'MATCH', chains: this.chains(), where: this.where() }] } : this.query(); this.need('}'); return q; }
  atom() {
    const { t } = this, w = t.word;
    if (t.num !== undefined) { this.i++; return { is: 'lit', v: t.num, type: /[.e]/i.test(t.num) ? 'number' : 'int' }; }
    if (t.str !== undefined) { this.i++; return { is: 'lit', v: t.str, type: 'text' }; }
    if (this.at('(')) {
      if (this.pattern()) return { is: 'sub', word: 'EXISTS', query: { clauses: [{ is: 'MATCH', chains: [this.chain()] }] } };
      this.i++; const e = this.expr(); this.need(')'); return e;
    }
    if (this.at('{')) return { is: 'map', items: this.map() };
    if (this.op('[')) {
      if (this.at('(') && this.pattern()) no('a list of a pattern: [(a)-->(b) | …]');
      if (this.t.id && this.toks[this.i + 1].word === 'IN') no('a list made from another list: [x IN … | …]');
      return { is: 'list', items: this.list(() => this.expr(), ']') };
    }
    if (t.id === undefined) { if (/^\$/.test(t.op)) no(`the parameter ${t.op}. Write its value instead`); this.stop(); }
    if (this.word('TRUE')) return { is: 'lit', v: true, type: 'bool' };
    if (this.word('FALSE')) return { is: 'lit', v: false, type: 'bool' };
    if (this.word('NULL')) return { is: 'lit', v: null, type: 'none' };
    if (this.word('CASE')) {
      const e = { is: 'case', of: this.t.word === 'WHEN' ? undefined : this.expr(), whens: [] };
      while (this.word('WHEN')) { const c = this.expr(); if (!this.word('THEN')) this.stop(); e.whens.push([c, this.expr()]); }
      if (this.word('ELSE')) e.else = this.expr();
      if (!this.word('END')) this.stop();
      return e;
    }
    if (/^(EXISTS|COUNT|COLLECT)$/.test(w) && this.at('{', 1)) { this.i++; return { is: 'sub', word: w, query: this.body() }; }
    let k = this.i, name = t.id; while (this.toks[k + 1].op === '.' && this.toks[k + 2].id !== undefined) { k += 2; name += `.${this.toks[k].id}`; }
    if (this.toks[k + 1].op === '(') {
      this.i = k + 2;
      if (/^(ANY|ALL|NONE|SINGLE)$/.test(w) && this.toks[this.i + 1].word === 'IN') { const v = this.name(); this.i++; const list = this.expr(), where = this.where(); this.need(')'); return { is: 'quant', word: w, v, list, where }; }
      if (w === 'REDUCE') no('reduce()');
      const e = { is: 'call', name, distinct: this.word('DISTINCT') };
      if (this.op('*')) { this.need(')'); return { ...e, star: true, args: [] }; }
      return { ...e, args: this.list(() => this.expr(), ')') };
    }
    this.i++;
    if (!this.at('{')) return { is: 'var', name: t.id };
    this.i++;
    const items = this.list(() => { if (this.op('.')) return this.op('*') ? ['*'] : [this.name()]; const n = this.name(); return [n, this.op(':') ? this.expr() : { is: 'var', name: n }]; }, '}');
    return items.length === 1 && items[0][0] === '*' && !items[0][1] ? { is: 'var', name: t.id } : { is: 'fields', a: { is: 'var', name: t.id }, items };
  }
}

/* ── writing ─────────────────────────────────────────────────────────────── */

const [OR, AND, NOT, CMP, ADD, MUL, ONE] = [1, 2, 3, 4, 5, 6, 9];
/** A value: its SQL, its type, how tight it binds, and whether it can be NULL. */
const val = (sql, type, p = ONE, ...of) => ({ sql, type, p, null: of.some((x) => x.null) });
const tight = (v, least) => (v.p < least ? `(${v.sql})` : v.sql);
const every = (list, word = 'AND') => (list.length === 1 ? list[0].sql : list.map((v) => tight(v, word === 'AND' ? NOT : AND)).join(` ${word} `));
const AGG = /^(count|sum|avg|min|max|collect|stdevp?|percentile(cont|disc))$/i;
const hasAgg = (e) => !!e && typeof e === 'object' && e.is !== 'sub' && ((e.is === 'call' && AGG.test(e.name)) || Object.values(e).some(hasAgg));
const parts = (e) => (!e ? [] : e.is === 'and' ? e.list.flatMap(parts) : [e]);
const PART = { year: 'YEAR', month: 'MONTH', day: 'DAY', hour: 'HOUR', minute: 'MINUTE', second: 'SECOND', week: 'WEEK', quarter: 'QUARTER', dayOfWeek: 'ISODOW', weekDay: 'ISODOW', ordinalDay: 'DOY', weekYear: 'ISOYEAR', epochSeconds: 'EPOCH', epochMillis: 'EPOCH' };
const SAME = { toupper: ['UPPER', 'text'], upper: ['UPPER', 'text'], tolower: ['LOWER', 'text'], lower: ['LOWER', 'text'], trim: ['TRIM', 'text'], ltrim: ['LTRIM', 'text'], rtrim: ['RTRIM', 'text'], btrim: ['BTRIM', 'text'], reverse: ['REVERSE', 'text'], replace: ['REPLACE', 'text'], left: ['LEFT', 'text'], right: ['RIGHT', 'text'], char_length: ['LENGTH', 'int'], character_length: ['LENGTH', 'int'], abs: ['ABS'], sign: ['SIGN', 'int'], ceil: ['CEIL', 'number'], ceiling: ['CEIL', 'number'], floor: ['FLOOR', 'number'], sqrt: ['SQRT', 'number'], exp: ['EXP', 'number'], log: ['LN', 'number'], log10: ['LOG10', 'number'], sin: ['SIN', 'number'], cos: ['COS', 'number'], tan: ['TAN', 'number'], pi: ['PI', 'number'], rand: ['RANDOM', 'number'] };
const UNITS = ['year', 'quarter', 'month', 'week', 'day', 'hour', 'minute', 'second', 'millisecond'];
const KIND = { int: 'number', number: 'number', text: 'text', bool: 'true or false', date: 'date', timestamp: 'date with a time', zoned: 'date with a time zone', list: 'list' };
const kindOf = (v) => (v.zoned ? 'zoned' : v.type);

/** The relationship of two tables: every column of `from` that looks like the key of `to`. */
const plainName = (s) => s.toLowerCase().replaceAll('_', '');
function keys(from, to) {
  const t = plainName(to.table), one = [t, t.replace(/s$/, ''), t.replace(/es$/, ''), t.replace(/ies$/, 'y')].map((x) => `${x}id`);
  return [...from.cols.keys()].filter((c) => one.includes(plainName(c))).flatMap((c) => { const key = to.cols.has('id') ? 'id' : [...to.cols.keys()].find((k) => plainName(k) === plainName(c)); return key ? [{ from, column: c, to, key }] : []; });
}

/** One SELECT being put together. */
class Select {
  constructor(ctx, outer) { Object.assign(this, { ctx, outer, vars: new Map(), order: [], items: new Map() }); this.fresh(); }
  fresh() { Object.assign(this, { from: [], mine: new Set(), where: [], group: undefined, having: [], limit: undefined, offset: undefined, distinct: false }); }
  get cut() { return this.limit !== undefined || this.offset !== undefined; }
  look(name) { return this.vars.get(name) ?? this.outer?.look(name) ?? no(`${name}, which is not defined before it is used`); }
  alias(want) { const base = /^\w+$/.test(want) ? want : 't'; let n = base; for (let i = 2; this.ctx.used.has(n.toLowerCase()); i++) n = `${base}${i}`; this.ctx.used.add(n.toLowerCase()); return n; }

  /** Put what there is into brackets and start again around it. */
  wrap() {
    const inner = Object.assign(new Select(this.ctx, this.outer), this, { items: new Map() }), as = this.alias('t');
    this.fresh(); this.inside(inner, as, '', '');
    this.vars = this.through(inner, as);
    this.order = inner.order.map((o) => ({ ...o, get: () => this.passed(inner, as, o.get(), 'sort') }));
    if (!inner.cut) inner.order = [];
  }
  inside(inner, as, before, after) { this.from.push(() => `${before}(\n${inner.sql().replace(/^/gm, '  ')}\n) AS ${as}${after}`); this.mine.add(as); }
  /** What a query inside FROM has, seen from outside: each value becomes a column of it when it is asked for. */
  through(inner, as) {
    return new Map([...inner.vars].map(([n, b]) => [n, b.rel ? { get: b.get } : b.prop ? { ...b, prop: (p) => this.passed(inner, as, b.prop(p), p, n) } : { ...b, get: () => this.passed(inner, as, b.get(), n) }]));
  }
  passed(inner, as, v, want, of) {
    if (v.map) return { ...v, map: v.map.map(([k, x]) => [k, this.passed(inner, as, x, k, want)]) };
    this.ctx.touched.add(as);
    let n = [...inner.items].find(([, s]) => s === v.sql)?.[0];
    if (n === undefined) { n = inner.items.has(want) && of ? `${of}_${want}` : want; for (let i = 2; inner.items.has(n); i++) n = `${want}_${i}`; inner.items.set(n, v.sql); }
    return { ...v, sql: `${as}.${ident(n)}`, p: ONE, count: undefined };
  }

  sql(list = [...this.items].map(([n, s]) => (s === ident(n) || s.endsWith(`.${ident(n)}`) || n === '*' || /\.\*$/.test(s) ? s : `${s} AS ${ident(n)}`))) {
    const order = this.order.map(({ get, desc }) => { const v = get(); if (v.type === 'text') this.ctx.say.hint('Neo4j sorts capital letters before small ones. A SQL database may sort them together.'); return `${v.sql}${desc ? ' DESC' : ''}`; });
    const keysOf = [...this.group ?? []];
    return [`SELECT ${this.distinct ? 'DISTINCT ' : ''}${list.join(', ') || '1'}`, this.from.length && `FROM ${this.from.map((f) => (typeof f === 'string' ? f : f())).join('\n')}`,
      this.where.length && `WHERE ${every(this.where)}`, keysOf.length && `GROUP BY ${keysOf.join(', ')}`, this.having.length && `HAVING ${every(this.having)}`,
      order.length && `ORDER BY ${order.join(', ')}`, this.limit !== undefined && `LIMIT ${this.limit}`, this.offset !== undefined && `OFFSET ${this.offset}`].filter(Boolean).join('\n');
  }

  /* ── MATCH ─────────────────────────────────────────────────────────────── */

  table(label, v) {
    const known = this.ctx.tables.get(label.toLowerCase()), as = this.alias(v ?? label[0].toLowerCase()), b = { table: known?.name ?? label, cols: known?.cols, as, open: false };
    b.key = known ? ['id', ...known.cols.keys()].find((c) => c === 'id' ? known.cols.has(c) : known.cols.get(c).required) : this.ctx.mentions(v, 'id') ? 'id' : undefined;
    b.prop = (p) => { this.ctx.touched.add(as); const c = b.cols?.get(p); return { ...val(`${ident(as)}.${ident(p)}`, c?.type), column: p, zoned: c?.zoned, exact: c?.exact, null: b.open || (!c?.required && p !== b.key) }; };
    this.mine.add(as); return b;
  }
  source(b) { return `${ident(b.table)}${b.as === b.table ? '' : ` AS ${ident(b.as)}`}`; }
  /** A condition, and which tables of this SELECT it speaks of. */
  cond(make) { const kept = this.ctx.touched; this.ctx.touched = new Set(); const v = make(); v.refs = new Set([...this.ctx.touched].filter((r) => this.mine.has(r))); this.ctx.touched.forEach((r) => kept.add(r)); this.ctx.touched = kept; return v; }
  /** Which two tables, by which columns. A node without a label is the one table that fits. */
  link(a, b, rel) {
    const type = rel.types.join('|') || 'between the two nodes', what = `the relationship ${type}`;
    if (!a.cols || !b.cols) no(`${what}, as the columns of ${(a.cols ? b : a).table} are not known`);
    const all = [...keys(a, b), ...(a.table === b.table ? [] : keys(b, a))];
    if (a.table === b.table) no(`${what}, which joins ${a.table} to itself`);
    if (all.length !== 1) no(`${what}: ${all.length ? `${all.map((k) => `${k.from.table}.${k.column}`).join(' and ')} could all` : 'no column seems to'} join ${a.table} and ${b.table}. Write the two labels with a WHERE that compares their properties`);
    return all[0];
  }
  other(a, rel) {
    const fits = a?.cols ? [...this.ctx.tables.values()].filter((t) => t.name !== a.table && [...keys({ ...t, table: t.name }, a), ...keys(a, { ...t, table: t.name })].length) : [];
    return fits.length === 1 ? fits[0].name : no(`${rel ? 'a node' : 'MATCH'} without a label, such as (m:machines)`);
  }
  match({ optional, chains, where }) {
    if (this.group || this.cut) this.wrap();
    this.order = [];
    const fresh = [], conds = [], rels = [], before = [...this.mine];
    const make = (n, label) => { const b = this.table(label, n.v); fresh.push(b); if (n.v) this.vars.set(n.v, b); return b; };
    for (const { path, nodes, rels: list } of chains) {
      if (path) this.vars.set(path, { get: () => no(`the path ${path} as a value`) });
      const found = nodes.map((n) => {
        if (n.labels.length > 1) no(`a node with several labels (${n.labels.join(', ')})`);
        const old = n.v !== undefined && this.knows(n.v) ? this.look(n.v) : undefined;
        if (old && !old.prop) no(`${n.v}, which is a value here and not a node`);
        if (old && n.labels.length && n.labels[0].toLowerCase() !== old.table.toLowerCase()) no(`a node with several labels (${old.table}, ${n.labels[0]})`);
        return old ?? (n.labels.length ? make(n, n.labels[0]) : undefined);
      });
      for (let turn = 0; turn < 2; turn++) nodes.forEach((n, i) => { const [near, rel] = found[i - 1] ? [found[i - 1], list[i - 1]] : [found[i + 1], list[i]]; if (!found[i] && (near || turn)) found[i] = this.vars.get(n.v) ?? make(n, this.other(near, rel)); });
      list.forEach((rel, i) => {
        const k = this.link(found[i], found[i + 1], rel);
        conds.push(this.cond(() => this.compare('=', k.from.prop(k.column), k.to.prop(k.key))));
        this.ctx.say(`The relationship${rel.types.length ? ` ${rel.types.join('|')}` : ''} became ${k.from.table}.${k.column} = ${k.to.table}.${k.key}, whichever way the arrow points. Check that these are the right columns.`);
        k.from.sure ??= k.column; k.to.sure ??= k.key;
        // One relationship is never used twice in a MATCH.
        for (const r of rels) if (r.k.from.table === k.from.table && r.k.column === k.column && (!r.rel.types.length || !rel.types.length || r.rel.types.some((t) => rel.types.includes(t)))) {
          if (r.k.from === k.from || !k.from.key) no('a pattern that uses the same relationship twice');
          conds.push(this.cond(() => this.compare('<>', r.k.from.prop(k.from.key), k.from.prop(k.from.key))));
        }
        rels.push({ rel, k });
        if (rel.v) this.vars.set(rel.v, { rel, get: () => no(`the relationship ${rel.v} as a value`), node: fresh.includes(k.from) ? k.from : k.to, owner: k.from });
      });
      nodes.forEach((n, i) => { for (const e of [...(n.map ?? []).map(([p, x]) => ({ is: 'cmp', op: '=', a: { is: 'of', b: found[i], name: p }, b: x })), ...parts(n.where)]) conds.push(this.cond(() => this.ex(e))); });
    }
    for (const e of parts(where)) {
      conds.push(this.cond(() => this.ex(e)));
      if (e.is === 'cmp' && e.op === '=') for (const x of [e.a, e.b]) if (x.is === 'prop' && x.a.is === 'var') { const b = this.vars.get(x.a.name); if (fresh.includes(b)) b.sure ??= x.name; }
    }
    if (!optional) { this.where.push(...this.place(fresh, conds, this.from, before)); return; }
    if (!fresh.length) { if (rels.some((r) => r.rel.v)) no('OPTIONAL MATCH of a relationship with a name between two nodes found before'); return; }
    if (!this.from.length) this.from.push(`(SELECT 1 AS one) AS ${this.alias('t')}`);
    const inner = [], several = fresh.length > 1, rest = this.place(fresh, conds, inner, []);
    this.from.push(`LEFT JOIN ${several ? `(${inner.join(' ')})` : inner[0]} ON ${rest.length ? every(rest) : 'TRUE'}`);
    fresh.forEach((b) => { b.open = true; });
  }
  /** Each table with the conditions that join it to those before it. Gives back the other conditions. */
  place(tables, conds, from, before) {
    const here = new Set(before), left = [...tables]; let rest = conds;
    const joins = (b) => rest.filter((c) => c.refs.has(b.as) && c.refs.size > 1 && [...c.refs].every((r) => r === b.as || here.has(r)));
    while (left.length) {
      const near = [(c) => c.sql.includes(' = '), () => true].map((good) => left.findIndex((b) => joins(b).some(good))).find((i) => i >= 0);
      const [b] = left.splice((from.length && near) || 0, 1), on = joins(b);
      from.push(!from.length ? this.source(b) : on.length ? `JOIN ${this.source(b)} ON ${every(on)}` : `CROSS JOIN ${this.source(b)}`);
      if (from.length > 1) rest = rest.filter((c) => !on.includes(c)); here.add(b.as);
    }
    return rest;
  }
  knows(name) { return this.vars.has(name) || !!this.outer?.knows(name); }

  /* ── UNWIND and CALL ───────────────────────────────────────────────────── */

  unwind({ e, as }) {
    if (this.group || this.cut) this.wrap();
    this.order = [];
    const add = (source, names) => { const t = this.alias('t'); this.from.push(`${this.from.length ? 'CROSS JOIN ' : ''}${source} AS ${t}(${names.map(ident).join(', ')})`); this.mine.add(t); return (n, type, open = true) => ({ get: () => { this.ctx.touched.add(t); return { ...val(`${t}.${ident(n)}`, type), null: open }; } }); };
    if (e.is === 'call' && /^range$/i.test(e.name)) { this.vars.set(as, add(`GENERATE_SERIES(${e.args.map((x) => this.ex(x).sql).join(', ')})`, [as])(as, 'int', false)); return; }
    if (e.is === 'list' && e.items.length && e.items.every((x) => x.is === 'map')) {
      const names = [...new Set(e.items.flatMap((x) => x.items.map(([k]) => k)))], rows = e.items.map((x) => names.map((n) => this.ex(x.items.find(([k]) => k === n)?.[1] ?? { is: 'lit', v: null, type: 'none' })));
      const make = add(`(VALUES ${rows.map((r) => `(${r.map((v) => v.sql).join(', ')})`).join(', ')})`, names);
      const cols = new Map(names.map((n, i) => [n, make(n, rows.map((r) => r[i].type).find((t) => t !== 'none'), rows.some((r) => r[i].null)).get]));
      this.vars.set(as, { get: () => ({ map: [...cols].map(([n, get]) => [n, get()]) }) }); return;
    }
    if (e.is === 'list') {
      if (!e.items.length || e.items.some((x) => x.is === 'list')) no('UNWIND of an empty list, or of lists in a list');
      const list = e.items.map((x) => this.ex(x)), make = add(`${list.some((v, i) => e.items[i].is !== 'lit') && this.from.length ? 'LATERAL ' : ''}(VALUES ${list.map((v) => `(${v.sql})`).join(', ')})`, [as]);
      this.vars.set(as, make(as, list.map((v) => v.type).find((t) => t !== 'none'), list.some((v) => v.null))); return;
    }
    const v = this.ex(e); if (v.type !== 'list' || v.json) no('UNWIND of this list');
    this.vars.set(as, add(`${this.from.length ? 'LATERAL ' : ''}UNNEST(${v.sql})`, [as])(as, v.of));
  }
  call({ optional, query, sees }) {
    if (this.group || this.cut) this.wrap();
    this.order = [];
    const as = this.alias('t'), kept = this.ctx.touched; this.ctx.touched = new Set();
    const inner = run(this.ctx, query, this, true, sees); if (!inner.vars) no('CALL { } without RETURN');
    const lateral = [...this.ctx.touched].some((r) => this.mine.has(r)); this.ctx.touched = kept;
    const first = !this.from.length; if (first && optional) { this.from.push(`(SELECT 1 AS one) AS ${this.alias('t')}`); }
    this.inside(inner, as, first && !optional ? '' : `${optional ? 'LEFT' : 'CROSS'} JOIN ${lateral ? 'LATERAL ' : ''}`, optional ? ' ON TRUE' : '');
    for (const [n, b] of this.through(inner, as)) this.vars.set(n, optional ? { ...b, get: b.get && (() => ({ ...b.get(), null: true })), open: true } : b);
  }

  /* ── WITH and RETURN ───────────────────────────────────────────────────── */

  project(c, last) {
    const agg = c.items.some((i) => hasAgg(i.e)), unique = c.distinct && !agg, ends = c.order.length || c.limit !== undefined || c.offset !== undefined;
    if (((agg || unique) && (this.group || this.cut)) || (this.cut && (ends || c.where))) this.wrap();
    if (last !== true && !c.items.every((i) => i.as !== undefined)) no(`WITH ${c.items.find((i) => i.as === undefined).written} without a name. Write AS and a name after it`);
    const items = [...(c.star ? [...this.vars.keys()].map((n) => ({ e: { is: 'var', name: n }, as: n })) : []), ...c.items];
    const vars = new Map(), grouping = agg || (unique && last !== true), group = new Set(); let keyed = false;
    for (const { e, as, written } of items) {
      const b = e.is === 'var' ? this.look(e.name) : undefined;
      if (b?.rel) { if (grouping) b.get(); vars.set(as, b); continue; }
      if (b?.prop) {
        if (!grouping) { vars.set(as, b); continue; }
        keyed = true;
        if (b.key) group.add(b.prop(b.key).sql); else this.ctx.say(`The key of ${b.table} is not known, so rows of ${e.name} that are alike in the columns used here count as one.`);
        vars.set(as, { ...b, prop: (p) => { const v = b.prop(p); group.add(v.sql); return v; } }); continue;
      }
      const v = this.ex(e), n = as ?? written;
      if (v.node) { vars.set(n, v.node); continue; }
      if (grouping && !hasAgg(e)) { keyed = true; for (const x of v.map ? v.map.map(([, y]) => y) : [v]) if (!/^(?:-?[\d.]+|'(?:[^']|'')*'|NULL|TRUE|FALSE)$/.test(x.sql)) group.add(x.sql); }
      vars.set(n, { get: () => v });
    }
    const old = this.vars, both = new Map([...old, ...vars]), names = new Set(items.map((i) => i.as));
    const order = c.order.map(({ e, desc }) => { this.vars = both; const v = last === true && e.is === 'var' && names.has(e.name) && !vars.get(e.name).prop ? ((x) => (x.sql.endsWith(`.${ident(e.name)}`) ? x : { ...x, sql: ident(e.name) }))(vars.get(e.name).get()) : this.ex(e); this.vars = old; if (v.node || v.map) no('ORDER BY of a whole node'); return { get: () => v, desc }; });
    if (grouping) { this.group = group; this.order = []; if (keyed && !group.size && ![...vars.values()].some((b) => b.prop)) this.having.push(val('COUNT(*) > 0', 'bool', CMP)); }
    if (order.length) this.order = order;
    if (c.limit !== undefined) this.limit = c.limit;
    if (c.offset !== undefined && c.offset !== '0') this.offset = c.offset;
    this.vars = vars;
    if (last === true) { this.distinct = unique; return; }
    if (!c.where) return;
    if (this.cut) this.wrap();
    (this.group ? this.having : this.where).push(...parts(c.where).map((e) => this.ex(e)));
  }
  /** The columns of the last RETURN. */
  finish() {
    const put = (n, sql, full) => { if (!this.items.has(n)) this.items.set(n, sql); else this.items.set(this.items.has(full) ? `${full}_2` : full, sql); };
    for (const [n, b] of this.vars) {
      if (b.prop) {
        if (b.cols) for (const c of b.cols.keys()) put(c, b.prop(c).sql, `${n}.${c}`);
        else if (b.as && this.mine.has(b.as) && !this.group) { this.ctx.say.hint(`The columns of ${b.table} are not known, so all of them are asked for.`); this.items.set(`${n}.*`, `${ident(b.as)}.*`); } else no(`${n} as a whole at this place, as the columns of ${b.table} are not known`);
        continue;
      }
      const v = b.get();
      if (v.map) { this.ctx.say.hint(`Every value of ${n.length > 30 ? 'the map' : n} is a column of its own here.`); v.map.forEach(([k, x]) => put(k, this.out(x).sql, `${n}.${k}`)); continue; }
      const short = /^\w+\.(\w+)$/.exec(n)?.[1];
      put((short ?? n).slice(0, 60), this.out(v).sql, n.slice(0, 60));
    }
    if (!this.items.size) no('a query without RETURN');
    return this;
  }
  out(v) { if (v.type === 'interval' || v.between) no('a duration as a value'); return v.query ? { ...v, sql: `ARRAY(${v.query})` } : v; }

  /* ── values ────────────────────────────────────────────────────────────── */

  ex(e) {
    switch (e.is) {
      case 'lit': return e.type === 'text' ? { ...val(text(e.v), 'text'), v: e.v } : e.type === 'none' ? { ...val('NULL', 'none'), null: true, v: null } : { ...val(e.type === 'bool' ? (e.v ? 'TRUE' : 'FALSE') : e.v, e.type), v: e.type === 'bool' ? e.v : Number(e.v), exact: true };
      case 'var': { const b = this.look(e.name); return b.prop ? { node: b } : b.rel ? { node: { ...b.node, rel: b } } : b.get(); }
      case 'of': return e.b.prop(e.name);
      case 'prop': return this.prop(e);
      case 'and': case 'or': { const l = e.list.map((x) => this.ex(x)); return val(every(l, e.is.toUpperCase()), 'bool', e.is === 'or' ? OR : AND, ...l); }
      case 'xor': { const [a, b] = [this.ex(e.a), this.ex(e.b)]; return val(`(${a.sql}) <> (${b.sql})`, 'bool', CMP, a, b); }
      case 'not': { const a = this.ex(e.a); return val(`NOT ${tight(a, CMP)}`, 'bool', NOT, a); }
      case 'neg': { const a = this.ex(e.a); return { ...val(`-${a.p < ONE || a.sql.startsWith('-') ? `(${a.sql})` : a.sql}`, a.type, MUL, a), exact: a.exact }; }
      case 'cmp': return this.compare(e.op, this.ex(e.a), this.ex(e.b));
      case 'null': return this.isNull(this.ex(e.a), e.not);
      case 'in': return this.among(this.ex(e.a), e.b);
      case 'has': return this.contains(e);
      case 'regex': return this.regex(this.ex(e.a), this.ex(e.b));
      case 'bin': return this.math(e.op, this.ex(e.a), this.ex(e.b));
      case 'case': {
        const of = e.of && this.ex(e.of), whens = e.whens.map(([c, v]) => { const w = this.ex(c); if (of) this.compare('=', of, w); return [w, this.ex(v)]; }), last = e.else && this.ex(e.else), all = [...whens.map(([, v]) => v), ...(last ? [last] : [])];
        const types = new Set(all.map((v) => v.type).filter((t) => t !== 'none')), type = types.size === 1 ? [...types][0] : [...types].every(isNumber) ? 'number' : undefined;
        return { ...val(`CASE ${of ? `${of.sql} ` : ''}${whens.map(([c, v]) => `WHEN ${c.sql} THEN ${v.sql}`).join(' ')}${last ? ` ELSE ${last.sql}` : ''} END`, type, ONE, ...all), ...(last ? {} : { null: true }) };
      }
      case 'list': { const l = e.items.map((x) => this.ex(x)); return { ...val(`ARRAY[${l.map((v) => v.sql).join(', ')}]`, 'list'), items: l, of: l[0]?.type }; }
      case 'map': return { map: e.items.map(([k, x]) => [k, this.ex(x)]) };
      case 'fields': { const { node } = this.ex(e.a); if (!node) no('a map made from something other than a node'); return { map: e.items.flatMap(([k, x]) => (x ? [[k, this.ex(x)]] : k === '*' ? [...(node.cols ?? no(`${e.a.name} {.*}, as the columns of ${node.table} are not known`)).keys()].map((c) => [c, node.prop(c)]) : [[k, node.prop(k)]])) }; }
      case 'at': return this.item(e);
      case 'slice': { const a = this.list(this.ex(e.a)), [from, to] = [e.from, e.to].map((x) => (x === undefined ? undefined : /^\d+$/.test(x.v) ? Number(x.v) : no('a part of a list from the end'))); return { ...a, sql: `(${a.sql})[${(from ?? 0) + 1}:${to ?? ''}]`, p: ONE, count: undefined }; }
      case 'label': { const { node } = this.ex(e.a); if (e.labels.length > 1 || node?.table.toLowerCase() !== e.labels[0].toLowerCase()) no(`a node with several labels (${e.labels.join(', ')})`); return this.isNull({ node }, true); }
      case 'quant': {
        if (e.list.is !== 'list' || e.word === 'SINGLE' || !e.where) no(`${e.word.toLowerCase()}() of this list`);
        const kept = this.vars, l = e.list.items.map((x) => { const v = this.ex(x); this.vars = new Map([...kept, [e.v, { get: () => v }]]); const out = this.ex(e.where); this.vars = kept; return out; });
        const all = e.word === 'ALL'; if (!l.length) return val(e.word === 'ANY' ? 'FALSE' : 'TRUE', 'bool');
        const any = l.length > 1 ? val(every(l, all ? 'AND' : 'OR'), 'bool', all ? AND : OR, ...l) : l[0];
        return e.word === 'NONE' ? val(`NOT ${tight(any, CMP)}`, 'bool', NOT, any) : any;
      }
      case 'sub': return this.sub(e);
      case 'call': return this.func(e);
      default: return no(e.is);
    }
  }
  sub({ word, query }) {
    const p = run(this.ctx, query, this, word === 'COLLECT');
    if (word === 'COLLECT') { if (p.items.size !== 1) no('COLLECT { } without one RETURN value'); return { ...val('', 'list'), query: p.sql(), first: () => { if (p.union) no('COLLECT { } with UNION as one value'); p.limit = 1; return p.sql().replace(/\n/g, ' '); }, of: [...p.vars.values()][0].get?.().type }; }
    const simple = !p.union && !p.group && !p.cut && !p.distinct; if (!p.cut) p.order = [];
    if (word === 'EXISTS') return val(`EXISTS (${(p.union ? p.sql() : p.sql(['1'])).replace(/\n/g, ' ')})`, 'bool');
    return val(simple ? `(${p.sql(['COUNT(*)']).replace(/\n/g, ' ')})` : `(SELECT COUNT(*) FROM (${p.sql().replace(/\n/g, ' ')}) AS ${this.alias('t')})`, 'int');
  }
  prop(e) {
    const a = this.ex(e.a);
    if (a.node?.rel) no(`${e.a.name}.${e.name}, as a relationship is only a join in SQL`);
    if (a.node) return a.node.prop(e.name);
    if (a.map) return a.map.find(([k]) => k === e.name)?.[1] ?? { ...val('NULL', 'none'), null: true };
    if (a.between) return this.between(a, e.name);
    const part = PART[e.name]; if (!part || (a.type && !isDay(a.type))) no(`${e.name} of a value that is neither a node nor a date`);
    if (part === 'EPOCH') return e.name === 'epochMillis' ? val(`EXTRACT(EPOCH FROM ${a.sql}) * 1000`, 'number', MUL, a) : val(`EXTRACT(EPOCH FROM ${a.sql})`, 'number', ONE, a);
    const x = `EXTRACT(${part} FROM ${a.sql})`; return val(part === 'SECOND' ? `FLOOR(${x})` : x, 'int', ONE, a);
  }
  /** The time between two dates, in the unit that is asked for. */
  between({ how, a, b, sql }, unit) {
    const day = [a, b].every((v) => v.type === 'date'), [from, to] = [a, b].map((v) => (day || v.type === 'timestamp' ? tight(v, MUL) : `CAST(${v.sql} AS TIMESTAMP)`));
    const whole = (n) => { const s = day ? `(${to} - ${from}) * 86400` : `EXTRACT(EPOCH FROM (${to} - ${from}))`; return val(n === 1 ? `CAST(TRUNC(${s}) AS INTEGER)` : `CAST(TRUNC(${s} / ${n}) AS INTEGER)`, 'int', ONE, a, b); };
    if (how === 'indays' && unit === 'days') return day ? val(`${to} - ${from}`, 'int', ADD, a, b) : whole(86400);
    const size = { seconds: 1, minutes: 60, hours: 3600 }[unit]; if (how === 'inseconds' && size) return whole(size);
    const part = (p) => `EXTRACT(${p} FROM ${sql})`, long = `${part('YEAR')} * 12 + ${part('MONTH')}`, hours = part('HOUR');
    const text2 = { years: part('YEAR'), months: long, monthsOfYear: part('MONTH'), ...(how === 'between' ? { days: part('DAY'), hours, minutes: `${hours} * 60 + ${part('MINUTE')}`, minutesOfHour: part('MINUTE'), seconds: `${hours} * 3600 + ${part('MINUTE')} * 60 + FLOOR(${part('SECOND')})` } : {}) }[unit] ?? no(`${unit} of a duration`);
    if (how === 'between' && /^(days|hours|minutes|seconds)$/.test(unit)) this.ctx.say.hint(`duration.between(…).${unit} is only what is left after the ${unit === 'days' ? 'whole months' : 'whole days'}. For all ${unit}, use duration.${unit === 'days' ? 'inDays' : 'inSeconds'}(…).${unit}.`);
    return val(text2, 'int', /[*+]/.test(text2) ? ADD : ONE, a, b);
  }

  /* ── conditions ────────────────────────────────────────────────────────── */

  one({ node }, what) { return node.prop(node.key ?? no(`${what} of ${node.table}, as its key is not known`)); }
  isNull(v, not) {
    if (v.node) { if (!v.node.open) return val(not ? 'TRUE' : 'FALSE', 'bool'); v = v.node.prop(v.node.key ?? v.node.sure ?? no(`IS NULL of ${v.node.table}, as its key is not known`)); }
    if (v.between) v = [v.a, v.b].find((x) => x.null) ?? v.a;
    return val(`${tight(v, ADD)} IS ${not ? 'NOT ' : ''}NULL`, 'bool', CMP);
  }
  compare(op, a, b) {
    if (a.node && b.node) { [a, b] = [this.one(a, 'comparing'), this.one(b, 'comparing')]; }
    if (a.node || b.node || a.map || b.map || a.between || b.between || a.query || b.query) no(`${op} with a whole node, a map or a duration`);
    const [x, y] = [kindOf(a), kindOf(b)].map((t) => KIND[t]);
    if (x && y && x !== y) this.ctx.say(`${a.sql} is a ${x} and ${b.sql} is a ${y}. Neo4j never finds these equal, or one before the other. A SQL database may.`);
    else if ([[a, b], [b, a]].some(([v, w]) => !v.type && /^\d{4}-\d\d-\d\d/.test(w.v))) this.ctx.say(`${a.v ? a.sql : b.sql} is a text and not a date. If ${a.v ? b.sql : a.sql} is a date, Neo4j never finds it, but a SQL database does.`);
    else if ((isDay(a.type) && !b.type) || (isDay(b.type) && !a.type)) this.ctx.say.hint('Neo4j compares a date only with one of the same type: DATE, LOCAL DATETIME or ZONED DATETIME. SQL compares them all.');
    return val(`${tight(a, ADD)} ${op} ${tight(b, ADD)}`, 'bool', CMP, a, b);
  }
  among(a, e) {
    if (a.node) a = this.one(a, 'comparing');
    if (e.is === 'call' && /^range$/i.test(e.name) && e.args.length === 2 && a.type === 'int') return val(`${tight(a, ADD)} BETWEEN ${e.args.map((x) => tight(this.ex(x), ADD)).join(' AND ')}`, 'bool', CMP, a);
    const l = this.ex(e), x = tight(a, ADD);
    if (l.query) return val(`${x} IN (${l.query.replace(/\n/g, ' ')})`, 'bool', CMP, a);
    if (l.items && !l.items.length) return val('FALSE', 'bool');
    if (l.items) { l.items.forEach((v) => this.compare('=', a, v)); return val(`${x} IN (${l.items.map((v) => v.sql).join(', ')})`, 'bool', CMP, a, ...l.items); }
    return val(`${x} = ANY(${this.list(l).sql})`, 'bool', CMP, a, l);
  }
  contains({ how, a: of, b: what }) {
    const a = this.string(this.ex(of)), b = this.string(this.ex(what)), x = tight(a, ADD);
    if (typeof b.v === 'string') { const p = b.v.replace(/[\\%_]/g, '\\$&'); return val(`${x} LIKE ${text(`${how === 'starts' ? '' : '%'}${p}${how === 'ends' ? '' : '%'}`)}`, 'bool', CMP, a); }
    if (how === 'contains') return val(`POSITION(${b.sql} IN ${a.sql}) > 0`, 'bool', CMP, a, b);
    return val(`${how === 'starts' ? 'LEFT' : 'RIGHT'}(${a.sql}, LENGTH(${b.sql})) = ${tight(b, ADD)}`, 'bool', CMP, a, b);
  }
  /** Cypher compares a pattern with all of the text, PostgreSQL finds it anywhere in it. */
  regex(a, b) {
    if (typeof b.v !== 'string') no('=~ with a pattern that is not a plain text');
    const [, flags = '', p] = /^(?:\(\?([a-z]+)\))?([\s\S]*)$/.exec(b.v);
    if (/[^ius]/.test(flags) || /\(\?[^:]|[*+?}][+]|\\[pPQ]/.test(p)) no(`the pattern ${b.v}`);
    let bare = p.replace(/\\.|\[[^\]]*\]/g, 'xx'); while (/\([^()]*\)/.test(bare)) bare = bare.replace(/\([^()]*\)/g, (m) => 'x'.repeat(m.length));
    const free = !bare.includes('|'), [start, end] = [free && p.startsWith('.*'), free && p.endsWith('.*') && !p.endsWith('\\.*')];
    const core = free ? `${start ? '' : '^'}${p.slice(start ? 2 : 0, end && p.length > 2 ? -2 : undefined)}${end ? '' : '$'}` : `^(${p})$`;
    return val(`${tight(this.string(a), ADD)} ~${flags.includes('i') ? '*' : ''} ${text(core.replace(/\\b/g, '\\y'))}`, 'bool', CMP, a);
  }

  /* ── numbers, text and dates ───────────────────────────────────────────── */

  string(v) {
    if (v.node || v.map || v.type === 'list') return no('a node, a map or a list as text');
    if (!v.type || v.type === 'text' || v.type === 'none') return v;
    if (v.type === 'timestamp') return val(`TO_CHAR(${v.sql}, 'YYYY-MM-DD"T"HH24:MI:SS${v.zoned ? '"Z"' : ''}')`, 'text', ONE, v);
    if (v.type === 'number') this.ctx.say.hint('Neo4j writes numbers as text without zeros at the end: 120.5 and not 120.50.');
    return isNumber(v.type) && v.v !== undefined ? val(text(v.sql), 'text') : val(`CAST(${v.sql} AS TEXT)`, 'text', ONE, v);
  }
  numeric(v) { return v.exact || v.type === 'int' ? v.sql : `CAST(${v.sql} AS NUMERIC)`; }
  list(v) { return v.type === 'list' && !v.query ? v : no('this list'); }
  shift(d, op, by) {
    if (d.type === 'date' && by.parts.some(([, u]) => /hour|minute|second/.test(u))) no('hours added to a date without a time');
    const sql = by.each ? `${tight(d, ADD)} ${op} ${by.each}` : by.parts.reduce((s, [n, u]) => `${s} ${(op === '-') === n < 0 ? '+' : '-'} INTERVAL '${Math.abs(n)} ${u}${Math.abs(n) === 1 ? '' : 's'}'`, tight(d, ADD));
    return d.type === 'date' ? val(`CAST(${sql} AS DATE)`, 'date', ONE, d, by) : { ...val(sql, 'timestamp', ADD, d, by), zoned: d.zoned };
  }
  math(op, a, b) {
    if (a.node || b.node || a.map || b.map) no(`${op} with a whole node or a map`);
    if (/[+-]/.test(op) && b.type === 'interval') return this.shift(a, op, b);
    if (op === '+' && a.type === 'interval') return this.shift(b, op, a);
    if (a.type === 'interval' || b.type === 'interval' || a.between || b.between || isDay(a.type) || isDay(b.type)) no('this arithmetic with dates');
    if (a.type === 'list' || b.type === 'list') no('adding to a list');
    if (op === '+' && (a.type === 'text' || b.type === 'text')) return val(`${tight(this.string(a), ADD)} || ${tight(this.string(b), ADD)}`, 'text', ADD, a, b);
    if (op === '+') for (const v of [a, b]) if (!v.type) this.ctx.say(`The type of ${v.sql} is not known. It was taken for a number. If it is a text, write || instead of +.`);
    const type = op === '^' || a.type === 'number' || b.type === 'number' ? 'number' : a.type && b.type ? 'int' : undefined;
    if (op === '^') return val(`POWER(${a.sql}, ${b.sql})`, type, ONE, a, b);
    const p = /[+-]/.test(op) ? ADD : MUL, full = op === '%' && type === 'number', [x, y] = [a, b].map((v) => (full ? { ...v, sql: this.numeric(v), p: v.exact || v.type === 'int' ? v.p : ONE } : v));
    return { ...val(`${tight(x, p)} ${op} ${tight(y, p + 1)}`, type, p, a, b), exact: a.exact && b.exact };
  }
  item({ a: list, i }) {
    const n = i.is === 'lit' && i.type === 'int' ? Number(i.v) : no('a place in a list that is not a plain number');
    if (!n && list.is === 'call' && list.args[0]?.is === 'var' && /^collect$/i.test(list.name)) {
      // The first of the nodes in a group: each of its properties, in the same order.
      const { node } = this.ex(list.args[0]), sort = this.sorting(this.order);
      if (node && !node.rel) return { node: { ...node, open: true, prop: (p) => { const v = node.prop(p); return { ...v, sql: `(ARRAY_AGG(${v.sql}${sort})${node.open ? ` FILTER (WHERE ${this.isNull({ node }, true).sql})` : ''})[1]`, null: true, column: undefined }; } } };
    }
    const a = this.ex(list);
    if (a.query) return n ? no('another value than the first of COLLECT { }') : { ...val(`(${a.first()})`, a.of), null: true };
    if (a.split) return n < 0 ? no('a piece from the end') : n ? { ...val(`NULLIF(SPLIT_PART(${a.split}, ${n + 1}), '')`, 'text'), null: true } : val(`SPLIT_PART(${a.split}, 1)`, 'text', ONE, a);
    if (n < -1) no('a place from the end of a list');
    return { ...val(`(${this.list(a).sql})[${n < 0 ? `CARDINALITY(${a.sql})` : n + 1}]`, a.of), null: true };
  }

  /** A date or a time from what stands in the brackets: a text, a map or another date. */
  moment(kind, e) {
    const day = kind === 'date', zoned = kind === 'datetime' || undefined, type = day ? 'date' : 'timestamp';
    if (!e) return { ...val(day ? 'CURRENT_DATE' : 'NOW()', type), zoned };
    if (e.is === 'map') {
      const m = Object.fromEntries(e.items), stamp = m.epochMillis ?? m.epochSeconds;
      if (stamp) { const v = this.ex(stamp); return { ...val(`TO_TIMESTAMP(${tight(v, MUL)}${m.epochMillis ? ' / 1000.0' : ''})`, 'timestamp', ONE, v), zoned }; }
      if (m.date && e.items.length === 1) return this.moment(kind, m.date);
      const names = ['year', 'month', 'day', 'hour', 'minute', 'second'], v = names.map((n, i) => (m[n] ? this.ex(m[n]) : { ...val(i > 0 && i < 3 ? '1' : '0', 'int'), v: i > 0 && i < 3 ? 1 : 0 }));
      if (!m.year || e.items.some(([k]) => !names.includes(k))) no(`${kind}() of these parts`);
      if (v.every((x) => x.v !== undefined)) return this.moment(kind, { is: 'lit', type: 'text', v: `${String(v[0].v).padStart(4, '0')}-${v.slice(1, 3).map((x) => String(x.v).padStart(2, '0')).join('-')}T${v.slice(3).map((x) => String(x.v).padStart(2, '0')).join(':')}` });
      return day ? val(`MAKE_DATE(${v.slice(0, 3).map((x) => x.sql).join(', ')})`, 'date', ONE, ...v) : no(`${kind}() of parts that are not plain numbers`);
    }
    const v = this.ex(e);
    if (typeof v.v === 'string') {
      const [, y, mo = '01', d = '01', h = '00', mi = '00', s = '00', frac = '', zone = ''] = /^(\d{4})(?:-?(\d\d)(?:-?(\d\d))?)?(?:T(\d\d)(?::?(\d\d)(?::?(\d\d)(\.\d+)?)?)?)?(Z|[+-]\d\d(?::?\d\d)?)?$/.exec(v.v) ?? no(`${kind}(${v.sql})`);
      if (day) return val(`DATE '${y}-${mo}-${d}'`, 'date');
      const local = `${y}-${mo}-${d}T${h}:${mi}:${s}`, at = /^[+-]/.test(zone) ? new Date(`${local}${zone.replace(/^(...):?(\d\d)?$/, (_, x, m) => `${x}:${m ?? '00'}`)}`).toISOString().slice(0, 19) : local;
      return { ...val(`TIMESTAMP '${at.replace('T', ' ')}${frac}'`, 'timestamp'), zoned };
    }
    if (v.node || v.map || (v.type && v.type !== 'text' && !isDay(v.type))) no(`${kind}() of this value`);
    if (v.type === type) return { ...v, zoned };
    return { ...val(`CAST(${v.sql} AS ${day ? 'DATE' : 'TIMESTAMP'})`, type, ONE, v), zoned };
  }
  duration(e) {
    if (e.is === 'lit' && e.type === 'text') {
      const m = /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(e.v) ?? no(`duration('${e.v}')`);
      return { type: 'interval', parts: ['year', 'month', 'week', 'day', 'hour', 'minute', 'second'].flatMap((u, i) => (m[i + 1] ? [[Number(m[i + 1]), u]] : [])) };
    }
    if (e.is !== 'map' || !e.items.length) no('duration() of this value');
    const all = e.items.map(([k, x]) => { const u = k.replace(/s$/, ''); return [this.ex(x), UNITS.includes(u) ? u : no(`duration({${k}: …})`)]; });
    if (all.every(([v]) => typeof v.v === 'number')) return { type: 'interval', parts: all.flatMap(([v, u]) => (u === 'quarter' ? [[v.v * 3, 'month']] : [[v.v, u]])) };
    if (all.length > 1) no('duration() of several values');
    const [[v, u]] = all; return { type: 'interval', null: v.null, parts: [[1, u]], each: `${tight(v, MUL)} * INTERVAL '1 ${u}'` };
  }

  /* ── functions ─────────────────────────────────────────────────────────── */

  func(e) {
    const n = e.name.toLowerCase(), [first] = e.args;
    if (!first && !e.star && !/^(date|datetime|localdatetime|timestamp|rand|pi)$/.test(n)) no(`${e.name}() without a value`);
    if (AGG.test(n)) return this.aggregate(n, e);
    if (/^(date|datetime|localdatetime)$/.test(n)) return this.moment(n, first);
    if (n === 'duration') return this.duration(first);
    if (n === 'size' && first.is === 'sub' && first.word === 'COLLECT') return this.sub({ ...first, word: 'COUNT' });
    if (n === 'exists') return first.is === 'sub' ? this.ex(first) : this.isNull(this.ex(first), true);
    if (n === 'type') { const b = first.is === 'var' && this.look(first.name); return b?.rel?.types.length === 1 && !b.node.open ? val(text(b.rel.types[0]), 'text') : no('type() of this relationship'); }
    if (n === 'head' || n === 'last') return this.item({ a: first, i: { is: 'lit', type: 'int', v: n === 'head' ? '0' : '-1' } });
    if (n === 'id' || n === 'elementid') no(`${e.name}(), which is Neo4j's own number of a node. Use a property such as ${first.name ?? 'n'}.id`);
    const a = e.args.map((x) => this.ex(x)), [x, y, z] = a, sqls = a.map((v) => v.sql);
    if (a.some((v) => v.node || (v.map && n !== 'coalesce'))) no(`${e.name}() of a whole node or a map`);
    const same = SAME[n]; if (same) return { ...val(`${same[0]}(${(same[1] === 'text' ? a.map((v, i) => (i && n !== 'replace' ? v.sql : this.string(v).sql)) : sqls).join(', ')})`, same[1] ?? x.type, ONE, ...a), exact: x?.exact };
    switch (n) {
      case 'coalesce': { const types = new Set(a.map((v) => v.type).filter((t) => t !== 'none')); return { ...val(`COALESCE(${sqls.join(', ')})`, types.size === 1 ? [...types][0] : [...types].every(isNumber) ? 'number' : undefined), null: a.every((v) => v.null), exact: a.every((v) => v.exact), zoned: x.zoned }; }
      case 'nullif': return { ...val(`NULLIF(${sqls.join(', ')})`, x.type), null: true };
      case 'size': if (x.count) return val(x.count, 'int'); if (x.items) return val(String(x.items.length), 'int'); return x.type === 'list' ? val(x.null ? `COALESCE(CARDINALITY(${x.sql}), 0)` : `CARDINALITY(${x.sql})`, 'int') : val(`LENGTH(${this.string(x).sql})`, 'int', ONE, x);
      case 'isempty': return x.type === 'list' ? val(`COALESCE(CARDINALITY(${x.sql}), 0) = 0`, 'bool', CMP) : val(`${tight(x, ADD)} = ''`, 'bool', CMP, x);
      case 'substring': { const s = this.string(x).sql, from = y.v === undefined ? `${tight(y, ADD)} + 1` : y.v + 1; return val(`SUBSTRING(${s}, ${from}${z ? `, ${z.sql}` : ''})`, 'text', ONE, x); }
      case 'split': return { ...val(`STRING_TO_ARRAY(${sqls.join(', ')})`, 'list', ONE, x), split: sqls.join(', '), of: 'text' };
      case 'apoc.text.join': return x.gather ? { ...val(x.gather(y.sql), 'text'), null: x.null } : val(`ARRAY_TO_STRING(${this.list(x).sql}, ${y.sql})`, 'text', ONE, x);
      case 'round': {
        if (z && !/^half_up$/i.test(z.v)) no(`round() with ${z.sql}`);
        if (y && y.v === undefined) no('round() to a number of places that is not a plain number');
        if (!y?.v) this.ctx.say.hint('Neo4j rounds a half up, so -2.5 becomes -2. SQL makes it -3.');
        return { ...val(y?.v ? `ROUND(${this.numeric(x)}, ${y.v})` : `ROUND(${sqls[0]})`, 'number', ONE, x), exact: true };
      }
      case 'tostring': case 'tostringornull':
        if (x.type) return this.string(x);
        this.ctx.say(`The type of ${x.sql} is not known. Dates, and true and false, are written differently as text in SQL.`);
        return val(`CAST(${x.sql} AS TEXT)`, 'text', ONE, x);
      case 'tointeger': case 'tointegerornull':
        if (x.type === 'int') return x;
        if (x.type !== 'number' && x.type !== 'bool') this.ctx.say('A text that is not a number becomes NULL in Neo4j. In SQL it can be an error.');
        return val(`CAST(${x.type === 'number' ? `TRUNC(${x.sql})` : x.sql} AS INTEGER)`, 'int', ONE, x);
      case 'tofloat': case 'tofloatornull':
        if (!isNumber(x.type)) this.ctx.say('A text that is not a number becomes NULL in Neo4j. In SQL it can be an error.');
        return x.type === 'number' ? x : val(`CAST(${x.sql} AS DOUBLE PRECISION)`, 'number', ONE, x);
      case 'toboolean':
        if (x.type === 'bool') return x;
        if (isNumber(x.type)) return val(`${tight(x, ADD)} <> 0`, 'bool', CMP, x);
        if (!x.type) this.ctx.say(`The type of ${x.sql} is not known. toBoolean() is translated for a text, with 'true' or 'false' in it.`);
        return { ...val(`CASE LOWER(TRIM(${x.sql})) WHEN 'true' THEN TRUE WHEN 'false' THEN FALSE END`, 'bool', ONE, x), null: true };
      case 'timestamp': return val('CAST(EXTRACT(EPOCH FROM NOW()) * 1000 AS BIGINT)', 'int');
      case 'date.truncate': case 'datetime.truncate': case 'localdatetime.truncate': {
        const day = n[1] === 'a' && n.startsWith('date.'), unit = String(x.v).toLowerCase(); if (!UNITS.includes(unit) || z) no(`${e.name}() with this unit`);
        const of = y ?? this.moment(n.split('.')[0]), sql = `DATE_TRUNC('${unit}', ${of.sql})`;
        return day ? val(`CAST(${sql} AS DATE)`, 'date', ONE, of) : { ...val(sql, 'timestamp', ONE, of), zoned: n.startsWith('datetime') || undefined };
      }
      case 'duration.between': case 'duration.indays': case 'duration.inseconds': case 'duration.inmonths': return { between: true, how: n.slice(9), a: x, b: y, sql: `AGE(${y.sql}, ${x.sql})` };
      default: return no(`the function ${e.name}()`);
    }
  }
  /** The order of the rows so far, for a list made of them. */
  sorting(order) {
    if (!order.length) this.ctx.say.hint('The order inside collect() is only certain with an ORDER BY in a WITH before it.');
    return order.length ? ` ORDER BY ${order.map((o) => `${o.get().sql}${o.desc ? ' DESC' : ''}`).join(', ')}` : '';
  }
  aggregate(n, { distinct, star, args: [e, p] }) {
    if (star) return val('COUNT(*)', 'int');
    let x = this.ex(e); const once = distinct ? 'DISTINCT ' : '';
    if (x.node) {
      if (n !== 'count') no(`${n}() of whole nodes. Name the property, as in ${n}(${e.name}.name)`);
      if (!distinct && !x.node.open) return val('COUNT(*)', 'int');
      if (distinct && x.node.rel && x.node.rel.node !== x.node.rel.owner) no('count(DISTINCT …) of this relationship');
      x = distinct ? this.one(x, 'count(DISTINCT …)') : x.node.prop(x.node.key ?? x.node.sure ?? no(`count() of ${x.node.table}, as its key is not known`));
    }
    if (x.between || x.query || (x.map && n !== 'collect')) no(`${n}() of this value`);
    const s = `${once}${x.sql}`, open = { null: true };
    switch (n) {
      case 'count': return val(`COUNT(${s})`, 'int');
      // The sum of nothing is 0.
      case 'sum': return { ...val(`COALESCE(SUM(${s}), 0)`, x.type), exact: x.exact };
      case 'avg': return { ...val(`AVG(${s})`, 'number'), ...open, exact: x.exact || x.type === 'int' };
      case 'min': case 'max':
        if (x.type === 'bool') return { ...val(`BOOL_${n === 'min' ? 'AND' : 'OR'}(${x.sql})`, 'bool'), ...open };
        return { ...val(`${n.toUpperCase()}(${x.sql})`, x.type), ...open, zoned: x.zoned, exact: x.exact };
      // One value has no spread: 0 here, NULL in SQL.
      case 'stdev': return val(`COALESCE(STDDEV_SAMP(${s}), 0)`, 'number');
      case 'stdevp': return val(`COALESCE(STDDEV_POP(${s}), 0)`, 'number');
      case 'percentilecont': case 'percentiledisc': return { ...val(`PERCENTILE_${n.slice(10).toUpperCase()}(${this.ex(p).sql}) WITHIN GROUP (ORDER BY ${x.sql})`, 'number'), ...open };
      default: {
        const sort = this.sorting(distinct ? this.order.filter((o) => o.get().sql === x.sql) : this.order);
        if (x.map) return { ...val(`JSON_AGG(JSON_BUILD_OBJECT(${x.map.map(([k, v]) => `${text(k)}, ${this.out(v).sql}`).join(', ')})${sort})`, 'list'), json: true, count: 'COUNT(*)', ...open };
        this.ctx.say.hint('Where there is nothing to collect, Neo4j gives an empty list and SQL gives NULL.');
        return { ...val(`ARRAY_AGG(${s}${sort})${x.null ? ` FILTER (WHERE ${tight(x, ADD)} IS NOT NULL)` : ''}`, 'list'), ...open, of: x.type, count: `COUNT(${s})`, gather: (sep) => `STRING_AGG(${once}${this.string(x).sql}, ${sep}${sort})` };
      }
    }
  }
}

/**
 * A query, or two with UNION between them. `named`: with the columns of its RETURN.
 * `sees`: the names from outside that a CALL { } can use, or 'WITH' when only the WITH it starts with can.
 */
function run(ctx, q, outer, named, sees) {
  if (q.union) {
    const [a, b] = [q.left, q.right].map((x) => run(ctx, x, outer, true, sees)), names = [...a.items.keys()];
    if (names.length !== b.items.size || names.some((n) => !b.items.has(n))) no('UNION of queries whose columns have different names');
    if (!b.union) b.items = new Map(names.map((n) => [n, b.items.get(n)]));
    if (a.union && a.union !== q.union) no('UNION and UNION ALL in one query');
    const part = (s) => { if (!s.union && !s.cut) s.order = []; return s.cut ? `(${s.sql()})` : s.sql(); };
    return { union: q.union, items: new Map(names.map((n) => [n, ident(n)])), sql: () => `${part(a)}\n${q.union}\n${part(b)}`, vars: new Map(names.map((n) => [n, { get: () => ({ ...(a.vars.get(n)?.get?.() ?? {}), sql: ident(n), p: ONE, null: true }) }])) };
  }
  const can = (n) => !sees || (sees === 'WITH' ? q.clauses[0].is === 'WITH' : sees.includes('*') || sees.includes(n));
  const p = new Select(ctx, outer && { look: (n) => (can(n) ? outer.look(n) : undefined), knows: (n) => can(n) && outer.knows(n) });
  q.clauses.forEach((c, i) => {
    if (i === 1 && sees === 'WITH' && !q.clauses[0].star) p.outer = undefined;
    if (c.is === 'MATCH') p.match(c); else if (c.is === 'UNWIND') p.unwind(c); else if (c.is === 'CALL') p.call(c);
    else p.project(c, c.is === 'RETURN' && i === q.clauses.length - 1);
  });
  return named || q.clauses.at(-1).is === 'RETURN' ? p.finish() : p;
}

/** @returns {string} the query as PostgreSQL takes it */
export function fromCypher(source, given = {}, say) {
  const tables = new Map(); for (const [c, type, table, required] of given.columns ?? []) { const k = String(table).toLowerCase(); if (!tables.has(k)) tables.set(k, { name: table, cols: new Map() }); tables.get(k).cols.set(c, { type: family(type), zoned: /with time zone|timestamptz|zoned/i.test(type) || undefined, exact: /dec|num/i.test(type), required: !!required }); }
  const parser = new Parser(source), q = parser.whole();
  return run({ tables, say, used: new Set(), touched: new Set(), mentions: (v, p) => parser.toks.some((t, i) => t.id === v && parser.toks[i + 1]?.op === '.' && parser.toks[i + 2]?.id === p) }, q, undefined, true).sql();
}
