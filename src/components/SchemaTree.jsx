import React, { useMemo, useState, useRef, useCallback, useEffect } from 'react';
import {
  ChevronRight, Server, Database as DbIcon, Box, Folder, FolderOpen,
  Table2, Eye, KeyRound, Link2, Hash, FunctionSquare, Zap, ListOrdered,
  Search, ChevronsDownUp, ChevronsUpDown, Code2, Copy, Network, Tags, Puzzle, TableProperties,
  ShieldCheck, FileCode2, X, Star, Eraser, CopyPlus, PenLine, Trash2, Bug,
} from 'lucide-react';
import { buildTree, flattenTree, filterTree, allExpandableIds } from '../utils/schemaTree';
import {
  parseFilter, matches, matcher, matchScore, loadBookmarks, toggleBookmark, bookmarksFor, pruneBookmarks, bookmarkId,
} from '../utils/objectFilter';
import { DRAG_MIME, serializeSelection, sqlForDrop, quoteKindFor } from '../utils/objectDrag';
import { firstSchema } from '../utils/relationalModel';
import { places } from '../utils/schemaCache';
import styles from './SchemaTree.module.css';

const ROW_H = 26;

/** Row types you can drag into the editor or the diagram. */
const DRAGGABLE = new Set(['table', 'view', 'column']);
const PICKED_STYLE = { outline: '1px solid var(--accent-primary)', outlineOffset: '-1px' };

/**
 * The drag payload for one row.
 *
 * A column's model object carries no reference to its table, so the owning
 * table is the nearest table/view row above it — which is exactly how the tree
 * nests, and cheaper than threading a parent through buildTree (a shared util
 * this component does not own).
 */
function itemForRow(rows, index) {
  const node = rows[index]?.node;
  if (!node) return null;
  if (node.type === 'table' || node.type === 'view') {
    const t = node.data || {};
    return { type: 'table', schema: t.schema, name: t.name || node.label, columns: t.columns, foreignKeys: t.foreignKeys };
  }
  if (node.type !== 'column') return null;
  for (let i = index - 1; i >= 0; i -= 1) {
    const up = rows[i].node;
    if (up.type === 'table' || up.type === 'view') {
      return { type: 'column', schema: up.data?.schema, table: up.data?.name || up.label, name: node.label };
    }
  }
  return { type: 'column', name: node.label };
}

/** Node types that are database OBJECTS — the ones a type:/schema: facet describes. */
const OBJECT_TYPES = new Set(['table', 'view', 'routine', 'sequence', 'enum']);

/**
 * The tree's match predicate, built from the objectFilter language.
 *
 * Objects are matched on name, schema and type, so `inv*`, `/^tmp_\d+$/`,
 * `!audit`, `type:view` and `schema:sales` all work. Everything else in the
 * tree (columns, indexes, groups) has no type or schema of its own, so it can
 * only satisfy a plain positive name search — which is exactly the old
 * substring behaviour, so typing a column name still finds the column.
 */
function objectPredicate(query) {
  const terms = parseFilter(query);
  if (!terms.length) return null;
  const nameOnly = terms.every((t) => t.kind === 'name' && !t.negate);
  const tests = nameOnly ? terms.map((t) => matcher(t.value)) : null;
  return (node) => {
    if (OBJECT_TYPES.has(node.type)) {
      return matches({ name: node.label, schema: node.data?.schema, type: node.type }, terms);
    }
    return nameOnly && tests.every((test) => test(node.label));
  };
}
/** While filtering, the closest name goes first. A pattern (glob, /regex/) has no obvious ranking. */
function objectRank(query) {
  const word = parseFilter(query).find((t) => t.kind === 'name' && !t.negate)?.value;
  if (!word || /[*?/]/.test(word)) return null;
  // Of two equally close names the object wins over a column; a folder such as "Indexes" never leads.
  return (node) => (node.type === 'group' ? 99 : matchScore(node.label, word) * 2 + (OBJECT_TYPES.has(node.type) ? 0 : 1));
}
const OVERSCAN = 8;

