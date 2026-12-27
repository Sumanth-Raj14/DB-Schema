import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  editorFor, isReadOnlyType, readOnlyReason,
  parseArrayLiteral, formatArrayLiteral,
  enumValues, looksLikeImage,
  editorValue, applyEditorValue, isUuid,
} from '../src/utils/cellTypes.js';

/* ── editorFor ─────────────────────────────────────────────────────────────── */

test('SQL Server binary family maps to the editors that can show it', () => {
  assert.equal(editorFor('rowversion', 'mssql'), 'rowversion');
  assert.equal(editorFor('binary(16)', 'mssql'), 'hex');
  assert.equal(editorFor('varbinary(max)', 'mssql'), 'hex');
  assert.equal(editorFor('image', 'mssql'), 'image');
  assert.equal(editorFor('uniqueidentifier', 'mssql'), 'uuid');
});

test('SQL Server date and time types each get their own picker', () => {
  assert.equal(editorFor('date', 'mssql'), 'date');
  assert.equal(editorFor('time(7)', 'mssql'), 'time');
  assert.equal(editorFor('datetime', 'mssql'), 'datetime');
  assert.equal(editorFor('datetime2(7)', 'mssql'), 'datetime');
  assert.equal(editorFor('smalldatetime', 'mssql'), 'datetime');
  assert.equal(editorFor('datetimeoffset', 'mssql'), 'datetime');
});

test('"timestamp" means a different thing on SQL Server than anywhere else', () => {
  // The bug this prevents: offering a date picker for an 8-byte row counter,
  // then writing a date into it and getting an error on every single save.
  assert.equal(editorFor('timestamp', 'mssql'), 'rowversion');
  assert.equal(editorFor('timestamp', 'postgres'), 'datetime');
  assert.equal(editorFor('timestamp', 'mysql'), 'datetime');
  assert.equal(editorFor('timestamp without time zone', 'postgres'), 'datetime');
  assert.equal(editorFor('timestamp with time zone', 'postgres'), 'datetime');
});

test('PostgreSQL array, enum and geometry columns', () => {
  assert.equal(editorFor('text[]', 'postgres'), 'array');
  assert.equal(editorFor('integer[]', 'postgres'), 'array');
  assert.equal(editorFor('_text', 'postgres'), 'array');
  assert.equal(editorFor('geometry(Point,4326)', 'postgres'), 'geometry');
  assert.equal(editorFor('geography', 'postgres'), 'geometry');
  assert.equal(editorFor('date', 'postgres'), 'date');
  assert.equal(editorFor('jsonb', 'postgres'), 'json');
  assert.equal(editorFor('bytea', 'postgres'), 'hex');
});

test('a trailing [] on a non-array engine is a type we failed to parse, not an array', () => {
  // MySQL has no array type; guessing one would put a row-per-element editor in
  // front of a string and then rewrite that string as an array literal.
  assert.equal(editorFor('text[]', 'mysql'), 'text');
});

test('MySQL date, time and enum', () => {
  assert.equal(editorFor('date', 'mysql'), 'date');
  assert.equal(editorFor('time', 'mysql'), 'time');
  assert.equal(editorFor("enum('a','b')", 'mysql'), 'enum');
  assert.equal(editorFor("set('a','b')", 'mysql'), 'enum');
  assert.equal(editorFor('longblob', 'mysql'), 'hex');
});

test('an unknown or empty type falls back to plain text rather than guessing', () => {
  assert.equal(editorFor('hstore', 'postgres'), 'text');
  assert.equal(editorFor('', 'postgres'), 'text');
  assert.equal(editorFor(null, undefined), 'text');
  assert.equal(editorFor(undefined, undefined), 'text');
});

test('xml and the metadata html editor', () => {
  assert.equal(editorFor('xml', 'mssql'), 'xml');
  assert.equal(editorFor('XMLType', 'oracle'), 'xml');
  assert.equal(editorFor('html', 'postgres'), 'html');
});

/* ── read-only types ───────────────────────────────────────────────────────── */

test('server-generated types are read-only and say why', () => {
  assert.equal(isReadOnlyType('rowversion', 'mssql'), true);
  assert.equal(isReadOnlyType('timestamp', 'mssql'), true);
  assert.match(readOnlyReason('timestamp', 'mssql'), /ROWVERSION/);
  assert.equal(isReadOnlyType('rowid', 'oracle'), true);

  // The same spelling on another engine is an ordinary editable column.
  assert.equal(isReadOnlyType('timestamp', 'postgres'), false);
  assert.equal(readOnlyReason('timestamp', 'postgres'), null);
  assert.equal(isReadOnlyType('rowid', 'postgres'), false);
  assert.equal(isReadOnlyType('varchar(10)', 'mssql'), false);
});

