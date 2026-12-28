/**
 * verify-transfer.mjs — copy a whole schema between two different engines.
 *
 * The unit tests cover the ordering and the type mapping on synthetic input.
 * What only a real pair of databases can show is whether the generated DDL is
 * accepted and whether the rows actually arrive — a type conversion that looks
 * right in a table and is rejected by the target is the whole risk here.
 *
 * PostgreSQL → SQLite, because they disagree about almost everything: types,
 * schemas, auto-increment, booleans and timestamps. If it works between those
 * two it is doing real conversion rather than copying strings.
 *
 * Throwaway PostgreSQL on 55446 and a temp SQLite file. Never touches 5432.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'xfer-'));
process.env.DB_PATH = join(dir, 'app.sqlite');
process.env.ALLOW_DB_WRITES = '1';
const API_PORT = 5790;
process.env.PORT = String(API_PORT);
process.env.HOST = '127.0.0.1';

const PG_PORT = 55446;
let pg = null;

const api = (p) => `http://127.0.0.1:${API_PORT}/api${p}`;
const post = (p, body) => fetch(api(p), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then((r) => r.json());

async function main() {
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: PG_PORT, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('src');

  const { executeQuery } = await import('../server/drivers.js');
  const SRC = {
    type: 'postgresql', host: '127.0.0.1', port: PG_PORT,
    username: 'v', password: 'v', database: 'src', ssl: false,
  };
  const LITE = { type: 'sqlite', filepath: join(dir, 'dest.sqlite') };
  const run = (c, sql) => executeQuery(c, sql, { readOnly: false });

  // A source that exercises the conversions: a serial, a boolean, a
  // timestamptz, a jsonb, a uuid, and a foreign key chain that has to be
  // ordered correctly.
  await run(SRC, `CREATE TABLE customers (
    id serial PRIMARY KEY, name text NOT NULL, active boolean DEFAULT true,
    joined timestamptz, tags text[], meta jsonb)`);
  await run(SRC, `CREATE TABLE orders (
    id serial PRIMARY KEY, customer_id int REFERENCES customers(id), total numeric(10,2))`);
  await run(SRC, `CREATE TABLE items (
    id serial PRIMARY KEY, order_id int REFERENCES orders(id), qty int)`);
  await run(SRC, `INSERT INTO customers (name, active, joined, tags, meta) VALUES
    ('Ada', true, '2026-01-02T03:04:05Z', ARRAY['a','b'], '{"k":1}'),
    ('Grace', false, '2026-02-03T04:05:06Z', ARRAY['c'], '{"k":2}')`);
  await run(SRC, `INSERT INTO orders (customer_id, total) VALUES (1, 10.50), (2, 99.99)`);
  await run(SRC, `INSERT INTO items (order_id, qty) VALUES (1, 3), (2, 7)`);
  // SQLite needs the file to exist before it can be connected to.
  await run(LITE, 'CREATE TABLE _seed (x int)');
  ok('built a PostgreSQL source with a serial, a boolean, a timestamptz, an array and a jsonb');

  // ── register both, and boot the app ──────────────────────────────────────
  const { getDb } = await import('../server/db.js');
  const { encryptSecret } = await import('../server/crypto.js');
  const db = getDb();
  const srcId = db.prepare(`INSERT INTO connections (name, type, host, port, database, username, password, ssl)
    VALUES (?,?,?,?,?,?,?,0)`).run('src', 'postgresql', '127.0.0.1', PG_PORT, 'src', 'v', encryptSecret('v')).lastInsertRowid;
  const tgtId = db.prepare(`INSERT INTO connections (name, type, filepath) VALUES (?,?,?)`)
    .run('dest', 'sqlite', LITE.filepath).lastInsertRowid;

  await import('../server/index.js');
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(api('/health'))).ok) break; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  ok(`the API is up; source #${srcId} → target #${tgtId}`);

  const body = { sourceConnectionId: srcId, targetConnectionId: tgtId };

  // ── preview writes nothing ───────────────────────────────────────────────
  const preview = await post('/data/transfer-schema', { ...body, preview: true });
  preview.success ? ok(`preview: ${preview.summary}`) : bad('preview', preview.error);
  deepOrder(preview.steps) ? ok('the plan orders parents before children') : bad('ORDER WRONG', preview.steps.map((s) => s.table).join(' → '));

  const lossy = (preview.losses || []).flatMap((l) => l.columns.map((c) => `${l.table}.${c.column}`));
  lossy.length
    ? ok(`and reports ${lossy.length} conversions that change meaning: ${lossy.slice(0, 3).join(', ')}`)
    : bad('no losses reported', 'PostgreSQL → SQLite loses a great deal; silence here is wrong');
  (preview.losses || []).some((l) => l.columns.some((c) => /time zone|string comparisons/i.test(c.note)))
    ? ok('including the timestamptz, which SQLite stores as text')
    : bad('timestamptz loss not reported');

  const beforeTables = await tableNames(executeQuery, LITE);
  beforeTables.length === 1 && beforeTables[0] === '_seed'
    ? ok('and the preview wrote NOTHING to the target')
    : bad('PREVIEW WROTE', beforeTables.join(','));

  // ── run it ───────────────────────────────────────────────────────────────
  const run1 = await post('/data/transfer-schema', body);
  run1.success ? ok(`transferred: ${run1.results.map((r) => `${r.table}(${r.copied})`).join(', ')}`) : bad('transfer', run1.error);
  if (!run1.success) return;

  const names = await tableNames(executeQuery, LITE);
  ['customers', 'orders', 'items'].every((n) => names.includes(n))
    ? ok('all three tables now exist at the target')
    : bad('missing tables', names.join(','));

  // ── the rows really arrived, with the right values ───────────────────────
  const c = await executeQuery(LITE, 'SELECT * FROM customers ORDER BY id', { readOnly: true });
  c.rows?.length === 2 ? ok('both customer rows arrived') : bad('customer rows', String(c.rows?.length));
  c.rows?.[0]?.name === 'Ada' ? ok('with their text intact') : bad('name', JSON.stringify(c.rows?.[0]));

  // A boolean crossing into SQLite becomes 0/1 — the conversion the plan warned
  // about, actually happening.
  const active = c.rows?.[0]?.active;
  (active === 1 || active === true || active === '1')
    ? ok(`the boolean arrived as ${JSON.stringify(active)} — SQLite has no boolean, exactly as warned`)
    : bad('boolean lost', JSON.stringify(active));

  const o = await executeQuery(LITE, 'SELECT * FROM orders ORDER BY id', { readOnly: true });
  Number(o.rows?.[0]?.total) === 10.5 ? ok('the numeric kept its value') : bad('numeric', JSON.stringify(o.rows?.[0]?.total));
  const it = await executeQuery(LITE, 'SELECT count(*) AS n FROM items', { readOnly: true });
  Number(it.rows?.[0]?.n) === 2 ? ok('and the child table copied too') : bad('items', JSON.stringify(it.rows));

  // ── the second run must not duplicate anything ───────────────────────────
  const run2 = await post('/data/transfer-schema', body);
  run2.success ? ok('a second run succeeded') : bad('second run', run2.error);
  run2.results.every((r) => r.skipped)
    ? ok('and skipped every table, because they now exist — nothing was overwritten')
    : bad('SECOND RUN WROTE', JSON.stringify(run2.results));
  const after = await executeQuery(LITE, 'SELECT count(*) AS n FROM customers', { readOnly: true });
  Number(after.rows?.[0]?.n) === 2 ? ok('the row count is unchanged') : bad('DUPLICATED', JSON.stringify(after.rows));

  // ── replace refills without dropping ─────────────────────────────────────
  const run3 = await post('/data/transfer-schema', { ...body, onExisting: 'replace' });
  run3.success ? ok('replace ran') : bad('replace', run3.error);
  const afterReplace = await executeQuery(LITE, 'SELECT count(*) AS n FROM customers', { readOnly: true });
  Number(afterReplace.rows?.[0]?.n) === 2
    ? ok('replace emptied and refilled — still two rows, not four')
    : bad('replace count', JSON.stringify(afterReplace.rows));

  // ── a subset, structure only ─────────────────────────────────────────────
  await run(LITE, 'DROP TABLE customers');
  const run4 = await post('/data/transfer-schema', { ...body, tables: ['customers'], includeData: false });
  run4.success ? ok('a structure-only transfer of one table ran') : bad('subset', run4.error);
  const empty = await executeQuery(LITE, 'SELECT count(*) AS n FROM customers', { readOnly: true });
  Number(empty.rows?.[0]?.n) === 0
    ? ok('the table was created with no rows, as asked')
    : bad('data copied when it should not have been', JSON.stringify(empty.rows));

  // ── writes must be gated ─────────────────────────────────────────────────
  const saved = process.env.ALLOW_DB_WRITES;
  process.env.ALLOW_DB_WRITES = '0';
  const blocked = await post('/data/transfer-schema', { ...body, tables: ['orders'] });
  process.env.ALLOW_DB_WRITES = saved;
  !blocked.success && blocked.code === 'READ_ONLY'
    ? ok('with writes disabled the transfer is refused') : bad('not gated', JSON.stringify(blocked).slice(0, 70));
  const stillPreview = await post('/data/transfer-schema', { ...body, preview: true });
  stillPreview.success ? ok('but a preview still works, because it writes nothing') : bad('preview gated too');
}

/** Parents before children, in the returned step order. */
function deepOrder(steps) {
  const at = (n) => steps.findIndex((s) => s.table === n);
  return at('customers') < at('orders') && at('orders') < at('items');
}

async function tableNames(executeQuery, conn) {
  const r = await executeQuery(conn,
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    { readOnly: true });
  return (r.rows || []).map((x) => x.name);
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nMulti-table transfer verified: PostgreSQL → SQLite, tables created in dependency order, rows arrived, and a second run changed nothing.');
    process.exit(failures ? 1 : 0);
  });
