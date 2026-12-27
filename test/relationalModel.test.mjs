import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { introspectSchema } from '../server/drivers.js';
import { buildRelationalSchema, computeRelationships, schemaStats, allTables } from '../src/utils/relationalModel.js';

const require = createRequire(import.meta.url);

let dir, dbPath;

before(() => {
  // Build a real relational SQLite DB so the discovery path is exercised end-to-end.
  const Database = require('better-sqlite3');
  dir = mkdtempSync(join(tmpdir(), 'relmodel-'));
  dbPath = join(dir, 'shop.db');
  const db = new Database(dbPath);
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      parent_id INTEGER REFERENCES categories(id) ON DELETE SET NULL
    );
    CREATE TABLE products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sku TEXT NOT NULL UNIQUE,
      category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT ON UPDATE CASCADE,
      price REAL NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_products_category ON products(category_id);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer TEXT);
    CREATE TABLE order_items (
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      qty INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (order_id, product_id)
    );
    CREATE VIEW v_orders AS SELECT id, customer FROM orders;
    CREATE TRIGGER trg AFTER INSERT ON orders BEGIN SELECT 1; END;
  `);
  db.prepare('INSERT INTO categories(name) VALUES (?)').run('Electronics');
  db.close();
});

after(() => { rmSync(dir, { recursive: true, force: true }); });

test('introspectSqlite returns the enriched discovery shape', async () => {
  const raw = await introspectSchema({ type: 'sqlite', filepath: dbPath });
  assert.equal(raw.success, true);
  assert.equal(raw.engine, 'sqlite');
  assert.deepEqual(raw.schemas, ['main']);

  const products = raw.tables.find(t => t.name === 'products');
  const fk = products.foreignKeys.find(f => f.columns.includes('category_id'));
  assert.equal(fk.refTable, 'categories');
  assert.equal(fk.onDelete, 'RESTRICT');
  assert.equal(fk.onUpdate, 'CASCADE');

  const oi = raw.tables.find(t => t.name === 'order_items');
  assert.deepEqual(oi.primaryKey.sort(), ['order_id', 'product_id']); // composite PK
  assert.equal(oi.foreignKeys.length, 2);

  const cats = raw.tables.find(t => t.name === 'categories');
  assert.ok(cats.uniques.some(u => u.columns.includes('name')), 'UNIQUE(name) discovered');
  assert.equal(typeof cats.rowCount, 'number');
});

test('buildRelationalSchema groups objects into a schema tree', async () => {
  const raw = await introspectSchema({ type: 'sqlite', filepath: dbPath });
  const model = buildRelationalSchema(raw, { engine: 'sqlite' });

  assert.equal(model.engine, 'sqlite');
  assert.equal(model.schemas.length, 1);
  const main = model.schemas[0];
  assert.equal(main.name, 'main');
  assert.deepEqual(main.tables.map(t => t.name), ['categories', 'order_items', 'orders', 'products']);
  assert.deepEqual(main.views.map(v => v.name), ['v_orders']);
  assert.ok(main.routines.some(r => r.type === 'trigger'));

  const stats = schemaStats(model);
  assert.equal(stats.tables, 4);
  assert.equal(stats.views, 1);
});

test('computeRelationships derives FK edges with cardinality + self-reference', async () => {
  const raw = await introspectSchema({ type: 'sqlite', filepath: dbPath });
  const model = buildRelationalSchema(raw, { engine: 'sqlite' });
  const edges = computeRelationships(model);

  // categories -> categories (self), products -> categories, order_items -> orders, order_items -> products
  assert.equal(edges.length, 4);
  const self = edges.find(e => e.fromTable === 'categories');
  assert.equal(self.kind, 'self');
  assert.ok(self.optional, 'parent_id is nullable so the relationship is optional');

  const oiOrders = edges.find(e => e.fromTable === 'order_items' && e.toTable === 'orders');
  assert.equal(oiOrders.onDelete, 'CASCADE');
  assert.equal(oiOrders.kind, 'one-to-many');

  // No dangling edges: every edge resolves to a known table.
  const names = new Set(allTables(model).map(t => t.name));
  edges.forEach(e => assert.ok(names.has(e.toTable)));
});
