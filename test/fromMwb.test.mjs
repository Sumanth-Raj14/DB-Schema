// fromMwb — MySQL Workbench .mwb import.
//
// The .mwb under test is BUILT HERE: a handwritten document.mwb.xml packed into
// ZIP bytes by the writer below. Nothing is downloaded, and nothing binary is
// checked in, so the fixture stays readable and the failure cases (a dangling
// foreign key, a truncated archive) can be produced on purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { readMwb, parseMwbXml, fromMwb } from '../src/utils/formats/fromMwb.js';
import { relationalToModel } from '../src/utils/formats/fromRelational.js';

/* ── a minimal ZIP writer (test-side only) ─────────────────────────────── */

const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

/** @param entries [{ name, text, method }] — method 0 stored, 8 deflated. */
function zipBytes(entries) {
  const enc = new TextEncoder();
  const local = [];
  const central = [];
  let offset = 0;

  for (const e of entries) {
    const name = enc.encode(e.name);
    const raw = enc.encode(e.text);
    const body = e.method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;

    // CRC-32 is left at 0: nothing in the read path verifies it, and raw
    // deflate carries no checksum of its own, so computing it would only be
    // ceremony. If the reader ever starts checking, this is what to fill in.
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(8, e.method, true);
    lh.setUint32(18, body.length, true);
    lh.setUint32(22, raw.length, true);
    lh.setUint16(26, name.length, true);
    local.push(new Uint8Array(lh.buffer), name, body);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(10, e.method, true);
    cd.setUint32(20, body.length, true);
    cd.setUint32(24, raw.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);

    offset += 30 + name.length + body.length;
  }

  const cdBytes = concat(central);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, cdBytes.length, true);
  eocd.setUint32(16, offset, true);

  return concat([...local, cdBytes, new Uint8Array(eocd.buffer)]);
}

/* ── the fixture document ──────────────────────────────────────────────── */

const column = (id, name, type, extra = '') => `
  <value type="object" struct-name="db.mysql.Column" id="${id}">
   <value type="string" key="name">${name}</value>
   <link type="object" struct-name="db.SimpleDatatype" key="simpleType">com.mysql.rdbms.mysql.datatype.${type}</link>
   ${extra}
  </value>`;

/** @param list [{ id, name, type, colId }] — one `indices` list for a table. */
const indices = (list) => `
  <value type="list" content-type="object" content-struct-name="db.mysql.Index" key="indices">
   ${list.map(({ id, name, type, colId }) => `
   <value type="object" struct-name="db.mysql.Index" id="${id}">
    <value type="string" key="name">${name}</value>
    <value type="string" key="indexType">${type}</value>
    <value type="list" content-type="object" content-struct-name="db.mysql.IndexColumn" key="columns">
     <value type="object" struct-name="db.mysql.IndexColumn" id="${id}.c">
      <link type="object" struct-name="db.Column" key="referencedColumn">${colId}</link>
     </value>
    </value>
   </value>`).join('')}
  </value>`;

const pkIndex = (id, colId) => indices([{ id, name: 'PRIMARY', type: 'PRIMARY', colId }]);

