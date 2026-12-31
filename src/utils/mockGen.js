/**
 * mockGen.js - realistic per-column value generators for test data.
 *
 * Moved out of MockDataModal so the single-table generator and the
 * whole-schema seeder (SchemaSeedPanel) draw values from ONE implementation
 * rather than two that drift. Pure: no React, no DOM.
 */
import { compilePattern } from './regexGen.js';
import { LOCALES } from './mockLocales.js';

const NULL_PCT = 0.08;          // small null rate applied only to Auto on nullable columns

// ── Wordlists (dependency-free) ───────────────────────────────────────────────
const FIRST = ['James', 'Mary', 'John', 'Patricia', 'Robert', 'Jennifer', 'Michael', 'Linda', 'William', 'Elizabeth', 'David', 'Barbara', 'Richard', 'Susan', 'Joseph', 'Jessica', 'Thomas', 'Sarah', 'Charles', 'Karen', 'Daniel', 'Nancy', 'Matthew', 'Lisa', 'Anthony', 'Betty', 'Mark', 'Sandra', 'Emma', 'Olivia', 'Noah', 'Liam', 'Ava', 'Sophia', 'Lucas', 'Mia'];
const LAST = ['Smith', 'Johnson', 'Williams', 'Brown', 'Jones', 'Garcia', 'Miller', 'Davis', 'Rodriguez', 'Martinez', 'Hernandez', 'Lopez', 'Gonzalez', 'Wilson', 'Anderson', 'Thomas', 'Taylor', 'Moore', 'Jackson', 'Martin', 'Lee', 'Perez', 'Thompson', 'White', 'Harris', 'Clark', 'Lewis', 'Walker', 'Hall', 'Young', 'King', 'Wright', 'Scott', 'Green', 'Baker', 'Adams'];
const COMPANY_A = ['Acme', 'Globex', 'Initech', 'Umbrella', 'Soylent', 'Stark', 'Wayne', 'Wonka', 'Hooli', 'Vandelay', 'Cyberdyne', 'Tyrell', 'Aperture', 'Oscorp', 'Nakatomi', 'Northwind', 'Contoso', 'Fabrikam'];
const COMPANY_B = ['Corp', 'Inc', 'LLC', 'Industries', 'Group', 'Systems', 'Labs', 'Technologies', 'Holdings', 'Partners', 'Solutions'];
const WORDS = ['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'consectetur', 'adipiscing', 'elit', 'sed', 'do', 'eiusmod', 'tempor', 'incididunt', 'ut', 'labore', 'et', 'dolore', 'magna', 'aliqua', 'enim', 'ad', 'minim', 'veniam', 'quis', 'nostrud', 'exercitation', 'ullamco', 'laboris', 'nisi', 'aliquip', 'ex', 'ea', 'commodo'];
const CITIES = ['London', 'Paris', 'Tokyo', 'New York', 'Berlin', 'Madrid', 'Rome', 'Toronto', 'Sydney', 'Mumbai', 'Dubai', 'Singapore', 'Chicago', 'Lisbon', 'Vienna', 'Oslo', 'Cairo', 'Seoul', 'Austin', 'Denver'];
const COUNTRIES = ['United States', 'Canada', 'United Kingdom', 'Germany', 'France', 'Spain', 'Italy', 'Japan', 'Australia', 'India', 'Brazil', 'Mexico', 'Netherlands', 'Sweden', 'Norway', 'Portugal', 'Ireland', 'Singapore', 'Kenya', 'Chile'];
const EMAIL_DOMAINS = ['example.com', 'mail.com', 'test.org', 'demo.net', 'inbox.io'];

const ENGLISH = { first: FIRST, last: LAST, city: CITIES };

// ── Small helpers ─────────────────────────────────────────────────────────────
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
export const num = (v, fallback) => { const n = Number(v); return Number.isFinite(n) ? n : fallback; };
const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fmtDateTime = (d) => `${fmtDate(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

const fullName = ({ first, last, full }) => {
  const f = pick(first), l = pick(last);
  return full ? full(f, l) : `${f} ${l}`;
};
/** A name as it goes into an address: plain Latin letters, or an English one where there are none. */
const mailName = (name, instead) => {
  const plain = (s) => s.toLowerCase().normalize('NFD').replace(/ß/g, 'ss').replace(/ł/g, 'l').replace(/[^a-z]/g, '');
  return plain(name) || plain(pick(instead));
};

function uuidv4() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function randDate(fromStr, toStr) {
  const from = new Date(fromStr).getTime();
  const to = new Date(toStr).getTime();
  const a = Number.isFinite(from) ? from : Date.now() - 31536000000;
  const b = Number.isFinite(to) ? to : Date.now();
  const lo = Math.min(a, b), hi = Math.max(a, b);
  return new Date(lo + Math.random() * (hi - lo));
}

// Default date range: last 365 days.
const DEF_TO = fmtDate(new Date());
const DEF_FROM = fmtDate(new Date(Date.now() - 31536000000));

// ── Generator registry ────────────────────────────────────────────────────────
// Each entry: { label, params?: [{ key, kind, label, def, wide? }], fn(i, params, col, people) },
// where `people` holds the names and cities of the chosen language; `people: true` marks who uses it.
// `auto` and `skip` are special-cased and carry no fn.
export const GENERATORS = {
  auto: { label: 'Auto (by type)' },
  skip: { label: 'Skip (DB default / auto-inc)' },
  sequence: { label: 'Sequence', params: [{ key: 'start', kind: 'number', label: 'start', def: 1 }], fn: (i, p) => num(p.start, 1) + i },
  integer: { label: 'Integer', params: [{ key: 'min', kind: 'number', label: 'min', def: 1 }, { key: 'max', kind: 'number', label: 'max', def: 100000 }], fn: (i, p) => randInt(num(p.min, 1), num(p.max, 100000)) },
  decimal: { label: 'Decimal', params: [{ key: 'min', kind: 'number', label: 'min', def: 0 }, { key: 'max', kind: 'number', label: 'max', def: 1000 }, { key: 'precision', kind: 'number', label: 'prec', def: 2 }], fn: (i, p) => { const min = num(p.min, 0), max = num(p.max, 1000), prec = Math.max(0, Math.min(10, num(p.precision, 2))); return (min + Math.random() * (max - min)).toFixed(prec); } },
  boolean: { label: 'Boolean', fn: () => Math.random() < 0.5 },
  uuid: { label: 'UUID v4', fn: () => uuidv4() },
  fullname: { label: 'Full name', people: true, fn: (i, p, col, people) => fullName(people) },
  firstname: { label: 'First name', people: true, fn: (i, p, col, people) => pick(people.first) },
  lastname: { label: 'Last name', people: true, fn: (i, p, col, people) => pick(people.last) },
  email: { label: 'Email', people: true, fn: (i, p, col, people) => `${mailName(pick(people.first), FIRST)}.${mailName(pick(people.last), LAST)}${randInt(1, 999)}@${pick(EMAIL_DOMAINS)}` },
  company: { label: 'Company', fn: () => `${pick(COMPANY_A)} ${pick(COMPANY_B)}` },
  words: { label: 'Word(s) / Lorem', params: [{ key: 'count', kind: 'number', label: '#', def: 3 }], fn: (i, p) => { const n = Math.max(1, num(p.count, 3)); return Array.from({ length: n }, () => pick(WORDS)).join(' '); } },
  sentence: { label: 'Sentence', fn: () => { const s = Array.from({ length: randInt(6, 12) }, () => pick(WORDS)).join(' '); return s.charAt(0).toUpperCase() + s.slice(1) + '.'; } },
  city: { label: 'City', people: true, fn: (i, p, col, people) => pick(people.city) },
  country: { label: 'Country', fn: () => pick(COUNTRIES) },
  date: { label: 'Date', params: [{ key: 'from', kind: 'date', label: 'from', def: DEF_FROM }, { key: 'to', kind: 'date', label: 'to', def: DEF_TO }], fn: (i, p) => fmtDate(randDate(p.from, p.to)) },
  datetime: { label: 'Datetime', params: [{ key: 'from', kind: 'date', label: 'from', def: DEF_FROM }, { key: 'to', kind: 'date', label: 'to', def: DEF_TO }], fn: (i, p) => fmtDateTime(randDate(p.from, p.to)) },
  list: { label: 'Pick from list', params: [{ key: 'items', kind: 'text', label: 'a, b, c', def: '', wide: true }], fn: (i, p) => { const arr = String(p.items || '').split(',').map((s) => s.trim()).filter(Boolean); return arr.length ? pick(arr) : null; } },
  constant: { label: 'Constant', params: [{ key: 'value', kind: 'text', label: 'value', def: '', wide: true }], fn: (i, p) => (p.value === undefined ? '' : p.value) },
  // A value shaped like a regex — a SKU, an order reference, a postcode. The
  // compiled form is kept on the params, so a 100k-row run parses the text once,
  // and with the text it came from: an edited params object is a copy, cache and
  // all. A pattern that cannot be used throws, for the caller to show.
  pattern: {
    label: 'Pattern (regex)',
    params: [{ key: 'regex', kind: 'text', label: 'e.g. [A-Z]{3}-[0-9]{4}', def: '', wide: true }],
    fn: (i, p) => {
      const src = String(p.regex || '');
      if (p.__compiled?.src !== src) p.__compiled = { src, ...compilePattern(src) };
      return p.__compiled.generate();
    },
  },
  null: { label: 'Null', fn: () => null },
};

// Order shown in the <select>.
export const GEN_ORDER = ['auto', 'skip', 'sequence', 'integer', 'decimal', 'boolean', 'uuid', 'fullname', 'firstname', 'lastname', 'email', 'company', 'words', 'sentence', 'city', 'country', 'date', 'datetime', 'list', 'pattern', 'constant', 'null'];

/** Coarse type family from a raw column type string. */
function typeKind(type) {
  const t = String(type || '').toLowerCase().replace(/\(\s*'.*/s, '');   // not the labels of an enum('…')
  if (/uuid/.test(t)) return 'uuid';
  if (/bool/.test(t)) return 'bool';
  if (/serial/.test(t)) return 'serial';
  if (/(bigint|smallint|integer|\bint\b|int2|int4|int8|tinyint|mediumint)/.test(t)) return 'int';
  if (/(numeric|decimal|float|double|real|money)/.test(t)) return 'decimal';
  if (/(timestamp|datetime)/.test(t)) return 'datetime';
  if (/date/.test(t)) return 'date';
  return 'text';
}

/** What Auto resolves to for a column, as { id, params }. */
function autoGen(col) {
  const k = typeKind(col.type);
  if (k === 'uuid') return { id: 'uuid', params: {} };
  if (k === 'bool') return { id: 'boolean', params: {} };
  if (k === 'serial' || k === 'int') {
    return col.isPk
      ? { id: 'sequence', params: { start: 1 } }
      : { id: 'integer', params: { min: 1, max: 100000 } };
  }
  if (k === 'decimal') return { id: 'decimal', params: { min: 0, max: 1000, precision: 2 } };
  if (k === 'datetime') return { id: 'datetime', params: { from: DEF_FROM, to: DEF_TO } };
  if (k === 'date') return { id: 'date', params: { from: DEF_FROM, to: DEF_TO } };
  return { id: 'words', params: { count: 3 } };
}

/** Default param object for a generator id (from its param defs). */
export function defaultParams(genId) {
  const defs = GENERATORS[genId]?.params;
  if (!defs) return {};
  const out = {};
  for (const d of defs) out[d.key] = d.def;
  return out;
}

/** Default generator selection for a column. */
export function defaultGen(col) {
  // PK integer with auto-increment inserts itself → skip so the DB assigns it.
  if (col.isAutoIncrement && col.isPk) return 'skip';
  const k = typeKind(col.type);
  if (col.isAutoIncrement && (k === 'serial' || k === 'int')) return 'skip';
  return 'auto';
}

/** Generate one cell value for a column given its config and row index. */
export function genCell(col, i, cfg, locale) {
  let genId = cfg.gen;
  let params = cfg.params;
  if (genId === 'auto') {
    if (col.nullable && Math.random() < NULL_PCT) return null;
    const a = autoGen(col);
    genId = a.id;
    params = a.params;
  }
  if (genId === 'null') return null;
  const g = GENERATORS[genId];
  return g && g.fn ? g.fn(i, params || {}, col, LOCALES[locale] || ENGLISH) : null;
}

const BATCH_ROWS = 1000;
// JSON characters per request. A character is at most 3 bytes on the wire, so this stays under 10 MB.
const BATCH_CHARS = 2_000_000;

/** `count` rows from rowAt(index), one request's worth at a time: one request has a size limit (10 MB). */
export function* rowBatches(count, rowAt) {
  for (let from = 0; from < count;) {
    const rows = [];
    for (let size = 0; from < count && rows.length < BATCH_ROWS && size < BATCH_CHARS; from++) {
      const row = rowAt(from);
      rows.push(row);
      size += JSON.stringify(row).length;
    }
    yield rows;
  }
}
