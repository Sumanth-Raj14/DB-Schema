// The schema diagram embedded in generated documentation.
//
// Documentation is read on paper and years later, so the two properties that
// matter are: it must be self-contained (no external anything), and it must not
// silently omit a table. Both are asserted here rather than eyeballed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSchemaSvg } from '../src/utils/erdSvg.js';
import { buildRelationalSchema, computeRelationships } from '../src/utils/relationalModel.js';
import { generateDbHtmlDocs } from '../src/utils/dbDocsGenerate.js';

const t = (name, columns, fks = []) => ({
  name, schema: 'main', type: 'TABLE', columns, primaryKey: ['id'],
  foreignKeys: fks, indices: [], uniques: [], checks: [],
});
const RAW = [
  t('customers', [{ name: 'id', type: 'INTEGER', isPk: true }, { name: 'email', type: 'TEXT', isUnique: true }]),
  t('orders', [{ name: 'id', type: 'INTEGER', isPk: true }, { name: 'customer_id', type: 'INTEGER', isFk: true }],
    [{ columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }]),
  t('items', [{ name: 'id', type: 'INTEGER', isPk: true }, { name: 'order_id', type: 'INTEGER', isFk: true }],
    [{ columns: ['order_id'], refTable: 'orders', refColumns: ['id'] }]),
];
const MODEL = buildRelationalSchema({ success: true, tables: RAW, schemas: ['main'], defaultSchema: 'main' }, { engine: 'sqlite' });
const FLAT = MODEL.schemas.flatMap((s) => [...s.tables, ...s.views]);
const RELS = computeRelationships(MODEL);

test('every table appears in the diagram', () => {
  const out = buildSchemaSvg(FLAT, RELS);
  assert.ok(out, 'no diagram produced');
  for (const tbl of FLAT) {
    assert.ok(out.svg.includes(`>${tbl.name}<`), `${tbl.name} is missing from the diagram`);
  }
  assert.equal(out.omitted, 0);
});

test('the SVG is self-contained — documentation must print offline', () => {
  const { svg } = buildSchemaSvg(FLAT, RELS);
  assert.equal(/<image|xlink:href|<script|@import|url\(/.test(svg), false);
  // No CSS custom properties: those resolve to nothing outside the app.
  assert.equal(svg.includes('var(--'), false, 'a CSS variable would render as black-on-black');
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /viewBox="0 0 \d+ \d+"/, 'a viewBox is what lets it scale to the page');
});

test('key columns are marked, and relationships are drawn', () => {
  const { svg } = buildSchemaSvg(FLAT, RELS);
  assert.ok(svg.includes('>PK<'), 'primary keys unmarked');
  assert.ok(svg.includes('>FK<'), 'foreign keys unmarked');
  assert.ok(svg.includes('>UQ<'), 'unique columns unmarked');
  // Two FKs → at least two connector paths.
  assert.ok((svg.match(/<path d="M /g) || []).length >= 2, 'relationships not drawn');
});

test('values are escaped — a table name cannot become markup', () => {
  const nasty = [t('we<ird&"name', [{ name: 'a<b', type: 'TEXT' }]), FLAT[0]];
  const { svg } = buildSchemaSvg(nasty, []);
  assert.equal(svg.includes('<ird'), false);
  assert.match(svg, /we&lt;ird&amp;/);
});

test('a huge schema is capped and says how many it left out', () => {
  const many = Array.from({ length: 90 }, (_, i) =>
    t(`tbl_${i}`, [{ name: 'id', type: 'INTEGER', isPk: true }]));
  const out = buildSchemaSvg(many, [], { maxTables: 20 });
  assert.equal(out.omitted, 70, 'the caller must be told what was dropped');
});

test('an empty or single-table schema does not crash', () => {
  assert.equal(buildSchemaSvg([], []), null);
  const one = buildSchemaSvg([FLAT[0]], []);
  assert.ok(one.svg.includes('customers'));
});

test('generated documentation embeds the diagram, inline and legended', () => {
  const html = generateDbHtmlDocs(MODEL, { engine: 'sqlite', database: 'shop', generatedAt: 1756000000000 });
  assert.match(html, /Schema diagram/);
  assert.match(html, /<svg /);
  assert.match(html, /optional relationship/, 'the legend explains the dashed line');
  // The whole document must stay one portable file.
  assert.equal(/<script src|<link rel="stylesheet"|<img /.test(html), false);
});

test('documentation still generates when the diagram is switched off', () => {
  const html = generateDbHtmlDocs(MODEL, { engine: 'sqlite', database: 'shop', diagram: false });
  assert.equal(html.includes('Schema diagram'), false);
  assert.match(html, /customers/, 'the table documentation must still be there');
});
