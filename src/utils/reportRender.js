/**
 * reportRender.js — a report definition (reportModel.js) + rows + parameter
 * values → one self-contained, paged HTML document, plus a render profile.
 *
 * The renderer paginates itself instead of leaving it to the browser's print
 * engine: "last page footer" and "this row split across a page" both need to
 * know where pages break, and only the code that places the bands knows that.
 * Every band has a fixed height, so the layout here is the layout that prints.
 *
 * A report is database data rendered as HTML, which makes it an XSS surface.
 * So this file trusts nothing in the definition either — it may come from the
 * designer mid-edit, before validation — and every value is guarded where it
 * meets the markup: text through escapeHtml, colours through isColor, lengths
 * through `px`, keywords through allow-lists. Nothing here throws on bad input;
 * a bad value is simply left out.
 */
import { escapeHtml, cellText, aggregate, AGGREGATES, PAGE_SIZES } from './reportBuild.js';
import { barcodeSvg } from './barcode.js';
import { pageBox, isColor, isImageSrc, ALIGNS, BARCODE_TYPES } from './reportModel.js';

/** A runaway definition (a 5000 px band on a 1 px body) stops here rather than hanging the preview. */
export const MAX_PAGES = 2000;
/**
 * The page cap does not bound the work: one page can hold a band of a thousand
 * controls each testing fifty conditions. So placing bands also spends this,
 * in emitted controls (see bandCost), and stops where it runs out.
 */
export const RENDER_BUDGET = 300000;
/**
 * Totals are a separate cost: each distinct total reads every row once, so
 * 5000 totals over 100k rows is 500M reads, nearly a minute. Past this many row
 * reads (about three seconds) a new total is left blank and counted in
 * profile.skippedTotals.
 */
export const TOTALS_BUDGET = 30e6;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);
/** A finite number clamped into range, else the fallback. Strings never pass, so "1px;color:red" cannot ride in. */
const px = (v, min, max, dflt = 0) =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v * 100) / 100)) : dflt);
const bandHeight = (part) => Math.round(px(part?.height, 0, 5000));

// A plain decimal, commas only as thousands groups. Number() would also read
// "0x1F", "1e3", "Infinity" and " " as numbers, none of which a cell means.
const DECIMAL_RE = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/;

/** A value as a number, or null. `big` is set for whole numbers so long ids compare exactly, past where a float rounds. */
function toDecimal(v) {
  if (typeof v === 'number') return Number.isNaN(v) ? null : { n: v, big: Number.isInteger(v) ? BigInt(v) : null };
  if (typeof v === 'bigint') return { n: Number(v), big: v };
  const m = typeof v === 'string' ? DECIMAL_RE.exec(v.trim()) : null;
  if (!m) return null;
  const [, sign, digits, frac = ''] = m;
  const int = digits.replace(/,/g, '');
  return { n: Number(`${sign}${int}.${frac || '0'}`), big: /^0*$/.test(frac) ? BigInt(`${sign}${int}`) : null };
}

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Numbers compare as numbers ("10" > 9), everything else as display text. */
function compare(a, b) {
  const s = cellText(a);
  const t = cellText(b);
  // Same text is the same value, whatever arithmetic would make of it.
  if (s === t) return 0;
  const x = toDecimal(a);
  const y = toDecimal(b);
  if (x && y) return x.big !== null && y.big !== null ? order(x.big, y.big) : order(x.n, y.n);
  return order(s, t);
}

const isEmpty = (v) => v == null || (typeof v === 'string' && v.trim() === '');

const OPS = {
  eq: (d) => d === 0, ne: (d) => d !== 0,
  lt: (d) => d < 0, gt: (d) => d > 0, lte: (d) => d <= 0, gte: (d) => d >= 0,
};

/**
 * What a field reference reads:
 *   'col'     the column on the current row
 *   ':name'   a parameter (the caller's value, else the definition's default)
 *   '@page'   this page's number, '@pages' the page count
 * Own properties only, so a column named "constructor" reads nothing rather
 * than the Object prototype.
 */
export function resolveValue(ref, ctx) {
  const key = String(ref ?? '');
  if (key === '@page') return ctx.page;
  if (key === '@pages') return ctx.pages;
  if (key.startsWith(':')) return ctx.params?.get(key.slice(1));
  return isObj(ctx.row) && Object.hasOwn(ctx.row, key) ? ctx.row[key] : undefined;
}

