/**
 * verify-mongo-live.mjs — drive the MongoDB driver against a real mongod.
 *
 * MongoDB was the least-verified engine: documented as "metadata/schema
 * inference only", with `runQuery` explicitly not wired. This proves what the
 * driver genuinely does today rather than what the docs assume, and the result
 * is written back into OPEN_ITEMS.md.
 *
 * SAFETY: mongodb-memory-server starts a private mongod on an ephemeral port
 * with a temp data directory and tears both down. It never touches an existing
 * MongoDB.
 *
 * Usage: node scripts/verify-mongo-live.mjs
 */
import { MongoMemoryServer } from 'mongodb-memory-server';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testConnection, executeQuery, introspectSchema } from '../server/drivers.js';

// These fixtures write to a throwaway database through the drivers directly,
// and the drivers refuse writes unless the server's write switch is on.
process.env.ALLOW_DB_WRITES = '1';


let failures = 0;
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' — ' + d : '')); failures++; };
const note = (l) => console.log('  NOTE  ' + l);

let mongod = null;

async function main() {
  console.log('Starting a throwaway mongod...');
  mongod = await MongoMemoryServer.create();
  const uri = mongod.getUri();
  const port = Number(new URL(uri).port);
  console.log('Server up on port', port, '\n');

  // Seed through the official driver so the fixtures are real BSON documents,
  // including the types that break naive JSON serialisation.
  const { MongoClient, ObjectId, Long, Decimal128 } = await import('mongodb');
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db('shop');
  await db.collection('customers').insertMany([
    { _id: new ObjectId(), email: 'a@example.com', name: 'Ada', tags: ['vip'], joined: new Date('2024-01-05') },
    { _id: new ObjectId(), email: 'b@example.com', name: 'Grace', tags: [], joined: new Date('2024-06-30') },
    { _id: new ObjectId(), email: 'c@example.com', name: 'Alan', profile: { city: 'Cambridge', zip: null } },
  ]);
  await db.collection('orders').insertMany([
    { sku: 'A-1', qty: 2, cents: new Long('1999'), paid: true, price: new Decimal128('19.99') },
    { sku: 'B-2', qty: 1, cents: new Long('245000'), paid: false, price: new Decimal128('2450.00') },
    // Beyond 2^53. A Long this large cannot be a JS number without losing the
    // last digits, which is exactly how money quietly goes wrong.
    { sku: 'C-3', qty: 1, cents: new Long('9007199254740993'), paid: true, price: new Decimal128('90071992547409.93') },
  ]);
  await db.collection('customers').createIndex({ email: 1 }, { unique: true, name: 'uniq_email' });
  await client.close();
  ok('seeded 2 collections through the real driver');

  const conn = {
    type: 'mongodb', host: '127.0.0.1', port,
    database: 'shop', username: '', password: '', ssl: false,
  };

  // ── connect ───────────────────────────────────────────────────────────────
  const t = await testConnection(conn);
  t.success ? ok('testConnection') : bad('testConnection', t.error);
  if (!t.success) return;
  if (t.version) console.log('        server: ' + String(t.version).slice(0, 50));

  // ── introspection ─────────────────────────────────────────────────────────
  const intro = await introspectSchema(conn);
  if (!intro.success) { bad('introspectSchema', intro.error); return; }
  ok('introspectSchema');

  const tables = intro.tables || [];
  const customers = tables.find((t2) => t2.name === 'customers');
  const orders = tables.find((t2) => t2.name === 'orders');

  tables.length >= 2 ? ok(`collections discovered: ${tables.map((x) => x.name).join(', ')}`)
                     : bad('collection discovery', JSON.stringify(tables.map((x) => x.name)));

  // Mongo has no schema, so the driver infers one by sampling. That inference
  // is the whole feature — check it actually found the fields and their types.
  const cols = customers?.columns || [];
  cols.length >= 3 ? ok(`inferred ${cols.length} fields: ${cols.map((c) => c.name).join(', ')}`)
                   : bad('field inference', JSON.stringify(cols.map((c) => c.name)));

  const emailCol = cols.find((c) => c.name === 'email');
  emailCol ? ok(`inferred type for email: ${emailCol.type}`) : bad('email inference', 'field missing');

  const nested = cols.find((c) => c.name === 'profile' || c.name.startsWith('profile'));
  nested ? ok(`nested document surfaced as: ${nested.name} (${nested.type})`)
         : note('nested documents are not surfaced as fields (profile.city absent)');

  const arr = cols.find((c) => c.name === 'tags');
  arr ? ok(`array field surfaced as: ${arr.type}`) : note('array fields are not surfaced');

  const idx = (customers?.indices || []).find((i) => i.name === 'uniq_email');
  idx ? ok(`index discovered: ${idx.name} (unique=${idx.unique}, columns=${JSON.stringify(idx.columns)})`)
      : bad('index discovery', JSON.stringify((customers?.indices || []).map((i) => i.name)));
  (customers?.uniques || []).some((u) => u.columns.includes('email'))
    ? ok('unique index promoted to a uniques entry')
    : bad('uniques', JSON.stringify(customers?.uniques));
  cols.find((c) => c.name === 'email')?.isUnique
    ? ok('the email column is flagged unique from its index')
    : bad('column isUnique', 'email not flagged');

  typeof customers?.rowCount === 'number'
    ? ok(`document count read: ${customers.rowCount}`)
    : note('document counts are not surfaced (rowCount is ' + customers?.rowCount + ')');

  // ── query execution ───────────────────────────────────────────────────────
  const q = async (text, label, ro = true) => {
    const r = await executeQuery(conn, text, { readOnly: ro });
    if (!r.success) { bad(label, String(r.error).slice(0, 110)); return null; }
    ok(`${label} -> ${(r.rows || []).length} rows, fields [${(r.fields || []).join(', ')}]`);
    return r;
  };

  const found = await q(JSON.stringify({ find: 'customers', limit: 5 }), 'command document: find');
  if (found) {
    const flat = JSON.stringify(found.rows[0] || {});
    flat.includes('[object Object]')
      ? bad('BSON serialisation', 'a value stringified to [object Object]')
      : ok('BSON serialises cleanly: ' + flat.slice(0, 90));
  }

  await q('db.customers.find({"name":"Ada"})', 'shorthand: db.coll.find(filter)');
  await q('db.customers.find({}).limit(2).sort({"name":1})', 'shorthand with .limit().sort()');
  await q(JSON.stringify({ find: 'customers', filter: { tags: 'vip' } }), 'filter matches an array member');
  await q(JSON.stringify({ count: 'customers' }), 'count');
  await q(JSON.stringify({ distinct: 'customers', key: 'name' }), 'distinct');
  await q(JSON.stringify({ aggregate: 'orders', pipeline: [{ $group: { _id: null, total: { $sum: '$qty' } } }] }),
          'aggregate with $group');

  const dec = await q(JSON.stringify({ find: 'orders', limit: 2 }), 'Long and Decimal128 round-trip');
  if (dec) {
    const r0 = dec.rows[0] || {};
    // A small Long arrives as a plain number (the driver promotes it), which is
    // correct and loses nothing.
    ['string', 'number'].includes(typeof r0.cents)
      ? ok(`small Long -> ${typeof r0.cents} ${r0.cents}`) : bad('Long', JSON.stringify(r0.cents));
    typeof r0.price === 'string' ? ok(`Decimal128 serialised as string: ${r0.price}`) : bad('Decimal128', JSON.stringify(r0.price));
    typeof r0._id === 'string' ? ok('ObjectId serialised as string') : bad('ObjectId', JSON.stringify(r0._id));
  }

  const big = await q(JSON.stringify({ find: 'orders', filter: { sku: 'C-3' } }), 'Long beyond 2^53');
  if (big && big.rows[0]) {
    const v = String(big.rows[0].cents);
    v === '9007199254740993'
      ? ok('a Long past 2^53 keeps every digit: ' + v)
      : bad('large Long precision', `stored 9007199254740993, read back ${v}`);
  }

  // ── the read-only guard must actually hold ────────────────────────────────
  const blocked = await executeQuery(conn,
    JSON.stringify({ deleteMany: 'customers', filter: {} }), { readOnly: true });
  if (blocked.success) bad('read-only guard', 'a deleteMany ran on a read-only connection!');
  else ok('read-only guard blocks deleteMany: ' + String(blocked.error).slice(0, 60));

  // ...and writes must work when they are allowed.
  const wrote = await executeQuery(conn,
    JSON.stringify({ insertOne: 'customers', document: { email: 'd@example.com', name: 'Edsger' } }),
    { readOnly: false });
  wrote.success ? ok(`insertOne with writes enabled (affected ${wrote.affected})`)
                : bad('insertOne', wrote.error);
  const after = await executeQuery(conn, JSON.stringify({ count: 'customers' }), { readOnly: true });
  after.success && after.rows[0].count === 4
    ? ok('the insert is visible on read-back (4 documents)')
    : bad('read-back', JSON.stringify(after.rows));

  // ── a bad query must teach, not just fail ─────────────────────────────────
  const nonsense = await executeQuery(conn, 'SELECT * FROM customers', { readOnly: true });
  if (nonsense.success) bad('SQL rejection', 'SQL was accepted by a Mongo connection');
  else if (/no sql/i.test(nonsense.error)) ok('SQL is rejected with an explanation');
  else bad('SQL rejection message', String(nonsense.error).slice(0, 80));
}

