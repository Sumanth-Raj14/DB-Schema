/**
 * verify-mongo-depth.mjs — the Mongo depth features against a real mongod.
 *
 * The command documents are unit-tested. What only a real server can show:
 *
 *   - a $jsonSchema validator actually REJECTS a bad document and ACCEPTS a
 *     good one. A validator the server quietly ignores is worthless, and the
 *     only way to know is to try to break it.
 *   - a nested $set changes one field deep in a document and leaves the rest
 *     alone — including inside an array.
 *   - an aggregation pipeline runs and returns what it should.
 *
 * mongodb-memory-server starts a private mongod on an ephemeral port; nothing
 * external is touched.
 */
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';

let failures = 0;
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

let mongod = null;
let client = null;

async function main() {
  const {
    buildUpdate, buildUpdates, buildJsonSchema, collModValidator, buildPipeline, getPath,
  } = await import('../server/mongoTools.js');

  mongod = await MongoMemoryServer.create();
  client = new MongoClient(mongod.getUri());
  await client.connect();
  const db = client.db('depth');
  ok('a private mongod is up');

  // ── $jsonSchema: the server enforces the shape we built ──────────────────
  await db.createCollection('users');
  const validator = buildJsonSchema([
    { name: 'email', type: 'string', required: true, pattern: '^[^@]+@[^@]+$' },
    { name: 'age', type: 'int', min: 0, max: 150 },
    { name: 'role', type: 'string', enum: ['admin', 'user'] },
  ]);
  await db.command(collModValidator('users', validator));
  ok('a $jsonSchema validator was applied via collMod');

  const users = db.collection('users');
  // A valid document is accepted.
  const good = await users.insertOne({ email: 'ada@example.com', age: 36, role: 'admin' }).then(() => true).catch(() => false);
  good ? ok('a document matching the schema was accepted') : bad('the validator rejected a valid document');

  // Each rule actually bites.
  const rejects = async (doc, why) => {
    const rejected = await users.insertOne(doc).then(() => false).catch(() => true);
    rejected ? ok(`rejected: ${why}`) : bad(`the validator did NOT reject: ${why}`);
  };
  await rejects({ age: 20, role: 'user' }, 'a document missing the required email');
  await rejects({ email: 'not-an-email', role: 'user' }, 'an email failing the pattern');
  await rejects({ email: 'x@y.z', age: 999 }, 'an age past the maximum');
  await rejects({ email: 'x@y.z', role: 'wizard' }, 'a role outside the enum');
  await rejects({ email: 'x@y.z', age: 'old' }, 'a wrong BSON type for age');

  const count = await users.countDocuments();
  count === 1 ? ok('only the one valid document is in the collection') : bad('bad documents leaked in', String(count));

  // ── nested $set: change one field deep, inside an array ──────────────────
  const orders = db.collection('orders');
  await orders.insertOne({
    _id: 1,
    customer: { name: 'Ada', address: { city: 'London', zip: 'EC1' } },
    items: [{ sku: 'A', qty: 1 }, { sku: 'B', qty: 2 }],
  });

  const u1 = buildUpdate('customer.address.city', 'Leeds');
  await orders.updateOne({ _id: 1 }, u1.update);
  const doc1 = await orders.findOne({ _id: 1 });
  getPath(doc1, 'customer.address.city') === 'Leeds' && getPath(doc1, 'customer.address.zip') === 'EC1'
    ? ok('a deep $set changed the one field and left its siblings alone')
    : bad('nested set', JSON.stringify(doc1.customer));
  doc1.customer.name === 'Ada' ? ok('and the rest of the document is untouched') : bad('collateral change');

  // Edit inside an array by index.
  await orders.updateOne({ _id: 1 }, buildUpdate('items.1.qty', 99).update);
  const doc2 = await orders.findOne({ _id: 1 });
  doc2.items[1].qty === 99 && doc2.items[0].qty === 1
    ? ok('a $set into an array element changed only that element')
    : bad('array set', JSON.stringify(doc2.items));

  // $unset removes the field rather than nulling it.
  await orders.updateOne({ _id: 1 }, buildUpdate('customer.address.zip').update);
  const doc3 = await orders.findOne({ _id: 1 });
  !('zip' in doc3.customer.address)
    ? ok('$unset removed the field entirely (not present, not null)')
    : bad('unset left the field', JSON.stringify(doc3.customer.address));

  // Several edits in one update.
  await orders.updateOne({ _id: 1 }, buildUpdates([
    { path: 'customer.name', value: 'Grace' },
    { path: 'shipped', value: true },
    { path: 'items.0.sku', value: 'A2' },
  ]));
  const doc4 = await orders.findOne({ _id: 1 });
  doc4.customer.name === 'Grace' && doc4.shipped === true && doc4.items[0].sku === 'A2'
    ? ok('a combined multi-field update applied every change')
    : bad('combined update', JSON.stringify(doc4));

  // ── aggregation pipeline ──────────────────────────────────────────────────
  const sales = db.collection('sales');
  await sales.insertMany([
    { region: 'EU', country: 'UK', amount: 100 },
    { region: 'EU', country: 'FR', amount: 80 },
    { region: 'EU', country: 'UK', amount: 50 },
    { region: 'NA', country: 'US', amount: 200 },
  ]);
  const pipeline = buildPipeline([
    { op: '$match', spec: { region: 'EU' } },
    { op: '$group', spec: { _id: '$country', total: { $sum: '$amount' } } },
    { op: '$sort', spec: { total: -1 } },
  ]);
  const agg = await sales.aggregate(pipeline).toArray();
  agg.length === 2 && agg[0]._id === 'UK' && agg[0].total === 150 && agg[1]._id === 'FR'
    ? ok('the built pipeline ran: EU grouped by country, UK=150 first')
    : bad('aggregation', JSON.stringify(agg));

  // A pipeline the builder would reject never reaches the server.
  let threw = false;
  try { buildPipeline([{ op: '$destroy', spec: {} }]); } catch { threw = true; }
  threw ? ok('a bogus stage is refused before it can run') : bad('bogus stage not refused');
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (client) await client.close(); } catch { /* already closed */ }
    try { if (mongod) await mongod.stop(); } catch { /* already down */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nMongoDB depth verified: the validator really enforces, nested edits reach one field, and pipelines run.');
    process.exit(failures ? 1 : 0);
  });
