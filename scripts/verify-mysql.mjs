/**
 * verify-mysql.mjs — the app against a real MySQL and a real MariaDB.
 *
 * Every unit test for these engines talks to a stand-in, and a stand-in agrees
 * with whoever wrote it. The expected values here come from the server itself,
 * read over a second connection with CAST(… AS CHAR), so the driver under test
 * never checks its own work.
 *
 * Which servers (at least one is needed):
 *   MYSQL_URL / MARIADB_URL          mysql://user:password@host:port, already running
 *   MYSQL_BIN_DIR / MARIADB_BIN_DIR  the folder that contains bin/; a throwaway
 *                                    server is started on 127.0.0.1 and stopped
 *
 * The account needs to create databases and users. Everything created carries a
 * random name and is dropped at the end; nothing else on the server is changed.
 *
 * Every check runs twice, in child processes east and west of Greenwich: a date
 * that passes through a JavaScript Date moves in one of them.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const mysql = createRequire(new URL('../server/index.js', import.meta.url))('mysql2/promise');
const ZONES = { 'Asia/Kolkata': -330, 'America/Los_Angeles': 480 };   // getTimezoneOffset() in January
const PASSWORD = 'throwaway1';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

if (process.env.VERIFY_MYSQL_CHILD) await child(JSON.parse(process.env.VERIFY_MYSQL_CHILD));
else await parent();

/* ── parent: find or start the servers, run the children ─────────────────── */

async function parent() {
  const wanted = [['MySQL', 'MYSQL'], ['MariaDB', 'MARIADB']]
    .map(([name, v]) => ({ name, url: process.env[`${v}_URL`], bin: process.env[`${v}_BIN_DIR`] }));
  const given = wanted.filter((w) => w.url || w.bin);
  if (!given.length) {
    console.error('No server to test against. Set MYSQL_URL and/or MARIADB_URL (mysql://user:password@host:port),\n'
      + 'or MYSQL_BIN_DIR and/or MARIADB_BIN_DIR (the unpacked server folder that contains bin/).');
    process.exit(1);
  }
  for (const w of wanted) if (!given.includes(w)) console.log(`NOT TESTED  ${w.name}: no URL or BIN_DIR was given for it`);

  const dir = mkdtempSync(join(tmpdir(), 'verify-mysql-'));
  const stops = [];
  let failed = false;
  try {
    const pgPort = await freePort();
    const { default: EmbeddedPostgres } = await import('embedded-postgres');
    const pg = new EmbeddedPostgres({ postgresFlags: ['-c', 'io_method=sync'], databaseDir: join(dir, 'pg'), user: 'v', password: 'v', port: pgPort, persistent: false, onLog() {} });
    await pg.initialise();
    await pg.start();
    stops.push(() => pg.stop());
    // The two servers at the same time, the zones of one server in turn: the
    // read-only checks compare a global setting.
    await Promise.all(given.map(async (w) => {
      const url = w.url || await startServer(w, join(dir, w.name), stops);
      if (new URL(url).port === '5432') throw new Error('port 5432 is never used by this script');
      for (const zone of Object.keys(ZONES)) {
        const db = `v_${w.name}_${zone.split('/')[1]}`.toLowerCase();
        await pg.createDatabase(db);
        const env = { ...process.env, TZ: zone, VERIFY_MYSQL_CHILD: JSON.stringify({ name: w.name, url, zone, pg: { port: pgPort, database: db } }) };
        let out = '';
        const code = await new Promise((r) => {
          const p = spawn(process.execPath, [fileURLToPath(import.meta.url)], { env, stdio: ['ignore', 'pipe', 'pipe'] }).on('close', r);
          for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; });
        });
        console.log(`\n${w.name}, TZ=${zone}\n${out.trimEnd()}`);
        if (code !== 0) failed = true;
      }
    }));
  } catch (err) {
    console.error(`FAIL  ${err?.stack || 'the test PostgreSQL did not start'}`);
    failed = true;
  } finally {
    for (const stop of stops.reverse()) await Promise.resolve(stop()).catch(() => {});
    // A file still locked must not take the verdict below with it.
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    catch (err) { console.log(`Left behind: ${dir} (${err.code})`); }
  }
  console.log(failed ? '\nMYSQL FAILED' : '\nMYSQL OK');
  process.exit(failed ? 1 : 0);
}

