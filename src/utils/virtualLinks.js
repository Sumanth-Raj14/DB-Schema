/**
 * virtualLinks.js — user-declared ("virtual") foreign keys, usable everywhere a
 * real one is.
 *
 * Plenty of schemas have no database-level foreign keys at all (an ORM that
 * declares relations in application code, a warehouse that drops constraints for
 * load speed). The relationships are still real in the data; the database just
 * does not know about them. server/routes/vfk.js lets the user record them, but
 * until now only the ERD read them, so following one in the data editor or
 * joining on one in the query builder still meant typing it out by hand.
 *
 * Everything here is pure: the shape it produces is the SAME normalized
 * foreign-key shape relationalModel.js builds, with a `virtual` tag added, so
 * existing consumers (computeRelationships, suggestJoins, FK cell navigation)
 * keep working without knowing the difference.
 */

import { CATALOG_BY_TYPE } from './engineCatalog.js';
import { quoteId } from './rowSql.js';

const s = (v) => String(v ?? '').trim();

/**
 * Server rows → link objects.
 *
 * Accepts the camelCase shape as well as the snake_case one the route returns,
 * which makes this idempotent: re-normalizing an already-normalized list is a
 * no-op instead of silently producing rows with every field blank.
 *
 * @param {Array} rows `[{ id, from_table, from_column, to_table, to_column }]`
 * @returns {Array} `[{ id, fromTable, fromColumn, toTable, toColumn }]`
 */
export function normalizeVfks(rows) {
  const out = [];
  for (const r of rows || []) {
    if (!r) continue;
    const link = {
      id: r.id ?? null,
      fromTable: s(r.from_table ?? r.fromTable),
      fromColumn: s(r.from_column ?? r.fromColumn),
      toTable: s(r.to_table ?? r.toTable),
      toColumn: s(r.to_column ?? r.toColumn),
    };
    // A half-filled row cannot name a relationship; keeping it would produce a
    // join or a navigation target with an empty identifier.
    if (link.fromTable && link.fromColumn && link.toTable && link.toColumn) out.push(link);
  }
  return out;
}

/** Identity of a relationship: which column points at which column. */
const edgeKey = (fromTable, fromColumn, toTable, toColumn) =>
  `${fromTable}\u0000${fromColumn}\u0000${toTable}\u0000${toColumn}`;

/** Every (column → refColumn) pair a normalized FK declares. */
function fkPairs(fromTable, fk) {
  const cols = fk.columns || [];
  const refs = fk.refColumns || [];
  const pairs = [];
  for (let i = 0; i < cols.length && i < refs.length; i += 1) {
    pairs.push(edgeKey(fromTable, cols[i], fk.refTable, refs[i]));
  }
  return pairs;
}

/**
 * Merge virtual links into a flat table model.
 *
 * @param {Array} model  flat tables (relationalModel shape: .name/.schema/.foreignKeys)
 * @param {Array} vfks   output of normalizeVfks
 * @param {Object} [opts]
 * @param {boolean} [opts.dropDangling=true] drop a link whose target table is not
 *   in `model`. On by default because the query builder would otherwise emit a
 *   JOIN against a table that is not there. The data editor passes false: it only
 *   ever holds the one open table, so it has no table universe to check against,
 *   and its host already reports "Table not found" when navigation misses.
 * @returns {Array} new tables; `foreignKeys` carries real entries (`virtual:false`)
 *   first, then virtual ones (`virtual:true`).
 */
export function mergeWithReal(model, vfks, { dropDangling = true } = {}) {
  const tables = (model || []).filter(Boolean);
  const byName = new Map();
  tables.forEach((t) => { if (!byName.has(t.name)) byName.set(t.name, t); });

  // Every relationship already declared by the database, by column identity.
  const taken = new Set();
  tables.forEach((t) => (t.foreignKeys || []).forEach((fk) => {
    fkPairs(t.name, fk).forEach((k) => taken.add(k));
  }));

  const extra = new Map(); // table name → virtual FK entries
  for (const v of vfks || []) {
    const from = byName.get(v.fromTable);
    if (!from) continue; // nothing to hang the link off
    const to = byName.get(v.toTable);
    if (!to && dropDangling) continue; // join against nothing
    const key = edgeKey(v.fromTable, v.fromColumn, v.toTable, v.toColumn);
    // A real constraint is enforced by the database; a virtual one is the user's
    // guess about the same two columns. When both exist, keep the real one — it
    // is the stronger claim, and showing two identical relationships would make
    // the ERD, the join suggestions and the FK arrow all duplicate themselves.
    // `taken` also absorbs duplicates within the virtual list itself.
    if (taken.has(key)) continue;
    taken.add(key);
    const list = extra.get(v.fromTable) || [];
    list.push({
      name: null,
      columns: [v.fromColumn],
      refSchema: to ? (to.schema ?? null) : null,
      refTable: v.toTable,
      refColumns: [v.toColumn],
      onDelete: null,
      onUpdate: null,
      virtual: true,
      vfkId: v.id ?? null,
    });
    extra.set(v.fromTable, list);
  }

  return tables.map((t) => ({
    ...t,
    foreignKeys: [
      ...(t.foreignKeys || []).map((fk) => ({ ...fk, virtual: false })),
      ...(extra.get(t.name) || []),
    ],
  }));
}

/**
 * Outgoing and incoming links for one table, one entry per column pair.
 *
 * @param {Object|string} table a merged table, or its name
 * @param {Array} merged output of mergeWithReal
 * @returns {{ outgoing: Array, incoming: Array }} links shaped
 *   `{ fromTable, fromColumn, fromSchema, toTable, toColumn, toSchema, virtual }`
 */
export function linksFor(table, merged) {
  const name = typeof table === 'string' ? table : table?.name;
  const outgoing = [];
  const incoming = [];
  if (!name) return { outgoing, incoming };

  const schemaOf = new Map();
  (merged || []).forEach((t) => { if (t && !schemaOf.has(t.name)) schemaOf.set(t.name, t.schema ?? null); });

  for (const t of merged || []) {
    if (!t) continue;
    for (const fk of t.foreignKeys || []) {
      const cols = fk.columns || [];
      const refs = fk.refColumns || [];
      for (let i = 0; i < cols.length && i < refs.length; i += 1) {
        const link = {
          fromTable: t.name,
          fromColumn: cols[i],
          fromSchema: t.schema ?? null,
          toTable: fk.refTable,
          toColumn: refs[i],
          // Prefer the FK's own refSchema: a cross-schema FK names a table the
          // bare-name lookup could resolve to the wrong namespace.
          toSchema: fk.refSchema ?? schemaOf.get(fk.refTable) ?? null,
          virtual: !!fk.virtual,
        };
        if (t.name === name) outgoing.push(link);
        if (fk.refTable === name && t.name !== name) incoming.push(link);
      }
    }
  }
  return { outgoing, incoming };
}

/**
 * The ON clause for a join on one link, quoted for the engine.
 *
 * `dialect` is a connection type (e.g. 'mariadb', 'redshift'); it is resolved
 * through CATALOG_BY_TYPE to a wire-protocol kind rather than matched by name,
 * because the quoting rule belongs to the protocol — every pg-wire engine quotes
 * like postgres no matter what the product is called.
 */
export function joinCondition(link, dialect) {
  if (!link) return '';
  const kind = CATALOG_BY_TYPE[String(dialect ?? '').toLowerCase()]?.kind || 'postgres';
  const q = (n) => quoteId(kind, n);
  return `${q(link.fromTable)}.${q(link.fromColumn)} = ${q(link.toTable)}.${q(link.toColumn)}`;
}
