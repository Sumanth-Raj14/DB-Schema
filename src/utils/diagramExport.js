// ─────────────────────────────────────────────────────────────
//  Diagram interop exports: DBML (dbdiagram.io) and Mermaid ERD.
//  Pure functions over the app's { measurements, rows } model.
//  Relationships come from the field-level `fk = "table.column"` ref.
// ─────────────────────────────────────────────────────────────

import { downloadBlob } from './exportUtils.js';
import { pageCss, fitToPage, linkCounts, fontStack } from './diagramPrint.js';

const ident = (s) => String(s || '').replace(/[^a-zA-Z0-9_]/g, '_');

// Map the model's (dtype, itype) to a human-readable SQL-ish type for diagrams.
export function readableType(row) {
  if (row.itype === 'float') return 'float';
  const d = String(row.dtype || '').toLowerCase();
  if (d.startsWith('bit')) return 'boolean';
  if (d === 'i32' || d === 'u32') return 'bigint';
  if (d === 'i16') return 'smallint';
  if (d === 'u16') return 'integer';
  return 'varchar';
}

const fieldsOf = (rows, id) => (rows || []).filter(r => r.sub === id && r.key);

// ── DBML (dbdiagram.io) ──────────────────────────────────────
// Tables with inline column settings, plus `Ref:` lines for FKs.
export function exportDBML(measurements, rows) {
  const out = [];
  const refs = [];
  (measurements || []).forEach(m => {
    const isView = m.objType === 'view' || m.objType === 'matview';
    const cols = fieldsOf(rows, m.id);
    if (isView) out.push(`// ${m.objType === 'matview' ? 'materialized view' : 'view'}: ${ident(m.id)}`);
    out.push(`Table ${ident(m.id)} {`);
    if (cols.length === 0) out.push('  id integer [pk]');
    cols.forEach(c => {
      const settings = [];
      if (c.pk) settings.push('pk');
      if (c.ai) settings.push('increment');
      if (c.nn && !c.pk) settings.push('not null');
      if (c.uq && !c.pk) settings.push('unique');
      if (c.def) settings.push(`default: \`${String(c.def).replace(/`/g, '')}\``);
      if (c.desc) settings.push(`note: '${String(c.desc).replace(/'/g, "")}'`);
      const s = settings.length ? ` [${settings.join(', ')}]` : '';
      out.push(`  ${ident(c.key)} ${readableType(c)}${s}`);
      // Collect FK ref: child.col > parent.col  (many-to-one)
      if (c.fk) {
        const [pt, pc] = String(c.fk).split('.');
        if (pt && pc) refs.push(`Ref: ${ident(m.id)}.${ident(c.key)} > ${ident(pt)}.${ident(pc)}`);
      }
    });
    out.push('}');
    out.push('');
  });
  return out.concat(refs).join('\n') + '\n';
}

// ── Mermaid ERD ──────────────────────────────────────────────
// erDiagram with entities and crow's-foot relationships.
export function exportMermaid(measurements, rows) {
  const lines = ['erDiagram'];
  (measurements || []).forEach(m => {
    const cols = fieldsOf(rows, m.id);
    lines.push(`  ${ident(m.id)} {`);
    if (cols.length === 0) lines.push('    integer id PK');
    cols.forEach(c => {
      const keys = [];
      if (c.pk) keys.push('PK');
      if (c.fk) keys.push('FK');
      // Mermaid: <type> <name> [PK|FK] "comment"
      lines.push(`    ${readableType(c)} ${ident(c.key)}${keys.length ? ' ' + keys.join(',') : ''}`);
    });
    lines.push('  }');
  });
  // Relationships: child }o--|| parent (many optional to one mandatory).
  (measurements || []).forEach(m => {
    fieldsOf(rows, m.id).forEach(c => {
      if (!c.fk) return;
      const [pt] = String(c.fk).split('.');
      if (pt) lines.push(`  ${ident(pt)} ||--o{ ${ident(m.id)} : "${ident(c.key)}"`);
    });
  });
  return lines.join('\n') + '\n';
}