/* ── PostgreSQL array literals ─────────────────────────────────────────────── */

test('array literals parse into their elements', () => {
  assert.deepEqual(parseArrayLiteral('{a,b,c}'), ['a', 'b', 'c']);
  assert.deepEqual(parseArrayLiteral('{}'), []);
  assert.deepEqual(parseArrayLiteral('{""}'), ['']);
  assert.deepEqual(parseArrayLiteral('{a,"b,c"}'), ['a', 'b,c']);
  assert.deepEqual(parseArrayLiteral('{NULL}'), [null]);
  assert.deepEqual(parseArrayLiteral('{"NULL"}'), ['NULL']);   // the string, not the null
  assert.deepEqual(parseArrayLiteral('{"he said \\"hi\\""}'), ['he said "hi"']);
  assert.deepEqual(parseArrayLiteral('{"a\\\\b"}'), ['a\\b']);
});

test('what is not a flat array literal comes back as null, not as a guess', () => {
  assert.equal(parseArrayLiteral('{{1,2},{3,4}}'), null);   // multi-dimensional
  assert.equal(parseArrayLiteral('{"unterminated}'), null);
  assert.equal(parseArrayLiteral('not an array'), null);
  assert.equal(parseArrayLiteral(''), null);
  assert.equal(parseArrayLiteral(null), null);
});

test('array literals round-trip byte-identically', () => {
  // This is the failure the editor exists to avoid: open a row, change nothing,
  // save, and find the commas inside an element have become element boundaries.
  const literals = [
    '{}',
    '{a,b,c}',
    '{1,2,3}',
    '{""}',
    '{"a,b"}',
    '{"a,b","c,d"}',
    '{NULL}',
    '{a,NULL,b}',
    '{"NULL"}',
    '{"he said \\"hi\\""}',
    '{"a\\\\b"}',
    '{"two words"}',
    '{"{not nested}"}',
    '{"",NULL,x}',
  ];
  for (const lit of literals) {
    const items = parseArrayLiteral(lit);
    assert.notEqual(items, null, `should parse: ${lit}`);
    assert.equal(formatArrayLiteral(items), lit, `round trip: ${lit}`);
  }
});

test('formatArrayLiteral quotes exactly what has to be quoted', () => {
  assert.equal(formatArrayLiteral(['a', null, 'b,c']), '{a,NULL,"b,c"}');
  assert.equal(formatArrayLiteral([]), '{}');
  assert.equal(formatArrayLiteral(['NULL']), '{"NULL"}');
  assert.equal(formatArrayLiteral([undefined]), '{NULL}');
  assert.equal(formatArrayLiteral('not an array'), '{}');
});

/* ── enums ─────────────────────────────────────────────────────────────────── */

test('MySQL reports its enum values inside the type itself', () => {
  assert.deepEqual(enumValues("enum('small','medium','large')"), ['small', 'medium', 'large']);
  assert.deepEqual(enumValues("set('r','w')"), ['r', 'w']);
  // A comma inside a value must not split it.
  assert.deepEqual(enumValues("enum('yes','no, thanks')"), ['yes', 'no, thanks']);
  assert.deepEqual(enumValues("enum('it''s')"), ["it's"]);
});

test('PostgreSQL enum values come from metadata, and absent means "no list"', () => {
  assert.deepEqual(enumValues('mood', { enumValues: ['sad', 'ok', 'happy'] }), ['sad', 'ok', 'happy']);
  assert.deepEqual(enumValues('mood'), []);
  assert.deepEqual(enumValues('varchar(10)'), []);
});

/* ── image sniffing ────────────────────────────────────────────────────────── */

const bytes = (...b) => Uint8Array.from(b);
const pad = (head, total) => {
  const out = new Uint8Array(total);
  out.set(head);
  return out;
};

