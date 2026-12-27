// ─────────────────────────────────────────────────────────────
//  Backend model generators over the app's { measurements, rows } model.
//  Pure functions → unit-tested. TABLES only; views/routines are skipped
//  (emitted as a comment). Each: (measurements, rows, config) -> code string.
//  `config` is ignored.
//    toPydantic  — pydantic BaseModel
//    toJavaJPA   — JPA (jakarta.persistence) entities
//    toGoGORM    — Go GORM structs
// ─────────────────────────────────────────────────────────────

import { baseType } from './baseType.js';
// Base type per the shared contract, then each format maps base → its own name.


const ident = (s) => String(s ?? '').replace(/[^A-Za-z0-9_]/g, '_') || '_';

// A char-valid identifier can still be a language keyword ("class", "int") and
// be rejected as a bare declaration name. Suffix "_" in that case.
const PY_KW = new Set('False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield'.split(' '));
const JAVA_KW = new Set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null var'.split(' '));
const safe = (name, kw) => { const s = ident(name); return kw.has(s) ? s + '_' : s; };

// PascalCase a table/column name for class/type/field names.
function pascal(name) {
  const parts = String(name || '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const p = parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(p) ? p : 'T' + p; // identifiers can't start with a digit
}

// Escape for a Java/Go double-quoted string literal.
const dq = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
// Go struct tags live in a raw (backtick) literal that can't contain a backtick.
const goTag = (s) => dq(s).replace(/`/g, '');

const isTable = (m) => !m.objType || m.objType === 'table';
const fieldsOf = (rows, id) => (rows || []).filter((r) => r.sub === id && r.key);
const required = (c) => Boolean(c.nn || c.pk);

// ── Pydantic ─────────────────────────────────────────────────
const PY_T = { int: 'int', bigint: 'int', float: 'float', boolean: 'bool', decimal: 'Decimal', string: 'str', text: 'str', date: 'date', datetime: 'datetime', time: 'time', uuid: 'UUID', json: 'dict', binary: 'bytes' };

export function toPydantic(measurements, rows) {
  const out = ['from pydantic import BaseModel', 'from typing import Optional', ''];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`# skipped ${m.objType}: ${m.id}`, ''); return; }
    out.push(`class ${pascal(m.id)}(BaseModel):`);
    const cols = fieldsOf(rows, m.id);
    if (cols.length === 0) out.push('    pass');
    cols.forEach((c) => {
      const t = PY_T[baseType(c)] || 'str';
      const f = safe(c.key, PY_KW);
      out.push(required(c) ? `    ${f}: ${t}` : `    ${f}: Optional[${t}] = None`);
    });
    out.push('');
  });
  return out.join('\n');
}

// ── Java JPA (jakarta.persistence) ───────────────────────────
const JAVA_T = { int: 'Integer', bigint: 'Long', float: 'Double', boolean: 'Boolean', decimal: 'BigDecimal', string: 'String', text: 'String', date: 'LocalDate', datetime: 'Instant', time: 'LocalTime', uuid: 'UUID', json: 'String', binary: 'byte[]' };

export function toJavaJPA(measurements, rows) {
  const out = ['import jakarta.persistence.*;', ''];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`// skipped ${m.objType}: ${m.id}`, ''); return; }
    out.push('@Entity', `@Table(name = "${dq(m.id)}")`, `public class ${pascal(m.id)} {`);
    fieldsOf(rows, m.id).forEach((c) => {
      if (c.pk) out.push('    @Id');
      const col = [`name = "${dq(c.key)}"`];
      if (required(c)) col.push('nullable = false');
      if (c.uq && !c.pk) col.push('unique = true');
      out.push(`    @Column(${col.join(', ')})`);
      out.push(`    private ${JAVA_T[baseType(c)] || 'String'} ${safe(c.key, JAVA_KW)};`, '');
    });
    out.push('}', '');
  });
  return out.join('\n');
}

// ── Go GORM structs ──────────────────────────────────────────
const GO_T = { int: 'int', bigint: 'int64', float: 'float64', boolean: 'bool', decimal: 'float64', string: 'string', text: 'string', date: 'time.Time', datetime: 'time.Time', time: 'time.Time', uuid: 'string', json: 'json.RawMessage', binary: '[]byte' };

export function toGoGORM(measurements, rows) {
  const out = ['package models', ''];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`// skipped ${m.objType}: ${m.id}`, ''); return; }
    out.push(`type ${pascal(m.id)} struct {`);
    fieldsOf(rows, m.id).forEach((c) => {
      let t = GO_T[baseType(c)] || 'string';
      if (!required(c)) t = '*' + t; // pointer = nullable
      const g = [`column:${goTag(c.key)}`];
      if (c.pk) g.push('primaryKey');
      if (c.nn) g.push('not null');
      if (c.uq && !c.pk) g.push('unique');
      out.push(`\t${pascal(c.key)} ${t} \`gorm:"${g.join(';')}" json:"${goTag(c.key)}"\``);
    });
    out.push('}', '');
  });
  return out.join('\n');
}
