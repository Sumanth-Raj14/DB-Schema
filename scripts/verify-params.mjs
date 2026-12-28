/**
 * verify-params.mjs — prove named parameters bind correctly on real engines.
 *
 * The point of binding rather than pasting: a value containing a quote is DATA,
 * not syntax. That property is checked here against a real PostgreSQL and a
 * real SQLite, because the two use different placeholder styles ($1 vs ?) and a
 * mistake in either is silent until someone's surname is O'Brien.
 */
import EmbeddedPostgres from 'embedded-postgres';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeQuery } from '../server/drivers.js';
import { bindParams, coerceValue } from '../src/utils/sqlParams.js';

// These fixtures write to a throwaway database through the drivers directly,
// and the drivers refuse writes unless the server's write switch is on.
process.env.ALLOW_DB_WRITES = '1';


let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' — ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'params-'));
let pg = null;

/** Bind and run, exactly as the editor does. */
async function run(conn, sql, values, engine) {
  const bound = bindParams(sql, Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, coerceValue(v)]),
  ), engine);
  if (bound.missing.length) return { success: false, error: `missing: ${bound.missing}` };
  return executeQuery(conn, bound.sql, { readOnly: true, params: bound.params });
}

async function suite(conn, engine, label) {
  console.log(`\n${label}`);

  const one = await run(conn, 'SELECT * FROM people WHERE name = :name', { name: 'Ada' }, engine);
  if (!one.success) { bad(`${label}: simple bind`, one.error); return; }
  one.rows.length === 1 ? ok('a single named parameter binds') : bad('row count', `${one.rows.length}`);

  // The reason binding exists.
  const quoted = await run(conn, 'SELECT * FROM people WHERE name = :name', { name: "O'Brien" }, engine);
  if (!quoted.success) bad("a value containing a quote", quoted.error);
  else {
    quoted.rows.length === 1
      ? ok("a value containing an apostrophe is DATA, not syntax (O'Brien found)")
      : bad('quote handling', `expected 1 row, got ${quoted.rows.length}`);
  }

  // An injection attempt must find nothing rather than change the statement.
  const inject = await run(conn, 'SELECT * FROM people WHERE name = :name',
    { name: "' OR '1'='1" }, engine);
  if (!inject.success) bad('injection attempt', inject.error);
  else {
    inject.rows.length === 0
      ? ok('an injection attempt matches nothing — the statement was not rewritten')
      : bad('INJECTION SUCCEEDED', `${inject.rows.length} rows came back`);
  }

  // Numeric coercion: the field is a text box, the column is an integer.
  const num = await run(conn, 'SELECT * FROM people WHERE age > :min', { min: '30' }, engine);
  num.success && num.rows.length === 2
    ? ok('numeric text coerces to a number ("30" > age)')
    : bad('numeric bind', num.error || `${num.rows?.length} rows`);

  // A repeated name: one value, both placeholders.
  const twice = await run(conn,
    'SELECT * FROM people WHERE name = :who OR nickname = :who', { who: 'Ada' }, engine);
  twice.success
    ? ok(`a repeated :name binds in both places (${twice.rows.length} row(s))`)
    : bad('repeated name', twice.error);

  // Two different parameters, order preserved.
  const two = await run(conn,
    'SELECT * FROM people WHERE age > :min AND age < :max', { min: '20', max: '45' }, engine);
  two.success && two.rows.length === 2
    ? ok('two parameters bind in the right order')
    : bad('two parameters', two.error || `${two.rows?.length} rows`);

  // A literal containing a colon must survive untouched.
  const colon = await run(conn,
    "SELECT * FROM people WHERE note = 'due 12:30' AND name = :name", { name: 'Ada' }, engine);
  colon.success
    ? ok("a literal containing '12:30' is not mistaken for a parameter")
    : bad('colon in a literal', colon.error);
}

async function main() {
  // ── PostgreSQL: $1 placeholders ──────────────────────────────────────────
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: 55435, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('params');
  const pgc = {
    type: 'postgresql', host: '127.0.0.1', port: 55435,
    username: 'v', password: 'v', database: 'params', ssl: false,
  };
  await executeQuery(pgc,
    `CREATE TABLE people (id serial PRIMARY KEY, name text, nickname text, age int, note text)`,
    { readOnly: false });
  await executeQuery(pgc,
    `INSERT INTO people (name, nickname, age, note) VALUES
       ('Ada', 'Ada', 41, 'due 12:30'),
       ('O''Brien', 'OB', 33, 'x'),
       ('Zoe', 'Z', 9, 'y')`,
    { readOnly: false });
  await suite(pgc, 'postgres', 'PostgreSQL ($1 placeholders)');

  // ── SQLite: ? placeholders ───────────────────────────────────────────────
  const file = join(dir, 'params.db');
  const sq = new Database(file);
  sq.exec(`CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT, nickname TEXT, age INT, note TEXT);
           INSERT INTO people (name, nickname, age, note) VALUES
             ('Ada','Ada',41,'due 12:30'), ('O''Brien','OB',33,'x'), ('Zoe','Z',9,'y');`);
  sq.close();
  await suite({ type: 'sqlite', filepath: file }, 'sqlite', 'SQLite (? placeholders)');
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures ? `\n${failures} FAILURE(S)` : '\nNamed parameters verified on both placeholder styles.');
    process.exit(failures ? 1 : 0);
  });