/**
 * The session monitor and the dashboard, through the real routes, against a real
 * single server and a real replica set (transactions exist only on the latter).
 */
async function monitor() {
  console.log('\nSession monitor and dashboard');
  const dir = mkdtempSync(join(tmpdir(), 'verify-mongo-app-'));
  process.env.DB_PATH = join(dir, 'app.db');
  const { default: express } = await import('express');
  const { getDb } = await import('../server/db.js');
  const app = express();
  app.use(express.json());
  app.use('/admin', (await import('../server/routes/admin.js')).default);
  const http = await new Promise((r) => { const h = app.listen(0, '127.0.0.1', () => r(h)); });
  const post = async (path, body) => (await fetch(`http://127.0.0.1:${http.address().port}/admin${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).json();
  const { MongoClient } = await import('mongodb');
  const { MongoMemoryReplSet } = await import('mongodb-memory-server');

  for (const [label, start] of [['single server', () => MongoMemoryServer.create()], ['replica set', () => MongoMemoryReplSet.create({ replSet: { count: 1 } })]]) {
    const server = await start();
    const port = Number(new URL(server.getUri()).port);
    const client = await new MongoClient(`mongodb://127.0.0.1:${port}/?directConnection=true`, { appName: 'verify-app' }).connect();
    const db = client.db('shop');
    const check = async (what, pass, detail) => (pass ? ok(`${label}: ${what}`) : bad(`${label}: ${what}`, JSON.stringify(detail)?.slice(0, 600)));
    const until = async (fn) => {
      for (let i = 0; i < 50; i++) { const got = await fn(); if (got) return got; await new Promise((r) => { setTimeout(r, 100); }); }
      return null;
    };
    try {
      await db.collection('orders').insertMany([{ n: 1 }, { n: 2 }]);
      await db.collection('customers').insertOne({ n: 1 });
      await db.createCollection('recent', { viewOn: 'orders', pipeline: [] });
      const connectionId = Number(getDb().prepare('INSERT INTO connections (name, type, host, port, database) VALUES (?, ?, ?, ?, ?)')
        .run(label, 'mongodb', '127.0.0.1', port, 'shop').lastInsertRowid);
      const sessions = async () => (await post('/sessions', { connectionId }));

      const idle = await sessions();
      await check('an idle server lists no session, neither its own threads nor this question', idle.success && idle.sessions.length === 0, idle);

      // A query that runs until somebody ends it.
      const slow = db.collection('orders').findOne({ $where: 'sleep(20000) || true' }).then(() => 'ran', (e) => e.codeName || e.message);
      const running = await until(async () => (await sessions()).sessions?.find((s) => /\$where/.test(s.query || '')));
      await check('a running query is listed with its id, database, text and program',
        !!running && running.pid != null && running.database === 'shop' && running.state === 'active' && running.application === 'verify-app', running || await sessions());

      const busy = await post('/metrics', { connectionId });
      const m = busy.metrics || {};
      await check('the dashboard has sessions, size, collections, cache, longest query and version',
        busy.success && m.sessions.total > 0 && m.dbSizeBytes > 0 && m.tableCount === 2 && /^MongoDB \d/.test(m.version) && m.longestQuerySec >= 0 && m.cacheHitPct != null, busy);
      await check(label === 'replica set' ? 'commits and rollbacks are counted' : 'no transaction counter on a server that cannot run transactions',
        label === 'replica set' ? m.xact && m.xact.commits != null : m.xact === null, m.xact);

      process.env.ALLOW_DB_WRITES = '0';
      const refused = await post('/kill', { connectionId, pid: running?.pid });
      process.env.ALLOW_DB_WRITES = '1';
      await check('read-only mode refuses to end it, and it keeps running',
        refused.success === false && /read-only/i.test(refused.error) && !!(await sessions()).sessions.find((s) => s.pid === running?.pid), refused);
      const killed = await post('/kill', { connectionId, pid: running?.pid });
      const how = await slow;
      await check('ending it interrupts the query', killed.success === true && /Interrupted/i.test(how), { killed, how });

      // A write that is really waiting for a lock: the server holds them all.
      await client.db('admin').command({ fsync: 1, lock: true });
      let write;
      try {
        write = db.collection('orders').insertOne({ n: 3 }).then(() => 'ran', (e) => e.message);
        const waiting = await until(async () => (await sessions()).sessions?.find((s) => s.state === 'waiting for lock'));
        await check('an operation waiting for a lock is marked as waiting', !!waiting && waiting.database === 'shop', waiting || await sessions());
      } finally { await client.db('admin').command({ fsyncUnlock: 1 }); }
      await check('and it completes once the lock is gone', (await write) === 'ran', await write);

      if (label === 'replica set') {
        const session = client.startSession();
        try {
          session.startTransaction();
          await db.collection('orders').insertOne({ n: 4 }, { session });
          const open = (await sessions()).sessions.find((s) => s.state === 'idle in transaction');
          await check('a transaction left open is listed, without an id to end', !!open && open.pid === null, open || await sessions());
          await session.abortTransaction();
        } finally { await session.endSession(); }
      }
    } finally {
      await client.close();
      await server.stop();
    }
  }
  http.closeAllConnections();
  http.close();
  getDb().close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

main()
  .then(monitor)
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (mongod) await mongod.stop(); } catch { /* already down */ }
    console.log(failures ? `\n${failures} FAILURE(S)` : '\nAll MongoDB live checks passed (NOTEs are findings, not failures).');
    process.exit(failures ? 1 : 0);
  });
