/**
 * cellTypes.js — which editor a cell gets, decided from the column's declared
 * type and the engine's kind.
 *
 * Why this is a separate module and not a switch inside CellViewer: the decision
 * is where the bugs are (a SQL Server `timestamp` is not a timestamp), and a
 * decision that lives in a component can only be tested by mounting one.
 *
 * `engineKind` is the `kind` field from engineCatalog.js — 'postgres', 'mysql',
 * 'mssql', 'oracle', 'sqlite', … — never the engine's name. There are ~60
 * Postgres-wire engines in that catalogue; matching on names would mean missing
 * 59 of them.
 *
 * The rule the date/time helpers exist to enforce: an editor that cannot read a
 * value must hand it back untouched. Blanking a cell because the picker did not
 * recognise its format is silent data loss, and it is the worst thing this file
 * could do.
 */

import { parseType } from './typeMap.js';
import { readGroup } from './sqlInspect.js';
import { parseGeometry } from './geometry.js';

/** The largest file one cell takes; the server's limit for saving a row is set to carry it. */
export const MAX_CELL_FILE_MB = 25;

/* ── Which editor ──────────────────────────────────────────────────────────── */

/** Type name → editor, for the names that mean the same thing on every engine. */
const BY_NAME = {
  json: 'json', jsonb: 'json',
  xml: 'xml', xmltype: 'xml',
  html: 'html',

  uuid: 'uuid', uniqueidentifier: 'uuid', guid: 'uuid',

  date: 'date',
  time: 'time', timetz: 'time',
  'time without time zone': 'time', 'time with time zone': 'time',
  datetime: 'datetime', datetime2: 'datetime', smalldatetime: 'datetime',
  datetimeoffset: 'datetime', timestamptz: 'datetime',
  'timestamp without time zone': 'datetime', 'timestamp with time zone': 'datetime',

  // SQL Server IMAGE is a deprecated blob that usually does hold a picture, so
  // it opens in the image editor; that editor falls back to a hex dump when the
  // bytes are not an image, which costs nothing and is right either way.
  image: 'image',
  binary: 'hex', varbinary: 'hex', bytea: 'hex', raw: 'hex', 'long raw': 'hex',
  blob: 'hex', tinyblob: 'hex', mediumblob: 'hex', longblob: 'hex',

  enum: 'enum', set: 'enum',

  geometry: 'geometry', geography: 'geometry',
  point: 'geometry', line: 'geometry', lseg: 'geometry', box: 'geometry',
  path: 'geometry', polygon: 'geometry', circle: 'geometry',
  linestring: 'geometry', multipoint: 'geometry', multilinestring: 'geometry',
  multipolygon: 'geometry', geometrycollection: 'geometry',

  rowversion: 'rowversion',
};

/** Normalise a declared type into { name, isArray }. */
function nameOf(columnType) {
  const raw = String(columnType ?? '').trim();
  const parsed = parseType(raw);
  // `integer[][]` defeats parseType's single-suffix regex, and PostgreSQL's
  // catalogue spells an array type `_text`, so neither form is trusted alone.
  const isArray = parsed.array || /\[\s*\]\s*$/.test(raw) || /^_[a-z]/i.test(raw)
    || parsed.name === 'array';
  return { name: parsed.name.replace(/^_/, ''), isArray, raw };
}

/**
 * The editor a column should open with.
 *
 * @returns one of 'text' | 'json' | 'xml' | 'html' | 'hex' | 'image' | 'uuid'
 *   | 'datetime' | 'date' | 'time' | 'array' | 'enum' | 'geometry' | 'rowversion'
 */
export function editorFor(columnType, engineKind) {
  const { name, isArray } = nameOf(columnType);
  if (!name) return 'text';

  // Arrays are a PostgreSQL-family thing. Elsewhere a trailing `[]` is more
  // likely a type name we failed to parse than a real array column.
  if (isArray && engineKind === 'postgres') return 'array';

  // The one type whose meaning flips on the engine: in SQL Server `timestamp`
  // is a synonym for ROWVERSION — an 8-byte counter, not a point in time.
  if (name === 'timestamp') return engineKind === 'mssql' ? 'rowversion' : 'datetime';

  return BY_NAME[name] || 'text';
}

/* ── Types the server owns ─────────────────────────────────────────────────── */

