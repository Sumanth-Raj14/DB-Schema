// ─────────────────────────────────────────────────────────────
//  Node ORM / migration generators over the app's { measurements, rows } model.
//  Pure functions → unit-tested. TABLES only; views/routines are skipped
//  (emitted as a comment). Each: (measurements, rows, config) -> code string.
//  `config` is ignored.
//    toSequelize     — Sequelize (Node) models
//    toTypeORM       — TypeORM (TS) entities
//    toKnexMigration — Knex (Node) migration (up/down)
// ─────────────────────────────────────────────────────────────

import { baseType } from './baseType.js';
// Base type per the shared contract, then each format maps base → its own name.


const ident = (s) => String(s ?? '').replace(/[^A-Za-z0-9_]/g, '_') || '_';

// Escape for a JS/TS single-quoted string literal (names may contain a quote,
// backslash, or line terminator — all illegal raw inside a '...' literal).
const sq = (s) =>
  String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');

// PascalCase a table name for class/model names.
function pascal(name) {
  const parts = String(name || '').split(/[^A-Za-z0-9]+/).filter(Boolean);
  const p = parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
  return /^[A-Za-z]/.test(p) ? p : 'T' + p; // identifiers can't start with a digit
}

const isTable = (m) => !m.objType || m.objType === 'table';
const fieldsOf = (rows, id) => (rows || []).filter((r) => r.sub === id && r.key);
const required = (c) => Boolean(c.nn || c.pk);

// ── Sequelize models ─────────────────────────────────────────
const SEQ_T = { int: 'INTEGER', bigint: 'BIGINT', float: 'DOUBLE', boolean: 'BOOLEAN', decimal: 'DECIMAL', string: 'STRING', text: 'TEXT', date: 'DATEONLY', datetime: 'DATE', time: 'TIME', uuid: 'UUID', json: 'JSONB', binary: 'BLOB' };

export function toSequelize(measurements, rows) {
  const out = ["const { DataTypes } = require('sequelize');", ''];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`// skipped ${m.objType}: ${m.id}`, ''); return; }
    out.push(`const ${pascal(m.id)} = sequelize.define('${sq(m.id)}', {`);
    fieldsOf(rows, m.id).forEach((c) => {
      const parts = [`type: DataTypes.${SEQ_T[baseType(c)] || 'STRING'}`];
      if (c.pk) parts.push('primaryKey: true');
      parts.push(`allowNull: ${required(c) ? 'false' : 'true'}`);
      if (c.uq && !c.pk) parts.push('unique: true');
      out.push(`  ${ident(c.key)}: { ${parts.join(', ')} },`);
    });
    out.push('});', '');
  });
  return out.join('\n');
}

// ── TypeORM entities ─────────────────────────────────────────
const TS_T = { int: 'number', bigint: 'number', float: 'number', boolean: 'boolean', decimal: 'number', string: 'string', text: 'string', date: 'Date', datetime: 'Date', time: 'string', uuid: 'string', json: 'unknown', binary: 'Buffer' };
const TORM_COL = { int: 'int', bigint: 'bigint', float: 'double precision', boolean: 'boolean', decimal: 'decimal', string: 'varchar', text: 'text', date: 'date', datetime: 'timestamp', time: 'time', uuid: 'uuid', json: 'jsonb', binary: 'bytea' };

export function toTypeORM(measurements, rows) {
  const out = ["import { Entity, Column, PrimaryColumn } from 'typeorm';", ''];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { out.push(`// skipped ${m.objType}: ${m.id}`, ''); return; }
    out.push(`@Entity('${sq(m.id)}')`, `export class ${pascal(m.id)} {`);
    fieldsOf(rows, m.id).forEach((c) => {
      const colType = TORM_COL[baseType(c)] || 'text';
      const tsType = TS_T[baseType(c)] || 'string';
      if (c.pk) out.push('  @PrimaryColumn()');
      else out.push(`  @Column({ type: '${colType}', nullable: ${c.nn ? 'false' : 'true'} })`);
      out.push(`  ${ident(c.key)}: ${tsType};`, '');
    });
    out.push('}', '');
  });
  return out.join('\n');
}

// ── Knex migration ───────────────────────────────────────────
const KNEX_T = { int: 'integer', bigint: 'bigInteger', float: 'double', boolean: 'boolean', decimal: 'decimal', string: 'string', text: 'text', date: 'date', datetime: 'timestamp', time: 'time', uuid: 'uuid', json: 'jsonb', binary: 'binary' };

export function toKnexMigration(measurements, rows) {
  const ms = measurements || [];
  const tables = ms.filter(isTable);
  const lines = [];
  ms.filter((m) => !isTable(m)).forEach((m) => lines.push(`// skipped ${m.objType}: ${m.id}`));
  if (lines.length) lines.push('');

  lines.push('exports.up = function (knex) {');
  if (tables.length === 0) {
    lines.push('  return knex.schema;');
  } else {
    lines.push('  return knex.schema');
    tables.forEach((m, i) => {
      lines.push(`    .createTable('${sq(m.id)}', (t) => {`);
      fieldsOf(rows, m.id).forEach((c) => {
        const chain = [`t.${KNEX_T[baseType(c)] || 'text'}('${sq(c.key)}')`];
        if (c.pk) chain.push('.primary()');
        if (c.nn) chain.push('.notNullable()');
        if (c.uq && !c.pk) chain.push('.unique()');
        lines.push(`      ${chain.join('')};`);
      });
      lines.push(`    })${i === tables.length - 1 ? ';' : ''}`);
    });
  }
  lines.push('};', '');

  lines.push('exports.down = function (knex) {');
  if (tables.length === 0) {
    lines.push('  return knex.schema;');
  } else {
    lines.push('  return knex.schema');
    // Drop in reverse creation order so FK-referenced tables go last.
    [...tables].reverse().forEach((m, i, arr) => {
      lines.push(`    .dropTableIfExists('${sq(m.id)}')${i === arr.length - 1 ? ';' : ''}`);
    });
  }
  lines.push('};', '');

  return lines.join('\n');
}
