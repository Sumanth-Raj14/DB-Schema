/**
 * fromMwb.js — import a MySQL Workbench model (.mwb).
 *
 * An .mwb is a ZIP whose main entry is `document.mwb.xml`: a GRT serialization
 * where every object is a `<value type="object" struct-name="db.mysql.Table">`
 * and every reference between objects is a `<link>` carrying an object id.
 *
 * Neither half is written here. xlsxRead.js already reads a ZIP with
 * `DecompressionStream('deflate-raw')` — .xlsx is the same container — and
 * xmlParse.js already reads XML in both Node and the browser. Reusing them is
 * also what makes this testable under node:test, where DOMParser does not
 * exist. Their error messages name .xlsx, so they are re-worded on the way out;
 * a user importing a .mwb must not be told their .xlsx is broken.
 *
 * Views, routines and the diagram layout are ignored on purpose: this app's
 * model is tables + relationships, and a view's MySQL-specific SQL text would
 * not survive the trip into a generic schema anyway.
 */
import { readZipEntries, readZipEntry } from '../xlsxRead.js';
import { parseXml } from '../xmlParse.js';
import { buildRelationalSchema, allTables, computeRelationships } from '../relationalModel.js';

const MAIN_ENTRY = 'document.mwb.xml';

/* ── the container ─────────────────────────────────────────────────────── */