/**
 * Why a type cannot be edited, or null when it can.
 *
 * Returned as a sentence rather than a flag because a greyed-out box with no
 * explanation sends people to the docs; this is the thing the UI shows instead.
 */
export function readOnlyReason(columnType, engineKind) {
  const { name } = nameOf(columnType);
  if (name === 'rowversion' || (name === 'timestamp' && engineKind === 'mssql')) {
    return 'SQL Server stamps ROWVERSION itself on every insert and update. An UPDATE that sets it is rejected, so this value is shown but not editable.';
  }
  if (engineKind === 'oracle' && (name === 'rowid' || name === 'urowid')) {
    return 'Oracle derives ROWID from where the row physically lives. It is not a stored column and cannot be assigned.';
  }
  return null;
}

/** True when the server generates this type and will reject a client's value. */
export function isReadOnlyType(columnType, engineKind) {
  return readOnlyReason(columnType, engineKind) !== null;
}

/* ── PostgreSQL array literals ─────────────────────────────────────────────── */

/**
 * Parse a one-dimensional PostgreSQL array literal into its elements.
 *
 * An unquoted NULL is the SQL null and comes back as `null`; a quoted "NULL" is
 * the four-character string and comes back as 'NULL'. Conflating them is how an
 * array round trip quietly changes what is stored.
 *
 * @returns {Array<string|null>|null} null when the text is not a flat array
 *   literal — including the multi-dimensional case, which this does not try to
 *   model. The caller is expected to fall back to editing the raw text, because
 *   a half-understood array is worse than an honest textarea.
 */
export function parseArrayLiteral(text) {
  const s = String(text ?? '').trim();
  if (s.length < 2 || s[0] !== '{' || s[s.length - 1] !== '}') return null;
  const body = s.slice(1, -1);
  if (body === '') return [];

  const out = [];
  let cur = '';
  let quoted = false;    // this element was written in quotes
  let inQuotes = false;
  const push = () => {
    if (quoted) out.push(cur);
    else {
      const t = cur.trim();
      out.push(t.toUpperCase() === 'NULL' ? null : t);
    }
    cur = '';
    quoted = false;
  };

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inQuotes) {
      if (ch === '\\') { i += 1; cur += body[i] ?? ''; continue; }
      if (ch === '"') { inQuotes = false; continue; }
      cur += ch;
      continue;
    }
    if (ch === '"') { inQuotes = true; quoted = true; continue; }
    if (ch === '{' || ch === '}') return null;   // nested: not a flat array
    if (ch === ',') { push(); continue; }
    cur += ch;
  }
  if (inQuotes) return null;                     // unterminated quote
  push();
  return out;
}

