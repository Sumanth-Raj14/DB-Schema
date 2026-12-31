/**
 * dependencies.js — what depends on this object, and what it depends on.
 *
 * Dropping a view that three other views are built on is a five-second mistake
 * and a long afternoon. Nothing here could answer "what breaks if I drop this",
 * so the object editor's DROP button was a guess.
 *
 * Two directions, and they are not symmetric in usefulness:
 *
 *   dependents    what breaks if I drop this      ← the question people ask
 *   dependencies  what this is built on           ← the question people ask second
 *
 * The transitive part is what makes it worth writing rather than eyeballing:
 * a view depends on a view depends on a table, and dropping the table breaks
 * both. The graph can also contain cycles (a function calling a function that
 * calls back), so every traversal is bounded.
 *
 * Pure graph functions here; the SQL is per-engine and parameterised.
 */

/**
 * The query listing dependency EDGES: (dependent) depends on (referenced).
 *
 * Returns one statement plus the parameter list. Object names are bound as
 * VALUES, not interpolated — a catalogue query is still a query.
 */
export function dependencySql(kind) {
  switch (kind) {
    case 'postgres':
      // pg_depend on its own is unreadable: a view's dependency on a table is
      // recorded against the view's REWRITE RULE, not the view, so the join
      // through pg_rewrite is what turns it into something a person recognises.
      // DISTINCT because a view referencing three columns of a table produces
      // three identical rows at object granularity.
      return {
        sql: `SELECT DISTINCT
                     dn.nspname  AS dep_schema,
                     dc.relname  AS dep_name,
                     CASE dc.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'matview'
                                     WHEN 'r' THEN 'table' WHEN 'f' THEN 'foreign table'
                                     ELSE dc.relkind::text END AS dep_type,
                     rn.nspname  AS ref_schema,
                     rc.relname  AS ref_name,
                     CASE rc.relkind WHEN 'v' THEN 'view' WHEN 'm' THEN 'matview'
                                     WHEN 'r' THEN 'table' WHEN 'f' THEN 'foreign table'
                                     ELSE rc.relkind::text END AS ref_type
                FROM pg_depend d
                JOIN pg_rewrite r  ON r.oid = d.objid
                JOIN pg_class   dc ON dc.oid = r.ev_class
                JOIN pg_namespace dn ON dn.oid = dc.relnamespace
                JOIN pg_class   rc ON rc.oid = d.refobjid
                JOIN pg_namespace rn ON rn.oid = rc.relnamespace
               WHERE d.classid = 'pg_rewrite'::regclass
                 AND d.refclassid = 'pg_class'::regclass
                 AND dc.oid <> rc.oid
                 AND dn.nspname NOT IN ('pg_catalog','information_schema')
                 AND rn.nspname NOT IN ('pg_catalog','information_schema')`,
        params: [],
      };
    case 'mssql':
      // sys.sql_expression_dependencies is the supported view and covers
      // procedures, functions and triggers as well as views.
      return {
        sql: `SELECT OBJECT_SCHEMA_NAME(d.referencing_id) AS dep_schema,
                     OBJECT_NAME(d.referencing_id)        AS dep_name,
                     o.type_desc                          AS dep_type,
                     ISNULL(d.referenced_schema_name, SCHEMA_NAME()) AS ref_schema,
                     d.referenced_entity_name             AS ref_name,
                     ro.type_desc                         AS ref_type
                FROM sys.sql_expression_dependencies d
                JOIN sys.objects o  ON o.object_id = d.referencing_id
                LEFT JOIN sys.objects ro ON ro.object_id = d.referenced_id
               WHERE d.referenced_id IS NULL OR d.referencing_id <> d.referenced_id`,
        params: [],
      };
    case 'oracle':
      return {
        sql: `SELECT owner AS dep_schema, name AS dep_name, type AS dep_type,
                     referenced_owner AS ref_schema, referenced_name AS ref_name,
                     referenced_type AS ref_type
                FROM all_dependencies
               WHERE owner NOT IN ('SYS','SYSTEM')
                 AND referenced_owner NOT IN ('SYS','SYSTEM')
                 AND NOT (owner = referenced_owner AND name = referenced_name)`,
        params: [],
      };
    case 'mysql':
      // MySQL has no dependency catalogue. VIEW_TABLE_USAGE arrived in 8.0.13;
      // where it is missing the caller falls back to foreign keys only, which
      // is honest about being partial rather than silently returning nothing.
      return {
        sql: `SELECT VIEW_SCHEMA AS dep_schema, VIEW_NAME AS dep_name, 'view' AS dep_type,
                     TABLE_SCHEMA AS ref_schema, TABLE_NAME AS ref_name, 'table' AS ref_type
                FROM information_schema.VIEW_TABLE_USAGE`,
        params: [],
        optional: true,
      };
    default:
      return null;
  }
}

/** Foreign keys as dependency edges — the one kind every engine can report. */
export function foreignKeyEdges(model) {
  const out = [];
  const tables = Array.isArray(model?.tables)
    ? model.tables
    : (model?.schemas || []).flatMap((s) => s.tables || []);
  for (const t of tables) {
    for (const fk of t.foreignKeys || []) {
      const refTable = fk.refTable || fk.referencedTable;
      if (!refTable) continue;
      out.push({
        dep_schema: t.schema ?? null, dep_name: t.name, dep_type: 'table',
        ref_schema: fk.refSchema ?? fk.referencedSchema ?? t.schema ?? null,
        ref_name: refTable, ref_type: 'table',
        via: 'foreign key',
      });
    }
  }
  return out;
}

