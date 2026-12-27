// XML and Parquet export. The Parquet cases read the file back with an
// independent reader — a writer that emits bytes nobody can open is not an
// export, and the failure would only surface in someone else's tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parquetReadObjects } from 'hyparquet';
import { rowsToXml, rowsToParquet, columnType, xmlName } from '../src/utils/rowExport.js';

const columns = ['id', 'name', 'note'];
const rows = [
  { id: 1, name: 'Ada', note: 'first' },
  { id: 2, name: 'Lin & <Co>', note: null },
];

test('XML is a well-formed document with one element per row', () => {
  const xml = rowsToXml(columns, rows);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.equal((xml.match(/<row>/g) || []).length, 2);
  assert.match(xml, /<name>Lin &amp; &lt;Co&gt;<\/name>/, 'markup in a value must be escaped');
  assert.match(xml, /<note xsi:nil="true"\/>/, 'null is nil, not an empty string');
  assert.match(xml, /<note>first<\/note>/);
});

test('empty input still produces a valid document', () => {
  const xml = rowsToXml([], []);
  assert.match(xml, /<rows [^>]*>\n<\/rows>/);
});

test('column names are turned into legal XML element names', () => {
  assert.equal(xmlName('order id'), 'order_id');
  assert.equal(xmlName('2024'), '_2024', 'an element name cannot start with a digit');
  assert.equal(xmlName('xmlThing'), '_xmlThing', 'the xml prefix is reserved');
  assert.equal(xmlName('a.b-c_d'), 'a.b-c_d');
  assert.equal(xmlName(''), 'column');
  assert.match(rowsToXml(['total $'], [{ 'total $': 5 }]), /<total_>5<\/total_>/);
});

test('control characters are dropped rather than written into an unopenable file', () => {
  const xml = rowsToXml(['a'], [{ a: `x${String.fromCharCode(0)}y${String.fromCharCode(7)}z` }]);
  assert.match(xml, /<a>xyz<\/a>/);
  // Tab and newline are legal XML and must survive.
  assert.match(rowsToXml(['a'], [{ a: 'x\ty\nz' }]), /<a>x\ty\nz<\/a>/);
});

test('objects and dates become text in XML', () => {
  const xml = rowsToXml(['j', 'd'], [{ j: { a: 1 }, d: new Date('2020-01-02T03:04:05Z') }]);
  assert.match(xml, /<j>\{"a":1\}<\/j>/);
  assert.match(xml, /<d>2020-01-02T03:04:05\.000Z<\/d>/);
});

test('a column type is decided once for the whole column', () => {
  assert.equal(columnType([1, 2, 3]), 'int');
  assert.equal(columnType([1, 2.5]), 'double', 'int and double are one numeric column');
  assert.equal(columnType([null, null]), 'string', 'an all-null column has to be something');
  assert.equal(columnType([true, false]), 'bool');
  assert.equal(columnType([new Date()]), 'date');
  assert.equal(columnType([1, 'two']), 'string', 'mixed falls back to text, not a crash');
  assert.equal(columnType([1n, 2]), 'bigint');
});

test('Parquet round-trips through an independent reader', async () => {
  const buf = rowsToParquet(columns, rows);
  assert.equal(new TextDecoder().decode(new Uint8Array(buf, 0, 4)), 'PAR1', 'parquet magic');
  const back = await parquetReadObjects({ file: buf });
  assert.equal(back.length, 2);
  assert.equal(Number(back[0].id), 1);
  assert.equal(back[1].name, 'Lin & <Co>');
  assert.equal(back[1].note, null, 'a null stays null through the file');
});

test('a mixed column exports as text instead of failing the whole file', async () => {
  const buf = rowsToParquet(['v'], [{ v: 1 }, { v: 'two' }, { v: null }]);
  const back = await parquetReadObjects({ file: buf });
  assert.deepEqual(back.map((r) => r.v), ['1', 'two', null]);
});

test('booleans, floats and objects each survive', async () => {
  const buf = rowsToParquet(['ok', 'ratio', 'meta'], [
    { ok: true, ratio: 1.5, meta: { a: 1 } },
    { ok: false, ratio: 2.25, meta: { b: 2 } },
  ]);
  const back = await parquetReadObjects({ file: buf });
  assert.deepEqual(back.map((r) => r.ok), [true, false]);
  assert.deepEqual(back.map((r) => r.ratio), [1.5, 2.25]);
  assert.equal(back[0].meta, '{"a":1}');
});

test('exporting nothing is an error, not an empty file', () => {
  assert.throws(() => rowsToParquet([], []), /no columns/);
});
