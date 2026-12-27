/**
 * schemaAdvisor.js — local, AI-free schema review over the relational model.
 *
 * Pure heuristics (unit-tested) that surface common design issues a DBA would
 * flag, each with a concrete suggested SQL fix. Runs entirely client-side off
 * the introspected model — no round-trip, no API key.
 *
 * @typedef {Object} Finding
 * @property {'warning'|'info'} severity
 * @property {string} code
 * @property {string} table
 * @property {string} title
 * @property {string} detail
 * @property {string} [sql]   Suggested remediation (may be a comment-only hint).
 */

import { allTables, computeRelationships } from './relationalModel.js';

const seqEq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

export function analyzeRelationalSchema(model) {
  const findings = [];
  const baseTables = allTables(model).filter((t) => t.kind === 'table');
  const edges = computeRelationships(model);
  const referenced = new Set(edges.map((e) => e.toTable));
  const referencing = new Set(edges.map((e) => e.fromTable));
  const multi = model.schemas.length > 1;
  const qn = (t) => (multi ? `${t.schema}.${t.name}` : t.name);
  const byName = new Map(baseTables.map((t) => [t.name.toLowerCase(), t]));

  for (const t of baseTables) {
    // No primary key.
    if (!t.primaryKey || t.primaryKey.length === 0) {
      findings.push({ severity: 'warning', code: 'NO_PK', table: t.name,
        title: `Table “${t.name}” has no primary key`,
        detail: 'Tables without a primary key are hard to update or replicate and can accumulate duplicate rows.',
        sql: `-- Add a primary key to ${qn(t)} (pick the appropriate column(s)).` });
    }

    // Foreign key not covered by a leading index (or the PK prefix).
    for (const fk of t.foreignKeys) {
      const covered =
        (t.indexes || []).some((ix) => seqEq(ix.columns.slice(0, fk.columns.length), fk.columns)) ||
        seqEq((t.primaryKey || []).slice(0, fk.columns.length), fk.columns);
      if (!covered) {
        findings.push({ severity: 'warning', code: 'UNINDEXED_FK', table: t.name,
          title: `Foreign key ${fk.columns.join(', ')} on “${t.name}” is not indexed`,
          detail: 'Joins and ON DELETE/UPDATE cascades over an unindexed foreign key force full table scans.',
          sql: `CREATE INDEX idx_${t.name}_${fk.columns.join('_')} ON ${qn(t)} (${fk.columns.join(', ')});` });
      }
    }

    // Column that looks like a foreign key but isn't declared as one.
    for (const c of t.columns) {
      const m = /^(.*)_id$/i.exec(c.name);
      if (!m || c.isFk || c.isPk) continue;
      const base = m[1].toLowerCase();
      const target = byName.get(base) || byName.get(`${base}s`);
      if (target && target.name !== t.name) {
        const refPk = (target.primaryKey && target.primaryKey[0]) || 'id';
        findings.push({ severity: 'info', code: 'MISSING_FK', table: t.name,
          title: `“${t.name}.${c.name}” looks like a foreign key but none is defined`,
          detail: `A table “${target.name}” exists; a foreign key would enforce referential integrity.`,
          sql: `-- ALTER TABLE ${qn(t)} ADD CONSTRAINT fk_${t.name}_${c.name} FOREIGN KEY (${c.name}) REFERENCES ${qn(target)} (${refPk});` });
      }
    }
  }

  // Tables with no relationships at all.
  if (baseTables.length > 1) {
    for (const t of baseTables) {
      if (!referenced.has(t.name) && !referencing.has(t.name)) {
        findings.push({ severity: 'info', code: 'ORPHAN_TABLE', table: t.name,
          title: `Table “${t.name}” has no relationships`,
          detail: 'Nothing references it and it references nothing. Confirm this isolation is intentional.' });
      }
    }
  }

  const order = { warning: 0, info: 1 };
  findings.sort((a, b) => (order[a.severity] - order[b.severity]) || a.table.localeCompare(b.table) || a.code.localeCompare(b.code));
  return findings;
}

export function advisorSummary(findings) {
  return {
    total: findings.length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
    infos: findings.filter((f) => f.severity === 'info').length,
  };
}
