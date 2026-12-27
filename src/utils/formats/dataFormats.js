// ─────────────────────────────────────────────────────────────
//  Data-interchange schema generators over the app's { measurements, rows } model.
//  Pure functions → unit-tested.
//    toAvro         → valid JSON array of Avro record schemas (tables only)
//    toProtobuf     → proto3 messages (tables only; views emitted as a comment)
//    toMarkdownDict → Markdown data dictionary (lists views with a note)
//  each: (measurements, rows, config) -> string. `config` is ignored.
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

// PascalCase a table name for record/message type names.
function pascal(name) {
  const parts = String(name || '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const p = parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(p) ? p : 'T' + p; // identifiers can't start with a digit
}

// Field/column identifier valid for Avro & proto (must start with letter/underscore).
function fieldName(s) {
  const n = String(s || '').replace(/[^A-Za-z0-9_]/g, '_');
  return /^[A-Za-z_]/.test(n) ? n : '_' + n;
}

const isTable = (m) => !m.objType || m.objType === 'table';
const fieldsOf = (rows, id) => (rows || []).filter((r) => r.sub === id && r.key);

// ── Apache Avro ──────────────────────────────────────────────
// Return VALID JSON (JSON.parse-able). Views/routines are skipped silently so
// the output stays a pure array of record schemas.
const AVRO_T = { int: 'int', bigint: 'long', float: 'double', boolean: 'boolean', decimal: 'double', string: 'string', text: 'string', date: 'string', datetime: 'string', time: 'string', uuid: 'string', json: 'string', binary: 'bytes' };

export function toAvro(measurements, rows) {
  const records = [];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) return;
    records.push({
      type: 'record',
      name: pascal(m.id),
      fields: fieldsOf(rows, m.id).map((c) => {
        const t = AVRO_T[baseType(c)] || 'string';
        return c.nn
          ? { name: fieldName(c.key), type: t }
          : { name: fieldName(c.key), type: ['null', t], default: null };
      }),
    });
  });
  return JSON.stringify(records, null, 2);
}

// ── Protocol Buffers (proto3) ────────────────────────────────
const PROTO_T = { int: 'int32', bigint: 'int64', float: 'double', boolean: 'bool', decimal: 'double', string: 'string', text: 'string', date: 'string', datetime: 'string', time: 'string', uuid: 'string', json: 'string', binary: 'bytes' };

export function toProtobuf(measurements, rows) {
  const out = ['syntax = "proto3";', ''];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`// skipped ${m.objType}: ${m.id}`, ''); return; }
    out.push(`message ${pascal(m.id)} {`);
    fieldsOf(rows, m.id).forEach((c, i) => {
      out.push(`  ${PROTO_T[baseType(c)] || 'string'} ${fieldName(c.key)} = ${i + 1};`);
    });
    out.push('}', '');
  });
  return out.join('\n');
}

// ── Markdown data dictionary ─────────────────────────────────
const esc = (s) => String(s == null ? '' : s).replace(/\|/g, '\\|');

export function toMarkdownDict(measurements, rows) {
  const out = [];
  (measurements || []).forEach((m) => {
    out.push(`## ${esc(m.id)}`, '');
    if (!isTable(m)) {
      out.push(`_${m.objType || 'view'} — not a table_`, '');
      return;
    }
    out.push('| Column | Type | PK | Not Null | Unique | FK |');
    out.push('| --- | --- | --- | --- | --- | --- |');
    fieldsOf(rows, m.id).forEach((c) => {
      let fk = '';
      if (c.fk) { const r = parseFk(c.fk); fk = `${r.table}(${r.column})`; }
      out.push(
        `| ${esc(c.key)} | ${esc(baseType(c))} | ${c.pk ? 'Yes' : ''} | ` +
        `${c.nn ? 'Yes' : ''} | ${c.uq ? 'Yes' : ''} | ${esc(fk)} |`,
      );
    });
    out.push('');
  });
  return out.join('\n');
}
