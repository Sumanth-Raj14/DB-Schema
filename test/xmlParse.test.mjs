// XML import.
//
// The parts worth testing are the ones that corrupt data silently when wrong:
// entity decoding, CDATA, and picking the right element as "the record".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeEntities, parseXml, findRecordElement, recordsToRows, xmlToRows,
} from '../src/utils/xmlParse.js';

/* ── entities ──────────────────────────────────────────────────────────── */

test('the five predefined entities decode', () => {
  assert.equal(decodeEntities('a &amp; b'), 'a & b');
  assert.equal(decodeEntities('&lt;tag&gt;'), '<tag>');
  assert.equal(decodeEntities('&quot;q&quot; &apos;a&apos;'), '"q" \'a\'');
});

test('numeric references decode in both bases', () => {
  assert.equal(decodeEntities('caf&#233;'), 'café');
  assert.equal(decodeEntities('caf&#xe9;'), 'café');
  assert.equal(decodeEntities('&#x1F600;'), '\u{1F600}', 'astral plane');
});

test('an ampersand that is data, not an entity, survives', () => {
  // "&amp;amp;" is the escaping of the literal text "&amp;". Decoding twice
  // would turn a column containing an escaped entity into a broken one.
  assert.equal(decodeEntities('&amp;amp;'), '&amp;');
  assert.equal(decodeEntities('R&D'), 'R&D', 'a bare ampersand is left alone');
});

test('an unknown entity is left verbatim rather than dropped', () => {
  // Named entities beyond the five come from a DTD, which is out of scope.
  // Dropping them would lose characters from the data.
  assert.equal(decodeEntities('&nbsp;'), '&nbsp;');
  assert.equal(decodeEntities('&#999999999;'), '&#999999999;', 'out of range');
});

/* ── parsing ───────────────────────────────────────────────────────────── */

test('elements, attributes and text parse', () => {
  const root = parseXml('<r a="1" b=\'two\'>hello</r>');
  const [r] = root.children;
  assert.equal(r.name, 'r');
  assert.deepEqual(r.attrs, { a: '1', b: 'two' });
  assert.equal(r.text, 'hello');
});

test('a self-closing tag has no children and closes itself', () => {
  const root = parseXml('<a><b x="1"/><c/></a>');
  assert.deepEqual(root.children[0].children.map((n) => n.name), ['b', 'c']);
  assert.equal(root.children[0].children[0].attrs.x, '1');
});

test('a > inside a quoted attribute does not end the tag', () => {
  // The naive indexOf('>') bug: this would cut the tag in half.
  const root = parseXml('<r note="a > b" ok="1">x</r>');
  assert.equal(root.children[0].attrs.note, 'a > b');
  assert.equal(root.children[0].attrs.ok, '1');
});

test('CDATA is literal text, not markup', () => {
  const root = parseXml('<r><![CDATA[<b>not a tag</b> & not an entity]]></r>');
  assert.equal(root.children[0].text, '<b>not a tag</b> & not an entity');
  assert.equal(root.children[0].children.length, 0);
});

test('comments, the XML declaration and a DOCTYPE are skipped', () => {
  const root = parseXml(`<?xml version="1.0"?><!DOCTYPE r [<!ENTITY x "y">]><!-- note --><r>v</r>`);
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0].text, 'v');
});

test('malformed markup throws instead of importing half a file', () => {
  assert.throws(() => parseXml('<a><b></a>'), /does not match/);
  assert.throws(() => parseXml('<a>'), /Unclosed tag <a>/);
  assert.throws(() => parseXml('</a>'), /Unexpected closing tag/);
  assert.throws(() => parseXml('<a><![CDATA[x</a>'), /Unclosed CDATA/);
  assert.throws(() => parseXml('<a'), /Unclosed tag/);
});

test('a namespace prefix is kept verbatim rather than half-resolved', () => {
  const root = parseXml('<ns:r xmlns:ns="u" ns:id="1">x</ns:r>');
  assert.equal(root.children[0].name, 'ns:r');
  assert.equal(root.children[0].attrs['ns:id'], '1');
});

/* ── finding the records ───────────────────────────────────────────────── */

