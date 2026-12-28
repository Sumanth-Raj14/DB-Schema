/**
 * verify-mssql.mjs — the app against a real SQL Server.
 *
 * The expected values come from the server itself, which prints them with
 * CONVERT(… AS nvarchar), so the reader under test never checks its own work.
 *
 * Which server:
 *   MSSQL_URL        mssql://user:password@host:port, already running (a sysadmin account)
 *   MSSQL_LOCALDB    the name of a LocalDB instance to use and keep
 *   neither          on Windows, a private LocalDB instance is made and deleted again
 *   MSSQL_SSL=1      ask for encryption, which LocalDB cannot do
 *
 * LocalDB is reached through its pipe, and for the second database over TCP.
 *
 * Everything created carries a random name and is dropped at the end.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

process.env.TZ = 'America/Los_Angeles';   // a date that passes through a JavaScript Date moves
const PASSWORD = 'Throwaway-1';
const tag = `v${Math.random().toString(36).slice(2, 8)}`;
const DB = `${tag}_a`, DB2 = `${tag}_b`, LOGIN = `${tag}_u`;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const stops = [];

/* ── the server ──────────────────────────────────────────────────────────── */

function localDb() {
  const root = 'C:/Program Files/Microsoft SQL Server';
  const exe = existsSync(root) && readdirSync(root).filter((v) => /^\d+$/.test(v)).sort((a, b) => b - a)
    .map((v) => join(root, v, 'Tools/Binn/SqlLocalDB.exe')).find(existsSync);
  if (!exe) { console.error('No server to test against. Set MSSQL_URL=mssql://user:password@host:port, or install SQL Server Express LocalDB (Windows).'); process.exit(1); }
  const run = (...args) => execFileSync(exe, args, { encoding: 'utf8' });
  const name = process.env.MSSQL_LOCALDB || `plc_${tag}`;
  if (!process.env.MSSQL_LOCALDB) {
    run('create', name);
    stops.push(() => {
      run('stop', name, '-k');
      run('delete', name);   // which leaves its files
      rmSync(join(process.env.LOCALAPPDATA, 'Microsoft/Microsoft SQL Server Local DB/Instances', name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });
  }
  run('start', name);
  // Only the Windows account that owns the instance can sign in at first.
  execFileSync('powershell', ['-NoProfile', '-Command', `$c = New-Object System.Data.SqlClient.SqlConnection 'Server=(localdb)\\${name};Integrated Security=true'
    $c.Open(); $q = $c.CreateCommand(); $q.CommandText = "CREATE LOGIN ${tag}_sa WITH PASSWORD = '${PASSWORD}', CHECK_POLICY = OFF; ALTER SERVER ROLE sysadmin ADD MEMBER ${tag}_sa"; [void]$q.ExecuteNonQuery(); $c.Close()`]);
  return { host: run('info', name).match(/np:(\S+)/)[1], port: 1433, username: `${tag}_sa`, password: PASSWORD, own: true };
}
const url = process.env.MSSQL_URL && new URL(process.env.MSSQL_URL);
const server = url ? { host: url.hostname, port: Number(url.port || 1433), username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) } : localDb();

/* ── the app ─────────────────────────────────────────────────────────────── */

const freePort = async () => {
  for (;;) {
    const port = await new Promise((ok, no) => { const s = createServer().on('error', no).listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
    if (port % 2) return port;
  }
};
const dir = mkdtempSync(join(tmpdir(), 'verify-mssql-'));
const apiPort = await freePort();
Object.assign(process.env, { DB_PATH: join(dir, 'app.sqlite'), ALLOW_DB_WRITES: '1', PORT: String(apiPort), HOST: '127.0.0.1' });
delete process.env.REQUIRE_AUTH;

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const check = async (label, fn) => {
  const t0 = Date.now();
  try { await fn(); console.log(`PASS  ${label}${Date.now() - t0 > 2000 ? ` (${Math.round((Date.now() - t0) / 1000)} s)` : ''}`); }
  catch (err) { failures += 1; console.log(`FAIL  ${label} - ${String(err.message).split('\n').slice(0, 14).join(' ').slice(0, 600)}`); }
};

const { getDb } = await import('../server/db.js');
const { encryptSecret } = await import('../server/crypto.js');
const drivers = await import('../server/drivers.js');
const { openMssql } = await import('../server/drivers/mssql.js');
await import('../server/index.js');
const api = `http://127.0.0.1:${apiPort}/api`;
for (let i = 0; i < 100 && !await fetch(`${api}/health`).then((r) => r.ok, () => false); i++) await sleep(100);
const post = async (path, body) => (await fetch(`${api}${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close' }, body: JSON.stringify(body),
})).json();
const get = async (path) => (await fetch(`${api}${path}`)).json();
const good = async (promise) => { const r = await promise; assert.ok(r.success, r.error || JSON.stringify(r).slice(0, 300)); return r; };

const open = (database, extra) => openMssql({ ...server, database, ...extra }, { encrypt: true, trustServerCertificate: true, connectTimeout: 15000 });
const raw = await open('master');
const q = async (sql) => (await raw.query(sql)).rows;

const addConn = (row) => {
  const cols = Object.keys(row);
  return Number(getDb().prepare(`INSERT INTO connections (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(row)).lastInsertRowid);
};
const base = { type: 'mssql', host: server.host, port: server.port, username: server.username, password: encryptSecret(server.password), ssl: process.env.MSSQL_SSL ? 1 : 0, ssl_mode: process.env.MSSQL_SSL ? 'require' : '' };
const tcp = !server.own ? {} : { host: '127.0.0.1', port: await new Promise((ok) => {
  const bridge = createServer((a) => { const b = connect(server.host); a.pipe(b).pipe(a); a.on('error', () => b.destroy()); b.on('error', () => a.destroy()); });
  bridge.listen(0, '127.0.0.1', () => ok(bridge.address().port)).unref();
}) };
const id = addConn({ ...base, name: 'main', database: DB });
const id2 = addConn({ ...base, ...tcp, name: 'second', database: DB2 });
const lite = addConn({ name: 'lite', type: 'sqlite', filepath: join(dir, 'target.sqlite') });
const conn = (extra) => ({ ...base, ...server, database: DB, ...extra });

const query = (sql, extra = {}) => post('/query', { connectionId: id, sql, ...extra });
const write = (sql, extra = {}) => good(query(sql, { allowWrite: true, ...extra }));
const rows = (table, extra = {}) => good(post('/data/rows', { connectionId: id, schema: 'dbo', table, ...extra }));

/** The rows as the server itself prints them. */
const print = (c) => (/^(bin|vb)$/.test(c) ? `CONVERT(nvarchar(max), [${c}], 2)` : /^(sm|mo)$/.test(c) ? `CONVERT(nvarchar(60), [${c}], 2)` : /^(dt|sdt)$/.test(c) ? `CONVERT(nvarchar(60), [${c}], 121)`
  : c === 'fl' ? `CONVERT(nvarchar(60), [${c}], 3)` : `CONVERT(nvarchar(max), [${c}])`);
const truth = (table, cols, db = DB, order = 'id') => q(`SELECT ${cols.map((c) => `${print(c)} AS [${c}]`).join(', ')} FROM ${db}.dbo.[${table}] ORDER BY ${order}`);
const text = (v, c) => (v === null || v === undefined ? null : v?.type === 'Buffer' ? Buffer.from(v.data).toString('hex').toUpperCase()
  : typeof v === 'boolean' ? String(+v) : c === 'fl' ? String(Number(v)) : c === 'sdt' ? String(v).padEnd(23, '.000') : String(v));
const same = (got, want, cols) => {
  assert.equal(got.length, want.length, `row count ${got.length}, expected ${want.length}`);
  want.forEach((w, i) => cols.forEach((c) => assert.equal(text(got[i][c], c), w[c] === null ? null : c === 'fl' ? String(Number(w[c])) : w[c], `${c}: got ${text(got[i][c], c)}, the server has ${w[c]}`)));
};
const TYPES = ['ti', 'si', 'nn', 'big', 'de', 'nu', 'sm', 'mo', 'fl', 'bt', 'd', 't7', 't0', 'dt', 'sdt', 'd2', 'd20', 'of', 'ch', 'vc', 'nv', 'nmax', 'bin', 'vb', 'g', 'x'];

try {
  for (const db of [DB, DB2]) {
    await q(`CREATE DATABASE ${db} COLLATE Latin1_General_CI_AS`);
    await q(`ALTER DATABASE ${db} SET AUTO_CLOSE OFF`);   // Express opens the files again for every connection otherwise
  }
  await q(`USE ${DB}; CREATE TABLE types_t (id bigint IDENTITY PRIMARY KEY, ti tinyint, si smallint, nn int, big bigint, de decimal(38,10), nu numeric(5,0), sm smallmoney, mo money, fl float, bt bit,
    d date, t7 time(7), t0 time(0), dt datetime, sdt smalldatetime, d2 datetime2(7), d20 datetime2(0), [of] datetimeoffset(7), ch char(3), vc varchar(40), nv nvarchar(100), nmax nvarchar(max), bin binary(3), vb varbinary(max), g uniqueidentifier, x xml)`);
  const wide = (v) => `N'${v}'`;
  await q(`INSERT INTO types_t (${TYPES.map((c) => `[${c}]`).join(',')}) VALUES
    (255, -32768, -2147483648, 9007199254740993, 1234567890123456789012345678.1234567891, -42, -214748.3648, -922337203685477.5808, 1.1, 1, '0001-01-01', '23:59:59.9999999', '00:00:01', '1753-01-01 00:00:00.003', '2024-03-10 02:30', '2024-03-10 02:30:00.1234567', '2024-03-10 02:30:00', '2024-03-10 23:30:00.1234567 -08:00', 'ab', 'it''s', ${wide("日本 😀 '' \\ é")}, ${wide('x')}+REPLICATE(CAST(N'é' AS nvarchar(max)), 9000), 0x00FF01, 0x, '0F8FAD5B-D9CB-469F-A165-70867728950E', '<a b="1">é</a>'),
    (0, 0, 0, -9007199254740993, -0.0000000001, 0, -0.0001, 0.01, -2.5E-10, 0, '9999-12-31', '00:00:00', '23:59:59', '9999-12-31 23:59:59.997', '1900-01-01', '9999-12-31 23:59:59.9999999', '0001-01-01', '0001-01-01 14:00:00 +14:00', '', '', N'', N'', 0x000000, 0xFFFE, NULL, NULL)`);
  await q(`INSERT INTO types_t (ti) VALUES (NULL); USE master`);

  if (process.env.MSSQL_SSL) await check('the connection is encrypted', async () => {
    const r = await good(query('SELECT encrypt_option AS e, net_transport AS t FROM sys.dm_exec_connections WHERE session_id = @@SPID'));
    assert.deepEqual(r.rows, [{ e: 'TRUE', t: 'TCP' }]);
  });

  /* values */
  const want = await truth('types_t', TYPES);
  await check('the grid shows every value as the server prints it', async () => same((await rows('types_t', { orderBy: 'id' })).rows, want, TYPES));
  await check('a filtered grid (bound values) shows the same values', async () => same((await rows('types_t', { filters: [{ col: 'id', op: '=', value: 1 }] })).rows, want.slice(0, 1), TYPES));
  await check('paging and the row count work, sorted or not', async () => {
    const r = await rows('types_t', { orderBy: 'id', page: 1, pageSize: 1 });
    assert.deepEqual([r.rows.length, String(r.rows[0].id), r.total], [1, '2', 3]);
    assert.equal((await rows('types_t', { page: 1, pageSize: 2 })).rows.length, 1);
  });
  await check('filters: exact big integers, text inside text, no value', async () => {
    const n = async (col, op, value) => (await rows('types_t', { filters: [{ col, op, value }] })).rows.length;
    assert.deepEqual([await n('big', '=', '9007199254740993'), await n('big', '=', '9007199254740992'), await n('nv', 'LIKE', '%本%'), await n('ti', 'IS NULL'), await n('d2', '>', '2024-01-01')], [1, 0, 1, 1, 2]);
  });
  await check('the SQL editor shows the same values', async () => same((await good(query('SELECT * FROM types_t ORDER BY id'))).rows, want, TYPES));
  await check('a manual-commit session shows the same values', async () => {
    const s = await good(post('/txn/begin', { connectionId: id }));
    try { same((await good(post('/txn/exec', { sessionId: s.sessionId, sql: 'SELECT * FROM types_t ORDER BY id' }))).rows, want, TYPES); }
    finally { await post('/txn/end', { sessionId: s.sessionId, action: 'rollback' }); }
  });
  await check('columns without a name, or with the same one, are all shown', async () => {
    const r = await good(query('SELECT 1, 2, 3 AS a, 4 AS a'));
    assert.deepEqual([r.fields, Object.values(r.rows[0])], [['Column 1', 'Column 2', 'a', 'a_2'], [1, 2, 3, 4]]);
  });

  /* edits */
  const EDIT = { ti: '7', big: '-9007199254740995', de: '0.0000000001', mo: '12.3456', fl: '2.5', bt: true, d: '2024-12-31', t7: '23:59:59.0000001', dt: '2024-11-03 01:30:00.997', d2: '2024-11-03 01:30:00.0000001',
    of: '2024-11-03 01:30:00.0000001 +05:30', vc: 'back\\slash \' "', nv: '日本 \u{1F600}', g: '0F8FAD5B-D9CB-469F-A165-70867728950E', x: '<r/>' };
  const EDITED = Object.keys(EDIT);
  const holds = async (rowId) => {
    const [r] = await q(`SELECT ${EDITED.map((c) => `${print(c)} AS [${c}]`).join(', ')} FROM ${DB}.dbo.types_t WHERE id = ${rowId}`);
    for (const c of EDITED) assert.equal(c === 'fl' ? String(Number(r[c])) : r[c], c === 'bt' ? '1' : EDIT[c], c);
  };
  await check('editing a cell stores the digits and times typed', async () => {
    assert.equal((await good(post('/data/update', { connectionId: id, schema: 'dbo', table: 'types_t', pk: { id: '2' }, changes: EDIT }))).affected, 1);
    await holds(2);
  });
  await check('adding a row stores the same, and returns its key', async () => {
    const r = await good(post('/data/insert', { connectionId: id, schema: 'dbo', table: 'types_t', values: { ...EDIT, vb: null, bin: null } }));
    assert.deepEqual([String(r.insertId), r.affected], ['4', 1]);
    await holds(4);
  });
  await check('emptying a cell of every type', async () => {
    await good(post('/data/update', { connectionId: id, schema: 'dbo', table: 'types_t', pk: { id: '4' }, changes: Object.fromEntries(TYPES.map((c) => [c, null])) }));
    const [r] = (await rows('types_t', { filters: [{ col: 'id', op: '=', value: 4 }] })).rows;
    assert.ok(TYPES.every((c) => r[c] === null));
  });
  await check('an edit in a manual-commit session, committed', async () => {
    const s = await good(post('/txn/begin', { connectionId: id }));
    const r = await good(post('/data/insert', { connectionId: id, schema: 'dbo', table: 'types_t', values: EDIT, sessionId: s.sessionId }));
    assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB}.dbo.types_t WITH (READPAST) WHERE id = ${r.insertId}`))[0].n, 0);
    await good(post('/txn/end', { sessionId: s.sessionId, action: 'commit' }));
    await holds(r.insertId);
  });
  await check('an error that undoes the transaction ends the session', async () => {
    const s = await good(post('/txn/begin', { connectionId: id }));
    await good(post('/txn/exec', { sessionId: s.sessionId, sql: "UPDATE types_t SET vc = 'lost' WHERE id = 1" }));
    const r = await post('/txn/exec', { sessionId: s.sessionId, sql: "SELECT CAST('x' AS date)" });
    assert.match(r.error, /undone the whole transaction/);
    assert.equal((await post('/txn/exec', { sessionId: s.sessionId, sql: "UPDATE types_t SET vc = 'alone' WHERE id = 1" })).code, 'NO_SESSION');
    assert.equal((await q(`SELECT vc FROM ${DB}.dbo.types_t WHERE id = 1`))[0].vc, "it's");
  });
  await check('an ordinary error leaves the transaction open', async () => {
    const s = await good(post('/txn/begin', { connectionId: id }));
    await good(post('/txn/exec', { sessionId: s.sessionId, sql: "UPDATE types_t SET vc = 'kept' WHERE id = 5" }));
    assert.equal((await post('/txn/exec', { sessionId: s.sessionId, sql: 'INSERT INTO types_t (id) VALUES (1)' })).success, false);
    await good(post('/txn/end', { sessionId: s.sessionId, action: 'commit' }));
    assert.equal((await q(`SELECT vc FROM ${DB}.dbo.types_t WHERE id = 5`))[0].vc, 'kept');
  });
  await check('a value read from the grid finds its own row again', async () => {
    const [r] = (await rows('types_t', { filters: [{ col: 'id', op: '=', value: 1 }] })).rows;
    const pk = Object.fromEntries(['big', 'de', 'mo', 'd', 't7', 'dt', 'sdt', 'd2', 'of', 'nv', 'g'].map((c) => [c, r[c]]));
    assert.equal((await good(post('/data/update', { connectionId: id, schema: 'dbo', table: 'types_t', pk, changes: { nn: 5 } }))).affected, 1);
  });
  await check('deleting a row', async () => {
    assert.equal((await good(post('/data/delete', { connectionId: id, schema: 'dbo', table: 'types_t', pk: { id: '5' } }))).affected, 1);
    await q(`DELETE FROM ${DB}.dbo.types_t WHERE id > 3`);
  });

  /* structure */
  for (const s of [`CREATE SCHEMA sales`,
    `CREATE TABLE parent (a int NOT NULL, b char(2) NOT NULL, CONSTRAINT pk_parent PRIMARY KEY (b, a)); INSERT INTO parent VALUES (1,'x'),(2,'y')`,
    `CREATE TABLE sales.kid (id int IDENTITY(1,1) NOT NULL CONSTRAINT pk_kid PRIMARY KEY, pa int, pb char(2), qty int NOT NULL CONSTRAINT ck_qty CHECK (qty > 0), label nvarchar(40) NOT NULL CONSTRAINT uq_label UNIQUE,
      price decimal(12,3) CONSTRAINT df_price DEFAULT (1.500), made datetime2(3) NOT NULL CONSTRAINT df_made DEFAULT (sysdatetime()), note nvarchar(20) CONSTRAINT df_note DEFAULT (N'it''s'), twice AS (qty*2) PERSISTED, later AS (qty+1),
      CONSTRAINT fk_kid FOREIGN KEY (pb, pa) REFERENCES dbo.parent (b, a) ON DELETE CASCADE ON UPDATE NO ACTION)`,
    `INSERT INTO sales.kid (pa, pb, qty, label, made) VALUES (1,'x',10,N'one; ''semi''','2024-03-10 02:30:00.123'),(2,'y',20,N'日本','2024-03-10 02:30:00.456')`,
    `CREATE INDEX ix_qty ON sales.kid (qty DESC, label) INCLUDE (note)`, `CREATE UNIQUE INDEX ux_made ON sales.kid (made) WHERE price IS NOT NULL`,
    `EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'the kids', @level0type=N'SCHEMA', @level0name=N'sales', @level1type=N'TABLE', @level1name=N'kid'`,
    `EXEC sp_addextendedproperty @name=N'MS_Description', @value=N'how many', @level0type=N'SCHEMA', @level0name=N'sales', @level1type=N'TABLE', @level1name=N'kid', @level2type=N'COLUMN', @level2name=N'qty'`,
    `CREATE VIEW v_kid AS SELECT id, qty, label FROM sales.kid`, `CREATE SEQUENCE seq_a START WITH 5`, `CREATE TABLE log_t (n int IDENTITY(100,1), what nvarchar(40))`,
    `CREATE TRIGGER sales.tr_kid ON sales.kid AFTER UPDATE, INSERT AS INSERT INTO dbo.log_t (what) SELECT N'touched' FROM inserted`,
    `CREATE PROCEDURE pr_two @n int AS SELECT @n AS first; SELECT @n + 1 AS second`, `CREATE FUNCTION fn_plus (@n int) RETURNS int AS BEGIN RETURN @n + 1 END`,
    `CREATE TYPE phone FROM nvarchar(20)`, `CREATE TABLE typed (p phone, r rowversion)`]) {
    const r = await drivers.executeQuery(conn(), s, { readOnly: false });
    if (!r.success) throw new Error(`${s.slice(0, 60)}: ${r.error}`);
  }
  let model = null;
  const table = (n) => model.tables.find((t) => t.name === n);
  await check('the schema can be read', async () => { model = await good(post('/schema/introspect', { connectionId: id })); assert.deepEqual(model.schemas, ['dbo', 'sales']); });
  await check('primary keys, a two-column foreign key and its rules', () => {
    assert.deepEqual(table('parent').primaryKey, ['b', 'a']);
    const [fk] = table('kid').foreignKeys;
    assert.deepEqual([fk.name, fk.columns, fk.refTable, fk.refColumns, fk.onDelete], ['fk_kid', ['pb', 'pa'], 'parent', ['b', 'a'], 'CASCADE']);
  });
  await check('indexes, unique keys and check constraints', () => {
    const k = table('kid');
    assert.deepEqual(k.indices.filter((i) => !i.primary).map((i) => [i.name, i.unique, i.columns]).sort(), [['ix_qty', false, ['qty', 'label']], ['ux_made', true, ['made']]]);
    assert.deepEqual(k.uniques.map((u) => [u.name, u.columns]), [['uq_label', ['label']]]);
    assert.match(k.checks[0].definition, /\[qty\]>\(0\)/);
  });
  await check('column types, sizes, defaults, numbering, computed columns and comments', () => {
    const c = Object.fromEntries(table('kid').columns.map((x) => [x.name, x]));
    assert.deepEqual([c.label.type, c.price.type, c.made.type, c.id.isAutoIncrement, c.qty.nullable, c.price.nullable, c.qty.comment, table('kid').comment],
      ['nvarchar(40)', 'decimal(12,3)', 'datetime2(3)', true, false, true, 'how many', 'the kids']);
    assert.match(c.twice.generated, /^AS \(.*\) PERSISTED$/);
    assert.match(c.note.default, /it''s/);
    const t = Object.fromEntries(table('types_t').columns.map((x) => [x.name, x.type]));
    assert.deepEqual([t.nmax, t.vb, t.de, t.t0, t.of, t.ch], ['nvarchar(max)', 'varbinary(max)', 'decimal(38,10)', 'time(0)', 'datetimeoffset(7)', 'char(3)']);
  });
  await check('views, routines, triggers and sequences are listed', () => {
    assert.match(table('v_kid').definition, /SELECT id, qty, label/);
    assert.deepEqual(model.routines.map((r) => [r.type, r.name]).sort(), [['FUNCTION', 'fn_plus'], ['PROCEDURE', 'pr_two'], ['TRIGGER', 'tr_kid']]);
    assert.ok(model.sequences.some((s) => s.name === 'seq_a'));
  });
  await check('the database list has ours and no system database', async () => {
    const { databases } = await good(post('/schema/databases', { connectionId: id }));
    assert.ok(databases.includes(DB) && databases.includes(DB2) && !databases.includes('master'));
  });
  await check('search finds text in a table', async () => {
    const r = await good(post('/search', { connectionId: id, term: 'semi' }));
    assert.deepEqual([[...new Set(r.matches.map((m) => m.table))].includes('kid'), r.skippedErrors], [true, 0]);
  });
  await check('an edit counts once although a trigger writes too, and an insert returns its own key', async () => {
    assert.equal((await good(post('/data/update', { connectionId: id, schema: 'sales', table: 'kid', pk: { id: 1 }, changes: { qty: 11 } }))).affected, 1);
    const r = await good(post('/data/insert', { connectionId: id, schema: 'sales', table: 'kid', values: { qty: 3, label: 'three' } }));
    assert.equal(String(r.insertId), '3');
    assert.equal((await good(post('/data/delete', { connectionId: id, schema: 'sales', table: 'kid', pk: { id: 3 } }))).affected, 1);
  });

  /* objects */
  const { buildRelationalSchema, allTables } = await import('../src/utils/relationalModel.js');
  const { replaceSql, dropSql, wrapView, sourceSql, pickSource, objectsFromSchema } = await import('../src/utils/objectDdl.js');
  const apply = async (plan) => { for (const s of plan.statements) await write(s); };
  await check('creating, changing and dropping a view', async () => {
    const v = { type: 'view', schema: 'dbo', name: 'v_new' };
    await apply(replaceSql('mssql', { ...v, definition: wrapView('mssql', { ...v, body: 'SELECT a, b FROM dbo.parent' }) }));
    const src = pickSource((await good(query(sourceSql('mssql', v)))).rows[0]);
    await apply(replaceSql('mssql', { ...v, definition: `${wrapView('mssql', { ...v, body: src })} WHERE a = 2` }));
    assert.deepEqual((await rows('v_new')).rows, [{ a: 2, b: 'y ' }]);
    await write(dropSql('mssql', v));
    assert.equal((await query('SELECT * FROM v_new')).success, false);
  });
  for (const [ty, schema, n, from, to, probe, expect] of [
    ['trigger', 'sales', 'tr_kid', "N'touched'", "N'changed'", null, null],
    ['procedure', 'dbo', 'pr_two', '@n + 1', '@n + 2', 'EXEC pr_two 1', [{ first: 1 }]],
    ['function', 'dbo', 'fn_plus', '@n + 1', '@n + 5', 'SELECT dbo.fn_plus(1) AS r', [{ r: 6 }]],
  ]) {
    await check(`opening a ${ty}, changing it and saving it`, async () => {
      assert.ok(objectsFromSchema(model).some((o) => o.name === n && o.type === ty), 'not in the object list');
      const read = async () => pickSource((await good(query(sourceSql('mssql', { type: ty, schema, name: n })))).rows[0]);
      const src = await read();
      assert.ok(src.includes(from), `source not found: ${src.slice(0, 80)}`);
      await apply(replaceSql('mssql', { type: ty, schema, name: n, definition: src.replace(from, to) }));
      assert.ok((await read()).includes(to), 'the change is not in force');
      if (probe) assert.deepEqual((await write(probe)).rows, expect);
    });
  }
  await check('the table editor: new table, then a changed one', async () => {
    const { diffTableToDDL, createTableDDL } = await import('../src/utils/ddlGenerate.js');
    const def = { name: 'made_t', schema: 'dbo', primaryKey: ['id'], columns: [{ name: 'id', type: 'int IDENTITY(1,1)', nullable: false, isPk: true }, { name: 'a b', type: 'nvarchar(9)', nullable: false, default: "'x'" }, { name: 'c', type: 'int', nullable: true }], foreignKeys: [], indices: [], uniques: [], checks: [] };
    await write(createTableDDL(def, 'mssql', {}));
    const live = allTables(buildRelationalSchema(await good(post('/schema/introspect', { connectionId: id })), { engine: 'mssql' })).find((t) => t.name === 'made_t');
    assert.equal(live.columns[0].isAutoIncrement, true);
    const after = { ...live, columns: [...live.columns.map((c) => ({ ...c, originalName: c.name, ...(c.name === 'c' ? { name: 'c2', type: 'bigint' } : {}) })), { name: 'added', type: 'date', nullable: true }] };
    for (const s of diffTableToDDL(live, after, 'mssql')) await write(s.replace(/;$/, ''));
    const now = await q(`SELECT c.name AS n, TYPE_NAME(c.user_type_id) AS t FROM ${DB}.sys.columns c WHERE object_id = OBJECT_ID('${DB}.dbo.made_t') ORDER BY column_id`);
    assert.deepEqual(now.map((r) => `${r.n} ${r.t}`), ['id int', 'a b nvarchar', 'c2 bigint', 'added date']);
    const kept = { ...after, columns: after.columns.map((c) => ({ ...c, originalName: c.name })) };
    for (const s of diffTableToDDL(kept, { ...kept, name: 'made_u' }, 'mssql')) await write(s.replace(/;$/, ''));
    await write('DROP TABLE made_u');
  });

  /* dump, restore, export */
  const { generateSqlDump, readAllRows } = await import('../src/utils/sqlDumpExport.js');
  const KID = ['id', 'pa', 'pb', 'qty', 'label', 'price', 'made', 'note', 'twice'];
  const truthOf = async (t, cols, db) => q(`SELECT ${cols.map((c) => `CONVERT(nvarchar(max), [${c}]) AS [${c}]`).join(', ')} FROM ${db}.${t} ORDER BY 1`);
  await check('a dump restores every table with every value', async () => {
    model = await good(post('/schema/introspect', { connectionId: id }));
    const m = buildRelationalSchema(model, { engine: 'mssql' });
    const data = {};
    for (const t of model.tables.filter((x) => !/view/i.test(x.type))) {
      const r = await readAllRows((a) => post('/data/rows', { connectionId: id, ...a }), { schema: t.schema, table: t.name }, 1000);
      assert.equal(r.error, null);
      data[`${t.schema}.${t.name}`] = r.rows;
    }
    const sql = generateSqlDump(m, data, { engine: 'mssql', generatedAt: 0 });
    const r = await post('/backup/restore', { connectionId: id2, sql, confirm: 'second' });
    assert.ok(r.success, `${r.error} at ${(r.results || []).at(-1)?.sql}`);
    assert.equal(r.transactional, true);
    assert.deepEqual(await truth('types_t', TYPES, DB2), await truth('types_t', TYPES));
    assert.deepEqual(await truthOf('sales.kid', KID, DB2), await truthOf('sales.kid', KID, DB));
    const shape = (db) => q(`SELECT o.name AS o, c.name AS c, TYPE_NAME(c.system_type_id) AS t, c.max_length AS l, c.precision AS p, c.scale AS s, c.is_nullable AS n, c.is_identity AS i, c.is_computed AS g, OBJECT_DEFINITION(c.default_object_id) AS d
      FROM ${db}.sys.columns c JOIN ${db}.sys.tables o ON o.object_id = c.object_id ORDER BY 1, c.column_id`);
    const noDefault = (list) => list.map(({ d: _, ...x }) => x);
    assert.deepEqual(noDefault(await shape(DB2)), noDefault(await shape(DB)), 'column definitions');
    const parts = (db) => q(`SELECT name AS n, type AS t FROM ${db}.sys.objects WHERE type IN ('PK','UQ','F','C','D') ORDER BY 1`);
    assert.deepEqual(await parts(DB2).then((l) => l.filter((x) => !/D|PK/.test(x.t))), await parts(DB).then((l) => l.filter((x) => !/D|PK/.test(x.t))), 'constraints');
  });
  await check('a script with GO restores: batches, a procedure and a repeated batch', async () => {
    const sql = "CREATE TABLE gt (id int IDENTITY PRIMARY KEY, t nvarchar(40))\nGO\n/* GO in\nGO\na comment */\nCREATE PROCEDURE gp AS\nDECLARE @a int = 1;\nINSERT INTO gt (t) VALUES (N'from; proc');\nSELECT @a AS a;\nGO\nEXEC gp\ngo 3\nINSERT INTO gt (t) VALUES ('GO')";
    const r = await post('/backup/restore', { connectionId: id2, sql, confirm: 'second' });
    assert.ok(r.success, `${r.error} at ${(r.results || []).at(-1)?.sql}`);
    assert.deepEqual((await q(`SELECT t FROM ${DB2}.dbo.gt ORDER BY id`)).map((x) => x.t), ['from; proc', 'from; proc', 'from; proc', 'GO']);
  });
  await check('a restore that fails half way leaves nothing', async () => {
    const r = await post('/backup/restore', { connectionId: id2, sql: "CREATE TABLE half (id int);\nINSERT INTO half VALUES (1);\nINSERT INTO half VALUES ('x');", confirm: 'second' });
    assert.deepEqual([r.success, r.transactional, r.failedAt], [false, true, 2]);
    assert.equal((await q(`SELECT OBJECT_ID('${DB2}.dbo.half') AS o`))[0].o, null);
  });
  await check('a restore that goes on past errors keeps the rest, on one connection', async () => {
    const sql = "SET IDENTITY_INSERT gt ON;\nINSERT INTO gt (id, t) VALUES (50, 'a');\nINSERT INTO gt (id, t) VALUES (50, 'again');\nINSERT INTO gt (id, t) VALUES (51, 'b');\nSET IDENTITY_INSERT gt OFF;";
    const r = await post('/backup/restore', { connectionId: id2, sql, confirm: 'second', continueOnError: true });
    assert.deepEqual([r.success, r.ran], [false, 5]);
    assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB2}.dbo.gt WHERE id >= 50`))[0].n, 2);
  });
  const stream = (sql, format, t) => fetch(`${api}/export/stream?${new URLSearchParams({ connectionId: id, sql, format, table: t || '' })}`);
  await check('an export of a sorted query, a WITH query and 12,000 rows', async () => {
    const cols = ['big', 'de', 'd2', 'of', 'nv'];
    assert.equal((await (await stream(`SELECT ${cols.map((c) => `[${c}]`).join(',')} FROM types_t WHERE id = 1 ORDER BY id`, 'tsv')).text()).trim(), `${cols.join('\t')}\n${cols.map((c) => want[0][c]).join('\t')}`.trim());
    const body = await (await stream('WITH n AS (SELECT TOP 12000 ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS i FROM sys.all_columns a, sys.all_columns b) SELECT i FROM n ORDER BY i;', 'csv')).text();
    const list = body.trim().split('\n');
    assert.deepEqual([list.length, list[1], list.at(-1)], [12001, '1', '12000']);
    assert.equal((await good(post('/export/estimate', { connectionId: id, sql: 'SELECT * FROM types_t ORDER BY id' }))).rows, 3);
    assert.equal((await stream('SELECT * FROM nowhere', 'csv')).status, 400);
    assert.equal((await stream("INSERT INTO log_t (what) VALUES ('no')", 'csv')).status, 400);
  });
  await check('an SQL export runs on the server it came from', async () => {
    await q(`SELECT ${TYPES.map((c) => `[${c}]`).join(',')} INTO ${DB2}.dbo.exp_t FROM ${DB}.dbo.types_t WHERE 1 = 0`);
    const body = await (await stream(`SELECT ${TYPES.map((c) => `[${c}]`).join(',')} FROM types_t ORDER BY id`, 'sql', 'exp_t')).text();
    await good(post('/backup/restore', { connectionId: id2, sql: body, confirm: 'second' }));
    assert.deepEqual((await truth('exp_t', TYPES, DB2, 'big')).map((r) => JSON.stringify(r)).sort(), (await truth('types_t', TYPES)).map((r) => JSON.stringify(r)).sort());
  });

  /* copies and imports */
  // From here on over reused connections, which is quicker and has to work as well.
  getDb().prepare('UPDATE connections SET pooled = 1 WHERE id IN (?, ?)').run(id, id2);
  const MOVE = ['id', 'd', 't7', 'd2', 'big', 'de', 'nv', 'vb', 'bt', 'g'];
  await q(`SELECT id = CAST(id AS int), d, t7, d2, big, de, nv, vb, bt, g INTO ${DB}.dbo.moves FROM ${DB}.dbo.types_t`);
  await q(`ALTER TABLE ${DB}.dbo.moves ALTER COLUMN id int NOT NULL`);
  await q(`ALTER TABLE ${DB}.dbo.moves ADD CONSTRAINT pk_moves PRIMARY KEY (id)`);
  const columnMap = Object.fromEntries(MOVE.map((c) => [c, c]));
  await check('copying a table to another SQL Server database, and again into it', async () => {
    const r = await good(post('/data/transfer-schema', { sourceConnectionId: id, targetConnectionId: id2, tables: ['moves'] }));
    assert.equal(r.results[0].copied, 3);
    assert.deepEqual(await truth('moves', MOVE, DB2), await truth('moves', MOVE));
    await good(post('/data/transfer', { sourceConnectionId: id, sourceSchema: 'dbo', sourceTable: 'moves', targetConnectionId: id2, targetSchema: 'dbo', targetTable: 'moves', columnMap, truncate: true }));
    assert.deepEqual(await truth('moves', MOVE, DB2), await truth('moves', MOVE));
  });
  await check('a copy that fails after emptying the target puts the rows back', async () => {
    const r = await post('/data/transfer', { sourceConnectionId: id, sourceTable: 'moves', targetConnectionId: id2, targetTable: 'moves', columnMap: { ...columnMap, nv: 'd', d: 'nv' }, truncate: true });
    assert.equal(r.success, false);
    assert.deepEqual(await truth('moves', MOVE, DB2), await truth('moves', MOVE));
  });
  await check('copying to SQLite and back', async () => {
    await good(post('/data/transfer-schema', { sourceConnectionId: id, targetConnectionId: lite, tables: ['moves'] }));
    await q(`DELETE FROM ${DB2}.dbo.moves`);
    const cols = MOVE.filter((c) => c !== 'de');   // SQLite holds a decimal as a number
    await good(post('/data/transfer', { sourceConnectionId: lite, sourceTable: 'moves', targetConnectionId: id2, targetTable: 'moves', columnMap: Object.fromEntries(cols.map((c) => [c, c])) }));
    assert.deepEqual(await truth('moves', cols, DB2), await truth('moves', cols));
  });
  await check('copying a numbered table keeps its numbers', async () => {
    const r = await good(post('/data/transfer-schema', { sourceConnectionId: id, targetConnectionId: id2, tables: ['log_t'], onExisting: 'replace' }));
    assert.ok(!r.results[0].error);
    assert.deepEqual(await truthOf('dbo.log_t', ['n', 'what'], DB2), await truthOf('dbo.log_t', ['n', 'what'], DB));
  });
  await check('copying to PostgreSQL and back', async () => {
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    const port = await freePort();
    const pg = new EmbeddedPostgres({ postgresFlags: ['-c', 'io_method=sync'], databaseDir: join(dir, 'pg'), user: 'v', password: 'v', port, persistent: false, onLog() {}, initdbFlags: ['--encoding=UTF8', '--locale=C'] });
    await pg.initialise();
    await pg.start();
    try {
      const pgId = addConn({ name: 'pg', type: 'postgresql', host: '127.0.0.1', port, database: 'postgres', username: 'v', password: encryptSecret('v'), ssl: 0 });
      // PostgreSQL keeps six decimals and rounds: the last moment of a day would become 24:00.
      await q(`UPDATE ${DB}.dbo.moves SET t7 = LEFT(CONVERT(varchar(16), t7, 121), 15), d2 = LEFT(CONVERT(varchar(27), d2, 121), 26)`);
      const out = await good(post('/data/transfer-schema', { sourceConnectionId: id, targetConnectionId: pgId, tables: ['moves', 'kid'] }));
      assert.deepEqual(out.results.map((r) => [r.table, r.copied]).sort(), [['kid', 2], ['moves', 3]]);
      await q(`DELETE FROM ${DB2}.dbo.moves`);
      await good(post('/data/transfer', { sourceConnectionId: pgId, sourceTable: 'moves', targetConnectionId: id2, targetTable: 'moves', columnMap }));
      assert.deepEqual(await truth('moves', MOVE, DB2), await truth('moves', MOVE));
      await good(post('/data/transfer-schema', { sourceConnectionId: pgId, targetConnectionId: id2, tables: ['kid'], targetSchema: 'dbo' }));
      assert.deepEqual(await truthOf('dbo.kid', ['id', 'qty', 'label', 'price', 'made', 'note'], DB2), (await truthOf('sales.kid', ['id', 'qty', 'label', 'price', 'made', 'note'], DB)).map((r) => ({ ...r, made: `${r.made}0000` })));
    } finally { await pg.stop().catch(() => {}); }
  });
  await check('import that adds, updates, skips and changes only', async () => {
    const send = (list, mode) => good(post('/data/bulk-insert', { connectionId: id, schema: 'dbo', table: 'moves', columns: ['id', 'd2', 'big', 'vb'], rows: list, mode, keyColumns: ['id'] }));
    await send([[5, '2024-01-01 00:00:00', '9007199254740995', null], [6, '2024-07-01 12:00:00.5', 1, null]], 'insert');
    await send([[5, '2024-01-02 00:00:00', '9007199254740997', null], [7, null, '7', null]], 'upsert');
    await send([[6, null, '0', null], [8, null, '8', null]], 'skip');
    await send([[7, null, '70', null], [9, null, '9', null]], 'update');
    assert.deepEqual((await truth('moves', ['id', 'big'])).filter((r) => r.id > 3).map((r) => `${r.id}:${r.big}`), ['5:9007199254740997', '6:1', '7:70', '8:8']);
  });
  await check('80,000 values in one import, and in one copy', async () => {
    for (const db of [DB, DB2]) await q(`CREATE TABLE ${db}.dbo.many (id int PRIMARY KEY, a int, b nvarchar(20), c bit)`);
    const list = Array.from({ length: 20000 }, (_, i) => [String(i), String(i * 2), `row ${i}`, String(i % 2)]);
    assert.equal((await good(post('/data/bulk-insert', { connectionId: id, table: 'many', columns: ['id', 'a', 'b', 'c'], rows: list }))).inserted, 20000);
    await good(post('/data/transfer', { sourceConnectionId: id, sourceTable: 'many', targetConnectionId: id2, targetTable: 'many', columnMap: { id: 'id', a: 'a', b: 'b', c: 'c' } }));
    const sum = async (db) => (await q(`SELECT COUNT(*) AS n, SUM(a) AS a, CHECKSUM_AGG(CHECKSUM(b, c)) AS b FROM ${db}.dbo.many`))[0];
    assert.deepEqual([(await sum(DB)).n, (await sum(DB)).a], [20000, 399980000]);
    assert.deepEqual(await sum(DB2), await sum(DB));
  });
  await check('duplicating, renaming, emptying and dropping a table', async () => {
    const op = (body) => good(post('/schema/table-op', { connectionId: id, schema: 'dbo', ...body }));
    await op({ table: 'moves', op: 'duplicate', newName: 'moves2', withData: true });
    assert.deepEqual(await truth('moves2', MOVE), await truth('moves', MOVE));
    await op({ table: 'moves2', op: 'rename', newName: 'moves3' });
    await op({ table: 'moves3', op: 'truncate', confirm: 'moves3' });
    assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB}.dbo.moves3`))[0].n, 0);
    await op({ table: 'moves3', op: 'drop', confirm: 'moves3' });
  });
  await check('writing a table comment and a column comment', async () => {
    for (const text of ["it's 日本", 'second']) {
      await good(post('/schema/comment', { connectionId: id, schema: 'dbo', table: 'parent', comment: text }));
      await good(post('/schema/comment', { connectionId: id, schema: 'dbo', table: 'parent', column: 'a', comment: text }));
      model = await good(post('/schema/introspect', { connectionId: id }));
      assert.deepEqual([table('parent').comment, table('parent').columns.find((c) => c.name === 'a').comment], [text, text]);
    }
  });

  /* read-only */
  for (const s of ['CREATE TABLE ro (id int PRIMARY KEY, v int); INSERT INTO ro VALUES (1, 1)', 'CREATE PROCEDURE ro_p AS BEGIN UPDATE ro SET v = 2; COMMIT END']) await write(s);
  const state = async () => JSON.stringify([await q(`SELECT * FROM ${DB}.dbo.ro`), await q(`SELECT name FROM ${DB}.sys.objects WHERE is_ms_shipped = 0 ORDER BY 1`), await q(`SELECT name FROM sys.server_principals WHERE name LIKE '${tag}%' ORDER BY 1`)]);
  const WRITES = ['INSERT INTO ro VALUES (2, 2)', 'UPDATE ro SET v = 5', 'DELETE FROM ro', 'CREATE TABLE ro_x (id int)', 'SELECT * INTO ro_y FROM ro', 'DROP TABLE ro', 'TRUNCATE TABLE ro', 'EXEC ro_p', 'ro_p',
    `CREATE LOGIN ${tag}r WITH PASSWORD = 'Throwaway-1'`, 'MERGE ro USING (SELECT 1 AS i) s ON ro.id = s.i WHEN MATCHED THEN DELETE;', 'WITH c AS (SELECT * FROM ro) UPDATE c SET v = 9', 'COMMIT', 'SELECT 1 UPDATE ro SET v = 7', "SELECT * FROM ro; UPDATE ro SET v = 8"];
  const nothingWritten = async (run) => {
    const before = await state();
    const through = [];
    for (const sql of WRITES) { const r = await run(sql); if (await state() !== before || r.success) through.push(sql); }
    assert.deepEqual(through, [], `not refused: ${through.join(' | ')}`);
  };
  await check('read-only: no write gets through a single query', () => nothingWritten((sql) => drivers.executeQuery(conn(), sql, { readOnly: true })));
  await check('read-only: no write gets through a read-only session', () => nothingWritten(async (sql) => {
    const s = await good(drivers.openTxnSession(conn(), { readOnly: true }));
    try { return await drivers.txnExec(s.sessionId, sql); } finally { await drivers.txnEnd(s.sessionId, 'commit'); }
  }));
  await check('read-only server: reads and plans still work, writes are refused', async () => {
    delete process.env.ALLOW_DB_WRITES;
    try {
      for (const sql of ['SELECT * FROM ro', 'WITH x AS (SELECT 1 AS a) SELECT * FROM x', 'SELECT TOP 1 * FROM [ro] -- ok']) await good(query(sql, { allowWrite: true }));
      await good(post('/query/explain', { connectionId: id, sql: 'SELECT * FROM ro', analyze: true }));
      for (const sql of WRITES) assert.ok(!(await query(sql, { allowWrite: true })).success, sql);
      assert.equal((await post('/data/insert', { connectionId: id, table: 'ro', values: { id: 9 } })).code, 'READ_ONLY');
      assert.equal((await post('/txn/begin', { connectionId: id })).code, 'READ_ONLY');
    } finally { process.env.ALLOW_DB_WRITES = '1'; }
  });

  /* running */
  await check('a batch with a variable, a temporary table and several results', async () => {
    const r = await write('DECLARE @n int = 2; SELECT @n AS n INTO #t; UPDATE #t SET n = n + 1; SELECT n FROM #t; SELECT 9 AS other');
    assert.deepEqual([r.rows, r.fields], [[{ n: 3 }], ['n']]);
  });
  await check('a plan, and a plan with measured rows', async () => {
    assert.match((await good(post('/query/explain', { connectionId: id, sql: 'SELECT * FROM ro WHERE id = 1' }))).plan, /ShowPlanXML/);
    assert.match((await good(post('/query/explain', { connectionId: id, sql: 'SELECT * FROM ro WHERE id = 1', analyze: true }))).plan, /ActualRows/);
  });
  await check('cancelling a running query', async () => {
    const started = Date.now();
    const running = query("SELECT COUNT_BIG(*) FROM sys.all_columns a, sys.all_columns b, sys.all_columns c WHERE a.name <> b.name", { cancelToken: tag });
    await sleep(1000);
    assert.equal((await post('/query/cancel', { cancelToken: tag })).cancelled, true);
    const r = await running;
    assert.ok(r.cancelled, r.error || 'the query was not reported as cancelled');
    assert.ok(Date.now() - started < 10000);
  });
  await check('pooled: parallel queries, and nothing leaks into the next one', async () => {
    const pooled = addConn({ ...base, name: 'pooled', database: DB, pooled: 1 });
    const p = (sql, allowWrite = false) => post('/query', { connectionId: pooled, sql, allowWrite });
    const many = await Promise.all(Array.from({ length: 12 }, (_, i) => good(p(`SELECT ${i} AS i, DB_NAME() AS d`))));
    many.forEach((r, i) => assert.deepEqual(r.rows, [{ i, d: DB }]));
    for (const sql of [`USE ${DB2}`, 'SET ANSI_NULLS OFF', 'BEGIN TRANSACTION', 'CREATE TABLE #t (a int)', 'SELECT 1 AS broken FROM nowhere']) await p(sql, true);
    const { rows: [r] } = await good(p("SELECT DB_NAME() AS d, @@TRANCOUNT AS t, SESSIONPROPERTY('ANSI_NULLS') AS n, OBJECT_ID('tempdb..#t') AS o, @@SPID AS s", true));
    assert.deepEqual([r.d, r.t, r.n, r.o], [DB, 0, 1, null]);
    await good(p('INSERT INTO ro VALUES (50, 50)', true));
    assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB}.dbo.ro WHERE id = 50`))[0].n, 1);
    await q(`DELETE FROM ${DB}.dbo.ro WHERE id = 50`);
    const again = (await good(p('SELECT @@SPID AS s'))).rows[0].s;
    assert.equal((await good(p('SELECT @@SPID AS s'))).rows[0].s, again, 'a new connection for every query');
    await q(`KILL ${again}`);
    await good(p('SELECT 1 AS one'));
    const late = await drivers.executeQuery(conn({ pooled: 1, password: 'wrong' }), 'SELECT 1');
    assert.match(String(late.error), /login failed|password is wrong/i, 'a pool someone else opened let it in');
  });
  await check('the first of several errors is shown, and a wrong password is one clear error', async () => {
    assert.match((await query('SELECT * FROM nowhere')).error, /Invalid object name 'nowhere'/);
    assert.match((await query('ALTER TABLE ro ADD CONSTRAINT ck CHECK (v > 100)', { allowWrite: true })).error, /conflicted with the CHECK constraint/);
    assert.match((await query('ALTER TABLE ro DROP CONSTRAINT nothing', { allowWrite: true })).error, /'nothing' is not a constraint/);
    assert.match((await drivers.testConnection(conn({ password: 'wrong' }))).error, /login failed|password is wrong/i);
    await good(drivers.testConnection(conn()));
  });

  /* administration */
  await check('creating a user, granting, listing, revoking and dropping', async () => {
    const secret = "P'x\"\\1a;日本";
    const made = await good(post('/roles/create', { connectionId: id, name: LOGIN, password: secret }));
    assert.ok(!made.sql.includes('1a'), 'the password is in the response');
    await good(post('/roles/password', { connectionId: id, name: LOGIN, password: `${secret}2` }));
    (await open(DB, { username: LOGIN, password: `${secret}2` })).end();
    await good(post('/roles/grant', { connectionId: id, role: LOGIN, privileges: ['SELECT'], schema: 'dbo', object: 'ro' }));
    const g = await good(get(`/roles/grants?connectionId=${id}&role=${LOGIN}`));
    assert.ok(g.grants.some((x) => x.object === 'ro' && x.privilege === 'SELECT'), JSON.stringify(g.grants).slice(0, 200));
    await good(post('/roles/grant', { connectionId: id, action: 'REVOKE', role: LOGIN, privileges: ['SELECT'], schema: 'dbo', object: 'ro' }));
    assert.ok((await good(get(`/roles?connectionId=${id}`))).roles.some((x) => x.name === LOGIN));
    await good(post('/roles/drop', { connectionId: id, name: LOGIN, confirm: LOGIN }));
    assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB}.sys.database_principals WHERE name = '${LOGIN}'`))[0].n, 0);
  });
  await check('who blocks whom, the session list, and ending a session', async () => {
    const [a, b] = [await open(DB), await open(DB)];
    try {
      const pid = async (c) => (await c.query('SELECT @@SPID AS s')).rows[0].s;
      const [pa, pb] = [await pid(a), await pid(b)];
      await a.query('BEGIN TRANSACTION; UPDATE ro SET v = 10 WHERE id = 1');
      const waiting = b.query('UPDATE ro SET v = 11 WHERE id = 1').then(() => 'ran', (e) => e.message);
      await sleep(500);
      const r = await good(post('/admin/blocking', { connectionId: id }));
      assert.deepEqual([r.roots.map((x) => Number(x.pid)), r.blocked.map((x) => Number(x.pid))], [[pa], [pb]]);
      const s = await good(post('/admin/sessions', { connectionId: id }));
      assert.ok(s.sessions.some((x) => Number(x.pid) === pa && x.database === DB), JSON.stringify(s.sessions[0]));
      await good(post('/admin/kill', { connectionId: id, pid: pa }));
      assert.equal(await waiting, 'ran');
    } finally { a.end(); b.end(); }
  });
  await check('metrics, maintenance and logs', async () => {
    const { metrics } = await good(post('/admin/metrics', { connectionId: id }));
    assert.ok(metrics.sessions.total > 0 && metrics.tableCount > 3 && metrics.version && metrics.dbSizeBytes > 0, JSON.stringify(metrics).slice(0, 300));
    for (const action of ['analyze', 'reindex-table']) await good(post('/admin/maintenance', { connectionId: id, action, table: 'kid', schema: 'sales' }));
    assert.deepEqual((await good(post('/admin/logs', { connectionId: id }))).sources.map((x) => x.id), ['errorlog']);
    const log = await post('/admin/logs', { connectionId: id, source: 'errorlog' });
    // LocalDB has the procedure and not the service it asks.
    if (server.own) { assert.match(log.error, /log location not found/); assert.match(log.needs, /securityadmin/); return; }
    assert.ok(log.success, log.error);
    assert.ok(log.rows.length > 10 && log.rows.length <= 500 && log.rows.every((r) => r.LogDate && r.Text), JSON.stringify(log).slice(0, 300));
    assert.ok(log.rows[0].LogDate >= log.rows.at(-1).LogDate, 'newest first');
  });
  await check('performance reports', async () => {
    const { reports } = await good(get(`/admin/reports?connectionId=${id}`));
    for (const r of reports) await good(post('/admin/report', { connectionId: id, report: r.id }));
  });
  await check('what depends on a table', async () => {
    const r = await good(post('/admin/dependencies', { connectionId: id, schema: 'sales', name: 'kid' }));
    assert.match(JSON.stringify(r.impact), /v_kid/);
  });
} catch (err) {
  failures += 1;
  console.log(`FAIL  the run stopped early - ${err.stack}`);
} finally {
  for (const db of [DB, DB2]) await q(`IF DB_ID('${db}') IS NOT NULL BEGIN ALTER DATABASE ${db} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${db} END`).catch((e) => console.log(`cleanup: ${e.message}`));
  for (const l of [LOGIN, `${tag}r`]) await q(`IF SUSER_ID('${l}') IS NOT NULL DROP LOGIN ${l}`).catch(() => {});
  raw.end();
  for (const stop of stops) { try { stop(); } catch (e) { console.log(`cleanup: ${e.message}`); } }
  getDb().close();
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch (e) { console.log(`left behind: ${dir} (${e.code})`); }
}
console.log(failures ? `\nMSSQL FAILED (${failures})` : '\nMSSQL OK');
process.exit(failures ? 1 : 0);
