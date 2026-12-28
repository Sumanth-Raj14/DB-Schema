/**
 * transferPlan.js — copy many tables to another database, creating them.
 *
 * Single-table transfer existed and needed the target to be there already, so
 * moving a schema meant creating forty tables by hand first and then running
 * forty transfers.
 *
 * Three things make the multi-table version more than a loop:
 *
 *   ORDER      A child inserted before its parent violates the foreign key.
 *              The tables have to be sorted so parents go first, and a cycle
 *              (two tables referencing each other) has no such order at all —
 *              which is reported, not silently mis-ordered.
 *   TYPES      The target may be a different engine; see typeMap.js.
 *   CONFLICTS  A target that already exists is the interesting case. Dropping
 *              it is never the default.
 *
 * Pure: a source model in, a plan out. Executing the plan is the caller's job.
 */
import { mapTable } from './typeMap.js';

/** A stable key for a table. */
export const tableKey = (schema, name) => `${String(schema ?? '').toLowerCase()}.${String(name ?? '').toLowerCase()}`;

/**
 * Order tables so that a table comes after everything it references.
 *
 * A cycle cannot be ordered. Rather than emit an order that will fail half way
 * through, the cyclic group is returned separately — the caller can still copy
 * them with constraints deferred, but it has to be a decision.
 */
export function dependencyOrder(tables) {
  const byKey = new Map((tables || []).map((t) => [tableKey(t.schema, t.name), t]));
  const deps = new Map();

  for (const t of tables || []) {
    const key = tableKey(t.schema, t.name);
    const set = new Set();
    for (const fk of t.foreignKeys || []) {
      const refTable = fk.refTable ?? fk.referencedTable;
      if (!refTable) continue;
      const refKey = tableKey(fk.refSchema ?? fk.referencedSchema ?? t.schema, refTable);
      // A self-reference orders fine — the rows go in one table either way.
      if (refKey === key) continue;
      // A reference to a table NOT being transferred is not our problem here;
      // it is reported separately so the user knows the constraint may fail.
      if (byKey.has(refKey)) set.add(refKey);
    }
    deps.set(key, set);
  }

  const order = [];
  const remaining = new Set(deps.keys());
  while (remaining.size) {
    const ready = [...remaining].filter((k) => ![...deps.get(k)].some((d) => remaining.has(d)));
    if (!ready.length) break;                       // everything left is in a cycle
    ready.sort();
    for (const k of ready) { order.push(byKey.get(k)); remaining.delete(k); }
  }

  return {
    order,
    cyclic: [...remaining].map((k) => byKey.get(k)),
    complete: remaining.size === 0,
  };
}

/** Foreign keys pointing at tables that are NOT part of this transfer. */
export function externalReferences(tables) {
  const inSet = new Set((tables || []).map((t) => tableKey(t.schema, t.name)));
  const out = [];
  for (const t of tables || []) {
    for (const fk of t.foreignKeys || []) {
      const refTable = fk.refTable ?? fk.referencedTable;
      if (!refTable) continue;
      const refKey = tableKey(fk.refSchema ?? fk.referencedSchema ?? t.schema, refTable);
      if (refKey === tableKey(t.schema, t.name)) continue;
      if (!inSet.has(refKey)) out.push({ table: t.name, column: (fk.columns || [])[0] ?? null, references: refTable });
    }
  }
  return out;
}

/** What to do when the target table is already there. */
export const ON_EXISTING = ['skip', 'append', 'replace', 'recreate'];

/**
 * Build the plan.
 *
 * @param {Array} tables            source tables (with columns and foreignKeys)
 * @param {object} opts
 *   sourceEngine   engine family of the source
 *   targetEngine   engine family of the destination
 *   targetSchema   schema to create into, or null
 *   existing       names already present at the target
 *   onExisting     'skip' | 'append' | 'replace' | 'recreate'
 *   includeData    copy rows as well as structure
 * @returns {{steps, order, cyclic, external, losses, warnings, summary}}
 */
