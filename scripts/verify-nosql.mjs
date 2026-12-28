/**
 * verify-nosql.mjs — the engines without SQL against REAL servers.
 *
 *   node scripts/verify-nosql.mjs [mongodb|redis|elastic|opensearch|cassandra|neo4j]
 *
 * Where each server is comes from PLC_NOSQL_<NAME>, an address with sign-in and
 * database: redis://user:password@127.0.0.1:6379/0. Several, separated by
 * spaces, are all checked: other versions, or other products that speak the same
 * language. There is no default address on purpose: a database already running
 * on this computer belongs to somebody. A missing variable is a failure, never
 * a skip. MongoDB needs none; mongodb-memory-server starts its own.
 *
 * Everything goes through the app's own API, on throwaway app servers: one that
 * may write and one that may not. Test data is called plc_nosql* and is dropped
 * at the end.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../test/helpers/gateServer.mjs';
import { allTables, buildRelationalSchema } from '../src/utils/relationalModel.js';

const dir = mkdtempSync(join(tmpdir(), 'plc-nosql-'));
const [rw, ro] = await Promise.all([true, false].map((writes) => startServer({ appDb: join(dir, `${writes}.db`), writes })));
// For this script's own requests, not the app's: test servers sign their certificates themselves.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';

const need = (name) => {
  const v = process.env[`PLC_NOSQL_${name}`];
  if (!v) throw new Error(`PLC_NOSQL_${name} is not set, so ${name} was not tested`);
  return v.trim().split(/\s+/).map((a) => new URL(a));
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const j = (v) => JSON.stringify(v)?.slice(0, 400);

/** One database, connected in both app servers. */
async function connect(type, url, extra = {}) {
  const body = {
    name: `${type} ${url.port}`, type, host: url.hostname, port: Number(url.port),
    database: decodeURIComponent(url.pathname.slice(1)), username: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    ssl: /^(https|rediss):$/.test(url.protocol), ...extra,
  };
  const [a, b] = await Promise.all([rw, ro].map((s) => s.call('POST', '/connections', body)));
  const post = (s, id) => async (path, rest = {}) => (await s.call('POST', path, { connectionId: id, ...rest })).json;
  const write = post(rw, a.json.id);
  const read = post(ro, b.json.id);
  return {
    read, write, writeId: a.json.id,
    test: async () => (await ro.call('POST', `/connections/test/${b.json.id}`)).json,
    schema: () => read('/schema/introspect'),
    query: (sql) => read('/query', { sql }),
    run: async (sql) => { const r = await write('/query', { sql, allowWrite: true }); if (!r.success) throw new Error(`${sql.slice(0, 80)}: ${r.error}`); return r; },
    rows: (table, rest) => read('/data/rows', { table, ...rest }),
    exportCsv: async (sql) => (await ro.call('GET', `/export/stream?${new URLSearchParams({ connectionId: b.json.id, sql, format: 'csv' })}`)).text,
  };
}

/** Collects checks; each one says what it saw when it fails. */
function checker(name) {
  let n = 0;
  const failed = [];
  return {
    ok(what, pass, saw) { n++; if (!pass) failed.push(`${what} — saw ${j(saw)}`); },
    done() {
      failed.forEach((f) => console.log(`${name}: FAILED ${f}`));
      if (!failed.length) console.log(`${name}: all ${n} checks passed`);
      return failed.length === 0;
    },
  };
}

/* ── The same three rows and the same 20,050 in every engine ───────────── */

const T = 'plc_nosql_typed';
const BIG = 'plc_nosql_big';
const MANY = 20050;   // more than one page of a copy (20,000), and than Elasticsearch gives at once (10,000)
const U = ['3f2b8c1e-0000-4000-8000-000000000001', '3f2b8c1e-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000003'];
const ROWS = [
  { u: U[0], name: "Ann O'Hara", qty: 5, price: 19.99, ok: true, at: new Date('2026-01-01T10:00:00Z'), maybe: 'x' },
  { u: U[1], name: 'Bob "the" 50% \\ (b)', qty: 40, price: 2, ok: false, at: new Date('2026-01-02T10:00:00Z') },
  { u: U[2], name: 'Cem', qty: 300, price: 0.5, ok: true, at: new Date('2026-02-01T10:00:00Z') },
];
const many = () => Array.from({ length: MANY }, (_x, n) => ({ n, word: `w${n % 7}` }));

/** What DataModal.jsx asks for when text is typed above a column. */
const gridOp = (table, name) => {
  const column = allTables(buildRelationalSchema({ tables: [table] }))[0].columns.find((c) => c.name === name);
  return /char|text|string|symbol|uuid|json|date|time|enum|bytea|clob|xml|inet|cidr|name|bit/i.test(column?.type) ? 'LIKE' : '=';
};

/** Connecting, and what is said when that fails. */
async function connecting(ok, type, url, c) {
  const r = await c.test();
  ok('connects and names the version', r.success, r);
  if (url.password) {
    const wrong = await (await connect(type, url, { password: 'not-it' })).test();
    ok('a wrong password is reported as that', !wrong.success && wrong.diagnostics?.code === 'AUTH_FAILED', wrong);
  }
  const nobody = await (await connect(type, new URL(`${url.protocol}//127.0.0.1:1${url.pathname}`))).test();
  ok('nothing listening is reported as that', !nobody.success && nobody.diagnostics?.code === 'CONN_REFUSED', nobody);
}

