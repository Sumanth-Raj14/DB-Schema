// What a drop reaches, asked of real files: foreign keys on every engine, and
// view and trigger text where the engine keeps no dependency catalogue.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import express from 'express';
import { textMentions } from '../server/dependencies.js';

const dir = mkdtempSync(join(tmpdir(), 'drop-impact-'));
process.env.DB_PATH = join(dir, 'app.db');
let http;
let post;

before(async () => {
  const db = new Database(join(dir, 'shop.db'));
  db.exec(`CREATE TABLE customer (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customer(id));
    CREATE TABLE line (id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders(id));
    CREATE TABLE audit (id INTEGER PRIMARY KEY, note TEXT);
    CREATE VIEW names AS SELECT name FROM customer;

    CREATE TRIGGER logged AFTER INSERT ON audit BEGIN UPDATE customer SET name = name; END;`);
  db.close();

  const app = express();
  app.use(express.json());
  app.use('/connections', (await import('../server/routes/connections.js')).default);
  app.use('/admin', (await import('../server/routes/admin.js')).default);
  await new Promise((r) => { http = app.listen(0, '127.0.0.1', r); });
  post = async (path, body) => (await fetch(`http://127.0.0.1:${http.address().port}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json();
});
after(async () => {
  http?.closeAllConnections();
  http?.close();
  (await import('../server/db.js')).getDb().close();
  rmSync(dir, { recursive: true, force: true });
});

test('SQLite: the drop of a table names what points at it and what mentions it', async () => {
  const made = await post('/connections', { name: 'shop', type: 'sqlite', filepath: join(dir, 'shop.db') });
  const connectionId = made.connection?.id ?? made.id;
  const r = await post('/admin/dependencies', { connectionId, name: 'customer' });
  assert.equal(r.success, true, r.error);
  assert.equal(r.partial, true);
  // `line` points at orders, not at customer: dropping customer does not reach it.
  assert.deepEqual(r.referencedBy.map((x) => [x.table, x.columns]), [['orders', ['customer_id']]]);
  assert.deepEqual(r.mentionedBy.sort(), ['logged', 'names']);
});

test('DuckDB: the same answer from a real file', async () => {
  const { DuckDBInstance } = await import('@duckdb/node-api');
  const file = join(dir, 'shop.duckdb');
  const instance = await DuckDBInstance.create(file);
  const c = await instance.connect();
  await c.run('CREATE TABLE customer (id INTEGER PRIMARY KEY, name VARCHAR)');
  await c.run('CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customer(id))');
  await c.run('CREATE VIEW names AS SELECT name FROM customer');
  c.closeSync();
  instance.closeSync();
  const made = await post('/connections', { name: 'duck', type: 'duckdb', filepath: file });
  const r = await post('/admin/dependencies', { connectionId: made.connection?.id ?? made.id, name: 'customer' });
  assert.equal(r.success, true, r.error);
  assert.deepEqual(r.referencedBy.map((x) => [x.table, x.columns]), [['orders', ['customer_id']]]);
  assert.deepEqual(r.mentionedBy, ['names']);
});

test('a name is matched whole, never as part of a longer one', () => {
  const model = { tables: [{ name: 'v', definition: 'SELECT * FROM customer_old' }, { name: 'w', definition: 'SELECT * FROM "Customer"' }] };
  assert.deepEqual(textMentions(model, 'customer'), ['w']);
});
