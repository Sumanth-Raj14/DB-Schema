/**
 * references.js — find what points AT a table.
 *
 * Forward navigation already worked: click a foreign-key cell and land on the
 * parent row. The other direction is the one people actually spend their day
 * on — "who are this customer's orders?" — and it was not there. It needs the
 * reverse index: for a given table, every foreign key in the database that
 * references it.
 *
 * Pure: model in, references out.
 */

/** Every table in a relational model, flattened across schemas. */
function allTables(model) {
  if (Array.isArray(model?.tables)) return model.tables;
  return (model?.schemas || []).flatMap((s) => [...(s.tables || []), ...(s.views || [])]);
}

const eq = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

/**
 * Foreign keys pointing at `target`.
 *
 * @returns {Array<{table, schema, columns, refColumns, name, viaVirtual}>}
 *   `columns` are the CHILD columns; `refColumns` the parent columns they match.
 */
export function incomingReferences(model, targetName, targetSchema = null) {
  const out = [];
  for (const t of allTables(model)) {
    for (const fk of t.foreignKeys || []) {
      const refTable = fk.refTable || fk.referencedTable;
      if (!eq(refTable, targetName)) continue;
      // A schema-qualified FK must match the schema too, or two same-named
      // tables in different schemas both claim the reference.
      const refSchema = fk.refSchema || fk.referencedSchema;
      if (targetSchema && refSchema && !eq(refSchema, targetSchema)) continue;

      out.push({
        table: t.name,
        schema: t.schema ?? null,
        columns: fk.columns || (fk.column ? [fk.column] : []),
        refColumns: fk.refColumns || (fk.refColumn ? [fk.refColumn] : []),
        name: fk.name || `${t.name}_${(fk.columns || []).join('_')}`,
        viaVirtual: !!fk.virtual,
      });
    }
  }
  // Stable order so the menu does not reshuffle between renders.
  return out.sort((a, b) => (a.table === b.table
    ? a.columns.join().localeCompare(b.columns.join())
    : a.table.localeCompare(b.table)));
}

/**
 * Build the filter that shows the child rows for one parent row.
 *
 * Returns null when the reference cannot be followed — a composite key needs
 * every part, and the grid filter addresses one column, so a multi-column
 * reference is refused rather than half-applied.
 */
export function childFilterFor(ref, parentRow) {
  if (!ref || !parentRow) return null;
  const cols = ref.columns || [];
  const refCols = ref.refColumns || [];
  if (cols.length !== 1 || refCols.length !== 1) return null;

  const key = Object.keys(parentRow).find((k) => eq(k, refCols[0]));
  if (key === undefined) return null;
  const value = parentRow[key];
  // A NULL parent key matches nothing by definition; offering the link would
  // open an empty grid and look broken.
  if (value === null || value === undefined) return null;

  return { col: cols[0], value, schema: ref.schema };
}

/** A readable label for the menu entry. */
export function describeReference(ref) {
  const cols = (ref.columns || []).join(', ');
  return `${ref.table}.${cols}${ref.viaVirtual ? ' (virtual)' : ''}`;
}

/**
 * Group references by child table, so a table with three FKs to the same
 * parent appears once with three ways in rather than as three rows.
 */
export function groupByTable(refs) {
  const byTable = new Map();
  for (const r of refs || []) {
    const key = `${r.schema ?? ''}.${r.table}`;
    if (!byTable.has(key)) byTable.set(key, { table: r.table, schema: r.schema, refs: [] });
    byTable.get(key).refs.push(r);
  }
  return [...byTable.values()];
}
