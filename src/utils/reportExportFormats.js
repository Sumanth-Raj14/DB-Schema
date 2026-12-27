// ─────────────────────────────────────────────────────────────
//  Report → PostScript (.ps) and OpenDocument Text (.odt).
//  Both are pure: a spec in, a string / Uint8Array out. No DOM, so a bad
//  escape shows up in a unit test rather than in a corrupt file on a printer.
// ─────────────────────────────────────────────────────────────

import { PAPER_SIZES } from './diagramPrint.js';
import { cellText, escapeHtml, reportFileName } from './reportBuild.js';
import { downloadBlob } from './exportUtils.js';

const PT_PER_MM = 72 / 25.4;
const te = new TextEncoder();

// ── PostScript ───────────────────────────────────────────────

/**
 * Escape a JS string for a PostScript literal `( ... )`.
 * Unescaped brackets are the real hazard: one value containing `)` ends the
 * string early and every byte after it is read as code, so the whole document
 * is garbage — not just that cell.
 */
function psString(s) {
  return String(s == null ? '' : s)
    .replace(/[\\()]/g, (c) => '\\' + c)
    .replace(/[^\x20-\x7e]/g, (c) => {
      const code = c.charCodeAt(0);
      // StandardEncoding is single-byte; anything above it has no glyph to name.
      return code > 255 ? '?' : '\\' + code.toString(8).padStart(3, '0');
    });
}

// ponytail: character width is estimated at 0.5em rather than measured from the
// AFM metrics, so a column of wide glyphs can truncate a character early. Ship
// the font metrics only if someone complains about clipped text.
const fitText = (s, widthPt, sizePt) => {
  const max = Math.max(1, Math.floor(widthPt / (sizePt * 0.5)));
  const t = String(s);
  return t.length <= max ? t : t.slice(0, Math.max(1, max - 1)) + '…';
};

/** A report as a complete, DSC-conforming PostScript document. */
export function toPostScript({ title = 'Report', columns = [], rows = [], paper = 'A4' } = {}) {
  const sheet = PAPER_SIZES[paper] || PAPER_SIZES.A4;
  const W = Math.round(sheet.width * PT_PER_MM);
  const H = Math.round(sheet.height * PT_PER_MM);
  const MARGIN = 40, LEAD = 13, SIZE = 10, TITLE_SIZE = 16;

  const cols = (columns || []).filter(Boolean).map(String);
  const colW = (W - 2 * MARGIN) / Math.max(1, cols.length);
  const headY = H - MARGIN - TITLE_SIZE - 10;
  const perPage = Math.max(1, Math.floor((headY - MARGIN) / LEAD) - 1);

  const chunks = [];
  const data = rows || [];
  for (let i = 0; i < data.length; i += perPage) chunks.push(data.slice(i, i + perPage));
  if (!chunks.length) chunks.push([]); // an empty report is still one printable sheet

  const out = [
    '%!PS-Adobe-3.0',
    '%%Creator: PLC Schema Editor',
    `%%Title: (${psString(title)})`,
    `%%BoundingBox: 0 0 ${W} ${H}`,
    `%%Pages: ${chunks.length}`,
    '%%EndComments',
  ];

  chunks.forEach((pageRows, p) => {
    out.push(`%%Page: ${p + 1} ${p + 1}`);
    out.push(`/Helvetica-Bold ${TITLE_SIZE} selectfont`);
    out.push(`${MARGIN} ${H - MARGIN} moveto (${psString(title)}) show`);
    out.push(`/Helvetica-Bold ${SIZE} selectfont`);
    cols.forEach((c, i) => {
      out.push(`${Math.round(MARGIN + i * colW)} ${headY} moveto (${psString(fitText(c, colW - 4, SIZE))}) show`);
    });
    out.push(`/Helvetica ${SIZE} selectfont`);
    pageRows.forEach((r, ri) => {
      const y = headY - (ri + 1) * LEAD;
      cols.forEach((c, i) => {
        const txt = fitText(cellText((r || {})[c]), colW - 4, SIZE);
        if (txt) out.push(`${Math.round(MARGIN + i * colW)} ${y} moveto (${psString(txt)}) show`);
      });
    });
    out.push('showpage');
  });

  out.push('%%Trailer', '%%EOF');
  return out.join('\n') + '\n';
}

// ── ZIP (STORE only) ─────────────────────────────────────────
// An .odt is a ZIP and this project has no zip dependency. Stored (method 0)
// entries need no deflate, so the whole writer is a few headers — far less
// than pulling in a compression library for a document this small.

