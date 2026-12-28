/**
 * seedPlan.js — populate a WHOLE schema with plausible, valid data.
 *
 * Filling one table is easy. Filling a schema is not, because of foreign keys:
 * a row in `orders` needs a `customer_id` that actually exists in `customers`,
 * and inserting the child before the parent — or with a made-up key — fails the
 * constraint. Every real generator gets this wrong the first time.
 *
 * So this does two things a per-table generator cannot:
 *
 *   ORDER    tables are filled parents-first, from the same dependency sort the
 *            transfer uses. A cycle has no such order and is reported.
 *   WIRE     a foreign-key column is NOT generated. Its values are DRAWN from
 *            the keys the parent actually produced, so every reference is
 *            satisfied by construction. A nullable FK can also be left null a
 *            fraction of the time, which is what real data looks like.
 *
 * Pure and seeded: a model and per-table counts in, a set of rows out, with an
 * injected RNG so a run is reproducible and the tests are not flaky. Turning
 * rows into INSERTs is the caller's job.
 */
import { dependencyOrder, tableKey } from './transferPlan.js';

/**
 * Plan a population.
 *
 * @param {Array} tables   the model (columns, primaryKey, foreignKeys)
 * @param {object} opts
 *   counts        {tableName: n} or a single number for all
 *   rng           () => [0,1)   injected for reproducibility
 *   cellFor       (column, ctx) => value   how a non-FK cell is generated
 *   nullFkPct     fraction of nullable FK columns left null (0..1)
 * @returns {{order, cyclic, tables: {name -> {columns, rows}}, warnings}}
 */
export function planSeed(tables, {
  counts = 10, rng = Math.random, cellFor = defaultCell, nullFkPct = 0.1,
} = {}) {
  const { order, cyclic, complete } = dependencyOrder(tables);
  const countOf = (name) => (typeof counts === 'number' ? counts : (counts[name] ?? 0));

  // Every table's generated primary-key values, so a child can draw from them.
  const pkPool = new Map();     // tableKey -> [ {col: value, ...}, ... ]
  const out = {};
  const warnings = [];

  // Cyclic tables are filled after the ordered ones. A self-referencing table
  // (employee.manager_id → employee) is orderable and handled inline; a true
  // cycle between two tables cannot have every FK satisfied on insert, so its
  // cross-cycle FKs are nulled where they can be and flagged where they cannot.
  for (const t of [...order, ...cyclic]) {
    const n = countOf(t.name);
    const key = tableKey(t.schema, t.name);
    const cols = t.columns || [];
    const colByName = new Map(cols.map((c) => [c.name.toLowerCase(), c]));
    // Which columns are spoken for by a foreign key — those are drawn, not
    // generated. A COMPOSITE key owns several columns and must fill them all
    // from the SAME parent row, so FKs are resolved as a unit, not per column.
    const fks = normaliseForeignKeys(t);
    const fkCols = new Set(fks.flatMap((fk) => fk.columns.map((c) => c.toLowerCase())));
    const rows = [];

    for (let i = 0; i < n; i += 1) {
      const row = {};
      // Non-FK columns first.
      for (const c of cols) {
        if (fkCols.has(c.name.toLowerCase())) continue;
        row[c.name] = cellFor(c, { table: t, index: i, rng });
      }
      // Then each foreign key as a whole, from one chosen parent row.
      for (const fk of fks) {
        const nullable = fk.columns.some((cn) => isNullable(colByName.get(cn.toLowerCase())));
        const values = drawForeignKey(fk, { pkPool, rng, nullFkPct, selfRows: rows, self: key, nullable });
        fk.columns.forEach((cn, k) => { row[cn] = values ? values[k] : null; });
      }
      rows.push(row);
    }

    out[t.name] = { schema: t.schema, columns: cols.map((c) => c.name), rows };

    // Record this table's primary keys for any child that references it.
    const pk = t.primaryKey && t.primaryKey.length ? t.primaryKey : inferKey(t);
    if (pk.length) {
      pkPool.set(key, rows.map((r) => Object.fromEntries(pk.map((p) => [p, r[p]]))));
    }
  }

  if (!complete) {
    const unresolved = cyclic.filter((t) => (t.foreignKeys || []).some((fk) => {
      const ref = tableKey(fk.refSchema ?? fk.referencedSchema ?? t.schema, fk.refTable ?? fk.referencedTable);
      return ref !== tableKey(t.schema, t.name) && cyclic.some((c) => tableKey(c.schema, c.name) === ref);
    }));
    if (unresolved.length) {
      warnings.push(
        `${unresolved.map((t) => t.name).join(', ')} reference each other in a cycle. `
        + 'Their cross-references are left null where the column allows it; a non-nullable one '
        + 'cannot be satisfied by a single-pass insert and will need a second UPDATE pass.',
      );
    }
  }

  return { order: order.map((t) => t.name), cyclic: cyclic.map((t) => t.name), tables: out, warnings };
}