/** Icon + accent color per node type. */
function nodeVisual(node, open) {
  switch (node.type) {
    case 'server': return [Server, 'var(--accent-primary)'];
    case 'database': return [DbIcon, 'var(--accent-blue)'];
    case 'schema': return [Box, 'var(--accent-purple)'];
    case 'group': return [open ? FolderOpen : Folder, 'var(--text-dim)'];
    case 'table': return [Table2, 'var(--accent-orange)'];
    case 'view': return [Eye, 'var(--accent-purple)'];
    case 'routine': return [/* set by sub */ Zap, 'var(--accent-green)'];
    case 'sequence': return [ListOrdered, 'var(--accent-blue)'];
    case 'enum': return [Tags, 'var(--accent-green)'];
    case 'extension': return [Puzzle, 'var(--accent-blue)'];
    case 'index': return [Hash, 'var(--accent-purple)'];
    case 'check': return [ShieldCheck, 'var(--accent-green)'];
    case 'fk': return [Link2, 'var(--tint-red-text)'];
    case 'column':
      if (node.data?.isPk) return [KeyRound, 'var(--accent-orange)'];
      if (node.data?.isFk) return [Link2, 'var(--tint-red-text)'];
      return [null, 'var(--text-dim)'];
    default: return [Box, 'var(--text-dim)'];
  }
}

function routineIcon(sub) {
  if (/func/i.test(sub)) return FunctionSquare;
  if (/trig/i.test(sub)) return Zap;
  return Code2;
}

/**
 * Append a "Checks" group (mirroring the Indexes group) to every table/view
 * node that carries CHECK constraints. buildTree lives in a shared util we
 * don't own, so we augment its output here by wrapping each object's lazy
 * `children` thunk. Group nodes have array children, so the recursion reaches
 * every table/view via server → database → schema → group.
 */
function augmentChecks(nodes) {
  for (const node of nodes) {
    if ((node.type === 'table' || node.type === 'view') && node.data?.checks?.length) {
      const orig = node.children;
      const data = node.data;
      node.children = () => {
        const kids = typeof orig === 'function' ? orig() : (orig ? [...orig] : []);
        kids.push({
          id: `chkgrp:${data.schema}.${data.name}`,
          type: 'group',
          label: 'Checks',
          sub: String(data.checks.length),
          children: data.checks.map((ck, i) => ({
            id: `chk:${data.schema}.${data.name}.${ck.name || i}`,
            type: 'check',
            label: ck.name || `check_${i + 1}`,
            sub: ck.definition,
            data: ck,
          })),
        });
        return kids;
      };
    }
    if (Array.isArray(node.children)) augmentChecks(node.children);
  }
}

/** Compact inline hints for a column row: AI badge + short default value. */
function columnExtras(col) {
  if (!col) return null;
  const ai = !!(col.isAutoIncrement || col.isIdentity);
  let def = null;
  // The nextval/identity default is implied by the AI badge, so don't repeat it.
  if (!ai && col.default != null) {
    const d = String(col.default).trim();
    if (d && !/^null$/i.test(d)) def = d.length > 24 ? `${d.slice(0, 23)}…` : d;
  }
  return { ai, def };
}

/** Row tooltip: label — sub, with the object/column comment appended when present. */
function rowTitle(node) {
  const base = node.sub ? `${node.label} — ${node.sub}` : node.label;
  const comment = node.data?.comment;
  return comment ? `${base}\n${comment}` : base;
}

/**
 * SchemaTree — virtualized database object explorer.
 * Props: model (RelationalSchema), connectionName, onShowInDiagram(tableNode),
 * onNeedSchema(names) for schemas opened with only their names loaded, toast
 */