export function planTransfer(tables, {
  sourceEngine,
  targetEngine = 'postgres',
  targetSchema = null,
  existing = [],
  onExisting = 'skip',
  includeData = true,
} = {}) {
  if (!ON_EXISTING.includes(onExisting)) throw new Error(`Unknown conflict handling "${onExisting}".`);

  // Two ways of saying what is already there. A bare name means "a table
  // called this exists at the target" and matches whatever schema the step
  // lands in — keying it to `targetSchema` (usually null) matched nothing, so
  // every existing table looked absent and the conflict setting never applied.
  const presentNames = new Set();
  const presentKeys = new Set();
  for (const e of existing || []) {
    if (typeof e === 'string') presentNames.add(e.toLowerCase());
    else if (e?.name) {
      if (e.schema) presentKeys.add(tableKey(e.schema, e.name));
      else presentNames.add(String(e.name).toLowerCase());
    }
  }
  const alreadyThere = (schema, name) => presentNames.has(String(name).toLowerCase())
    || presentKeys.has(tableKey(schema, name));

  const { order, cyclic, complete } = dependencyOrder(tables);
  const external = externalReferences(tables);
  const losses = [];
  const warnings = [];
  const steps = [];

  // Cyclic tables still get copied — they are simply appended after the ordered
  // ones, with the problem stated. Refusing outright would make the feature
  // useless on any schema with a mutual reference, which is common.
  for (const t of [...order, ...cyclic]) {
    const exists = alreadyThere(targetSchema ?? t.schema, t.name);
    const { table: converted, losses: tableLosses } = mapTable(t, targetEngine, sourceEngine);
    if (tableLosses.length) losses.push({ table: t.name, columns: tableLosses });

    if (exists && onExisting === 'skip') {
      steps.push({ table: t.name, schema: t.schema, action: 'skip', reason: 'a table with this name already exists at the target' });
      continue;
    }

    steps.push({
      table: t.name,
      schema: t.schema,
      targetSchema,
      action: exists ? onExisting : 'create',
      // `create` covers the recreate case too: the drop is a separate flag so
      // the caller can show it, rather than hiding a DROP inside "create".
      dropFirst: exists && onExisting === 'recreate',
      truncateFirst: exists && onExisting === 'replace',
      createTable: !exists || onExisting === 'recreate',
      copyData: includeData,
      definition: converted,
      inCycle: cyclic.includes(t),
    });
  }

  if (!complete) {
    warnings.push(
      `${cyclic.length} table${cyclic.length === 1 ? '' : 's'} reference each other in a cycle `
      + `(${cyclic.map((t) => t.name).join(', ')}), so there is no order that satisfies every foreign key. `
      + 'They are copied last; add the foreign keys afterwards, or copy with constraints disabled.',
    );
  }
  if (external.length) {
    warnings.push(
      `${external.length} foreign key${external.length === 1 ? '' : 's'} point at tables not included in this `
      + `transfer (${[...new Set(external.map((e) => e.references))].slice(0, 4).join(', ')}). `
      + 'Those constraints will fail unless the tables already exist at the target.',
    );
  }
  const unknown = losses.flatMap((l) => l.columns.filter((c) => c.unknown));
  if (unknown.length) {
    warnings.push(
      `${unknown.length} column${unknown.length === 1 ? ' has a type' : 's have types'} this converter does not `
      + 'recognise. They were copied verbatim and may not exist on the target.',
    );
  }

  return { steps, order, cyclic, external, losses, warnings, summary: describePlan(steps, losses) };
}

/** A sentence for the confirm step. */
export function describePlan(steps, losses = []) {
  const n = (a) => steps.filter((s) => s.action === a).length;
  const bits = [];
  if (n('create')) bits.push(`${n('create')} to create`);
  if (n('append')) bits.push(`${n('append')} to append to`);
  if (n('replace')) bits.push(`${n('replace')} to empty and refill`);
  if (n('recreate')) bits.push(`${n('recreate')} to drop and recreate`);
  if (n('skip')) bits.push(`${n('skip')} skipped`);
  const lossy = losses.length;
  if (lossy) bits.push(`${lossy} table${lossy === 1 ? '' : 's'} with a type that changes meaning`);
  return bits.length ? bits.join(', ') : 'nothing to transfer';
}

/**
 * The statements one step needs, in order.
 *
 * The foreign keys are deliberately NOT emitted here: they are added after
 * every table exists and every row is in, because a constraint created up
 * front rejects the rows a later table has not supplied yet.
 */
export function stepStatements(step, { createTableDDL, dropSql, truncateSql }) {
  const out = [];
  if (step.dropFirst && dropSql) out.push(dropSql(step));
  if (step.truncateFirst && truncateSql) out.push(truncateSql(step));
  if (step.createTable && createTableDDL) out.push(createTableDDL(step.definition));
  return out;
}