/**
 * NULL, missing and blank are "no value", not a value below every number: a
 * blank qty must not light up a "qty < 10" warning. They match only eq/ne,
 * where no value equals no value and differs from anything else.
 */
export function conditionMatches(cond, ctx) {
  if (!isObj(cond) || !Object.hasOwn(OPS, cond.op)) return false;
  const a = resolveValue(cond.field, ctx);
  const ea = isEmpty(a);
  const eb = isEmpty(cond.value);
  if (ea || eb) return cond.op === 'eq' ? ea && eb : cond.op === 'ne' ? ea !== eb : false;
  return OPS[cond.op](compare(a, cond.value));
}

/** Where label `index` lands: which sheet, and which row/column on it. */
export function labelSlot(index, labels) {
  const rows = labels.rows;
  const cols = labels.columns;
  const k = index % (rows * cols);
  const down = labels.order === 'down';
  return {
    sheet: Math.floor(index / (rows * cols)),
    row: down ? k % rows : Math.floor(k / cols),
    col: down ? Math.floor(k / rows) : k % cols,
  };
}

// ── controls ───────────────────────────────────────────────────────────

/**
 * Text with an optional fill-in character: the leader that runs to the edge of
 * the box ("Total ........" or "****1,250.00" check protection). It is drawn
 * with CSS (a flex leader clipped by overflow) because the renderer cannot
 * measure text without a DOM.
 */
function textHtml(text, c, align, w) {
  const body = escapeHtml(text);
  const fill = typeof c.fillIn === 'string' ? ([...c.fillIn][0] || '') : '';
  if (!fill) return body;
  // ponytail: count estimated from width and font size; overshoot is clipped,
  // and only an unusually narrow fill character could leave a gap.
  const count = Math.min(2000, Math.ceil(w / Math.max(1, px(c.fontSize, 1, 400, 12) * 0.25)) + 1);
  const lead = `<span class="lead">${escapeHtml(fill.repeat(count))}</span>`;
  const t = `<span class="lt">${body}</span>`;
  return `<span class="fl">${align === 'right' ? lead + t : align === 'center' ? lead + t + lead : t + lead}</span>`;
}

function fieldValue(c, ctx) {
  if (!c.aggregate || !AGGREGATES.includes(c.aggregate)) return resolveValue(c.field, ctx);
  // Every band of one render totals the same rows, so each total is worked out
  // once: a total in the detail band was otherwise rows x rows.
  const col = String(c.field ?? '');
  const key = `${c.aggregate}\0${col}`;
  if (!ctx.totals.has(key)) {
    const w = ctx.totalsWork;
    const reads = Math.max(1, ctx.rows.length);
    if (reads > w.left) { w.skipped += 1; ctx.totals.set(key, null); }
    else { w.left -= reads; ctx.totals.set(key, aggregate(c.aggregate, ctx.rows, col)); }
  }
  return ctx.totals.get(key);
}

// ponytail: with no DOM to measure, "fits on one line" is estimated at 0.75 em a
// character — wide on purpose, since guessing too wide only leaves a line
// unstretched, while guessing too narrow stretches a wrapped paragraph's last line.
const fitsOneLine = (text, fontSize, w) => !/[\r\n]/.test(text) && text.length * fontSize * 0.75 <= w;

function barcodeHtml(c, ctx, scripted) {
  const value = cellText(scripted !== undefined ? scripted : resolveValue(c.field, ctx));
  if (!value) return '';
  try {
    return `<div class="bc">${barcodeSvg(value, BARCODE_TYPES.includes(c.symbology) ? c.symbology : 'CODE128')}</div>`;
  } catch {
    // One unencodable value must not take the whole report down with it.
    return '<div class="bc bcErr">—</div>';
  }
}

/** What an object's own script returned for the row this band reads, or undefined. */
const scriptOf = (obj, scripted, ri) => scripted?.get(obj?.id)?.[ri ?? 0] ?? undefined;
/** A part's script hides it by returning false or { visible: false }. */
const partHidden = (part, scripted, ri) => {
  const s = scriptOf(part, scripted, ri);
  return s !== undefined && (s.value === false || s.visible === false);
};