test('image magic numbers', () => {
  assert.equal(looksLikeImage(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 32)), 'image/png');
  assert.equal(looksLikeImage(pad([0xff, 0xd8, 0xff, 0xe0], 32)), 'image/jpeg');
  assert.equal(looksLikeImage(pad([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 32)), 'image/gif');

  const webp = pad([0x52, 0x49, 0x46, 0x46, 0x10, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 32);
  assert.equal(looksLikeImage(webp), 'image/webp');

  const bmp = pad([0x42, 0x4d, 32, 0, 0, 0], 32);   // header's own size field = 32
  assert.equal(looksLikeImage(bmp), 'image/bmp');
});

test('plain bytes are not mistaken for an image', () => {
  assert.equal(looksLikeImage(new TextEncoder().encode('BMW advert copy goes here')), null);
  assert.equal(looksLikeImage(new TextEncoder().encode('hello world')), null);
  assert.equal(looksLikeImage(bytes(1, 2, 3)), null);     // too short to decide
  assert.equal(looksLikeImage(null), null);
  assert.equal(looksLikeImage(undefined), null);
});

/* ── date / time ───────────────────────────────────────────────────────────── */

test('a recognised value reaches the picker in the shape the input needs', () => {
  assert.equal(editorValue('2020-01-02', 'date'), '2020-01-02');
  assert.equal(editorValue('2020-01-02 00:00:00', 'date'), '2020-01-02');
  assert.equal(editorValue('13:45:00', 'time'), '13:45:00');
  assert.equal(editorValue('13:45', 'time'), '13:45');
  assert.equal(editorValue('2020-01-02 03:04:05', 'datetime'), '2020-01-02T03:04:05');
  assert.equal(editorValue('2020-01-02T03:04:05', 'datetime'), '2020-01-02T03:04:05');
});

test('a value the picker cannot read returns null so the caller keeps the text', () => {
  // Each of these is a real stored value somewhere. If the picker took them and
  // showed an empty box, the next save would wipe the cell.
  assert.equal(editorValue('838:59:59', 'time'), null);          // MySQL TIME range
  assert.equal(editorValue('02-JAN-20', 'date'), null);          // Oracle DD-MON-YY
  assert.equal(editorValue('infinity', 'datetime'), null);       // PostgreSQL
  assert.equal(editorValue('0000-00-00', 'date'), '0000-00-00'); // MySQL zero date is shaped right
  assert.equal(editorValue('', 'date'), null);
  assert.equal(editorValue(null, 'date'), null);
  assert.equal(editorValue('2020-01-02', 'text'), null);
});

test('a date/time edit keeps the precision and zone the picker has no field for', () => {
  assert.equal(
    applyEditorValue('2020-01-02 03:04:05.123456+05:30', 'datetime', '2020-03-04T07:08:09'),
    '2020-03-04 07:08:09.123456+05:30',
  );
  // The 'T' separator is kept when that is how the value was stored.
  assert.equal(
    applyEditorValue('2020-01-02T03:04:05Z', 'datetime', '2020-03-04T07:08:09'),
    '2020-03-04T07:08:09Z',
  );
  assert.equal(applyEditorValue('2020-01-02 00:00:00', 'date', '2021-06-07'), '2021-06-07 00:00:00');
  assert.equal(applyEditorValue('13:45:00.5', 'time', '08:30:00'), '08:30:00.5');
});

test('date/time round-trips byte-identically when nothing was edited', () => {
  const cases = [
    ['date', '2020-01-02'],
    ['date', '2020-01-02 00:00:00'],
    ['time', '13:45'],
    ['time', '13:45:00'],
    ['time', '13:45:00.123456'],
    ['time', '13:45:00+02:00'],
    ['datetime', '2020-01-02 03:04'],
    ['datetime', '2020-01-02 03:04:05'],
    ['datetime', '2020-01-02T03:04:05'],
    ['datetime', '2020-01-02 03:04:05.123456'],
    ['datetime', '2020-01-02 03:04:05.1234567 +05:30'],
    ['datetime', '2020-01-02T03:04:05.000Z'],
  ];
  for (const [editor, raw] of cases) {
    const shown = editorValue(raw, editor);
    assert.notEqual(shown, null, `should be readable: ${raw}`);
    assert.equal(applyEditorValue(raw, editor, shown), raw, `round trip: ${editor} ${raw}`);
  }
});

test('applyEditorValue on an unreadable original takes the new value whole', () => {
  // Reached only once the user has typed into the text fallback on purpose.
  assert.equal(applyEditorValue('838:59:59', 'time', '08:00:00'), '08:00:00');
  assert.equal(applyEditorValue('x', 'nonsense', 'y'), 'y');
});

/* ── uuid ──────────────────────────────────────────────────────────────────── */

test('uuid validation accepts both spellings and rejects the near-misses', () => {
  assert.equal(isUuid('6f9619ff-8b86-d011-b42d-00c04fc964ff'), true);
  assert.equal(isUuid('6F9619FF-8B86-D011-B42D-00C04FC964FF'), true);
  assert.equal(isUuid('{6f9619ff-8b86-d011-b42d-00c04fc964ff}'), true);   // SQL Server spelling
  assert.equal(isUuid('6f9619ff8b86d011b42d00c04fc964ff'), false);        // no hyphens
  assert.equal(isUuid('6f9619ff-8b86-d011-b42d-00c04fc964f'), false);     // one short
  assert.equal(isUuid('not-a-uuid'), false);
  assert.equal(isUuid(''), false);
  assert.equal(isUuid(null), false);
});
