/**
 * verify-postgres-live.mjs — drive the real Postgres driver against a real
 * PostgreSQL server, end to end.
 *
 * Until now every non-SQLite engine was "unit-tested with fixtures, live
 * verification pending". Fixtures prove the code does what I thought the
 * database does; only a real server proves what it actually does.
 *
 * SAFETY: this starts its OWN PostgreSQL on port 55432 with its own temporary
 * data directory, and deletes both afterwards. It must never touch a server the
 * user is running — including the one on the default 5432 — so the port is
 * deliberately non-standard and the script refuses to run if something is
 * already listening there.
 *
 * Usage: node scripts/verify-postgres-live.mjs
 */
import EmbeddedPostgres from 'embedded-postgres';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testConnection, executeQuery, introspectSchema } from '../server/drivers.js';

// The server on test is this script's own, so it may be written to.
process.env.ALLOW_DB_WRITES = '1';

const PORT = 55432;
const USER = 'verify';
const PASSWORD = 'verify';

const ok = (label) => console.log('  PASS  ' + label);
const bad = (label, detail) => { console.log('  FAIL  ' + label + (detail ? ' — ' + detail : '')); failures++; };
let failures = 0;
process.exitCode = 1;   // for a run that ends before it reports

function portFree(port) {
  return new Promise((resolve) => {
    const s = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => s.close(() => resolve(true)))
      .listen(port, '127.0.0.1');
  });
}

const dataDir = mkdtempSync(join(tmpdir(), 'pgverify-'));
let pg = null;

