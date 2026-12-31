// ─────────────────────────────────────────────────────────────
//  Drift detection: normalize a live-DB introspection result into
//  the app's { measurements, rows } snapshot shape so it can be fed
//  to diffSchemas() against the working model.
//
//  The introspection result is what server/drivers.js `introspect*`
//  returns: { success, tables: [{ name, type, columns:[{name,type,
//  nullable,default,isPk,isFk,fkRef}], primaryKey, foreignKeys }] }.
// ─────────────────────────────────────────────────────────────

// Map a live SQL type string to the model's (dtype, itype). Mirrors the import
// mapping in DatabaseBrowser.jsx so a round-trip (export → introspect → diff) is stable.
export function mapSqlType(sqlType) {
  const t = String(sqlType || '').toLowerCase();
  if (t.includes('float') || t.includes('double') || t.includes('real') || t.includes('decimal') || t.includes('numeric'))
    return { dtype: 'f32', itype: 'float' };
  if (t.includes('bool') || t === 'bit' || t.startsWith('bit('))
    return { dtype: 'bit0', itype: 'integer' };
  if (t.includes('int')) // int, integer, bigint, smallint, tinyint
    return { dtype: t.includes('smallint') || t.includes('tinyint') ? 'i16' : 'i32', itype: 'integer' };
  // char/text/varchar/date/time/json/etc. — represented as u16/integer in this model.
  return { dtype: 'u16', itype: 'integer' };
}

// PostgreSQL names an array or a user type by its underlying type, and numeric keeps its precision.
// Returns null when the column needs no PostgreSQL-specific name.
function pgColumnType(c) {
  if (c.type === 'ARRAY' && /^_/.test(c.rawType || '')) return `${c.rawType.slice(1)}[]`;
  if (c.type === 'USER-DEFINED') return c.rawType || null;
  if (c.type === 'numeric' && c.precision != null) return c.scale != null ? `numeric(${c.precision},${c.scale})` : `numeric(${c.precision})`;
  return null;
}

// Convert one introspected table's columns into model `rows`.
function columnsToRows(tableName, columns, dialect) {
  return (columns || []).map((c) => {
    const { dtype, itype } = mapSqlType(c.type);
    const fkRef = c.fkRef || null;
    return {
      sub: tableName,
      key: c.name,
      dtype,
      itype,
      w: '1W',
      pk: !!c.isPk,
      nn: c.nullable === false,
      uq: false, // introspection doesn't surface non-PK uniques uniformly; left false
      ai: false,
      fk: fkRef ? `${fkRef.table}.${fkRef.column}` : '',
      chk: '',
      def: c.default != null ? String(c.default) : '',
      tag: false,
      reg: '?',
      off: '',
      desc: `${c.type}${c.maxLength ? `(${c.maxLength})` : ''}`,
      // What the model has no field for, and MySQL drops from a column restated without it.
      live: {
        // The SQL dialect this was read from: its type and default are only valid for that dialect.
        dialect: dialect || null,
        // The real type: `dtype` above is one of a few, and a column must not be rewritten as that.
        type: (dialect === 'postgresql' && pgColumnType(c)) || (c.maxLength > 0 && /char|binary/i.test(c.type) && !/\(/.test(c.type) ? `${c.type}(${c.maxLength})` : c.type),
        collation: c.collation, comment: c.comment, isAutoIncrement: c.isAutoIncrement, generated: c.generated,
        identity: !!c.isIdentity,
      },
    };
  });
}

// Build a { measurements, rows } snapshot from an introspection API result.
export function normalizeIntrospection(apiResult, dialect = null) {
  const tables = (apiResult && apiResult.tables) || [];
  const SWATCHES = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#06b6d4', '#ec4899', '#64748b'];
  const measurements = [];
  let rows = [];
  tables.forEach((t, i) => {
    // Introspection reports `type` as 'VIEW' / 'BASE TABLE' / 'TABLE'. Tag views so
    // they round-trip as view objects (export emits CREATE VIEW, diff treats them as views).
    const isViewObj = /view/i.test(t.type || '');
    measurements.push({
      id: t.name,
      label: t.name.charAt(0).toUpperCase() + t.name.slice(1),
      color: SWATCHES[i % SWATCHES.length],
      regStart: '?',
      regEnd: '?',
      objType: isViewObj ? 'view' : 'table',
    });
    rows = rows.concat(columnsToRows(t.name, t.columns, dialect));
  });

  // Routines (procedures/functions/triggers) become definition objects carrying their
  // source in viewSql — the same shape the export/diff/diagram already handle.
  const routines = (apiResult && apiResult.routines) || [];
  routines.forEach((r, i) => {
    const objType = /trig/i.test(r.type) ? 'trigger' : /func/i.test(r.type) ? 'function' : 'procedure';
    measurements.push({
      id: r.name,
      label: r.name.charAt(0).toUpperCase() + r.name.slice(1),
      color: SWATCHES[(tables.length + i) % SWATCHES.length],
      regStart: '?', regEnd: '?',
      objType,
      viewSql: r.definition || '',
    });
  });

  return { measurements, rows, config: {} };
}

// Compare two live databases (A vs B). Normalizes both introspection results and
// diffs them: the returned change-set describes what would transform A into B.
// `diffSchemas` is injected to avoid an import cycle (same pattern as computeDrift).
export function compareIntrospections(diffSchemas, introA, introB, dialectA = null, dialectB = null) {
  const base = normalizeIntrospection(introA, dialectA);   // A
  const target = normalizeIntrospection(introB, dialectB); // B
  const diff = diffSchemas(base, target);
  return { identical: diff.identical, diff, base, target };
}

// Compute drift between the working model and a live DB.
//   diffSchemas(live, model) describes the change-set that would transform the
//   LIVE database INTO the model — i.e. the reconciliation migration.
// `diffSchemas` is injected to keep this module free of a hard import cycle and
// trivially unit-testable.
export function computeDrift(diffSchemas, model, introspectionResult, dialect = null) {
  const live = normalizeIntrospection(introspectionResult, dialect);
  const target = { measurements: model.measurements || [], rows: model.rows || [] };
  const diff = diffSchemas(live, target);
  return {
    inSync: diff.identical,
    diff, // { addedTables, removedTables, changedTables, totalChanges, warnings, identical }
    live, // normalized live snapshot (for display)
  };
}