function renderControl(c, ctx) {
  if (!isObj(c)) return '';
  const own = scriptOf(c, ctx.scripted, ctx.ri);
  if (own?.visible === false) return '';
  let { foreground: fg, background: bg } = c;
  let bold = c.bold === true;
  // Later matching conditions win, the same order a person reads them in the designer.
  for (const cond of arr(c.conditions)) {
    if (!conditionMatches(cond, ctx)) continue;
    const s = isObj(cond.style) ? cond.style : {};
    if (Object.hasOwn(s, 'foreground')) fg = s.foreground;
    if (Object.hasOwn(s, 'background')) bg = s.background;
    if (Object.hasOwn(s, 'bold')) bold = s.bold === true;
  }

  // The object's own script has the last word, over conditions too.
  if (own) {
    if (own.foreground !== undefined) fg = own.foreground;
    if (own.background !== undefined) bg = own.background;
    if (own.bold !== undefined) bold = own.bold === true;
  }
  const scriptedValue = own && own.value !== undefined;

  const w = px(c.w, 0, 10000);
  const h = px(c.h, 0, 10000);
  const style = [`left:${px(c.x, -10000, 10000)}px`, `top:${px(c.y, -10000, 10000)}px`, `width:${w}px`, `height:${h}px`];
  const rot = px(c.rotation, -360, 360);
  if (rot) style.push(`transform:rotate(${rot}deg)`);
  if (isColor(fg)) style.push(`color:${fg}`);
  if (isColor(bg)) style.push(`background-color:${bg}`);
  style.push(`font-size:${px(c.fontSize, 1, 400, 12)}px`);
  if (bold) style.push('font-weight:700');

  let inner = '';
  if (c.type === 'text' || c.type === 'field') {
    const align = ALIGNS.includes(c.align) ? c.align : 'left';
    const text = cellText(scriptedValue ? own.value : c.type === 'text' ? c.text : fieldValue(c, ctx));
    // text-align alone never justifies a single line, so a one-line caption needs
    // text-align-last too. On text that wraps it would also stretch the last
    // line of the paragraph, which justified print never does.
    const just = align === 'justify' && fitsOneLine(text, px(c.fontSize, 1, 400, 12), w) ? ';text-align-last:justify' : '';
    inner = `<div class="tx" style="text-align:${align}${just};opacity:${px(c.textOpacity, 0, 1, 1)}">${textHtml(text, c, align, w)}</div>`;
  } else if (c.type === 'image') {
    if (isImageSrc(c.src)) inner = `<img src="${escapeHtml(c.src)}" alt="">`;
  } else if (c.type === 'barcode') {
    inner = barcodeHtml(c, ctx, scriptedValue ? own.value : undefined);
  }

  // The border is its own layer so its opacity is independent of the text's.
  const bw = px(c.borderWidth, 0, 100);
  let border = '';
  if (bw && isColor(c.borderColor)) {
    const side = c.type === 'line' ? (w >= h ? 'border-top' : 'border-left') : 'border';
    border = `<div class="bd" style="${side}:${bw}px solid ${c.borderColor};opacity:${px(c.borderOpacity, 0, 1, 1)}"></div>`;
  }
  return `<div class="ctl" data-control="${escapeHtml(c.id)}" style="${style.join(';')}">${inner}${border}</div>`;
}

/**
 * One band instance. `offset`/`height` select a slice of the band: a band split
 * across pages is drawn whole on each page and clipped to its slice there.
 */
function bandHtml(part, at, ctx, cls = 'band') {
  const full = bandHeight(part);
  const controls = arr(part.controls).map((c) => renderControl(c, ctx)).join('');
  const row = ctx.rowIndex == null ? '' : ` data-row="${ctx.rowIndex}"`;
  const shift = at.offset ? `;margin-top:-${at.offset}px` : '';
  return `<div class="${cls}" data-part="${escapeHtml(part.id)}"${row} style="left:${at.left}px;top:${at.top}px;width:${at.width}px;height:${at.height}px">`
    + `<div class="bin" style="height:${full}px${shift}">${controls}</div></div>`;
}

// ── pages ──────────────────────────────────────────────────────────────

/**
 * What drawing one instance of a band spends from RENDER_BUDGET: the band, each
 * control, each condition it tests, and static text or an embedded image as the
 * controls its bytes would fill (about 300 bytes of markup each) — a 5 MB image
 * in a detail band is not one control's worth of output.
 */