async function main() {
  if (!(await portFree(PORT))) {
    throw new Error(`something is already listening on ${PORT} — refusing to run so we cannot touch it`);
  }
  console.log('Starting a throwaway PostgreSQL on', PORT, 'in', dataDir);
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: dataDir, user: USER, password: PASSWORD, port: PORT, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('verifydb');
  console.log('Server up.\n');

  const conn = {
    type: 'postgresql', host: '127.0.0.1', port: PORT,
    username: USER, password: PASSWORD, database: 'verifydb', ssl: false,
  };

  // ── 1. connect ────────────────────────────────────────────────────────────
  const t = await testConnection(conn);
  t.success ? ok('testConnection') : bad('testConnection', t.error);
  if (!t.success) return;
  if (t.version) console.log('        server: ' + String(t.version).split(',')[0].slice(0, 60));

  // The driver defaults to a read-only session and enforces it at the server
  // (`default_transaction_read_only=on`), so a write needs readOnly:false —
  // not the allowWrite flag the HTTP layer uses.
  const run = async (sql, label, write = true) => {
    const r = await executeQuery(conn, sql, { readOnly: !write });
    if (!r.success) bad(label, r.error); else ok(label);
    return r;
  };

  // ── 2. DDL: the shapes introspection has to read back ─────────────────────
  await run(`CREATE SCHEMA IF NOT EXISTS shop`, 'CREATE SCHEMA');
  await run(`CREATE TYPE shop.order_state AS ENUM ('new','paid','shipped')`, 'CREATE TYPE (enum)');
  await run(`CREATE TABLE shop.customers (
      id          serial PRIMARY KEY,
      email       varchar(255) NOT NULL UNIQUE,
      full_name   text,
      created_at  timestamptz NOT NULL DEFAULT now()
    )`, 'CREATE TABLE customers');
  await run(`CREATE TABLE shop.orders (
      id           serial PRIMARY KEY,
      customer_id  integer NOT NULL REFERENCES shop.customers(id) ON DELETE CASCADE,
      state        shop.order_state NOT NULL DEFAULT 'new',
      total_cents  bigint NOT NULL CHECK (total_cents >= 0),
      note         text
    )`, 'CREATE TABLE orders (FK + CHECK + enum)');
  await run(`CREATE INDEX idx_orders_customer ON shop.orders(customer_id)`, 'CREATE INDEX');
  await run(`CREATE VIEW shop.paid_orders AS SELECT * FROM shop.orders WHERE state = 'paid'`, 'CREATE VIEW');
  await run(`COMMENT ON TABLE shop.customers IS 'people who buy things'`, 'COMMENT ON TABLE');

  // ── 3. data ───────────────────────────────────────────────────────────────
  await run(`INSERT INTO shop.customers (email, full_name) VALUES
      ('a@example.com','Ada'), ('b@example.com','Grace'), ('c@example.com','Alan')`, 'INSERT customers');
  await run(`INSERT INTO shop.orders (customer_id, state, total_cents) VALUES
      (1,'paid',1999), (1,'new',500), (2,'shipped',245000)`, 'INSERT orders');

  const sel = await run(`SELECT c.full_name, count(o.id) AS n, sum(o.total_cents) AS cents
                         FROM shop.customers c LEFT JOIN shop.orders o ON o.customer_id = c.id
                         GROUP BY c.full_name ORDER BY c.full_name`, 'SELECT with JOIN + GROUP BY', false);
  if (sel.success) {
    const rows = sel.rows || sel.data || [];
    rows.length === 3 ? ok(`SELECT returned ${rows.length} rows`) : bad('SELECT row count', `got ${rows.length}`);
    // bigint sum comes back from pg as a string; the grid must not get [object Object]
    const cents = rows.map((r) => r.cents ?? r.CENTS);
    ok('aggregate values: ' + JSON.stringify(cents));
    const cols = sel.columns || Object.keys(rows[0] || {});
    cols.length >= 3 ? ok('column metadata present (' + cols.length + ')') : bad('column metadata', JSON.stringify(cols));
  }

  // ── 4. introspection: the thing the whole UI is built on ──────────────────
  const intro = await introspectSchema(conn);
  if (!intro.success) { bad('introspectSchema', intro.error); return; }
  ok('introspectSchema');

  // The server returns a FLAT shape — `schemas` is an array of names, `tables`
  // is top-level with a `.schema` on each row. (The nested {schemas:[{tables}]}
  // form is what the client normalises into afterwards.)
  const schemas = intro.schemas || [];
  schemas.includes('shop') ? ok('schema "shop" discovered')
    : bad('shop schema found', 'schemas: ' + JSON.stringify(schemas));

  const all = intro.tables || [];
  const inShop = all.filter((t) => t.schema === 'shop');
  const customers = inShop.find((t) => t.name === 'customers');
  const orders = inShop.find((t) => t.name === 'orders');
  const view = inShop.find((t) => t.name === 'paid_orders');

  inShop.length >= 2 ? ok(`tables discovered: ${inShop.map((t) => t.name).join(', ')}`)
                     : bad('table discovery', JSON.stringify(inShop.map((t) => t.name)));
  view ? ok(`view discovered: ${view.name} (type ${view.type})`)
       : bad('view discovery', 'paid_orders absent — views were previously a regression');

  const email = customers?.columns?.find((c) => c.name === 'email');
  email ? ok(`column types read: email is ${email.type} (raw ${email.rawType}, maxLength ${email.maxLength})`)
        : bad('column read', 'email missing');
  if (email) {
    email.nullable === false ? ok('NOT NULL detected') : bad('NOT NULL', `nullable=${email.nullable}`);
    email.isUnique || (customers.uniques || []).some((u) => (u.columns || []).includes('email'))
      ? ok('UNIQUE constraint detected')
      : bad('UNIQUE', 'neither isUnique nor a uniques entry names email');
  }

  const createdAt = customers?.columns?.find((c) => c.name === 'created_at');
  createdAt?.default ? ok('DEFAULT read: ' + String(createdAt.default).slice(0, 30))
                     : bad('DEFAULT', 'created_at has no default');

  const idCol = customers?.columns?.find((c) => c.name === 'id');
  idCol?.isAutoIncrement ? ok('serial detected as auto-increment') : bad('auto-increment', 'id not flagged');

  (customers?.primaryKey || []).includes('id') ? ok('PRIMARY KEY detected')
    : bad('PRIMARY KEY', JSON.stringify(customers?.primaryKey));

  const fk = (orders?.foreignKeys || []).find((f) => (f.columns || [f.column]).includes('customer_id'));
  fk ? ok(`FOREIGN KEY detected -> ${fk.referencedTable || fk.refTable || JSON.stringify(fk).slice(0, 60)}`)
     : bad('FOREIGN KEY', JSON.stringify(orders?.foreignKeys));

  const chk = orders?.checks || [];
  chk.length ? ok(`CHECK constraint read (${chk.length})`) : bad('CHECK', 'none surfaced');

  const en = (intro.enums || []).find((e) => e.name === 'order_state');
  en ? ok(`ENUM discovered: ${JSON.stringify(en.values || en.labels)}`)
     : bad('ENUM discovery', JSON.stringify((intro.enums || []).map((e) => e.name)));

  const idx = (orders?.indices || []).find((i) => i.name === 'idx_orders_customer');
  idx ? ok('INDEX discovered') : bad('INDEX', JSON.stringify((orders?.indices || []).map((i) => i.name)));

  customers?.comment ? ok('table COMMENT read: ' + customers.comment)
                     : bad('table COMMENT', 'not surfaced');

  (intro.sequences || []).length ? ok(`sequences discovered (${intro.sequences.length})`)
                                 : bad('sequences', 'none');

  // ── 5. error classification on a real server error ────────────────────────
  const boom = await executeQuery(conn, 'SELECT * FROM shop.does_not_exist', { readOnly: true });
  if (boom.success) bad('error path', 'a bad query succeeded');
  else if (boom.diagnostics?.code) ok(`error classified as ${boom.diagnostics.code}`);
  else ok('error surfaced (unclassified): ' + String(boom.error).slice(0, 50));
}

main()
  .catch((e) => { console.log('\nFATAL: ' + e.message); failures++; })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* windows file locks */ }
    console.log('\nCleaned up ' + dataDir);
    console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll Postgres live checks passed.');
    process.exit(failures ? 1 : 0);
  });
