// Seeds the deterministic e-commerce teaching dataset used by the in-app SQL
// tutorials. `seedDatabase(db)` populates ANY better-sqlite3 handle (the on-disk
// data/learn.db for read-only lessons, and fresh in-memory DBs for the writable
// hands-on sandbox) with byte-identical data every call (local seeded LCG).
// Regenerate the file DB:  node scripts/seed-learn-db.mjs
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import fs from 'fs';

/** Populate `db` (any better-sqlite3 instance) with the teaching schema + data. */
export function seedDatabase(db) {
  // Local PRNG state so every call produces IDENTICAL data (required so the
  // sandbox grader's user-effect vs solution-effect comparison is fair).
  let s = 12345;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

  db.exec(`
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, city TEXT, country TEXT, signup_date TEXT);
    CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category_id INTEGER REFERENCES categories(id), price REAL, stock INTEGER);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), order_date TEXT, status TEXT, total REAL);
    CREATE TABLE order_items (id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES orders(id), product_id INTEGER REFERENCES products(id), quantity INTEGER, unit_price REAL);
  `);

  const categories = ['Electronics', 'Books', 'Home & Kitchen', 'Toys', 'Clothing', 'Sports'];
  const insCat = db.prepare('INSERT INTO categories (id, name) VALUES (?, ?)');
  categories.forEach((n, i) => insCat.run(i + 1, n));

  const firsts = ['Ava', 'Liam', 'Noah', 'Emma', 'Olivia', 'Mia', 'Lucas', 'Aria', 'Ethan', 'Sofia', 'Raj', 'Priya', 'Chen', 'Yuki', 'Omar', 'Fatima', 'Diego', 'Lena', 'Kofi', 'Nina'];
  const lasts = ['Smith', 'Kim', 'Patel', 'Garcia', 'Chen', 'Okafor', 'Muller', 'Rossi', 'Tanaka', 'Haddad'];
  const cities = [['London', 'UK'], ['Berlin', 'DE'], ['Toronto', 'CA'], ['Austin', 'US'], ['Mumbai', 'IN'], ['Tokyo', 'JP'], ['Lagos', 'NG'], ['Madrid', 'ES']];
  const insCust = db.prepare('INSERT INTO customers (id, name, email, city, country, signup_date) VALUES (?,?,?,?,?,?)');
  for (let i = 1; i <= 20; i++) {
    const name = `${pick(firsts)} ${pick(lasts)}`;
    const [city, country] = cities[i % cities.length];
    const date = `2024-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`;
    insCust.run(i, name, `${name.toLowerCase().replace(/[^a-z]/g, '.')}@example.com`, city, country, date);
  }

  const nouns = ['Widget', 'Gadget', 'Novel', 'Blender', 'Puzzle', 'T-Shirt', 'Racket', 'Lamp', 'Headphones', 'Notebook', 'Kettle', 'Drone', 'Cookbook', 'Ball', 'Jacket'];
  const insProd = db.prepare('INSERT INTO products (id, name, category_id, price, stock) VALUES (?,?,?,?,?)');
  for (let i = 1; i <= 30; i++) {
    insProd.run(i, `${pick(nouns)} ${pick(['Pro', 'Mini', 'Max', 'Lite', 'Plus', 'X'])}`, int(1, 6), Number((int(5, 500) + rnd()).toFixed(2)), int(0, 200));
  }

  const statuses = ['pending', 'shipped', 'delivered', 'cancelled'];
  const insOrder = db.prepare('INSERT INTO orders (id, customer_id, order_date, status, total) VALUES (?,?,?,?,?)');
  const insItem = db.prepare('INSERT INTO order_items (id, order_id, product_id, quantity, unit_price) VALUES (?,?,?,?,?)');
  const priceOf = db.prepare('SELECT price FROM products WHERE id=?');
  let itemId = 1;
  for (let o = 1; o <= 60; o++) {
    const custId = int(1, 20);
    const date = `2024-${String(int(1, 12)).padStart(2, '0')}-${String(int(1, 28)).padStart(2, '0')}`;
    const status = pick(statuses);
    const nItems = int(1, 4);
    let total = 0;
    const rows = [];
    const usedProd = new Set();
    for (let k = 0; k < nItems; k++) {
      const pid = int(1, 30);
      if (usedProd.has(pid)) continue; // keep (order_id, product_id) usable as a natural key
      usedProd.add(pid);
      const prod = priceOf.get(pid);
      const qty = int(1, 5);
      total += prod.price * qty;
      rows.push([itemId++, o, pid, qty, prod.price]);
    }
    insOrder.run(o, custId, date, status, Number(total.toFixed(2)));
    rows.forEach((r) => insItem.run(...r));
  }
  return db;
}

/** Where the server keeps it, unless it is told otherwise. */
export const LEARN_DB = join(process.env.APP_DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), '..', 'data'), 'learn.db');

/**
 * Create the practice database if it is not there. It is not in the repository
 * (data/ is the user's own files), so a fresh copy has to make it itself.
 * Written beside its final name and renamed, so two processes starting together
 * never open a half-filled file. Rollback journal, not WAL: it is opened
 * read-only, so it must have no -wal/-shm sidecars.
 */
export function ensureLearnDb(file = LEARN_DB) {
  if (fs.existsSync(file)) return file;
  fs.mkdirSync(dirname(file), { recursive: true });
  const part = `${file}.${process.pid}`;
  fs.rmSync(part, { force: true });
  const db = new Database(part);
  db.pragma('journal_mode = DELETE');
  seedDatabase(db);
  db.close();
  try { fs.renameSync(part, file); } catch (e) { fs.rmSync(part, { force: true }); if (!fs.existsSync(file)) throw e; }
  return file;
}

// CLI entrypoint: (re)create data/learn.db on disk.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  fs.rmSync(LEARN_DB, { force: true });
  const db = new Database(ensureLearnDb(), { readonly: true });
  const counts = ['categories', 'customers', 'products', 'orders', 'order_items']
    .map((t) => `${t}=${db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c}`).join(', ');
  db.close();
  console.log('learn.db seeded:', counts);
}
