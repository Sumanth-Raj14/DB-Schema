import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PAPER_SIZES, paperMm, pageCss, fitToPage, linkCounts } from '../src/utils/diagramPrint.js';

const PX_PER_MM = 96 / 25.4;
const px = (mm) => mm * PX_PER_MM;

test('PAPER_SIZES carry real mm dimensions', () => {
  assert.deepEqual(PAPER_SIZES.A4, { width: 210, height: 297 });
  assert.deepEqual(PAPER_SIZES.A3, { width: 297, height: 420 });
  assert.deepEqual(PAPER_SIZES.Letter, { width: 215.9, height: 279.4 });
  assert.deepEqual(PAPER_SIZES.Legal, { width: 215.9, height: 355.6 });
  assert.deepEqual(PAPER_SIZES.Tabloid, { width: 279.4, height: 431.8 });
  assert.deepEqual(PAPER_SIZES.A5, { width: 148, height: 210 });
});

test('landscape swaps the sheet dimensions; unknown paper falls back to A4', () => {
  assert.deepEqual(paperMm('A4', 'landscape'), { width: 297, height: 210 });
  assert.deepEqual(paperMm('Tabloid', 'landscape'), { width: 431.8, height: 279.4 });
  assert.deepEqual(paperMm('Foolscap'), PAPER_SIZES.A4);
});

test('pageCss emits an @page rule in mm, with the margin applied', () => {
  assert.equal(pageCss({ paper: 'A3', orientation: 'landscape', marginMm: 12 }),
    '@page { size: 420mm 297mm; margin: 12mm; }');
  // No options at all must still produce a usable rule (the old callers).
  assert.equal(pageCss(), '@page { size: 210mm 297mm; margin: 8mm; }');
  // A nonsense margin falls back instead of emitting `margin: NaNmm`.
  assert.match(pageCss({ marginMm: 'wide' }), /margin: 8mm/);
});

test('a diagram smaller than the page is not scaled up', () => {
  const { scale, pages } = fitToPage({ width: px(100), height: px(100) });
  assert.equal(scale, 1);
  assert.equal(pages, 1);
});

test('a diagram wider than the page is scaled down, and reports the 1:1 sheet count', () => {
  // A4 portrait, 8mm margin -> 194 x 281mm printable.
  const { scale, pages } = fitToPage({ width: px(400), height: px(150) });
  assert.ok(scale < 1, `expected shrink, got ${scale}`);
  assert.ok(Math.abs(scale - 194 / 400) < 1e-4);
  assert.equal(pages, 3); // ceil(400/194) = 3 across, 1 down
});

test('landscape fits the same wide diagram on fewer sheets, at a bigger scale', () => {
  const p = fitToPage({ width: px(400), height: px(150) }, { orientation: 'portrait' });
  const l = fitToPage({ width: px(400), height: px(150) }, { orientation: 'landscape' });
  assert.ok(l.scale > p.scale);
  assert.equal(l.pages, 2); // 281mm printable across -> ceil(400/281) = 2
});

test('a tall diagram pages down as well as across', () => {
  // A4 portrait printable 194 x 281: 3 across x 2 down.
  const { pages } = fitToPage({ width: px(400), height: px(400) });
  assert.equal(pages, 6);
});

test('fit:false keeps 1:1 but still reports the sheets it will take', () => {
  const { scale, pages } = fitToPage({ width: px(400), height: px(150) }, { fit: false });
  assert.equal(scale, 1);
  assert.equal(pages, 3);
});

test('an unmeasured diagram does not divide by zero', () => {
  assert.deepEqual(fitToPage({ width: 0, height: 0 }), { scale: 1, pages: 1 });
  assert.deepEqual(fitToPage(), { scale: 1, pages: 1 });
  assert.deepEqual(fitToPage({ width: NaN, height: 10 }), { scale: 1, pages: 1 });
});

test('linkCounts counts FK links per table pair', () => {
  const measurements = [{ id: 'users' }, { id: 'orders' }, { id: 'lines' }];
  const rows = [
    { sub: 'orders', key: 'user_id', fk: 'users.id' },
    { sub: 'lines', key: 'order_id', fk: 'orders.id' },
    // composite FK: two columns, one pair of tables -> count 2
    { sub: 'lines', key: 'order_seq', fk: 'orders.seq' },
    // self-reference and a dangling target draw no edge, so they count for nothing
    { sub: 'users', key: 'manager_id', fk: 'users.id' },
    { sub: 'orders', key: 'ghost_id', fk: 'archive.id' },
    { sub: 'orders', key: 'total' },
  ];
  assert.deepEqual(linkCounts({ measurements, rows }), {
    'orders->users': 1,
    'lines->orders': 2,
  });
  assert.deepEqual(linkCounts(), {});
});
