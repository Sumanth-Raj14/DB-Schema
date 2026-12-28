/**
 * verify-driver-manager.mjs — prove the driver manager end to end.
 *
 * The claim being tested: a user who knows nothing about Maven coordinates,
 * driver classes or a vendor's JDBC URL syntax can pick a database from a list
 * and end up connected. So this uses ONLY catalogue output — the downloaded
 * jar, the driver class it reports, the URL it builds — and never hard-codes
 * any of them.
 *
 * Uses H2 in file mode against a temp path, so nothing outside the temp dir is
 * touched.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { downloadDriver, CATALOG_BY_ID, buildJdbcUrl } from '../server/jdbcCatalog.js';
import { testJdbc, execJdbc, introspectJdbc } from '../server/drivers/jdbc.js';

let failures = 0;
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' — ' + d : '')); failures++; };

const work = mkdtempSync(join(tmpdir(), 'drvmgr-'));

async function main() {
  const DRIVER = 'h2';

  // 1. Fetch the jar the way the UI does — by id, nothing else known.
  const dl = await downloadDriver(DRIVER);
  dl.jar ? ok(`downloaded ${DRIVER}: ${(dl.size / 1024 / 1024).toFixed(1)}MB${dl.alreadyPresent ? ' (cached)' : ''}`)
         : bad('download', JSON.stringify(dl));

  // 2. Everything else comes from the catalogue entry, not from this script.
  const entry = CATALOG_BY_ID[DRIVER];
  const url = buildJdbcUrl(entry, { database: join(work, 'db').replace(/\\/g, '/') });
  ok(`catalogue built the URL: ${url.slice(0, 70)}`);
  ok(`catalogue supplied the driver class: ${entry.driverClass}`);

  const conn = {
    type: 'jdbc',
    jdbcUrl: url,
    jdbcDriver: entry.driverClass,
    jdbcJars: dl.jar,
    username: 'sa',
    password: '',
  };

  // 3. Connect using only those.
  const t = await testJdbc(conn);
  t.success ? ok('connected: ' + t.info) : bad('testJdbc', t.error);
  if (!t.success) return;

  const run = async (sql, label, write = true) => {
    const r = await execJdbc(conn, sql, !write);
    r.success ? ok(label) : bad(label, r.error);
    return r;
  };

  await run(`CREATE TABLE customers (
      id INT PRIMARY KEY AUTO_INCREMENT,
      email VARCHAR(255) NOT NULL UNIQUE,
      name VARCHAR(100))`, 'CREATE TABLE');
  await run(`CREATE TABLE orders (
      id INT PRIMARY KEY AUTO_INCREMENT,
      customer_id INT NOT NULL,
      total DECIMAL(10,2),
      CONSTRAINT fk_cust FOREIGN KEY (customer_id) REFERENCES customers(id))`, 'CREATE TABLE with FK');
  await run(`INSERT INTO customers (email, name) VALUES ('a@x.com','Ada'), ('b@x.com','Grace')`, 'INSERT');
  await run(`INSERT INTO orders (customer_id, total) VALUES (1, 19.99), (1, 5.00), (2, 2450.00)`, 'INSERT orders');

  const sel = await run(`SELECT c.name, COUNT(o.id) AS n, SUM(o.total) AS total
                         FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
                         GROUP BY c.name ORDER BY c.name`, 'SELECT with JOIN + GROUP BY', false);
  if (sel.success) {
    const rows = sel.rows || [];
    rows.length === 2 ? ok(`returned ${rows.length} rows: ${JSON.stringify(rows)}`)
                      : bad('row count', `got ${rows.length}`);
  }

  const intro = await introspectJdbc(conn);
  if (!intro.success) { bad('introspectJdbc', intro.error); return; }
  ok('introspectJdbc');

  const tables = (intro.tables || []).filter((t2) => /customers|orders/i.test(t2.name));
  tables.length >= 2 ? ok(`discovered: ${tables.map((x) => x.name).join(', ')}`)
                     : bad('discovery', JSON.stringify((intro.tables || []).map((x) => x.name)));

  const customers = tables.find((x) => /customers/i.test(x.name));
  (customers?.primaryKey || []).length ? ok(`PRIMARY KEY read: ${customers.primaryKey.join(',')}`)
                                       : bad('PRIMARY KEY', JSON.stringify(customers?.primaryKey));
  const orders = tables.find((x) => /orders/i.test(x.name));
  (orders?.foreignKeys || []).length ? ok(`FOREIGN KEY read: ${JSON.stringify(orders.foreignKeys[0]).slice(0, 70)}`)
                                     : bad('FOREIGN KEY', 'none read');
  (customers?.columns || []).length >= 3 ? ok(`columns read: ${customers.columns.map((c) => `${c.name} ${c.type}`).join(', ')}`)
                                         : bad('columns', JSON.stringify(customers?.columns));
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(() => {
    try { rmSync(work, { recursive: true, force: true }); } catch { /* file locks */ }
    console.log(failures ? `\n${failures} FAILURE(S)` : '\nDriver manager verified end to end.');
    process.exit(failures ? 1 : 0);
  });
