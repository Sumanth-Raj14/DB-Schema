// ─────────────────────────────────────────────────────────────
//  Polyglot ORM / migration generators over the app's { measurements, rows } model.
//  Pure functions → unit-tested. Structural formats only emit TABLES;
//  views/routines are skipped (emitted as a comment).
//    toEFCore / toActiveRecord / toEcto / toAlembic
//  each: (measurements, rows, config) -> code string. `config` is ignored.
// ─────────────────────────────────────────────────────────────

import { baseType } from './baseType.js';
// Base type per the shared contract, then each format maps base → its own name.


// FK ref string is "table(col)", "table.col", or "table" (col defaults to 'id').
function parseFk(fk) {
  const s = String(fk || '').trim();
  let m = s.match(/^([^(.\s]+)\s*\(\s*([^)]+?)\s*\)$/); // table(col)
  if (m) return { table: m[1], column: m[2] };
  m = s.match(/^([^.\s]+)\.(.+)$/); // table.col
  if (m) return { table: m[1], column: m[2] };
  return { table: s, column: 'id' };
}

const ident = (s) => String(s || '').replace(/[^A-Za-z0-9_]/g, '_');

// Escape for a single-quoted literal (Python, Ruby): backslash + single quote.
const sq = (s) => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
// Escape for a double-quoted literal (Elixir strings, which cannot be single-quoted).
const dq = (s) => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');

// PascalCase a table name for class/module names.
function pascal(name) {
  const parts = String(name || '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const p = parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(p) ? p : 'T' + p; // identifiers can't start with a digit
}

const isTable = (m) => !m.objType || m.objType === 'table';
const fieldsOf = (rows, id) => (rows || []).filter((r) => r.sub === id && r.key);

// ── C# Entity Framework Core ─────────────────────────────────
const CS_T = { int: 'int', bigint: 'long', float: 'double', boolean: 'bool', decimal: 'decimal', string: 'string', text: 'string', date: 'DateOnly', datetime: 'DateTime', time: 'TimeOnly', uuid: 'Guid', json: 'string', binary: 'byte[]' };
const CS_VALUE = new Set(['int', 'long', 'double', 'bool']); // only value types take a nullable '?'

export function toEFCore(measurements, rows) {
  const out = ['using System.ComponentModel.DataAnnotations;', 'using Microsoft.EntityFrameworkCore;', ''];
  const tables = [];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`// skipped ${m.objType}: ${m.id}`, ''); return; }
    const name = pascal(m.id);
    tables.push(name);
    out.push(`public class ${name}`, '{');
    fieldsOf(rows, m.id).forEach((c) => {
      let type = CS_T[baseType(c)] || 'string';
      if (CS_VALUE.has(type) && !(c.nn || c.pk)) type += '?';
      if (c.pk) out.push('    [Key]');
      out.push(`    public ${type} ${ident(c.key)} { get; set; }`);
    });
    out.push('}', '');
  });
  out.push('public class AppDbContext : DbContext', '{');
  tables.forEach((t) => out.push(`    public DbSet<${t}> ${t} { get; set; }`));
  out.push('}', '');
  return out.join('\n');
}

// ── Rails schema.rb (ActiveRecord) ───────────────────────────
const AR_T = { int: 'integer', bigint: 'bigint', float: 'float', boolean: 'boolean', decimal: 'decimal', string: 'string', text: 'text', date: 'date', datetime: 'datetime', time: 'time', uuid: 'uuid', json: 'jsonb', binary: 'binary' };

export function toActiveRecord(measurements, rows) {
  const out = ['ActiveRecord::Schema.define do'];
  const fks = [];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`  # skipped ${m.objType}: ${m.id}`); return; }
    out.push(`  create_table '${sq(m.id)}' do |t|`);
    fieldsOf(rows, m.id).forEach((c) => {
      const type = AR_T[baseType(c)] || 'string';
      out.push(`    t.${type} '${sq(c.key)}'${c.nn || c.pk ? ', null: false' : ''}`);
      if (c.fk) fks.push({ from: m.id, to: parseFk(c.fk).table });
    });
    out.push('  end');
  });
  fks.forEach((f) => out.push(`  add_foreign_key '${sq(f.from)}', '${sq(f.to)}'`));
  out.push('end', '');
  return out.join('\n');
}

// ── Elixir Ecto ──────────────────────────────────────────────
const ECTO_T = { int: ':integer', bigint: ':integer', float: ':float', boolean: ':boolean', decimal: ':decimal', string: ':string', text: ':string', date: ':date', datetime: ':utc_datetime', time: ':time', uuid: 'Ecto.UUID', json: ':map', binary: ':binary' };

export function toEcto(measurements, rows) {
  const out = [];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`# skipped ${m.objType}: ${m.id}`, ''); return; }
    // @primary_key false: an `id` column would clash with Ecto's auto-generated :id primary key (compile error).
    out.push(`defmodule ${pascal(m.id)} do`, '  use Ecto.Schema', '', '  @primary_key false', `  schema "${dq(m.id)}" do`);
    fieldsOf(rows, m.id).forEach((c) => {
      out.push(`    field :${ident(c.key)}, ${ECTO_T[baseType(c)] || ':string'}`);
    });
    out.push('  end', 'end', '');
  });
  return out.join('\n');
}

// ── Python Alembic migration ─────────────────────────────────
const SA_T = { int: 'Integer', bigint: 'BigInteger', float: 'Float', boolean: 'Boolean', decimal: 'Numeric', string: 'String', text: 'Text', date: 'Date', datetime: 'DateTime', time: 'Time', uuid: 'Uuid', json: 'JSON', binary: 'LargeBinary' };

export function toAlembic(measurements, rows) {
  const tables = (measurements || []).filter(isTable);
  const out = ['from alembic import op', 'import sqlalchemy as sa', '', 'def upgrade():'];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`    # skipped ${m.objType}: ${m.id}`); return; }
    const cols = fieldsOf(rows, m.id);
    if (cols.length === 0) { out.push(`    op.create_table('${sq(m.id)}')`); return; }
    out.push(`    op.create_table('${sq(m.id)}',`);
    cols.forEach((c, i) => {
      const args = [`'${sq(c.key)}'`, `sa.${SA_T[baseType(c)] || 'String'}()`];
      if (c.fk) { const ref = parseFk(c.fk); args.push(`sa.ForeignKey('${sq(ref.table)}.${sq(ref.column)}')`); }
      if (c.pk) args.push('primary_key=True');
      args.push(`nullable=${c.nn || c.pk ? 'False' : 'True'}`);
      out.push(`        sa.Column(${args.join(', ')})${i < cols.length - 1 ? ',' : ''}`);
    });
    out.push('    )');
  });
  if (tables.length === 0) out.push('    pass'); // keep the function body valid Python
  out.push('', 'def downgrade():');
  const drops = tables.slice().reverse();
  if (drops.length === 0) out.push('    pass');
  drops.forEach((m) => out.push(`    op.drop_table('${sq(m.id)}')`));
  out.push('');
  return out.join('\n');
}