/** The grid on the three rows. `sorts: false` where the engine cannot sort text. */
async function grid(ok, c, table) {
  const at = { schema: table.schema };
  // Some engines sort text by its form in the index; numbers sort everywhere.
  const see = async (filters, more) => { const r = await c.rows(T, { ...at, filters, orderBy: 'qty', orderDir: 'ASC', ...more }); return r.success ? `${r.rows.map((x) => x.name.slice(0, 3)).join()}/${r.total}` : r.error; };
  const is = async (what, filters, wanted, more) => { const saw = await see(filters, more); ok(what, saw === wanted, { saw, wanted }); };
  const f = (col, op, value) => [{ col, op, value }];

  for (const [col, value, wanted] of [['name', "o'hara", 'Ann/1'], ['name', '50%', 'Bob/1'], ['at', '2026-01-02', 'Bob/1'], ['qty', '40', 'Bob/1'], ['ok', 'true', 'Ann,Cem/2'], ['u', U[1], 'Bob/1']]) {
    const op = gridOp(table, col);
    if (/^(name|at)$/.test(col)) ok(`the grid searches inside ${col}`, op === 'LIKE', table.columns.find((x) => x.name === col));
    await is(`grid: ${value} typed above ${col}`, f(col, op, op === 'LIKE' ? `%${value}%` : value), wanted);
  }
  await is('text =', f('name', '=', "Ann O'Hara"), 'Ann/1');
  await is('text !=', f('name', '!=', "Ann O'Hara"), 'Bob,Cem/2');
  await is('text <', f('name', '<', 'B'), 'Ann/1');
  await is('text >', f('name', '>', 'C'), 'Cem/1');
  await is('number =', f('qty', '=', '40'), 'Bob/1');
  await is('number = with a fraction', f('price', '=', '19.99'), 'Ann/1');
  await is('number !=', f('qty', '!=', '40'), 'Ann,Cem/2');
  await is('number < is not compared as text', f('qty', '<', '300'), 'Ann,Bob/2');
  await is('number >', f('qty', '>', '5'), 'Bob,Cem/2');
  await is('number <=', f('qty', '<=', '40'), 'Ann,Bob/2');
  await is('date <', f('at', '<', '2026-01-02'), 'Ann/1');
  await is('date >', f('at', '>', '2026-01-02T00:00:00Z'), 'Bob,Cem/2');
  await is('boolean !=', f('ok', '!=', 'true'), 'Bob/1');
  await is('uuid !=', f('u', '!=', U[1]), 'Ann,Cem/2');
  await is('IS NULL', f('maybe', 'IS NULL'), 'Bob,Cem/2');
  await is('IS NOT NULL', f('maybe', 'IS NOT NULL'), 'Ann/1');
  await is('a missing value is not "different"', f('maybe', '!=', 'y'), 'Ann/1');
  await is('two filters', [...f('qty', '>', '5'), ...f('ok', '=', 'true')], 'Cem/1');
  for (const text of ["x' OR '1'='1", '"}, "a": {"$gt": ""}', "x') RETURN 1 //", '\\', '*']) await is(`${text} stays a value`, f('name', '=', text), '/0');
  await is('.* in a search stays text', f('name', 'LIKE', '%.*%'), '/0');
  await is('sorts text', [], 'Cem,Bob,Ann/3', { orderBy: 'name', orderDir: 'DESC' });
  await is('sorts dates', [], 'Cem,Bob,Ann/3', { orderBy: 'at', orderDir: 'DESC' });
  await is('sorts numbers', [], 'Cem,Bob,Ann/3', { orderBy: 'qty', orderDir: 'DESC' });
  await is('a first page', [], 'Ann,Bob/3', { pageSize: 2 });
  await is('and the second', [], 'Cem/3', { page: 1, pageSize: 2 });

  const [ann] = (await c.rows(T, { ...at, orderBy: 'qty', orderDir: 'ASC' })).rows || [];
  ok('shows values as people write them', ann?.name === "Ann O'Hara" && ann.qty === 5 && Number(ann.price) === 19.99 && ann.ok === true && /^2026-01-01T10:00:00/.test(ann.at) && ann.u === U[0], ann);
}

/** The grid on many rows: every page once, and a copy with every row once. */
async function large(ok, c, table, columns) {
  const key = table.primaryKey[0];
  const page = (n) => c.rows(table.name, { schema: table.schema, page: n, pageSize: 1000, withCount: n === 0, ...(key ? { orderBy: key, orderDir: 'ASC' } : {}) });
  const first = await page(0);
  ok('pages a large table', first.rows?.length === 1000, first.error || first.rows?.length);
  const seen = new Set(first.rows?.map((r) => r[columns.n]));
  for (const n of [1, 9, 10, 19, 20]) for (const r of (await page(n)).rows || []) seen.add(r[columns.n]);
  ok('no row is on two pages', seen.size === 5050, seen.size);

  const lite = (await rw.call('POST', '/connections', { name: 'copy', type: 'sqlite', filepath: join(dir, `${Math.random()}.db`) })).json.id;
  const sql = async (text) => (await rw.call('POST', '/query', { connectionId: lite, sql: text, allowWrite: true })).json;
  await sql('CREATE TABLE b (n INTEGER, word TEXT)');
  const copied = (await rw.call('POST', '/data/transfer', { sourceConnectionId: c.writeId, sourceSchema: table.schema, sourceTable: table.name, targetConnectionId: lite, targetTable: 'b', columnMap: { [columns.n]: 'n', [columns.word]: 'word' } })).json;
  const there = await sql('SELECT count(*) AS a, count(DISTINCT n) AS b, count(DISTINCT word) AS c FROM b');
  ok('every row is copied out once', copied.copied === MANY && j(there.rows?.[0]) === j({ a: MANY, b: MANY, c: 7 }), { copied, there });
  const back = (await rw.call('POST', '/data/transfer', { sourceConnectionId: lite, sourceTable: 'b', targetConnectionId: c.writeId, targetSchema: table.schema, targetTable: table.name, columnMap: { n: columns.n } })).json;
  ok('copying into it is refused in words', !back.success && /cannot be copied into/.test(back.error), back);
}

