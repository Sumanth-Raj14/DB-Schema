// MongoDB query parsing and BSON flattening. The live path is covered by
// scripts/verify-mongo-live.mjs against a real mongod; these lock the pure
// parts, above all that the shorthand parser NEVER evaluates its input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseShorthand, parseMongoQuery, toPlain, fieldsOf } from '../server/drivers/mongoQuery.js';

test('shorthand: db.coll.find(filter)', () => {
  const c = parseShorthand('db.customers.find({"name":"Ada"})');
  assert.equal(c.op, 'find');
  assert.equal(c.collection, 'customers');
  assert.deepEqual(c.filter, { name: 'Ada' });
});

test('shorthand: chained modifiers', () => {
  const c = parseShorthand('db.orders.find({}).limit(5).skip(10).sort({"qty":-1})');
  assert.equal(c.limit, 5);
  assert.equal(c.skip, 10);
  assert.deepEqual(c.sort, { qty: -1 });
});

test('shorthand: a trailing semicolon and whitespace are tolerated', () => {
  const c = parseShorthand('  db.customers.find({}) ;  ');
  assert.equal(c.collection, 'customers');
});

test('shorthand: two arguments split at the top level only', () => {
  // The comma inside the filter must not be mistaken for the argument separator.
  const c = parseShorthand('db.c.find({"a":1,"b":2}, {"a":1})');
  assert.deepEqual(c.filter, { a: 1, b: 2 });
  assert.deepEqual(c.projection, { a: 1 });
});

test('shorthand: a closing paren inside a string does not end the call', () => {
  const c = parseShorthand('db.c.find({"note":"smile :)"})');
  assert.deepEqual(c.filter, { note: 'smile :)' });
});

test('shorthand: aggregate takes a pipeline array', () => {
  const c = parseShorthand('db.orders.aggregate([{"$group":{"_id":null,"n":{"$sum":1}}}])');
  assert.equal(c.op, 'aggregate');
  assert.equal(c.pipeline.length, 1);
});

test('shorthand: non-shorthand input returns null rather than guessing', () => {
  assert.equal(parseShorthand('{"find":"c"}'), null);
  assert.equal(parseShorthand('SELECT 1'), null);
  assert.equal(parseShorthand('db.'), null);
});

test('shorthand does not evaluate its input', () => {
  // If this were eval-based, the expression would run. It must simply fail to
  // parse as JSON instead.
  globalThis.__pwned = false;
  assert.throws(
    () => parseShorthand('db.c.find({"x": (globalThis.__pwned = true)})'),
    /not valid JSON/);
  assert.equal(globalThis.__pwned, false);
  delete globalThis.__pwned;
});

test('command document: {find: "coll"} form', () => {
  const c = parseMongoQuery('{"find":"customers","filter":{"paid":true},"limit":3}');
  assert.equal(c.op, 'find');
  assert.equal(c.collection, 'customers');
  assert.deepEqual(c.filter, { paid: true });
  assert.equal(c.limit, 3);
});

test('command document: write ops are recognised too', () => {
  const c = parseMongoQuery('{"deleteMany":"customers","filter":{}}');
  assert.equal(c.op, 'deleteMany');
  assert.equal(c.collection, 'customers');
});

test('SQL is rejected with an explanation, not a parse error', () => {
  assert.throws(() => parseMongoQuery('SELECT * FROM customers'), (e) => {
    assert.match(e.message, /MongoDB has no SQL/);
    assert.match(e.message, /db\.customers\.find/); // shows the way out
    return true;
  });
});

test('an unknown operation lists the supported ones', () => {
  assert.throws(() => parseMongoQuery('{"frobnicate":"customers"}'), /No known operation/);
});

test('toPlain flattens BSON-ish values the grid cannot render', () => {
  class ObjectId { constructor(v) { this.v = v; } toString() { return this.v; } }
  class Decimal128 { constructor(v) { this.v = v; } toString() { return this.v; } }
  const row = {
    _id: new ObjectId('64b7f0c2a1'),
    price: new Decimal128('19.99'),
    when: new Date('2024-03-01T00:00:00.000Z'),
    tags: ['a', 'b'],
    nested: { deep: new ObjectId('ff') },
    big: 10n,
    nothing: null,
  };
  const out = toPlain(row);
  assert.equal(out._id, '64b7f0c2a1');
  assert.equal(out.price, '19.99');
  assert.equal(out.when, '2024-03-01T00:00:00.000Z');
  assert.deepEqual(out.tags, ['a', 'b']);
  assert.equal(out.nested.deep, 'ff');
  assert.equal(out.big, '10');
  assert.equal(out.nothing, null);
  // Nothing may survive as an object that would render as [object Object].
  assert.ok(!JSON.stringify(out).includes('[object Object]'));
});

test('toPlain stops on a cycle instead of blowing the stack', () => {
  const a = { name: 'a' };
  a.self = a;
  assert.doesNotThrow(() => toPlain(a));
});

test('fieldsOf unions keys across documents that differ', () => {
  // Mongo documents are not uniform; a grid built from row 0 alone loses columns.
  const f = fieldsOf([{ a: 1 }, { a: 1, b: 2 }, { c: 3 }]);
  assert.deepEqual(f, ['a', 'b', 'c']);
});

test('shorthand: findOne, getCollection and names with dots', () => {
  assert.deepEqual(parseShorthand("db.c.findOne({ id: 3 }, { name: 1 })"), { op: 'find', collection: 'c', filter: { id: 3 }, projection: { name: 1 }, limit: 1 });
  for (const q of ['db.getCollection("a.b").find({})', "db['a.b'].find({})", 'db.a.b.find({})']) assert.deepEqual([parseShorthand(q).op, parseShorthand(q).collection], ['find', 'a.b'], q);
});

test('shorthand: a write carries what it writes', async () => {
  const { runMongoCommand } = await import('../server/drivers/mongoQuery.js');
  const seen = [];
  const coll = new Proxy({}, { get: (_, op) => (...args) => { seen.push([op, ...args.filter((x) => x !== undefined)]); return {}; } });
  const go = (q) => runMongoCommand({ collection: () => coll }, parseMongoQuery(q), false);
  await go('db.c.insertOne({ a: 1 })');
  await go('db.c.insertMany([{ a: 1 }, { a: 2 }])');
  await go('db.c.updateOne({ id: 1 }, { $set: { a: 2 } }, { upsert: true })');
  await go('db.c.replaceOne({ id: 1 }, { id: 1, a: 2 })');
  await go('db.c.deleteMany({ id: 1 })');
  await go('db.c.deleteMany({})');
  assert.deepEqual(seen, [
    ['insertOne', { a: 1 }], ['insertMany', [{ a: 1 }, { a: 2 }]], ['updateOne', { id: 1 }, { $set: { a: 2 } }, { upsert: true }],
    ['replaceOne', { id: 1 }, { id: 1, a: 2 }], ['deleteMany', { id: 1 }], ['deleteMany', {}],
  ]);
  // Never an empty document, and never every document without saying so.
  for (const q of ['db.c.insertOne()', 'db.c.deleteMany()', 'db.c.replaceOne({ id: 1 })', 'db.c.updateMany({ id: 1 })', '{"deleteMany": "c"}', '{"insertOne": "c"}']) await assert.rejects(go(q), /needs a/, q);
  assert.equal(seen.length, 6);
});