test('the repeating element is the record, whatever it is called', () => {
  for (const xml of [
    '<rows><row><id>1</id></row><row><id>2</id></row></rows>',
    '<data><item><id>1</id></item><item><id>2</id></item></data>',
    '<x><y><id>1</id></y><y><id>2</id></y></x>',
  ]) {
    assert.equal(findRecordElement(parseXml(xml)).length, 2, xml);
  }
});

test('records straight under the root are found', () => {
  const recs = findRecordElement(parseXml('<row><id>1</id></row>'));
  assert.equal(recs.length, 1);
  assert.equal(recs[0].name, 'row');
});

test('the deeper repeat wins when a wrapper also repeats', () => {
  // <page> repeats twice and <row> four times: the rows are the records.
  const xml = `<doc>
    <page><row><id>1</id></row><row><id>2</id></row></page>
    <page><row><id>3</id></row><row><id>4</id></row></page>
  </doc>`;
  const recs = findRecordElement(parseXml(xml));
  assert.equal(recs.length, 2, 'records come from one parent, not merged across pages');
  assert.equal(recs[0].name, 'row');
});

/* ── rows ──────────────────────────────────────────────────────────────── */

test('child elements become columns', () => {
  const { columns, rows } = xmlToRows(
    '<rows><row><id>1</id><name>Ada</name></row><row><id>2</id><name>Grace</name></row></rows>',
  );
  assert.deepEqual(columns, ['id', 'name']);
  assert.deepEqual(rows, [{ id: '1', name: 'Ada' }, { id: '2', name: 'Grace' }]);
});

test('attributes become columns too', () => {
  // Both shapes are common in real exports, so supporting only one would fail
  // on half the files people have.
  const { columns, rows } = xmlToRows('<rows><row id="1" name="Ada"/><row id="2" name="Grace"/></rows>');
  assert.deepEqual(columns, ['id', 'name']);
  assert.deepEqual(rows[0], { id: '1', name: 'Ada' });
});

test('a child element wins over an attribute of the same name', () => {
  const { rows } = xmlToRows('<rows><row id="attr"><id>child</id></row><row id="x"/></rows>');
  assert.equal(rows[0].id, 'child');
});

test('a column that only appears in a later record is still a column', () => {
  const { columns } = xmlToRows('<rows><row><a>1</a></row><row><a>2</a><b>3</b></row></rows>');
  assert.deepEqual(columns, ['a', 'b']);
});

test('a nested structure collapses to its text rather than vanishing', () => {
  // There is no flat representation, and silently dropping the column is worse
  // than a concatenated value the user can see and decide about.
  const { rows } = xmlToRows('<rows><row><addr><city>Rome</city><zip>1</zip></addr></row><row><addr/></row></rows>');
  assert.equal(rows[0].addr, 'Rome1');
});

test('entities inside values are decoded', () => {
  const { rows } = xmlToRows('<rows><row><n>R&amp;D</n></row><row><n>caf&#233;</n></row></rows>');
  assert.equal(rows[0].n, 'R&D');
  assert.equal(rows[1].n, 'café');
});

test('CDATA inside a value survives intact', () => {
  const { rows } = xmlToRows('<rows><row><q><![CDATA[SELECT * FROM t WHERE a < 5 & b > 1]]></q></row><row><q>x</q></row></rows>');
  assert.equal(rows[0].q, 'SELECT * FROM t WHERE a < 5 & b > 1');
});

test('whitespace around a value is trimmed but inner spacing is kept', () => {
  const { rows } = xmlToRows('<rows><row><n>\n  two  words  \n</n></row><row><n>x</n></row></rows>');
  assert.equal(rows[0].n, 'two  words');
});

test('an empty or contentless document yields no rows', () => {
  assert.deepEqual(xmlToRows(''), { columns: [], rows: [] });
  assert.deepEqual(xmlToRows('<rows></rows>'), { columns: [], rows: [] });
});

test('recordsToRows handles a bare text record', () => {
  const { columns, rows } = recordsToRows(parseXml('<r><v>a</v><v>b</v></r>').children[0].children);
  assert.deepEqual(columns, ['value']);
  assert.deepEqual(rows, [{ value: 'a' }, { value: 'b' }]);
});
