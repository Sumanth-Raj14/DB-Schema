/**
 * barcode.js — barcode symbols as SVG, for printed reports and labels.
 *
 * A report is generated as a self-contained HTML string, so a barcode has to be
 * markup rather than a canvas widget: these return SVG source that embeds
 * directly and prints at whatever size the page gives it.
 *
 * Encoding comes from JsBarcode's object renderer, which returns the raw module
 * bits and needs no DOM — its SVG renderer measures text through a canvas, and
 * that both drags in a canvas dependency and can't be tested outside a browser.
 * Drawing bars from bits is the easy half, so we keep that and let the library
 * own the symbol tables.
 *
 * QR is not here: it is asynchronous and library-backed (`qrcode`), so callers
 * render it themselves rather than have this pretend to be synchronous.
 */

import JsBarcode from 'jsbarcode';

/** Linear symbologies offered in the report designer, in the order people ask for them. */
export const SYMBOLOGIES = [
  { value: 'CODE128', label: 'Code 128' },
  { value: 'CODE39', label: 'Code 39' },
  { value: 'EAN13', label: 'EAN-13' },
  { value: 'UPC', label: 'UPC-A' },
  { value: 'ITF14', label: 'ITF-14' },
  { value: 'QR', label: 'QR code' },
];

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Encode one value to its module bits.
 * @returns {{ bits: string, text: string }} "1" is a bar, "0" a space.
 */
export function barcodeBits(value, format = 'CODE128') {
  const text = String(value ?? '');
  if (!text) throw new Error('Nothing to encode');
  const out = {};
  // JsBarcode reports invalid input through `valid` rather than by throwing,
  // so an unchecked call would silently render nothing at all.
  let failed = null;
  JsBarcode(out, text, { format, valid: (ok) => { failed = !ok; } });
  if (failed || !out.encodings?.length) {
    throw new Error(`"${text}" is not a valid ${format} value.`);
  }
  return {
    bits: out.encodings.map((e) => e.data).join(''),
    // EAN/UPC split their human-readable line into segments; join what is there.
    text: out.encodings.map((e) => e.text).filter(Boolean).join(' ') || text,
  };
}

/**
 * Draw module bits as SVG. Width is expressed in modules scaled by
 * `moduleWidth`, because a scanner cares about the ratio, not the pixel size.
 */
export function bitsToSvg(bits, { height = 48, moduleWidth = 2, quietZone = 10, text = '', showText = true } = {}) {
  const w = bits.length * moduleWidth + quietZone * 2;
  const textH = showText && text ? 14 : 0;
  const h = height + textH;

  // One <rect> per run of bars, not per module — a 100-module symbol becomes a
  // handful of rects instead of a hundred, which matters in a 500-row report.
  const bars = [];
  let run = 0;
  for (let i = 0; i <= bits.length; i++) {
    if (bits[i] === '1') { run += 1; continue; }
    if (run) {
      const x = quietZone + (i - run) * moduleWidth;
      bars.push(`<rect x="${x}" y="0" width="${run * moduleWidth}" height="${height}" fill="#000"/>`);
      run = 0;
    }
  }

  const label = textH
    ? `<text x="${w / 2}" y="${height + 11}" text-anchor="middle" font-family="monospace" font-size="11" fill="#000">${esc(text)}</text>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" shape-rendering="crispEdges">`
    + `<rect width="${w}" height="${h}" fill="#fff"/>${bars.join('')}${label}</svg>`;
}

/** SVG for one value, ready to embed in a report. */
export function barcodeSvg(value, format = 'CODE128', opts = {}) {
  if (String(format).toUpperCase() === 'QR') {
    throw new Error('QR codes come from the qrcode library, not from this function.');
  }
  const { bits, text } = barcodeBits(value, format);
  return bitsToSvg(bits, { text, ...opts });
}
