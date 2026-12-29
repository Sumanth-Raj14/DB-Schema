/**
 * A query as a tree, and the few things the translator does with one:
 * read it, change it, build a piece of it from text, write it out again.
 */
import { init, parse as parseSql, generate as generateSql } from '@polyglot-sql/sdk';

await init();

/* ── the tree ────────────────────────────────────────────────────────────── */

export function parse(sql, dialect) {
  const r = parseSql(sql, dialect);
  const ast = Array.isArray(r) ? r : r.ast;
  if (!ast) throw new Error(r.error || 'The query could not be read.');
  return typeof ast === 'string' ? JSON.parse(ast) : ast;
}
export function generate(ast, dialect) {
  const r = generateSql(ast, dialect);
  if (!r.success) throw new Error(r.error);
  return r.sql;
}

/** Children first; `f(kind, body, node)` gives the replacement, or nothing to keep it. */
export function rewrite(n, f) {
  if (Array.isArray(n)) return n.map((x) => rewrite(x, f));
  if (!n || typeof n !== 'object') return n;
  const out = {};
  for (const k in n) out[k] = rewrite(n[k], f);
  const [k, more] = Object.keys(out);
  return k && more === undefined && out[k] && typeof out[k] === 'object' ? f(k, out[k], out) ?? out : out;
}
export const kind = (n) => (n && typeof n === 'object' ? Object.keys(n)[0] : undefined);
/** The same expression, wherever it stands in the text. */
export const shape = (n) => JSON.stringify(n, (k, v) => (/^(span|.*comments|quoted)$/.test(k) ? undefined : v));

export const one = (text, dialect) => parse(`SELECT ${text}`, dialect)[0].select.expressions[0];
export const CALL = one('XQ_X()', 'postgresql').function;
export const str = (value) => ({ literal: { literal_type: 'string', value } });
export const num = (value) => (value < 0 ? { neg: { ...one('-1', 'postgresql').neg, this: num(-value) } } : { literal: { literal_type: 'number', value: String(value) } });
export const node = (v) => (typeof v === 'string' ? str(v) : typeof v === 'number' ? num(v) : v);
export const call = (name, ...args) => ({ function: { ...CALL, name, args: args.map(node) } });

/** The value of a literal, else undefined. */
export function value(n) {
  if (n?.literal) return n.literal.literal_type === 'number' ? Number(n.literal.value) : n.literal.value;
  if (n?.neg) { const v = value(n.neg.this); return typeof v === 'number' ? -v : undefined; }
  if (n?.paren) return value(n.paren.this);
  return n?.var?.this;
}
export const isText = (n) => n?.literal?.literal_type === 'string';
export const word = (n) => String(value(n) ?? n?.column?.name?.name ?? n?.identifier?.name ?? '').toUpperCase();
export const name = (n) => (n?.function ? n.function.name.toUpperCase() : undefined);

export const LOOSE = new Set(['add', 'sub', 'mul', 'div', 'mod', 'concat', 'neg', 'and', 'or', 'not', 'eq', 'neq', 'gt', 'lt', 'gte', 'lte', 'like', 'i_like', 'is_null', 'in', 'between', 'case', 'collation']);
const templates = new Map();
/** SQL with $1, $2 … in it, as a tree with `args` put in their places. */
export function fill(text, dialect, args) {
  const key = `${dialect}\n${text}`;
  if (!templates.has(key)) templates.set(key, one(text.replace(/'(?:[^']|'')*'|\$(\d+)/g, (m, i) => (i ? `XQA${i}` : m)), dialect));
  const put = (n, bare) => {
    if (Array.isArray(n)) return n.map((x) => put(x, bare));
    if (!n || typeof n !== 'object') return n;
    const at = /^XQA(\d+)$/i.exec(n.column?.name?.name ?? '')?.[1];
    if (at) { const a = args[at - 1]; return !bare && LOOSE.has(kind(a)) ? { paren: { this: a, trailing_comments: [] } } : a; }
    const out = {};
    for (const k in n) out[k] = put(n[k], /^(args|whens|else_|order_by|expressions)$/.test(k) || (bare && Object.keys(n).length === 1));
    return out;
  };
  return put(templates.get(key), true);
}
