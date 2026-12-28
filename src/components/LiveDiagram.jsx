import React, { useMemo, useRef, useState, useCallback, useEffect } from 'react';
import { KeyRound, Link2, Hash, Table2, Eye, ZoomIn, ZoomOut, Maximize2, Search, Wand2, Grid3x3, Lock, LockOpen, ChevronRight, ChevronDown, Download, Image as ImageIcon, Code, Plus, Trash2, ArrowRight, X, StickyNote, Layers, Undo2, Redo2, AlignLeft, AlignCenterHorizontal, AlignRight, AlignStartVertical, AlignCenterVertical, AlignEndVertical, LayoutGrid, Printer, GitCompare } from 'lucide-react';
import html2canvas from 'html2canvas';
import { computeRelationships, firstSchema } from '../utils/relationalModel';
import { places } from '../utils/schemaCache';
import { schemaToSQL } from '../utils/ddlGenerate';
import { layoutSchema, edgePath, nodeId, visibleNodeIds, visibleColumns } from '../utils/erdLayout';
import { layoutMultiSchema } from '../utils/multiSchemaLayout';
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

/** Which edge of `box` the anchor point sits on — fallback when edgePath omits
 *  sSide/tSide, so crow's-foot markers orient correctly regardless. */
function sideOfAnchor(pt, box) {
  const dl = Math.abs(pt.x - box.x), dr = Math.abs(pt.x - (box.x + box.w));
  const dt = Math.abs(pt.y - box.y), db = Math.abs(pt.y - (box.y + box.h));
  const m = Math.min(dl, dr, dt, db);
  return m === dl ? 'left' : m === dr ? 'right' : m === dt ? 'top' : 'bottom';
}

/** Self-referential FK (e.g. manager_id → id): a small loop off the top-right
 *  corner, since a normal box-to-same-box connector degenerates to nothing. */
function selfLoop(box) {
  const L = 26;
  const ex = box.x + box.w, ey = box.y + Math.min(box.h * 0.35, 40);
  const tx = box.x + box.w - Math.min(box.w * 0.3, 64), ty = box.y;
  const d = `M ${ex} ${ey} L ${ex + L} ${ey} L ${ex + L} ${ty - L} L ${tx} ${ty - L} L ${tx} ${ty}`;
  return { d, s: { x: ex, y: ey }, t: { x: tx, y: ty }, sSide: 'right', tSide: 'top' };
}

/* ── ERD image export helpers ──────────────────────────────────────────────
   The diagram exports to PNG (html2canvas over the live canvas) and to a clean,
   self-contained SVG built here from the same node positions + edge geometry the
   component renders — independent of DOM culling, so the whole diagram exports. */
const SVG_HEADER_H = 34; // mirrors erdLayout's card header height
const SVG_ROW_H = 22;    // mirrors erdLayout's per-column row height
const SVG_MAX_ROWS = 18; // matches the on-screen "+N more columns" cutoff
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

/** String crow's-foot marker mirroring the on-screen <crowFoot> component. */
function crowFootSvg(pt, side, type, color) {
  const OUT = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };
  const [ox, oy] = OUT[side] || [1, 0];
  const px = -oy, py = ox;
  if (type === 'one') {
    const cx = pt.x + ox * 8, cy = pt.y + oy * 8, L = 8;
    return `<line x1="${n1(cx - px * L)}" y1="${n1(cy - py * L)}" x2="${n1(cx + px * L)}" y2="${n1(cy + py * L)}" stroke="${color}" stroke-width="1.7"/>`;
  }
  const bx = pt.x + ox * 13, by = pt.y + oy * 13, spread = 8;
  return `<g stroke="${color}" stroke-width="1.5" fill="none">` +
    `<line x1="${n1(bx)}" y1="${n1(by)}" x2="${n1(pt.x)}" y2="${n1(pt.y)}"/>` +
    `<line x1="${n1(bx)}" y1="${n1(by)}" x2="${n1(pt.x + px * spread)}" y2="${n1(pt.y + py * spread)}"/>` +
    `<line x1="${n1(bx)}" y1="${n1(by)}" x2="${n1(pt.x - px * spread)}" y2="${n1(pt.y - py * spread)}"/></g>`;
}