function bandCost(part) {
  let n = 1;
  for (const c of arr(part?.controls)) {
    if (!isObj(c)) continue;
    const bytes = (typeof c.text === 'string' ? c.text.length : 0) + (typeof c.src === 'string' ? c.src.length : 0);
    n += 1 + arr(c.conditions).length + Math.floor(bytes / 300);
  }
  return n;
}

/** A sub-report's rows by the text of the field that links them. A NULL key matches nothing, as in SQL. */
function byKey(rows, field) {
  const out = new Map();
  for (const r of arr(rows)) {
    if (!isObj(r) || !Object.hasOwn(r, field) || r[field] == null) continue;
    const key = cellText(r[field]);
    if (!out.has(key)) out.set(key, []);
    out.get(key).push(r);
  }
  return out;
}

function bandPages(parts, rows, box, columns, base, timed, profile, subRows) {
  const header = parts.find((p) => p.kind === 'header');
  const footer = parts.find((p) => p.kind === 'footer');
  const last = parts.find((p) => p.kind === 'lastPageFooter');
  const hh = bandHeight(header);
  // ponytail: every page reserves the taller of footer and lastPageFooter, so
  // the final page never needs re-flowing; a per-page reservation would win
  // back the difference on the other pages.
  const fh = Math.max(bandHeight(footer), bandHeight(last));
  const width = Math.max(0, box.width - 2 * box.margin);
  const bodyH = Math.max(1, box.height - 2 * box.margin - hh - fh);

  // The first page is always drawn, so it is charged up front without a check.
  const drawn = (p) => (bandHeight(p) ? bandCost(p) : 0);
  const pageCost = drawn(header) + Math.max(drawn(footer), drawn(last));
  let budget = RENDER_BUDGET - pageCost;
  const spend = (n) => {
    if (n > budget) { profile.truncated = true; return false; }
    budget -= n;
    return true;
  };

  const pages = [{ bands: [], used: 0, firstRow: null }];
  const newPage = () => {
    if (pages.length >= MAX_PAGES) { profile.truncated = true; return false; }
    if (!spend(pageCost)) return false;
    pages.push({ bands: [], used: 0, firstRow: null });
    return true;
  };

  let lastRow = -1;
  const place = (part, rowIndex, child) => {
    const h = bandHeight(part);
    if (!h || profile.truncated || partHidden(part, base.scripted, rowIndex)) return;
    const cost = bandCost(part);
    // Keep-together moves a band that does not fit to a fresh page — unless it
    // is taller than a whole page, when splitting is the only way to print it.
    const top = pages.at(-1);
    if (part.keepTogether !== false && top.used > 0 && h > bodyH - top.used && h <= bodyH && !newPage()) return;
    let offset = 0;
    let firstPage = 0;
    let pieces = 0;
    while (offset < h) {
      const page = pages.at(-1);
      const room = bodyH - page.used;
      if (room <= 0) { if (!newPage()) return; continue; }
      // A split band is drawn whole on every page it touches, so each piece pays.
      if (!spend(cost)) return;
      const take = Math.min(room, h - offset);
      if (!pieces) firstPage = pages.length;
      page.bands.push({ part, rowIndex, child, top: page.used, offset, height: take });
      if (page.firstRow == null && rowIndex != null) page.firstRow = rowIndex;
      if (rowIndex != null && rowIndex > lastRow) lastRow = rowIndex;
      page.used += take;
      offset += take;
      pieces += 1;
    }
    if (pieces > 1) profile.splits.push({ part: part.id, row: rowIndex, page: firstPage });
  };

  /**
   * Newspaper columns: one block of columns per page, each with its own column
   * header and footer, detail rows filling them down or across. False when a
   * row and its column header and footer cannot fit on one page, and then the
   * rows print in a single full-width column rather than being cut off.
   */
  const colParts = { head: parts.find((p) => p.kind === 'columnHeader'), foot: parts.find((p) => p.kind === 'columnFooter') };
  const placeColumns = (part) => {
    const h = bandHeight(part);
    const headH = bandHeight(colParts.head);
    const footH = bandHeight(colParts.foot);
    if (!h || headH + h + footH > bodyH) return false;
    const n = Math.round(px(columns.count, 1, 12, 2));
    const gap = Math.min(px(columns.gap, 0, 500), width / n);
    const colW = Math.round(((width - (n - 1) * gap) / n) * 100) / 100;
    const leftOf = (col) => Math.round(col * (colW + gap) * 100) / 100;
    const list = rows.map((_, i) => i).filter((i) => !partHidden(part, base.scripted, i));
    const cost = bandCost(part);
    const edgeCost = n * (drawn(colParts.head) + drawn(colParts.foot));
    let i = 0;
    while (i < list.length && !profile.truncated) {
      const page = pages.at(-1);
      const perCol = Math.floor((bodyH - page.used - headH - footH) / h);
      if (perCol < 1) { if (!newPage()) break; continue; }
      if (!spend(edgeCost)) break;
      const top = page.used;
      const firstIn = new Map();       // column → the first row in it, which its header and footer read
      let lines = 0;
      for (let k = 0; k < perCol * n && i < list.length && spend(cost); k++, i++) {
        const col = columns.order === 'across' ? k % n : Math.floor(k / perCol);
        const line = columns.order === 'across' ? Math.floor(k / n) : k % perCol;
        const rowIndex = list[i];
        if (!firstIn.has(col)) firstIn.set(col, rowIndex);
        lines = Math.max(lines, line + 1);
        page.bands.push({ part, rowIndex, top: top + headH + line * h, offset: 0, height: h, left: leftOf(col), width: colW });
        if (page.firstRow == null) page.firstRow = rowIndex;
        if (rowIndex > lastRow) lastRow = rowIndex;
      }
      for (const [col, ctxRow] of firstIn) {
        const edge = { rowIndex: null, ctxRow, offset: 0, left: leftOf(col), width: colW };
        if (headH) page.bands.push({ ...edge, part: colParts.head, top, height: headH });
        if (footH) page.bands.push({ ...edge, part: colParts.foot, top: top + headH + lines * h, height: footH });
      }
      page.used += headH + lines * h + footH;
    }
    return true;
  };

  const heads = parts.filter((p) => p.kind === 'subHeader');
  const foots = parts.filter((p) => p.kind === 'subFooter');
  const subs = parts.filter((p) => p.kind === 'sub').map((part, n) => (
    { part, head: heads[n], foot: foots[n], groups: byKey(subRows?.[part.id], part.childField), matched: false }));
  /** Each sub-report's rows for report row `i`, with its header and footer. A row with none prints neither. */
  const under = (i) => {
    const row = rows[i];
    for (const s of subs) {
      const link = s.part.masterField;
      if (!isObj(row) || !Object.hasOwn(row, link) || row[link] == null) continue;
      const kids = s.groups.get(cellText(row[link]));
      if (!kids) continue;
      s.matched = true;
      const group = { rows: kids, totals: new Map() };
      if (s.head) place(s.head, i, { ...group, n: 0 });
      for (let n = 0; n < kids.length && !profile.truncated; n++) place(s.part, i, { ...group, n });
      if (s.foot) place(s.foot, i, { ...group, n: 0 });
    }
  };

  // Sub-reports print under the last detail band. Columns have no room for them, so they print full width.
  const detail = parts.findLast((p) => p.kind === 'detail');
  for (const part of parts) {
    if (part.kind === 'detail' && isObj(columns) && !subs.length && placeColumns(part)) continue;
    if (part.kind === 'detail') rows.forEach((_, i) => {
      place(part, i);
      if (part === detail && !partHidden(part, base.scripted, i)) under(i);
    });
    else if (part.kind === 'section') place(part, null);
  }
  if (!detail) rows.forEach((_, i) => under(i));
  profile.emptySubs = rows.length ? subs.filter((s) => !s.matched).map((s) => s.part.name) : [];

  // A truncated report totals only the rows it printed: a grand total in the
  // last-page footer over rows nobody can see does not add up on paper. With no
  // detail band no row is ever printed, and its totals are the whole point.
  const printsRows = parts.some((p) => (p.kind === 'detail' || p.kind === 'sub') && bandHeight(p));
  const shown = profile.truncated && printsRows ? rows.slice(0, lastRow + 1) : rows;
  const at = (top, b) => ({ left: box.margin + (b.left || 0), top, width: b.width ?? width, height: b.height, offset: b.offset });
  return pages.map((page, i) => {
    const pageCtx = { ...base, rows: shown, row: rows[page.firstRow ?? 0] ?? {}, rowIndex: null, ri: page.firstRow ?? 0, page: i + 1, pages: pages.length };
    // A hidden header or footer keeps its space: the page was laid out around it.
    const hidden = (p) => partHidden(p, base.scripted, pageCtx.ri);
    let html = '';
    if (hh && !hidden(header)) html += timed(header, () => bandHtml(header, at(box.margin, { height: hh, offset: 0 }), pageCtx));
    for (const b of page.bands) {
      // Sections bind to the first row: on an invoice that is the customer every row shares.
      const ri = b.rowIndex ?? b.ctxRow ?? 0;
      const ctx = { ...pageCtx, row: rows[ri] ?? {}, rowIndex: b.rowIndex, ri };
      if (b.ctxRow != null && partHidden(b.part, base.scripted, ri)) continue;
      // A sub-report band reads its own row, and totals only the rows under its parent.
      if (b.child) Object.assign(ctx, { row: b.child.rows[b.child.n], rows: b.child.rows, totals: b.child.totals });
      html += timed(b.part, () => bandHtml(b.part, at(box.margin + hh + b.top, b), ctx));
    }
    const foot = i === pages.length - 1 && last ? last : footer;
    const fhh = bandHeight(foot);
    if (fhh && !hidden(foot)) html += timed(foot, () => bandHtml(foot, at(box.height - box.margin - fhh, { height: fhh, offset: 0 }), pageCtx));
    return { html };
  });
}