/** @param refColId the id the orders FK points at — pass a bogus one to break it. */
const doc = (refColId = 'col.users.id') => `<?xml version="1.0"?>
<data grt_format="2.0">
 <value type="object" struct-name="workbench.Document" id="doc">
  <value type="list" content-type="object" content-struct-name="workbench.physical.Model" key="physicalModels">
   <value type="object" struct-name="workbench.physical.Model" id="model">
    <value type="object" struct-name="db.mysql.Catalog" key="catalog" id="cat">
     <value type="list" content-type="object" content-struct-name="db.mysql.Schema" key="schemata">
      <value type="object" struct-name="db.mysql.Schema" id="sch">
       <value type="string" key="name">plant</value>
       <value type="list" content-type="object" content-struct-name="db.mysql.Table" key="tables">

        <value type="object" struct-name="db.mysql.Table" id="tbl.users">
         <value type="string" key="name">users</value>
         <value type="list" content-type="object" content-struct-name="db.mysql.Column" key="columns">
          ${column('col.users.id', 'id', 'int', '<value type="int" key="isNotNull">1</value><value type="int" key="autoIncrement">1</value>')}
          ${column('col.users.email', 'email', 'varchar', '<value type="int" key="isNotNull">1</value><value type="int" key="length">255</value><value type="string" key="datatypeExplicitParams">(255)</value>')}
          ${column('col.users.role', 'role', 'enum', '<value type="string" key="datatypeExplicitParams">(\'admin\',\'op\')</value>')}
         </value>
         ${indices([
    { id: 'idx.users.pk', name: 'PRIMARY', type: 'PRIMARY', colId: 'col.users.id' },
    { id: 'idx.users.email', name: 'uq_email', type: 'UNIQUE', colId: 'col.users.email' },
  ])}
        </value>

        <value type="object" struct-name="db.mysql.Table" id="tbl.orders">
         <value type="string" key="name">orders</value>
         <value type="list" content-type="object" content-struct-name="db.mysql.Column" key="columns">
          ${column('col.orders.id', 'id', 'int', '<value type="int" key="isNotNull">1</value>')}
          ${column('col.orders.user_id', 'user_id', 'int')}
         </value>
         ${pkIndex('idx.orders.pk', 'col.orders.id')}
         <value type="list" content-type="object" content-struct-name="db.mysql.ForeignKey" key="foreignKeys">
          <value type="object" struct-name="db.mysql.ForeignKey" id="fk.orders.users">
           <value type="string" key="name">fk_orders_users</value>
           <value type="string" key="deleteRule">CASCADE</value>
           <value type="list" content-type="object" content-struct-name="db.Column" key="columns">
            <link type="object" struct-name="db.Column">col.orders.user_id</link>
           </value>
           <value type="list" content-type="object" content-struct-name="db.Column" key="referencedColumns">
            <link type="object" struct-name="db.Column">${refColId}</link>
           </value>
           <link type="object" struct-name="db.mysql.Table" key="referencedTable">tbl.users</link>
          </value>
         </value>
        </value>

       </value>
      </value>
     </value>
    </value>
   </value>
  </value>
 </value>
</data>`;

const mwbFile = (xml = doc(), method = 8) =>
  zipBytes([{ name: 'document.mwb.xml', text: xml, method }]);

/* ── tests ─────────────────────────────────────────────────────────────── */

test('readMwb unzips a deflated document.mwb.xml', async () => {
  const { xml } = await readMwb(mwbFile());
  assert.match(xml, /struct-name="db\.mysql\.Table"/);
});

test('readMwb also handles a stored (uncompressed) entry', async () => {
  const { xml } = await readMwb(mwbFile(doc(), 0));
  assert.match(xml, /<value type="string" key="name">users<\/value>/);
});

test('parseMwbXml reads tables, types, PKs and nullability', () => {
  const { tables } = parseMwbXml(doc());
  assert.deepEqual(tables.map((t) => t.name).sort(), ['orders', 'users']);

  const users = tables.find((t) => t.name === 'users');
  assert.equal(users.schema, 'plant');
  assert.deepEqual(users.primaryKey, ['id']);

  const id = users.columns.find((c) => c.name === 'id');
  assert.equal(id.type, 'INT');
  assert.equal(id.nullable, false);
  assert.equal(id.isAutoIncrement, true);
  // Workbench only records key membership on the indices; the per-column flags
  // are what the grid and the ER diagram actually read.
  assert.equal(id.isPk, true);
  assert.deepEqual(users.uniques, [{ name: 'uq_email', columns: ['email'] }]);
  assert.equal(users.columns.find((c) => c.name === 'email').isUnique, true);

  assert.equal(users.columns.find((c) => c.name === 'email').type, 'VARCHAR(255)');
  // The explicit params are the only place an ENUM's members survive.
  assert.equal(users.columns.find((c) => c.name === 'role').type, "ENUM('admin','op')");
  assert.equal(users.columns.find((c) => c.name === 'role').nullable, true);
});

