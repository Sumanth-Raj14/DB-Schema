// ─────────────────────────────────────────────────────────────
//  ORM / code model generators over the app's { measurements, rows } model.
//  Pure functions → unit-tested. Structural formats only emit TABLES;
//  views/routines are skipped (emitted as a comment).
//    toPrisma / toTypeScript / toSQLAlchemy / toDjango
//  each: (measurements, rows, config) -> code string. `config` is ignored.
// ─────────────────────────────────────────────────────────────

import { baseType } from './baseType.js';

export { baseType };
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

// Escape a value for embedding inside a single-quoted Python string literal.
const pyStr = (s) => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

// Format a column default as a valid Python literal for its base type.
function pyDefault(c) {
  const b = baseType(c);
  const v = String(c.def);
  if (b === 'boolean') return /^(true|1)$/i.test(v) ? 'True' : /^(false|0)$/i.test(v) ? 'False' : `'${pyStr(v)}'`;
  if ((b === 'int' || b === 'bigint' || b === 'float') && /^-?\d+(\.\d+)?$/.test(v)) return v;
  return `'${pyStr(v)}'`;
}

// PascalCase a table name for class/model/interface names.
function pascal(name) {
  const parts = String(name || '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const p = parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(p) ? p : 'T' + p; // identifiers can't start with a digit
}

const isTable = (m) => !m.objType || m.objType === 'table';
const fieldsOf = (rows, id) => (rows || []).filter((r) => r.sub === id && r.key);

// ── Prisma ───────────────────────────────────────────────────
const PRISMA_T = { int: 'Int', bigint: 'BigInt', float: 'Float', boolean: 'Boolean', decimal: 'Decimal', string: 'String', text: 'String', date: 'DateTime', datetime: 'DateTime', time: 'DateTime', uuid: 'String', json: 'Json', binary: 'Bytes' };

export function toPrisma(measurements, rows) {
  const out = [];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`// skipped ${m.objType}: ${m.id}`); return; }
    out.push(`model ${pascal(m.id)} {`);
    fieldsOf(rows, m.id).forEach((c) => {
      const type = (PRISMA_T[baseType(c)] || 'String') + (c.nn || c.pk ? '' : '?');
      const attrs = [];
      if (c.pk) attrs.push('@id');
      if (c.ai) attrs.push('@default(autoincrement())');
      else if (c.def != null && c.def !== '') attrs.push(`@default(${c.def})`);
      if (c.uq && !c.pk) attrs.push('@unique');
      out.push(`  ${ident(c.key)} ${type}${attrs.length ? ' ' + attrs.join(' ') : ''}`);
      if (c.fk) {
        const ref = parseFk(c.fk);
        out.push(`  ${ident(ref.table)} ${pascal(ref.table)} @relation(fields: [${ident(c.key)}], references: [${ident(ref.column)}])`);
      }
    });
    out.push('}', '');
  });
  return out.join('\n');
}

// ── TypeScript interfaces ────────────────────────────────────
export function toTypeScript(measurements, rows) {
  const tsType = (c) => {
    const b = baseType(c);
    return b === 'boolean' ? 'boolean' : (b === 'float' || b === 'int' || b === 'bigint') ? 'number' : 'string';
  };
  const out = [];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`// skipped ${m.objType}: ${m.id}`); return; }
    out.push(`export interface ${pascal(m.id)} {`);
    fieldsOf(rows, m.id).forEach((c) => {
      out.push(`  ${ident(c.key)}${c.nn || c.pk ? '' : '?'}: ${tsType(c)};`);
    });
    out.push('}', '');
  });
  return out.join('\n');
}

// ── SQLAlchemy (declarative) ─────────────────────────────────
const SA_T = { int: 'Integer', bigint: 'BigInteger', float: 'Float', boolean: 'Boolean', decimal: 'Numeric', string: 'String', text: 'Text', date: 'Date', datetime: 'DateTime', time: 'Time', uuid: 'Uuid', json: 'JSON', binary: 'LargeBinary' };

export function toSQLAlchemy(measurements, rows) {
  const out = [
    'from sqlalchemy import Column, Integer, BigInteger, Float, Boolean, String, ForeignKey',
    'from sqlalchemy.orm import declarative_base',
    '',
    'Base = declarative_base()',
    '',
  ];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`# skipped ${m.objType}: ${m.id}`, ''); return; }
    out.push(`class ${pascal(m.id)}(Base):`);
    out.push(`    __tablename__ = '${pyStr(m.id)}'`);
    const cols = fieldsOf(rows, m.id);
    if (cols.length === 0) out.push('    pass');
    cols.forEach((c) => {
      const args = [SA_T[baseType(c)] || 'String'];
      if (c.fk) { const ref = parseFk(c.fk); args.push(`ForeignKey('${pyStr(ref.table)}.${pyStr(ref.column)}')`); }
      if (c.pk) args.push('primary_key=True');
      args.push(`nullable=${c.nn || c.pk ? 'False' : 'True'}`);
      if (c.uq && !c.pk) args.push('unique=True');
      out.push(`    ${ident(c.key)} = Column(${args.join(', ')})`);
    });
    out.push('');
  });
  return out.join('\n');
}

// ── Django models ────────────────────────────────────────────
const DJ_T = { int: 'IntegerField', bigint: 'BigIntegerField', float: 'FloatField', boolean: 'BooleanField', decimal: 'DecimalField', string: 'CharField', text: 'TextField', date: 'DateField', datetime: 'DateTimeField', time: 'TimeField', uuid: 'UUIDField', json: 'JSONField', binary: 'BinaryField' };

export function toDjango(measurements, rows) {
  const out = ['from django.db import models', ''];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`# skipped ${m.objType}: ${m.id}`, ''); return; }
    out.push(`class ${pascal(m.id)}(models.Model):`);
    const cols = fieldsOf(rows, m.id);
    if (cols.length === 0) out.push('    pass');
    cols.forEach((c) => {
      const args = [];
      let field;
      if (c.fk) {
        const ref = parseFk(c.fk);
        field = 'ForeignKey';
        args.push(`'${pascal(ref.table)}'`, 'on_delete=models.CASCADE');
      } else {
        field = DJ_T[baseType(c)] || 'CharField';
        if (field === 'CharField') args.push('max_length=255');
      }
      if (c.pk) args.push('primary_key=True');
      if (c.uq && !c.pk) args.push('unique=True');
      if (!c.nn && !c.pk) args.push('null=True', 'blank=True');
      if (c.def != null && c.def !== '' && !c.fk) args.push(`default=${pyDefault(c)}`);
      out.push(`    ${ident(c.key)} = models.${field}(${args.join(', ')})`);
    });
    out.push('');
  });
  return out.join('\n');
}
