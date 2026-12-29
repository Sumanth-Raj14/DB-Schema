// ─────────────────────────────────────────────────────────────
//  Text-based ERD exports: Mermaid `erDiagram` and PlantUML.
//  Pure over the app's { measurements, rows } model. config is
//  irrelevant to these formats and ignored.
//
//  Contract (see task INPUT MODEL CONTRACT):
//   - measurement is a TABLE when objType is 'table' or undefined;
//     views/routines are skipped (emitted as a comment).
//   - a column's FK ref `r.fk` is "otherTable(col)" or "otherTable".
// ─────────────────────────────────────────────────────────────

import { baseType } from './baseType.js';
const ident = (s) => String(s || '').replace(/[^a-zA-Z0-9_]/g, '_');
// PlantUML quoted display labels break on a raw `"`; neutralize to keep valid syntax.
const qname = (s) => String(s == null ? '' : s).replace(/"/g, "'");

const isTable = (m) => !m.objType || m.objType === 'table';

const columnsOf = (rows, id) => (rows || []).filter((r) => r.sub === id && r.key);

// (dtype, itype) → short base type label. Consistent across formats.


// "otherTable(col)" | "otherTable" → { refTable, refColumn }, refColumn defaults 'id'.
function parseFk(fk) {
  const s = String(fk).trim();
  const m = s.match(/^([^(]+)\(([^)]*)\)/) || s.match(/^([^.]+)\.(.+)$/);
  if (m) return { refTable: m[1].trim(), refColumn: m[2].trim() || 'id' };
  return { refTable: s, refColumn: 'id' };
}

// ── Mermaid ERD ──────────────────────────────────────────────
export function toMermaidERD(measurements, rows, config) {
  void config;
  const lines = ['erDiagram'];
  const rels = [];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { lines.push(`  %% skipped ${m.objType}: ${ident(m.id)}`); return; }
    const cols = columnsOf(rows, m.id);
    lines.push(`  ${ident(m.id)} {`);
    cols.forEach((c) => {
      const keys = [];
      if (c.pk) keys.push('PK');
      if (c.fk) keys.push('FK');
      lines.push(`    ${baseType(c)} ${ident(c.key)}${keys.length ? ' ' + keys.join(', ') : ''}`);
      if (c.fk) {
        const { refTable } = parseFk(c.fk);
        rels.push(`  ${ident(refTable)} ||--o{ ${ident(m.id)} : "${ident(c.key)}"`);
      }
    });
    lines.push('  }');
  });
  return lines.concat(rels).join('\n') + '\n';
}

// ── PlantUML ER diagram ──────────────────────────────────────
export function toPlantUML(measurements, rows, config) {
  void config;
  const lines = ['@startuml'];
  const rels = [];
  (measurements || []).forEach((m) => {
    if (!isTable(m)) { lines.push(`' skipped ${m.objType}: ${ident(m.id)}`); return; }
    const cols = columnsOf(rows, m.id);
    const pkCols = cols.filter((c) => c.pk);
    const others = cols.filter((c) => !c.pk);
    lines.push(`entity "${qname(m.id)}" as ${ident(m.id)} {`);
    pkCols.forEach((c) => lines.push(`  * ${ident(c.key)} : ${baseType(c)}`));
    if (pkCols.length && others.length) lines.push('  --');
    others.forEach((c) => lines.push(`  ${ident(c.key)} : ${baseType(c)}${c.fk ? ' <<FK>>' : ''}`));
    lines.push('}');
    cols.forEach((c) => {
      if (!c.fk) return;
      const { refTable } = parseFk(c.fk);
      rels.push(`${ident(refTable)} ||--o{ ${ident(m.id)}`);
    });
  });
  return lines.concat(rels, ['@enduml']).join('\n') + '\n';
}