/**
 * Labels mode: the first detail part is the label, one per row, laid out in
 * the sheet's grid. Headers, footers and sections are not drawn — a label
 * sheet is all labels. doubleSided follows each sheet with its back, columns
 * mirrored, so after a long-edge duplex flip every back lands behind its front.
 */
function labelPages(parts, rows, box, labels, base, timed, profile) {
  const tpl = parts.find((p) => p.kind === 'detail');
  const L = {
    rows: Math.round(px(labels.rows, 1, 50, 8)),
    columns: Math.round(px(labels.columns, 1, 20, 3)),
    order: labels.order === 'down' ? 'down' : 'across',
  };
  const hGap = px(labels.hGap, 0, 500);
  const vGap = px(labels.vGap, 0, 500);
  const cellW = Math.max(0, (box.width - 2 * box.margin - (L.columns - 1) * hGap) / L.columns);
  const cellH = Math.max(0, (box.height - 2 * box.margin - (L.rows - 1) * vGap) / L.rows);
  const sides = labels.doubleSided === true ? 2 : 1;
  const perSheet = L.rows * L.columns;
  // Labels fill the grid in row order, so both caps come down to how many rows
  // print; cutting the rows themselves also keeps totals to the printed labels.
  const cost = bandCost(tpl) * sides;
  const fit = Math.min(Math.floor(MAX_PAGES / sides) * perSheet, tpl ? Math.floor(RENDER_BUDGET / cost) : Infinity);
  if (rows.length > fit) profile.truncated = true;
  const shown = rows.length > fit ? rows.slice(0, fit) : rows;
  const total = Math.max(1, Math.ceil(shown.length / perSheet)) * sides;

  const pages = Array.from({ length: total }, (_, i) => ({ html: '', back: sides === 2 && i % 2 === 1 }));
  if (!tpl) return pages;
  const ctxBase = { ...base, rows: shown };
  shown.forEach((row, i) => {
    if (partHidden(tpl, base.scripted, i)) return;     // a hidden label leaves its cell blank
    const slot = labelSlot(i, L);
    for (let side = 0; side < sides; side++) {
      const page = pages[slot.sheet * sides + side];
      const col = side ? L.columns - 1 - slot.col : slot.col;
      const at = {
        left: Math.round((box.margin + col * (cellW + hGap)) * 100) / 100,
        top: Math.round((box.margin + slot.row * (cellH + vGap)) * 100) / 100,
        width: Math.round(cellW * 100) / 100,
        height: Math.round(cellH * 100) / 100,
        offset: 0,
      };
      const ctx = { ...ctxBase, row, rowIndex: i, ri: i, page: slot.sheet * sides + side + 1, pages: total };
      page.html += timed(tpl, () => bandHtml(tpl, at, ctx, 'cell'));
    }
  });
  return pages;
}