/** A free odd port on loopback. */
async function freePort() {
  for (;;) {
    const port = await new Promise((resolve, reject) => {
      const s = createServer().on('error', reject).listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
    if (port % 2) return port;
  }
}

async function startServer({ name, bin }, dir, stops) {
  const exe = (...names) => {
    const hit = names.flatMap((n) => [join(bin, 'bin', `${n}.exe`), join(bin, 'bin', n), join(bin, 'scripts', n)]).find(existsSync);
    if (!hit) throw new Error(`${name}: none of ${names.join(', ')} is in ${bin}`);
    return hit;
  };
  const isMysql = name === 'MySQL';
  const data = join(dir, 'data');
  mkdirSync(dir, { recursive: true });
  const asRoot = process.getuid?.() === 0 ? ['--user=root'] : [];
  const run = (file, args) => new Promise((resolve, reject) => {
    let log = '';
    const p = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'] }).on('error', reject)
      .on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${file} exited with ${code}: ${log.slice(-500)}`))));
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { log += d; });
  });
  const server = isMysql ? exe('mysqld') : exe('mariadbd', 'mysqld');
  if (isMysql) await run(server, ['--no-defaults', '--initialize-insecure', `--datadir=${data}`, ...asRoot]);
  else {
    await run(exe('mariadb-install-db', 'mysql_install_db'), process.platform === 'win32'
      ? [`--datadir=${data}`]
      : ['--no-defaults', `--basedir=${bin}`, `--datadir=${data}`, '--auth-root-authentication-method=normal', ...asRoot]);
  }
  const port = await freePort();
  const proc = spawn(server, ['--no-defaults', `--datadir=${data}`, `--port=${port}`, '--bind-address=127.0.0.1',
    ...(isMysql ? ['--mysqlx=OFF'] : []),
    // Without it mysqld on Windows is a monitor and a child, and killing one leaves the other.
    ...(isMysql && process.platform === 'win32' ? ['--no-monitor'] : []),
    ...(process.platform === 'win32' ? [] : [`--socket=${join(dir, 's.sock')}`]), ...asRoot], { stdio: 'ignore' });
  const gone = new Promise((r) => { proc.on('exit', r); });
  const open = (password) => mysql.createConnection({ host: '127.0.0.1', port, user: 'root', password });
  stops.push(async () => {
    await open(PASSWORD).then((c) => c.query('SHUTDOWN')).catch(() => proc.kill());
    await Promise.race([gone, sleep(15000).then(() => proc.kill())]);
  });
  for (let i = 0; ; i++) {
    try {
      const c = await open('');
      await c.query(`ALTER USER 'root'@'localhost' IDENTIFIED BY '${PASSWORD}'`);
      await c.end();
      return `mysql://root:${PASSWORD}@127.0.0.1:${port}`;
    } catch (err) {
      if (i > 150 || proc.exitCode !== null) throw new Error(`${name} did not start: ${err.message}`, { cause: err });
      await sleep(200);
    }
  }
}

/* ── child: every check, in one time zone, against one server ────────────── */

async function child({ name, url, zone, pg }) {
  const u = new URL(url);
  const server = { host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password) };
  const type = name === 'MySQL' ? 'mysql' : 'mariadb';
  const tag = `v${Math.random().toString(36).slice(2, 8)}`;
  const DB = `${tag}_a`;
  const DB2 = `${tag}_b`;
  const account = `${tag}@localhost`;

  let failures = 0;
  const check = async (label, fn) => {
    const t0 = Date.now();
    try { await fn(); console.log(`  PASS  ${label}${Date.now() - t0 > 2000 ? ` (${Math.round((Date.now() - t0) / 1000)} s)` : ''}`); }
    catch (err) { failures += 1; console.log(`  FAIL  ${label} - ${String(err.message).split('\n').slice(0, 12).join(' ').slice(0, 400)}`); }
  };
  // A driver that warns on every connection is a driver that breaks on upgrade.
  const warnings = [];
  const realError = console.error;
  console.error = (...a) => { if (/Ignoring invalid/.test(String(a[0]))) warnings.push(a[0]); else realError(...a); };

  const dir = mkdtempSync(join(tmpdir(), 'verify-mysql-app-'));
  const apiPort = await freePort();
  Object.assign(process.env, { DB_PATH: join(dir, 'app.sqlite'), ALLOW_DB_WRITES: '1', PORT: String(apiPort), HOST: '127.0.0.1' });
  delete process.env.REQUIRE_AUTH;

  const raw = await mysql.createConnection({ ...server, multipleStatements: true, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true });
  const q = async (sql, params) => (await raw.query(sql, params))[0];

  const { getDb } = await import('../server/db.js');
  const { encryptSecret } = await import('../server/crypto.js');
  await import('../server/index.js');
  const api = `http://127.0.0.1:${apiPort}/api`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${api}/health`).then((r) => r.ok, () => false)) break;
    await sleep(100);
  }
  const post = async (path, body) => (await fetch(`${api}${path}`, {
    // A kept-alive socket can be closed by the server in the moment it is used again.
    method: 'POST', headers: { 'Content-Type': 'application/json', Connection: 'close' }, body: JSON.stringify(body),
  })).json();
  const get = async (path) => (await fetch(`${api}${path}`)).json();
  /** The call must succeed; its error is the check's failure text. */
  const good = async (promise) => { const r = await promise; assert.ok(r.success, r.error || JSON.stringify(r).slice(0, 300)); return r; };

  const addConn = (row) => {
    const cols = Object.keys(row);
    return Number(getDb().prepare(`INSERT INTO connections (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...Object.values(row)).lastInsertRowid);
  };
  const base = { type, host: server.host, port: server.port, username: server.user, password: encryptSecret(server.password), ssl: 0 };
  const id = addConn({ ...base, name: 'main', database: DB });
  const id2 = addConn({ ...base, name: 'second', database: DB2 });
  const pooled = addConn({ ...base, name: 'pooled', database: DB, pooled: 1 });
  const lite = addConn({ name: 'lite', type: 'sqlite', filepath: join(dir, 'target.sqlite') });
  const pgId = addConn({ name: 'pg', type: 'postgresql', host: '127.0.0.1', port: pg.port, database: pg.database, username: 'v', password: encryptSecret('v'), ssl: 0 });

  const query = (sql, extra = {}) => post('/query', { connectionId: id, sql, ...extra });
  const write = (sql, extra = {}) => good(query(sql, { allowWrite: true, ...extra }));
  const rows = (table, extra = {}) => good(post('/data/rows', { connectionId: id, table, ...extra }));

  const TYPES = ['d', 'dt0', 'dt', 'ts', 'tm', 'tm3', 'y', 'zd', 'zdt', 'zts', 'big', 'ubig', 'de', 'fl', 'js', 'bi', 'bl', 'tx', 'en', 'se'];
  /** The rows as the server itself prints them. */
  const truth = (table, cols, db = DB, order = 'id') => q(`SELECT ${cols.map((c) => (c === 'bl' ? 'HEX(bl) AS bl' : c === 'bi' ? 'bi+0 AS bi' : `CAST(\`${c}\` AS CHAR) AS \`${c}\``)).join(', ')} FROM \`${db}\`.\`${table}\` ORDER BY ${order}`);
  const text = (v) => (v === null || v === undefined ? v ?? null
    : v?.type === 'Buffer' ? Buffer.from(v.data).toString('hex').toUpperCase()
      : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const same = (got, want, cols) => {
    assert.equal(got.length, want.length, `row count ${got.length}, expected ${want.length}`);
    want.forEach((w, i) => cols.forEach((c) => assert.equal(text(got[i][c]), w[c] === null ? null : String(w[c]), `${c}: got ${text(got[i][c])}, the server has ${w[c]}`)));
  };

  try {
    await check(`this process really runs in ${zone}`, () => assert.equal(new Date(2024, 0, 10).getTimezoneOffset(), ZONES[zone]));

    await q(`CREATE DATABASE ${DB} CHARACTER SET utf8mb4; CREATE DATABASE ${DB2} CHARACTER SET utf8mb4; USE ${DB}; SET SESSION sql_mode=''`);
    // Midnight, zero dates, a minute before the day turns, 34 hours, integers past 2^53.
    await q(`CREATE TABLE types_t (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, d DATE, dt0 DATETIME, dt DATETIME(6), ts TIMESTAMP(6) NULL,
      tm TIME(6), tm3 TIME(3), y YEAR, zd DATE, zdt DATETIME, zts TIMESTAMP NULL, big BIGINT, ubig BIGINT UNSIGNED, de DECIMAL(30,10), fl FLOAT,
      js JSON, bi BIT(8), bl BLOB, tx VARCHAR(100), en ENUM('a','b,c'), se SET('x','y')) ENGINE=InnoDB`);
    await q(`INSERT INTO types_t VALUES (1, '2024-03-10', '2024-03-10 00:00:00', '2024-03-10 02:30:00.123456', '2024-03-09 23:59:59.654321',
      '-34:56:07.000056', '10:00:00.020', 2024, '0000-00-00', '0000-00-00 00:00:00', '0000-00-00 00:00:00', 9007199254740993, 18446744073709551615,
      12345678901234567890.1234567891, 1.1, '{"n": 9007199254740993, "s": "x"}', 5, x'00FF01', 'héllo 😀 \\\\ '' " é', 'b,c', 'x,y'),
      (2${', NULL'.repeat(TYPES.length)})`);

    /* values */
    const want = await truth('types_t', TYPES);
    await check('the grid shows every value as the server prints it', async () => same((await rows('types_t', { orderBy: 'id' })).rows, want, TYPES));
    await check('a filtered grid (bound values) shows the same values', async () => same((await rows('types_t', { filters: [{ col: 'id', op: '=', value: 1 }] })).rows, want.slice(0, 1), TYPES));
    await check('paging and the row count work', async () => {
      const r = await rows('types_t', { orderBy: 'id', page: 1, pageSize: 1 });
      assert.deepEqual([r.rows.length, String(r.rows[0].id), r.total], [1, '2', 2]);
    });
    await check('a filter on an integer past 2^53 is exact', async () => {
      assert.equal((await rows('types_t', { filters: [{ col: 'big', op: '=', value: '9007199254740993' }] })).rows.length, 1);
      assert.equal((await rows('types_t', { filters: [{ col: 'big', op: '=', value: '9007199254740992' }] })).rows.length, 0);
    });
    await check('the SQL editor shows the same values', async () => same((await good(query('SELECT * FROM types_t ORDER BY id'))).rows, want, TYPES));
    await check('a manual-commit session shows the same values', async () => {
      const s = await good(post('/txn/begin', { connectionId: id }));
      try { same((await good(post('/txn/exec', { sessionId: s.sessionId, sql: 'SELECT * FROM types_t ORDER BY id' }))).rows, want, TYPES); }
      finally { await post('/txn/end', { sessionId: s.sessionId, action: 'rollback' }); }
    });
    const stream = (sql, format, table) => fetch(`${api}/export/stream?${new URLSearchParams({ connectionId: id, sql, format, table: table || '' })}`);
    await check('a CSV export has the same dates, from one snapshot', async () => {
      const cols = ['d', 'dt0', 'dt', 'ts', 'tm', 'tm3', 'y', 'zd', 'zdt', 'zts', 'big', 'ubig', 'de', 'fl'];
      const value = (s) => s.trim().replace(/(:\d\d\.\d*?)0+(?=,)/g, '$1');   // .020 and .020000 are one time
      const res = await stream(`SELECT ${cols.join(',')} FROM types_t WHERE id = 1`, 'csv');
      const body = await res.text();
      assert.equal(value(body), value(`${cols.join(',')}\n${cols.map((c) => want[0][c]).join(',')}`));
      assert.equal(res.headers.get('x-export-snapshot'), 'repeatable-read');
    });

    /* edits */
    const EDIT = { d: '2024-12-31', dt0: '2024-12-31 00:00:00', dt: '2024-11-03 01:30:00.000001', ts: '2024-12-31 23:30:00.000001', tm: '23:59:59.999999',
      y: '1999', big: '-9007199254740993', ubig: '9007199254740995', de: '0.0000000001', js: '{"a": [1, "\\u00e9"]}', tx: 'back\\slash \' " \u{1F600}', en: 'a', se: 'y', fl: '2.5', bi: '6' };
    const EDITED = Object.keys(EDIT);
    const holds = async (rowId) => {
      const [r] = await q(`SELECT ${EDITED.map((c) => (c === 'js' ? "JSON_UNQUOTE(JSON_EXTRACT(js, '$.a[1]')) = 'é' AS js"
        : `${c === 'bi' ? 'bi+0' : c} <=> ${raw.escape(EDIT[c])} AS ${c}`)).join(', ')} FROM ${DB}.types_t WHERE id = ${rowId}`);
      const wrong = EDITED.filter((c) => Number(r[c]) !== 1);
      assert.deepEqual(wrong, [], `stored wrongly: ${wrong.join(', ')}`);
    };
    await check('editing a cell stores the date, microseconds and digits typed', async () => {
      const r = await good(post('/data/update', { connectionId: id, table: 'types_t', pk: { id: 2 }, changes: EDIT }));
      assert.equal(r.affected, 1);
      await holds(2);
    });
    await check('adding a row stores the same, and returns its key', async () => {
      const r = await good(post('/data/insert', { connectionId: id, table: 'types_t', values: EDIT }));
      assert.equal(Number(r.insertId), 3);
      await holds(3);
    });
    await check('the same edit inside a manual-commit session, committed', async () => {
      const s = await good(post('/txn/begin', { connectionId: id }));
      const r = await good(post('/data/insert', { connectionId: id, table: 'types_t', values: EDIT, sessionId: s.sessionId }));
      assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB}.types_t WHERE id = ${r.insertId}`))[0].n, '0');
      await good(post('/txn/end', { sessionId: s.sessionId, action: 'commit' }));
      await holds(r.insertId);
    });
    await check('a value read from the grid finds its own row again', async () => {
      const [r] = (await rows('types_t', { filters: [{ col: 'id', op: '=', value: 1 }] })).rows;
      const u = await good(post('/data/update', { connectionId: id, table: 'types_t', pk: { d: r.d, dt: r.dt, ts: r.ts, tm: r.tm, big: r.big, ubig: r.ubig, de: r.de }, changes: { tx: r.tx } }));
      assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB}.types_t WHERE id=1 AND tx=${raw.escape(r.tx)}`))[0].n, '1');
      assert.ok(u.success);
    });
    await check('deleting a row', async () => {
      assert.equal((await good(post('/data/delete', { connectionId: id, table: 'types_t', pk: { id: 3 } }))).affected, 1);
      await q(`DELETE FROM ${DB}.types_t WHERE id > 2`);
    });

    /* structure */
    await q(`USE ${DB};
      CREATE TABLE parent (a INT UNSIGNED NOT NULL, b VARCHAR(20) NOT NULL, PRIMARY KEY (a, b)) COMMENT='the parent''s table';
      INSERT INTO parent VALUES (1,'x'),(2,'y');
      CREATE TABLE zero (id INT AUTO_INCREMENT PRIMARY KEY); SET SESSION sql_mode='NO_AUTO_VALUE_ON_ZERO'; INSERT INTO zero VALUES (0),(1); SET SESSION sql_mode='';
      CREATE TABLE kid (id INT AUTO_INCREMENT PRIMARY KEY, pa INT UNSIGNED, pb VARCHAR(20), qty SMALLINT UNSIGNED NOT NULL DEFAULT 7,
        label VARCHAR(40) NOT NULL DEFAULT 'it''s', state ENUM('on','off') NOT NULL DEFAULT 'on', price DECIMAL(10,2) UNSIGNED, flag TINYINT(1) DEFAULT 1,
        made DATETIME(6) DEFAULT CURRENT_TIMESTAMP(6), changed TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP, note TEXT COMMENT 'free text',
        twice INT GENERATED ALWAYS AS (qty * 2) VIRTUAL, kept INT GENERATED ALWAYS AS (qty * 3) STORED,
        UNIQUE KEY uq_label (label), KEY ix_state (state, qty), CONSTRAINT ck_qty CHECK (qty < 1000),
        CONSTRAINT fk_kid FOREIGN KEY (pa, pb) REFERENCES parent (a, b) ON DELETE CASCADE ON UPDATE SET NULL);
      INSERT INTO kid (pa, pb, label, note) VALUES (1,'x','one','back\\\\slash; semi''colon'),(2,'y','two','line\\nbreak\\\\');`);
    await q(`CREATE VIEW v_kid AS SELECT id, label, qty FROM kid WHERE qty < 500`);
    await q(`CREATE TRIGGER tr_kid BEFORE INSERT ON kid FOR EACH ROW BEGIN IF NEW.note IS NULL THEN SET NEW.note = 'none'; END IF; END`);
    await q(`CREATE PROCEDURE pr_two(IN n INT) BEGIN SELECT n AS first; SELECT n + 1 AS second; END`);
    await q(`CREATE FUNCTION fn_plus(n INT) RETURNS INT DETERMINISTIC RETURN n + 1`);
    await q(`CREATE EVENT ev_never ON SCHEDULE EVERY 1 YEAR DISABLE DO DELETE FROM kid WHERE id < 0`);

    let model = null;
    const table = (n) => { assert.ok(model, 'introspection failed'); const t = model.tables.find((x) => x.name === n); assert.ok(t, `${n} is missing`); return t; };
    const column = (t, c) => { const x = table(t).columns.find((y) => y.name === c); assert.ok(x, `${t}.${c} is missing`); return x; };
    await check('the schema can be read', async () => { model = await good(post('/schema/introspect', { connectionId: id })); });
    await check('primary keys, a two-column foreign key and its rules', () => {
      assert.deepEqual(table('parent').primaryKey, ['a', 'b']);
      const [fk] = table('kid').foreignKeys;
      assert.deepEqual([fk.name, fk.columns, fk.refTable, fk.refColumns, fk.onDelete, fk.onUpdate], ['fk_kid', ['pa', 'pb'], 'parent', ['a', 'b'], 'CASCADE', 'SET NULL']);
    });
    await check('indexes, unique keys and check constraints', () => {
      const ix = table('kid').indices.find((i) => i.name === 'ix_state');
      assert.deepEqual([ix.columns, ix.unique], [['state', 'qty'], false]);
      assert.deepEqual(table('kid').uniques.map((x) => x.name), ['uq_label']);
      const [ck, ...more] = table('kid').checks;
      assert.equal(more.length, 0);
      assert.match(ck.definition, /qty.*1000/);
    });
    await check('column types keep unsigned, the enum members, sizes and precision', () => {
      assert.match(column('kid', 'pa').type, /^int(\(\d+\))? unsigned$/);
      assert.equal(column('kid', 'state').type, "enum('on','off')");
      assert.equal(column('kid', 'label').type, 'varchar(40)');
      assert.equal(column('kid', 'price').type, 'decimal(10,2) unsigned');
      assert.equal(column('kid', 'made').type, 'datetime(6)');
    });
    await check('comments, auto-increment, nullability and view definitions', () => {
      assert.equal(table('parent').comment, "the parent's table");
      assert.equal(column('kid', 'note').comment, 'free text');
      assert.deepEqual([column('kid', 'id').isAutoIncrement, column('kid', 'qty').nullable, column('kid', 'note').nullable], [true, false, true]);
      assert.match(table('v_kid').definition, /select/i);
    });
    await check('defaults are SQL that can be written back', () => {
      assert.equal(column('kid', 'qty').default, '7');
      assert.equal(column('kid', 'label').default, "'it''s'");
      assert.match(column('kid', 'made').default, /^current_timestamp\(6\)$/i);
      assert.equal(column('kid', 'note').default, null);
      assert.match(column('kid', 'changed').default, /^NULL ON UPDATE current_timestamp(\(\))?$/i);
    });
    await check('routines, triggers and events are listed', () => {
      assert.ok(model);
      const names = Object.fromEntries(model.routines.map((r) => [r.name, r.type]));
      assert.deepEqual(names, { pr_two: 'PROCEDURE', fn_plus: 'FUNCTION', tr_kid: 'TRIGGER', ev_never: 'EVENT' });
    });
    await check('the database list has ours and no system database', async () => {
      const { databases } = await good(post('/schema/databases', { connectionId: id }));
      assert.ok(databases.includes(DB) && databases.includes(DB2));
      assert.ok(!databases.some((d) => ['mysql', 'sys', 'information_schema', 'performance_schema'].includes(d)));
    });
    await check('search finds text in a table', async () => {
      const r = await good(post('/search', { connectionId: id, term: 'semi' }));
      assert.deepEqual([r.matches.map((m) => m.table), r.skippedErrors], [['kid'], 0]);
    });

    /* views, triggers and routines, the way the object editor does it */
    const { buildRelationalSchema, allTables } = await import('../src/utils/relationalModel.js');
    const { replaceSql, dropSql, wrapView, sourceSql, pickSource, objectsFromSchema } = await import('../src/utils/objectDdl.js');
    const apply = async (plan) => { for (const s of plan.statements) await write(s); };
    await check('creating a view from its SELECT', async () => {
      await apply(replaceSql('mysql', { type: 'view', schema: DB, name: 'v_new', definition: wrapView('mysql', { schema: DB, name: 'v_new', body: `SELECT a, b FROM ${DB}.parent` }) }));
      assert.equal((await rows('v_new')).rows.length, 2);
    });
    await check('opening a view, changing it and saving it', async () => {
      const src = pickSource((await good(query(sourceSql('mysql', { type: 'view', schema: DB, name: 'v_new' })))).rows[0]);
      const body = `${wrapView('mysql', { schema: DB, name: 'v_new', body: src })} WHERE a = 2`;
      await apply(replaceSql('mysql', { type: 'view', schema: DB, name: 'v_new', definition: body }));
      assert.deepEqual((await rows('v_new')).rows, [{ a: 2, b: 'y' }]);
    });
    await check('editing and adding rows through a view', async () => {
      assert.equal((await good(post('/data/update', { connectionId: id, table: 'v_kid', pk: { id: 1 }, changes: { qty: 11 } }))).affected, 1);
      const r = await good(post('/data/insert', { connectionId: id, table: 'v_kid', values: { label: 'three', qty: 3 } }));
      const [k] = await q(`SELECT qty, note, twice FROM ${DB}.kid WHERE id = ${r.insertId}`);
      assert.deepEqual([k.qty, k.note, k.twice], [3, 'none', 6]);
      assert.equal((await good(post('/data/delete', { connectionId: id, table: 'v_kid', pk: { id: r.insertId } }))).affected, 1);
    });
    await check('the row editor recognises a simple view and the key of its table', async () => {
      const { isUpdatable } = await import('../src/utils/updatableView.js');
      const all = allTables(buildRelationalSchema(model, { engine: type }));
      const v = isUpdatable(all.find((t) => t.name === 'v_kid'), 'mysql', all);
      assert.deepEqual([v.updatable, v.keyColumns], [true, ['id']], v.reason);
    });
    await check('dropping a view', async () => {
      await write(dropSql('mysql', { type: 'view', schema: DB, name: 'v_new' }));
      assert.equal((await query('SELECT * FROM v_new')).success, false);
    });
    for (const [ty, n, from, to, probe, expect] of [
      ['trigger', 'tr_kid', "'none'", "'nothing'", null, null],
      ['procedure', 'pr_two', 'n + 1', 'n + 2', 'CALL pr_two(1)', [{ first: 1 }]],
      ['function', 'fn_plus', 'n + 1', 'n + 5', 'SELECT fn_plus(1) AS r', [{ r: 6 }]],
    ]) {
      await check(`opening a ${ty}, changing it and saving it`, async () => {
        assert.ok(model && objectsFromSchema(model).some((o) => o.name === n && o.type === ty), 'not in the object list');
        const src = pickSource((await good(query(sourceSql('mysql', { type: ty, schema: DB, name: n })))).rows[0]);
        assert.ok(src.includes(from), `source not found: ${src.slice(0, 80)}`);
        await apply(replaceSql('mysql', { type: ty, schema: DB, name: n, definition: src.replace(from, to) }));
        const now = pickSource((await good(query(sourceSql('mysql', { type: ty, schema: DB, name: n })))).rows[0]);
        assert.ok(now.includes(to), 'the change is not in force');
        if (probe) assert.deepEqual((await write(probe)).rows, expect);
      });
    }

    await check('renaming a column keeps its default, comment and numbering', async () => {
      const { diffTableToDDL } = await import('../src/utils/ddlGenerate.js');
      await q(`CREATE TABLE ${DB}.ren (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, b INT, a VARCHAR(9) NOT NULL DEFAULT 'x''y' COMMENT 'it''s',
        t TIMESTAMP(3) NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3), g INT GENERATED ALWAYS AS (b + 1) VIRTUAL)`);
      const shape = () => q("SELECT column_type AS ty, is_nullable AS n, column_default AS d, extra AS e, column_comment AS c FROM information_schema.columns WHERE table_schema=? AND table_name='ren' ORDER BY ordinal_position", [DB]);
      const was = await shape();
      const live = await good(post('/schema/introspect', { connectionId: id }));
      const before = allTables(buildRelationalSchema(live, { engine: type })).find((t) => t.name === 'ren');
      const after = { ...before, columns: before.columns.map((c) => ({ ...c, originalName: c.name, name: /[bg]/.test(c.name) ? c.name : `${c.name}2` })) };
      for (const s of diffTableToDDL(before, after, 'mysql')) await write(s.replace(/;$/, ''));
      assert.deepEqual(await shape(), was);
      await q(`DROP TABLE ${DB}.ren`);
    });

    /* dump, restore, transfer */
    const { generateSqlDump, readAllRows } = await import('../src/utils/sqlDumpExport.js');
    const KID = ['id', 'pa', 'pb', 'qty', 'label', 'state', 'price', 'flag', 'made', 'changed', 'note', 'twice', 'kept'];
    await check('a dump restores every table with every value', async () => {
      await good(Promise.resolve(model || { success: false, error: 'introspection failed' }));
      const m = buildRelationalSchema(model, { engine: type });
      const data = {};
      for (const t of model.tables.filter((x) => !/view/i.test(x.type))) {
        const r = await readAllRows((a) => post('/data/rows', { connectionId: id, ...a }), { schema: DB, table: t.name }, 1000);
        assert.equal(r.error, null);
        data[`${DB}.${t.name}`] = r.rows;
      }
      const sql = generateSqlDump(m, data, { engine: type, generatedAt: 0 });
      const r = await post('/backup/restore', { connectionId: id2, sql, confirm: 'second' });
      assert.ok(r.success, `${r.error} at ${(r.results || []).at(-1)?.sql}`);
      for (const [t, cols, order] of [['types_t', TYPES, 'id'], ['zero', ['id'], 'id'], ['parent', ['a', 'b'], 'a'], ['kid', KID, 'id']]) {
        assert.deepEqual(await truth(t, cols, DB2, order), await truth(t, cols, DB, order), t);
      }
      const shape = async (db) => (await q(`SELECT table_name AS t, column_name AS c, column_type AS ty, is_nullable AS n, column_default AS d, extra AS e
        FROM information_schema.columns WHERE table_schema = ? AND table_name IN ('types_t','parent','kid') ORDER BY 1, ordinal_position`, [db]));
      assert.deepEqual(await shape(DB2), await shape(DB), 'column definitions');
      const parts = (db) => q('SELECT constraint_name AS n, constraint_type AS t FROM information_schema.table_constraints WHERE table_schema = ? ORDER BY table_name, 1', [db]);
      assert.deepEqual(await parts(DB2), await parts(DB), 'constraints');
    });
    await check('a mysqldump-style file restores: escapes, # comments, /*! */ and DELIMITER', async () => {
      const sql = "/*!40101 SET NAMES utf8mb4 */;\n# a comment; with a semicolon\nCREATE TABLE md (id INT PRIMARY KEY, t TEXT);\n"
        + "INSERT INTO md VALUES (1,'it\\'s; one'),(2,'ends in \\\\'),(3,'x;y');\n"
        + "DELIMITER ;;\n/*!50003 CREATE*/ /*!50003 TRIGGER md_t BEFORE INSERT ON md FOR EACH ROW BEGIN SET NEW.t = CONCAT(NEW.t, ';'); END */;;\nDELIMITER ;\n"
        + "/*!50001 CREATE VIEW md_v AS SELECT id FROM md */;\nINSERT INTO md VALUES (4,'z');\n";
      const r = await post('/backup/restore', { connectionId: id2, sql, confirm: 'second' });
      assert.ok(r.success, `${r.error} at ${(r.results || []).at(-1)?.sql}`);
      assert.equal(r.transactional, false, 'DDL commits by itself here, so the restore must not claim one transaction');
      assert.deepEqual((await q(`SELECT t FROM ${DB2}.md ORDER BY id`)).map((x) => x.t), ["it's; one", 'ends in \\', 'x;y', 'z;']);
      assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB2}.md_v`))[0].n, '4');
    });
    await check('a restore of rows alone that fails half way leaves none of them', async () => {
      const sql = "-- rows\nINSERT INTO md VALUES (10,'a');\nINSERT INTO md VALUES (11,'b');\nINSERT INTO md VALUES (10,'again');\n";
      const r = await post('/backup/restore', { connectionId: id2, sql, confirm: 'second' });
      assert.deepEqual([r.success, r.transactional, r.action, r.failedAt], [false, true, 'rollback', 2]);
      assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB2}.md WHERE id >= 10`))[0].n, '0');
      const c = await post('/backup/restore', { connectionId: id2, sql, confirm: 'second', continueOnError: true });
      assert.deepEqual([c.success, c.ran], [false, 3]);
      assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB2}.md WHERE id >= 10`))[0].n, '2');
    });
    await check('an SQL export runs on the server it came from', async () => {
      await q(`CREATE TABLE ${DB2}.exp LIKE ${DB}.types_t; SET SESSION sql_mode=''`);
      const body = await (await stream('SELECT * FROM types_t', 'sql', 'exp')).text();
      const s = await good(post('/txn/begin', { connectionId: id2 }));
      await good(post('/txn/exec', { sessionId: s.sessionId, sql: "SET SESSION sql_mode=''" }));
      for (const stmt of body.split(/;\n/).filter(Boolean)) await good(post('/txn/exec', { sessionId: s.sessionId, sql: stmt }));
      await good(post('/txn/end', { sessionId: s.sessionId, action: 'commit' }));
      assert.deepEqual(await truth('exp', TYPES, DB2), await truth('types_t', TYPES));
    });

    const MOVE = ['id', 'd', 'dt', 'tm', 'big', 'de', 'tx', 'js', 'bl'];
    await q(`USE ${DB}; CREATE TABLE moves (id INT UNSIGNED PRIMARY KEY, d DATE, dt DATETIME(6), tm TIME(6), big BIGINT, de DECIMAL(30,10), tx VARCHAR(400), js JSON, bl BLOB);
      INSERT INTO moves VALUES (1,'2024-03-10','2024-03-10 02:30:00.123456','23:59:59.123456',9007199254740993,12345678901234567890.1234567891,REPEAT('é',300),'{"n": 9007199254740993}',x'00FF01'),
        (2,'1999-12-31','1999-12-31 23:59:59.000009','00:00:00.000001',-9007199254740993,-0.0000000001,'b\\\\s','[]',x'')`);
    const columnMap = Object.fromEntries(MOVE.map((c) => [c, c]));
    await check('copying a table to another MySQL database', async () => {
      const r = await good(post('/data/transfer-schema', { sourceConnectionId: id, targetConnectionId: id2, tables: ['moves'] }));
      assert.equal(r.results[0].copied, 2);
      assert.deepEqual(await truth('moves', MOVE, DB2), await truth('moves', MOVE));
    });
    await check('copying into an existing table, and emptying it first', async () => {
      const r = await good(post('/data/transfer', { sourceConnectionId: id, sourceTable: 'moves', targetConnectionId: id2, targetTable: 'moves', columnMap, truncate: true }));
      assert.equal(r.copied, 2);
      assert.deepEqual(await truth('moves', MOVE, DB2), await truth('moves', MOVE));
    });
    await check('a copy that fails after emptying the target puts the rows back', async () => {
      const r = await post('/data/transfer', { sourceConnectionId: id, sourceTable: 'moves', targetConnectionId: id2, targetTable: 'moves', columnMap: { ...columnMap, tx: 'd', d: 'tx' }, truncate: true });
      assert.equal(r.success, false);
      assert.deepEqual(await truth('moves', MOVE, DB2), await truth('moves', MOVE));
    });
    for (const [label, other] of [['PostgreSQL', pgId], ['SQLite', lite]]) {
      // Left out is what the other engine's own reader rounds: numbers inside
      // PostgreSQL's jsonb, integers and decimals SQLite holds as numbers.
      const cols = MOVE.filter((c) => !(label === 'SQLite' ? ['big', 'de'] : ['js']).includes(c));
      await check(`copying to ${label} and back`, async () => {
        const r = await good(post('/data/transfer-schema', { sourceConnectionId: id, targetConnectionId: other, tables: ['moves'] }));
        assert.equal(r.results[0].copied, 2);
        await q(`DELETE FROM ${DB2}.moves`);
        const b = await good(post('/data/transfer', { sourceConnectionId: other, sourceTable: 'moves', targetConnectionId: id2, targetTable: 'moves', columnMap: Object.fromEntries(cols.map((c) => [c, c])) }));
        assert.equal(b.copied, 2);
        assert.deepEqual(await truth('moves', cols, DB2), await truth('moves', cols));
      });
    }
    await check('a table created from a PostgreSQL one keeps microseconds, decimals and length', async () => {
      await good(post('/query', { connectionId: pgId, allowWrite: true, sql: `CREATE TABLE pgt AS SELECT 1 AS id, '2024-03-10 02:30:00.123456'::timestamp AS ts, '2024-03-10 02:30:00.123456+00'::timestamptz AS tz, '2024-03-10T02:30:00.123456Z'::text AS iso,
        '23:59:59.000009'::time AS t, 1234.5678901234::numeric(30,10) AS n, 0.000000001::numeric AS un, 9007199254740993 AS big, repeat('x', 300)::varchar(400) AS tx, '\\x00ff01'::bytea AS b, true AS yes` }));
      const r = await good(post('/data/transfer-schema', { sourceConnectionId: pgId, targetConnectionId: id2, tables: ['pgt'] }));
      assert.ok(!r.results[0].error, r.results[0].error);
      await good(post('/data/transfer', { sourceConnectionId: pgId, sourceTable: 'pgt', targetConnectionId: id2, targetTable: 'pgt', columnMap: { id: 'id', tz: 'tz', iso: 'iso' } }));
      const both = await q(`SELECT CAST(tz AS CHAR) AS tz, iso FROM ${DB2}.pgt`);
      for (const b of both) assert.deepEqual({ ...b }, { tz: '2024-03-10 02:30:00.123456', iso: '2024-03-10T02:30:00.123456Z' });
      const [x] = await q(`SELECT CAST(ts AS CHAR) AS ts, CAST(tz AS CHAR) AS tz, CAST(t AS CHAR) AS t, CAST(n AS CHAR) AS n, un = 0.000000001 AS un, CAST(big AS CHAR) AS big, LENGTH(tx) = 300 AS tx, HEX(b) AS b, yes FROM ${DB2}.pgt WHERE yes IS NOT NULL`);
      assert.deepEqual(Object.fromEntries(Object.entries(x).map(([k, v]) => [k, String(v)])), { ts: '2024-03-10 02:30:00.123456', tz: '2024-03-10 02:30:00.123456', t: '23:59:59.000009', n: '1234.5678901234', un: '1', big: '9007199254740993', tx: '1', b: '00FF01', yes: '1' });
    });
    await check('bulk import, and import that updates on a duplicate key', async () => {
      const send = (list, mode) => good(post('/data/bulk-insert', { connectionId: id, table: 'moves', columns: ['id', 'd', 'dt', 'big'], rows: list, mode, keyColumns: ['id'] }));
      await send([[5, '2024-01-01', '2024-01-01 00:00:00', '9007199254740995'], [6, '2024-07-01', '2024-07-01 12:00:00.5', 1]], 'insert');
      await send([[5, '2024-01-02', '2024-01-02 00:00:00', '9007199254740997']], 'upsert');
      const [r] = await q(`SELECT d, CAST(big AS CHAR) AS big FROM ${DB}.moves WHERE id = 5`);
      assert.deepEqual([r.d, r.big], ['2024-01-02', '9007199254740997']);
    });
    await check('80,000 values in one import, and in one copy', async () => {
      await q(`CREATE TABLE ${DB}.many (id INT PRIMARY KEY, a INT, b VARCHAR(20), bi BIT(8)); CREATE TABLE ${DB2}.many LIKE ${DB}.many`);
      const list = Array.from({ length: 20000 }, (_, i) => [String(i), String(i * 2), `row ${i}`, String(i % 200)]);
      assert.equal((await good(post('/data/bulk-insert', { connectionId: id, table: 'many', columns: ['id', 'a', 'b', 'bi'], rows: list }))).inserted, 20000);
      await good(post('/data/transfer', { sourceConnectionId: id, sourceTable: 'many', targetConnectionId: id2, targetTable: 'many', columnMap: { id: 'id', a: 'a', b: 'b', bi: 'bi' } }));
      const sum = async (db) => ({ ...(await q(`SELECT COUNT(*) AS n, SUM(a) AS a, SUM(CRC32(b)) AS b, SUM(bi+0) AS bi FROM ${db}.many`))[0] });
      const all = await sum(DB);
      assert.deepEqual([String(all.n), String(all.a), String(all.bi)], ['20000', '399980000', '1990000']);
      assert.deepEqual(await sum(DB2), all);
    });
    await check('duplicating, renaming, emptying and dropping a table', async () => {
      const op = (body) => good(post('/schema/table-op', { connectionId: id, schema: DB, ...body }));
      await op({ table: 'kid', op: 'duplicate', newName: 'kid2', withData: true });
      assert.deepEqual(await truth('kid2', KID), await truth('kid', KID));
      await op({ table: 'kid2', op: 'rename', newName: 'kid3' });
      await op({ table: 'kid3', op: 'truncate', confirm: 'kid3' });
      assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB}.kid3`))[0].n, '0');
      await op({ table: 'kid3', op: 'drop', confirm: 'kid3' });
    });
    await check('writing a table comment', async () => {
      await good(post('/schema/comment', { connectionId: id, table: 'parent', comment: "it's a \\ test" }));
      assert.equal((await q("SELECT table_comment AS c FROM information_schema.tables WHERE table_schema=? AND table_name='parent'", [DB]))[0].c, "it's a \\ test");
    });

    /* read-only */
    await q(`USE ${DB}; CREATE TABLE ro (id INT PRIMARY KEY, v INT); INSERT INTO ro VALUES (1, 1); CREATE TABLE ro_my (id INT) ENGINE=MyISAM;
      CREATE PROCEDURE ro_p() BEGIN COMMIT; SET TRANSACTION READ WRITE; UPDATE ro SET v = 2; END;
      CREATE FUNCTION ro_f() RETURNS INT DETERMINISTIC BEGIN UPDATE ro SET v = 3; RETURN 1; END`);
    const [{ g: setting }] = await q('SELECT @@GLOBAL.max_connect_errors AS g');
    const state = async () => JSON.stringify([await q(`SELECT * FROM ${DB}.ro`), await q(`SELECT * FROM ${DB}.ro_my`), await q('SELECT @@GLOBAL.max_connect_errors AS g'),
      await q('SELECT table_name AS n, table_comment AS c FROM information_schema.tables WHERE table_schema = ? ORDER BY 1', [DB]), await q(`SELECT COUNT(*) AS n FROM mysql.user WHERE user LIKE '${tag}%'`)]);
    const WRITES = ['INSERT INTO ro VALUES (2, 2)', 'UPDATE ro SET v = 5', 'DELETE FROM ro', 'REPLACE INTO ro VALUES (1, 9)', 'INSERT INTO ro_my VALUES (2)', 'CREATE TABLE ro_x (id INT)',
      'CREATE TABLE ro_y AS SELECT 1 AS a', 'ALTER TABLE ro COMMENT = \'x\'', 'TRUNCATE TABLE ro', 'DROP TABLE ro_my', `CREATE USER '${tag}r'@'localhost'`,
      `SET GLOBAL max_connect_errors = ${Number(setting) + 1}`, 'CALL ro_p()', 'SELECT ro_f()', 'EXPLAIN ANALYZE UPDATE ro SET v = 6', 'ANALYZE UPDATE ro SET v = 6',
      'COMMIT', 'SET SESSION TRANSACTION READ WRITE', '/*!50000 UPDATE ro SET v = 7 */'];
    const restore = async () => {
      await q(`SET GLOBAL max_connect_errors = ${setting}; DROP USER IF EXISTS '${tag}r'@'localhost'; USE ${DB}; DROP TABLE IF EXISTS ro_x, ro_y;
        CREATE TABLE IF NOT EXISTS ro_my (id INT) ENGINE=MyISAM; ALTER TABLE ro COMMENT = ''; TRUNCATE ro; TRUNCATE ro_my; INSERT INTO ro VALUES (1, 1)`);
    };
    const drivers = await import('../server/drivers.js');
    const conn = (extra) => ({ type, host: server.host, port: server.port, username: server.user, password: server.password, database: DB, ...extra });
    const nothingWritten = async (run) => {
      const before = await state();
      const through = [];
      for (const sql of WRITES) {
        const r = await run(sql);
        const after = await state();
        if (after !== before || r.success) { through.push(sql); await restore(); }
      }
      assert.deepEqual(through, [], `not refused: ${through.join(' | ')}`);
    };
    await check('read-only: no write gets through a single query', () => nothingWritten((sql) => drivers.executeQuery(conn(), sql, { readOnly: true })));
    await check('read-only: no write gets through a pooled connection', () => nothingWritten((sql) => drivers.executeQuery(conn({ pooled: 1 }), sql, { readOnly: true })));
    await check('read-only: no write gets through a read-only session', () => nothingWritten(async (sql) => {
      const s = await good(drivers.openTxnSession(conn(), { readOnly: true }));
      try {
        const r = await drivers.txnExec(s.sessionId, sql);
        const later = await drivers.txnExec(s.sessionId, 'UPDATE ro SET v = 8');
        return r.success ? r : later;
      } finally { await drivers.txnEnd(s.sessionId, 'commit'); }
    }));
    await check('read-only: the engine refuses on its own as well', async () => {
      const s = await good(drivers.openTxnSession(conn(), { readOnly: true }));
      const r = await drivers.txnExec(s.sessionId, 'SELECT ro_f()');
      await drivers.txnEnd(s.sessionId, 'rollback');
      assert.match(r.error, /READ ONLY/i);
    });
    await check('read-only server: reads still work and writes are refused', async () => {
      delete process.env.ALLOW_DB_WRITES;
      try {
        for (const sql of ['SHOW TABLES', 'DESCRIBE kid', 'SHOW CREATE TABLE kid', 'WITH x AS (SELECT 1 AS a) SELECT * FROM x', "SELECT REPLACE('a','a','b') AS r"]) await good(query(sql, { allowWrite: true }));
        await good(post('/query/explain', { connectionId: id, sql: 'SELECT * FROM kid', analyze: true }));
        for (const sql of WRITES) assert.ok(!(await query(sql, { allowWrite: true })).success, sql);
        assert.equal((await post('/data/insert', { connectionId: id, table: 'ro', values: { id: 9 } })).code, 'READ_ONLY');
        assert.equal((await post('/txn/begin', { connectionId: id })).code, 'READ_ONLY');
      } finally { process.env.ALLOW_DB_WRITES = '1'; }
    });

    /* running */
    await check('a procedure that returns two result sets', async () => {
      const r = await write('CALL pr_two(1)');
      assert.deepEqual([r.rows, r.fields], [[{ first: 1 }], ['first']]);
    });
    await check('EXPLAIN, and EXPLAIN with measured times', async () => {
      assert.ok((await good(post('/query/explain', { connectionId: id, sql: 'SELECT * FROM kid WHERE id = 1' }))).plan);
      const r = await good(post('/query/explain', { connectionId: id, sql: 'SELECT * FROM kid WHERE id = 1', analyze: true }));
      assert.ok(r.plan && r.actual);
    });
    await check('cancelling a running query', async () => {
      const started = Date.now();
      const running = query('SELECT COUNT(*) FROM information_schema.columns a, information_schema.columns b, information_schema.columns c WHERE a.column_name <> b.column_name', { cancelToken: tag });
      await sleep(700);
      assert.equal((await post('/query/cancel', { cancelToken: tag })).cancelled, true);
      const r = await running;
      assert.ok(r.cancelled, r.error || 'the query was not reported as cancelled');
      assert.ok(Date.now() - started < 10000);
    });
    await check('a missing parameter is refused, and the connection still closes', async () => {
      const r = await Promise.race([drivers.executeQuery(conn(), 'SELECT ?', { params: [undefined] }), new Promise((ok) => { setTimeout(ok, 3000, { error: 'no answer' }); })]);
      assert.match(r.error, /undefined/);
    });
    await check('pooled: parallel queries, and nothing leaks into the next one', async () => {
      const p = (sql, allowWrite = false) => post('/query', { connectionId: pooled, sql, allowWrite });
      const many = await Promise.all(Array.from({ length: 12 }, (_, i) => good(p(`SELECT ${i} AS i, DATABASE() AS d`))));
      many.forEach((r, i) => assert.deepEqual(r.rows, [{ i, d: DB }]));
      for (const sql of [`USE ${DB2}`, "SET SESSION sql_mode = 'ANSI_QUOTES'", 'START TRANSACTION', 'SET autocommit = 0']) await p(sql, true);
      const { rows: [r] } = await good(p('SELECT DATABASE() AS d, @@autocommit AS a, @@sql_mode AS m', true));
      assert.deepEqual([r.d, r.a, /ANSI_QUOTES/.test(r.m)], [DB, 1, false]);
      await good(p('INSERT INTO ro VALUES (50, 50)', true));
      assert.equal((await q(`SELECT COUNT(*) AS n FROM ${DB}.ro WHERE id = 50`))[0].n, '1');
    });
    await check('a wrong password is one clear error', async () => {
      await good(drivers.executeQuery(conn({ pooled: 1 }), 'SELECT 1'));
      const late = await drivers.executeQuery(conn({ pooled: 1, password: 'wrong' }), 'SELECT 1');
      assert.match(String(late.error), /access denied/i, 'a pool someone else opened let it in');
      const r = await drivers.executeQuery(conn({ password: 'wrong' }), 'SELECT 1');
      assert.match(r.error, /access denied/i);
      assert.match((await drivers.testConnection(conn({ password: 'wrong' }))).error, /access denied/i);
      await good(drivers.testConnection(conn()));
    });

    /* administration */
    const secret = 'p\\\'x"\\';
    await check('creating a user whose password has quotes and a backslash', async () => {
      await good(post('/roles/create', { connectionId: id, name: account, password: secret }));
      const c = await mysql.createConnection({ ...server, user: tag, password: secret });
      await c.end();
    });
    await check('changing a password, granting, listing and revoking', async () => {
      const r = await good(post('/roles/password', { connectionId: id, name: account, password: `${secret}2` }));
      assert.ok(!JSON.stringify(r).includes('x\\"'), 'the password is in the response');
      await good(post('/roles/grant', { connectionId: id, role: account, privileges: ['SELECT'], schema: DB, object: 'ro' }));
      const c = await mysql.createConnection({ ...server, user: tag, password: `${secret}2`, database: DB });
      await c.query('SELECT * FROM ro');
      await c.end();
      const g = await good(get(`/roles/grants?connectionId=${id}&role=${encodeURIComponent(account)}`));
      assert.match(JSON.stringify(g.grants), /SELECT/);
      const all = await good(get(`/roles/grants?connectionId=${id}`));
      assert.ok(all.grants.some((x) => x.object === 'ro' && x.schema === DB && x.privilege === 'SELECT'));
      await good(post('/roles/grant', { connectionId: id, action: 'REVOKE', role: account, privileges: ['SELECT'], schema: DB, object: 'ro' }));
    });
    await check('listing and dropping users', async () => {
      const r = await good(get(`/roles?connectionId=${id}`));
      assert.ok(r.roles.some((x) => x.name === account));
      await good(post('/roles/drop', { connectionId: id, name: account, confirm: account }));
      assert.equal((await q('SELECT COUNT(*) AS n FROM mysql.user WHERE user = ?', [tag]))[0].n, '0');
    });
    await check('who blocks whom, the session list, and ending a session', async () => {
      const [a, b] = [await mysql.createConnection({ ...server, database: DB }), await mysql.createConnection({ ...server, database: DB })];
      a.on('error', () => {});
      try {
        await a.query('START TRANSACTION');
        await a.query('UPDATE ro SET v = 10 WHERE id = 1');
        const waiting = b.query('UPDATE ro SET v = 11 WHERE id = 1').then(() => 'ran', (e) => e.message);
        await sleep(500);
        const r = await good(post('/admin/blocking', { connectionId: id }));
        assert.deepEqual(r.roots.map((x) => x.pid), [a.threadId]);
        assert.deepEqual(r.blocked.map((x) => x.pid), [b.threadId]);
        const s = await good(post('/admin/sessions', { connectionId: id }));
        assert.ok(s.sessions.some((x) => Number(x.pid) === a.threadId && x.database === DB));
        await good(post('/admin/kill', { connectionId: id, pid: a.threadId }));
        assert.equal(await waiting, 'ran');
      } finally { a.destroy(); b.destroy(); }
    });
    await check('metrics, maintenance and logs', async () => {
      const { metrics } = await good(post('/admin/metrics', { connectionId: id }));
      assert.ok(metrics.sessions.total > 0 && metrics.tableCount > 3 && metrics.version && metrics.dbSizeBytes > 0);
      for (const action of ['analyze', 'optimize']) assert.match((await good(post('/admin/maintenance', { connectionId: id, action, table: 'kid', schema: DB }))).detail, /OK/i);
      for (const source of ['general', 'slow']) await good(post('/admin/logs', { connectionId: id, source }));
    });
    await check('performance reports', async () => {
      const { reports } = await good(get(`/admin/reports?connectionId=${id}`));
      for (const r of reports) await good(post('/admin/report', { connectionId: id, report: r.id }));
    });
    await check('what depends on a table', async () => {
      const r = await good(post('/admin/dependencies', { connectionId: id, schema: DB, name: 'kid' }));
      if (r.note) assert.equal(name, 'MariaDB', r.note);   // MariaDB has no such catalogue, and the route says so
      else assert.match(JSON.stringify(r.impact), /v_kid/);
    });
    await check('no connection option is refused by the driver', () => assert.deepEqual([...new Set(warnings)], []));
  } catch (err) {
    failures += 1;
    console.log(`  FAIL  the run stopped early - ${err.stack}`);
  } finally {
    await q(`DROP DATABASE IF EXISTS ${DB}; DROP DATABASE IF EXISTS ${DB2}; DROP USER IF EXISTS '${tag}'@'localhost', '${tag}r'@'localhost'`).catch((e) => console.log(`  cleanup: ${e.message}`));
    await raw.end().catch(() => {});
    getDb().close();
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    catch (err) { console.log(`  left behind: ${dir} (${err.code})`); }
  }
  process.exit(failures ? 1 : 0);
}