function toArrayBuffer(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes;
  // A typed array can be a view into a much larger buffer — Node pools Buffer
  // allocations — so slice to this view's own range instead of handing the
  // whole pool to the ZIP reader, which would read another file's bytes.
  if (ArrayBuffer.isView(bytes)) {
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  return null;
}

/**
 * Unzip an .mwb and return its main XML part.
 * @param {ArrayBuffer|Uint8Array} bytes
 * @returns {Promise<{ xml: string }>}
 */
export async function readMwb(bytes) {
  const buf = toArrayBuffer(bytes);
  // 22 bytes is the smallest possible ZIP (an empty one's end record).
  if (!buf || buf.byteLength < 22) {
    throw new Error('Not a readable .mwb: the file is empty or truncated.');
  }

  let entries;
  try {
    entries = readZipEntries(buf);
  } catch {
    throw new Error('Not a readable .mwb: no ZIP directory found — the file is truncated, or is not a Workbench model.');
  }

  // Workbench writes the entry at the archive root, but tolerate a wrapping
  // folder rather than refusing a file that is otherwise perfectly readable.
  const entry = entries.find((e) => e.name === MAIN_ENTRY)
    || entries.find((e) => e.name.endsWith(`/${MAIN_ENTRY}`));
  if (!entry) {
    const listed = entries.slice(0, 5).map((e) => e.name).join(', ') || 'none';
    throw new Error(`Not a readable .mwb: the archive has no ${MAIN_ENTRY} (entries: ${listed}).`);
  }

  let xml;
  try {
    xml = await readZipEntry(buf, entry);
  } catch {
    throw new Error(`Not a readable .mwb: ${MAIN_ENTRY} could not be decompressed — the archive is corrupt.`);
  }
  return { xml };
}

/* ── the GRT document ──────────────────────────────────────────────────── */

const isStruct = (node, suffix) =>
  node.name === 'value'
  && node.attrs.type === 'object'
  && String(node.attrs['struct-name'] || '').endsWith(suffix);

/** Every descendant object of a given GRT struct type, in document order. */
function structs(node, suffix, out = []) {
  for (const child of node.children) {
    if (isStruct(child, suffix)) out.push(child);
    structs(child, suffix, out);
  }
  return out;
}

/** A named member of an object: `<value key="name">…</value>`. */
const member = (node, key) => node.children.find((c) => c.attrs.key === key);
const str = (node, key) => member(node, key)?.text.trim() ?? '';
/** The elements of a `<value type="list" key="…">`. */
const items = (node, key) => member(node, key)?.children ?? [];
/** `<link key="…">objectId</link>` → the referenced id. */
const linkId = (node, key) => {
  const l = node.children.find((c) => c.name === 'link' && c.attrs.key === key);
  return l ? l.text.trim() : '';
};
/** Workbench writes -1 for "unset"; anything unparseable is equally unset. */
const num = (text) => {
  const v = parseInt(text, 10);
  return Number.isFinite(v) ? v : -1;
};

function columnOf(node) {
  // GRT names datatypes by a dotted GUID: com.mysql.rdbms.mysql.datatype.varchar
  const base = (linkId(node, 'simpleType').split('.').pop() || '').toUpperCase() || 'UNKNOWN';
  // Workbench keeps the literal parameter text ("(45)", "('on','off')"); prefer
  // it, because it is the only place an ENUM's members survive.
  const params = str(node, 'datatypeExplicitParams');
  const len = num(str(node, 'length'));
  const prec = num(str(node, 'precision'));
  const scale = num(str(node, 'scale'));

  let type = base;
  if (params) type = base + params;
  else if (len > 0) type = `${base}(${len})`;
  else if (prec > 0) type = scale > 0 ? `${base}(${prec},${scale})` : `${base}(${prec})`;

  return {
    name: str(node, 'name'),
    type,
    rawType: base,
    nullable: str(node, 'isNotNull') !== '1',
    default: str(node, 'defaultValueIsNull') === '1' ? null : (str(node, 'defaultValue') || null),
    isAutoIncrement: str(node, 'autoIncrement') === '1',
    comment: str(node, 'comment') || null,
    maxLength: len > 0 ? len : null,
    precision: prec > 0 ? prec : null,
    scale: scale >= 0 ? scale : null,
  };
}

/**
 * Foreign keys, with every id reference resolved to a real name.
 * A key whose target id is missing from the document would render as an edge to
 * nowhere, so it is dropped and reported — a dangling reference is worse than
 * no reference, because the diagram then lies instead of being incomplete.
 */
function foreignKeysOf(node, byId, tableName, warnings) {
  const out = [];
  for (const fk of structs(node, '.ForeignKey')) {
    const name = str(fk, 'name') || null;
    const columns = items(fk, 'columns').map((l) => byId.columns.get(l.text.trim()));
    const refColumns = items(fk, 'referencedColumns').map((l) => byId.columns.get(l.text.trim()));
    const refTable = byId.tables.get(linkId(fk, 'referencedTable'));

    if (!refTable || !columns.length || columns.some((c) => !c) || refColumns.some((c) => !c)) {
      warnings.push(`Dropped foreign key ${name || '(unnamed)'} on ${tableName}: it references an id that is not in the model.`);
      continue;
    }
    out.push({
      name,
      columns,
      refTable,
      refColumns,
      onDelete: str(fk, 'deleteRule') || null,
      onUpdate: str(fk, 'updateRule') || null,
    });
  }
  return out;
}

function tableOf(node, schemaName, byId, warnings) {
  const name = str(node, 'name');
  const indices = structs(node, '.Index');
  // An index names its columns by id too, through an IndexColumn hop.
  const idxColumns = (ix) => structs(ix, '.IndexColumn')
    .map((ic) => byId.columns.get(linkId(ic, 'referencedColumn')))
    .filter(Boolean);
  const typeOf = (ix) => str(ix, 'indexType').toUpperCase();
  const primary = indices.find((ix) => typeOf(ix) === 'PRIMARY');
  const primaryKey = primary ? idxColumns(primary) : [];
  const uniques = indices.filter((ix) => typeOf(ix) === 'UNIQUE')
    .map((ix) => ({ name: str(ix, 'name') || null, columns: idxColumns(ix) }));

  // Workbench records key membership only on the indices, but every consumer of
  // this model (the grid, the ER diagram, relationalToModel) reads the per-column
  // flags, so fold the index back onto the columns here.
  const pkCols = new Set(primaryKey);
  const uqCols = new Set(uniques.flatMap((u) => (u.columns.length === 1 ? u.columns : [])));
  const columns = structs(node, '.Column').map(columnOf).filter((c) => c.name);
  columns.forEach((c) => {
    c.isPk = pkCols.has(c.name);
    c.isUnique = uqCols.has(c.name);
  });

  return {
    name,
    schema: schemaName,
    kind: 'table',
    columns,
    primaryKey,
    foreignKeys: foreignKeysOf(node, byId, name, warnings),
    uniques,
    indexes: indices.map((ix) => ({
      name: str(ix, 'name'),
      columns: idxColumns(ix),
      unique: typeOf(ix) === 'PRIMARY' || typeOf(ix) === 'UNIQUE',
      primary: typeOf(ix) === 'PRIMARY',
    })),
    comment: str(node, 'comment') || null,
  };
}

/** document.mwb.xml → a RelationalSchema, with `warnings` for what was dropped. */
function toModel(xml) {
  let root;
  try {
    root = parseXml(xml);
  } catch (err) {
    throw new Error(`Not a readable .mwb: ${MAIN_ENTRY} is not valid XML (${err.message})`);
  }

  // Object ids are unique document-wide, so one flat map per kind resolves every
  // <link> — including a foreign key that points into a different schema.
  const byId = {
    columns: new Map(structs(root, '.Column').map((c) => [c.attrs.id, str(c, 'name')])),
    tables: new Map(structs(root, '.Table').map((t) => [t.attrs.id, str(t, 'name')])),
  };

  const schemaNodes = structs(root, '.Schema');
  // A stripped or hand-made document may hold tables with no schema wrapper;
  // scanning from the root still imports them rather than importing nothing.
  const groups = schemaNodes.length
    ? schemaNodes.map((s) => ({ name: str(s, 'name') || 'mydb', node: s }))
    : [{ name: 'mydb', node: root }];

  const warnings = [];
  const tables = [];
  for (const group of groups) {
    for (const node of structs(group.node, '.Table')) {
      const table = tableOf(node, group.name, byId, warnings);
      if (!table.name) { warnings.push('Skipped a table with no name.'); continue; }
      tables.push(table);
    }
  }

  const model = buildRelationalSchema({
    engine: 'mysql',
    database: tables[0]?.schema || 'mydb',
    tables,
  });
  model.warnings = warnings;
  return model;
}

/**
 * Parse document.mwb.xml into this repo's relational-model shape.
 * @returns {{ tables: object[], relationships: object[], warnings: string[] }}
 */
export function parseMwbXml(xml) {
  const model = toModel(xml);
  return {
    tables: allTables(model),
    relationships: computeRelationships(model),
    warnings: model.warnings,
  };
}

/**
 * .mwb bytes → a RelationalSchema (see relationalModel.js).
 * @param {ArrayBuffer|Uint8Array} bytes
 */
export async function fromMwb(bytes) {
  const { xml } = await readMwb(bytes);
  return toModel(xml);
}

export default fromMwb;