/** Whether a column allows null, tolerating the several shapes introspection uses. */
function isNullable(column) {
  return !!column && (column.nullable === true || column.nullable === 'YES' || column.isNullable === true);
}

/** A table's foreign keys, each normalised to child columns + referenced columns. */
function normaliseForeignKeys(table) {
  return (table.foreignKeys || []).map((fk) => {
    const columns = fk.columns || (fk.column ? [fk.column] : []);
    const refColumns = fk.refColumns || fk.referencedColumns || (fk.refColumn ? [fk.refColumn] : []);
    return {
      columns,
      refColumns,
      refKey: tableKey(fk.refSchema ?? fk.referencedSchema ?? table.schema, fk.refTable ?? fk.referencedTable),
    };
  }).filter((fk) => fk.columns.length);
}

/**
 * Values for a whole foreign key: one parent row, one value per child column.
 *
 * Resolved as a UNIT so a composite key's columns all come from the SAME parent
 * row — drawing each column independently would produce a pair like (pa, pb)
 * where each half exists in some parent but the pair matches none.
 *
 * @returns {Array|null}  a value per fk.columns entry, or null (whole FK null).
 */
function drawForeignKey(fk, {
  pkPool, rng, nullFkPct, selfRows, self, nullable,
}) {
  // A self-reference draws from the rows generated so far in THIS table, so an
  // employee's manager is an earlier employee — never a forward reference.
  const pool = fk.refKey === self ? selfRows : pkPool.get(fk.refKey);
  if (!pool || !pool.length) return null;      // empty/absent parent → null

  // A nullable FK is null a fraction of the time; a required one never is.
  if (nullable && rng() < nullFkPct) return null;

  const parent = pool[Math.floor(rng() * pool.length)];
  const parentKeys = Object.keys(parent);
  return fk.columns.map((_, i) => {
    const refCol = fk.refColumns[i];
    if (refCol && parent[refCol] !== undefined) return parent[refCol];
    // Parent key under a different name: line up by position.
    return parent[parentKeys[i]] ?? parent[parentKeys[0]] ?? null;
  });
}

/** A primary key, or a best guess when the table did not declare one. */
function inferKey(table) {
  const cols = table.columns || [];
  const id = cols.find((c) => /^id$/i.test(c.name)) || cols.find((c) => /_id$/i.test(c.name));
  return id ? [id.name] : [];
}

/**
 * The fallback cell generator: enough to stand in when the caller passes none,
 * so the module is usable on its own. The real UI passes a richer one.
 */
export function defaultCell(column, { index = 0, rng = Math.random } = {}) {
  const type = String(column.type || '').toLowerCase().replace(/\(\s*'.*/s, '');   // not the labels of an enum('…')
  const name = String(column.name || '').toLowerCase();
  if (/int|serial|number/.test(type)) {
    // A primary-key-ish integer is sequential and unique; anything else random.
    return /^id$|_id$/.test(name) ? index + 1 : Math.floor(rng() * 1000);
  }
  if (/bool/.test(type)) return rng() < 0.5;
  if (/date|time/.test(type)) return new Date(Date.UTC(2020, 0, 1 + Math.floor(rng() * 1500))).toISOString();
  if (/float|double|real|numeric|decimal/.test(type)) return Math.round(rng() * 10000) / 100;
  return `${column.name}_${index + 1}`;
}

/** How many rows a plan will produce in total. */
export function totalRows(plan) {
  return Object.values(plan.tables || {}).reduce((n, t) => n + t.rows.length, 0);
}
