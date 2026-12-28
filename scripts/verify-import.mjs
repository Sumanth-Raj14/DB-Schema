/**
 * verify-import.mjs — prove the import modes do what their names say.
 *
 * Generated SQL that parses is not the same as SQL that behaves. "Upsert"
 * failing open and inserting a duplicate, or "skip" quietly overwriting, are
 * both syntactically fine and both destroy data. So each mode is run twice over
 * the same rows and the table is counted after.
 *
 * SQLite (temp file) and PostgreSQL (embedded, port 55440). Nothing touches the
 * user's server on 5432.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeQuery } from '../server/drivers.js';
import { conflictTail, buildUpdateStatements, checkMode } from '../server/upsertSql.js';
import { makeBinder } from '../server/bind.js';

// These fixtures write to a throwaway database through the drivers directly,
// and the drivers refuse writes unless the server's write switch is on.
process.env.ALLOW_DB_WRITES = '1';


let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'imp-'));
let pg = null;

const run = (conn, sql, params = []) => executeQuery(conn, sql, { readOnly: false, params });

/** The same statement the route builds, for one batch of rows. */
function insertSql(kind, from, columns, rows, { mode, keyColumns }) {
  const { params, bind } = makeBinder(kind);
  const q = (c) => (kind === 'mysql' ? `\`${c}\`` : `"${c}"`);
  const tuples = rows.map((r) => `(${columns.map((c, i) => bind(r[i])).join(', ')})`).join(', ');
  const tail = conflictTail(kind, { mode, keyColumns, columns });
  return { sql: `INSERT INTO ${from} (${columns.map(q).join(', ')}) VALUES ${tuples}${tail}`, params };
}

async function exercise(label, conn, kind, from) {
  console.log(`\n${label}`);
  const COLS = ['id', 'name', 'qty'];
  const FIRST = [[1, 'Ada', 10], [2, 'Grace', 20]];
  const AGAIN = [[1, 'Ada Lovelace', 99], [3, 'Alan', 30]];

  const count = async () => {
    const r = await executeQuery(conn, `SELECT count(*) AS n FROM ${from}`, { readOnly: true });
    return Number(r.rows?.[0]?.n ?? -1);
  };
  const nameOf = async (id) => {
    const r = await executeQuery(conn, `SELECT name FROM ${from} WHERE id = ${id}`, { readOnly: true });
    return r.rows?.[0]?.name ?? null;
  };
  const reset = async () => {
    await run(conn, `DELETE FROM ${from}`);
    const s = insertSql(kind, from, COLS, FIRST, { mode: 'insert', keyColumns: [] });
    await run(conn, s.sql, s.params);
  };

  // ── insert: a clash is an error, and nothing is half-applied ─────────────
  await reset();
  const dup = insertSql(kind, from, COLS, AGAIN, { mode: 'insert', keyColumns: [] });
  const r1 = await run(conn, dup.sql, dup.params);
  r1.success
    ? bad('insert on a clash', 'a duplicate key was accepted')
    : ok('insert reports a clash rather than silently duplicating');
  (await count()) === 2 ? ok('and the new row in the same batch was not added either') : bad('partial insert', String(await count()));

  // ── skip: the clash is ignored, the new row still lands ──────────────────
  await reset();
  const sk = insertSql(kind, from, COLS, AGAIN, { mode: 'skip', keyColumns: ['id'] });
  const r2 = await run(conn, sk.sql, sk.params);
  r2.success ? ok('skip ran') : bad('skip', r2.error);
  (await count()) === 3 ? ok('skip added the new row (3 rows)') : bad('skip count', String(await count()));
  (await nameOf(1)) === 'Ada'
    ? ok('skip left the existing row UNCHANGED')
    : bad('skip overwrote', `id 1 is now "${await nameOf(1)}"`);

  // ── upsert: the clash updates, the new row still lands ───────────────────
  await reset();
  const up = insertSql(kind, from, COLS, AGAIN, { mode: 'upsert', keyColumns: ['id'] });
  const r3 = await run(conn, up.sql, up.params);
  r3.success ? ok('upsert ran') : bad('upsert', r3.error);
  (await count()) === 3 ? ok('upsert added the new row (3 rows, not 4)') : bad('upsert count', String(await count()));
  (await nameOf(1)) === 'Ada Lovelace'
    ? ok('upsert UPDATED the existing row')
    : bad('upsert did not update', `id 1 is "${await nameOf(1)}"`);
  (await nameOf(2)) === 'Grace' ? ok('a row not in the file was left alone') : bad('collateral change');

  // ── upsert is idempotent: running it twice changes nothing more ──────────
  const before = await count();
  await run(conn, up.sql, up.params);
  (await count()) === before ? ok('running the same upsert again adds nothing') : bad('not idempotent', String(await count()));

  // ── update: existing rows change, absent ones are NOT created ────────────
  await reset();
  const st = buildUpdateStatements(kind, { from, columns: COLS, keyColumns: ['id'], rows: AGAIN });
  let affected = 0;
  for (const s of st) {
    const r = await run(conn, s.sql, s.params);
    if (!r.success) { bad('update statement', r.error); break; }
    affected += Number(r.rowCount ?? r.affectedRows ?? 0);
  }
  (await count()) === 2
    ? ok('update did NOT insert the row that was not there')
    : bad('update inserted', `${await count()} rows`);
  (await nameOf(1)) === 'Ada Lovelace' ? ok('update changed the row that was there') : bad('update did nothing');
  affected === 1 ? ok(`only one row reported as changed (the other matched nothing)`) : bad('affected count', String(affected));
}

async function main() {
  // ── SQLite ───────────────────────────────────────────────────────────────
  const lite = { type: 'sqlite', filepath: join(dir, 'imp.sqlite') };
  await run(lite, 'CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT, qty INTEGER)');
  await exercise('SQLite — ON CONFLICT', lite, 'sqlite', '"t"');

  // ── PostgreSQL ───────────────────────────────────────────────────────────
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: 55440, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('imp');
  const conn = {
    type: 'postgresql', host: '127.0.0.1', port: 55440,
    username: 'v', password: 'v', database: 'imp', ssl: false,
  };
  await run(conn, 'CREATE TABLE t (id int PRIMARY KEY, name text, qty int)');
  await exercise('PostgreSQL — ON CONFLICT', conn, 'postgres', '"public"."t"');

  // ── the guard rails ──────────────────────────────────────────────────────
  console.log('\nGuards');
  const noKey = checkMode('postgres', { mode: 'upsert', keyColumns: [], columns: ['a'] });
  !noKey.ok ? ok('upsert without a key is refused before anything runs') : bad('missing guard');

  // A key column that exists in the table but is NOT in the file: the engine
  // would report something unrelated, so it is caught first.
  const badKey = checkMode('postgres', { mode: 'upsert', keyColumns: ['missing'], columns: ['a', 'b'] });
  !badKey.ok && /must be among the imported columns/.test(badKey.error)
    ? ok('a key that is not in the file is refused with a message that explains why')
    : bad('bad-key guard', badKey.error);

  // Proof the engine really would have been unhelpful: run it anyway.
  const raw = await run(conn, 'INSERT INTO t (id, name) VALUES (99, \'x\') ON CONFLICT ("missing") DO NOTHING');
  !raw.success
    ? ok(`without the guard the engine says only: "${String(raw.error).slice(0, 48)}"`)
    : bad('unexpected', 'a conflict on a nonexistent column was accepted');
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nImport modes verified on SQLite and PostgreSQL: skip preserves, upsert updates, update never inserts.');
    process.exit(failures ? 1 : 0);
  });
