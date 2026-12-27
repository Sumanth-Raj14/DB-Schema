// Barcodes. A symbol that renders but does not scan is worse than none, so
// these check the actual module bits — not just that some SVG came back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barcodeBits, bitsToSvg, barcodeSvg, SYMBOLOGIES } from '../src/utils/barcode.js';

test('EAN-13 encodes to the standard 95 modules with the right guards', () => {
  const { bits } = barcodeBits('5901234123457', 'EAN13');
  // JsBarcode prefixes the lead-in for the first digit; the symbol itself is the
  // last 95 modules, guard to guard.
  const core = bits.slice(-95);
  assert.equal(core.slice(0, 3), '101', 'start guard');
  assert.equal(core.slice(45, 50), '01010', 'centre guard');
  assert.equal(core.slice(-3), '101', 'end guard');
});

test('the EAN-13 leading digit is carried by parity, not by bars of its own', () => {
  // Same digits 2-7 ('012345'), different leading digit: only the parity of the
  // left half can carry that difference.
  const a = barcodeBits('0012345678905', 'EAN13').bits.slice(-95);
  const b = barcodeBits('9012345678906', 'EAN13').bits.slice(-95);
  assert.notEqual(a.slice(3, 45), b.slice(3, 45), 'the left half must differ');
});

test('Code 128 frames the data with a start, checksum and stop', () => {
  const { bits } = barcodeBits('A', 'CODE128');
  // start + data + checksum = 3 symbols of 11 modules, plus the 13-module stop.
  assert.equal(bits.length, 11 * 3 + 13);
  assert.equal(barcodeBits('AB', 'CODE128').bits.length, 11 * 4 + 13);
});

test('invalid input is refused rather than rendered as an unscannable symbol', () => {
  // JsBarcode reports this through a callback instead of throwing, which is the
  // trap: unchecked, it returns an empty barcode that looks fine on screen.
  assert.throws(() => barcodeBits('12345', 'EAN13'), /not a valid EAN13/);
  assert.throws(() => barcodeBits('5901234123450', 'EAN13'), /not a valid EAN13/, 'wrong check digit');
  assert.throws(() => barcodeBits('', 'CODE128'), /Nothing to encode/);
  assert.throws(() => barcodeBits('abc', 'ITF14'), /not a valid ITF14/);
});

test('Code 39 and UPC-A encode too', () => {
  assert.ok(barcodeBits('ABC-123', 'CODE39').bits.length > 0);
  assert.ok(barcodeBits('123456789012', 'UPC').bits.length > 0);
});

test('SVG is self-contained, drawn in runs, and escapes its label', () => {
  const svg = barcodeSvg('AB-12', 'CODE128', { height: 40, moduleWidth: 2 });
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /height="40" fill="#000"/);
  assert.match(svg, />AB-12</, 'the human-readable line prints under the bars');
  // A printed report must not fetch anything: no images, no links, no fonts.
  assert.equal(/<image|xlink:href|href=/.test(svg), false);

  const nasty = barcodeSvg('A<B&C', 'CODE128');
  assert.match(nasty, /A&lt;B&amp;C/);
  assert.equal(nasty.includes('<B&C<'), false);

  assert.equal(barcodeSvg('AB', 'CODE128', { showText: false }).includes('<text'), false);
});

test('bars are merged into runs, not one rect per module', () => {
  // '11011' is two runs: widths 2 and 2 — four dark modules, two rects.
  const svg = bitsToSvg('11011', { moduleWidth: 3, quietZone: 0, showText: false });
  const rects = svg.match(/<rect /g) || [];
  assert.equal(rects.length, 3, 'one background rect plus one per run of bars');
  assert.match(svg, /<rect x="0" y="0" width="6"/);
  assert.match(svg, /<rect x="9" y="0" width="6"/);
});

test('the quiet zone is included in the drawn width', () => {
  const svg = bitsToSvg('1', { moduleWidth: 2, quietZone: 10, showText: false });
  assert.match(svg, /width="22"/);   // 1 module * 2 + 10 either side
});

test('QR is not drawn here — it says so rather than emitting a wrong symbol', () => {
  assert.throws(() => barcodeSvg('x', 'QR'), /qrcode library/);
  assert.ok(SYMBOLOGIES.some((s) => s.value === 'QR'), 'but it is still an offered choice');
});
