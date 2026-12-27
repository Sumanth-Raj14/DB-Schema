// ─────────────────────────────────────────────────────────────
//  Web/TS code-model generators over the app's { measurements, rows } model.
//  Pure functions → unit-tested. Only TABLES are emitted; views/routines
//  become a leading comment.
//    toGraphQL / toZod / toDrizzle
//  each: (measurements, rows, config) -> code string. `config` is ignored.
//  Base-type ladder is shared via ormModels.baseType so every format agrees.
// ─────────────────────────────────────────────────────────────
import { baseType } from './ormModels.js';

const ident = (s) => {
  const t = String(s ?? '').replace(/[^A-Za-z0-9_]/g, '_') || '_';
  return /^[0-9]/.test(t) ? '_' + t : t; // identifiers can't start with a digit
};
// Escape for a single-quoted JS string literal.
const jsStr = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");

// PascalCase a table name for GraphQL type / Zod schema names.
function pascal(name) {
  const p = String(name || '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
  return /^[A-Za-z]/.test(p) ? p : 'T' + p; // identifiers can't start with a digit
}

const isTable = (m) => !m.objType || m.objType === 'table';
const fieldsOf = (rows, id) => (rows || []).filter((r) => r.sub === id && r.key);

// ── GraphQL SDL ──────────────────────────────────────────────
const GQL_T = { int: 'Int', bigint: 'Int', float: 'Float', boolean: 'Boolean', decimal: 'Float', string: 'String', text: 'String', date: 'String', datetime: 'String', time: 'String', uuid: 'ID', json: 'String', binary: 'String' };

export function toGraphQL(measurements, rows /* , config */) {
  const out = [];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`# skipped ${m.objType}: ${m.id}`); return; }
    const cols = fieldsOf(rows, m.id);
    // A GraphQL object type must define >= 1 field; empty braces don't parse.
    if (cols.length === 0) { out.push(`# skipped empty table: ${m.id}`, ''); return; }
    out.push(`type ${pascal(m.id)} {`);
    cols.forEach((c) => {
      out.push(`  ${ident(c.key)}: ${GQL_T[baseType(c)] || 'String'}${c.nn ? '!' : ''}`);
    });
    out.push('}', '');
  });
  return out.join('\n');
}

// ── Zod (TypeScript) ─────────────────────────────────────────
function zodType(c) {
  const b = baseType(c);
  const base = b === 'boolean' ? 'z.boolean()' : (b === 'int' || b === 'bigint' || b === 'float') ? 'z.number()' : 'z.string()';
  return base + (c.nn ? '' : '.nullable()');
}

export function toZod(measurements, rows /* , config */) {
  const out = ["import { z } from 'zod';", ''];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`// skipped ${m.objType}: ${m.id}`, ''); return; }
    const name = pascal(m.id);
    out.push(`export const ${name}Schema = z.object({`);
    fieldsOf(rows, m.id).forEach((c) => {
      out.push(`  ${ident(c.key)}: ${zodType(c)},`);
    });
    out.push('});', `export type ${name} = z.infer<typeof ${name}Schema>;`, '');
  });
  return out.join('\n');
}

// ── Drizzle ORM (postgres) ───────────────────────────────────
// int -> integer, bigint -> bigint(mode:'number'), float -> doublePrecision,
// boolean -> boolean, else text.
function drizzleCol(c) {
  const col = jsStr(c.key);
  const b = baseType(c);
  if (b === 'bigint') return `bigint('${col}', { mode: 'number' })`;
  if (b === 'float') return `doublePrecision('${col}')`;
  if (b === 'boolean') return `boolean('${col}')`;
  if (b === 'int') return `integer('${col}')`;
  return `text('${col}')`;
}

export function toDrizzle(measurements, rows /* , config */) {
  const out = ["import { pgTable, integer, bigint, doublePrecision, boolean, text } from 'drizzle-orm/pg-core';", ''];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`// skipped ${m.objType}: ${m.id}`, ''); return; }
    out.push(`export const ${ident(m.id)} = pgTable('${jsStr(m.id)}', {`);
    fieldsOf(rows, m.id).forEach((c) => {
      const chain = (c.pk ? '.primaryKey()' : '') + (c.nn ? '.notNull()' : '');
      out.push(`  ${ident(c.key)}: ${drizzleCol(c)}${chain},`);
    });
    out.push('});', '');
  });
  return out.join('\n');
}
