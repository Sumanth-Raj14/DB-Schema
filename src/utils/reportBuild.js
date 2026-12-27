import { compileExpr } from './calcExpr.js';
import { buildGroupedRows } from './reportGroups.js';
/**
 * reportBuild.js — a report spec → one self-contained, printable HTML document.
 *
 * Pure: no DOM, no fetches, no clock of its own (the caller stamps it). Every
 * asset is inline, because a printed report that needs the network is a report
 * that prints blank on the day it matters.
 *
 * Spec:
 *   { title, notes, columns[], rows[], layout, groupBy, aggregates, page, barcode }
 *   layout      'table' (rows in a grid) | 'labels' (one card per row)
 *   groupBy     column name — table layout groups, counts and subtotals by it
 *   aggregates  { [column]: 'sum'|'avg'|'min'|'max'|'count' }
 *   page        { size: 'A4'|'Letter'|'A5', orientation: 'portrait'|'landscape' }
 *   barcode     { col, svgFor(value) } — svgFor is supplied by the caller so
 *               this file needs no encoder and QR (which is async) still works
 */

export const AGGREGATES = ['', 'sum', 'avg', 'min', 'max', 'count'];
export const PAGE_SIZES = ['A4', 'Letter', 'A5'];

export function escapeHtml(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A cell as display text: objects become JSON, null becomes empty. */
export function cellText(v) {
  if (v == null) return '';
  if (typeof v === 'object') { try { return JSON.stringify(v); } catch { return String(v); } }
  return String(v);
}

/** Numeric reading of a cell, tolerating thousands separators. NaN when it isn't a number. */
function num(v) {
  if (typeof v === 'number') return v;
  if (v == null || v === '') return NaN;
  return Number(String(v).replace(/,/g, ''));
}

const round = (n) => (Number.isInteger(n) ? n : Math.round(n * 100) / 100);

/**
 * Apply one aggregate to a column across rows.
 * `count` counts rows that actually have a value — a column of 100 rows with 3
 * filled in should report 3, not 100.
 */
export function aggregate(kind, rows, col) {
  if (!kind) return null;
  const raw = rows.map((r) => (r || {})[col]);
  if (kind === 'count') return raw.filter((v) => v != null && v !== '').length;
  const nums = raw.map(num).filter((n) => Number.isFinite(n));
  if (!nums.length) return null;
  if (kind === 'sum') return round(nums.reduce((a, b) => a + b, 0));
  if (kind === 'avg') return round(nums.reduce((a, b) => a + b, 0) / nums.length);
  // reduce, not Math.min(...nums): spreading ~120k+ arguments overflows the stack.
  if (kind === 'min') return round(nums.reduce((a, b) => (b < a ? b : a)));
  if (kind === 'max') return round(nums.reduce((a, b) => (b > a ? b : a)));
  return null;
}

/**
 * Split rows into groups, preserving the order each group's key first appeared —
 * a report that silently re-sorts is a report nobody can reconcile against the
 * grid it came from.
 */
export function groupRows(rows, col) {
  if (!col) return [{ key: null, rows }];
  const groups = new Map();
  for (const r of rows) {
    const key = cellText((r || {})[col]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.entries()].map(([key, rs]) => ({ key, rows: rs }));
}

const REPORT_CSS = `
  * { box-sizing: border-box; }
  body { font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; color: #1e293b; background: #fff; margin: 24px; line-height: 1.5; }
  h1 { font-size: 22px; margin: 0 0 4px; padding-bottom: 8px; border-bottom: 3px solid #b5bc38; }
  .notes { margin: 12px 0 0; color: #334155; white-space: pre-wrap; }
  .meta { margin: 10px 0 20px; font-size: 12px; color: #64748b; }
  table { border-collapse: collapse; width: 100%; font-size: 12px; }
  th, td { border: 1px solid #cbd5e1; padding: 6px 9px; text-align: left; vertical-align: top; }
  thead th { background: #f1f5f9; text-transform: uppercase; letter-spacing: 0.06em; font-size: 10.5px; color: #475569; }
  tbody tr:nth-child(even) td { background: #f8fafc; }
  .grp td { background: #e2e8f0 !important; font-weight: 700; }
  .tot td { background: #f1f5f9 !important; font-weight: 700; }
  .grand td { background: #b5bc38 !important; color: #1a1c10; font-weight: 700; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .bc svg { display: block; }
  .labels { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; }
  .label { border: 1px solid #cbd5e1; border-radius: 4px; padding: 10px; page-break-inside: avoid; break-inside: avoid; }
  .label dl { margin: 0; font-size: 11px; }
  .label dt { color: #64748b; text-transform: uppercase; letter-spacing: 0.05em; font-size: 9px; }
  .label dd { margin: 0 0 6px; font-size: 12px; }
  .label .bc { margin-top: 8px; }
  @media print {
    body { margin: 0; }
    thead { display: table-header-group; }
    tr { page-break-inside: avoid; }
  }
`;

/**
 * Add calculated columns to each row before the report is built.
 *
 * Each field is {name, expr}; the expression is compiled ONCE and run per row
 * (see calcExpr.js — a real parser, never eval). A field whose expression is
 * broken, or whose value throws on a given row, yields null for that cell
 * rather than taking the whole report down. Runtime `params` feed any :name
 * placeholders in the expressions.
 *
 * @returns {{rows, columns, errors}}  errors names any field that would not compile.
 */
export function applyCalculated(rows, columns, calculated = [], params = {}) {
  const fields = (calculated || []).filter((f) => f && f.name && f.expr);
  if (!fields.length) return { rows: rows || [], columns: columns || [], errors: [] };

  const errors = [];
  const compiled = [];
  for (const f of fields) {
    try { compiled.push({ name: f.name, fn: compileExpr(f.expr) }); }
    catch (e) { errors.push({ name: f.name, error: e.message }); }
  }

  const outRows = (rows || []).map((r) => {
    const next = { ...r };
    for (const c of compiled) {
      try { next[c.name] = c.fn.evaluate(r, params); }
      catch { next[c.name] = null; }   // a per-row failure is one blank cell
    }
    return next;
  });
  // New columns append after the existing ones, in the order declared.
  const names = compiled.map((c) => c.name).filter((n) => !(columns || []).includes(n));
  return { rows: outRows, columns: [...(columns || []), ...names], errors };
}

/** Build the whole document. `stamp` is passed in so the output stays reproducible. */
export function buildReportHtml(spec = {}) {
  const {
    title = 'Report', notes = '', columns = [], rows = [],
    layout = 'table', groupBy = '', aggregates = {},
    page = {}, barcode = null, stamp = '',
  } = spec;

  const cols = columns.filter(Boolean);
  const bcCol = barcode?.col && barcode.svgFor ? barcode.col : null;
  const bcFor = (row) => {
    if (!bcCol) return '';
    try {
      const svg = barcode.svgFor(cellText((row || {})[bcCol]));
      return svg || '';
    } catch {
      // One unencodable value must not take the whole report down with it.
      return '<span class="bcErr">—</span>';
    }
  };

  const size = PAGE_SIZES.includes(page.size) ? page.size : 'A4';
  const orientation = page.orientation === 'landscape' ? 'landscape' : 'portrait';
  const pageCss = `@page { size: ${size} ${orientation}; margin: 14mm; }`;

  const aggCols = cols.filter((c) => aggregates[c]);
  const hasAggs = aggCols.length > 0;
  const isNumericAgg = (c) => aggregates[c] && aggregates[c] !== 'count';

  const totalsRow = (rs, label, cls) => {
    const cells = cols.map((c, i) => {
      if (i === 0) return `<td>${escapeHtml(label)}</td>`;
      const v = aggregate(aggregates[c], rs, c);
      return `<td class="${isNumericAgg(c) ? 'num' : ''}">${v == null ? '' : escapeHtml(String(v))}</td>`;
    });
    if (bcCol) cells.push('<td></td>');
    return `<tr class="${cls}">${cells.join('')}</tr>`;
  };

  let content = '';
  if (layout === 'labels') {
    const cards = rows.map((r) => {
      const lines = cols.map((c) =>
        `<dt>${escapeHtml(c)}</dt><dd>${escapeHtml(cellText((r || {})[c]))}</dd>`).join('');
      const bc = bcCol ? `<div class="bc">${bcFor(r)}</div>` : '';
      return `<div class="label"><dl>${lines}</dl>${bc}</div>`;
    }).join('');
    content = `<div class="labels">${cards}</div>`;
  } else if (Array.isArray(groupBy) && groupBy.filter(Boolean).length > 1) {
    // Multi-level grouping: render from the flat render-row list so subtotals
    // nest correctly at every level. The single-group path below is left
    // untouched, so nothing that worked before changes.
    content = renderGroupedTable({
      cols, rows, groupBy: groupBy.filter(Boolean), aggregates, bcCol, bcFor, isNumericAgg,
    });
  } else {
    const gb = Array.isArray(groupBy) ? (groupBy.filter(Boolean)[0] || '') : groupBy;
    const head = `<tr>${cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}${bcCol ? `<th>${escapeHtml(bcCol)}</th>` : ''}</tr>`;
    const span = cols.length + (bcCol ? 1 : 0);

    const body = groupRows(rows, gb).map((g) => {
      const header = gb
        ? `<tr class="grp"><td colspan="${span}">${escapeHtml(gb)}: ${escapeHtml(g.key || '(blank)')} — ${g.rows.length} row${g.rows.length === 1 ? '' : 's'}</td></tr>`
        : '';
      const body_ = g.rows.map((r) => {
        const cells = cols.map((c) =>
          `<td class="${isNumericAgg(c) ? 'num' : ''}">${escapeHtml(cellText((r || {})[c]))}</td>`).join('');
        const bc = bcCol ? `<td class="bc">${bcFor(r)}</td>` : '';
        return `<tr>${cells}${bc}</tr>`;
      }).join('');
      // A subtotal only means something when the rows above it are a subset.
      const sub = gb && hasAggs ? totalsRow(g.rows, `Subtotal (${g.key || '(blank)'})`, 'tot') : '';
      return header + body_ + sub;
    }).join('');

    const grand = hasAggs ? totalsRow(rows, 'Total', 'grand') : '';
    content = `<table><thead>${head}</thead><tbody>${body}${grand}</tbody></table>`;
  }

  const notesBlock = String(notes).trim() ? `<p class="notes">${escapeHtml(notes)}</p>` : '';
  const meta = [
    stamp ? `Generated ${escapeHtml(stamp)}` : '',
    `${rows.length} row${rows.length === 1 ? '' : 's'}`,
    `${cols.length} column${cols.length === 1 ? '' : 's'}`,
    (Array.isArray(groupBy) ? groupBy.filter(Boolean).length : groupBy) ? `grouped by ${escapeHtml(Array.isArray(groupBy) ? groupBy.filter(Boolean).join(' › ') : groupBy)}` : '',
  ].filter(Boolean).join(' &middot; ');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${pageCss}${REPORT_CSS}</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
${notesBlock}
<div class="meta">${meta}</div>
${content}
</body>
</html>`;
}

/**
 * Render a multi-level grouped table from the flat render-row list.
 *
 * Indentation of a group header and its subtotal encodes depth, so a reader
 * can see the nesting. The subtotal label repeats the group key it closes,
 * because a bare "Subtotal" three levels deep tells you nothing.
 */
function renderGroupedTable({ cols, rows, groupBy, aggregates, bcCol, bcFor, isNumericAgg }) {
  const span = cols.length + (bcCol ? 1 : 0);
  const aggList = cols.filter((c) => aggregates[c]).map((c) => ({ col: c, kind: aggregates[c] }));
  const { rows: renderRows } = buildGroupedRows(rows, { groupBy, aggregates: aggList });

  const head = `<tr>${cols.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}${bcCol ? `<th>${escapeHtml(bcCol)}</th>` : ''}</tr>`;

  const totalsCells = (totals, label) => {
    const cells = cols.map((c, i) => {
      if (i === 0) return `<td>${escapeHtml(label)}</td>`;
      const v = totals[c];
      return `<td class="${aggregates[c] && aggregates[c] !== 'count' ? 'num' : ''}">${v == null ? '' : escapeHtml(String(v))}</td>`;
    });
    if (bcCol) cells.push('<td></td>');
    return cells.join('');
  };

  const body = renderRows.map((rr) => {
    if (rr.kind === 'group') {
      const pad = '&nbsp;'.repeat(rr.depth * 3);
      return `<tr class="grp"><td colspan="${span}">${pad}${escapeHtml(rr.column)}: ${escapeHtml(rr.key || '(blank)')} — ${rr.count} row${rr.count === 1 ? '' : 's'}</td></tr>`;
    }
    if (rr.kind === 'data') {
      const cells = cols.map((c) => `<td class="${isNumericAgg(c) ? 'num' : ''}">${escapeHtml(cellText((rr.row || {})[c]))}</td>`).join('');
      const bc = bcCol ? `<td class="bc">${bcFor(rr.row)}</td>` : '';
      return `<tr>${cells}${bc}</tr>`;
    }
    if (rr.kind === 'subtotal') {
      return `<tr class="tot">${totalsCells(rr.totals, `Subtotal (${rr.key || '(blank)'})`)}</tr>`;
    }
    // grandtotal
    return `<tr class="grand">${totalsCells(rr.totals, 'Total')}</tr>`;
  }).join('');

  return `<table><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

/** Turn a title into a safe-ish filename. */
export function reportFileName(t) {
  const base = String(t || 'report').trim().replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '');
  return `${base || 'report'}.html`;
}
