/**
 * Readers for databases that have no CREATE TABLE: JSON documents, an
 * Elasticsearch mapping, InfluxDB line protocol.
 * Each: (text) -> { measurements, rows }. Text that is not JSON throws, with
 * the reason; the window shows it.
 */
import { inferMongoSchema } from '../../../server/introspectMongo.js';
import { esColumns } from '../../../server/esColumns.js';
import { buildRelationalSchema } from '../relationalModel.js';
import { flattenRelational, registerType } from './importModel.js';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const listOf = (v, ok = () => true) => Array.isArray(v) && v.length > 0 && v.every((x) => isObject(x) && ok(x));

/** One JSON value, or one value on each line. */
function readJson(text) {
  const src = String(text ?? '').replace(/^\uFEFF/, '').trim();
  try { return [JSON.parse(src)]; } catch (whole) {
    const lines = src.split('\n').map((l) => l.trim()).filter(Boolean);
    try { JSON.parse(lines[0]); } catch { throw whole; }
    return lines.map((l, i) => {
      try { return JSON.parse(l); } catch (err) { throw new Error(`line ${i + 1}: ${err.message}`, { cause: err }); }
    });
  }
}

/* ── JSON documents ─────────────────────────────────────────── */

// How MongoDB and Firestore write a value with its type, and how DynamoDB does.
const TYPED = {
  $oid: 'objectid', $date: 'date', $numberInt: 'int', $numberLong: 'long', $numberDouble: 'double', $numberDecimal: 'decimal128', $binary: 'binary', $uuid: 'uuid', $timestamp: 'timestamp',
  stringValue: 'string', integerValue: 'long', doubleValue: 'double', booleanValue: 'boolean', timestampValue: 'date', nullValue: 'null', mapValue: 'object', arrayValue: 'array', referenceValue: 'reference', geoPointValue: 'geopoint', bytesValue: 'binary',
};
const DYNAMO = { S: 'string', N: 'decimal', B: 'binary', BOOL: 'boolean', NULL: 'null', M: 'object', L: 'array', SS: 'array', NS: 'array', BS: 'array' };

const typeIn = (types, v) => {
  const keys = isObject(v) ? Object.keys(v) : [];
  return keys.length === 1 && Object.hasOwn(types, keys[0]) ? types[keys[0]] : null;
};
const isDynamo = (doc) => Object.keys(doc).length > 0 && Object.values(doc).every((v) => typeIn(DYNAMO, v));

/** The document with each typed value in the form that inferMongoSchema knows. */
function plainDocument(doc) {
  const types = isDynamo(doc) ? DYNAMO : TYPED;
  return Object.fromEntries(Object.entries(doc).map(([key, v]) => {
    const type = typeIn(types, v);
    return [key, type === 'null' ? null : type ? { _bsontype: type } : v];
  }));
}

const firestore = (d) => {
  const path = String(d.name || '').split('/');
  return [path.at(-2), [{ _id: path.at(-1), ...d.fields }]];
};