/** Every type into a table that exists, and out as a file. `lists` are columns with objects or lists in them. */
async function types(ok, c, table, all, lists = []) {
  const lite = (await rw.call('POST', '/connections', { name: 'types', type: 'sqlite', filepath: join(dir, `${Math.random()}.db`) })).json.id;
  const sql = async (text) => (await rw.call('POST', '/query', { connectionId: lite, sql: text, allowWrite: true })).json;
  const columns = ['name', 'qty', 'price', 'ok', 'at', 'maybe', ...lists];
  await sql(`CREATE TABLE b (name TEXT, qty INTEGER, price REAL, ok INTEGER, at TEXT, maybe TEXT${lists.map((x) => `, "${x}" TEXT`).join('')})`);
  const r = (await rw.call('POST', '/data/transfer', { sourceConnectionId: c.writeId, sourceSchema: table.schema, sourceTable: T, targetConnectionId: lite, targetTable: 'b', columnMap: Object.fromEntries(columns.map((x) => [x, x])) })).json;
  const [ann, bob] = (await sql('SELECT * FROM b ORDER BY qty')).rows || [];
  ok('every type is copied out', r.copied === 3 && ann.name === ROWS[0].name && ann.price === 19.99 && ann.ok === 1 && /^2026-01-01T10:00:00/.test(ann.at) && ann.maybe === 'x' && bob.ok === 0 && bob.maybe === null && lists.every((x) => typeof JSON.parse(ann[x]) === 'object'), { r, ann, bob });
  const csv = await c.exportCsv(all);
  ok('exports quotes, objects and lists as they are', lines(csv) === 3 && csv.includes('"Bob ""the"" 50% \\ (b)"') && !csv.includes('[object'), csv);
}

/** A whole table, with its structure, into SQLite. */
async function structure(ok, c, table) {
  const lite = (await rw.call('POST', '/connections', { name: 'whole', type: 'sqlite', filepath: join(dir, `${Math.random()}.db`) })).json.id;
  const r = (await rw.call('POST', '/data/transfer-schema', { sourceConnectionId: c.writeId, sourceSchema: table.schema, targetConnectionId: lite, tables: [T], includeData: true })).json;
  const there = (await rw.call('POST', '/query', { connectionId: lite, sql: `SELECT name, qty, price, ok, at, typeof(qty) AS t FROM ${T} ORDER BY qty` })).json;
  const [ann] = there.rows || [];
  ok('a table is copied out with its structure', r.success && there.rows?.length === 3 && ann.name === "Ann O'Hara" && ann.qty === 5 && ann.t === 'integer' && ann.price === 19.99 && ann.ok === 1 && /^2026-01-01T10:00:00/.test(ann.at), { r, there });
}

/** An edit in the grid is refused in words. */
async function noEdits(ok, c, table, column) {
  const at = { schema: table.schema, table: table.name };
  for (const [path, rest] of [['insert', { values: { [column]: 'z' } }], ['update', { pk: { [column]: 'a' }, changes: { [column]: 'z' } }], ['delete', { pk: { [column]: 'a' } }], ['bulk-insert', { columns: [column], rows: [['z']] }]]) {
    const r = await c.write(`/data/${path}`, { ...at, ...rest });
    ok(`the grid's ${path} is refused in words`, !r.success && /cannot be edited/.test(r.error), r);
  }
}

/** Reads run and writes do not, on the server that may not write. `count` proves that nothing changed. */
async function readOnly(ok, c, { reads, writes, count }) {
  const before = await count();
  for (const text of reads) { const r = await c.query(text); ok(`read-only runs ${text.slice(0, 60)}`, r.success, r); }
  for (const text of writes) { const r = await c.query(text); ok(`read-only refuses ${text.slice(0, 60)}`, r.code === 'READ_ONLY', r); }
  const after = await count();
  ok('and nothing changed', j(before) === j(after) && before !== undefined, { before, after });
}

const tableOf = async (ok, c, name = T) => {
  const s = await c.schema();
  const table = s.tables?.find((x) => x.name === name);
  ok(`lists ${name}`, !!table, s.error || s.tables?.map((x) => x.name));
  if (!table) throw new Error(`${name} was not listed, so the rest was not checked`);
  return table;
};
const lines = (csv) => csv.trim().split('\n').length - 1;