/** A stable key for one object. Schemas are optional; names are case-folded. */
export function keyOf(schema, name) {
  return `${String(schema ?? '').toLowerCase()}.${String(name ?? '').toLowerCase()}`;
}

/**
 * Build the dependency graph from edge rows.
 *
 * @returns {{nodes: Map, dependents: Map, dependencies: Map}}
 *   `dependents.get(key)` = things that break if key goes away.
 */
export function buildGraph(edges) {
  const nodes = new Map();
  const dependents = new Map();
  const dependencies = new Map();

  const touch = (schema, name, type) => {
    const k = keyOf(schema, name);
    if (!nodes.has(k)) nodes.set(k, { key: k, schema: schema ?? null, name, type: type || null });
    // A later row may know the type when an earlier one did not.
    else if (type && !nodes.get(k).type) nodes.get(k).type = type;
    return k;
  };
  const link = (map, from, to) => {
    if (!map.has(from)) map.set(from, new Set());
    map.get(from).add(to);
  };

  for (const e of edges || []) {
    if (!e?.dep_name || !e?.ref_name) continue;
    const dep = touch(e.dep_schema, e.dep_name, e.dep_type);
    const ref = touch(e.ref_schema, e.ref_name, e.ref_type);
    // A self-edge is noise: an object cannot break itself by existing.
    if (dep === ref) continue;
    link(dependents, ref, dep);
    link(dependencies, dep, ref);
  }
  return { nodes, dependents, dependencies };
}

/**
 * Everything that would break if this object went away, transitively.
 *
 * Returned with the DEPTH at which each was found, because "directly uses it"
 * and "four hops away" are very different levels of alarm.
 */
export function impactOf(graph, schema, name) {
  const start = keyOf(schema, name);
  const out = [];
  const seen = new Set([start]);
  let frontier = [start];
  let depth = 0;

  while (frontier.length) {
    depth += 1;
    const next = [];
    for (const k of frontier) {
      for (const child of graph.dependents.get(k) || []) {
        // The seen-set is not an optimisation: the graph can contain cycles
        // (a function calling a function that calls back), and without it this
        // never terminates.
        if (seen.has(child)) continue;
        seen.add(child);
        out.push({ ...(graph.nodes.get(child) || { key: child }), depth });
        next.push(child);
      }
    }
    frontier = next;
  }
  return out;
}

/** What this object is built on, transitively. Same traversal, other direction. */
export function requiresOf(graph, schema, name) {
  const start = keyOf(schema, name);
  const out = [];
  const seen = new Set([start]);
  let frontier = [start];
  let depth = 0;

  while (frontier.length) {
    depth += 1;
    const next = [];
    for (const k of frontier) {
      for (const parent of graph.dependencies.get(k) || []) {
        if (seen.has(parent)) continue;
        seen.add(parent);
        out.push({ ...(graph.nodes.get(parent) || { key: parent }), depth });
        next.push(parent);
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * A safe order to drop a set of objects: dependents before what they depend on.
 *
 * A topological sort, and the interesting part is what happens when there is a
 * cycle — it cannot be ordered, so the remaining objects are returned as a
 * `cyclic` list rather than being silently emitted in an order that will fail.
 */
export function dropOrder(graph, keys) {
  const want = new Set(keys);
  const remaining = new Set(keys);
  const order = [];

  while (remaining.size) {
    // An object is safe to drop when nothing left in the set still depends on it.
    const ready = [...remaining].filter((k) => {
      const deps = graph.dependents.get(k) || new Set();
      return ![...deps].some((d) => remaining.has(d));
    });
    if (!ready.length) break;                     // everything left is in a cycle
    ready.sort();
    for (const k of ready) { order.push(k); remaining.delete(k); }
  }
  return { order, cyclic: [...remaining], complete: remaining.size === 0, requested: want.size };
}

/** The reverse: a safe order to CREATE them. */
export function createOrder(graph, keys) {
  const r = dropOrder(graph, keys);
  return { ...r, order: [...r.order].reverse() };
}

/**
 * A sentence for the confirm dialog before a DROP.
 *
 * Silence when nothing depends on it, and a count plus the worst names when
 * something does — a bare number does not tell you whether it matters.
 */
export function describeImpact(impact) {
  if (!impact.length) return '';
  const direct = impact.filter((i) => i.depth === 1);
  const names = direct.slice(0, 3).map((i) => i.name).join(', ');
  const more = direct.length > 3 ? ` and ${direct.length - 3} more` : '';
  const indirect = impact.length - direct.length;
  const tail = indirect ? `, and ${indirect} further object${indirect === 1 ? '' : 's'} beyond those` : '';
  return `${direct.length} object${direct.length === 1 ? '' : 's'} depend${direct.length === 1 ? 's' : ''} on this directly (${names}${more})${tail}.`;
}

/**
 * Views and triggers whose text names the object. The only clue on an engine
 * that keeps no dependency catalogue (SQLite, DuckDB): a text match, so the
 * caller has to say it may be incomplete.
 */
export function textMentions(model, name) {
  const word = new RegExp(`(?<![\\p{L}\\p{N}_$])${String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_$])`, 'iu');
  return [...(model?.tables || []).filter((t) => t.definition), ...(model?.routines || [])]
    .filter((o) => String(o.name).toLowerCase() !== String(name).toLowerCase() && word.test(o.definition || ''))
    .map((o) => o.name);
}
