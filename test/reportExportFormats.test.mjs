import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { toPostScript, toOdt } from '../src/utils/reportExportFormats.js';

const columns = ['id', 'name'];
const rows = [{ id: 1, name: 'Acme' }, { id: 2, name: 'Globex' }];

// ── PostScript ───────────────────────────────────────────────

test('toPostScript: DSC header, font, moveto/show, showpage and EOF', () => {
  const ps = toPostScript({ title: 'Stock', columns, rows });
  assert.ok(ps.startsWith('%!PS-Adobe-3.0\n'));
  assert.match(ps, /^%%BoundingBox: 0 0 595 842$/m); // A4 in points
  assert.match(ps, /^%%Pages: 1$/m);
  assert.match(ps, /^%%Page: 1 1$/m);
  assert.match(ps, /\/Helvetica(-Bold)? \d+ selectfont/);
  assert.match(ps, /\d+ \d+ moveto \(Acme\) show/);
  assert.match(ps, /^showpage$/m);
  assert.ok(ps.trimEnd().endsWith('%%EOF'));
});

test('toPostScript: brackets and backslashes in a value are escaped', () => {
  // The failure: an unescaped ")" closes the string early and the rest of the
  // document is read as code, so every page after it is lost.
  const ps = toPostScript({ title: 'A (B) \\ C', columns: ['v'], rows: [{ v: 'x)y(z\\w' }] });
  assert.match(ps, /\(x\\\)y\\\(z\\\\w\) show/);
  assert.match(ps, /%%Title: \(A \\\(B\\\) \\\\ C\)/);
  // Every literal that is opened is closed: brackets balance across the file.
  const opens = (ps.match(/(^|[^\\])\(/g) || []).length;
  const closes = (ps.match(/(^|[^\\])\)/g) || []).length;
  assert.equal(opens, closes);
});

test('toPostScript: non-ASCII becomes an octal escape, not a raw byte', () => {
  const ps = toPostScript({ columns: ['v'], rows: [{ v: 'café' }] });
  assert.match(ps, /\(caf\\351\) show/);
  assert.ok([...ps].every((c) => c.charCodeAt(0) < 127), 'document must stay 7-bit clean');
});

test('toPostScript: paper choice and pagination', () => {
  const a3 = toPostScript({ columns, rows, paper: 'A3' });
  assert.match(a3, /^%%BoundingBox: 0 0 842 1191$/m);
  const many = toPostScript({ columns: ['v'], rows: Array.from({ length: 200 }, (_, i) => ({ v: i })) });
  const declared = Number(/^%%Pages: (\d+)$/m.exec(many)[1]);
  assert.ok(declared > 1);
  assert.equal((many.match(/^showpage$/gm) || []).length, declared);
  // An empty report still prints one sheet rather than an empty file.
  assert.match(toPostScript({ columns, rows: [] }), /^%%Pages: 1$/m);
});

// ── ODT / ZIP ────────────────────────────────────────────────

const U32 = (b, o) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(o, true);
const U16 = (b, o) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(o, true);
const text = (b, o, n) => new TextDecoder().decode(b.slice(o, o + n));

/** Walk the central directory: the structure a real unzipper reads. */
function readCentral(zip) {
  const eocd = zip.length - 22; // no archive comment, so the EOCD is the last 22 bytes
  assert.equal(U32(zip, eocd), 0x06054b50, 'end of central directory signature');
  const count = U16(zip, eocd + 10);
  let off = U32(zip, eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    assert.equal(U32(zip, off), 0x02014b50, 'central directory signature');
    const nameLen = U16(zip, off + 28);
    out.push({
      name: text(zip, off + 46, nameLen),
      method: U16(zip, off + 10),
      crc: U32(zip, off + 16),
      size: U32(zip, off + 24),
      local: U32(zip, off + 42),
    });
    off += 46 + nameLen + U16(zip, off + 30) + U16(zip, off + 32);
  }
  return out;
}

test('toOdt: a valid STORE-only ZIP, mimetype first and uncompressed', () => {
  const zip = toOdt({ title: 'Stock', columns, rows });
  assert.ok(zip instanceof Uint8Array);
  assert.equal(U32(zip, 0), 0x04034b50, 'local file header PK\\x03\\x04');

  // ODF: mimetype must be the FIRST entry, stored, with no extra field.
  const firstNameLen = U16(zip, 26);
  assert.equal(text(zip, 30, firstNameLen), 'mimetype');
  assert.equal(U16(zip, 8), 0, 'mimetype compression method must be 0 (stored)');
  assert.equal(U16(zip, 28), 0, 'mimetype must carry no extra field');
  assert.equal(text(zip, 30 + firstNameLen, U32(zip, 22)),
    'application/vnd.oasis.opendocument.text');

  const entries = readCentral(zip);
  assert.deepEqual(entries.map((e) => e.name),
    ['mimetype', 'META-INF/manifest.xml', 'content.xml']);
  assert.ok(entries.every((e) => e.method === 0));
});

test('toOdt: every entry has the right CRC, size and local offset', () => {
  const zip = toOdt({ title: 'Stock', columns, rows });
  for (const e of readCentral(zip)) {
    assert.equal(U32(zip, e.local), 0x04034b50, `local header for ${e.name}`);
    const nameLen = U16(zip, e.local + 26);
    assert.equal(text(zip, e.local + 30, nameLen), e.name);
    const data = zip.slice(e.local + 30 + nameLen, e.local + 30 + nameLen + e.size);
    // A wrong CRC is the classic silent zip bug: Word and LibreOffice both
    // refuse the file and the user only ever sees "corrupt document".
    assert.equal(e.crc, crc32(data), `crc for ${e.name}`);
    assert.equal(data.length, e.size);
  }
});

test('toOdt: cell values are XML-escaped and control bytes dropped', () => {
  const zip = toOdt({
    title: 'A & B',
    columns: ['v'],
    rows: [{ v: '<tag> & "q" \u0000\u0007 end' }],
  });
  const body = new TextDecoder().decode(zip);
  assert.match(body, /<text:h text:outline-level="1">A &amp; B<\/text:h>/);
  assert.match(body, /&lt;tag&gt; &amp; &quot;q&quot; {2}end/);
  // The raw angle bracket from the cell must not reach the XML.
  assert.ok(!body.includes('<tag>'));
  assert.ok(!body.includes('\u0000<'), 'no NUL inside the xml payload');
  assert.match(body, /<table:table-column table:number-columns-repeated="1"\/>/);
});