const CHECKS = {
  async mongodb(t) {
    const { MongoMemoryServer } = await import('mongodb-memory-server');
    const { MongoClient, Decimal128, Long, UUID, ObjectId } = await import('mongodb');
    const mongod = await MongoMemoryServer.create({ auth: { enable: true, customRootName: 'plc', customRootPwd: 'root-pw' } });
    const at = new URL(mongod.getUri());
    const admin = await new MongoClient(`mongodb://plc:root-pw@127.0.0.1:${at.port}/?authSource=admin`).connect();
    try {
      const db = admin.db('plc_nosql');
      // One user is kept in "admin", as usual, and one in the database itself.
      await db.command({ createUser: 'local', pwd: 'local-pw', roles: ['readWrite'] });
      const id = new ObjectId();
      await db.collection(T).insertMany(ROWS.map((r, i) => ({ ...r, u: new UUID(r.u), ...(i === 0 ? { who: { city: 'Van', n: [1] }, tags: ['a', 'b'] } : {}), ...(i === 1 ? { _id: id, big: Long.fromString('9007199254740993'), price: Decimal128.fromString('2.00') } : {}) })));
      await db.collection(BIG).insertMany(many());
      await db.createCollection('plc_nosql_view', { viewOn: T, pipeline: [] });

      const url = new URL(`mongodb://plc:root-pw@127.0.0.1:${at.port}/plc_nosql`);
      const c = await connect('mongodb', url);
      await connecting(t.ok, 'mongodb', url, c);
      t.ok('a user of the database itself signs in', (await (await connect('mongodb', url, { username: 'local', password: 'local-pw' })).test()).success, 'refused');
      const table = await tableOf(t.ok, c);
      const names = (await c.schema()).tables.map((x) => x.name).sort().join();
      t.ok('lists the collections and not its own', names === `${BIG},${T},plc_nosql_view`, names);
      await grid(t.ok, c, table);
      const one = async (col, value) => (await c.rows(T, { filters: [{ col, op: '=', value }] })).rows;
      t.ok('finds a document by its ObjectId', (await one('_id', String(id)))?.[0]?.qty === 40, await one('_id', String(id)));
      t.ok('finds a number of 64 bits exactly', (await one('big', '9007199254740993'))?.length === 1 && (await one('big', '9007199254740992'))?.length === 0, await one('big', '9007199254740992'));
      t.ok('finds a decimal', (await one('price', '2'))?.length === 1, await one('price', '2'));
      const big = await tableOf(t.ok, c, BIG);
      await large(t.ok, c, big, { n: 'n', word: 'word' });
      await structure(t.ok, c, table);
      await types(t.ok, c, table, j({ find: T }), ['who', 'tags']);
      await noEdits(t.ok, c, table, 'name');
      t.ok('exports what the query asks for', lines(await c.exportCsv(j({ find: BIG, limit: 50000 }))) === MANY, 'fewer');
      await readOnly(t.ok, c, {
        count: async () => (await c.query(j({ countDocuments: T }))).rows?.[0]?.count,
        reads: [j({ find: T, filter: { name: 'deleteMany drop $out' } }), `db.${T}.find({"name":"insertOne"})`, j({ aggregate: T, pipeline: [{ $match: { name: '$merge' } }] })],
        writes: [j({ insertOne: T, document: { a: 1 } }), j({ deleteMany: T, filter: {} }), `db.${T}.deleteMany({})`, j({ aggregate: T, pipeline: [{ $out: 'plc_nosql_x' }] }), j({ aggregate: T, pipeline: [{ $merge: 'plc_nosql_x' }] })],
      });
    } finally { await admin.close(); await mongod.stop(); }
  },

  async redis(t) {
    const { createClient } = await import('redis');
    await Promise.all(need('REDIS').map(async (url) => {
      const c = await connect('redis', url);
      const ok = (what, pass, saw) => t.ok(`${url.port}: ${what}`, pass, saw);
      const raw = createClient({ RESP: 2, username: decodeURIComponent(url.username) || undefined, password: decodeURIComponent(url.password), socket: { host: url.hostname, port: Number(url.port), ...(url.protocol === 'rediss:' ? { tls: true, rejectUnauthorized: false } : {}) } });
      await raw.connect();
      const P = `${T}_${url.port}`;   // one server may be checked on two ports
      const B = `${BIG}_${url.port}`;
      const drop = async () => { for await (const keys of raw.scanIterator({ MATCH: `*${url.port}*`, COUNT: 1000 })) if (keys.length) await raw.del(keys); };
      await drop();
      try {
        for (const args of [['SET', `${P}:text`, "Ann O'Hara"], ['SET', `${P}:a key`, 'say "hi"', 'EX', '5000'], ['SET', `${P}:DEL`, '42'], ['HSET', `${P}:hash`, 'a', '1', 'b', 'two'], ['RPUSH', `${P}:list`, 'x', 'y'],
          ['SADD', `${P}:set`, 'm'], ['ZADD', `${P}:zset`, '1.5', 'm', '10', 'n'], ['XADD', `${P}:stream`, '1-1', 'f', 'v'], ['SET', `:1:${P}`, 'django'], ['SET', `${P}*x:1`, 'glob'], ['SET', `${P}`, 'no namespace']]) await raw.sendCommand(args);
        for (let i = 0; i < MANY; i += 5000) { const m = raw.multi(); for (let n = i; n < Math.min(MANY, i + 5000); n++) m.set(`${B}:${n}`, `w${n % 7}`); await m.exec(); }

        await connecting(ok, 'redis', url, c);
        const table = await tableOf(ok, c, P);
        ok('counts the keys of a namespace', table.rowCount === 8, table.rowCount);
        ok('the grid searches inside keys and values', gridOp(table, 'key') === 'LIKE' && gridOp(table, 'value') === 'LIKE' && gridOp(table, 'ttl') === '=', table.columns);
        const see = async (rest, name = P) => { const r = await c.rows(name, { schema: table.schema, orderBy: 'key', orderDir: 'ASC', ...rest }); return r.success ? `${r.rows.map((x) => x.key.replace(`${P}:`, '')).join()}/${r.total}` : r.error; };
        const is = async (what, rest, wanted, name) => { const saw = await see(rest, name); ok(what, saw === wanted, { saw, wanted }); };
        const f = (col, op, value) => ({ filters: [{ col, op, value }] });
        await is('shows a namespace', {}, 'DEL,a key,hash,list,set,stream,text,zset/8');
        await is('pages it', { page: 1, pageSize: 3 }, 'list,set,stream/8');
        await is('sorts by key', { orderDir: 'DESC', pageSize: 2 }, 'zset,text/8');
        await is('finds a key', f('key', 'LIKE', '%A KEY%'), 'a key/1');
        await is('finds a value', f('value', 'LIKE', "%o'hara%"), 'text/1');
        await is('finds a value inside a hash', f('value', 'LIKE', '%two%'), 'hash/1');
        await is('value =', f('value', '=', 'say "hi"'), 'a key/1');
        await is('type =', f('type', '=', 'zset'), 'zset/1');
        await is('type !=', f('type', '!=', 'string'), 'hash,list,set,stream,zset/5');
        await is('ttl >', f('ttl', '>', '4000'), 'a key/1');
        await is('ttl IS NOT NULL', f('ttl', 'IS NOT NULL'), 'a key/1');
        await is('ttl IS NULL', f('ttl', 'IS NULL'), 'DEL,hash,list,set,stream,text,zset/7');
        await is('sorts by type', { orderBy: 'type', orderDir: 'DESC', pageSize: 1 }, 'zset/8');
        await is('a * in a filter stays text', f('key', '=', `${P}:*`), '/0');
        await is('a * in a namespace stays text', {}, `${P}*x:1/1`, `${P}*x`);
        await is("finds Django's keys", f('key', 'LIKE', `%${P}%`), `:1:${P}/1`, ':1');
        ok('finds a key without a namespace', (await c.rows('(root)', f('key', '=', P))).rows?.[0]?.value === 'no namespace', await c.rows('(root)', f('key', '=', P)));
        const values = Object.fromEntries((await c.rows(P, { schema: table.schema })).rows?.map((r) => [r.type, r.value]) || []);
        ok('shows the value of every type', values.list === '["x","y"]' && values.set === '["m"]' && /"two"/.test(values.hash) && /1\.5/.test(values.zset) && /1-1/.test(values.stream), values);

        await large(ok, c, await tableOf(ok, c, B), { n: 'key', word: 'value' });
        await noEdits(ok, c, table, 'key');
        const q = async (text) => { const r = await c.query(text); return r.success ? j(r.rows) : r.error; };
        ok('runs a command with quotes', await q(`GET "${P}:a key"`) === j([{ result: 'say "hi"' }]) && await q(`GET '${P}:text'`) === j([{ result: "Ann O'Hara" }]), await q(`GET "${P}:a key"`));
        ok('shows a hash as fields and values', await q(`HGETALL ${P}:hash`) === j([{ field: 'a', value: '1' }, { field: 'b', value: 'two' }]), await q(`HGETALL ${P}:hash`));
        ok('shows a sorted set with its scores', await q(`ZRANGE ${P}:zset 0 -1 WITHSCORES`) === j([{ member: 'm', score: 1.5 }, { member: 'n', score: 10 }]), await q(`ZRANGE ${P}:zset 0 -1 WITHSCORES`));
        ok('exports every key of a pattern', lines(await c.exportCsv(`SCAN ${B}:*`)) === MANY, 'fewer');
        ok('says what is wrong with a command', /unknown command/i.test((await c.write('/query', { sql: 'NOSUCH x', allowWrite: true })).error), await c.write('/query', { sql: 'NOSUCH x', allowWrite: true }));
        await c.run(`SET "${P}:new" "one two"`);
        ok('a write runs where writes are allowed', await raw.get(`${P}:new`) === 'one two', await raw.get(`${P}:new`));
        await raw.del(`${P}:new`);
        await readOnly(ok, c, {
          count: () => raw.get(`${P}:DEL`),
          reads: [`GET ${P}:DEL`, `EXISTS "SET FLUSHALL"`, `OBJECT ENCODING ${P}:hash`, `LRANGE ${P}:list 0 -1`, 'INFO server', 'DBSIZE'],
          writes: [`SET ${P}:DEL 1`, `del ${P}:DEL`, `"DEL" ${P}:DEL`, `GETSET ${P}:DEL 1`, `INCR ${P}:DEL`, `SORT ${P}:list STORE ${P}:DEL`, `EXPIRE ${P}:DEL 1`, 'FLUSHALL', `EVAL "return redis.call('DEL', KEYS[1])" 1 ${P}:DEL`, 'CONFIG SET maxmemory 1', `RENAME ${P}:DEL x`, `BITFIELD ${P}:DEL SET u8 0 1`, 'SHUTDOWN', 'CLIENT KILL TYPE normal'],
        });
      } finally { await drop(); raw.destroy(); }
    }));
  },

  elastic: (t) => search(t, need('ELASTIC')),
  opensearch: (t) => search(t, need('OPENSEARCH')),

  async cassandra(t) {
    const cassandra = (await import('cassandra-driver')).default;
    await Promise.all(need('CASSANDRA').map(async (url) => {
      const ok = (what, pass, saw) => t.ok(`${url.port}: ${what}`, pass, saw);
      const K = 'plc_nosql';
      const raw = new cassandra.Client({ contactPoints: [`${url.hostname}:${url.port}`], policies: { loadBalancing: new cassandra.policies.loadBalancing.RoundRobinPolicy() }, credentials: { username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) }, socketOptions: { readTimeout: 60000 } });
      await raw.connect();
      await raw.execute(`DROP KEYSPACE IF EXISTS ${K}`);
      try {
        for (const cql of [`CREATE KEYSPACE ${K} WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}`,
          `CREATE TYPE ${K}.address (street text, no int)`,
          `CREATE TABLE ${K}.${T} (u uuid PRIMARY KEY, name text, qty int, price decimal, ok boolean, at timestamp, maybe text, big bigint, born date, tags set<text>, "where" frozen<address>, raw blob, ip inet)`,
          `CREATE TABLE ${K}.${BIG} (word text, n int, PRIMARY KEY (n))`,
          `CREATE TABLE ${K}.plc_nosql_two (a text, b int, c timeuuid, d text, PRIMARY KEY ((a, b), c))`,
          `CREATE INDEX ON ${K}.${T} (qty)`]) await raw.execute(cql);
        for (const r of ROWS) await raw.execute(`INSERT INTO ${K}.${T} (u, name, qty, price, ok, at, maybe) VALUES (?, ?, ?, ?, ?, ?, ?)`, [r.u, r.name, r.qty, cassandra.types.BigDecimal.fromString(String(r.price)), r.ok, r.at, r.maybe ?? null], { prepare: true });
        await raw.execute(`UPDATE ${K}.${T} SET big = 9007199254740993, born = '1990-05-06', tags = {'a', 'b'}, "where" = {street: 'Main', no: 5}, raw = 0xcafe, ip = '10.0.0.1' WHERE u = ${U[0]}`);
        await raw.execute(`INSERT INTO ${K}.plc_nosql_two (a, b, c, d) VALUES ('x', 1, now(), 'one')`);
        await raw.execute(`INSERT INTO ${K}.plc_nosql_two (a, b, c, d) VALUES ('y', 1, now(), 'two')`);
        await cassandra.concurrent.executeConcurrent(raw, `INSERT INTO ${K}.${BIG} (n, word) VALUES (?, ?)`, many().map((r) => [r.n, r.word]), { concurrencyLevel: 200, prepare: true });

        const c = await connect('cassandra', url);
        await connecting(ok, 'cassandra', url, c);
        const s = await c.schema();
        ok('lists keyspaces without its own', s.schemas?.includes(K) && !s.schemas.some((x) => /^system/.test(x)), s);
        const table = await tableOf(ok, c);
        ok('knows keys and types', table.primaryKey.join() === 'u' && table.columns[0].name === 'u' && table.columns.find((x) => x.name === 'tags').rawType === 'set<text>', table.columns);
        ok('orders the parts of a key', s.tables.find((x) => x.name === 'plc_nosql_two')?.primaryKey.join() === 'a,b,c', s.tables.find((x) => x.name === 'plc_nosql_two'));
        await grid(ok, c, table);
        const [ann] = (await c.rows(T, { schema: K, filters: [{ col: 'u', op: '=', value: U[0] }] })).rows || [];
        ok('shows every type', ann?.big === '9007199254740993' && ann.born === '1990-05-06' && ann.tags === '["a","b"]' && ann.where === '{"street":"Main","no":5}' && ann.raw === '0xcafe' && ann.ip === '10.0.0.1', ann);
        const two = await c.rows('plc_nosql_two', { schema: K, filters: [{ col: 'a', op: '=', value: 'x' }, { col: 'b', op: '=', value: '1' }] });
        ok('finds a row by a key of two parts', two.rows?.length === 1 && two.rows[0].d === 'one' && two.total === 1, two);
        const half = await c.rows('plc_nosql_two', { schema: K, filters: [{ col: 'b', op: '=', value: '1' }] });
        ok('and by half of it', half.rows?.length === 2, half);
        const inside = await connect('cassandra', url, { database: K });
        ok('opens one keyspace', (await inside.rows(T, {})).rows?.length === 3 && (await inside.query(`SELECT name FROM ${T}`)).rows?.length === 3, await inside.query(`SELECT name FROM ${T}`));
        await large(ok, c, await tableOf(ok, c, BIG), { n: 'n', word: 'word' });
        await structure(ok, c, table);
        await types(ok, c, table, `SELECT * FROM ${K}.${T}`, ['tags', 'where']);
        await noEdits(ok, c, table, 'name');
        ok('exports every row', lines(await c.exportCsv(`SELECT * FROM ${K}.${BIG}`)) === MANY, 'fewer');
        const bad = await c.query(`SELECT nope FROM ${K}.${T}`);
        ok('says what is wrong with a query', !bad.success && /nope/i.test(bad.error), bad);
        await c.run(`INSERT INTO ${K}.${BIG} (n, word) VALUES (-1, 'x')`);
        ok('a write runs where writes are allowed', (await raw.execute(`SELECT * FROM ${K}.${BIG} WHERE n = -1`)).rowLength === 1, 'not there');
        await readOnly(ok, c, {
          count: async () => String((await raw.execute(`SELECT count(*) AS c FROM ${K}.${T}`)).rows[0].c),
          reads: [`SELECT * FROM ${K}.${T} WHERE u = ${U[0]} -- DELETE`, `/* DROP */ SELECT name FROM ${K}.${BIG.replace(BIG, T)}`, `SELECT 'x; DROP TABLE y' FROM ${K}.${T}`.replace("'x; DROP TABLE y'", 'name'), `SELECT * FROM ${K}.plc_nosql_two WHERE a = 'INSERT; DROP' AND b = 1`, 'LIST ROLES'],
          writes: [`INSERT INTO ${K}.${T} (u) VALUES (uuid())`, `TRUNCATE ${K}.${T}`, `-- SELECT\nDELETE FROM ${K}.${T} WHERE u = ${U[0]}`, `-- x\rTRUNCATE ${K}.${T}`, `/* SELECT */ DROP TABLE ${K}.${T}`, `BEGIN BATCH DELETE FROM ${K}.${T} WHERE u = ${U[0]}; APPLY BATCH`, `CREATE ROLE plc_nosql_x`, `// SELECT\nTRUNCATE ${K}.${T}`],
        });
      } finally { await raw.execute(`DROP KEYSPACE IF EXISTS ${K}`); await raw.shutdown(); }
    }));
  },

  async neo4j(t) {
    const neo4j = (await import('neo4j-driver')).default;
    await Promise.all(need('NEO4J').map(async (url) => {
      const ok = (what, pass, saw) => t.ok(`${url.port}: ${what}`, pass, saw);
      const driver = neo4j.driver(`neo4j://${url.host}`, neo4j.auth.basic(decodeURIComponent(url.username), decodeURIComponent(url.password)));
      const run = async (q, p) => { const s = driver.session(); try { return (await s.run(q, p)).records; } finally { await s.close(); } };
      const LABELS = [T, BIG, 'plc_nosql odd`label'];
      const drop = async () => { for (const l of LABELS) await run(`MATCH (n:\`${l.replace(/`/g, '``')}\`) CALL { WITH n DETACH DELETE n } IN TRANSACTIONS OF 5000 ROWS`); };
      await drop();
      try {
        await run(`UNWIND $rows AS r CREATE (n:${T}) SET n = r, n.at = datetime(r.at)`, { rows: ROWS.map((r) => ({ ...r, qty: neo4j.int(r.qty), price: neo4j.types ? r.price : r.price, at: r.at.toISOString() })) });
        await run(`MATCH (a:${T} {qty: 5}), (b:${T} {qty: 40}) SET a.big = 9007199254740993, a.tags = ['red', 'blue'], a.born = date('1990-05-06'), a.spot = point({x: 1, y: 2}) CREATE (a)-[:plc_nosql_knows {since: 2020}]->(b)`);
        await run('CREATE (:`plc_nosql odd``label` {`a b`: 1})');
        await run(`UNWIND range(0, ${MANY - 1}) AS n CREATE (:${BIG} {n: n, word: 'w' + (n % 7)})`);

        const c = await connect('neo4j', url);
        await connecting(ok, 'neo4j', url, c);
        const table = await tableOf(ok, c);
        ok('knows the types of the properties', ['name:text', 'qty:bigint', 'ok:boolean', 'born:date'].every((x) => table.columns.some((y) => `${y.name}:${y.type}` === x)) && table.rowCount === 3, table);
        ok('draws a relationship', table.foreignKeys.some((k) => k.name === 'plc_nosql_knows' && k.refTable === T), table.foreignKeys);
        await grid(ok, c, table);
        const odd = await c.rows('plc_nosql odd`label', { filters: [{ col: 'a b', op: '=', value: '1' }] });
        ok('takes odd names', odd.rows?.length === 1, odd);
        const [ann] = (await c.rows(T, { filters: [{ col: 'tags', op: 'LIKE', value: '%BLUE%' }] })).rows || [];
        ok('finds a word in a list, and shows every type', ann?.big === '9007199254740993' && ann.tags === '["red","blue"]' && ann.born === '1990-05-06' && /1.*2/.test(ann.spot), ann);
        const found = async (col, value) => (await c.rows(T, { filters: [{ col, op: '=', value }] })).rows?.length;
        ok('finds a number of 64 bits exactly, and a day', await found('big', '9007199254740993') === 1 && await found('big', '9007199254740992') === 0 && await found('born', '1990-05-06') === 1, [await found('big', '9007199254740993'), await found('big', '9007199254740992'), await found('born', '1990-05-06')]);
        await large(ok, c, await tableOf(ok, c, BIG), { n: 'n', word: 'word' });
        await structure(ok, c, table);
        await types(ok, c, table, `MATCH (n:${T}) RETURN n.name AS name, n.ok AS ok, n AS n`, ['tags']);
        await noEdits(ok, c, table, 'name');
        const path = await c.query(`MATCH (a:${T})-[r]->(b) RETURN a, r, b.name AS name, count(*) AS c`);
        ok('shows nodes and relationships', path.rows?.[0]?.name === ROWS[1].name && /Ann/.test(path.rows[0].a) && /since/.test(path.rows[0].r) && path.rows[0].c === 1, path);
        ok('exports every row', lines(await c.exportCsv(`MATCH (n:${BIG}) RETURN n.n AS n, n.word AS word`)) === MANY, 'fewer');
        const bad = await c.query('MATCH (n RETURN n');
        ok('says what is wrong with a query', !bad.success && /invalid input/i.test(bad.error), bad);
        await c.run(`CREATE (:${BIG} {n: -1})`);
        ok('a write runs where writes are allowed', (await run(`MATCH (n:${BIG} {n: -1}) RETURN n`)).length === 1, 'not there');
        await readOnly(ok, c, {
          count: async () => [(await run(`MATCH (n:${T}) RETURN count(n) AS c, max(n.qty) AS q`))[0].toObject(), (await run('SHOW INDEXES')).length, (await run('SHOW USERS')).length],
          reads: [`MATCH (n:${T}) WHERE n.name = 'CREATE DELETE SET' RETURN n`, `MATCH (n:${T}) RETURN n.name AS \`REMOVE\` // MERGE`, 'CALL db.labels()', 'SHOW INDEXES', `EXPLAIN CREATE (n:${T})`, "RETURN 'TERMINATE TRANSACTIONS' AS a // CALL dbms.killConnection('x')"],
          writes: [`CREATE (n:${T})`, `MATCH (n:${T}) SET n.qty = 0`, `match (n:${T}) detach delete n`, `MERGE (n:${T} {name: 'new'})`, `MATCH (n:${T}) REMOVE n.qty`, `CREATE INDEX plc_nosql_i FOR (n:${T}) ON (n.name)`, "CREATE USER plc_nosql_x SET PASSWORD 'abcdefgh1'",
            `MATCH (n:${T}) CALL { WITH n SET n.qty = 0 } IN TRANSACTIONS`, `FOREACH (i IN [1] | CREATE (:${T}))`, `CALL db.createLabel('plc_nosql_x')`, "ALTER USER neo4j SET PASSWORD 'abcdefgh1'", "TERMINATE TRANSACTIONS 'neo4j-transaction-0'", "CALL dbms.killConnection('x')", 'CALL `dbms` . `killConnection`("x")', 'CALL db.clearQueryCaches()'],
        });
      } finally { await drop(); await driver.close(); }
    }));
  },
};

