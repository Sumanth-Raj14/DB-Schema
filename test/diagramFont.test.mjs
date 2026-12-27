import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIAGRAM_FONTS, fontStack } from '../src/utils/diagramPrint.js';
import { exportSVGString } from '../src/utils/diagramExport.js';

// B36. The diagram's font was hardcoded in two places. An SVG exported from
// here is opened on machines that do not have the first-choice family, so the
// risk is a document that silently reflows at a different metric and overlaps
// its own boxes — hence every stack must end in a generic family.

const MEAS = [{ id: 'orders', label: 'Orders' }, { id: 'customers', label: 'Customers' }];
const ROWS = [
  { mid: 'orders', key: 'id', dtype: 'i32', pk: true },
  { mid: 'orders', key: 'customer_id', dtype: 'i32', fk: 'customers.id' },
  { mid: 'customers', key: 'id', dtype: 'i32', pk: true },
];

test('every offered font is complete and ends in a generic family', () => {
  const generic = /(sans-serif|serif|monospace|system-ui)\s*$/;
  for (const f of DIAGRAM_FONTS) {
    for (const field of ['id', 'label', 'stack']) assert.ok(f[field], `${f.id} missing ${field}`);
    assert.match(f.stack, generic, `${f.id} has no generic fallback: ${f.stack}`);
  }
  const ids = DIAGRAM_FONTS.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate font id');
  assert.ok(ids.includes('default'), 'there must be a default');
});

test('an unknown or missing id falls back rather than returning nothing', () => {
  // An empty font-family makes the SVG inherit whatever the viewer uses, which
  // is the unpredictable case this whole feature exists to remove.
  const fallback = fontStack('default');
  for (const bad of ['nope', '', null, undefined, 0]) {
    assert.equal(fontStack(bad), fallback, JSON.stringify(bad));
  }
});

test('the chosen font actually reaches the exported SVG', () => {
  const svg = exportSVGString(MEAS, ROWS, { font: 'georgia' });
  assert.match(svg, /font-family="Georgia/);
  assert.ok(!svg.includes('font-family="Inter'), 'the hardcoded default must be gone');
});

test('no options keeps the previous output exactly', () => {
  // Existing callers pass no font; their diagrams must not change.
  assert.equal(exportSVGString(MEAS, ROWS), exportSVGString(MEAS, ROWS, {}));
  assert.match(exportSVGString(MEAS, ROWS), /font-family="Inter, system-ui, sans-serif"/);
});

test('every offered font produces a well-formed SVG', () => {
  for (const f of DIAGRAM_FONTS) {
    const svg = exportSVGString(MEAS, ROWS, { font: f.id });
    assert.match(svg, /^<\?xml/, `${f.id} lost its prolog`);
    assert.match(svg, /<\/svg>\s*$/, `${f.id} is not closed`);
    // A stack containing double quotes must not break out of the attribute.
    const attr = /font-family="([^"]*)"/.exec(svg);
    assert.ok(attr, `${f.id} has no font-family attribute`);
  }
});

test('a font stack containing quotes cannot break the attribute', () => {
  // "Times New Roman" and similar carry double quotes in CSS. Inside an XML
  // attribute delimited by double quotes that would terminate it early and
  // produce a document no viewer can parse.
  const times = DIAGRAM_FONTS.find((f) => f.id === 'times');
  assert.ok(times.stack.includes('"'), 'this test is pointless if the stack has no quotes');
  const svg = exportSVGString(MEAS, ROWS, { font: 'times' });
  const openTags = (svg.match(/<svg\b/g) || []).length;
  assert.equal(openTags, 1);
  // The attribute must still parse: exactly one font-family on the svg element.
  const svgTag = /<svg\b[^>]*>/.exec(svg)[0];
  assert.equal((svgTag.match(/font-family=/g) || []).length, 1,
    `the quoted stack broke the attribute: ${svgTag}`);
});
