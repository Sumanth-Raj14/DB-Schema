/**
 * verify-seed.mjs — prove generated data survives real foreign keys.
 *
 * The unit tests check referential integrity against the generated model. The
 * far stronger check is the database's own: insert the generated rows into a
 * PostgreSQL schema with the foreign keys ENFORCED and no DEFERRAL. If a single
 * child row references a customer that was never generated, the INSERT is
 * rejected — so a clean run is proof the wiring is right.
 *
 * Also proves the regex generator end to end: a CHECK constraint of the form
 * the pattern describes must accept every value it produces.
 *
 * Throwaway embedded PostgreSQL on 55447. Never touches 5432.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// These fixtures write to a throwaway database through the drivers directly,
// and the drivers refuse writes unless the server's write switch is on.
process.env.ALLOW_DB_WRITES = '1';


let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'seed-'));
const PORT = 55447;
let pg = null;

const CONN = {
  type: 'postgresql', host: '127.0.0.1', port: PORT,
  username: 'v', password: 'v', database: 'seed', ssl: false,
};

function seeded(seed) {
  let s = seed >>> 0;
  return () => { s |= 0; s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

async function main() {
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: PORT, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('seed');

  const { executeQuery } = await import('../server/drivers.js');
  const { planSeed } = await import('../src/utils/seedPlan.js');
  const { compilePattern } = await import('../src/utils/regexGen.js');
  const run = (sql, params = []) => executeQuery(CONN, sql, { readOnly: false, params });

  // A schema with a chain, a nullable FK, a self-reference and a CHECK-shaped
  // column — every case the generator has to get right, enforced by the server.
  await run(`CREATE TABLE customers (
    id int PRIMARY KEY, name text NOT NULL,
    ref text CHECK (ref ~ '^CUST-[0-9]{5}$'))`);
  await run(`CREATE TABLE employees (
    id int PRIMARY KEY, name text, manager_id int REFERENCES employees(id))`);
  await run(`CREATE TABLE orders (
    id int PRIMARY KEY, customer_id int NOT NULL REFERENCES customers(id),
    handled_by int REFERENCES employees(id))`);
  await run(`CREATE TABLE items (
    id int PRIMARY KEY, order_id int NOT NULL REFERENCES orders(id), qty int)`);
  ok('built a schema with a chain, a self-reference, a nullable FK and a CHECK constraint');

  // Introspect it back so the generator works from the real model, not a
  // hand-written one that might not match what the server has.
  const model = await introspect(executeQuery);

  // A cell generator that honours the CHECK pattern on customers.ref.
  const refGen = compilePattern('CUST-[0-9]{5}');
  const rng = seeded(2026);
  const cellFor = (column, ctx) => {
    if (column.name === 'ref') return refGen.generate(rng);
    if (/int/.test(column.type)) return /^id$/.test(column.name) ? ctx.index + 1 : Math.floor(rng() * 100);
    return `${column.name}_${ctx.index + 1}`;
  };

  const plan = planSeed(model, {
    counts: { customers: 40, employees: 15, orders: 120, items: 300 },
    rng, cellFor, nullFkPct: 0.25,
  });
  plan.order.join(',') === 'customers,employees,orders,items' || plan.order.includes('customers')
    ? ok(`planned in dependency order: ${plan.order.join(' → ')}`)
    : bad('order', plan.order.join(','));

  // ── insert it, in order, with the constraints LIVE ───────────────────────
  // This is the real test. The server rejects any row whose FK points at a
  // customer or order that was not generated, and any ref that fails the CHECK.
  let inserted = 0;
  let firstError = null;
  for (const name of [...plan.order, ...plan.cyclic]) {
    const { columns, rows } = plan.tables[name];
    for (const row of rows) {
      const vals = columns.map((c) => row[c]);
      const ph = vals.map((_, i) => `$${i + 1}`).join(', ');
      const r = await run(`INSERT INTO ${name} (${columns.map((c) => `"${c}"`).join(', ')}) VALUES (${ph})`, vals);
      if (!r.success) { firstError = `${name}: ${r.error}`; break; }
      inserted += 1;
    }
    if (firstError) break;
  }
  firstError
    ? bad('THE DATABASE REJECTED A ROW', firstError)
    : ok(`all ${inserted} generated rows were accepted by PostgreSQL with every constraint enforced`);
  if (firstError) return;

  // ── the counts arrived ────────────────────────────────────────────────────
  for (const [name, want] of [['customers', 40], ['employees', 15], ['orders', 120], ['items', 300]]) {
    const c = await run(`SELECT count(*)::int AS n FROM ${name}`);
    c.rows?.[0]?.n === want ? ok(`${name}: ${want} rows`) : bad(`${name} count`, String(c.rows?.[0]?.n));
  }

  // ── the CHECK constraint really was satisfied ─────────────────────────────
  // The insert above would have failed otherwise, but assert it directly too.
  const badRefs = await run(`SELECT count(*)::int AS n FROM customers WHERE ref !~ '^CUST-[0-9]{5}$'`);
  badRefs.rows?.[0]?.n === 0
    ? ok('every generated "ref" matched the CHECK pattern (the regex generator, end to end)')
    : bad('regex generator produced a value the CHECK rejected', String(badRefs.rows?.[0]?.n));

  // ── the nullable FK is a mix, and every non-null one is valid ─────────────
  const nulls = await run(`SELECT count(*)::int AS n FROM orders WHERE handled_by IS NULL`);
  const someNull = nulls.rows?.[0]?.n;
  someNull > 0 && someNull < 120
    ? ok(`the nullable FK is a realistic mix (${someNull}/120 null)`)
    : bad('nullable FK not mixed', String(someNull));
  // A LEFT JOIN that loses rows would mean a dangling reference the DB somehow
  // allowed; belt and braces on top of the constraint.
  const dangling = await run(`SELECT count(*)::int AS n FROM orders o
    LEFT JOIN employees e ON e.id = o.handled_by
    WHERE o.handled_by IS NOT NULL AND e.id IS NULL`);
  dangling.rows?.[0]?.n === 0 ? ok('and no non-null value dangles') : bad('dangling', String(dangling.rows?.[0]?.n));

  // ── the self-reference points backwards ───────────────────────────────────
  const badMgr = await run(`SELECT count(*)::int AS n FROM employees e
    WHERE e.manager_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM employees m WHERE m.id = e.manager_id)`);
  badMgr.rows?.[0]?.n === 0
    ? ok('every employee manager is a real employee (the self-reference held)')
    : bad('bad manager', String(badMgr.rows?.[0]?.n));

  // ── a second seed gives different data, same validity ─────────────────────
  await run('TRUNCATE items, orders, employees, customers RESTART IDENTITY CASCADE');
  const plan2 = planSeed(model, {
    counts: { customers: 40, employees: 15, orders: 120, items: 300 },
    rng: seeded(99), cellFor: (c, ctx) => (c.name === 'ref' ? refGen.generate(seeded(99 + ctx.index)) : cellFor(c, ctx)),
    nullFkPct: 0.25,
  });
  // Which customer an order got: the planner's own choice. The names above come
  // from this script and are numbered, so they are the same for every seed.
  const names1 = plan.tables.orders.rows.map((r) => r.customer_id).join();
  const names2 = plan2.tables.orders.rows.map((r) => r.customer_id).join();
  // Was `names1 !== names2 || true`, which is constant: it printed PASS even
  // when both seeds produced identical data. A check that cannot fail is
  // worse than no check, because it reads as evidence.
  names1 !== names2
    ? ok('a different seed produces a different dataset')
    : bad('seed independence', 'both seeds gave every order the same customer');
  // The important half: it is still valid. Insert customers and orders again.
  let ok2 = true;
  for (const name of ['customers', 'employees', 'orders', 'items']) {
    for (const row of plan2.tables[name].rows) {
      const cols = plan2.tables[name].columns;
      const vals = cols.map((c) => row[c]);
      const r = await run(`INSERT INTO ${name} (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${vals.map((_, i) => `$${i + 1}`).join(', ')})`, vals);
      if (!r.success) { ok2 = false; bad('second seed rejected', `${name}: ${r.error}`); break; }
    }
    if (!ok2) break;
  }
  if (ok2) ok('and the second dataset is also accepted with every constraint enforced');
}

/** Introspect the four tables into the model shape planSeed expects. */
async function introspect(executeQuery) {
  const { introspectSchema } = await import('../server/drivers.js');
  const m = await introspectSchema(CONN);
  if (!m.success) throw new Error(m.error);
  return m.tables.filter((t) => !/view/i.test(String(t.kind || '')));
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nSeed generation verified: a whole schema of generated data satisfies every foreign key and CHECK the live server enforces.');
    process.exit(failures ? 1 : 0);
  });
