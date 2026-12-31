import React, { useMemo, useRef, useState, useCallback, useEffect } from 'react';
import { KeyRound, Link2, Hash, Table2, Eye, ZoomIn, ZoomOut, Maximize2, Search, Wand2, Grid3x3, Lock, LockOpen, ChevronRight, ChevronDown, Download, Image as ImageIcon, Code, Plus, Trash2, ArrowRight, X, StickyNote, Layers, Undo2, Redo2, AlignLeft, AlignCenterHorizontal, AlignRight, AlignStartVertical, AlignCenterVertical, AlignEndVertical, LayoutGrid, Printer, GitCompare } from 'lucide-react';
import { computeRelationships, firstSchema } from '../utils/relationalModel';
import { places } from '../utils/schemaCache';
import { schemaToSQL } from '../utils/ddlGenerate';
import { printDocument } from '../utils/printDocument';
import { layoutSchema, edgePath, rowOffset, nodeId, visibleNodeIds, visibleColumns, HEADER_H, ROW_H, MAX_VISIBLE_ROWS } from '../utils/erdLayout';
import { layoutMultiSchema, crossingCount, schemaCouplings } from '../utils/multiSchemaLayout';
import { alignNodes, distributeNodes, gridArrange, alignmentGuides, createLayoutHistory } from '../utils/erdArrange';
import { NOTATIONS, endpointMarker, dashesNonIdentifying, notationHint } from '../utils/erdNotation';
import { api } from '../utils/api';
import { askText } from '../utils/dialogs';
import { DRAG_MIME, parseSelection } from '../utils/objectDrag';
import EditTableModal from './EditTableModal';
import styles from './LiveDiagram.module.css';
import { useKeymap } from '../hooks/useKeymap';
import { chordFromEvent, resolveCommand } from '../utils/keymap';

const GRID = 16; // grid-snap step when snapping is enabled
const MIN_ZOOM = 0.12; // readable floor for fit-all; also the manual zoom-out limit
const MAX_ZOOM = 2.2;
const DETAIL_ZOOM = 0.55; // at/above → full column cards; below → legible "map" tiles
const MANY_EDGES = 40; // from here on, lines that nobody points at are drawn faint
const DEFAULT_ZOOM = 0.30; // smart first-render framing: readable, not fit-all-at-14%

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Only our own drag payload is intercepted. A plain text drag — a filename, a
// word from another window — is left to the browser, which is what the editor
// does with the same gesture.
const isObjectDrag = (e) => Array.from(e.dataTransfer?.types || []).includes(DRAG_MIME);

/* Inline rather than CSS-module classes: LiveDiagram.module.css is outside this
   change's working set, so the drop affordance lives here. */
const DROP_HINT_STYLE = {
  position: 'absolute', zIndex: 9, top: 10, left: '50%', transform: 'translateX(-50%)',
  pointerEvents: 'none', background: 'var(--accent-primary)', color: '#fff',
  fontSize: 12, padding: '3px 10px', borderRadius: 4,
};

// Manual node positions persist per (engine, database, schema) so a user's
// hand-arranged layout survives reloads and reconnections.
/** The schema picker's "All schemas" entry. */
const ALL_SCHEMAS = '*';
const posKey = (model, schema) => `erd_pos:${model.engine}:${model.database}:${schema}`;
function loadPositions(key) {
  try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; }
}
function savePositions(key, overrides) {
  try {
    if (overrides && Object.keys(overrides).length) localStorage.setItem(key, JSON.stringify(overrides));
    else localStorage.removeItem(key);
  } catch { /* quota / unavailable */ }
}

// Diagram meta (sticky notes, table colors, named views) persists per the same
// (engine, database, schema) key the manual positions use.
const metaKey = (model, schema) => `erd_meta:${model.engine}:${model.database}:${schema}`;
const EMPTY_META = { notes: [], colors: {}, views: {} };
function loadMeta(key) {
  try { return { ...EMPTY_META, ...JSON.parse(localStorage.getItem(key)) }; } catch { return { ...EMPTY_META }; }
}
function saveMeta(key, meta) {
  try {
    const empty = !meta.notes.length && !Object.keys(meta.colors).length && !Object.keys(meta.views).length;
    if (!empty) localStorage.setItem(key, JSON.stringify(meta));
    else localStorage.removeItem(key);
  } catch { /* quota / unavailable */ }
}

// Tint palette shared by sticky notes and table color tags — theme tokens only.
const TINTS = {
  green: 'var(--tint-green-text)',
  orange: 'var(--tint-orange-text)',
  red: 'var(--tint-red-text)',
  accent: 'var(--accent-primary)',
};
const TINT_KEYS = ['green', 'orange', 'red', 'accent'];

/**
 * Center of the densest cluster of nodes — used for smart default framing so a
 * 100+ table schema opens looking at where the action is, not at empty gutters.
 * Bins node centers into a coarse grid, finds the densest 3×3 block, and returns
 * the centroid of the nodes inside it. Deterministic (pure over `positions`).
 */
function densestCenter(positions) {
  const pts = [];
  for (const id in positions) { const p = positions[id]; pts.push({ x: p.x + p.w / 2, y: p.y + p.h / 2 }); }
  if (pts.length === 0) return { x: 0, y: 0 };
  if (pts.length === 1) return pts[0];
  const CELL = 900;
  const key = (gx, gy) => `${gx}:${gy}`;
  const counts = new Map();
  for (const p of pts) { const k = key(Math.floor(p.x / CELL), Math.floor(p.y / CELL)); counts.set(k, (counts.get(k) || 0) + 1); }
  let bx = 0, by = 0, best = -1;
  for (const k of counts.keys()) {
    const [gx, gy] = k.split(':').map(Number);
    let s = 0;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) s += counts.get(key(gx + dx, gy + dy)) || 0;
    if (s > best) { best = s; bx = gx; by = gy; }
  }
  let sx = 0, sy = 0, n = 0;
  for (const p of pts) {
    const gx = Math.floor(p.x / CELL), gy = Math.floor(p.y / CELL);
    if (Math.abs(gx - bx) <= 1 && Math.abs(gy - by) <= 1) { sx += p.x; sy += p.y; n++; }
  }
  return n ? { x: sx / n, y: sy / n } : pts[0];
}

/* ── ERD image export helpers ──────────────────────────────────────────────
   The diagram exports as a clean, self-contained SVG built here from the same
   node positions + edge geometry the component renders — independent of DOM
   culling, so the whole diagram exports. The PNG is that SVG, rasterised. */
