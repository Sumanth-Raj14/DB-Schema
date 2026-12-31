// Sub-reports: each report row is followed by the rows that link to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReport, createControl, addPart, parseReport, serializeReport } from '../src/utils/reportModel.js';
import { renderReport } from '../src/utils/reportRender.js';
import { scriptedObjects, runReportSource } from '../src/utils/reportScripts.js';

const field = (name, extra) => createControl('field', { field: name, w: 100, ...extra });
const say = (text) => createControl('text', { text });
function report() {
  let d = createReport();
  for (const kind of ['subHeader', 'sub', 'subFooter']) d = addPart(d, kind);
  const part = (kind) => d.parts.find((p) => p.kind === kind);
  part('header').controls = [field('name')];
  part('detail').controls = [field('name')];
  Object.assign(part('sub'), { masterField: 'id', childField: 'customer', controls: [field('item')] });
  part('subHeader').controls = [say('Items')];
  part('subFooter').controls = [field('price', { aggregate: 'sum' })];
  return d;
}
const customers = [{ id: 1, name: 'Ann' }, { id: 2, name: 'Bo' }, { id: 3, name: 'Cy' }, { id: null, name: 'Di' }];
const orders = [
  { customer: '1', item: 'nut', price: 2 }, { customer: 2, item: 'bolt', price: 40 },
  { customer: 1, item: 'gear', price: 3 }, { customer: null, item: 'lost', price: 1000 },
];
const texts = (html) => [...html.matchAll(/<div class="tx"[^>]*>(.*?)<\/div>/g)].map((m) => m[1]);
const draw = (def, rows, sub) => renderReport(def, rows, {}, null, { [def.parts.find((p) => p.kind === 'sub').id]: sub });

test('each row is followed by its own rows and their total; a row with none, or a NULL key, gets nothing', () => {
  const { html, profile } = draw(report(), customers, orders);
  assert.deepEqual(texts(html), ['Ann', 'Ann', 'Items', 'nut', 'gear', '5', 'Bo', 'Items', 'bolt', '40', 'Cy', 'Di']);
  assert.deepEqual(profile.emptySubs, []);
});

test('rows that run onto another page keep their parent on the page header', () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ customer: 2, item: `i${i}`, price: 1 }));
  const { html, profile } = draw(report(), customers, many);
  assert.ok(profile.pages > 1);
  const second = html.split('data-page="2"')[1];
  assert.equal(texts(second)[0], 'Bo');
  assert.ok(texts(html).includes('100'), 'the total covers all the rows');
});

test('a sub-report with no rows or no match is named, not silently left out', () => {
  const d = report();
  assert.deepEqual(renderReport(d, customers).profile.emptySubs, ['Sub-report']);
  assert.deepEqual(draw(d, customers, [{ customer: 99 }]).profile.emptySubs, ['Sub-report']);
});

test('a saved sub-report opens as it was; other parts gain no keys; its scripts are not run over the report rows', () => {
  const d = report();
  const back = parseReport(serializeReport(d));
  assert.deepEqual(back.errors, []);
  assert.deepEqual(back.report, d);
  assert.equal('masterField' in back.report.parts[0], false);
  d.parts.find((p) => p.kind === 'sub').script = 'return false';
  assert.deepEqual(scriptedObjects(d), []);
});

test('a result as long as its source gives at most is marked as cut short', async () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ i }));
  const sql = (n, engineKind) => runReportSource('sql', 'SELECT 1', { execute: async () => ({ success: true, rows: rows(n) }), engineKind });
  assert.equal((await sql(5000, 'jdbc')).capped, true);
  assert.equal((await sql(4999, 'jdbc')).capped, undefined);
  assert.equal((await sql(5000, 'postgresql')).capped, undefined);
});