/** [collection, documents] pairs: what a database's own answer or export wraps around them. */
function collections(v, name, whole) {
  if (listOf(v.Items, isDynamo)) return [[name, v.Items]];
  if (isObject(v.Item) && isDynamo(v.Item)) return [[name, [v.Item]]];
  if (listOf(v.rows, (r) => isObject(r.doc))) return [[name, v.rows.map((r) => r.doc)]];
  if (listOf(v.docs) && !('_id' in v)) return [[name, v.docs]];
  if (listOf(v.hits?.hits, (h) => isObject(h._source))) return v.hits.hits.map((h) => [h._index, [{ _id: h._id, ...h._source }]]);
  if (listOf(v.documents, (d) => isObject(d.fields))) return v.documents.map(firestore);
  if (isObject(v.fields) && /\/documents\//.test(v.name)) return [firestore(v)];
  // { "users": […], "orders": […] }: a whole database in one file.
  if (whole && Object.keys(v).length && Object.values(v).every((x) => listOf(x))) return Object.entries(v);
  return [[name, [v]]];
}

export function fromDocuments(text, name) {
  const values = readJson(text);
  const whole = values.length === 1 && !Array.isArray(values[0]);
  const byName = new Map();
  for (const v of values.flat().filter(isObject)) {
    for (const [collection, docs] of collections(v, name || 'documents', whole)) {
      const key = collection || name || 'documents';
      if (!byName.has(key)) byName.set(key, []);
      for (const doc of docs) byName.get(key).push(plainDocument(doc));
    }
  }
  return flattenRelational(buildRelationalSchema(inferMongoSchema([...byName].map(([n, samples]) => ({ name: n, samples })))));
}

/* ── Elasticsearch / OpenSearch mapping ─────────────────────── */

export function fromElasticMapping(text, name) {
  // As the server answers it, or as Dev Tools sends it: PUT /logs { … }
  const [, path = '', body] = /^\s*(?:(?:PUT|POST)\s+(\S+))?([\s\S]*)$/i.exec(String(text ?? ''));
  const doc = readJson(body)[0];
  const index = path.replace(/^https?:\/\/[^/]+/, '').split(/[/?]/).find((p) => p && !p.startsWith('_'));
  // Before version 7 the fields are one level down, under a type name.
  const fieldsOf = (m) => m?.properties ?? Object.values(m || {}).find((x) => x?.properties)?.properties;
  const one = doc?.properties ?? fieldsOf((doc?.template ?? doc)?.mappings);
  const found = one
    ? [[index || name || 'documents', one]]
    : Object.entries(doc || {}).map(([n, d]) => [n, fieldsOf(d?.mappings)]).filter(([n, fields]) => fields && !n.startsWith('.'));
  return flattenRelational(buildRelationalSchema({
    engine: 'elasticsearch', defaultSchema: 'indices',
    tables: found.map(([n, fields]) => ({
      name: n,
      columns: [
        { name: '_id', rawType: 'keyword', nullable: false, isPk: true },
        ...esColumns(fields).map((c) => ({ ...c, rawType: c.rawType.replace(/ text$/, '') })),
      ],
    })),
  }));
}

/* ── InfluxDB line protocol ─────────────────────────────────── */

const bare = (s) => s.replace(/\\([,= \\])/g, '$1');
const fieldType = (v) => {
  if (v[0] === '"') return 'string';
  if (/^-?\d+i$/.test(v)) return 'integer';
  if (/^\d+u$/.test(v)) return 'unsigned';
  return /^(t|f|true|false)$/i.test(v) ? 'boolean' : 'float';
};

/**
 * name,tag=a field=1i,other="text" 1700000000000000000
 * ponytail: a string value with a line break in it ends at the break; the rest is skipped.
 */
export function fromLineProtocol(text) {
  const measurements = [];
  const rows = [];
  const seen = new Set();
  const add = (sub, key, srcType, more) => {
    const at = JSON.stringify([sub, key]);
    if (seen.has(at)) return;
    seen.add(at);
    rows.push({ sub, key, srcType, ...registerType(srcType), ...more });
  };
  for (const line of String(text ?? '').split('\n')) {
    const m = /^((?:\\.|[^\s\\])+)[ \t]+(.+)$/.exec(line.trim());
    if (!m || line.trim().startsWith('#')) continue;
    const fields = [...m[2].matchAll(/((?:\\.|[^=,\s\\])+)=("(?:\\.|[^"\\])*"|[^,\s]+)/g)];
    if (!fields.length) continue;
    const [name, ...tags] = m[1].match(/(?:\\.|[^,\\])+/g).map((part) => part.match(/(?:\\.|[^=\\])+/g).map(bare)[0]);
    if (!seen.has(name)) { seen.add(name); measurements.push({ id: name, objType: 'table' }); add(name, 'time', 'timestamptz', { nn: true }); }
    for (const tag of tags) add(name, tag, 'tag', { tag: true });
    for (const [, key, value] of fields) add(name, bare(key), fieldType(value));
  }
  return { measurements, rows };
}