// ── SVG export ───────────────────────────────────────────────
// Self-contained vector ER diagram with a grid auto-layout (independent of the
// interactive diagram's DOM positions, so it works headlessly and for export).
export function exportSVGString(measurements, rows, opts = {}) {
  // The chosen family is resolved once here, so every text element and the
  // legend agree; two different stacks in one document is how a diagram ends
  // up with mismatched metrics between its boxes and its labels.
  const family = fontStack(opts.font);
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const BW = 220, HDR = 26, ROW = 18, GAP_X = 70, GAP_Y = 50, PAD = 30;
  const cols = Math.max(1, Math.ceil(Math.sqrt(measurements.length || 1)));
  const pos = {};
  let x = PAD, y = PAD, rowMaxH = 0, col = 0, maxRight = 0;
  const boxes = (measurements || []).map((m) => {
    const fields = fieldsOf(rows, m.id);
    const h = HDR + Math.max(1, fields.length) * ROW + 8;
    const b = { m, fields, x, y, w: BW, h };
    pos[m.id] = b;
    maxRight = Math.max(maxRight, x + BW);
    rowMaxH = Math.max(rowMaxH, h);
    if (++col >= cols) { col = 0; x = PAD; y += rowMaxH + GAP_Y; rowMaxH = 0; }
    else { x += BW + GAP_X; }
    return b;
  });
  const width = maxRight + PAD;
  const height = (boxes.length ? Math.max(...boxes.map(b => b.y + b.h)) : 0) + PAD;

  const edges = [];
  (rows || []).forEach((r) => {
    if (!r.fk) return;
    const tgt = String(r.fk).split('.')[0];
    if (pos[r.sub] && pos[tgt] && r.sub !== tgt) {
      const a = pos[r.sub], b = pos[tgt];
      edges.push(`<line x1="${a.x + a.w / 2}" y1="${a.y + a.h / 2}" x2="${b.x + b.w / 2}" y2="${b.y + b.h / 2}" stroke="#94a3b8" stroke-width="1.5" marker-end="url(#arrow)"/>`);
    }
  });

  const boxSvg = boxes.map(({ m, fields, x: bx, y: by, w, h }) => {
    const color = esc(m.color || '#3b82f6');
    const rowsSvg = (fields.length ? fields : [{ key: '(no columns)' }]).map((f, i) => {
      const fy = by + HDR + i * ROW + 13;
      const marks = [f.pk ? 'PK' : '', f.fk ? 'FK' : '', f.uq ? 'UQ' : ''].filter(Boolean).join(' ');
      return `<text x="${bx + 8}" y="${fy}" font-size="11" fill="#cbd5e1">${esc(f.key)}</text>` +
        (marks ? `<text x="${bx + w - 8}" y="${fy}" font-size="9" fill="#64748b" text-anchor="end">${marks}</text>` : '');
    }).join('');
    return `<g>
      <rect x="${bx}" y="${by}" width="${w}" height="${h}" rx="6" fill="#161b24" stroke="${color}" stroke-width="1.5"/>
      <rect x="${bx}" y="${by}" width="${w}" height="${HDR}" rx="6" fill="${color}" opacity="0.18"/>
      <text x="${bx + 8}" y="${by + 17}" font-size="12" font-weight="700" fill="#e2e8f0">${esc(m.label || m.id)}</text>
      ${rowsSvg}
    </g>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="${family}">
  <defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 Z" fill="#94a3b8"/></marker></defs>
  <rect width="${width}" height="${height}" fill="#0d1117"/>
  ${edges.join('\n')}
  ${boxSvg}
</svg>`;
}

// Download wrappers matching the (measurements, rows, config) export signature used
// by the Exports grid.
export const exportSVGFile = (measurements, rows, opts = {}) => {
  downloadBlob(new Blob([exportSVGString(measurements, rows, opts)], { type: 'image/svg+xml' }), 'schema.svg');
  return { success: true };
};

// Diagram → PDF via the browser's print pipeline (no extra dependency): open the SVG
// in a print window so the user can "Save as PDF". Reuses the tested SVG renderer.
// `opts` is the print settings from diagramPrint.js; the existing callers pass their
// generic export config, which has none of these keys, so they keep their old output
// except that a wide diagram is now scaled to fit instead of cropped at the edge.
export const exportDiagramPDF = (measurements, rows, opts = {}) => {
  const svg = exportSVGString(measurements, rows, opts);
  const m = /<svg[^>]*\swidth="(\d+(?:\.\d+)?)"[^>]*\sheight="(\d+(?:\.\d+)?)"/.exec(svg);
  const { scale, pages } = fitToPage({ width: m ? +m[1] : 0, height: m ? +m[2] : 0 }, opts);

  // Scaled down, individual edges stop being readable, so the links are also
  // listed as text — that is the information the shrink costs you.
  const links = linkCounts({ measurements, rows });
  const names = Object.keys(links);
  const legend = names.length
    ? `<div class="lg">${names.length} relationship${names.length === 1 ? '' : 's'}` +
      (pages > 1 ? ` · ${pages} sheets at 1:1` : '') + '<ul>' +
      names.map((k) => `<li>${k.replace('->', ' → ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')} (${links[k]})</li>`).join('') + '</ul></div>'
    : '';

  const w = typeof window !== 'undefined' ? window.open('', '_blank') : null;
  if (!w) return { error: 'Popup blocked — allow popups to export the diagram as PDF.' };
  w.document.write(`<!doctype html><html><head><title>Schema Diagram</title>` +
    `<style>${pageCss(opts)} html,body{margin:0;background:#0d1117}` +
    `.sh{transform:scale(${scale});transform-origin:top left}` +
    `.lg{color:#94a3b8;font:11px ${fontStack(opts.font)};padding:8px}` +
    `.lg ul{margin:4px 0 0;padding-left:16px}</style></head>` +
    `<body><div class="sh">${svg}</div>${legend}` +
    `<scr` + `ipt>window.onload=function(){setTimeout(function(){window.print();},150);};</scr` + `ipt></body></html>`);
  w.document.close();
  return { success: true, scale, pages };
};
export const exportDBMLFile = (measurements, rows) => {
  downloadBlob(new Blob([exportDBML(measurements, rows)], { type: 'text/plain' }), 'schema.dbml');
  return { success: true };
};
export const exportMermaidFile = (measurements, rows) => {
  downloadBlob(new Blob([exportMermaid(measurements, rows)], { type: 'text/plain' }), 'schema.mermaid.md');
  return { success: true };
};