test('parseMwbXml resolves foreign-key id references into column names', () => {
  const { tables, relationships, warnings } = parseMwbXml(doc());
  const fk = tables.find((t) => t.name === 'orders').foreignKeys[0];
  assert.deepEqual(fk.columns, ['user_id']);
  assert.deepEqual(fk.refColumns, ['id']);
  assert.equal(fk.refTable, 'users');
  assert.equal(fk.onDelete, 'CASCADE');
  assert.deepEqual(warnings, []);

  assert.equal(relationships.length, 1);
  assert.equal(relationships[0].fromTable, 'orders');
  assert.equal(relationships[0].toTable, 'users');
  assert.equal(relationships[0].kind, 'one-to-many');
});

// The failure this feature exists to prevent: an unresolved id must NOT become
// an edge pointing at a column that does not exist.
test('parseMwbXml drops a foreign key with an unresolvable id and says so', () => {
  const { tables, relationships, warnings } = parseMwbXml(doc('col.ghost'));
  assert.deepEqual(tables.find((t) => t.name === 'orders').foreignKeys, []);
  assert.deepEqual(relationships, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /fk_orders_users/);
  assert.match(warnings[0], /orders/);
});

test('parseMwbXml returns nothing (and does not throw) for a document with no tables', () => {
  const { tables, relationships } = parseMwbXml('<?xml version="1.0"?><data grt_format="2.0"></data>');
  assert.deepEqual(tables, []);
  assert.deepEqual(relationships, []);
});

test('fromMwb produces the relational model end to end', async () => {
  const model = await fromMwb(mwbFile());
  assert.equal(model.engine, 'mysql');
  assert.equal(model.database, 'plant');
  assert.equal(model.schemas.length, 1);
  assert.deepEqual(model.schemas[0].tables.map((t) => t.name), ['orders', 'users']);
  assert.deepEqual(model.warnings, []);
});

test('fromMwb accepts a plain ArrayBuffer as well as a view', async () => {
  const bytes = mwbFile();
  const model = await fromMwb(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  assert.equal(model.schemas[0].tables.length, 2);
});

// The Modals import path is fromMwb -> relationalToModel -> mapType(row.sqlType).
// mapType needs a type string to work with; if sqlType came through empty every
// imported column would silently land as u16, which looks like a clean import.
test('the model survives relationalToModel, the adapter the import UI uses', async () => {
  const { measurements, rows } = relationalToModel(await fromMwb(mwbFile()));
  assert.deepEqual(measurements.map((m) => m.id).sort(), ['orders', 'users']);

  const email = rows.find((r) => r.sub === 'users' && r.key === 'email');
  assert.equal(email.sqlType, 'VARCHAR(255)');
  assert.equal(email.nn, true);
  assert.equal(rows.find((r) => r.sub === 'users' && r.key === 'id').pk, true);
  assert.equal(rows.find((r) => r.sub === 'orders' && r.key === 'user_id').fk, 'users(id)');
});

/* ── corrupt input must explain itself ─────────────────────────────────── */

test('a truncated archive reports a clear .mwb error, not a raw RangeError', async () => {
  const full = mwbFile();
  const cut = full.slice(0, Math.floor(full.length / 2)); // the end record is gone
  await assert.rejects(
    () => fromMwb(cut),
    (err) => err instanceof Error && /\.mwb/.test(err.message) && /truncated|not a Workbench model/.test(err.message),
  );
});

test('a file that is not a ZIP at all reports a clear .mwb error', async () => {
  await assert.rejects(
    () => fromMwb(new TextEncoder().encode('this is not a workbench model, it is a note'.repeat(3))),
    /Not a readable \.mwb/,
  );
});

test('an empty file reports a clear .mwb error', async () => {
  await assert.rejects(() => fromMwb(new Uint8Array(0)), /empty or truncated/);
});

test('a ZIP without document.mwb.xml names what it found instead', async () => {
  const bytes = zipBytes([{ name: 'README.txt', text: 'hello', method: 8 }]);
  await assert.rejects(() => fromMwb(bytes), /README\.txt/);
});

test('a corrupt document.mwb.xml reports bad XML rather than a parser internal', async () => {
  await assert.rejects(
    () => fromMwb(mwbFile('<?xml version="1.0"?><data><value type="object"')),
    /is not valid XML/,
  );
});
