/**
 * schemaTree.js — turns a RelationalSchema into a navigable tree and flattens
 * the expanded portion into a render list (for virtual scrolling).
 *
 * Pure and dependency-free. Children are materialized lazily: a node's
 * `children` may be an array (cheap groups) or a thunk `() => Node[]` (e.g. a
 * table's columns), so collapsed branches cost nothing — this is what keeps the
 * tree responsive on databases with thousands of objects.
 *
 * @typedef {Object} TreeNode
 * @property {string} id           Stable, unique path id.
 * @property {string} type         'server'|'database'|'schema'|'group'|'table'|'view'|'routine'|'sequence'|'column'|'index'|'fk'
 * @property {string} label
 * @property {string} [sub]        Secondary text (type, target, count).
 * @property {Object} [data]       Underlying model object.
 * @property {(TreeNode[]|function(): TreeNode[])} [children]
 */

const colSub = (c) => {
  const bits = [c.type];
  if (c.isPk) bits.push('PK');
  if (c.isFk) bits.push('FK');
  if (!c.nullable) bits.push('not null');
  return bits.join(' · ');
};

function tableChildren(table) {
  return () => {
    const kids = table.columns.map((c) => ({
      id: `col:${table.schema}.${table.name}.${c.name}`,
      type: 'column',
      label: c.name,
      sub: colSub(c),
      data: c,
    }));
    if (table.indexes?.length) {
      kids.push({
        id: `idxgrp:${table.schema}.${table.name}`,
        type: 'group',
        label: 'Indexes',
        sub: String(table.indexes.length),
        children: table.indexes.map((ix) => ({
          id: `idx:${table.schema}.${table.name}.${ix.name}`,
          type: 'index',
          label: ix.name,
          sub: `${ix.unique ? 'UNIQUE ' : ''}(${ix.columns.join(', ')})`,
          data: ix,
        })),
      });
    }
    if (table.foreignKeys?.length) {
      kids.push({
        id: `fkgrp:${table.schema}.${table.name}`,
        type: 'group',
        label: 'Foreign Keys',
        sub: String(table.foreignKeys.length),
        children: table.foreignKeys.map((fk, i) => ({
          id: `fk:${table.schema}.${table.name}.${fk.name || i}`,
          type: 'fk',
          label: `${fk.columns.join(', ')} → ${fk.refTable}(${fk.refColumns.join(', ')})`,
          sub: [fk.onDelete && `ON DELETE ${fk.onDelete}`, fk.onUpdate && `ON UPDATE ${fk.onUpdate}`].filter(Boolean).join(' · '),
          data: fk,
        })),
      });
    }
    return kids;
  };
}

function group(id, label, items, makeNode) {
  return { id, type: 'group', label, sub: String(items.length), children: items.map(makeNode) };
}

