#!/usr/bin/env node
/**
 * Generates a realistic relational SQLite database for verifying the
 * database-discovery and ERD-rendering paths end-to-end.
 *
 * Usage: node scripts/make-sample-db.cjs [outPath]
 * Default out: data/sample-shop.db
 */
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const out = process.argv[2] || path.join(__dirname, '..', 'data', 'sample-shop.db');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.rmSync(out, { force: true });

const db = new Database(out);
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE categories (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE,
    parent_id   INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE products (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    sku         TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    category_id INTEGER NOT NULL REFERENCES categories(id) ON DELETE RESTRICT ON UPDATE CASCADE,
    price       REAL NOT NULL DEFAULT 0,
    in_stock    INTEGER NOT NULL DEFAULT 0,
    description TEXT
  );
  CREATE INDEX idx_products_category ON products(category_id);
  CREATE INDEX idx_products_name ON products(name);

  CREATE TABLE customers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    email       TEXT NOT NULL UNIQUE,
    full_name   TEXT NOT NULL,
    phone       TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE orders (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    status        TEXT NOT NULL DEFAULT 'pending',
    total         REAL NOT NULL DEFAULT 0,
    placed_at     TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX idx_orders_customer ON orders(customer_id);
  CREATE INDEX idx_orders_status ON orders(status);

  CREATE TABLE order_items (
    order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    quantity    INTEGER NOT NULL DEFAULT 1,
    unit_price  REAL NOT NULL,
    PRIMARY KEY (order_id, product_id)
  );

  CREATE VIEW order_summary AS
    SELECT o.id AS order_id, c.full_name AS customer, o.status, o.total, o.placed_at
    FROM orders o JOIN customers c ON c.id = o.customer_id;

  CREATE TRIGGER trg_orders_touch
  AFTER UPDATE ON orders FOR EACH ROW
  BEGIN
    UPDATE orders SET total = NEW.total WHERE id = OLD.id;
  END;
`);

// Seed a little data so row-count features have something to show.
const cat = db.prepare('INSERT INTO categories(name, parent_id) VALUES (?, ?)');
const electronics = cat.run('Electronics', null).lastInsertRowid;
cat.run('Phones', electronics);
const prod = db.prepare('INSERT INTO products(sku, name, category_id, price, in_stock) VALUES (?,?,?,?,?)');
prod.run('SKU-1', 'Widget', electronics, 9.99, 100);
prod.run('SKU-2', 'Gadget', electronics, 19.99, 50);
const cust = db.prepare('INSERT INTO customers(email, full_name) VALUES (?,?)');
const c1 = cust.run('a@example.com', 'Ada Lovelace').lastInsertRowid;
const ord = db.prepare('INSERT INTO orders(customer_id, status, total) VALUES (?,?,?)');
const o1 = ord.run(c1, 'paid', 29.98).lastInsertRowid;
db.prepare('INSERT INTO order_items(order_id, product_id, quantity, unit_price) VALUES (?,?,?,?)').run(o1, 1, 1, 9.99);

db.close();
console.log('Sample DB written:', out);
