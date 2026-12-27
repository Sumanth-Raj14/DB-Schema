// ─────────────────────────────────────────────────────────────
//  Print settings for the ER diagram export.
//  Pure maths over millimetres — no DOM, so the part that can be wrong
//  (the fit) is testable headlessly.
// ─────────────────────────────────────────────────────────────

/** Real sheet sizes in millimetres, portrait. */
export const PAPER_SIZES = {
  A4: { width: 210, height: 297 },
  // A5 is not offered for diagrams, but the report generator's page picker does
  // offer it — without it here a report set to A5 would silently print A4.
  A5: { width: 148, height: 210 },
  A3: { width: 297, height: 420 },
  Letter: { width: 215.9, height: 279.4 },
  Legal: { width: 215.9, height: 355.6 },
  Tabloid: { width: 279.4, height: 431.8 },
};

// SVG user units are CSS px, and CSS defines px at 96dpi. Everything else here
// is mm, so this is the one conversion in the file.
const MM_PER_PX = 25.4 / 96;
const toMm = (px) => Number(px) * MM_PER_PX;

const DEFAULTS = { paper: 'A4', orientation: 'portrait', marginMm: 8, fit: true };

/** Sheet size in mm for a paper name, swapped when landscape. */
export function paperMm(paper = 'A4', orientation = 'portrait') {
  // An unknown paper name falls back rather than throwing: a stale user
  // preference must not be able to kill the export.
  const p = PAPER_SIZES[paper] || PAPER_SIZES.A4;
  return orientation === 'landscape'
    ? { width: p.height, height: p.width }
    : { width: p.width, height: p.height };
}

const marginOf = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : DEFAULTS.marginMm);

/**
 * One `@page` rule for the print window.
 * Explicit mm rather than the CSS keyword `A4 landscape`, because CSS has no
 * keyword for Tabloid and Legal renders inconsistently across engines —
 * dimensions are understood everywhere.
 */
export function pageCss({ paper, orientation, marginMm } = {}) {
  const { width, height } = paperMm(paper || DEFAULTS.paper, orientation);
  return `@page { size: ${width}mm ${height}mm; margin: ${marginOf(marginMm)}mm; }`;
}

/**
 * How to place a `width` × `height` px diagram on the chosen sheet.
 * Returns { scale, pages }:
 *   scale  shrink factor to fit on one sheet, never above 1 — a diagram
 *          smaller than the page is left at its own size rather than blown up.
 *   pages  how many sheets a 1:1 print would need. Reported whatever the scale,
 *          because the failure this prevents is a diagram silently cropped at
 *          the page edge: the caller can say "3 sheets at 1:1" instead.
 */
export function fitToPage({ width, height } = {}, opts = {}) {
  const { paper, orientation, marginMm, fit = DEFAULTS.fit } = opts;
  const page = paperMm(paper || DEFAULTS.paper, orientation);
  const m = marginOf(marginMm);
  const availW = Math.max(1, page.width - 2 * m);
  const availH = Math.max(1, page.height - 2 * m);

  const wMm = toMm(width);
  const hMm = toMm(height);
  // An empty or unmeasured diagram is one blank sheet, not a division by zero.
  if (!(wMm > 0) || !(hMm > 0)) return { scale: 1, pages: 1 };

  const pages = Math.ceil(wMm / availW) * Math.ceil(hMm / availH);
  const raw = Math.min(availW / wMm, availH / hMm);
  const scale = fit ? Math.min(1, raw) : 1;
  return { scale: Math.round(scale * 10000) / 10000, pages };
}

/**
 * Relationship → number of FK links joining those two tables.
 * Keyed `child->parent`; a composite FK counts once per column, which is what
 * makes it worth printing (two links on one edge are indistinguishable once the
 * diagram is scaled down). Counts exactly the edges exportSVGString draws —
 * known tables only, no self-references — so the legend matches the picture.
 */
export function linkCounts(model = {}) {
  const { measurements = [], rows = [] } = model;
  const known = new Set(measurements.map((m) => m && m.id).filter(Boolean));
  const out = {};
  rows.forEach((r) => {
    if (!r || !r.fk) return;
    const parent = String(r.fk).split('.')[0];
    if (!known.has(r.sub) || !known.has(parent) || r.sub === parent) return;
    const key = `${r.sub}->${parent}`;
    out[key] = (out[key] || 0) + 1;
  });
  return out;
}

/**
 * Fonts offered for the diagram.
 *
 * Every stack ends in a generic family, because an SVG exported from here is
 * opened on machines that do not have the first choice installed — a diagram
 * that silently falls back to the browser default at a different metric
 * reflows and can overlap its own boxes.
 *
 * Deliberately short: these are the families present on essentially every
 * Windows, macOS and Linux desktop, plus the app's own default.
 */
export const DIAGRAM_FONTS = [
  { id: 'default', label: 'Inter (default)', stack: 'Inter, system-ui, sans-serif' },
  { id: 'system', label: 'System UI', stack: 'system-ui, -apple-system, Segoe UI, sans-serif' },
  { id: 'arial', label: 'Arial / Helvetica', stack: 'Arial, Helvetica, sans-serif' },
  { id: 'times', label: 'Times New Roman', stack: '"Times New Roman", Times, serif' },
  { id: 'georgia', label: 'Georgia', stack: 'Georgia, "Times New Roman", serif' },
  { id: 'mono', label: 'Monospace', stack: 'ui-monospace, Consolas, "Courier New", monospace' },
];

const FONT_BY_ID = Object.fromEntries(DIAGRAM_FONTS.map((f) => [f.id, f]));

/**
 * The CSS font-family for a chosen id. An unknown id falls back to the default
 * rather than returning nothing: an empty font-family makes the SVG inherit
 * whatever the viewer uses, which is the unpredictable case this exists to
 * avoid.
 */
export function fontStack(id) {
  return (FONT_BY_ID[id] || FONT_BY_ID.default).stack;
}