/** Serialize the current diagram (positions + edges) to a clean standalone SVG. */
function buildErdSvg(tables, positions, edgeGeom, pal, colors = {}, notes = []) {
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
  const PAD = 40;
  const W = (maxX - minX) + PAD * 2;
  const H = (maxY - minY) + PAD * 2;
  const ox = PAD - minX, oy = PAD - minY; // shift content to a positive origin + margin

  const edgeSvg = edgeGeom.map(({ e, d, s, t, sSide, tSide }) => {
    // Virtual (logical) FKs export muted + dashed, mirroring the on-screen style.
    const stroke = e.virtual ? pal.dim : pal.blue;
    const dash = e.virtual ? ' stroke-dasharray="5 5"' : e.optional ? ' stroke-dasharray="6 4"' : '';
    return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.6" opacity="${e.virtual ? '0.6' : '0.75'}"${dash}/>` +
      crowFootSvg(t, tSide, 'one', stroke) +
      crowFootSvg(s, sSide, e.kind === 'one-to-one' ? 'one' : 'many', stroke);
  }).join('\n');

  const nodeSvg = tables.map((tbl) => {
    const id = nodeId(tbl.schema, tbl.name);
    const p = positions[id];
    if (!p) return '';
    const isView = tbl.kind !== 'table';
    const accent = pal.tints[colors[id]] || (isView ? pal.purple : pal.blue);
    const cols = tbl.columns.slice(0, SVG_MAX_ROWS);
    const hidden = tbl.columns.length - cols.length;
    const rowsSvg = cols.map((c, i) => {
      const mark = c.isPk ? 'PK' : c.isFk ? 'FK' : c.isUnique ? 'UQ' : '';
      const markColor = c.isPk ? pal.orange : c.isFk ? pal.red : pal.purple;
      const y = p.y + SVG_HEADER_H + i * SVG_ROW_H + SVG_ROW_H * 0.68;
      return (mark ? `<text x="${n1(p.x + 9)}" y="${n1(y)}" font-size="9" font-weight="700" fill="${markColor}">${mark}</text>` : '') +
        `<text x="${n1(p.x + 30)}" y="${n1(y)}" font-size="11.5" fill="${pal.text}">${svgEsc(c.name)}</text>` +
        `<text x="${n1(p.x + p.w - 9)}" y="${n1(y)}" font-size="10" fill="${pal.dim}" text-anchor="end">${svgEsc(c.type || '')}</text>`;
    }).join('');
    const moreSvg = hidden > 0
      ? `<text x="${n1(p.x + 9)}" y="${n1(p.y + SVG_HEADER_H + cols.length * SVG_ROW_H + 13)}" font-size="10" font-style="italic" fill="${pal.dim}">+${hidden} more columns</text>`
      : '';
    const hx = p.x, hy = p.y, hw = p.w;
    const headerPath = `M ${n1(hx)} ${n1(hy + SVG_HEADER_H)} L ${n1(hx)} ${n1(hy + 8)} Q ${n1(hx)} ${n1(hy)} ${n1(hx + 8)} ${n1(hy)} ` +
      `L ${n1(hx + hw - 8)} ${n1(hy)} Q ${n1(hx + hw)} ${n1(hy)} ${n1(hx + hw)} ${n1(hy + 8)} L ${n1(hx + hw)} ${n1(hy + SVG_HEADER_H)} Z`;
    return `<g>
      <rect x="${n1(p.x)}" y="${n1(p.y)}" width="${n1(p.w)}" height="${n1(p.h)}" rx="8" fill="${pal.panel}" stroke="${pal.border}" stroke-width="1"/>
      <path d="${headerPath}" fill="${pal.raised}"/>
      <rect x="${n1(p.x)}" y="${n1(p.y)}" width="4" height="${n1(SVG_HEADER_H)}" fill="${accent}"/>
      <line x1="${n1(p.x)}" y1="${n1(p.y + SVG_HEADER_H)}" x2="${n1(p.x + p.w)}" y2="${n1(p.y + SVG_HEADER_H)}" stroke="${pal.border}" stroke-width="1"/>
      <text x="${n1(p.x + 12)}" y="${n1(p.y + 22)}" font-size="12.5" font-weight="700" fill="${pal.text}">${svgEsc(tbl.name)}</text>
      <text x="${n1(p.x + p.w - 9)}" y="${n1(p.y + 21)}" font-size="8.5" font-weight="700" fill="${accent}" text-anchor="end">${isView ? 'VIEW' : 'TABLE'}</text>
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
  const [kept] = useState(() => { const k = places.get(placeKey); return schemaNames.includes(k?.schemaName) ? k : null; });
  const [schemaName, setSchemaName] = useState(initialSchema || kept?.schemaName || firstSchema(model) || 'main');
  const [showTypes, setShowTypes] = useState(true);
  const [search, setSearch] = useState('');
  // What each card shows: every column, only keys, or the table name alone.
  // Entity-level is how you read a 200-table schema without drowning.
  const [displayMode, setDisplayMode] = useState('all'); // all | keys | entity
  const [selected, setSelected] = useState(() => new Set()); // table names
  const [hovered, setHovered] = useState(null);
  // Only once the pointer rests: dimming the rest at every card it crosses made
  // the whole diagram flicker.
  const hoverTimer = useRef(0);
  const hover = (name) => { clearTimeout(hoverTimer.current); hoverTimer.current = setTimeout(setHovered, 150, name); };
  const [lasso, setLasso] = useState(null); // { x0,y0,x1,y1 } in viewport-screen coords
  const [editing, setEditing] = useState(null); // table being edited (DDL preview)
  const [creating, setCreating] = useState(false); // "New table" (CREATE TABLE) modal
  const [relDrag, setRelDrag] = useState(null);  // { fromTable, fromColumn, from:{x,y}, mx, my } while drag-linking a new virtual FK
  const [exportOpen, setExportOpen] = useState(false); // Export Image dropdown
  const [exporting, setExporting] = useState(false);   // full-diagram render pass for PNG capture

  const ns = model.schemas.find((s) => s.name === schemaName) || model.schemas[0];
  const tables = useMemo(() => (ns ? [...ns.tables, ...ns.views] : []), [ns]);
  const pending = !!ns?.pending; // a big database: only its names so far
  useEffect(() => { if (pending) onNeedSchema?.([schemaName]); }, [pending, schemaName, onNeedSchema]);

  /* ---- diagram meta: sticky notes, table colors, named views (persisted) ---- */
  const metaStoreKey = metaKey(model, schemaName);
  const [meta, setMeta] = useState(() => loadMeta(metaStoreKey));
  const [activeView, setActiveView] = useState(null); // null = "All tables"
  const activeViewRef = useRef(activeView); activeViewRef.current = activeView;
  const [editingNote, setEditingNote] = useState(null); // note id whose text is being edited
  const noteDragRef = useRef(null); // { id, ox, oy, sx, sy } while a note header drags
  const [viewsOpen, setViewsOpen] = useState(false); // Views dropdown
  const viewsRef = useRef(null);

  // Reload meta when the visible schema changes; persist on every mutation.
  useEffect(() => { setMeta(loadMeta(metaStoreKey)); setActiveView(null); }, [metaStoreKey]);
  useEffect(() => { saveMeta(metaStoreKey, meta); }, [metaStoreKey, meta]);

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
  const colorsShown = useMemo(
    () => (compareOverlay ? { ...colorsEff, ...compareOverlay.tints } : colorsEff),
    [colorsEff, compareOverlay],
  );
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

  // Real FK edges within the visible schema (both endpoints present).
  const realEdges = useMemo(() => {
    const all = computeRelationships(model);
    const present = new Set(shownTables.map((t) => nodeId(t.schema, t.name)));
    return all.filter((e) => present.has(nodeId(e.fromSchema, e.fromTable)) && present.has(nodeId(e.toSchema, e.toTable)));
  }, [model, shownTables]);

  // Virtual FK records → ER relationship edges in the SAME shape real FKs use, so
  // they lay out and route identically. Tagged `virtual` (+ vfkId) so they can be
  // styled distinctly and deleted. Restricted to tables present in this schema —
  // the same gate real edges pass through.
  const virtualEdges = useMemo(() => {
    if (!vfks.length) return [];
    const byName = new Map();
    shownTables.forEach((t) => { if (!byName.has(t.name)) byName.set(t.name, t); });
    const out = [];
    for (const v of vfks) {
      const from = byName.get(v.from_table);
      const to = byName.get(v.to_table);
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
  const edges = useMemo(() => [...realEdges, ...virtualEdges], [realEdges, virtualEdges]);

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
      const r = layoutMultiSchema(shownTables, edges, { displayMode });
      return { positions: r.positions, clusters: r.clusters };
    }
    return { positions: layoutSchema(shownTables, edges, { displayMode }).positions, clusters: [] };
  }, [shownTables, edges, displayMode, schemaSpan]);

  /* ---- manual layout (drag to arrange; persisted per schema) ---- */
  const layoutKey = posKey(model, schemaName);
  const [overrides, setOverrides] = useState(() => loadPositions(layoutKey));
  const [gridSnap, setGridSnap] = useState(false);
  const [locked, setLocked] = useState(false);
  const dragRef = useRef(null);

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
  useEffect(() => { savePositions(layoutKey, overrides); }, [layoutKey, overrides]);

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
    () => [...selected].map((nm) => nodeId(schemaName, nm)).filter((id) => positionsEff[id]),
    [selected, schemaName, positionsEff],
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
  // to this component so it cannot steal the shortcut from a text field.
  const keymap = useKeymap();
  useEffect(() => {
    const onKey = (e) => {
      const command = resolveCommand(keymap, chordFromEvent(e), 'diagram');
      if (command !== 'edit.undo' && command !== 'edit.redo') return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (!viewportRef.current?.contains(document.activeElement) && document.activeElement !== document.body) return;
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
    setZoom(z);
    setPan({ x: (vp.clientWidth - w * z) / 2, y: (vp.clientHeight - h * z) / 2 });
  }, []);

  // Smart default framing: open at a readable zoom (~0.30) centered on the
  // densest cluster instead of fitting all 135 tables into an unreadable field.
  const frameDefault = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || !Object.keys(posRef.current).length) return;
    // Yield to a pending tree-click focus for this schema so we don't override
    // its centering with the generic densest-cluster frame.
    const fr = focusReqRef.current;
    if (fr?.name && fr.nonce !== focusNonceRef.current &&
        (fr.schema || schemaName) === schemaName) return;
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
  }, [schemaName]);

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
    if (focusRequest.schema && focusRequest.schema !== schemaName && schemaNames.includes(focusRequest.schema)) {
      setSchemaName(focusRequest.schema);
      return; // layout rebuilds; this effect re-runs (nonce still unhandled) once positions exist
    }
    const p = positionsEff[nodeId(focusRequest.schema || schemaName, focusRequest.name)];
    if (!p || !vpSize.w) return; // positions not ready yet — retry when positionsEff updates
    focusNonceRef.current = focusRequest.nonce; // mark handled: center exactly once
    setSelected(new Set([focusRequest.name]));
    setPan({ x: vpSize.w / 2 - (p.x + p.w / 2) * zoomRef.current, y: vpSize.h / 2 - (p.y + p.h / 2) * zoomRef.current });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- zoom read via ref; centering gated by nonce, not pan/zoom
  }, [focusRequest, positionsEff, vpSize.w, schemaName, schemaNames]);

  // Set an absolute zoom, keeping the viewport center fixed (used by the slider
  // and the 1:1 button so content stays put rather than scaling from top-left).
  const setZoomCentered = useCallback((value) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const cx = vp.clientWidth / 2, cy = vp.clientHeight / 2;
    const prev = zoomRef.current, p = panRef.current;
    const next = clamp(value, MIN_ZOOM, MAX_ZOOM);
    const scale = next / prev;
    setZoom(next);
    setPan({ x: cx - scale * (cx - p.x), y: cy - scale * (cy - p.y) });
  }, []);

  // Zoom toward the viewport center by a relative factor (the ± buttons).
  const zoomBy = useCallback((factor) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const cx = vp.clientWidth / 2, cy = vp.clientHeight / 2;
    const prev = zoomRef.current, p = panRef.current;
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, prev * factor));
    const scale = next / prev;
    setZoom(next);
    setPan({ x: cx - scale * (cx - p.x), y: cy - scale * (cy - p.y) });
  }, []);

  // Center the viewport on a world-space point (minimap click-to-jump).
  const jumpTo = useCallback((wx, wy) => {
    const vp = viewportRef.current;
    if (!vp) return;
    setPan({ x: vp.clientWidth / 2 - wx * zoom, y: vp.clientHeight / 2 - wy * zoom });
  }, [zoom]);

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
      if (owner) { setSchemaName(owner.name); setSelected(new Set(names)); }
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
    setSelected(new Set(wanted.map((t) => t.name)));
  }, [tables, shownTables, positionsEff, model, pan, zoom, jumpTo, mutateMeta, updateNodeOverrides, toast]);

  const onWheel = useCallback((e) => {
    if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) < 50 && e.shiftKey === false) {
      // plain scroll → pan vertically/horizontally
      setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
      return;
    }
    e.preventDefault();
    const rect = viewportRef.current.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const prev = zoomRef.current, p = panRef.current;
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, prev * (e.deltaY < 0 ? 1.12 : 0.89)));
    const scale = next / prev;
    setZoom(next);
    setPan({ x: mx - scale * (mx - p.x), y: my - scale * (my - p.y) });
  }, []);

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
  const startNodeDrag = (e, name, id) => {
    e.stopPropagation();
    if (e.shiftKey) {
      setSelected((prev) => { const n = new Set(prev); n.has(name) ? n.delete(name) : n.add(name); return n; });
      return;
    }
    if (locked) { setSelected(new Set([name])); return; }
    let sel = selected;
    if (!selected.has(name)) { sel = new Set([name]); setSelected(sel); }
    const items = [...sel]
      .map((nm) => { const tid = nodeId(schemaName, nm); const pp = posRef.current[tid]; return pp ? { id: tid, ox: pp.x, oy: pp.y } : null; })
      .filter(Boolean);
    if (!items.some((it) => it.id === id)) { const pp = posRef.current[id]; if (pp) items.push({ id, ox: pp.x, oy: pp.y }); }
    historyRef.current.push(overridesEffRef.current);
    dragRef.current = { items, name, sx: e.clientX, sy: e.clientY, moved: false };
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
    if (noteDragRef.current) { noteDragRef.current = null; return; }
    const d = dragRef.current;
    if (d) {
      setGuides([]);
      // A click is not a layout change, so it must not leave an undo entry
      // behind — otherwise the first Ctrl+Z after clicking around does nothing.
      if (!d.moved) { historyRef.current.undo(overridesEffRef.current); syncHist(); setSelected(new Set([d.name])); }
      else syncHist();
      dragRef.current = null;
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
        if (p && p.x < wx1 && p.x + p.w > wx0 && p.y < wy1 && p.y + p.h > wy0) picked.add(t.name);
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
  /** True when the query matched this column specifically — used to mark the row. */
  const colMatches = useCallback(
    (colName) => {
      const q = search.trim().toLowerCase();
      return !!q && String(colName).toLowerCase().includes(q);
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
  const isVisible = (id, name) => exporting || !visibleIds || visibleIds.has(id) || selected.has(name);

  // Highlight: edges touching a hovered or selected node drive edge emphasis;
  // the hovered node + its FK-neighbors stay lit while the rest dim.
  const highlightNames = useMemo(() => {
    const s = new Set(selected);
    if (hovered) s.add(hovered);
    return s;
  }, [selected, hovered]);
  const activeEdges = useMemo(() => {
    if (highlightNames.size === 0) return null;
    const set = new Set();
    edges.forEach((e) => { if (highlightNames.has(e.fromTable) || highlightNames.has(e.toTable)) set.add(e.id); });
    return set;
  }, [highlightNames, edges]);
  // On hover, keep the hovered table and everything it's related to lit; dim the rest.
  const neighborNames = useMemo(() => {
    if (!hovered) return null;
    const s = new Set([hovered]);
    edges.forEach((e) => { if (e.fromTable === hovered) s.add(e.toTable); if (e.toTable === hovered) s.add(e.fromTable); });
    return s.size > 1 ? s : null; // related to nothing: nothing to pick out
  }, [hovered, edges]);

  // Precompute edge geometry once per layout change. Edge paths live in world
  // space (inside the pan/zoom transform), so they don't change on pan/hover —
  // memoizing here avoids recomputing every orthogonal path on those frequent
  // renders. Culling + hot/dim classes are applied cheaply in the render below.
  const edgeGeom = useMemo(() => {
    const out = [];
    for (const e of edges) {
      const fromId = nodeId(e.fromSchema, e.fromTable);
      const toId = nodeId(e.toSchema, e.toTable);
      const from = positionsEff[fromId];
      const to = positionsEff[toId];
      if (!from || !to) continue;
      const ep = fromId === toId ? selfLoop(from) : edgePath(from, to);
      out.push({
        e, fromId, toId, d: ep.d,
        s: ep.s, t: ep.t,
        sSide: ep.sSide || sideOfAnchor(ep.s, from),
        tSide: ep.tSide || sideOfAnchor(ep.t, to),
      });
    }
    return out;
  }, [edges, positionsEff]);

  // Level-of-detail: at a low zoom the full column lists are unreadable noise, so
  // nodes collapse to filled "map" cards (see the node render below). Above the
  // threshold the full DataGrip-style cards return. Keeps 100+ tables browsable.
  // During an image-export pass we force full-detail cards so the capture is rich.
  const showDetail = zoom >= DETAIL_ZOOM || exporting;

  // ── ERD image export ──────────────────────────────────────────────────────
  const fileBase = `${model.database || 'schema'}_${schemaName}`.replace(/[^\w.-]+/g, '_');

  // PNG via html2canvas. The `exporting` flag first re-renders the whole diagram
  // at 1:1 (culling off, full-detail cards, transform neutralized) so the capture
  // is complete regardless of the current pan/zoom, then restores the live view.
  const exportPng = useCallback(async () => {
    setExportOpen(false);
    setExporting(true);
    // Let React paint the full-diagram / identity-transform pass before capturing.
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    await new Promise((res) => setTimeout(res, 60));
    const el = canvasRef.current;
    try {
      if (!el) throw new Error('canvas not ready');
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg-main').trim() || '#0d1117';
      const w = el.offsetWidth || bounds.w, h = el.offsetHeight || bounds.h;
      // Cap the raster so very large schemas don't blow past browser canvas limits.
      const scale = Math.max(0.5, Math.min(2, 8000 / Math.max(w, h, 1)));
      const canvas = await html2canvas(el, { backgroundColor: bg, scale, logging: false, useCORS: true });
      canvas.toBlob((blob) => {
        if (blob) downloadErdBlob(blob, `${fileBase}.png`);
        toast && toast('Diagram exported as PNG', 'success');
      }, 'image/png');
    } catch (err) {
      console.error('PNG export failed', err);
      toast && toast('PNG export failed', 'error');
    } finally {
      setExporting(false);
    }
  }, [bounds.w, bounds.h, fileBase, toast]);

  // SVG built directly from node positions + edge geometry — independent of DOM
  // culling, so the whole diagram exports as a clean, self-contained vector file.
  const exportSvg = useCallback(() => {
    setExportOpen(false);
    try {
      const svg = buildErdSvg(shownTables, positionsEff, edgeGeom, resolveErdPalette(), colorsShown, notesEff);
      downloadErdBlob(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }), `${fileBase}.svg`);
      toast && toast('Diagram exported as SVG', 'success');
    } catch (err) {
      console.error('SVG export failed', err);
      toast && toast('SVG export failed', 'error');
    }
  }, [shownTables, positionsEff, edgeGeom, colorsShown, notesEff, fileBase, toast]);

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
        { schemas: [{ name: schemaName, tables: list, views: [] }] },
        model?.engine || 'postgresql',
      );
      navigator.clipboard?.writeText(sql);
      toast && toast(`DDL for ${list.length} table${list.length === 1 ? '' : 's'} copied`, 'success');
    } catch (err) {
      console.error('DDL generation failed', err);
      toast && toast('Could not generate DDL', 'error');
    }
  }, [schemaName, model, toast]);

  /* ---- print / PDF --------------------------------------------------------
     The diagram lives inside a panned, zoomed, virtualised viewport, so the
     browser's own print would capture whatever happens to be on screen. Print
     the exported SVG instead: it contains every table at true size regardless
     of the current view, and "Save as PDF" in the print dialog is then a real
     vector PDF rather than a screenshot. */
  const printDiagram = useCallback(() => {
    try {
      const svg = buildErdSvg(shownTables, positionsEff, edgeGeom, resolveErdPalette(), colorsShown, notesEff);
      const w = window.open('', '_blank');
      if (!w) { toast && toast('The print window was blocked — allow pop-ups for this site', 'error'); return; }
      w.document.write(`<!DOCTYPE html><html><head><title>${fileBase}</title><style>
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
      w.document.close();
      // Give the SVG a tick to lay out, or the print preview can come up blank.
      w.onload = () => { w.focus(); w.print(); };
      setTimeout(() => { try { w.focus(); w.print(); } catch { /* already printed */ } }, 400);
    } catch (err) {
      console.error('print failed', err);
      toast && toast('Could not build the printable diagram', 'error');
    }
  }, [shownTables, positionsEff, edgeGeom, colorsShown, notesEff, fileBase, toast]);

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
    const picked = selected.size ? shownTables.filter((t) => selected.has(t.name)) : shownTables;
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
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, justifyContent: 'center' }}>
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
    <div className={styles.root}>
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

        <div className={styles.toolGroup} style={{ position: 'relative' }}>
          <button className={styles.tBtn} onClick={() => setNotationOpen((v) => !v)}
            title={`Relationship notation: ${notationHint(notation)}`}>
            <GitCompare size={15} /> {(NOTATIONS.find((n) => n.id === notation) || NOTATIONS[0]).label}
          </button>
          {notationOpen && (
            <div className={styles.menu} role="menu" style={{ top: '100%', left: 0 }}>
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
                          {tables.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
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
                          {tables.map((t) => <option key={t.name} value={t.name}>{t.name}</option>)}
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
            disabled={exporting}
            title="Export the diagram as an image"
          >
            <Download size={15} /> {exporting ? 'Exporting…' : 'Export'}
          </button>
          {exportOpen && (
            <div className={styles.exportMenu} role="menu">
              <button className={styles.exportItem} onClick={exportPng} role="menuitem">
                <ImageIcon size={14} /> PNG image
              </button>
              <button className={styles.exportItem} onClick={exportSvg} role="menuitem">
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
        <div ref={canvasRef} className={styles.canvas} style={{ transform: exporting ? 'translate(0px, 0px) scale(1)' : `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, width: bounds.w, height: bounds.h }}>
          <svg className={styles.edges} width={bounds.w} height={bounds.h}>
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
            {edgeGeom.map(({ e, fromId, toId, d, s, t, sSide, tSide }) => {
              // Cull edges with neither endpoint on screen.
              if (visibleIds && !visibleIds.has(fromId) && !visibleIds.has(toId)) return null;
              const hot = activeEdges && activeEdges.has(e.id);
              const dim = activeEdges && !activeEdges.has(e.id);
              const virtual = e.virtual;
              return (
                <g key={e.id} className={`${styles.edge} ${virtual ? styles.edgeVirtual : ''} ${hot ? styles.edgeHot : ''} ${dim ? styles.edgeDim : ''}`}>
                  <path
                    d={d}
                    className={styles.edgeHit}
                    style={virtual ? { cursor: 'pointer' } : undefined}
                    onPointerDown={virtual ? (ev) => ev.stopPropagation() : undefined}
                    onClick={virtual ? (ev) => { ev.stopPropagation(); deleteRelationship(e.vfkId); } : undefined}
                  >
                    {virtual && <title>Virtual relationship — click to remove</title>}
                  </path>
                  <path d={d} className={styles.edgeLine}
                    strokeDasharray={
                      virtual ? '5 5'
                        // IDEF1X draws non-identifying relationships dashed; the
                        // other notations use dashes to mean "optional".
                        : dashesNonIdentifying(notation) ? (e.identifying ? undefined : '6 4')
                          : e.optional ? '6 4' : undefined
                    } />
                  <EndMarker pt={t} side={tSide} many={false} optional={e.optional} notation={notation} />
                  <EndMarker pt={s} side={sSide} many={e.kind !== 'one-to-one'} optional={e.optional} notation={notation} />
                </g>
              );
            })}
            {relDrag && (
              <line
                x1={relDrag.from.x} y1={relDrag.from.y} x2={relDrag.mx} y2={relDrag.my}
                stroke="var(--accent-primary)" strokeWidth={2} strokeDasharray="6 4"
              />
            )}
          </svg>

          {shownTables.map((t) => {
            const id = nodeId(t.schema, t.name);
            const p = positionsEff[id];
            if (!p) return null;
            if (!isVisible(id, t.name)) return null; // viewport culling
            const dim = (neighborNames && !neighborNames.has(t.name) && !selected.has(t.name)) || (search.trim() && !matches(t.name, t));
            const isView = t.kind !== 'table';
            // User color tag: override the kind-accent custom property on this node
            // only, tinting the header/accent bar in both LOD modes.
            const tintVar = TINTS[colorsShown[id]];
            const tintStyle = tintVar ? { [isView ? '--accent-purple' : '--accent-blue']: tintVar } : null;
            const nodeProps = {
              className: `${styles.node} ${showDetail ? '' : styles.nodeCompact} ${dim ? styles.nodeDim : ''} ${selected.has(t.name) ? styles.nodeSelected : ''} ${matches(t.name, t) ? styles.nodeMatch : ''} ${locked ? '' : styles.nodeDraggable}`,
              onMouseEnter: () => hover(t.name),
              onMouseLeave: () => hover(null),
              onPointerDown: (e) => startNodeDrag(e, t.name, id),
              onDoubleClick: (e) => { e.stopPropagation(); setEditing(t); },
              onContextMenu: (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!selected.has(t.name)) setSelected(new Set([t.name]));
                setCtxMenu({ x: e.clientX, y: e.clientY, table: t });
              },
              title: 'Double-click to edit (generates migration SQL) · right-click for more',
            };

            // ── Zoomed-out FILLED mini-card (Level of Detail) ──
            // A colored kind accent bar + the counter-scaled table name + a compact
            // stat line, vertically centered so a tile never looks bare. The font
            // counter-scales against zoom so names stay ~readable; at extreme
            // zoom-out the stat line drops away (name only). Full footprint kept so
            // the grid never reflows across the LOD threshold.
            if (!showDetail) {
              const screenH = p.h * zoom, screenW = p.w * zoom;
              // Show the stat line whenever the tile has room — thresholds tuned so
              // the ~30% default framing already reads as filled cards, not bare
              // name-only tiles. Below this the tile is too small for a second line.
              const showStats = screenH >= 28 && screenW >= 58;
              const nameCap = p.h * (showStats ? 0.4 : 0.62);
              const nameFs = Math.min(Math.max(13 / zoom, 12), nameCap, 88);
              const statsFs = Math.min(Math.max(10 / zoom, 9), p.h * 0.22, nameFs * 0.72);
              const barW = clamp(4 / zoom, 6, 36);
              const pad = Math.min(nameFs * 0.5, 18);
              const fkCount = (t.foreignKeys || []).length;
              const hasPk = (t.primaryKey || []).length > 0;
              return (
                <div key={id} {...nodeProps} style={{ left: p.x, top: p.y, width: p.w, height: p.h, ...tintStyle }}>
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
            const visible = shownCols.slice(0, 18);
            const hiddenCount = shownCols.length - visible.length;
            return (
              <div key={id} {...nodeProps} style={{ left: p.x, top: p.y, width: p.w, ...tintStyle }}>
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
                      className={`${styles.col} ${colMatches(c.name) ? styles.colMatch : ''}`}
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
                          onPointerDown={(e) => startRelDrag(e, t.name, c.name)}
                        />
                      )}
                    </div>
                  ))}
                  {hiddenCount > 0 && <div className={styles.colMore}>+{hiddenCount} more columns</div>}
                </div>
                <KeysFooter table={t} />
              </div>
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

        {selected.size === 1 && (() => {
          // Floating color-tag swatch row for the single selected table.
          const selId = nodeId(schemaName, [...selected][0]);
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
        <Legend />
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
                onClick={() => { copyDdl(shownTables.filter((t) => selected.has(t.name))); setCtxMenu(null); }}>
                <Download size={14} /> Copy DDL for {selected.size} selected
              </button>
            )}
            <button role="menuitem" className={styles.ctxItem}
              onClick={() => { copyDdl(shownTables); setCtxMenu(null); }}>
              <Download size={14} /> Copy DDL for the whole diagram
            </button>
            <div className={styles.ctxSep} />
            <button role="menuitem" className={styles.ctxItem}
              onClick={() => { onOpenData && onOpenData(ctxMenu.table.name); setCtxMenu(null); }}
              disabled={!onOpenData}>
              <Table2 size={14} /> Browse data
            </button>
            <button role="menuitem" className={styles.ctxItem}
              onClick={() => {
                // Select this table and everything it is related to — the fastest
                // way to isolate one corner of a large schema.
                const near = new Set([ctxMenu.table.name]);
                for (const e of edges) {
                  if (e.fromTable === ctxMenu.table.name) near.add(e.toTable);
                  if (e.toTable === ctxMenu.table.name) near.add(e.fromTable);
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

const SIDE_OUT = { left: [-1, 0], right: [1, 0], top: [0, -1], bottom: [0, 1] };

/**
 * Crow's-foot / single-bar cardinality marker at anchor `pt`, oriented by the box
 * `side` the anchor sits on (per the edgePath contract's sSide/tSide). "many"
 * fans three prongs into the child edge; "one" is a perpendicular bar at the
 * parent edge.
 */
/**
 * Endpoint marker in whichever notation is selected. Crow's foot keeps the
 * original hand-tuned geometry (it is the default and it looks right); the
 * other three come from erdNotation.js, which is unit-tested.
 */
function EndMarker({ pt, side, many, optional, notation }) {
  if (!notation || notation === 'crowsfoot') return crowFoot(pt, side, many ? 'many' : 'one');
  const [ox, oy] = SIDE_OUT[side] || [1, 0];
  const m = endpointMarker({ many, optional }, notation, { x: pt.x, y: pt.y, dx: ox, dy: oy });
  return (
    <g stroke="currentColor" strokeWidth={1.5} fill="none">
      {m.paths.map((d, i) => (
        <path key={`p${i}`} d={d} fill={d.trim().endsWith('Z') ? 'var(--bg-primary, #fff)' : 'none'} />
      ))}
      {m.circles.map((c, i) => (
        <circle key={`c${i}`} cx={c.x} cy={c.y} r={c.r} fill={c.fill ? 'currentColor' : 'var(--bg-primary, #fff)'} />
      ))}
      {m.labels.map((l, i) => (
        <text key={`l${i}`} x={l.x} y={l.y} fontSize="10" fill="currentColor" stroke="none"
          textAnchor="middle" dominantBaseline="middle">{l.text}</text>
      ))}
    </g>
  );
}

function crowFoot(pt, side, type) {
  const [ox, oy] = SIDE_OUT[side] || [1, 0]; // outward normal (away from the box)
  const px = -oy, py = ox;                    // perpendicular to the connector
  if (type === 'one') {
    const cx = pt.x + ox * 8, cy = pt.y + oy * 8;
    const L = 8;
    return <line x1={cx - px * L} y1={cy - py * L} x2={cx + px * L} y2={cy + py * L} stroke="currentColor" strokeWidth={1.7} />;
  }
  const bx = pt.x + ox * 13, by = pt.y + oy * 13; // apex out along the connector
  const spread = 8;
  return (
    <g stroke="currentColor" strokeWidth={1.5} fill="none">
      <line x1={bx} y1={by} x2={pt.x} y2={pt.y} />
      <line x1={bx} y1={by} x2={pt.x + px * spread} y2={pt.y + py * spread} />
      <line x1={bx} y1={by} x2={pt.x - px * spread} y2={pt.y - py * spread} />
    </g>
  );
}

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
      <svg width={W} height={H} onPointerDown={handleJump} style={{ cursor: 'pointer' }}>
        {nodeRects.map((r, i) => (
          <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} className={styles.miniNode} rx={1.5} />
        ))}
        <rect x={viewX * scale} y={viewY * scale} width={viewW * scale} height={viewH * scale} className={styles.miniView} rx={3} />
      </svg>
    </div>
  );
});

function Legend() {
  return (
    <div className={styles.legend}>
      <span><KeyRound size={11} className={styles.iconPk} /> PK</span>
      <span><Link2 size={11} className={styles.iconFk} /> FK</span>
      <span><Hash size={11} className={styles.iconUq} /> Unique</span>
      <span className={styles.legendDot}>• not null</span>
      <span className={styles.legendDash}>— — optional</span>
      <span className={styles.legendVirtual}>
        <svg width="18" height="6" aria-hidden="true">
          <line x1="0" y1="3" x2="18" y2="3" stroke="var(--text-dim)" strokeWidth="1.6" strokeDasharray="5 5" />
        </svg>
        virtual
      </span>
    </div>
  );
}

function formatCount(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}
