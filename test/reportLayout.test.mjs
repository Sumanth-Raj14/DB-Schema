// The report gates that are about what lands where on paper: control positions
// and every detail part (B43), measured time per region (B45), multi-column
// layout (B48), and scripts on report objects (B46) as the renderer applies them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReport, createPart, createControl, createColumns, addPart, pageBox, parseReport, serializeReport, validateReport } from '../src/utils/reportModel.js';
import { renderReport } from '../src/utils/reportRender.js';

const pagesOf = (html) => html.split('<div class="page').slice(1);
/** Every band drawn: its page, part, row, box, and text. */
function bandsOf(html) {
  return pagesOf(html).flatMap((page, i) => page.split(/(?=<div class="band")/).slice(1).map((b) => {
    const m = /data-part="([^"]+)"(?: data-row="(\d+)")? style="left:([\d.]+)px;top:([\d.]+)px;width:([\d.]+)px;height:([\d.]+)px"/.exec(b);
    return { page: i + 1, part: m[1], row: m[2] == null ? null : Number(m[2]), left: +m[3], top: +m[4], width: +m[5], height: +m[6], text: b.replace(/<[^>]*>/g, '').trim() };
  }));
}
const part = (kind, controls, props = {}) => ({ ...createPart(kind), ...props, controls });
const field = (f, props = {}) => createControl('field', { field: f, ...props });
const report = (parts, props = {}) => ({ ...createReport(), parts, ...props });
const rowsOf = (n) => Array.from({ length: n }, (_, i) => ({ n: i + 1 }));