/** Elasticsearch and OpenSearch, of any version. */
async function search(t, addresses) {
  await Promise.all(addresses.map(async (url) => {
    const ok = (what, pass, saw) => t.ok(`${url.port}: ${what}`, pass, saw);
    const auth = url.username ? { Authorization: `Basic ${btoa(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`)}` } : {};
    const raw = async (method, path, body) => {
      const r = await fetch(new URL(path, `${url.protocol}//${url.host}`), { method, headers: { 'Content-Type': typeof body === 'string' ? 'application/x-ndjson' : 'application/json', ...auth }, body: typeof body === 'string' ? body : body && JSON.stringify(body) });
      const json = await r.json();
      if ((!r.ok && r.status !== 404) || json.errors) throw new Error(`${method} ${path}: ${j(json)}`);
      return json;
    };
    const STREAM = 'plc_nosql_stream';
    const drop = async () => {
      for (const i of [T, BIG]) await raw('DELETE', `/${i}`);
      await raw('DELETE', `/_data_stream/${STREAM}`);
      await raw('DELETE', '/_index_template/plc_nosql_template');
    };
    await drop();
    try {
      const word = { type: 'text', fields: { keyword: { type: 'keyword', ignore_above: 256 } } };
      await raw('PUT', `/${T}`, { settings: { number_of_replicas: 0 }, mappings: { properties: {
        u: { type: 'keyword' }, name: word, qty: { type: 'integer' }, price: { type: 'scaled_float', scaling_factor: 100 }, ok: { type: 'boolean' }, at: { type: 'date' }, maybe: { type: 'keyword' },
        who: { properties: { city: word, age: { type: 'short' } } }, parts: { type: 'nested', properties: { no: { type: 'integer' } } }, items: { properties: { sku: { type: 'keyword' } } }, spot: { type: 'geo_point' }, other: { type: 'alias', path: 'qty' }, body: { type: 'text' },
      } } });
      const docs = ROWS.map((r, i) => ({ ...r, ...(i ? {} : { who: { city: 'Van', age: 7 }, parts: [{ no: 1 }, { no: 2 }], items: [{ sku: 'a' }, { sku: 'b' }], spot: { lat: 1.5, lon: 2 }, body: 'the quick brown fox' }) }));
      const bulk = (index, list, op = 'index') => raw('POST', `/${index}/_bulk?refresh=true`, list.map((d, i) => `${j({ [op]: op === 'index' ? { _id: `id/${i}` } : {} })}\n${JSON.stringify(d)}\n`).join(''));
      await bulk(T, docs);
      await raw('PUT', `/${BIG}`, { settings: { number_of_replicas: 0 }, mappings: { properties: { n: { type: 'integer' }, word: { type: 'keyword' } } } });
      await bulk(BIG, many());
      await raw('PUT', '/_index_template/plc_nosql_template', { index_patterns: [`${STREAM}*`], data_stream: {}, priority: 500, template: { settings: { number_of_replicas: 0 }, mappings: { properties: { msg: { type: 'keyword' } } } } });
      await bulk(STREAM, [{ '@timestamp': '2026-01-01T00:00:00Z', msg: 'one' }, { '@timestamp': '2026-01-02T00:00:00Z', msg: 'two' }], 'create');

      const c = await connect('elasticsearch', url);
      await connecting(ok, 'elasticsearch', url, c);
      if (url.username && !/^https/.test(url.protocol)) {
        const made = await raw('POST', '/_security/api_key', { name: 'plc_nosql', expiration: '1h' });
        const keyed = await connect('elasticsearch', url, { username: '', password: btoa(`${made.id}:${made.api_key}`) });
        ok('signs in with an API key', (await keyed.test()).success && (await keyed.rows(T, {})).rows?.length === 3, await keyed.test());
        await raw('DELETE', '/_security/api_key', { ids: [made.id] });
      }
      const table = await tableOf(ok, c);
      const names = table.columns.map((x) => x.name);
      ok('columns are those of the mapping, with dots', ['_id', 'who.city', 'who.age', 'items.sku', 'parts', 'spot', 'body'].every((x) => names.includes(x)) && !names.includes('other'), names);
      ok('does not count nested objects as documents', table.rowCount === null, table.rowCount);
      await grid(ok, c, table);
      const [ann] = (await c.rows(T, { filters: [{ col: '_id', op: '=', value: 'id/0' }] })).rows || [];
      ok('shows objects, lists and points in their columns', ann?.['who.city'] === 'Van' && ann['items.sku'] === '["a","b"]' && ann.parts === '[{"no":1},{"no":2}]' && ann.spot === '{"lat":1.5,"lon":2}', ann);
      const some = async (col, op, value) => { const r = await c.rows(T, { filters: [{ col, op, value }] }); return r.success ? r.rows.length : r.error; };
      ok('finds a word in a long text', await some('body', 'LIKE', '%brown fo%') === 1 && await some('body', 'LIKE', '%uic%') === 1, [await some('body', 'LIKE', '%brown fo%'), await some('body', 'LIKE', '%uic%')]);
      ok('finds a field of an object', await some('who.age', '=', '7') === 1 && await some('who.city', 'LIKE', '%va%') === 1, await some('who.age', '=', '7'));
      ok('says why a list of objects cannot be searched', /cannot be searched/.test(await some('parts', '=', '1')), await some('parts', '=', '1'));
      const sorted = await c.rows(T, { orderBy: 'body', orderDir: 'ASC' });
      ok('says why long text cannot be sorted', !sorted.success && /cannot be sorted/.test(sorted.error), sorted);
      const stream = await tableOf(ok, c, STREAM);
      ok('a data stream is a table, with its number of documents', stream.rowCount === 2 && (await c.rows(STREAM, { orderBy: '@timestamp', orderDir: 'DESC' })).rows?.[0]?.msg === 'two', stream);
      await large(ok, c, await tableOf(ok, c, BIG), { n: 'n', word: 'word' });
      await structure(ok, c, table);
      await types(ok, c, table, T, ['parts', 'items.sku', 'spot']);
      await noEdits(ok, c, table, 'name');
      ok('an index name is a query', (await c.query(BIG)).rows?.length === 100, await c.query(BIG));
      const sums = await c.query(j({ index: BIG, size: 0, aggs: { words: { terms: { field: 'word' }, aggs: { top: { max: { field: 'n' } } } } } }));
      ok('shows an aggregation', sums.rows?.length === 7 && sums.rows[0].doc_count > 2000 && sums.rows[0]['top.value'] > 20000, sums);
      ok('exports what the query asks for', lines(await c.exportCsv(j({ index: BIG, size: MANY }))) === MANY, 'fewer');
      const bad = await c.query(j({ index: T, query: { nope: {} } }));
      ok('says what is wrong with a query', !bad.success && /nope/.test(bad.error), bad);
      const none = await c.query('plc_nosql_missing');
      ok('says that an index is missing', !none.success && /no such index/.test(none.error), none);
      await readOnly(ok, c, {
        count: async () => (await raw('GET', `/${T}/_count`)).count,
        reads: [j({ index: T, query: { match_phrase: { name: 'DELETE PUT _bulk' } } }), T],
        writes: [`DELETE /${T}`, `POST /${T}/_delete_by_query {"query":{"match_all":{}}}`, `PUT /${T}/_doc/1 {}`],
      });
      for (const text of [`${T}/_delete_by_query`, `../${T}`, j({ index: `${T}/_delete_by_query`, query: { match_all: {} } })]) { const r = await c.query(text); ok(`${text.slice(0, 40)} is not an index`, !r.success, r); }
      ok('and nothing is deleted', (await raw('GET', `/${T}/_count`)).count === 3, 'fewer');
    } finally { await drop(); }
  }));
}

const wanted = process.argv[2] ? [process.argv[2]] : Object.keys(CHECKS);
const results = await Promise.all(wanted.map(async (name) => {
  const t = checker(name);
  try {
    if (!CHECKS[name]) throw new Error(`no such engine; choose from ${Object.keys(CHECKS).join(', ')}`);
    await CHECKS[name](t);
  } catch (err) { t.ok('ran to the end', false, err.message || String(err)); }
  return t.done();
}));
rw.stop(); ro.stop();
await wait(300);
rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
process.exit(results.every(Boolean) ? 0 : 1);