function watermarkHtml(wm) {
  if (!isObj(wm) || typeof wm.text !== 'string' || !wm.text) return '';
  return `<div class="wm" style="opacity:${px(wm.opacity, 0, 1, 0.15)};transform:translate(-50%,-50%) rotate(${px(wm.angle, -360, 360)}deg)">${escapeHtml(wm.text)}</div>`;
}

const CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; color: #000; background: #fff; }
  .page { position: relative; overflow: hidden; background: #fff; break-after: page; page-break-after: always; }
  .page:last-child { break-after: auto; page-break-after: auto; }
  .band, .cell { position: absolute; overflow: hidden; z-index: 1; }
  .ctl { position: absolute; transform-origin: center; line-height: 1.25; }
  .tx { position: absolute; inset: 0; overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere; }
  .fl { display: flex; white-space: nowrap; }
  .lt { flex: 0 1 auto; overflow: hidden; }
  .lead { flex: 1 1 0; min-width: 0; overflow: hidden; }
  .bd { position: absolute; inset: 0; pointer-events: none; }
  .bc { position: absolute; inset: 0; }
  .ctl img, .bc svg { display: block; width: 100%; height: 100%; object-fit: contain; }
  .wm { position: absolute; left: 50%; top: 50%; z-index: 0; font-size: 96px; font-weight: 700; color: #64748b; white-space: nowrap; pointer-events: none; }
  @media screen { body { background: #e2e8f0; padding: 16px 0; } .page { margin: 0 auto 16px; box-shadow: 0 1px 4px rgba(0,0,0,.25); } }
`;

/**
 * Render a definition.
 * @param {object} def     a report definition (reportModel.js)
 * @param {object[]} rows  data rows, keyed by column name
 * @param {object} params  parameter values by name; a missing one falls back to the definition's default
 * @param {object} scripted what evaluateObjectScripts returned: { values, errors }. Rendering
 *   is synchronous and scripts run in a worker, so they are run first and passed in.
 * @returns {{ html: string, profile: object }}  see the "api" contract for the profile shape
 */
export function renderReport(def, rows = [], params = {}, scripted = null, subRows = {}) {
  const t0 = performance.now();
  const d = isObj(def) ? def : {};
  const data = arr(rows);
  const parts = arr(d.parts).filter(isObj);
  const page = isObj(d.page) ? d.page : {};
  const box = pageBox(page);
  const profile = { totalMs: 0, pages: 0, parts: [], splits: [], truncated: false, skippedTotals: 0, emptySubs: [], scriptErrors: arr(scripted?.errors) };

  const paramValues = new Map();
  for (const p of arr(d.parameters)) if (isObj(p) && typeof p.name === 'string') paramValues.set(p.name, p.default);
  if (isObj(params)) for (const k of Object.keys(params)) paramValues.set(k, params[k]);

  const timing = new Map(parts.map((p) => [p, { ms: 0, renders: 0 }]));
  const base = { scripted: scripted?.values instanceof Map ? scripted.values : null, rows: data, params: paramValues, totals: new Map(), totalsWork: { left: TOTALS_BUDGET, skipped: 0 } };
  const timed = (part, fn) => {
    const s = performance.now();
    const out = fn();
    const t = timing.get(part);
    t.ms += performance.now() - s;
    t.renders += 1;
    return out;
  };

  const pages = isObj(d.labels)
    ? labelPages(parts, data, box, d.labels, base, timed, profile)
    : bandPages(parts, data, box, d.columns, base, timed, profile, subRows);

  const wm = watermarkHtml(d.watermark);
  const body = pages.map((pg, i) =>
    `<div class="page${pg.back ? ' back' : ''}" data-page="${i + 1}" style="width:${box.width}px;height:${box.height}px">${wm}${pg.html}</div>`).join('\n');

  const size = PAGE_SIZES.includes(page.size) ? page.size : 'A4';
  const orientation = page.orientation === 'landscape' ? 'landscape' : 'portrait';
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(cellText(d.title))}</title>
<style>@page { size: ${size} ${orientation}; margin: 0; }${CSS}</style>
</head>
<body>
${body}
</body>
</html>`;

  profile.pages = pages.length;
  profile.skippedTotals = base.totalsWork.skipped;
  profile.parts = parts.map((p) => ({
    id: p.id, name: p.name, kind: p.kind,
    ms: Math.round(timing.get(p).ms * 1000) / 1000,
    renders: timing.get(p).renders,
  }));
  profile.totalMs = Math.round((performance.now() - t0) * 1000) / 1000;
  return { html, profile };
}