/** Build the root tree for one connected database. */
export function buildTree(model, connectionName = 'Server') {
  const schemaNodes = model.schemas.map((s) => {
    const cols = (t) => (s.pending ? '' : `${t.columns.length} cols`);
    const groups = [];
    if (s.tables.length) {
      groups.push(group(`g:tab:${s.name}`, 'Tables', s.tables, (t) => ({
        id: `tab:${s.name}.${t.name}`, type: 'table', label: t.name,
        sub: [cols(t), t.rowCount != null && `${t.rowCount} row${t.rowCount === 1 ? '' : 's'}`].filter(Boolean).join(' · '),
        data: t, children: tableChildren(t),
      })));
    }
    if (s.views.length) {
      groups.push(group(`g:view:${s.name}`, 'Views', s.views, (v) => ({
        id: `view:${s.name}.${v.name}`, type: 'view', label: v.name,
        sub: cols(v), data: v, children: tableChildren(v),
      })));
    }
    const routines = s.routines || [];
    const procs = routines.filter((r) => /proc/i.test(r.type));
    const funcs = routines.filter((r) => /func/i.test(r.type));
    const trigs = routines.filter((r) => /trig/i.test(r.type));
    const otherRoutines = routines.filter((r) => !/(proc|func|trig)/i.test(r.type));
    const routineNode = (r) => ({ id: `rtn:${s.name}.${r.name}`, type: 'routine', label: r.name, sub: r.type, data: r });
    if (procs.length) groups.push(group(`g:proc:${s.name}`, 'Procedures', procs, routineNode));
    if (funcs.length) groups.push(group(`g:func:${s.name}`, 'Functions', funcs, routineNode));
    if (trigs.length) groups.push(group(`g:trig:${s.name}`, 'Triggers', trigs, routineNode));
    if (otherRoutines.length) groups.push(group(`g:rtn:${s.name}`, 'Routines', otherRoutines, routineNode));
    if (s.sequences?.length) {
      groups.push(group(`g:seq:${s.name}`, 'Sequences', s.sequences, (q) => ({
        id: `seq:${s.name}.${q.name}`, type: 'sequence', label: q.name, data: q,
      })));
    }
    if (s.enums?.length) {
      groups.push(group(`g:enum:${s.name}`, 'Enums', s.enums, (en) => ({
        id: `enum:${s.name}.${en.name}`, type: 'enum', label: en.name,
        sub: (en.values || []).join(', '), data: en,
      })));
    }
    return { id: `schema:${s.name}`, type: 'schema', label: s.name, pending: s.pending, sub: `${s.tables.length} tables`, children: groups };
  });

  const dbChildren = [...schemaNodes];
  if (model.extensions?.length) {
    dbChildren.push(group(`g:ext:${model.database}`, 'Extensions', model.extensions, (x) => ({
      id: `ext:${x.name}`, type: 'extension', label: x.name, sub: x.version || '', data: x,
    })));
  }
  const databaseNode = {
    id: `db:${model.database}`,
    type: 'database',
    label: model.database,
    sub: model.engine,
    children: dbChildren,
  };
  return [{ id: `server:${connectionName}`, type: 'server', label: connectionName, sub: model.engine, children: [databaseNode] }];
}

const resolve = (children) => (typeof children === 'function' ? children() : children || []);
const hasChildren = (node) => {
  if (!node.children) return false;
  return typeof node.children === 'function' ? true : node.children.length > 0;
};

/**
 * Flatten the expanded portion of the tree into a render list.
 * @returns {{node: TreeNode, depth: number, expandable: boolean}[]}
 */
export function flattenTree(roots, expanded) {
  const out = [];
  const walk = (nodes, depth) => {
    for (const node of nodes) {
      const expandable = hasChildren(node);
      out.push({ node, depth, expandable });
      if (expandable && expanded.has(node.id)) walk(resolve(node.children), depth + 1);
    }
  };
  walk(roots, 0);
  return out;
}

/**
 * Filter the tree by a query. A node is kept if it (or any descendant) matches;
 * matching branches are returned already-expanded so hits are visible.
 * With `rank` (lower is closer) the branch holding the closest hit comes first at
 * every level; equals keep their order.
 * @returns {{node: TreeNode, depth: number, expandable: boolean}[]}
 */
export function filterTree(roots, query, predicate = null, rank = null) {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const UNRANKED = Number.MAX_SAFE_INTEGER;
  // An optional predicate replaces the plain substring test — SchemaTree passes
  // one built from objectFilter so `inv*`, `/re/`, `!tmp`, `type:` and
  // `schema:` work. Without it the historical substring behaviour is kept.
  const match = predicate || ((node) => node.label.toLowerCase().includes(q));
  const walk = (nodes, depth) => {
    const kept = [];
    for (const node of nodes) {
      const selfMatch = match(node);
      const kids = walk(resolve(node.children), depth + 1);
      if (!selfMatch && !kids.length) continue; // nothing here or under it matched
      const own = selfMatch && rank ? rank(node) : UNRANKED;
      kept.push({
        best: Math.min(own, ...kids.map((k) => k.best)),
        rows: [{ node, depth, expandable: hasChildren(node) }, ...kids.flatMap((k) => k.rows)],
      });
    }
    return kept.sort((a, b) => a.best - b.best);
  };
  return walk(roots, 0).flatMap((k) => k.rows);
}

/** Collect every expandable node id (for "Expand All"). */
export function allExpandableIds(roots) {
  const ids = new Set();
  const walk = (nodes) => {
    for (const node of nodes) {
      if (hasChildren(node)) { ids.add(node.id); walk(resolve(node.children)); }
    }
  };
  walk(roots);
  return ids;
}