export default function SchemaTree({ model, connectionName, connectionId, onNeedSchema, onShowInDiagram, onViewData, onTableOp, onDebugRoutine, toast }) {
  const roots = useMemo(() => {
    const built = buildTree(model, connectionName);
    augmentChecks(built);
    return built;
  }, [model, connectionName]);

  // Expand the server→database→first schema→Tables group by default.
  const placeKey = `${connectionId}:${model.database}:tree`;
  const [expanded, setExpanded] = useState(() => {
    if (places.has(placeKey)) return places.get(placeKey);
    const s = new Set();
    const server = roots[0]; s.add(server.id);
    const db = server.children[0]; s.add(db.id);
    const first = firstSchema(model); const schema = db.children.find((n) => n.label === first); if (schema) { s.add(schema.id); const tablesGrp = schema.children[0]; if (tablesGrp) s.add(tablesGrp.id); }
    return s;
  });
  useEffect(() => { places.set(placeKey, expanded); }, [placeKey, expanded]);
  useEffect(() => {
    const need = (roots[0].children[0]?.children || []).filter((n) => n.pending && expanded.has(n.id)).map((n) => n.label);
    if (need.length) onNeedSchema?.(need);
  }, [roots, expanded, onNeedSchema]);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState(null);
  // Multi-select for drag / copy. An array, not a Set: the order decides which
  // table becomes the FROM and which ones are joined onto it.
  const [picked, setPicked] = useState([]); // [{ key, item }]
  const lastPickRef = useRef(null);         // row index, for shift-extend
  const [menu, setMenu] = useState(null); // { x, y, node }
  const [ddl, setDdl] = useState(null);   // { name, text } — inline View DDL panel

  const filtered = useMemo(() => filterTree(roots, query, objectPredicate(query), objectRank(query)), [roots, query]);

  // Bookmarks: per connection, pinned above the tree. Pruned whenever the model
  // changes, so a dropped or renamed table does not sit there failing on click.
  const [bookmarks, setBookmarks] = useState(() => loadBookmarks());
  const liveObjects = useMemo(
    () => (model?.schemas || []).flatMap((sc) => [...(sc.tables || []), ...(sc.views || [])]
      .map((t) => ({ schema: t.schema ?? sc.name, name: t.name }))),
    [model],
  );
  // Storage clean-up is a sync with an external system, so it lives in an
  // effect; what is SHOWN is derived below, so no state is set here.
  useEffect(() => {
    if (connectionId != null && liveObjects.length) pruneBookmarks(connectionId, liveObjects);
  }, [connectionId, liveObjects]);
  const pinned = useMemo(() => {
    if (connectionId == null) return [];
    const live = new Set(liveObjects.map((o) => bookmarkId(connectionId, o.schema, o.name)));
    return bookmarksFor(connectionId, bookmarks).filter((b) => live.has(b.id));
  }, [connectionId, bookmarks, liveObjects]);
  const pinnedIds = useMemo(() => new Set(pinned.map((b) => b.id)), [pinned]);
  const isPinned = useCallback(
    (node) => connectionId != null && pinnedIds.has(bookmarkId(connectionId, node.data?.schema, node.label)),
    [connectionId, pinnedIds],
  );
  const togglePin = useCallback((node) => {
    if (connectionId == null) return;
    setBookmarks(toggleBookmark(connectionId, { schema: node.data?.schema, name: node.label, type: node.type }));
  }, [connectionId]);
  const rows = useMemo(() => filtered || flattenTree(roots, expanded), [filtered, roots, expanded]);

  const pickedKeys = useMemo(() => new Set(picked.map((p) => p.key)), [picked]);
  const dragKind = useMemo(() => quoteKindFor(model?.engine), [model]);

  /** Ctrl/Cmd-click toggles a row; Shift-click adds the range back to the last. */
  const pickRow = useCallback((index, e) => {
    const row = rows[index];
    const item = itemForRow(rows, index);
    if (!row || !item) return;
    setPicked((prev) => {
      if (e.shiftKey && lastPickRef.current != null) {
        const from = Math.min(lastPickRef.current, index);
        const to = Math.max(lastPickRef.current, index);
        const have = new Set(prev.map((p) => p.key));
        const add = [];
        for (let i = from; i <= to; i += 1) {
          const it = itemForRow(rows, i);
          if (it && !have.has(rows[i].node.id)) add.push({ key: rows[i].node.id, item: it });
        }
        return [...prev, ...add];
      }
      return prev.some((p) => p.key === row.node.id)
        ? prev.filter((p) => p.key !== row.node.id)
        : [...prev, { key: row.node.id, item }];
    });
    lastPickRef.current = index;
  }, [rows]);

  /**
   * Dragging a row inside the selection drags the whole selection; dragging any
   * other row drags just that one and leaves the selection alone — the
   * behaviour every file manager has.
   */
  const startDrag = useCallback((index) => (e) => {
    const row = rows[index];
    const items = pickedKeys.has(row.node.id)
      ? picked.map((p) => p.item)
      : [itemForRow(rows, index)].filter(Boolean);
    if (!items.length) return;
    e.dataTransfer.setData(DRAG_MIME, serializeSelection(items));
    e.dataTransfer.setData('text/plain', sqlForDrop(items, { kind: dragKind, mode: 'names' }));
    e.dataTransfer.effectAllowed = 'copy';
  }, [rows, picked, pickedKeys, dragKind]);

  // Drag is not usable for everyone, and this panel has no editor of its own —
  // so the selection's keyboard-reachable action is the clipboard.
  const copyPicked = useCallback((mode) => {
    const text = sqlForDrop(picked.map((p) => p.item), { kind: dragKind, mode });
    if (!text) return;
    navigator.clipboard?.writeText(text).then(
      () => toast?.(`${picked.length} object(s) copied as ${mode === 'select' ? 'a SELECT' : 'names'}`, 'success'),
      () => toast?.('Clipboard unavailable', 'error'),
    );
  }, [picked, dragKind, toast]);

  const toggle = useCallback((id) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }, []);

  const expandAll = () => setExpanded(allExpandableIds(roots));
  const collapseAll = () => setExpanded(new Set([roots[0].id]));

  const openDdl = useCallback((node) => {
    if (node?.data?.definition) setDdl({ name: node.label, text: node.data.definition });
  }, []);
  const copyDdl = useCallback(() => {
    if (!ddl) return;
    navigator.clipboard?.writeText(ddl.text).then(
      () => toast?.('View DDL copied', 'success'),
      () => toast?.('Clipboard unavailable', 'error')
    );
  }, [ddl, toast]);

  /* ---- virtualization ---- */
  const scrollRef = useRef(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setHeight(e.contentRect.height));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const total = rows.length;
  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const end = Math.min(total, Math.ceil((scrollTop + height) / ROW_H) + OVERSCAN);
  const visible = rows.slice(start, end);

  const activate = useCallback((node) => {
    setSelectedId(node.id);
    if ((node.type === 'table' || node.type === 'view') && onShowInDiagram) onShowInDiagram(node);
  }, [onShowInDiagram]);

  const onRowClick = (row) => {
    if (row.expandable && !filtered) toggle(row.node.id);
    setSelectedId(row.node.id);
  };

  // Close context menu on any outside interaction.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    return () => { window.removeEventListener('click', close); window.removeEventListener('scroll', close, true); };
  }, [menu]);

  return (
    <div className={styles.root}>
      <div className={styles.toolbar}>
        <div className={styles.searchBox}>
          <Search size={13} />
          <input
            placeholder="Filter — inv*  /re/  !tmp  type:view  schema:public"
            aria-label="Filter objects"
            title={'A word matches anywhere in a name. inv* is a glob, /…/ a regex, !word excludes, and type: / schema: narrow by kind or schema. Terms are ANDed.'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <button className={styles.tBtn} onClick={expandAll} title="Expand all"><ChevronsUpDown size={15} /></button>
        <button className={styles.tBtn} onClick={collapseAll} title="Collapse all"><ChevronsDownUp size={15} /></button>
      </div>

      {pinned.length > 0 && (
        <div className={styles.pinStrip} aria-label="Bookmarks">
          {pinned.map((b) => (
            <button
              key={b.id}
              className={styles.pinChip}
              title={`${b.schema ? `${b.schema}.` : ''}${b.name} — open in diagram`}
              onClick={() => onShowInDiagram?.({ label: b.name, data: { schema: b.schema } })}
            >
              <Star size={11} /> {b.name}
            </button>
          ))}
        </div>
      )}

      <div
        ref={scrollRef}
        className={styles.scroll}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        {total === 0 ? (
          <div className={styles.noMatch}>No objects match “{query}”.</div>
        ) : (
          <div style={{ height: total * ROW_H, position: 'relative' }}>
            {visible.map((row, i) => {
              const idx = start + i;
              const { node, depth, expandable } = row;
              const open = !!filtered || expanded.has(node.id);
              let [Icon, color] = nodeVisual(node, open);
              if (node.type === 'routine') Icon = routineIcon(node.sub);
              const selected = selectedId === node.id;
              const extras = node.type === 'column' ? columnExtras(node.data) : null;
              const showDdl = node.type === 'view' && !!node.data?.definition;
              return (
                <div
                  key={node.id}
                  className={`${styles.row} ${selected ? styles.rowSelected : ''}`}
                  style={{
                    position: 'absolute', top: idx * ROW_H, height: ROW_H, left: 0, right: 0, paddingLeft: 8 + depth * 14,
                    ...(pickedKeys.has(node.id) ? PICKED_STYLE : null),
                  }}
                  draggable={DRAGGABLE.has(node.type)}
                  onDragStart={DRAGGABLE.has(node.type) ? startDrag(idx) : undefined}
                  onClick={(e) => {
                    // Ctrl/Cmd/Shift selects for a drag; a plain click keeps the
                    // expand/select behaviour this tree has always had.
                    if (e.ctrlKey || e.metaKey || e.shiftKey) pickRow(idx, e);
                    else onRowClick(row);
                  }}
                  onDoubleClick={() => activate(node)}
                  onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, node }); setSelectedId(node.id); }}
                  title={rowTitle(node)}
                >
                  <span className={styles.caret} onClick={(e) => { if (expandable && !filtered) { e.stopPropagation(); toggle(node.id); } }}>
                    {expandable && <ChevronRight size={13} className={`${styles.chevron} ${open ? styles.chevronOpen : ''}`} />}
                  </span>
                  {Icon ? <Icon size={14} color={color} className={styles.icon} /> : <span className={styles.iconDot} style={{ background: color }} />}
                  <span className={styles.label}>{node.label}</span>
                  {(node.type === 'table' || node.type === 'view') && isPinned(node) && (
                    <Star size={11} className={styles.pinMark} aria-label="Bookmarked" />
                  )}
                  {extras?.ai && <span className={styles.aiBadge} title="Auto-increment / identity">AI</span>}
                  {extras?.def && <span className={styles.defHint} title={`Default: ${node.data.default}`}>= {extras.def}</span>}
                  {node.sub && <span className={styles.sub}>{node.sub}</span>}
                  {showDdl && (
                    <button
                      className={styles.rowBtn}
                      title="View DDL"
                      onClick={(e) => { e.stopPropagation(); openDdl(node); }}
                    >
                      <FileCode2 size={12} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {picked.length > 0 && (
        <div className={styles.pinStrip} aria-label="Selected objects">
          <span className={[styles.pinChip, 'u-pointer-events-none'].filter(Boolean).join(' ')}>{picked.length} selected</span>
          <button className={styles.pinChip} onClick={() => copyPicked('select')} title="Copy a SELECT over these objects">
            <Code2 size={11} /> Copy SELECT
          </button>
          <button className={styles.pinChip} onClick={() => copyPicked('names')} title="Copy the quoted names">
            <Copy size={11} /> Copy names
          </button>
          <button className={styles.pinChip} aria-label="Clear selection" onClick={() => setPicked([])}>
            <X size={11} />
          </button>
        </div>
      )}

      {ddl && (
        <div className={styles.ddlPanel}>
          <div className={styles.ddlHeader}>
            <FileCode2 size={13} />
            <span className={styles.ddlTitle}>{ddl.name}</span>
            <button className={styles.ddlBtn} onClick={copyDdl} title="Copy DDL"><Copy size={13} /></button>
            <button className={styles.ddlBtn} onClick={() => setDdl(null)} title="Close"><X size={13} /></button>
          </div>
          <pre className={styles.ddlBody}>{ddl.text}</pre>
        </div>
      )}

      {menu && (
        <ContextMenu
          menu={menu} onShowInDiagram={onShowInDiagram} onViewData={onViewData} onViewDDL={openDdl} toast={toast}
          pinned={isPinned(menu.node)} onTogglePin={connectionId != null ? togglePin : null} onTableOp={onTableOp}
          onDebugRoutine={onDebugRoutine}
          close={() => setMenu(null)}
        />
      )}
    </div>
  );
}

function ContextMenu({ menu, onShowInDiagram, onViewData, onViewDDL, toast, pinned, onTogglePin, onTableOp, onDebugRoutine, close }) {
  const { node } = menu;
  const copy = (text, label) => {
    navigator.clipboard?.writeText(text).then(
      () => toast?.(`${label} copied`, 'success'),
      () => toast?.('Clipboard unavailable', 'error')
    );
    close();
  };
  const items = [];
  if (node.type === 'table' || node.type === 'view') {
    const t = node.data;
    const cols = t.columns.map((c) => c.name).join(', ');
    items.push({ icon: TableProperties, label: 'View data', onClick: () => { onViewData?.(node); close(); } });
    items.push({ icon: Network, label: 'Show in diagram', onClick: () => { onShowInDiagram?.(node); close(); } });
    if (node.type === 'view' && t.definition) items.push({ icon: FileCode2, label: 'View DDL', onClick: () => { onViewDDL?.(node); close(); } });
    items.push({ icon: Code2, label: 'Copy SELECT *', onClick: () => copy(`SELECT *\nFROM ${t.schema}.${t.name};`, 'SELECT statement') });
    items.push({ icon: Code2, label: 'Copy column list', onClick: () => copy(cols, 'Column list') });
    items.push({ icon: Copy, label: 'Copy name', onClick: () => copy(t.name, 'Name') });
    if (onTogglePin) {
      items.push({ icon: Star, label: pinned ? 'Remove bookmark' : 'Bookmark', onClick: () => { onTogglePin(node); close(); } });
    }
    if (node.type === 'table' && onTableOp) {
      items.push({ icon: Eraser, label: 'Truncate…', onClick: () => { onTableOp(node, 'truncate'); close(); } });
      items.push({ icon: CopyPlus, label: 'Duplicate…', onClick: () => { onTableOp(node, 'duplicate'); close(); } });
      items.push({ icon: PenLine, label: 'Rename…', onClick: () => { onTableOp(node, 'rename'); close(); } });
      items.push({ icon: Trash2, label: 'Drop…', onClick: () => { onTableOp(node, 'drop'); close(); } });
    }
  } else if (node.type === 'column') {
    items.push({ icon: Copy, label: 'Copy name', onClick: () => copy(node.label, 'Name') });
    items.push({ icon: Copy, label: 'Copy type', onClick: () => copy(node.data.type, 'Type') });
  } else if (node.type === 'check') {
    items.push({ icon: Copy, label: 'Copy definition', onClick: () => copy(node.data.definition || '', 'Definition') });
    items.push({ icon: Copy, label: 'Copy name', onClick: () => copy(node.label, 'Name') });
  } else if (node.type === 'routine') {
    if (onDebugRoutine && /^(function|procedure)$/i.test(node.data.type)) {
      items.push({ icon: Bug, label: 'Step through…', onClick: () => { onDebugRoutine(node.data); close(); } });
    }
    items.push({ icon: Code2, label: 'Copy definition', onClick: () => copy(node.data.definition || '', 'Definition') });
    items.push({ icon: Copy, label: 'Copy name', onClick: () => copy(node.label, 'Name') });
  } else {
    items.push({ icon: Copy, label: 'Copy name', onClick: () => copy(node.label, 'Name') });
  }
  // Clamp to viewport.
  const x = Math.min(menu.x, window.innerWidth - 220);
  const y = Math.min(menu.y, window.innerHeight - (items.length * 32 + 12));
  return (
    <div className={styles.menu} style={{ left: x, top: y }} onClick={(e) => e.stopPropagation()}>
      {items.map((it, i) => (
        <button key={i} className={styles.menuItem} onClick={it.onClick}>
          <it.icon size={13} /> {it.label}
        </button>
      ))}
    </div>
  );
}
