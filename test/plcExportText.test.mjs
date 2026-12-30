// Names and notes are typed by hand or imported, so what is written from them into a page or a
// script stays text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateDocs, exportPostgreSQL, exportCypher } from '../src/utils/exportUtils.js';

async function written(run) {
  let blob;
  const make = URL.createObjectURL;
  URL.createObjectURL = (b) => { blob = b; return 'blob:test'; };
  globalThis.document = { createElement: () => ({ style: {}, click() {} }), body: { appendChild() {}, removeChild() {} } };
  globalThis.window = { URL: { revokeObjectURL() {} } };
  try { run(); } finally { URL.createObjectURL = make; }
  return blob.text();
}

const table = (label) => [{ id: 'line', label, regStart: 'D1', regEnd: 'D2' }];
const field = (over) => ({ sub: 'line', key: 'k', reg: 'D1', dtype: 'u16', itype: 'integer', w: '1W', ...over });
const mark = '<img src=x>';

test('the PLC report shows typed text as text', async () => {
  const html = await written(() => generateDocs(table(mark), [field({ key: mark, desc: mark, fk: mark, chk: mark })], { bucket: mark, org: mark }));
  assert.equal(html.includes('<img'), false);
  assert.ok(html.includes('&lt;img src=x&gt;'));
});

test('a key reference is written as a name, or left out with a note', async () => {
  const sql = async (fk) => written(() => exportPostgreSQL(table('Line'), [field({ fk })]));
  for (const [fk, want] of [['plc.id', 'plc(id)'], ['plc(id)', 'plc(id)'], ['plc', 'plc'], ['public.plc(id)', 'public.plc(id)'], ['my-plc.id', 'my_plc(id)'], ['Förderband.id', 'F_rderband(id)']]) {
    assert.ok((await sql(fk)).includes(`FOREIGN KEY (k) REFERENCES ${want}\n`), fk);
  }
  const odd = await sql('plc(id) ON DELETE CASCADE;\nSELECT 1');
  assert.equal(odd.includes('FOREIGN KEY'), false);
  assert.match(odd, /-- Foreign key on k left out/);
  assert.equal(/^\s*SELECT/m.test(odd), false);
});

test('a key reference stays inside its quotes in Cypher', async () => {
  const cypher = await written(() => exportCypher(table('Line'), [field({ fk: "plc' }]->(b)" })]));
  assert.ok(cypher.includes("fk: 'plc\\' }]->(b)'"));
});