/** True when an element has to be quoted to survive a round trip. */
function needsQuotes(s) {
  return s === '' || /[,"{}\\\s]/.test(s) || s.toUpperCase() === 'NULL';
}

/** Build a PostgreSQL array literal. Inverse of parseArrayLiteral. */
export function formatArrayLiteral(items) {
  if (!Array.isArray(items)) return '{}';
  const parts = items.map((v) => {
    if (v === null || v === undefined) return 'NULL';
    const s = String(v);
    return needsQuotes(s) ? `"${s.replace(/[\\"]/g, '\\$&')}"` : s;
  });
  return `{${parts.join(',')}}`;
}

/* ── Enums ─────────────────────────────────────────────────────────────────── */

/**
 * The values an enum column accepts.
 *
 * MySQL reports them inside the type itself (`enum('a','b')`); PostgreSQL does
 * not, so there the caller has to supply them as `meta.enumValues` and an empty
 * list means "offer a plain text box", not "no values are legal".
 */
export function enumValues(columnType, meta) {
  if (Array.isArray(meta?.enumValues) && meta.enumValues.length) return meta.enumValues.map(String);
  const s = String(columnType ?? '');
  const open = s.indexOf('(');
  if (open < 0 || !/^\s*(enum|set)\s*\(/i.test(s)) return [];
  // Quote-aware on purpose: a value may contain the comma that would otherwise
  // split it, e.g. enum('yes','no, thanks').
  const inner = readGroup(s, open);
  return (inner.match(/'(?:[^']|'')*'/g) || []).map((q) => q.slice(1, -1).replace(/''/g, "'"));
}

/* ── Images ────────────────────────────────────────────────────────────────── */

const LEADING_MAGIC = [
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
  ['image/gif', [0x47, 0x49, 0x46, 0x38]],   // GIF87a and GIF89a
];

const starts = (b, sig, at = 0) => sig.every((byte, i) => b[at + i] === byte);

/**
 * Sniff an image from its first bytes.
 *
 * @returns {string|null} the MIME type, so the caller can build a data: URL,
 *   or null. Truthy/falsy works for the "is it an image" question either way.
 */
export function looksLikeImage(bytes) {
  const b = bytes;
  if (!b || typeof b.length !== 'number' || b.length < 8) return null;

  for (const [mime, sig] of LEADING_MAGIC) if (starts(b, sig)) return mime;

  // RIFF....WEBP — the four size bytes in between are not part of the signature.
  if (b.length >= 12 && starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }

  // 'BM' alone is two bytes of ordinary ASCII, so plain text would match it.
  // Requiring the header's own little-endian file size to equal the real length
  // is what separates a bitmap from a sentence beginning "BMW".
  if (b.length >= 14 && starts(b, [0x42, 0x4d])) {
    const size = b[2] | (b[3] << 8) | (b[4] << 16) | (b[5] << 24);
    if (size >>> 0 === b.length) return 'image/bmp';
  }
  return null;
}

/* ── Date / time ───────────────────────────────────────────────────────────── */

// Two-digit hours only. MySQL's TIME range reaches 838:59:59, which no HTML time
// input accepts; refusing to match it sends it to the text fallback intact,
// which is the whole point.
const DATE_RE = /^(\d{4}-\d{2}-\d{2})/;
const TIME_RE = /^(\d{2}:\d{2}(?::\d{2})?)/;
const DATETIME_RE = /^(\d{4}-\d{2}-\d{2})([T ])(\d{2}:\d{2}(?::\d{2})?)/;

const RE_FOR = { date: DATE_RE, time: TIME_RE, datetime: DATETIME_RE };

/**
 * The value to put in an `<input type="date|time|datetime-local">`.
 *
 * @returns {string|null} null when the stored value is not in a shape the input
 *   can hold — a MySQL interval, an Oracle `DD-MON-YY`, an infinity. The caller
 *   must then show the raw text instead, never an empty picker.
 */
export function editorValue(raw, editor) {
  const re = RE_FOR[editor];
  if (!re) return null;
  const m = re.exec(String(raw ?? ''));
  if (!m) return null;
  // No padding anywhere: datetime-local and time both accept HH:MM, and padding
  // to HH:MM:SS would make an untouched value come back one edit "dirtier" than
  // it went in.
  return editor === 'datetime' ? `${m[1]}T${m[3]}` : m[1];
}

/**
 * Write a picker's value back into the stored literal.
 *
 * Only the part the picker owns is replaced. Everything after it — fractional
 * seconds, a time zone offset — is carried through untouched, because an HTML
 * picker has no field for either and dropping them would silently reduce the
 * precision of every row someone edits.
 */
export function applyEditorValue(raw, editor, next) {
  const s = String(raw ?? '');
  const re = RE_FOR[editor];
  const m = re ? re.exec(s) : null;
  if (!m) return String(next ?? '');
  const tail = s.slice(m[0].length);

  if (editor === 'datetime') {
    const parts = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)/.exec(String(next ?? ''));
    if (!parts) return String(next ?? '');
    return `${parts[1]}${m[2]}${parts[2]}${tail}`;   // m[2] keeps the original 'T' or ' '
  }
  return `${next}${tail}`;
}

/** Accepts the plain and the SQL Server braced spelling of a GUID. */
export function isUuid(text) {
  const s = String(text ?? '').trim().replace(/^\{|\}$/g, '');
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

/** Whether a short value is still worth opening in the viewer: JSON, XML, a map shape or a picture. */
export function worthViewing(text) {
  const s = String(text).trim();
  if (/^data:image\//i.test(s)) return true;
  if (s[0] === '{' || s[0] === '[') { try { return typeof JSON.parse(s) === 'object'; } catch { return false; } }
  if (s[0] === '<') return /<\/[\w:.-]+\s*>|\/>/.test(s);
  return !!parseGeometry(s);
}