let CRC_TABLE = null;
function crc32(bytes) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}

// Fixed 1980-01-01 00:00. DOS date 0 is an invalid month/day that some readers
// reject, and a constant stamp keeps the same report exporting byte-identical.
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

function zipStore(entries) {
  const locals = [];
  const central = [];
  let offset = 0;

  entries.forEach((e) => {
    const name = te.encode(e.name);
    const crc = crc32(e.data);
    const size = e.data.length;

    const lh = new Uint8Array(30 + name.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);   // version needed
    lv.setUint16(6, 0, true);    // flags
    lv.setUint16(8, 0, true);    // method 0 = stored
    lv.setUint16(10, DOS_TIME, true);
    lv.setUint16(12, DOS_DATE, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);   // no extra field — ODF forbids one on mimetype
    lh.set(name, 30);

    const ch = new Uint8Array(46 + name.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);   // version made by
    cv.setUint16(6, 20, true);   // version needed
    cv.setUint16(8, 0, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true); // 30..41 (extra/comment/disk/attrs) stay 0
    ch.set(name, 46);

    locals.push(lh, e.data);
    central.push(ch);
    offset += lh.length + size;
  });

  const cd = concat(central);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cd.length, true);
  ev.setUint32(16, offset, true);
  return concat([...locals, cd, eocd]);
}

// ── OpenDocument Text ────────────────────────────────────────

const ODT_MIME = 'application/vnd.oasis.opendocument.text';

// escapeHtml covers & < > " ' which is exactly the XML set; the strip removes
// control bytes that are illegal in XML 1.0 at any escaping — one of those in a
// cell makes the document unopenable rather than merely ugly.
/* eslint-disable-next-line no-control-regex */
const xml = (v) => escapeHtml(cellText(v)).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');

function contentXml(title, cols, rows) {
  const cell = (v) => `<table:table-cell office:value-type="string"><text:p>${xml(v)}</text:p></table:table-cell>`;
  const row = (cells) => `<table:table-row>${cells}</table:table-row>`;
  const head = row(cols.map((c) => cell(c)).join(''));
  const body = rows.map((r) => row(cols.map((c) => cell((r || {})[c])).join(''))).join('');
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<office:document-content' +
    ' xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"' +
    ' xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"' +
    ' xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"' +
    ' office:version="1.2"><office:body><office:text>' +
    `<text:h text:outline-level="1">${xml(title)}</text:h>` +
    '<table:table table:name="Report">' +
    `<table:table-column table:number-columns-repeated="${Math.max(1, cols.length)}"/>` +
    `<table:table-header-rows>${head}</table:table-header-rows>${body}</table:table>` +
    '</office:text></office:body></office:document-content>';
}

const MANIFEST_XML = '<?xml version="1.0" encoding="UTF-8"?>' +
  '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">' +
  `<manifest:file-entry manifest:full-path="/" manifest:media-type="${ODT_MIME}"/>` +
  '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
  '</manifest:manifest>';

/** A report as a .odt file (a ZIP) ready to hand to a Blob. */
export function toOdt({ title = 'Report', columns = [], rows = [] } = {}) {
  const cols = (columns || []).filter(Boolean).map(String);
  return zipStore([
    // ODF 1.2 §3.3: mimetype must be the first entry and stored uncompressed,
    // so a reader can sniff the type from a fixed byte offset.
    { name: 'mimetype', data: te.encode(ODT_MIME) },
    { name: 'META-INF/manifest.xml', data: te.encode(MANIFEST_XML) },
    { name: 'content.xml', data: te.encode(contentXml(title, cols, rows || [])) },
  ]);
}

// ── Download wrappers ────────────────────────────────────────

/** `format` is 'ps' or 'odt'. Returns { success } or { error } like the other exports. */
export function downloadReportAs(format, spec = {}) {
  // reportFileName is the project's filename sanitiser; it hands back .html.
  const name = reportFileName(spec.title).replace(/\.html$/, `.${format}`);
  if (format === 'odt') {
    downloadBlob(new Blob([toOdt(spec)], { type: ODT_MIME }), name);
  } else if (format === 'ps') {
    downloadBlob(new Blob([toPostScript(spec)], { type: 'application/postscript' }), name);
  } else {
    return { error: `Unknown report format: ${format}` };
  }
  return { success: true };
}
