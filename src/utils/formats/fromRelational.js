// Adapter: live relational model  ->  the {measurements, rows} shape every
// exporter in this folder consumes.
//
// This is what lets a REAL database reach the 30+ code/format generators. The
// pre-existing "Copy as PLC model" path also produces this shape, but squashes
// real SQL types into PLC registers (varchar -> u16) because the PLC vocabulary
// is entirely numeric. Here the true type is carried through on `sqlType`, and
// baseType.js prefers it — so exports from a live database keep honest types.

import { isSystemSchema } from '../relationalModel.js';

const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#64748b'];

/** First FK whose column list contains `colName`, as "refTable(refCol)". */
function fkRefFor(table, colName) {
  for (const fk of table.foreignKeys || []) {
    const cols = fk.columns || [];
    const i = cols.indexOf(colName);
    if (i === -1) continue;
    const refCol = (fk.refColumns || [])[i] ?? (fk.refColumns || [])[0];
    return refCol ? `${fk.refTable}(${refCol})` : String(fk.refTable || '');
  }
  return '';
}

/**
 * @param {object} model  buildRelationalSchema() output
 * @param {object} [opts] { includeViews = true, includeSystem = false }
 * @returns {{ measurements: object[], rows: object[] }}
 */
export function relationalToModel(model, opts = {}) {
  const { includeViews = true, includeSystem = false } = opts;
  const schemas = (model?.schemas || []).filter((s) => includeSystem || !isSystemSchema(s.name));
  const multi = schemas.length > 1;

  const measurements = [];
  const rows = [];
  let n = 0;

  for (const schema of schemas) {
    const objects = [...(schema.tables || []), ...(includeViews ? (schema.views || []) : [])];
    for (const t of objects) {
      // Qualify only when more than one schema is in play, so single-schema
      // exports keep clean, unprefixed table names.
      const id = multi ? `${schema.name}.${t.name}` : t.name;
      const isView = t.kind === 'view' || t.kind === 'materialized_view';
      measurements.push({
        id,
        label: t.name,
        objType: isView ? 'view' : 'table',
        color: COLORS[n % COLORS.length],
        ...(t.comment ? { desc: t.comment } : {}),
        ...(isView && t.definition ? { viewSql: t.definition } : {}),
      });
      n += 1;

      for (const c of t.columns || []) {
        rows.push({
          sub: id,
          key: c.name,
          // The real type — baseType.js prefers this over the PLC ladder.
          sqlType: c.type || c.rawType || '',
          // PLC fields kept populated so anything reading them still works.
          dtype: c.type || c.rawType || '',
          itype: '',
          pk: !!c.isPk,
          nn: c.nullable === false,
          uq: !!c.isUnique,
          ai: !!(c.isAutoIncrement || c.isIdentity),
          def: c.default ?? '',
          fk: fkRefFor(t, c.name),
          chk: '',
          ...(c.comment ? { desc: c.comment } : {}),
        });
      }
    }
  }
  return { measurements, rows };
}
