// Pages of a Mongo collection come in _id order when nothing else is asked for. Starts a server of its own,
// so it is not part of `npm test`: node --test test/mongoBrowseOrder.live.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient } from 'mongodb';
import { browseTable } from '../server/drivers.js';

test('unsorted pages of a collection are cut from one fixed order', async () => {
  const server = await MongoMemoryServer.create();
  try {
    const client = await MongoClient.connect(server.getUri());
    await client.db('d').collection('c').insertMany([5, 3, 1, 4, 2].map((_id) => ({ _id })));
    await client.close();
    const conn = { type: 'mongodb', host: '127.0.0.1', port: Number(new URL(server.getUri()).port), database: 'd' };
    const page = async (offset) => { const r = await browseTable(conn, { table: 'c', filters: [], terms: [], limit: 2, offset }); assert.ok(r.success, r.error); return r.rows.map((x) => x._id); };
    assert.deepEqual([...await page(0), ...await page(2), ...await page(4)], [1, 2, 3, 4, 5]);
  } finally { await server.stop(); }
});