const n1 = (v) => Math.round(v * 10) / 10; // 0.1px precision → compact path data
const svgEsc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Resolve the active theme's palette to concrete hex/rgb so a downloaded SVG is
 *  fully self-contained (CSS custom properties don't survive outside the page). */
function resolveErdPalette() {
  const cs = typeof window !== 'undefined' ? getComputedStyle(document.documentElement) : null;
  const v = (name, fb) => { const x = cs && cs.getPropertyValue(name).trim(); return x || fb; };
  return {
    bg: v('--bg-main', '#0d1117'),
    panel: v('--bg-panel', '#161b22'),
    raised: v('--bg-raised', '#1c2230'),
    border: v('--border-color', '#30363d'),
    text: v('--text-main', '#e6edf3'),
    dim: v('--text-dim', '#8b949e'),
    blue: v('--accent-blue', '#3b82f6'),
    purple: v('--accent-purple', '#a855f7'),
    orange: v('--accent-orange', '#f59e0b'),
    red: v('--tint-red-text', '#f87171'),
    tints: {
      green: v('--tint-green-text', '#4ade80'),
      orange: v('--tint-orange-text', '#fbbf24'),
      red: v('--tint-red-text', '#f87171'),
      accent: v('--accent-primary', '#a3e635'),
    },
  };
}

/** The two end markers of one line, in the notation on screen, as SVG text. */
function markersSvg(g, notation, color, bg) {
  return g.ends(notation).map((m) =>
    m.paths.map((d) => `<path d="${d}" fill="${d.endsWith('Z') ? bg : 'none'}"/>`).join('') +
    m.circles.map((c) => `<circle cx="${c.x}" cy="${c.y}" r="${c.r}" fill="${c.fill ? color : bg}"/>`).join('') +
    m.labels.map((l) => `<text x="${l.x}" y="${l.y}" font-size="12" font-weight="600" fill="${color}" stroke="none" text-anchor="middle" dominant-baseline="middle">${svgEsc(l.text)}</text>`).join(''),
  ).join('');
}

/** Serialize the current diagram (positions + edges) to a clean standalone SVG. */
function buildErdSvg(tables, positions, edgeGeom, pal, { colors = {}, notes = [], notation, displayMode }) {
  let minX = Infinity, minY = Infinity, maxX = 0, maxY = 0;
  for (const id in positions) {
    const p = positions[id];
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + p.w); maxY = Math.max(maxY, p.y + p.h);
  }
  for (const nt of notes) {
    minX = Math.min(minX, nt.x); minY = Math.min(minY, nt.y);
    maxX = Math.max(maxX, nt.x + nt.w); maxY = Math.max(maxY, nt.y + nt.h);
  }
  if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 100; maxY = 100; }
  const PAD = 80; // a loop reaches this far beside its table
  const W = (maxX - minX) + PAD * 2;
  const H = (maxY - minY) + PAD * 2;
  const ox = PAD - minX, oy = PAD - minY; // shift content to a positive origin + margin

  const edgeSvg = edgeGeom.map((g) => {
    // Virtual (logical) FKs export muted + dashed, mirroring the on-screen style.
    const stroke = g.e.crossing ? pal.orange : g.e.virtual ? pal.dim : pal.blue;
    const dash = dashOf(g.e, notation);
    return `<g fill="none" stroke="${stroke}" stroke-width="${g.e.crossing ? 2.1 : 1.5}" stroke-linecap="round" stroke-linejoin="round">` +
      `<path d="${g.mid}"${dash ? ` stroke-dasharray="${dash}"` : ''}/><path d="${g.stubs}"/>${markersSvg(g, notation, stroke, pal.bg)}</g>`;
  }).join('\n');

  const nodeSvg = tables.map((tbl) => {
    const id = nodeId(tbl.schema, tbl.name);
    const p = positions[id];
    if (!p) return '';
    const isView = tbl.kind !== 'table';
    const accent = pal.tints[colors[id]] || (isView ? pal.purple : pal.blue);
    const all = visibleColumns(tbl, displayMode);
    const cols = all.slice(0, MAX_VISIBLE_ROWS);
    const hidden = all.length - cols.length;
    const rowsSvg = cols.map((c, i) => {
      const mark = c.isPk ? 'PK' : c.isFk ? 'FK' : c.isUnique ? 'UQ' : '';
      const markColor = c.isPk ? pal.orange : c.isFk ? pal.red : pal.purple;
      const y = p.y + HEADER_H + i * ROW_H + ROW_H * 0.68;
      return (mark ? `<text x="${n1(p.x + 9)}" y="${n1(y)}" font-size="9" font-weight="700" fill="${markColor}">${mark}</text>` : '') +
        `<text x="${n1(p.x + 30)}" y="${n1(y)}" font-size="11.5" fill="${pal.text}">${svgEsc(c.name)}</text>` +
        `<text x="${n1(p.x + p.w - 9)}" y="${n1(y)}" font-size="10" fill="${pal.dim}" text-anchor="end">${svgEsc(c.type || '')}</text>`;
    }).join('');
    const moreSvg = hidden > 0
      ? `<text x="${n1(p.x + 9)}" y="${n1(p.y + HEADER_H + cols.length * ROW_H + 13)}" font-size="10" font-style="italic" fill="${pal.dim}">+${hidden} more columns</text>`
      : '';
    const hx = p.x, hy = p.y, hw = p.w;
    const headerPath = `M ${n1(hx)} ${n1(hy + HEADER_H)} L ${n1(hx)} ${n1(hy + 8)} Q ${n1(hx)} ${n1(hy)} ${n1(hx + 8)} ${n1(hy)} ` +
      `L ${n1(hx + hw - 8)} ${n1(hy)} Q ${n1(hx + hw)} ${n1(hy)} ${n1(hx + hw)} ${n1(hy + 8)} L ${n1(hx + hw)} ${n1(hy + HEADER_H)} Z`;
    return `<g>
      <rect x="${n1(p.x)}" y="${n1(p.y)}" width="${n1(p.w)}" height="${n1(p.h)}" rx="8" fill="${pal.panel}" stroke="${pal.border}" stroke-width="1"/>
      <path d="${headerPath}" fill="${pal.raised}"/>
      <rect x="${n1(p.x)}" y="${n1(p.y)}" width="4" height="${n1(HEADER_H)}" fill="${accent}"/>
      <line x1="${n1(p.x)}" y1="${n1(p.y + HEADER_H)}" x2="${n1(p.x + p.w)}" y2="${n1(p.y + HEADER_H)}" stroke="${pal.border}" stroke-width="1"/>
      <text x="${n1(p.x + 12)}" y="${n1(p.y + 22)}" font-size="12.5" font-weight="700" fill="${pal.text}">${svgEsc(tbl.stub ? `${tbl.schema}.${tbl.name}` : tbl.name)}</text>
      <text x="${n1(p.x + p.w - 9)}" y="${n1(p.y + 21)}" font-size="8.5" font-weight="700" fill="${accent}" text-anchor="end">${tbl.stub ? '' : isView ? 'VIEW' : 'TABLE'}</text>
      ${rowsSvg}
      ${moreSvg}
    </g>`;
  }).join('\n');

  // Sticky notes: simple tinted rects + wrapped text lines (deliberately basic).
  const noteSvg = notes.map((nt) => {
    const tint = pal.tints[nt.color] || pal.tints.orange;
    const perLine = Math.max(4, Math.floor((nt.w - 16) / 6.2));
    const lines = [];
    let cur = '';
    for (const word of String(nt.text || '').split(/\s+/).filter(Boolean)) {
      if (cur && (cur.length + 1 + word.length) > perLine) { lines.push(cur); cur = word; }
      else cur = cur ? `${cur} ${word}` : word;
    }
    if (cur) lines.push(cur);
    const maxLines = Math.max(1, Math.floor((nt.h - 16) / 14));
    const textSvg = lines.slice(0, maxLines)
      .map((ln, i) => `<text x="${n1(nt.x + 8)}" y="${n1(nt.y + 18 + i * 14)}" font-size="11" fill="${pal.text}">${svgEsc(ln)}</text>`)
      .join('');
    return `<g><rect x="${n1(nt.x)}" y="${n1(nt.y)}" width="${n1(nt.w)}" height="${n1(nt.h)}" rx="6" fill="${tint}" fill-opacity="0.14" stroke="${tint}" stroke-width="1"/>` +
      `<rect x="${n1(nt.x)}" y="${n1(nt.y)}" width="${n1(nt.w)}" height="4" fill="${tint}"/>${textSvg}</g>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${n1(W)}" height="${n1(H)}" viewBox="0 0 ${n1(W)} ${n1(H)}" font-family="Inter, system-ui, -apple-system, sans-serif">
  <rect width="${n1(W)}" height="${n1(H)}" fill="${pal.bg}"/>
  <g transform="translate(${n1(ox)}, ${n1(oy)})">
    ${edgeSvg}
    ${nodeSvg}
    ${noteSvg}
  </g>
</svg>`;
}

/** The SVG as a PNG at twice its size, or less where a browser's canvas would refuse. */
async function svgToPng(svg) {
  const url = URL.createObjectURL(svg);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(2, 8000 / Math.max(img.width, img.height, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const png = await new Promise((ok) => { canvas.toBlob(ok, 'image/png'); });
    if (!png) throw new Error('the diagram is too big for one picture');
    return png;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Trigger a client-side download of a Blob under `filename`. */
function downloadErdBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 100);
}

/**
 * LiveDiagram — renders a connected database directly from the native
 * RelationalSchema model. No PLC conversion: real SQL types, real FKs,
 * cardinality notation, auto-layout, pan/zoom/minimap/fit.
 *
 * Props:
 *   model      RelationalSchema (from buildRelationalSchema)
 *   schemaName optional initial schema namespace to show
 */
export default function LiveDiagram({ model, schemaName: initialSchema, focusRequest, toast, connectionId, onNeedSchema, onOpenData, compareOverlay, onClearCompare }) {
  const schemaNames = model.schemas.map((s) => s.name);
  // Open on a schema that HAS something to draw. schemas[0] is usually `public`,
  // which in a real multi-schema database (kipp_data_a, say) is often empty
  // while every table lives elsewhere — the ERD then opened on a blank canvas
  // saying "No tables or views in public", which is true and useless.
  // Coming back to the tab, it opens where it was left.
  const placeKey = `${connectionId}:${model.database}:erd`;
  const [kept] = useState(() => { const k = places.get(placeKey); return k?.schemaName === ALL_SCHEMAS || schemaNames.includes(k?.schemaName) ? k : null; });
  const [schemaName, setSchemaName] = useState(initialSchema || kept?.schemaName || firstSchema(model) || 'main');
  const [showTypes, setShowTypes] = useState(true);
  const [search, setSearch] = useState('');
  // What each card shows: every column, only keys, or the table name alone.
  // Entity-level is how you read a 200-table schema without drowning.
  const [displayMode, setDisplayMode] = useState('all'); // all | keys | entity
  const [selected, setSelected] = useState(() => new Set()); // node ids: two schemas may share a table name
  const [hovered, setHovered] = useState(null);
  // Only once the pointer rests: dimming the rest at every card it crosses made
  // the whole diagram flicker.
  const hoverTimer = useRef(0);
  const hover = (id) => { clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(setHovered, 150, id); };
  const [lasso, setLasso] = useState(null); // { x0,y0,x1,y1 } in viewport-screen coords
  const [editing, setEditing] = useState(null); // table being edited (DDL preview)
  const [creating, setCreating] = useState(false); // "New table" (CREATE TABLE) modal
  const [relDrag, setRelDrag] = useState(null);  // { fromTable, fromColumn, from:{x,y}, mx, my } while drag-linking a new virtual FK
  const [exportOpen, setExportOpen] = useState(false); // Export Image dropdown

  // "All schemas" is every namespace at once; the layout then boxes each schema apart.
  const everySchema = schemaName === ALL_SCHEMAS;
  const manySchemas = model.schemas.filter((s) => s.tables.length + s.views.length > 0).length > 1;
  const ns = useMemo(() => (everySchema
    ? { tables: model.schemas.flatMap((s) => s.tables), views: model.schemas.flatMap((s) => s.views), pending: model.schemas.some((s) => s.pending) }
    : model.schemas.find((s) => s.name === schemaName) || model.schemas[0]), [model, schemaName, everySchema]);
  const tables = useMemo(() => (ns ? [...ns.tables, ...ns.views] : []), [ns]);
  const pending = !!ns?.pending; // a big database: only its names so far
  useEffect(() => { if (pending) onNeedSchema?.(everySchema ? model.schemas.filter((s) => s.pending).map((s) => s.name) : [schemaName]); }, [pending, schemaName, onNeedSchema, everySchema, model.schemas]);

  /* ---- diagram meta: sticky notes, table colors, named views (persisted) ---- */
  const metaStoreKey = metaKey(model, schemaName);
  const [meta, setMeta] = useState(() => loadMeta(metaStoreKey));
  const [activeView, setActiveView] = useState(null); // null = "All tables"
  const activeViewRef = useRef(activeView); activeViewRef.current = activeView;
  const [editingNote, setEditingNote] = useState(null); // note id whose text is being edited
  const noteDragRef = useRef(null); // { id, ox, oy, sx, sy } while a note header drags
  const dragRef = useRef(null);     // { items, name, sx, sy, moved } while tables drag
  const [drops, setDrops] = useState(0); // counts finished drags: that is when positions are saved
  const dragging = () => !!(dragRef.current || noteDragRef.current);
  const [viewsOpen, setViewsOpen] = useState(false); // Views dropdown
  const viewsRef = useRef(null);

  // Reload meta when the visible schema changes; persist on every mutation.
  useEffect(() => { setMeta(loadMeta(metaStoreKey)); setActiveView(null); }, [metaStoreKey]);
  useEffect(() => { if (!dragging()) saveMeta(metaStoreKey, meta); }, [metaStoreKey, meta, drops]);

  // Route a notes/colors mutation into the active view when one is selected,
  // else into the base store — edits made inside a view stay in that view.
  const mutateMeta = useCallback((part, fn) => {
    setMeta((m) => {
      const av = activeViewRef.current;
      if (av && m.views[av]) {
        const v = m.views[av];
        return { ...m, views: { ...m.views, [av]: { ...v, [part]: fn(v[part]) } } };
      }
      return { ...m, [part]: fn(m[part]) };
    });
  }, []);

  const activeViewDef = (activeView && meta.views[activeView]) || null;
  const colorsEff = useMemo(() => (activeViewDef ? (activeViewDef.colors || {}) : meta.colors), [activeViewDef, meta.colors]);
  // A schema-compare result paints over the user's own table colours while it is
  // showing. It is deliberately not persisted: it describes a comparison, not
  // the schema, and leaving it on disk would make an old diff look like a choice.
  const diffColors = useMemo(() => {
    if (!compareOverlay) return null;
    // A comparison names tables; cards and their colours are known by schema and table.
    // The same name can be in several schemas: keep to the compared one when it is here.
    const scoped = tables.some((t) => t.schema === compareOverlay.schema);
    return Object.fromEntries(tables
      .filter((t) => compareOverlay.tints[t.name] && (!scoped || t.schema === compareOverlay.schema))
      .map((t) => [nodeId(t.schema, t.name), compareOverlay.tints[t.name]]));
  }, [compareOverlay, tables]);
  const colorsShown = useMemo(() => (diffColors ? { ...colorsEff, ...diffColors } : colorsEff), [colorsEff, diffColors]);
  const notesEff = useMemo(() => (activeViewDef ? (activeViewDef.notes || []) : meta.notes), [activeViewDef, meta.notes]);

  // Active view filters the rendered table set; everything downstream (layout,
  // edges, culling, export) derives from shownTables, so edges to hidden tables
  // simply don't exist in this render.
  const shownTables = useMemo(() => {
    if (!activeViewDef) return tables;
    const keep = new Set(activeViewDef.tables || []);
    return tables.filter((t) => keep.has(nodeId(t.schema, t.name)));
  }, [tables, activeViewDef]);

  // The database name the ERD is showing (scopes virtual FKs alongside connectionId).
  const database = model.database || '';

  /* ---- virtual / logical foreign keys (user-declared, DB does not enforce) ---- */
  const [vfks, setVfks] = useState([]); // raw records: { id, from_table, from_column, to_table, to_column }
  const [relEditorOpen, setRelEditorOpen] = useState(false);       // Add-relationship popover
  const [vForm, setVForm] = useState({ fromTable: '', fromColumn: '', toTable: '', toColumn: '' });
  const relEditorRef = useRef(null);

  // Fetch the stored virtual FKs for this connection+database. Reusable so add /
  // delete can refresh. No-op (and clears) when there's no live connection.
  const reloadVfks = useCallback(() => {
    if (!connectionId) { setVfks([]); return Promise.resolve(); }
    return api.listVirtualFks(connectionId, database)
      .then((res) => { if (res && res.success) setVfks(res.vfks || []); })
      .catch(() => { /* offline / not connected — leave edges as real FKs only */ });
  }, [connectionId, database]);

  // Load virtual FKs on mount and whenever the connection/database changes. The
  // `alive` flag is set true at effect START (not a cleanup-only ref) so a stale
  // async response from a previous connection can't overwrite the current one.
  useEffect(() => {
    let alive = true;
    if (!connectionId) { setVfks([]); return undefined; }
    api.listVirtualFks(connectionId, database)
      .then((res) => { if (alive && res && res.success) setVfks(res.vfks || []); })
      .catch(() => { /* ignore */ });
    return () => { alive = false; };
  }, [connectionId, database]);

  // Real FK edges of the tables on show. A link that leaves the schema on show
  // ends at a stub, a card with the other table's name alone, made from what is
  // already loaded: the other schema is not fetched.
  // ponytail: one stub per outside table, so a table that many schemas refer to
  // draws many; group them by schema if that gets crowded.
  const { realEdges, stubs } = useMemo(() => {
    const here = new Set(tables.map((t) => t.schema));
    const present = new Set(shownTables.map((t) => nodeId(t.schema, t.name)));
    const blank = (schema, name) => ({ schema, name, kind: 'table', columns: [], primaryKey: [], uniques: [], indexes: [], foreignKeys: [] });
    // A target outside the schema on show is stood in for, so it is found even
    // when the model lacks it, and never taken for a namesake here.
    const refs = shownTables.flatMap((t) => t.foreignKeys || []).filter((f) => f.refSchema && !here.has(f.refSchema));
    const all = computeRelationships({ schemas: [{ tables: refs.map((f) => blank(f.refSchema, f.refTable)), views: [] }, ...model.schemas] });
    const out = new Map();
    const kept = all.filter((e) => {
      const from = present.has(nodeId(e.fromSchema, e.fromTable)), to = present.has(nodeId(e.toSchema, e.toTable));
      if (from && to) return true;
      const [schema, name] = from ? [e.toSchema, e.toTable] : [e.fromSchema, e.fromTable];
      if (from === to || here.has(schema)) return false; // neither is shown, or a saved view hides it
      const real = model.schemas.find((s) => s.name === schema)?.tables.find((t) => t.name === name);
      out.set(nodeId(schema, name), { ...blank(schema, name), primaryKey: real?.primaryKey || [], stub: true });
      return true;
    });
    return { realEdges: kept, stubs: [...out.values()] };
  }, [model, tables, shownTables]);
  // What has a card: the tables on show and the stubs.
  const cards = useMemo(() => (stubs.length ? [...shownTables, ...stubs] : shownTables), [shownTables, stubs]);

  // Virtual FK records → ER relationship edges in the SAME shape real FKs use, so
  // they lay out and route identically. Tagged `virtual` (+ vfkId) so they can be
  // styled distinctly and deleted. Restricted to tables present in this schema —
  // the same gate real edges pass through.
  const virtualEdges = useMemo(() => {
    if (!vfks.length) return [];
    const named = (name) => shownTables.filter((t) => t.name === name);
    const out = [];
    for (const v of vfks) {
      // A stored link names tables only: with several schemas on show, a pair in one schema wins.
      const froms = named(v.from_table), tos = named(v.to_table);
      const from = froms.find((f) => tos.some((t) => t.schema === f.schema)) || froms[0];
      const to = tos.find((t) => t.schema === from?.schema) || tos[0];
      if (!from || !to) continue; // endpoint not in this schema view
      const col = from.columns.find((c) => c.name === v.from_column);
      out.push({
        id: `vfk:${v.id}`,
        vfkId: v.id,
        virtual: true,
        fromSchema: from.schema,
        fromTable: from.name,
        fromColumns: [v.from_column],
        toSchema: to.schema,
        toTable: to.name,
        toColumns: [v.to_column],
        onDelete: null,
        onUpdate: null,
        kind: from.name === to.name ? 'self' : 'one-to-many',
        optional: col ? col.nullable : false,
      });
    }
    return out;
  }, [vfks, shownTables]);

  // Merge real + virtual into ONE edge set that feeds layout, geometry and render.
  const edges = useMemo(
    () => [...realEdges, ...virtualEdges].map((e) => (e.fromSchema === e.toSchema ? e : { ...e, crossing: true })),
    [realEdges, virtualEdges],
  );

  // The mode feeds the layout too: a keys-only card is shorter, so the whole
  // diagram re-packs tighter rather than keeping holes where columns used to be.
  // When the shown tables span more than one schema, cluster each schema into
  // its own box rather than force-mixing them into a hairball. `clusters` is
  // empty for a single-schema diagram, so the rest of the component is
  // unaffected.
  const schemaSpan = useMemo(
    () => new Set(shownTables.map((t) => t.schema ?? '')).size,
    [shownTables],
  );
  const { positions, clusters } = useMemo(() => {
    if (schemaSpan > 1) {
      const r = layoutMultiSchema(cards, edges, { displayMode });
      return { positions: r.positions, clusters: r.clusters };
    }
    return { positions: layoutSchema(cards, edges, { displayMode }).positions, clusters: [] };
  }, [cards, edges, displayMode, schemaSpan]);

  /* ---- manual layout (drag to arrange; persisted per schema) ---- */
  const layoutKey = posKey(model, schemaName);
  const [overrides, setOverrides] = useState(() => loadPositions(layoutKey));
  const [gridSnap, setGridSnap] = useState(false);
  const [locked, setLocked] = useState(false);

  // Layout undo. Dragging used to be destructive — there was no way back to an
  // arrangement you liked except rebuilding it by hand. The stack holds whole
  // override maps (small, and they cannot desynchronise the way diffs can).
  const historyRef = useRef(createLayoutHistory());
  // The stack itself lives in a ref (it must not re-create handlers on every
  // drag frame), so its enabled-ness is mirrored into state for the buttons.
  const [histState, setHistState] = useState({ canUndo: false, canRedo: false });
  // Guides shown while a single node is dragged near another's edge.
  const [guides, setGuides] = useState([]);
  // Which ER notation to draw. Not cosmetic: IDEF1X and crow's foot make
  // different claims about the same relationship.
  const [notation, setNotation] = useState(() => {
    try { return localStorage.getItem('bbf_erd_notation') || 'crowsfoot'; } catch { return 'crowsfoot'; }
  });
  useEffect(() => { try { localStorage.setItem('bbf_erd_notation', notation); } catch { /* private mode */ } }, [notation]);
  const [notationOpen, setNotationOpen] = useState(false);
  // Right-click menu on a node: { x, y, table }.
  const [ctxMenu, setCtxMenu] = useState(null);

  // Reload saved positions when the visible schema changes.
  useEffect(() => { setOverrides(loadPositions(layoutKey)); }, [layoutKey]);
  // Persist whenever the user's manual positions change.
  useEffect(() => { if (!dragging()) savePositions(layoutKey, overrides); }, [layoutKey, overrides, drops]);

  // Node-drag position writes go into the active view's overrides when a view is
  // selected (so views keep their own arrangement), else into the base store.
  const updateNodeOverrides = useCallback((fn) => {
    if (activeViewRef.current) mutateMeta('overrides', (o) => fn(o || {}));
    else setOverrides(fn);
  }, [mutateMeta]);

  // Effective positions = auto-layout with any manual overrides applied (the
  // active view's overrides when one is selected, the base overrides otherwise).
  const overridesEff = useMemo(() => (activeViewDef ? (activeViewDef.overrides || {}) : overrides), [activeViewDef, overrides]);
  const positionsEff = useMemo(() => {
    const out = {};
    for (const id in positions) {
      out[id] = overridesEff[id] ? { ...positions[id], x: overridesEff[id].x, y: overridesEff[id].y } : positions[id];
    }
    return out;
  }, [positions, overridesEff]);
  const posRef = useRef(positionsEff);
  posRef.current = positionsEff;
  // Mirrored so the history handlers read the CURRENT overrides without being
  // re-created on every drag frame.
  const overridesEffRef = useRef(overridesEff);
  overridesEffRef.current = overridesEff;

  const syncHist = useCallback(() => {
    const h = historyRef.current;
    setHistState({ canUndo: h.canUndo(), canRedo: h.canRedo() });
  }, []);

  /* ---- align / distribute / undo ------------------------------------------
     Dragging gets a diagram roughly right and never exactly right; these are
     the last 10% every other diagramming tool has. Each one snapshots first so
     it can be undone in a single step. */
  const selectedIds = useMemo(
    () => [...selected].filter((id) => positionsEff[id]),
    [selected, positionsEff],
  );

  const applyPatch = useCallback((patch) => {
    if (!patch || !Object.keys(patch).length) return;
    historyRef.current.push(overridesEffRef.current);
    updateNodeOverrides((prev) => ({ ...prev, ...patch }));
    syncHist();
  }, [updateNodeOverrides, syncHist]);

  const doAlign = useCallback((mode) => {
    applyPatch(alignNodes(posRef.current, selectedIds, mode));
  }, [applyPatch, selectedIds]);

  const doDistribute = useCallback((axis) => {
    applyPatch(distributeNodes(posRef.current, selectedIds, axis));
  }, [applyPatch, selectedIds]);

  const doGrid = useCallback(() => {
    // With nothing selected, tidy the whole diagram rather than doing nothing.
    const ids = selectedIds.length >= 2 ? selectedIds : Object.keys(posRef.current);
    applyPatch(gridArrange(posRef.current, ids));
  }, [applyPatch, selectedIds]);

  const undoLayout = useCallback(() => {
    const prev = historyRef.current.undo(overridesEffRef.current);
    if (prev) { updateNodeOverrides(() => prev); syncHist(); }
  }, [updateNodeOverrides, syncHist]);

  const redoLayout = useCallback(() => {
    const next = historyRef.current.redo(overridesEffRef.current);
    if (next) { updateNodeOverrides(() => next); syncHist(); }
  }, [updateNodeOverrides, syncHist]);

  // Undo / redo (Ctrl+Z / Ctrl+Shift+Z by default — the same remappable edit.undo
  // and edit.redo the rest of the app uses) while the diagram has focus. Scoped
  // to this component so it cannot steal the shortcut from a text field. The whole
  // component, toolbar included: a button just clicked still holds the focus.
  const rootRef = useRef(null);
  const keymap = useKeymap();
  useEffect(() => {
    const onKey = (e) => {
      const command = resolveCommand(keymap, chordFromEvent(e), 'diagram');
      if (command !== 'edit.undo' && command !== 'edit.redo') return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (!rootRef.current?.contains(document.activeElement) && document.activeElement !== document.body) return;
      e.preventDefault();
      (command === 'edit.redo' ? redoLayout : undoLayout)();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undoLayout, redoLayout, keymap]);

  // Canvas bounds grow to contain dragged-out nodes and notes (PNG export captures the element box).
  const bounds = useMemo(() => {
    let w = 0, h = 0;
    for (const id in positionsEff) { const p = positionsEff[id]; w = Math.max(w, p.x + p.w); h = Math.max(h, p.y + p.h); }
    for (const nt of notesEff) { w = Math.max(w, nt.x + nt.w); h = Math.max(h, nt.y + nt.h); }
    return { w: w + 80, h: h + 80 };
  }, [positionsEff, notesEff]);

  /* ---- pan / zoom ---- */
  const viewportRef = useRef(null);
  const canvasRef = useRef(null);   // the transformed world canvas — captured for PNG export
  const exportRef = useRef(null);   // Export Image dropdown wrapper (outside-click close)
  const [zoom, setZoom] = useState(kept?.zoom ?? DEFAULT_ZOOM);
  const [pan, setPan] = useState(kept?.pan ?? { x: 40, y: 40 });
  useEffect(() => { places.set(placeKey, { schemaName, zoom, pan }); }, [placeKey, schemaName, zoom, pan]);
  const [vpSize, setVpSize] = useState({ w: 0, h: 0 });
  const [isPanning, setIsPanning] = useState(false);
  const panState = useRef(null);
  // Mirror zoom/pan so zoom handlers can compute the next pan from the current
  // values and set both states FLATLY. Calling setPan inside a setZoom updater
  // double-applies under StrictMode (the updater re-runs), drifting the view.
  const zoomRef = useRef(zoom); zoomRef.current = zoom;
  const panRef = useRef(pan); panRef.current = pan;
  // Last focus-request nonce we've centered on — so the focus effect fires once
  // per tree-click, not on every drag frame (positionsEff identity churns while
  // dragging). Mirrored ref lets frameDefault yield to a still-pending focus.
  const focusNonceRef = useRef(null);
  const focusReqRef = useRef(focusRequest); focusReqRef.current = focusRequest;

  // Track viewport size in state (not via ref-during-render) so the minimap's
  // view rectangle stays correct across resizes.
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setVpSize({ w: width, h: height });
    });
    ro.observe(vp);
    return () => ro.disconnect();
  }, []);

  // A jump of the view (zoom, fit, minimap) glides; a drag must stay under the
  // pointer, so it never does.
  const glideTimer = useRef(0);
  const glide = useCallback((ms = 180) => {
    const el = canvasRef.current;
    if (!el) return;
    clearTimeout(glideTimer.current);
    el.style.transition = ms ? `transform ${ms}ms var(--ease)` : '';
    if (ms) glideTimer.current = setTimeout(() => { el.style.transition = ''; }, ms + 40);
  }, []);
  useEffect(() => () => clearTimeout(glideTimer.current), []);

  // True fit-all (the "Fit" button). Reads the latest effective positions from a
  // ref so it works right after auto-arrange clears overrides. Never below a
  // readable floor: a 100+ table schema shouldn't frame at ~4% (a dot-cloud); if
  // content is larger than the viewport at the floor, the user pans / minimaps.
  const fit = useCallback(() => {
    const vp = viewportRef.current;
    const ps = Object.values(posRef.current);
    if (!vp || !ps.length) return;
    let w = 0, h = 0;
    ps.forEach((p) => { w = Math.max(w, p.x + p.w); h = Math.max(h, p.y + p.h); });
    w += 80; h += 80;
    const z = Math.max(MIN_ZOOM, Math.min(vp.clientWidth / w, vp.clientHeight / h, 1.4) * 0.92);
    glide(260);
    setZoom(z);
    setPan({ x: (vp.clientWidth - w * z) / 2, y: (vp.clientHeight - h * z) / 2 });
  }, [glide]);

  // Smart default framing: open at a readable zoom (~0.30) centered on the
  // densest cluster instead of fitting all 135 tables into an unreadable field.
  const frameDefault = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || !Object.keys(posRef.current).length) return;
    // Yield to a pending tree-click focus for this schema so we don't override
    // its centering with the generic densest-cluster frame.
    const fr = focusReqRef.current;
    if (fr?.name && fr.nonce !== focusNonceRef.current &&
        (everySchema || (fr.schema || schemaName) === schemaName)) return;
    // Small schemas (or any schema whose fit-all is already readable): frame the
    // whole diagram at column-detail zoom — a 6-table DB should open like
    // DataGrip, full cards visible, not a 30% partial "map" frame. Only large
    // schemas fall through to the densest-cluster frame below.
    const ps = Object.values(posRef.current);
    let w = 0, h = 0;
    ps.forEach((p) => { w = Math.max(w, p.x + p.w); h = Math.max(h, p.y + p.h); });
    w += 80; h += 80;
    const fitZ = Math.min(vp.clientWidth / w, vp.clientHeight / h, 1.4) * 0.92;
    if (ps.length <= 14 || fitZ >= DETAIL_ZOOM) {
      // At least DETAIL_ZOOM so column cards render; center on the content.
      // Capping at 1 left a small schema marooned in an ocean of empty canvas —
      // a 5-table database should fill the screen, so allow zooming IN to fit.
      const z = Math.min(Math.max(fitZ, DETAIL_ZOOM), 1.4);
      setZoom(z);
      setPan({ x: (vp.clientWidth - w * z) / 2, y: (vp.clientHeight - h * z) / 2 });
      return;
    }
    const c = densestCenter(posRef.current);
    const z = clamp(DEFAULT_ZOOM, MIN_ZOOM, 1);
    setZoom(z);
    setPan({ x: vp.clientWidth / 2 - c.x * z, y: vp.clientHeight / 2 - c.y * z });
  }, [schemaName, everySchema]);

  // Frame the schema on first render (and whenever the schema changes) at the
  // readable default — the standard "here's the interesting part" intro.
  // Also re-frame when the detail level changes: keys-only cards are much
  // shorter, so the diagram re-packs and the old zoom leaves it stranded.
  // And when the columns of a schema arrive, which changes every card's height.
  const keepFrame = useRef(!!kept);
  useEffect(() => {
    if (keepFrame.current) { keepFrame.current = false; return undefined; }
    const r = requestAnimationFrame(frameDefault);
    return () => cancelAnimationFrame(r);
  }, [frameDefault, schemaName, displayMode, pending]);

  // Re-run the automatic layout, discarding manual positions, then fit-all so the
  // freshly arranged whole is visible.
  const autoArrange = useCallback(() => {
    updateNodeOverrides(() => ({}));
    requestAnimationFrame(() => requestAnimationFrame(fit));
  }, [fit, updateNodeOverrides]);

  // Focus a table requested from the explorer tree: switch schema if needed,
  // select it, and center the viewport on it.
  useEffect(() => {
    if (!focusRequest?.name) return;
    // Already handled this focus (nonce) — don't re-center on unrelated
    // positionsEff churn (e.g. dragging another node, auto-arrange, resize).
    if (focusRequest.nonce === focusNonceRef.current) return;
    if (focusRequest.schema && !everySchema && focusRequest.schema !== schemaName && schemaNames.includes(focusRequest.schema)) {
      setSchemaName(focusRequest.schema);
      return; // layout rebuilds; this effect re-runs (nonce still unhandled) once positions exist
    }
    const wantedId = nodeId(focusRequest.schema || schemaName, focusRequest.name);
    const p = positionsEff[wantedId];
    if (!p || !vpSize.w) return; // positions not ready yet — retry when positionsEff updates
    focusNonceRef.current = focusRequest.nonce; // mark handled: center exactly once
    setSelected(new Set([wantedId]));
    glide(260);
    setPan({ x: vpSize.w / 2 - (p.x + p.w / 2) * zoomRef.current, y: vpSize.h / 2 - (p.y + p.h / 2) * zoomRef.current });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- zoom read via ref; centering gated by nonce, not pan/zoom
  }, [focusRequest, positionsEff, vpSize.w, schemaName, schemaNames, glide]);

  // Set an absolute zoom, keeping the viewport center fixed (used by the slider
  // and the 1:1 button so content stays put rather than scaling from top-left).
  const setZoomCentered = useCallback((value) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const cx = vp.clientWidth / 2, cy = vp.clientHeight / 2;
    const prev = zoomRef.current, p = panRef.current;
    const next = clamp(value, MIN_ZOOM, MAX_ZOOM);
    const scale = next / prev;
    glide(120);
    setZoom(next);
    setPan({ x: cx - scale * (cx - p.x), y: cy - scale * (cy - p.y) });
  }, [glide]);

  // Zoom toward the viewport center by a relative factor (the ± buttons).
  const zoomBy = useCallback((factor) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const cx = vp.clientWidth / 2, cy = vp.clientHeight / 2;
    const prev = zoomRef.current, p = panRef.current;
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, prev * factor));
    const scale = next / prev;
    glide();
    setZoom(next);
    setPan({ x: cx - scale * (cx - p.x), y: cy - scale * (cy - p.y) });
  }, [glide]);

  // Center the viewport on a world-space point (minimap click-to-jump).
  const jumpTo = useCallback((wx, wy) => {
    const vp = viewportRef.current;
    if (!vp) return;
    glide(260);
    setPan({ x: vp.clientWidth / 2 - wx * zoom, y: vp.clientHeight / 2 - wy * zoom });
  }, [zoom, glide]);

  /* ---- the canvas is a drop target for tables dragged out of the tree ---- */
  const [dropActive, setDropActive] = useState(false);

  const onCanvasDragOver = useCallback((e) => {
    if (!isObjectDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDropActive(true);
  }, []);

  /**
   * Add dropped tables to what the diagram shows.
   *
   * The ERD draws one schema at a time, and a saved view narrows that further,
   * so "add to the visible set" means two different things and the drop has to
   * do whichever applies: inside a view, the table joins the view's table list
   * at the point it was let go; outside one, every table of the schema is
   * already drawn, so the honest response is to take the user TO it rather than
   * draw a second copy of a table that is already on the canvas.
   */
  const onCanvasDrop = useCallback((e) => {
    if (!isObjectDrag(e)) return;
    e.preventDefault();
    setDropActive(false);
    const items = parseSelection(e.dataTransfer.getData(DRAG_MIME) || e.dataTransfer.getData('text/plain'));
    // A dragged column stands for its table: nobody drops a column on an ERD
    // hoping to see the column on its own.
    const names = [...new Set(items.map((i) => (i.type === 'column' ? i.table : i.name)).filter(Boolean))];
    if (!names.length) return;

    const here = new Map(tables.map((t) => [t.name.toLowerCase(), t]));
    const wanted = names.map((n) => here.get(String(n).toLowerCase())).filter(Boolean);

    if (!wanted.length) {
      // Not in the open schema. Switching to the one that owns it beats a toast:
      // the gesture said "show me this", and the ERD can only show one schema.
      const owner = model.schemas.find((s) => [...s.tables, ...s.views]
        .some((t) => names.some((n) => String(n).toLowerCase() === t.name.toLowerCase())));
      if (owner) {
        setSchemaName(owner.name);
        setSelected(new Set([...owner.tables, ...owner.views]
          .filter((t) => names.some((n) => String(n).toLowerCase() === t.name.toLowerCase()))
          .map((t) => nodeId(t.schema, t.name))));
      }
      else toast && toast(`${names[0]} is not in this database`, 'error');
      return;
    }

    // The drop point in world coordinates, so a table that becomes visible lands
    // where it was let go instead of wherever auto-layout happens to put it.
    // Finite-checked: a host that reports no pointer coordinates would otherwise
    // write NaN into the saved layout, and a NaN position never renders again.
    const rect = viewportRef.current?.getBoundingClientRect();
    const placed = rect && Number.isFinite(e.clientX) && Number.isFinite(e.clientY);
    const wx = placed ? (e.clientX - rect.left - pan.x) / zoom : 0;
    const wy = placed ? (e.clientY - rect.top - pan.y) / zoom : 0;

    const shownIds = new Set(shownTables.map((t) => nodeId(t.schema, t.name)));
    const added = wanted.filter((t) => !shownIds.has(nodeId(t.schema, t.name)));

    if (added.length) {
      // Only a saved view can hide a table of the open schema, so reaching here
      // means one is active — and mutateMeta routes the write into it.
      const ids = added.map((t) => nodeId(t.schema, t.name));
      mutateMeta('tables', (list) => [...(list || []), ...ids]);
      updateNodeOverrides((prev) => {
        const next = { ...prev };
        // Staggered: several tables dropped at once must not stack into one card.
        ids.forEach((id, i) => { next[id] = { x: Math.max(0, wx + i * 40), y: Math.max(0, wy + i * 40) }; });
        return next;
      });
      toast && toast(`Added ${ids.length} table${ids.length === 1 ? '' : 's'} to the diagram`, 'success');
    } else {
      const p = positionsEff[nodeId(wanted[0].schema, wanted[0].name)];
      if (p) jumpTo(p.x + p.w / 2, p.y + p.h / 2);
    }
    setSelected(new Set(wanted.map((t) => nodeId(t.schema, t.name))));
  }, [tables, shownTables, positionsEff, model, pan, zoom, jumpTo, mutateMeta, updateNodeOverrides, toast]);

  const onWheel = useCallback((e) => {
    if (e.target.closest?.('[data-own-scroll]')) return; // a panel over the canvas scrolls itself
    if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 50 && e.shiftKey === false) {
      // plain scroll → pan vertically/horizontally
      glide(0);
      setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
      return;
    }
    e.preventDefault();
    const rect = viewportRef.current.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const prev = zoomRef.current, p = panRef.current;
    // By how far the wheel turned, so a touchpad's many small steps add up to a
    // smooth zoom instead of a full notch each. A pinch arrives as ctrl + tiny steps.
    const dy = e.deltaY * (e.deltaMode === 1 ? 33 : 1) * (e.ctrlKey && Math.abs(e.deltaY) < 50 ? 6 : 1);
    const next = clamp(prev * clamp(Math.exp(-dy * 0.0012), 0.8, 1.25), MIN_ZOOM, MAX_ZOOM);
    const scale = next / prev;
    glide(120);
    setZoom(next);
    setPan({ x: mx - scale * (mx - p.x), y: my - scale * (my - p.y) });
  }, [glide]);

  // Wheel listener must be non-passive to allow preventDefault on zoom.
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [onWheel]);

  // Close the Export Image dropdown on outside click / Escape.
  useEffect(() => {
    if (!exportOpen) return;
    const onDown = (e) => { if (exportRef.current && !exportRef.current.contains(e.target)) setExportOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setExportOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [exportOpen]);

  // Close the Add-relationship popover on outside click / Escape.
  useEffect(() => {
    if (!relEditorOpen) return;
    const onDown = (e) => { if (relEditorRef.current && !relEditorRef.current.contains(e.target)) setRelEditorOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setRelEditorOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [relEditorOpen]);

  // Close the Views dropdown on outside click / Escape.
  useEffect(() => {
    if (!viewsOpen) return;
    const onDown = (e) => { if (viewsRef.current && !viewsRef.current.contains(e.target)) setViewsOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setViewsOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [viewsOpen]);

  // Begin dragging a node. Shift-click toggles multi-selection; otherwise the
  // clicked node (and any co-selected nodes) drag together.
  const startNodeDrag = (e, id) => {
    e.stopPropagation();
    if (e.shiftKey) {
      setSelected((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
      return;
    }
    if (locked) { setSelected(new Set([id])); return; }
    let sel = selected;
    if (!selected.has(id)) { sel = new Set([id]); setSelected(sel); }
    const items = [...sel]
      .map((tid) => { const pp = posRef.current[tid]; return pp ? { id: tid, ox: pp.x, oy: pp.y } : null; })
      .filter(Boolean);
    if (!items.some((it) => it.id === id)) { const pp = posRef.current[id]; if (pp) items.push({ id, ox: pp.x, oy: pp.y }); }
    historyRef.current.push(overridesEffRef.current);
    dragRef.current = { items, id, sx: e.clientX, sy: e.clientY, moved: false };
  };

  // Begin drag-linking a new virtual FK from a column row toward another column.
  // stopPropagation keeps this off the node-drag / pan paths (dedicated handle).
  // The temp line anchors at the source column's handle, converted screen→world
  // through the current pan/zoom so it tracks the exact row (DBeaver-style).
  const startRelDrag = (e, fromTable, fromColumn) => {
    e.stopPropagation();
    const vp = viewportRef.current;
    if (!vp) return;
    const hr = e.currentTarget.getBoundingClientRect();
    const vr = vp.getBoundingClientRect();
    const fx = ((hr.left + hr.width / 2) - vr.left - pan.x) / zoom;
    const fy = ((hr.top + hr.height / 2) - vr.top - pan.y) / zoom;
    setRelDrag({ fromTable, fromColumn, from: { x: fx, y: fy }, mx: fx, my: fy });
  };

  const onPointerDown = (e) => {
    if (e.target.closest(`.${styles.node}`)) return; // nodes start their own drag
    const rect = viewportRef.current.getBoundingClientRect();
    if (e.shiftKey) { // shift-drag on background = lasso select
      const x = e.clientX - rect.left, y = e.clientY - rect.top;
      setLasso({ x0: x, y0: y, x1: x, y1: y });
      return;
    }
    glide(0);
    panState.current = { x: e.clientX, y: e.clientY, px: pan.x, py: pan.y };
    setIsPanning(true);
    setSelected(new Set());
  };
  const onPointerMove = (e) => {
    if (relDrag) {
      const rect = viewportRef.current.getBoundingClientRect();
      const mx = ((e.clientX - rect.left) - pan.x) / zoom;
      const my = ((e.clientY - rect.top) - pan.y) / zoom;
      setRelDrag((r) => (r ? { ...r, mx, my } : r));
      return;
    }
    const nd = noteDragRef.current;
    if (nd) {
      const dx = (e.clientX - nd.sx) / zoom, dy = (e.clientY - nd.sy) / zoom;
      mutateMeta('notes', (arr) => (arr || []).map((n) => (n.id === nd.id ? { ...n, x: Math.max(0, nd.ox + dx), y: Math.max(0, nd.oy + dy) } : n)));
      return;
    }
    const d = dragRef.current;
    if (d) {
      const dx = (e.clientX - d.sx) / zoom, dy = (e.clientY - d.sy) / zoom;
      if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 3) d.moved = true;
      // Guides only make sense for a single node: with several selected the
      // user is moving a group, and snapping one member would shear it.
      let snap = null;
      if (d.items.length === 1 && !gridSnap) {
        const it = d.items[0];
        const box = posRef.current[it.id];
        if (box) {
          const g = alignmentGuides(posRef.current, it.id,
            { x: it.ox + dx, y: it.oy + dy, w: box.w, h: box.h });
          snap = g;
        }
      }
      setGuides(snap?.guides || []);

      updateNodeOverrides((prev) => {
        const next = { ...prev };
        for (const it of d.items) {
          let nx = it.ox + dx, ny = it.oy + dy;
          if (gridSnap) { nx = Math.round(nx / GRID) * GRID; ny = Math.round(ny / GRID) * GRID; }
          else if (snap && d.items.length === 1) { nx = snap.x; ny = snap.y; }
          next[it.id] = { x: Math.max(0, nx), y: Math.max(0, ny) };
        }
        return next;
      });
      return;
    }
    if (lasso) {
      const rect = viewportRef.current.getBoundingClientRect();
      setLasso((l) => ({ ...l, x1: e.clientX - rect.left, y1: e.clientY - rect.top }));
      return;
    }
    if (!panState.current) return;
    setPan({ x: panState.current.px + (e.clientX - panState.current.x), y: panState.current.py + (e.clientY - panState.current.y) });
  };
  const endPan = (e) => {
    if (relDrag) {
      const rd = relDrag;
      setRelDrag(null);
      // Hit-test the actual column row under the cursor in screen space (the temp
      // line's SVG is pointer-events:none, so it never intercepts). Dropping on
      // empty canvas, chrome, or the source table's own columns cancels.
      const hit = e && document.elementFromPoint(e.clientX, e.clientY)?.closest(`.${styles.col}`);
      if (hit && hit.dataset.table && hit.dataset.table !== rd.fromTable) {
        addRelationship({ fromTable: rd.fromTable, fromColumn: rd.fromColumn, toTable: hit.dataset.table, toColumn: hit.dataset.col });
      }
      return;
    }
    if (noteDragRef.current) { noteDragRef.current = null; setDrops((n) => n + 1); return; }
    const d = dragRef.current;
    if (d) {
      setGuides([]);
      // A click is not a layout change, so it must not leave an undo entry
      // behind — otherwise the first Ctrl+Z after clicking around does nothing.
      if (!d.moved) { historyRef.current.undo(overridesEffRef.current); syncHist(); setSelected(new Set([d.id])); }
      else syncHist();
      dragRef.current = null;
      setDrops((n) => n + 1);
      return;
    }
    if (lasso) {
      // Translate the screen rectangle to world space and select intersecting nodes.
      const wx0 = (Math.min(lasso.x0, lasso.x1) - pan.x) / zoom;
      const wy0 = (Math.min(lasso.y0, lasso.y1) - pan.y) / zoom;
      const wx1 = (Math.max(lasso.x0, lasso.x1) - pan.x) / zoom;
      const wy1 = (Math.max(lasso.y0, lasso.y1) - pan.y) / zoom;
      const picked = new Set();
      for (const t of shownTables) {
        const p = positionsEff[nodeId(t.schema, t.name)];
        if (p && p.x < wx1 && p.x + p.w > wx0 && p.y < wy1 && p.y + p.h > wy0) picked.add(nodeId(t.schema, t.name));
      }
      if (picked.size) setSelected(picked);
      setLasso(null);
      return;
    }
    panState.current = null;
    setIsPanning(false);
  };

  // Matching a table name OR any of its column names: "which tables have
  // customer_id" is the question a big schema actually provokes, and matching
  // only table names answered it with silence.
  const matches = useCallback(
    (name, table) => {
      const q = search.trim().toLowerCase();
      if (!q) return false;
      if (String(name).toLowerCase().includes(q)) return true;
      return (table?.columns || []).some((c) => String(c.name).toLowerCase().includes(q));
    },
    [search]
  );
  const matchCount = useMemo(
    () => (search.trim() ? shownTables.reduce((n, t) => n + (matches(t.name, t) ? 1 : 0), 0) : 0),
    [search, shownTables, matches]
  );

  // Viewport culling: only render on-screen cards (+ the selected one) so large
  // databases stay responsive. Null until the viewport is measured → render all.
  const visibleIds = useMemo(() => {
    if (!vpSize.w) return null;
    const view = { x: -pan.x / zoom, y: -pan.y / zoom, w: vpSize.w / zoom, h: vpSize.h / zoom };
    return visibleNodeIds(positionsEff, view);
  }, [positionsEff, pan, zoom, vpSize]);
  const isVisible = (id) => !visibleIds || visibleIds.has(id) || selected.has(id);

  // Highlight: edges touching a hovered or selected node drive edge emphasis;
  // the hovered node + its FK-neighbors stay lit while the rest dim.
  const highlightIds = useMemo(() => {
    const s = new Set(selected);
    if (hovered) s.add(hovered);
    return s;
  }, [selected, hovered]);
  const activeEdges = useMemo(() => {
    if (highlightIds.size === 0) return null;
    const set = new Set();
    edges.forEach((e) => { if (highlightIds.has(nodeId(e.fromSchema, e.fromTable)) || highlightIds.has(nodeId(e.toSchema, e.toTable))) set.add(e.id); });
    return set;
  }, [highlightIds, edges]);
  // On hover, keep the hovered table and everything it's related to lit; dim the rest.
  const neighborIds = useMemo(() => {
    if (!hovered) return null;
    const s = new Set([hovered]);
    edges.forEach((e) => {
      const a = nodeId(e.fromSchema, e.fromTable), b = nodeId(e.toSchema, e.toTable);
      if (a === hovered) s.add(b);
      if (b === hovered) s.add(a);
    });
    return s.size > 1 ? s : null; // related to nothing: nothing to pick out
  }, [hovered, edges]);

  // Precompute edge geometry once per layout change. Edge paths live in world
  // space (inside the pan/zoom transform), so they don't change on pan/hover —
  // memoizing here avoids recomputing every orthogonal path on those frequent
  // renders. Culling + hot/dim classes are applied cheaply in the render below.
  const edgeGeom = useMemo(() => {
    const byId = new Map(cards.map((t) => [nodeId(t.schema, t.name), t]));
    const sides = new Map(); // table → the sides its lines leave from
    const route = (e, side) => {
      const fromId = nodeId(e.fromSchema, e.fromTable);
      const toId = nodeId(e.toSchema, e.toTable);
      const from = positionsEff[fromId], to = positionsEff[toId];
      const ft = byId.get(fromId), tt = byId.get(toId);
      if (!from || !to || !ft || !tt) return null;
      const g = edgePath(from, to, {
        sy: rowOffset(ft, e.fromColumns?.[0], displayMode), ty: rowOffset(tt, e.toColumns?.[0], displayMode), side,
      });
      const pk = ft.primaryKey || [];
      const many = e.kind !== 'one-to-one';
      const dirOf = (at) => (at === 'right' ? 1 : -1);
      return {
        ...g, fromId, toId,
        e: { ...e, identifying: !!e.fromColumns?.length && e.fromColumns.every((c) => pk.includes(c)) },
        // The child end says nothing about how few there may be: no foreign key
        // demands that a parent has children.
        ends: (notation) => [
          endpointMarker({ many: false, optional: !!e.optional }, notation, { ...g.t, dx: dirOf(g.tSide), dy: 0, k: g.k }),
          endpointMarker({ many, optional: null }, notation, { ...g.s, dx: dirOf(g.sSide), dy: 0, k: g.k }),
        ],
      };
    };
    const own = (e) => e.fromTable === e.toTable && e.fromSchema === e.toSchema;
    const out = new Map();
    for (const e of edges) {
      if (own(e)) continue;
      const g = route(e);
      if (!g) continue;
      out.set(e.id, g);
      for (const [id, at] of [[g.fromId, g.sSide], [g.toId, g.tSide]]) sides.set(id, (sides.get(id) || new Set()).add(at));
    }
    // A table that refers to itself loops on the side its other lines leave free.
    for (const e of edges) {
      if (!own(e)) continue;
      const used = sides.get(nodeId(e.fromSchema, e.fromTable));
      const g = route(e, used?.has('right') && !used.has('left') ? 'left' : 'right');
      if (g) out.set(e.id, g);
    }
    return edges.map((e) => out.get(e.id)).filter(Boolean);
  }, [edges, positionsEff, cards, displayMode]);

  // While a comparison is on show, what did not change is faded, so what did is
  // easy to find. When nothing on screen changed, nothing is faded.
  const fading = !!diffColors && shownTables.some((t) => diffColors[nodeId(t.schema, t.name)]);
  const unchanged = (id) => fading && !diffColors[id];

  // Level-of-detail: at a low zoom the full column lists are unreadable noise, so
  // nodes collapse to filled "map" cards (see the node render below). Above the
  // threshold the full DataGrip-style cards return. Keeps 100+ tables browsable.
  const showDetail = zoom >= DETAIL_ZOOM;
  // Dashes and colour fades on hundreds of curves cost ten times what moving a table does.
  const calm = !showDetail && edgeGeom.length > MANY_EDGES;

  // ── ERD image export ──────────────────────────────────────────────────────
  const fileBase = `${model.database || 'schema'}_${everySchema ? 'all' : schemaName}`.replace(/[^\w.-]+/g, '_');

  // Built from node positions + edge geometry, not from what is on screen, so the
  // whole diagram exports whatever the current pan and zoom.
  const exportAs = async (kind) => {
    setExportOpen(false);
    try {
      const svg = new Blob([buildErdSvg(cards, positionsEff, edgeGeom, resolveErdPalette(), { colors: colorsShown, notes: notesEff, notation, displayMode })], { type: 'image/svg+xml;charset=utf-8' });
      downloadErdBlob(kind === 'PNG' ? await svgToPng(svg) : svg, `${fileBase}.${kind.toLowerCase()}`);
      toast && toast(kind === 'PNG' ? 'Diagram exported as PNG' : 'Diagram exported as SVG', 'success');
    } catch (err) {
      console.error(`${kind} export failed`, err);
      toast && toast(kind === 'PNG' ? 'PNG export failed' : 'SVG export failed', 'error');
    }
  };

  /* ---- DDL from the diagram ----------------------------------------------
     The reverse direction already existed (edit a table, preview the migration).
     Going the other way — read the diagram, take the SQL that would recreate it
     — needed the schema-export screen, which is a long way round from "I want
     this table's DDL". */
  const copyDdl = useCallback((tables) => {
    try {
      const list = (tables || []).filter((t) => t && t.kind !== 'view');
      if (!list.length) { toast && toast('Nothing to generate DDL for', 'error'); return; }
      const sql = schemaToSQL(
        { schemas: [...new Set(list.map((t) => t.schema))].map((name) => ({ name, tables: list.filter((t) => t.schema === name), views: [] })) },
        model?.engine || 'postgresql',
      );
      navigator.clipboard?.writeText(sql);
      toast && toast(`DDL for ${list.length} table${list.length === 1 ? '' : 's'} copied`, 'success');
    } catch (err) {
      console.error('DDL generation failed', err);
      toast && toast('Could not generate DDL', 'error');
    }
  }, [model, toast]);

  /* ---- print / PDF --------------------------------------------------------
     The diagram lives inside a panned, zoomed, virtualised viewport, so the
     browser's own print would capture whatever happens to be on screen. Print
     the exported SVG instead: it contains every table at true size regardless
     of the current view, and "Save as PDF" in the print dialog is then a real
     vector PDF rather than a screenshot. */
  const printDiagram = useCallback(() => {
    try {
      const svg = buildErdSvg(cards, positionsEff, edgeGeom, resolveErdPalette(), { colors: colorsShown, notes: notesEff, notation, displayMode });
      printDocument(`<!DOCTYPE html><html><head><title>${fileBase}</title><style>
        @page { size: A3 landscape; margin: 10mm; }
        html, body { margin: 0; padding: 0; background: #fff; }
        /* Fit the whole diagram to the sheet. Scrolling on paper is not a thing,
           and a table cropped off the edge is a table the reader never sees. */
        svg { display: block; width: 100%; height: auto; max-width: 100%; }
        .cap { font: 12px system-ui, sans-serif; color: #475569; margin: 0 0 6px; }
      </style></head><body>
        <p class="cap">${fileBase} &mdash; ${shownTables.length} tables</p>
        ${svg}
      </body></html>`);
    } catch (err) {
      console.error('print failed', err);
      toast && toast('Could not build the printable diagram', 'error');
    }
  }, [shownTables, cards, positionsEff, edgeGeom, colorsShown, notesEff, notation, displayMode, fileBase, toast]);

  // Columns available for a given table name — feeds the popover's column pickers
  // straight from the tables the diagram already has.
  const columnsOf = useCallback(
    (tableName) => { const t = tables.find((x) => x.name === tableName); return t ? t.columns : []; },
    [tables]
  );

  // Create a virtual relationship, then refresh so it joins the edge set. Called
  // with no args from the popover (reads vForm) OR with an explicit spec from a
  // canvas drag-link ({fromTable,fromColumn,toTable,toColumn}) — one code path.
  const addRelationship = useCallback(async (spec) => {
    const { fromTable, fromColumn, toTable, toColumn } = spec && spec.fromTable ? spec : vForm;
    if (!connectionId || !fromTable || !fromColumn || !toTable || !toColumn) return;
    const res = await api.addVirtualFk({ connectionId, database, fromTable, fromColumn, toTable, toColumn });
    if (res && res.success) {
      if (!spec || !spec.fromTable) setVForm({ fromTable: '', fromColumn: '', toTable: '', toColumn: '' });
      await reloadVfks();
      toast && toast('Virtual relationship added', 'success');
    } else {
      toast && toast((res && res.error) || 'Could not add relationship', 'error');
    }
  }, [vForm, connectionId, database, reloadVfks, toast]);

  // Remove a virtual relationship by its stored id, then refresh.
  const deleteRelationship = useCallback(async (id) => {
    const res = await api.deleteVirtualFk(id);
    if (res && res.success) {
      await reloadVfks();
      toast && toast('Virtual relationship removed', 'success');
    } else {
      toast && toast((res && res.error) || 'Could not remove relationship', 'error');
    }
  }, [reloadVfks, toast]);

  // What a card or a line can ask for. One object that never changes, so handing
  // it down does not redraw them.
  const act = useRef({});
  act.current = {
    hover, startNodeDrag, startRelDrag, edit: setEditing, unlink: deleteRelationship,
    menu: (e, t) => { const id = nodeId(t.schema, t.name); if (!selected.has(id)) setSelected(new Set([id])); setCtxMenu({ x: e.clientX, y: e.clientY, table: t }); },
  };

  /* ---- sticky notes ---- */
  const addNote = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const z = zoomRef.current, p = panRef.current;
    const id = `n${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
    const x = Math.max(0, (vp.clientWidth / 2 - p.x) / z - 90);
    const y = Math.max(0, (vp.clientHeight / 2 - p.y) / z - 45);
    mutateMeta('notes', (arr) => [...(arr || []), { id, x, y, w: 180, h: 90, text: '', color: 'orange' }]);
    setEditingNote(id);
  }, [mutateMeta]);

  const deleteNote = useCallback((id) => {
    mutateMeta('notes', (arr) => (arr || []).filter((n) => n.id !== id));
    setEditingNote((cur) => (cur === id ? null : cur));
  }, [mutateMeta]);

  const commitNoteText = useCallback((id, text) => {
    mutateMeta('notes', (arr) => (arr || []).map((n) => (n.id === id ? { ...n, text } : n)));
    setEditingNote(null);
  }, [mutateMeta]);

  const setNoteColor = useCallback((id, color) => {
    mutateMeta('notes', (arr) => (arr || []).map((n) => (n.id === id ? { ...n, color } : n)));
  }, [mutateMeta]);

  // Drag a note by its header — same viewport-move mechanics as table nodes.
  const startNoteDrag = (e, nt) => {
    e.stopPropagation();
    noteDragRef.current = { id: nt.id, ox: nt.x, oy: nt.y, sx: e.clientX, sy: e.clientY };
  };

  /* ---- table colors ---- */
  const setTableColor = useCallback((id, color) => {
    mutateMeta('colors', (c) => {
      const next = { ...(c || {}) };
      if (color) next[id] = color; else delete next[id];
      return next;
    });
  }, [mutateMeta]);

  /* ---- named views (subject areas) ---- */
  const selectView = useCallback((name) => {
    setActiveView(name);
    setViewsOpen(false);
    setSelected(new Set());
    requestAnimationFrame(() => requestAnimationFrame(fit));
  }, [fit]);

  const saveView = useCallback(async () => {
    const name = (await askText({ title: 'Name this view', placeholder: 'e.g. Billing subject area', confirmLabel: 'Save' }) || '').trim();
    if (!name) return;
    const picked = selected.size ? shownTables.filter((t) => selected.has(nodeId(t.schema, t.name))) : shownTables;
    const ids = picked.map((t) => nodeId(t.schema, t.name));
    // Capture the exact effective positions so the view reproduces this arrangement.
    const ovr = {};
    for (const id of ids) { const p = positionsEff[id]; if (p) ovr[id] = { x: p.x, y: p.y }; }
    setMeta((m) => ({ ...m, views: { ...m.views, [name]: { tables: ids, overrides: ovr, colors: colorsEff, notes: notesEff } } }));
    selectView(name);
  }, [selected, shownTables, positionsEff, colorsEff, notesEff, selectView]);

  const deleteView = useCallback((name) => {
    setMeta((m) => { const views = { ...m.views }; delete views[name]; return { ...m, views }; });
    if (activeViewRef.current === name) selectView(null);
  }, [selectView]);

  if (tables.length === 0) {
    // This returns BEFORE the toolbar, so the schema picker up there is not on
    // screen. Without these buttons an empty schema is a dead end, and the
    // tables are usually one click away in another schema.
    const elsewhere = model.schemas.filter((s) => s.name !== schemaName
      && (s.tables?.length || 0) + (s.views?.length || 0) > 0);
    // relationalModel falls back to the literal string 'database' when the
    // connection names none, so printing it reads as a real database called
    // "database". (A database genuinely named that is indistinguishable here —
    // an acceptable trade for not showing a placeholder as a name.)
    const named = model.database && model.database !== 'database' ? model.database : null;
    return (
      <div className={styles.emptyState}>
        <div>No tables or views in <strong>{schemaName}</strong>{named ? <> of <strong>{named}</strong></> : null}.</div>
        {elsewhere.length > 0 ? (
          <>
            <div>They are in another schema:</div>
            <div className="u-display-flex u-flex-wrap-wrap u-gap-6px u-justify-content-center">
              {elsewhere.map((s) => (
                <button key={s.name} className="btn" onClick={() => setSchemaName(s.name)}>
                  {s.name} ({(s.tables?.length || 0) + (s.views?.length || 0)})
                </button>
              ))}
            </div>
          </>
        ) : named ? (
          <div>Nothing in any schema of <strong>{named}</strong>. If that is not the database you meant, change it in Databases → Manage → Edit.</div>
        ) : (
          // The connection names no database at all, so the server connected to
          // its own default — which is why every schema looks empty.
          <div>
            This connection has <strong>no database name set</strong>, so it opened the server&apos;s default one.
            Set the database in Databases → Manage → Edit.
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={styles.root} ref={rootRef}>
      {compareOverlay && (
        <div className={styles.compareBar} role="status">
          <span className={styles.compareDot} data-c="green" /> Only here
          <span className={styles.compareDot} data-c="red" /> Only in the other schema
          <span className={styles.compareDot} data-c="orange" /> Columns differ
          <span className={styles.compareSummary}>{compareOverlay.summary}</span>
          <button className={styles.compareClose} onClick={() => onClearCompare && onClearCompare()}
            title="Clear the comparison overlay and go back to your own table colours">
            <X size={13} /> Clear
          </button>
        </div>
      )}
      <div className={styles.toolbar}>
        {schemaNames.length > 1 && (
          <>
            <select className={styles.schemaSelect} value={schemaName} onChange={(e) => setSchemaName(e.target.value)}>
              {(manySchemas || everySchema) && <option value={ALL_SCHEMAS}>All schemas</option>}
              {schemaNames.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            <span className={styles.divider} />
          </>
        )}
        <div className={styles.searchBox}>
          <Search size={13} />
          <input placeholder="Find table or column…" value={search} onChange={(e) => setSearch(e.target.value)} />
          {search.trim() && <span className={styles.resultCount}>{matchCount}</span>}
        </div>

        <span className={styles.spacer} />

        {/* How much of each table to draw. Entity level is how you read a
            200-table schema; all-columns is how you read one corner of it. */}
        <div className={styles.toolGroup} role="group" aria-label="Detail level">
          {[['all', 'All', 'Every column'],
            ['keys', 'Keys', 'Only primary, foreign and unique key columns'],
            ['entity', 'Entity', 'Table names only']].map(([m, label, hint]) => (
            <button
              key={m}
              className={`${styles.tBtn} ${displayMode === m ? styles.tBtnOn : ''}`}
              aria-pressed={displayMode === m}
              onClick={() => setDisplayMode(m)}
              title={hint}
            >
              {label}
            </button>
          ))}
        </div>

        <div className={styles.toolGroup}>
          <button className={`${styles.tBtn} ${showTypes ? styles.tBtnOn : ''}`} onClick={() => setShowTypes((v) => !v)} title="Toggle data types" disabled={displayMode === 'entity'}>
            Types
          </button>
          <button className={styles.tBtn} onClick={autoArrange} title="Auto-arrange (re-run layout, discard manual positions)"><Wand2 size={15} /></button>
          <button className={`${styles.tBtn} ${gridSnap ? styles.tBtnOn : ''}`} onClick={() => setGridSnap((v) => !v)} title="Snap to grid"><Grid3x3 size={15} /></button>
          <button className={`${styles.tBtn} ${locked ? styles.tBtnOn : ''}`} onClick={() => setLocked((v) => !v)} title={locked ? 'Nodes locked — click to unlock' : 'Lock node positions'}>
            {locked ? <Lock size={15} /> : <LockOpen size={15} />}
          </button>
        </div>

        <div className={styles.toolGroup}>
          <button className={styles.tBtn} onClick={undoLayout} disabled={!histState.canUndo}
            title="Undo the last layout change (Ctrl+Z)"><Undo2 size={15} /></button>
          <button className={styles.tBtn} onClick={redoLayout} disabled={!histState.canRedo}
            title="Redo (Ctrl+Shift+Z)"><Redo2 size={15} /></button>
        </div>

        <div className={styles.toolGroup} aria-label="Align and distribute">
          <button className={styles.tBtn} onClick={() => doAlign('left')} disabled={selected.size < 2}
            title="Align left edges"><AlignStartVertical size={15} /></button>
          <button className={styles.tBtn} onClick={() => doAlign('center')} disabled={selected.size < 2}
            title="Align horizontal centres"><AlignCenterVertical size={15} /></button>
          <button className={styles.tBtn} onClick={() => doAlign('right')} disabled={selected.size < 2}
            title="Align right edges"><AlignEndVertical size={15} /></button>
          <button className={styles.tBtn} onClick={() => doAlign('top')} disabled={selected.size < 2}
            title="Align top edges"><AlignLeft size={15} style={{ transform: 'rotate(90deg)' }} /></button>
          <button className={styles.tBtn} onClick={() => doAlign('middle')} disabled={selected.size < 2}
            title="Align vertical centres"><AlignCenterHorizontal size={15} /></button>
          <button className={styles.tBtn} onClick={() => doAlign('bottom')} disabled={selected.size < 2}
            title="Align bottom edges"><AlignRight size={15} style={{ transform: 'rotate(90deg)' }} /></button>
          <span className={styles.divider} />
          <button className={styles.tBtn} onClick={() => doDistribute('h')} disabled={selected.size < 3}
            title="Space evenly across (equal gaps)">&#8596;</button>
          <button className={styles.tBtn} onClick={() => doDistribute('v')} disabled={selected.size < 3}
            title="Space evenly down (equal gaps)">&#8597;</button>
          <button className={styles.tBtn} onClick={doGrid}
            title={selected.size >= 2 ? 'Pack the selection into a grid' : 'Pack every table into a grid'}>
            <LayoutGrid size={15} />
          </button>
        </div>

        <div className={[styles.toolGroup, 'u-position-relative'].filter(Boolean).join(' ')}>
          <button className={styles.tBtn} onClick={() => setNotationOpen((v) => !v)}
            title={`Relationship notation: ${notationHint(notation)}`}>
            <GitCompare size={15} /> {(NOTATIONS.find((n) => n.id === notation) || NOTATIONS[0]).label}
          </button>
          {notationOpen && (
            <div className={[styles.menu, 'u-top-100pct u-left-0'].filter(Boolean).join(' ')} role="menu">
              {NOTATIONS.map((n) => (
                <button key={n.id} role="menuitem"
                  className={`${styles.menuItem} ${n.id === notation ? styles.menuItemOn : ''}`}
                  onClick={() => { setNotation(n.id); setNotationOpen(false); }}>
                  <strong>{n.label}</strong>
                  <span className={styles.menuHint}>{n.hint}</span>
                </button>
              ))}
            </div>
          )}
          <button className={styles.tBtn} onClick={printDiagram}
            title="Print, or save as PDF from the print dialog"><Printer size={15} /></button>
        </div>

        {connectionId && (
          <>
            <span className={styles.divider} />
            <button className={styles.tBtn} onClick={() => setCreating(true)} title="Create a new table (CREATE TABLE)">
              <Plus size={15} /> New table
            </button>
            <div className={styles.relWrap} ref={relEditorRef}>
              <button
                className={`${styles.tBtn} ${relEditorOpen ? styles.tBtnOn : ''}`}
                onClick={() => setRelEditorOpen((o) => !o)}
                title="Add a virtual (logical) relationship the database doesn't enforce"
              >
                <Link2 size={15} /> Relationship
              </button>
              {relEditorOpen && (
                <div className={styles.relMenu} role="dialog" aria-label="Virtual relationships">
                  <div className={styles.relHead}>
                    <span className={styles.relTitle}>Add relationship</span>
                    <button className={styles.relClose} onClick={() => setRelEditorOpen(false)} title="Close (Esc)"><X size={14} /></button>
                  </div>
                  <p className={styles.relHint}>A logical foreign key — drawn on the diagram but not enforced by the database.</p>

                  <div className={styles.relForm}>
                    <div className={styles.relField}>
                      <label className={styles.relLabel}>Source</label>
                      <div className={styles.relPickers}>
                        <select
                          className={styles.relSelect}
                          value={vForm.fromTable}
                          onChange={(e) => setVForm((f) => ({ ...f, fromTable: e.target.value, fromColumn: '' }))}
                        >
                          <option value="">Table…</option>
                          {[...new Set(tables.map((t) => t.name))].map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                        <select
                          className={styles.relSelect}
                          value={vForm.fromColumn}
                          onChange={(e) => setVForm((f) => ({ ...f, fromColumn: e.target.value }))}
                          disabled={!vForm.fromTable}
                        >
                          <option value="">Column…</option>
                          {columnsOf(vForm.fromTable).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                        </select>
                      </div>
                    </div>

                    <div className={styles.relField}>
                      <label className={styles.relLabel}>Target</label>
                      <div className={styles.relPickers}>
                        <select
                          className={styles.relSelect}
                          value={vForm.toTable}
                          onChange={(e) => setVForm((f) => ({ ...f, toTable: e.target.value, toColumn: '' }))}
                        >
                          <option value="">Table…</option>
                          {[...new Set(tables.map((t) => t.name))].map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                        <select
                          className={styles.relSelect}
                          value={vForm.toColumn}
                          onChange={(e) => setVForm((f) => ({ ...f, toColumn: e.target.value }))}
                          disabled={!vForm.toTable}
                        >
                          <option value="">Column…</option>
                          {columnsOf(vForm.toTable).map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
                        </select>
                      </div>
                    </div>
                  </div>

                  <button
                    className={`btn btn-primary ${styles.relAdd}`}
                    onClick={() => addRelationship()}
                    disabled={!vForm.fromTable || !vForm.fromColumn || !vForm.toTable || !vForm.toColumn}
                  >
                    <Plus size={14} /> Add relationship
                  </button>

                  {vfks.length > 0 && (
                    <div className={styles.relList}>
                      <div className={styles.relListHead}>Virtual relationships</div>
                      {vfks.map((v) => (
                        <div key={v.id} className={styles.relRow}>
                          <span className={styles.relRowText}>
                            {v.from_table}.{v.from_column}
                            <ArrowRight size={11} className={styles.relRowArrow} />
                            {v.to_table}.{v.to_column}
                          </span>
                          <button
                            className={styles.relDel}
                            onClick={() => deleteRelationship(v.id)}
                            title="Remove this virtual relationship"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        <span className={styles.divider} />

        <div className={styles.toolGroup}>
          <button type="button" className={styles.tBtn} onClick={addNote} title="Add a sticky note">
            <StickyNote size={15} />
          </button>
          <div className={styles.relWrap} ref={viewsRef}>
            <button
              type="button"
              className={`${styles.tBtn} ${activeView || viewsOpen ? styles.tBtnOn : ''}`}
              onClick={() => setViewsOpen((o) => !o)}
              title={activeView ? `View: ${activeView}` : 'Named views (subject areas)'}
            >
              <Layers size={15} /> Views
            </button>
            {viewsOpen && (
              <div className={styles.viewsMenu} role="menu" aria-label="Views">
                <button
                  type="button"
                  className={`${styles.exportItem} ${!activeView ? styles.viewActive : ''}`}
                  onClick={() => selectView(null)}
                  role="menuitem"
                >
                  All tables
                </button>
                {Object.keys(meta.views).map((name) => (
                  <div key={name} className={styles.viewRow}>
                    <button
                      type="button"
                      className={`${styles.exportItem} ${styles.viewName} ${activeView === name ? styles.viewActive : ''}`}
                      onClick={() => selectView(name)}
                      role="menuitem"
                    >
                      {name}
                    </button>
                    <button
                      type="button"
                      className={styles.relDel}
                      onClick={() => deleteView(name)}
                      title="Delete this view"
                      aria-label={`Delete view ${name}`}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
                <button type="button" className={styles.exportItem} onClick={saveView} role="menuitem">
                  <Plus size={14} /> Save current as view…
                </button>
              </div>
            )}
          </div>
        </div>

        <span className={styles.divider} />

        <div className={styles.toolGroup}>
          <button className={styles.tBtn} onClick={() => zoomBy(0.83)} title="Zoom out"><ZoomOut size={15} /></button>
          <input
            className={styles.zoomSlider}
            type="range"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.01}
            value={zoom}
            onChange={(e) => setZoomCentered(Number(e.target.value))}
            title="Zoom"
            aria-label="Zoom level"
          />
          <span className={styles.zoomLabel}>{Math.round(zoom * 100)}%</span>
          <button className={styles.tBtn} onClick={() => zoomBy(1.2)} title="Zoom in"><ZoomIn size={15} /></button>
          <button className={styles.tBtn} onClick={fit} title="Fit to screen"><Maximize2 size={15} /></button>
          <button className={styles.tBtn} onClick={() => setZoomCentered(1)} title="Actual size (100%)">1:1</button>
        </div>

        <span className={styles.divider} />

        <div className={styles.exportWrap} ref={exportRef}>
          <button
            className={`${styles.tBtn} ${exportOpen ? styles.tBtnOn : ''}`}
            onClick={() => setExportOpen((o) => !o)}
            title="Export the diagram as an image"
          >
            <Download size={15} /> Export
          </button>
          {exportOpen && (
            <div className={styles.exportMenu} role="menu">
              <button className={styles.exportItem} onClick={() => exportAs('PNG')} role="menuitem">
                <ImageIcon size={14} /> PNG image
              </button>
              <button className={styles.exportItem} onClick={() => exportAs('SVG')} role="menuitem">
                <Code size={14} /> SVG vector
              </button>
            </div>
          )}
        </div>
      </div>

      <div
        ref={viewportRef}
        className={styles.viewport}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPan}
        onPointerLeave={endPan}
        data-testid="diagram-drop"
        onDragOver={onCanvasDragOver}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDropActive(false); }}
        onDrop={onCanvasDrop}
        style={dropActive
          ? { cursor: 'copy', outline: '2px dashed var(--accent-primary)', outlineOffset: '-3px' }
          : { cursor: isPanning ? 'grabbing' : 'grab' }}
      >
        {/* Without the affordance a drag over a canvas gives no sign it will be
            accepted, and people drop into the void. */}
        {dropActive && <div style={DROP_HINT_STYLE}>Drop to add to the diagram</div>}
        <div ref={canvasRef} className={styles.canvas} style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, width: bounds.w, height: bounds.h }}>
          {/* Lines stay visible however far the diagram is zoomed out. Many of them
              together are a tangle: thinner and fainter, until a table picks out its own. */}
          <svg className={`${styles.edges} ${calm ? styles.edgesCalm : ''}`} width={bounds.w} height={bounds.h}
            style={{ '--edge-w': Math.max(1.5, (edgeGeom.length > MANY_EDGES ? 0.7 : 1.1) / zoom).toFixed(1), '--edge-mix': edgeGeom.length > MANY_EDGES ? '38%' : undefined }}>
            {/* Schema clusters: a labelled box behind each schema's tables, so
                a cross-schema diagram reads as "these belong to public, those to
                audit" rather than one undifferentiated field of cards. Only
                present when the diagram spans more than one schema. */}
            {clusters.map((c) => (
              <g key={`cluster-${c.schema}`} className={styles.cluster} pointerEvents="none">
                <rect x={c.x} y={c.y} width={c.w} height={c.h} rx="10"
                  fill="var(--bg-surface, #161b22)" fillOpacity="0.35"
                  stroke="var(--border-color, #333)" strokeDasharray="6 5" />
                <text x={c.x + 14} y={c.y + 26} fill="var(--text-tertiary, #8b8f96)"
                  fontSize="15" fontWeight="600" letterSpacing="0.04em">
                  {c.schema || '(default)'}
                </text>
              </g>
            ))}
            {/* Alignment guides: the edge the dragged node has snapped to. */}
            {guides.map((g, i) => (
              <line key={`guide-${i}`}
                x1={g.axis === 'x' ? g.at : 0} x2={g.axis === 'x' ? g.at : bounds.w}
                y1={g.axis === 'y' ? g.at : 0} y2={g.axis === 'y' ? g.at : bounds.h}
                stroke="var(--accent, #b5bc38)" strokeWidth="1" strokeDasharray="4 4" opacity="0.9" />
            ))}
            {edgeGeom.map((g) => {
              // Cull edges with neither endpoint on screen.
              if (visibleIds && !visibleIds.has(g.fromId) && !visibleIds.has(g.toId)) return null;
              return (
                <Edge key={g.e.id} g={g} notation={notation} act={act} detail={showDetail}
                  hot={!!activeEdges?.has(g.e.id)} dim={activeEdges ? !activeEdges.has(g.e.id) : unchanged(g.fromId) && unchanged(g.toId)} />
              );
            })}
            {relDrag && (
              <line
                x1={relDrag.from.x} y1={relDrag.from.y} x2={relDrag.mx} y2={relDrag.my}
                stroke="var(--accent-primary)" strokeWidth={2} strokeDasharray="6 4"
              />
            )}
          </svg>

          {cards.map((t) => {
            const id = nodeId(t.schema, t.name);
            const p = positionsEff[id];
            if (!p) return null;
            if (!isVisible(id)) return null; // viewport culling
            const matched = matches(t.name, t);
            return (
              <TableCard key={id} t={t} id={id} x={p.x} y={p.y} w={p.w} h={p.h} act={act}
                zoom={showDetail ? 1 : zoom} showDetail={showDetail} displayMode={displayMode} showTypes={showTypes}
                dim={!!(neighborIds && !neighborIds.has(id) && !selected.has(id)) || !!(search.trim() && !matched)
                  || (unchanged(id) && !matched && !selected.has(id) && hovered !== id && !neighborIds?.has(id))}
                isSelected={selected.has(id)} matched={matched} query={search.trim().toLowerCase()}
                tint={colorsShown[id]} locked={locked} pending={pending} />
            );
          })}

          {notesEff.map((nt) => (
            <div
              key={nt.id}
              className={styles.note}
              style={{ left: nt.x, top: nt.y, width: nt.w, height: nt.h, '--note-tint': TINTS[nt.color] || TINTS.orange }}
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <div className={styles.noteHead} onPointerDown={(e) => startNoteDrag(e, nt)}>
                <span className={styles.noteSwatches}>
                  {TINT_KEYS.map((k) => (
                    <button
                      key={k}
                      type="button"
                      className={`${styles.noteSwatch} ${nt.color === k ? styles.noteSwatchOn : ''}`}
                      style={{ background: TINTS[k] }}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => setNoteColor(nt.id, k)}
                      title={`Note color: ${k}`}
                      aria-label={`Note color ${k}`}
                    />
                  ))}
                </span>
                <button
                  type="button"
                  className={styles.noteDel}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => deleteNote(nt.id)}
                  title="Delete note"
                  aria-label="Delete note"
                >
                  <X size={11} />
                </button>
              </div>
              {editingNote === nt.id ? (
                <textarea
                  className={styles.noteText}
                  autoFocus
                  defaultValue={nt.text}
                  onPointerDown={(e) => e.stopPropagation()}
                  onBlur={(e) => commitNoteText(nt.id, e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape') e.currentTarget.blur(); }}
                  aria-label="Note text"
                />
              ) : (
                <div className={styles.noteBody} onClick={() => setEditingNote(nt.id)}>
                  {nt.text || <span className={styles.notePlaceholder}>Click to edit…</span>}
                </div>
              )}
            </div>
          ))}
        </div>

        {lasso && (
          <div
            className={styles.lasso}
            style={{
              left: Math.min(lasso.x0, lasso.x1),
              top: Math.min(lasso.y0, lasso.y1),
              width: Math.abs(lasso.x1 - lasso.x0),
              height: Math.abs(lasso.y1 - lasso.y0),
            }}
          />
        )}

        {selected.size > 1 && <div className={styles.selCount}>{selected.size} selected</div>}

        {selected.size === 1 && positionsEff[[...selected][0]] && (() => {
          // Floating color-tag swatch row for the single selected table.
          const selId = [...selected][0];
          return (
            <div className={styles.colorBar} onPointerDown={(e) => e.stopPropagation()} role="toolbar" aria-label="Table color">
              <button
                type="button"
                className={`${styles.colorSwatch} ${!colorsEff[selId] ? styles.colorSwatchOn : ''}`}
                onClick={() => setTableColor(selId, null)}
                title="Default color"
                aria-label="Default color"
              >
                <X size={10} />
              </button>
              {TINT_KEYS.map((k) => (
                <button
                  key={k}
                  type="button"
                  className={`${styles.colorSwatch} ${colorsEff[selId] === k ? styles.colorSwatchOn : ''}`}
                  style={{ background: TINTS[k] }}
                  onClick={() => setTableColor(selId, k)}
                  title={`Color: ${k}`}
                  aria-label={`Color ${k}`}
                />
              ))}
            </div>
          );
        })()}

        <Minimap bounds={bounds} positions={positionsEff} pan={pan} zoom={zoom} vpSize={vpSize} onJump={jumpTo} />
        <Legend dashes={!calm} crossing={clusters.length ? crossingCount(edges) : null} />
        {clusters.length > 0 && <Couplings list={schemaCouplings(edges)} />}
      </div>

      {/* Right-click menu. The diagram was click-and-drag only, so every
          per-table action lived in a modal you had to know to double-click for. */}
      {ctxMenu && (
        <>
          <div className={styles.ctxBackdrop} onPointerDown={() => setCtxMenu(null)}
            onContextMenu={(e) => { e.preventDefault(); setCtxMenu(null); }} />
          <div className={styles.ctxMenu} role="menu"
            style={{ left: Math.min(ctxMenu.x, window.innerWidth - 240), top: Math.min(ctxMenu.y, window.innerHeight - 300) }}>
            <div className={styles.ctxTitle}>{ctxMenu.table.name}</div>
            <button role="menuitem" className={styles.ctxItem}
              onClick={() => { setEditing(ctxMenu.table); setCtxMenu(null); }}>
              <Code size={14} /> Edit table &amp; preview SQL
            </button>
            <button role="menuitem" className={styles.ctxItem}
              onClick={() => { copyDdl([ctxMenu.table]); setCtxMenu(null); }}>
              <Download size={14} /> Copy CREATE TABLE
            </button>
            {selected.size > 1 && (
              <button role="menuitem" className={styles.ctxItem}
                onClick={() => { copyDdl(shownTables.filter((t) => selected.has(nodeId(t.schema, t.name)))); setCtxMenu(null); }}>
                <Download size={14} /> Copy DDL for {selected.size} selected
              </button>
            )}
            <button role="menuitem" className={styles.ctxItem}
              onClick={() => { copyDdl(shownTables); setCtxMenu(null); }}>
              <Download size={14} /> Copy DDL for the whole diagram
            </button>
            <div className={styles.ctxSep} />
            <button role="menuitem" className={styles.ctxItem}
              onClick={() => { onOpenData && onOpenData(ctxMenu.table.name, null, ctxMenu.table.schema); setCtxMenu(null); }}
              disabled={!onOpenData}>
              <Table2 size={14} /> Browse data
            </button>
            <button role="menuitem" className={styles.ctxItem}
              onClick={() => {
                // Select this table and everything it is related to — the fastest
                // way to isolate one corner of a large schema.
                const id = nodeId(ctxMenu.table.schema, ctxMenu.table.name);
                const near = new Set([id]);
                for (const e of edges) {
                  const a = nodeId(e.fromSchema, e.fromTable), b = nodeId(e.toSchema, e.toTable);
                  if (a === id) near.add(b);
                  if (b === id) near.add(a);
                }
                setSelected(near);
                setCtxMenu(null);
              }}>
              <Link2 size={14} /> Select related tables
            </button>
            <div className={styles.ctxSep} />
            <button role="menuitem" className={styles.ctxItem}
              onClick={() => { doAlign('left'); setCtxMenu(null); }} disabled={selected.size < 2}>
              <AlignStartVertical size={14} /> Align selected left
            </button>
            <button role="menuitem" className={styles.ctxItem}
              onClick={() => { doGrid(); setCtxMenu(null); }}>
              <LayoutGrid size={14} /> Pack into a grid
            </button>
          </div>
        </>
      )}

      {editing && (
        <EditTableModal table={editing} dialect={model.engine} connectionId={connectionId} toast={toast} onClose={() => setEditing(null)} />
      )}
      {creating && (
        <EditTableModal
          create
          table={{ name: 'new_table', columns: [{ name: 'id', type: 'integer', nullable: false, isPk: true }], foreignKeys: [] }}
          dialect={model.engine}
          connectionId={connectionId}
          toast={toast}
          onClose={() => setCreating(false)}
        />
      )}

    </div>
  );
}

/** Dashes say "optional", or "virtual"; IDEF1X uses them for "non-identifying". */
function dashOf(e, notation) {
  if (e.virtual) return '4 5';
  return (dashesNonIdentifying(notation) ? !e.identifying : e.optional) ? '6 5' : undefined;
}

/**
 * One relationship. Redrawn only when its own line, state or notation changes:
 * dragging one table must not redraw every line of the diagram.
 */
const Edge = React.memo(function Edge({ g, notation, detail, hot, dim, act }) {
  const { e } = g;
  const dash = e.virtual ? styles.edgeDots : dashOf(e, notation) ? styles.edgeDash : undefined;
  const unlink = e.virtual ? (ev) => { ev.stopPropagation(); act.current.unlink(e.vfkId); } : undefined;
  return (
    <g className={`${styles.edge} ${e.virtual ? styles.edgeVirtual : ''} ${e.crossing ? styles.edgeCross : ''} ${hot ? styles.edgeHot : ''} ${dim ? styles.edgeDim : ''}`}>
      <path d={g.d} className={styles.edgeHit}
        onPointerDown={e.virtual ? (ev) => ev.stopPropagation() : undefined} onClick={unlink}>
        <title>{e.virtual ? 'Virtual relationship — click to remove'
          : `${e.crossing ? `${e.fromSchema}.` : ''}${e.fromTable}.${(e.fromColumns || []).join(', ')} → ${e.crossing ? `${e.toSchema}.` : ''}${e.toTable}.${(e.toColumns || []).join(', ')}`}</title>
      </path>
      {/* Zoomed out to name tiles, a marker is a smudge: the line alone. */}
      <path d={detail ? g.mid : g.d} className={dash} />
      {detail && <path d={g.stubs} />}
      {detail && g.ends(notation).map((m, i) => (
        <React.Fragment key={i}>
          {m.paths.map((d) => <path key={d} d={d} className={d.endsWith('Z') ? styles.edgeHollow : undefined} />)}
          {m.circles.map((c) => <circle key={c.x} cx={c.x} cy={c.y} r={c.r} className={c.fill ? styles.edgeSolid : styles.edgeHollow} />)}
          {m.labels.map((l) => <text key={l.text} x={l.x} y={l.y} className={styles.edgeText}>{l.text}</text>)}
        </React.Fragment>
      ))}
    </g>
  );
}, (a, b) => a.g.d === b.g.d && a.g.e.id === b.g.e.id && a.g.e.optional === b.g.e.optional && a.g.e.kind === b.g.e.kind
  && a.g.e.identifying === b.g.e.identifying && a.notation === b.notation && a.detail === b.detail && a.hot === b.hot && a.dim === b.dim);

/** One table. Takes its place as plain numbers, so only the table that moves is redrawn. */
const TableCard = React.memo(function TableCard({ t, id, x, y, w, h, zoom, showDetail, displayMode, showTypes, dim, isSelected, matched, query, tint, locked, pending, act }) {
  const isView = t.kind !== 'table';
  // User color tag: override the kind-accent custom property on this node
  // only, tinting the header/accent bar in both LOD modes.
  const tintVar = TINTS[tint];
  const tintStyle = tintVar ? { [isView ? '--accent-purple' : '--accent-blue']: tintVar } : null;
  const nodeProps = {
    className: `${styles.node} ${showDetail ? '' : styles.nodeCompact} ${dim ? styles.nodeDim : ''} ${isSelected ? styles.nodeSelected : ''} ${matched ? styles.nodeMatch : ''} ${locked ? '' : styles.nodeDraggable}`,
    onMouseEnter: () => act.current.hover(id),
    onMouseLeave: () => act.current.hover(null),
    onPointerDown: (e) => act.current.startNodeDrag(e, id),
    onDoubleClick: (e) => { e.stopPropagation(); act.current.edit(t); },
    onContextMenu: (e) => {
      e.preventDefault();
      e.stopPropagation();
      act.current.menu(e, t);
    },
    title: 'Double-click to edit (generates migration SQL) · right-click for more',
  };

  // Another schema's table, by name alone: nothing to open or change from here.
  if (t.stub) {
    const full = `${t.schema}.${t.name}`;
    return (
      <div {...nodeProps} className={`${nodeProps.className} ${styles.nodeStub}`} style={{ left: x, top: y, width: w, height: h }} title={full}
        onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
        <div className={styles.nodeHeader}>
          <span className={styles.nodeTitle} style={showDetail ? undefined : { fontSize: clamp(13 / zoom, 12, h * 0.6) }}>{full}</span>
        </div>
      </div>
    );
  }

  // ── Zoomed-out FILLED mini-card (Level of Detail) ──
  // A colored kind accent bar + the counter-scaled table name + a compact
  // stat line, vertically centered so a tile never looks bare. The font
  // counter-scales against zoom so names stay ~readable; at extreme
  // zoom-out the stat line drops away (name only). Full footprint kept so
  // the grid never reflows across the LOD threshold.
  if (!showDetail) {
    const screenH = h * zoom, screenW = w * zoom;
    // Show the stat line whenever the tile has room — thresholds tuned so
    // the ~30% default framing already reads as filled cards, not bare
    // name-only tiles. Below this the tile is too small for a second line.
    const showStats = screenH >= 28 && screenW >= 58;
    const nameCap = h * (showStats ? 0.4 : 0.62);
    const nameFs = Math.min(Math.max(13 / zoom, 12), nameCap, 88);
    const statsFs = Math.min(Math.max(10 / zoom, 9), h * 0.22, nameFs * 0.72);
    const barW = clamp(4 / zoom, 6, 36);
    const pad = Math.min(nameFs * 0.5, 18);
    const fkCount = (t.foreignKeys || []).length;
    const hasPk = (t.primaryKey || []).length > 0;
    return (
      <div {...nodeProps} style={{ left: x, top: y, width: w, height: h, ...tintStyle }}>
        <div className={`${styles.compactAccent} ${isView ? styles.compactAccentView : ''}`} style={{ width: barW }} />
        <div className={styles.compactMain} style={{ padding: `0 ${pad}px`, gap: statsFs * 0.35 }}>
          <div className={styles.compactName} style={{ fontSize: nameFs }}>{t.name}</div>
          {showStats && !pending && (
            <div className={styles.compactStats} style={{ fontSize: statsFs }}>
              {t.columns.length}c
              {fkCount > 0 && ` · ${fkCount} FK`}
              {hasPk && ' · PK'}
              {t.rowCount != null && ` · ${formatCount(t.rowCount)}`}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── Zoomed-in DataGrip-style detail card ──
  const shownCols = visibleColumns(t, displayMode);
  const visible = shownCols.slice(0, MAX_VISIBLE_ROWS);
  const hiddenCount = shownCols.length - visible.length;
  return (
    <div {...nodeProps} style={{ left: x, top: y, width: w, ...tintStyle }}>
      <div className={`${styles.nodeHeader} ${isView ? styles.nodeHeaderView : ''}`}>
        {isView ? <Eye size={13} /> : <Table2 size={13} />}
        <span className={styles.nodeTitle}>{t.name}</span>
        <span className={`${styles.typeBadge} ${isView ? styles.typeBadgeView : ''}`}>{isView ? 'VIEW' : 'TABLE'}</span>
        {t.rowCount != null && <span className={styles.rowCount}>{formatCount(t.rowCount)}</span>}
      </div>
      <div className={styles.nodeBody}>
        {visible.map((c) => (
          <div
            key={c.name}
            className={`${styles.col} ${query && String(c.name).toLowerCase().includes(query) ? styles.colMatch : ''}`}
            data-table={t.name}
            data-col={c.name}
          >
            <span className={styles.colIcons}>
              {c.isPk ? <KeyRound size={11} className={styles.iconPk} />
                : c.isFk ? <Link2 size={11} className={styles.iconFk} />
                : c.isUnique ? <Hash size={11} className={styles.iconUq} />
                : <span className={styles.iconBlank} />}
            </span>
            <span className={`${styles.colName} ${c.isPk ? styles.colNamePk : ''}`}>{c.name}</span>
            {c.isAutoIncrement
              ? <span className={styles.colFlag} title="auto-increment">AI</span>
              : c.default != null && String(c.default) !== ''
                ? <span className={styles.colFlag} title={`default: ${c.default}`}>=</span>
                : null}
            {showTypes && <span className={styles.colType}>{c.type}</span>}
            <span className={styles.colNull} title={c.nullable ? 'nullable' : 'NOT NULL'}>{c.nullable ? '' : '•'}</span>
            {!locked && (
              <span
                className={styles.fkHandle}
                title="Drag to another table's column to create a relationship"
                onPointerDown={(e) => act.current.startRelDrag(e, t.name, c.name)}
              />
            )}
          </div>
        ))}
        {hiddenCount > 0 && <div className={styles.colMore}>+{hiddenCount} more columns</div>}
      </div>
      <KeysFooter table={t} />
    </div>
  );
});

/** Collapsible "Keys & Indexes" footer for a detail card. */
function KeysFooter({ table }) {
  const [open, setOpen] = useState(false);
  const pk = table.primaryKey || [];
  const fks = table.foreignKeys || [];
  const pkSig = pk.join(',');
  const uniqueList = [];
  const seen = new Set();
  for (const ix of (table.indexes || [])) {
    if (!ix.unique || ix.primary) continue;
    const sig = (ix.columns || []).join(',');
    if (!sig || sig === pkSig || seen.has(sig)) continue;
    seen.add(sig); uniqueList.push(ix.columns);
  }
  for (const u of (table.uniques || [])) {
    const sig = (u.columns || []).join(',');
    if (!sig || sig === pkSig || seen.has(sig)) continue;
    seen.add(sig); uniqueList.push(u.columns);
  }
  if (!pk.length && !fks.length && !uniqueList.length) return null;

  const preview = [pk.length ? 'PK' : '', fks.length ? `${fks.length} FK` : '', uniqueList.length ? `${uniqueList.length} UQ` : '']
    .filter(Boolean).join(' · ');

  return (
    <div className={styles.keysFooter}>
      <button
        className={styles.keysToggle}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span>Keys &amp; Indexes</span>
        <span className={styles.keysCount}>{preview}</span>
      </button>
      {open && (
        <div className={styles.keysBody}>
          {pk.length > 0 && (
            <div className={styles.keyRow}>
              <KeyRound size={10} className={styles.iconPk} />
              <span className={styles.keyLabel}>PK</span>
              <span className={styles.keyDetail}>{pk.join(', ')}</span>
            </div>
          )}
          {fks.map((fk, i) => (
            <div key={`fk${i}`} className={styles.keyRow}>
              <Link2 size={10} className={styles.iconFk} />
              <span className={styles.keyDetail}>
                {(fk.columns || []).join(', ')} → {fk.refTable}.{(fk.refColumns || []).join(', ')}
                {fk.onDelete ? <span className={styles.keyRule}> ON DELETE {fk.onDelete}</span> : null}
              </span>
            </div>
          ))}
          {uniqueList.map((cols, i) => (
            <div key={`uq${i}`} className={styles.keyRow}>
              <Hash size={10} className={styles.iconUq} />
              <span className={styles.keyLabel}>UQ</span>
              <span className={styles.keyDetail}>{cols.join(', ')}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Memoized: the node rects only change when positions/bounds change, so hover
// and selection re-renders of the parent don't rebuild the whole minimap. Only
// the view rectangle tracks pan/zoom.
const Minimap = React.memo(function Minimap({ bounds, positions, pan, zoom, vpSize, onJump }) {
  const W = 168, H = 120;
  const scale = bounds.w ? Math.min(W / bounds.w, H / bounds.h) : 1;
  const nodeRects = useMemo(
    () => Object.values(positions).map((p) => ({ x: p.x * scale, y: p.y * scale, w: p.w * scale, h: p.h * scale })),
    [positions, scale]
  );
  if (!bounds.w) return null;
  const viewW = vpSize.w / zoom;
  const viewH = vpSize.h / zoom;
  const viewX = -pan.x / zoom, viewY = -pan.y / zoom;
  const handleJump = (e) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    onJump && onJump((e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
  };
  return (
    <div className={styles.minimap} style={{ width: W, height: H }}>
      <svg width={W} height={H} onPointerDown={handleJump} className="u-cursor-pointer">
        {nodeRects.map((r, i) => (
          <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} className={styles.miniNode} rx={1.5} />
        ))}
        <rect x={viewX * scale} y={viewY * scale} width={viewW * scale} height={viewH * scale} className={styles.miniView} rx={3} />
      </svg>
    </div>
  );
});

/** Drawn with the dashes the lines themselves have. */
function LegendLine({ className }) {
  return (
    <svg width="26" height="6" aria-hidden="true">
      <line x1="1" y1="3" x2="26" y2="3" stroke="currentColor" strokeWidth="1.5" className={className} />
    </svg>
  );
}

function Legend({ dashes, crossing }) {
  return (
    <div className={styles.legend}>
      <span><KeyRound size={11} className={styles.iconPk} /> PK</span>
      <span><Link2 size={11} className={styles.iconFk} /> FK</span>
      <span><Hash size={11} className={styles.iconUq} /> Unique</span>
      <span className={styles.legendDot}>• not null</span>
      {dashes && <span className={styles.legendDot}><LegendLine className={styles.edgeDash} /> optional</span>}
      <span className={styles.legendDot}><LegendLine className={styles.edgeDots} /> virtual</span>
      {crossing != null && <span className={styles.legendDot}><LegendLine className={styles.legendCross} /> {`Links across schemas: ${crossing}`}</span>}
    </div>
  );
}

/** Which schema refers to which: a foreign key in one, pointing into another, is a dependency. */
function Couplings({ list }) {
  return (
    <details open className={styles.couplings} data-own-scroll onPointerDown={(e) => e.stopPropagation()}>
      <summary>Schema dependencies</summary>
      {list.length ? (
        <ul>{list.map((c) => <li key={`${c.from} ${c.to}`}>{`${c.from} depends on ${c.to} (${c.count})`}</li>)}</ul>
      ) : <p>No schema depends on another.</p>}
    </details>
  );
}

function formatCount(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}
