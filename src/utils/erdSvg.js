/**
 * erdSvg.js — a schema as a standalone SVG diagram.
 *
 * The live ERD builds its SVG inside the component, resolving colours from CSS
 * custom properties and reusing on-screen positions. That is right for an export
 * of what you are looking at, but wrong for generated documentation, which must
 * be produced without a DOM and must print on white paper years later.
 *
 * So this is pure: model in, SVG string out. Colours are literal (no CSS vars),
 * geometry comes from the same `layoutSchema` the screen uses, and every table
 * name is a link target so the diagram and the table list agree.
 */

import { layoutSchema, nodeId } from './erdLayout.js';

const HEADER_H = 26;
const ROW_H = 18;
const MAX_ROWS = 14;

// A print palette, deliberately literal: documentation is read on white.
const C = {
  paper: '#ffffff',
  cardFill: '#f8fafc',
  cardStroke: '#94a3b8',
  headerFill: '#e2e8f0',
  headerFillView: '#ede9fe',
  title: '#0f172a',
  colText: '#334155',
  typeText: '#64748b',
  pk: '#b45309',
  fk: '#1d4ed8',
  edge: '#64748b',
  more: '#94a3b8',
};

const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Anchor from a column's flags, matching the on-screen legend. */
function colMarker(col) {
  if (col.isPk) return { glyph: 'PK', fill: C.pk };
  if (col.isFk) return { glyph: 'FK', fill: C.fk };
  if (col.isUnique) return { glyph: 'UQ', fill: C.typeText };
  return null;
}

/** Orthogonal connector between two boxes, entering from the nearer sides. */
function connector(a, b) {
  const ax = a.x + a.w / 2;
  const bx = b.x + b.w / 2;
  // Leave from the side that faces the target, so lines do not cross the card.
  const fromRight = bx >= ax;
  const x1 = fromRight ? a.x + a.w : a.x;
  const y1 = a.y + Math.min(a.h / 2, HEADER_H + ROW_H);
  const x2 = fromRight ? b.x : b.x + b.w;
  const y2 = b.y + Math.min(b.h / 2, HEADER_H + ROW_H);
  const mid = (x1 + x2) / 2;
  return `M ${x1} ${y1} H ${mid} V ${y2} H ${x2}`;
}

/**
 * Build a self-contained SVG for a schema.
 *
 * @param {Array} tables    relational-model tables (name, schema, columns, …)
 * @param {Array} rels      computeRelationships() output
 * @param {Object} [opts]   { maxTables, title, linkFor }
 * @returns {{ svg: string, width: number, height: number, omitted: number }|null}
 */
export function buildSchemaSvg(tables, rels = [], opts = {}) {
  const maxTables = opts.maxTables ?? 60;
  const all = (tables || []).filter((t) => t && t.name);
  if (!all.length) return null;

  // A 400-table diagram is a grey smear on a page. Draw the most connected
  // tables and say plainly how many were left out, rather than pretending.
  const degree = new Map();
  for (const r of rels) {
    const bump = (s, t) => degree.set(`${s}.${t}`, (degree.get(`${s}.${t}`) || 0) + 1);
    bump(r.fromSchema, r.fromTable);
    bump(r.toSchema, r.toTable);
  }
  const ranked = [...all].sort((a, b) => {
    const d = (degree.get(`${b.schema}.${b.name}`) || 0) - (degree.get(`${a.schema}.${a.name}`) || 0);
    return d || String(a.name).localeCompare(String(b.name));
  });
  const shown = ranked.slice(0, maxTables);
  const omitted = all.length - shown.length;

  const keep = new Set(shown.map((t) => `${t.schema}.${t.name}`));
  const edges = rels.filter((r) =>
    keep.has(`${r.fromSchema}.${r.fromTable}`) && keep.has(`${r.toSchema}.${r.toTable}`));

  const { positions, bounds } = layoutSchema(shown, edges, { displayMode: 'all' });
  if (!bounds.w || !bounds.h) return null;

  const pad = 24;
  const width = Math.round(bounds.w + pad * 2);
  const height = Math.round(bounds.h + pad * 2);

  const parts = [];
  parts.push(`<rect width="${width}" height="${height}" fill="${C.paper}"/>`);
  parts.push(`<g transform="translate(${pad},${pad})">`);

  // Connectors first so cards paint over the line ends.
  for (const r of edges) {
    const a = positions[nodeId(r.fromSchema, r.fromTable)];
    const b = positions[nodeId(r.toSchema, r.toTable)];
    if (!a || !b) continue;
    const dash = r.optional ? ' stroke-dasharray="5 4"' : '';
    parts.push(`<path d="${connector(a, b)}" fill="none" stroke="${C.edge}" stroke-width="1.2"${dash}/>`);
  }

  for (const t of shown) {
    const p = positions[nodeId(t.schema, t.name)];
    if (!p) continue;
    const isView = t.kind && t.kind !== 'table';
    const cols = (t.columns || []).slice(0, MAX_ROWS);
    const hidden = (t.columns || []).length - cols.length;

    parts.push(`<g transform="translate(${Math.round(p.x)},${Math.round(p.y)})">`);
    parts.push(`<rect width="${p.w}" height="${p.h}" rx="4" fill="${C.cardFill}" stroke="${C.cardStroke}"/>`);
    parts.push(`<path d="M0 4 a4 4 0 0 1 4 -4 h${p.w - 8} a4 4 0 0 1 4 4 v${HEADER_H - 4} h-${p.w} z" fill="${isView ? C.headerFillView : C.headerFill}"/>`);
    // The id lets the table list in the documentation link into the diagram.
    parts.push(`<text x="8" y="17" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="${C.title}">${esc(t.name)}${isView ? ' (view)' : ''}</text>`);

    cols.forEach((col, i) => {
      const y = HEADER_H + i * ROW_H + 13;
      const mark = colMarker(col);
      if (mark) {
        parts.push(`<text x="7" y="${y}" font-family="ui-monospace, monospace" font-size="7.5" font-weight="700" fill="${mark.fill}">${mark.glyph}</text>`);
      }
      parts.push(`<text x="26" y="${y}" font-family="system-ui, sans-serif" font-size="10.5" fill="${C.colText}">${esc(col.name)}</text>`);
      parts.push(`<text x="${p.w - 8}" y="${y}" text-anchor="end" font-family="ui-monospace, monospace" font-size="9" fill="${C.typeText}">${esc(col.type || '')}</text>`);
    });
    if (hidden > 0) {
      const y = HEADER_H + cols.length * ROW_H + 13;
      parts.push(`<text x="26" y="${y}" font-family="system-ui, sans-serif" font-size="9.5" font-style="italic" fill="${C.more}">+ ${hidden} more</text>`);
    }
    parts.push('</g>');
  }

  parts.push('</g>');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${esc(opts.title || 'Schema diagram')}">${parts.join('')}</svg>`;
  return { svg, width, height, omitted };
}