test('B43: every control prints at its own x/y inside its band', () => {
  const spots = [[0, 0], [37, 5], [212.5, 11], [400, 3]];
  const def = report([part('detail', spots.map(([x, y], i) => createControl('text', { id: `c${i}`, text: `t${i}`, x, y })), { height: 40 })]);
  const { html } = renderReport(def, rowsOf(2));
  const found = [...html.matchAll(/data-control="c(\d)" style="left:([\d.]+)px;top:([\d.]+)px/g)].map((m) => [+m[1], +m[2], +m[3]]);
  assert.deepEqual(found, [0, 1].flatMap(() => spots.map(([x, y], i) => [i, x, y])), 'on every row, not only the first');
});

test('B43: every detail part of a multi-part report is drawn, in order, for every row', () => {
  const a = part('detail', [createControl('text', { text: 'A' }), field('n', { x: 50 })]);
  const s = part('section', [createControl('text', { text: 'between' })]);
  const b = part('detail', [createControl('text', { text: 'B' }), field('n', { x: 50 })]);
  const bands = bandsOf(renderReport(report([a, s, b]), rowsOf(3)).html);
  assert.deepEqual(bands.map((x) => x.text), ['A1', 'A2', 'A3', 'between', 'B1', 'B2', 'B3']);
  assert.deepEqual(bands.map((x) => x.part), [a.id, a.id, a.id, s.id, b.id, b.id, b.id]);
  for (let i = 1; i < bands.length; i++) assert.ok(bands[i].top >= bands[i - 1].top + bands[i - 1].height, 'none overlap');
});

test('B45: a region that costs more to draw reports more time than a cheap one', () => {
  const costly = part('detail', Array.from({ length: 60 }, (_, i) => field('n', { x: i, conditions: [{ field: 'n', op: 'gt', value: '5', style: { bold: true } }] })), { height: 1 });
  const cheap = part('detail', [createControl('text', { text: 'x' })], { height: 1 });
  // Listed cheap first, so warm-up cost falls on the cheap one and cannot help the claim.
  const { profile } = renderReport(report([cheap, costly]), rowsOf(1000));
  const ms = Object.fromEntries(profile.parts.map((p) => [p.id, p.ms]));
  assert.equal(profile.truncated, false);
  assert.ok(ms[costly.id] > 3 * ms[cheap.id], `costly ${ms[costly.id]} ms, cheap ${ms[cheap.id]} ms`);
  assert.ok(ms[costly.id] + ms[cheap.id] <= profile.totalMs + 0.01, 'measured inside the total, not made up');
});

const columned = (order, extra = {}) => report([
  part('header', [createControl('text', { text: 'PAGE HEAD' })], { height: 40 }),
  part('columnHeader', [createControl('text', { text: 'CH' }), field('n', { x: 40 })], { height: 20 }),
  part('detail', [field('n')], { height: 300 }),
  part('columnFooter', [createControl('text', { text: 'CF' })], { height: 20 }),
  part('footer', [createControl('text', { text: 'PAGE FOOT' })], { height: 40 }),
], { columns: { count: 3, gap: 10, order, ...extra } });

for (const order of ['down', 'across']) {
  test(`B48: rows fill columns ${order}, each with its header and footer, and the page's own still print`, () => {
    const def = columned(order);
    // A4 body: 1046 - 80 - 40 of column edges = 926, so 3 rows a column and 9 a page.
    const { html, profile } = renderReport(def, rowsOf(11));
    assert.equal(profile.pages, 2);
    const bands = bandsOf(html);
    const id = Object.fromEntries(def.parts.map((p) => [p.kind, p.id]));
    const of = (kind, page) => bands.filter((b) => b.part === id[kind] && b.page === page);
    const { margin, width } = pageBox(def.page);
    const colW = (width - 2 * margin - 20) / 3;
    const lefts = [0, 1, 2].map((c) => margin + c * (colW + 10));

    const p1 = of('detail', 1);
    assert.deepEqual(p1.map((b) => b.row), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
    p1.forEach((b, i) => {
      const [col, line] = order === 'down' ? [Math.floor(i / 3), i % 3] : [i % 3, Math.floor(i / 3)];
      assert.ok(Math.abs(b.left - lefts[col]) < 0.05 && Math.abs(b.width - colW) < 0.05, `row ${i} in column ${col}`);
      assert.equal(b.top, margin + 40 + 20 + line * 300);
    });
    assert.equal(of('columnHeader', 1).length, 3);
    assert.deepEqual(of('columnHeader', 1).map((b) => b.text), order === 'down' ? ['CH1', 'CH4', 'CH7'] : ['CH1', 'CH2', 'CH3'], 'each reads its own column');
    assert.ok(of('columnFooter', 1).every((b) => b.top === margin + 40 + 20 + 900));
    assert.equal(of('columnFooter', 2).length, order === 'down' ? 1 : 2, 'only columns that hold rows');
    for (const page of [1, 2]) assert.equal(of('header', page).length + of('footer', page).length, 2);
  });
}

test('B48: a row too tall for the columns prints full width instead of being cut off, and nothing is lost', () => {
  const def = columned('down');
  def.parts[2].height = 960;
  const bands = bandsOf(renderReport(def, rowsOf(3)).html).filter((b) => b.row != null);
  assert.deepEqual([...new Set(bands.map((b) => b.row))], [0, 1, 2]);
  assert.ok(bands.every((b) => b.width > 700));
});

test('B48 and B46: columns and scripts survive Save and Open, and a file from before them still opens', () => {
  const def = columned('across');
  def.parts[2].script = 'row.n > 1';
  def.parts[2].controls[0].script = 'row.n * 2';
  assert.deepEqual(validateReport(def), { ok: true, errors: [] });
  assert.deepEqual(parseReport(serializeReport(def)).report, def);

  const old = JSON.parse(serializeReport(createReport()));
  delete old.columns;
  for (const p of old.parts) delete p.script;
  const { report: opened, errors } = parseReport(JSON.stringify(old));
  assert.deepEqual(errors, []);
  assert.equal(opened.columns, null);
  assert.ok(opened.parts.every((p) => p.script === ''));
  assert.equal(validateReport({ ...createReport(), columns: { ...createColumns(), count: 99 } }).ok, false);
});

test('B46: a script result is still data: escaped as text, and refused as a style when it is not a colour', () => {
  const c = field('n', { id: 'c' });
  const def = report([part('detail', [c])]);
  const values = new Map([['c', [{ value: '<b>x</b>', foreground: 'red;position:fixed', background: '#00ff00' }]]]);
  const { html } = renderReport(def, rowsOf(1), {}, { values, errors: [] });
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.doesNotMatch(html, /position:fixed/);
  assert.match(html, /background-color:#00ff00/);
});
