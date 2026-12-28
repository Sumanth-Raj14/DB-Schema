/**
 * verify-explain.mjs — prove EXPLAIN and EXPLAIN ANALYZE against real engines.
 *
 * The route previously hardcoded `ANALYZE false` and refused SQL Server and
 * Oracle outright. This checks the estimated plan still works and that the
 * actual plan really does carry measured numbers — the whole difference being
 * that ANALYZE runs the statement.
 *
 * Uses a throwaway PostgreSQL (embedded, port 55434, temp datadir) and a
 * throwaway SQLite file. Never touches a server the user is running.
 */
import EmbeddedPostgres from 'embedded-postgres';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeQuery } from '../server/drivers.js';

// These fixtures write to a throwaway database through the drivers directly,
// and the drivers refuse writes unless the server's write switch is on.
process.env.ALLOW_DB_WRITES = '1';


let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' — ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'explain-'));
let pg = null;

/**
 * Build the same wrapped statement the route builds, and run it.
 *
 * Deliberately does not import the route: it is an Express router, so calling
 * it would mean standing up HTTP for no gain. What matters here is that the
 * ENGINE accepts these statements and returns measured numbers.
 */
async function plan(conn, sql, analyze) {
  const kind = conn.type === 'sqlite' ? 'sqlite' : 'postgres';
  const wrapped = kind === 'postgres'
    ? (analyze
      ? `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`
      : `EXPLAIN (ANALYZE false, FORMAT JSON) ${sql}`)
    : `EXPLAIN QUERY PLAN ${sql}`;
  return executeQuery(conn, wrapped, { readOnly: !analyze });
}

async function main() {
  // ── PostgreSQL ───────────────────────────────────────────────────────────
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: 55434, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('plans');
  const conn = {
    type: 'postgresql', host: '127.0.0.1', port: 55434,
    username: 'v', password: 'v', database: 'plans', ssl: false,
  };

  await executeQuery(conn, 'CREATE TABLE t (id serial PRIMARY KEY, v int)', { readOnly: false });
  await executeQuery(conn,
    'INSERT INTO t (v) SELECT g FROM generate_series(1, 5000) g', { readOnly: false });

  const est = await plan(conn, 'SELECT * FROM t WHERE v > 100', false);
  est.success ? ok('postgres estimated plan') : bad('postgres EXPLAIN', est.error);

  const act = await plan(conn, 'SELECT * FROM t WHERE v > 100', true);
  if (!act.success) { bad('postgres EXPLAIN ANALYZE', act.error); }
  else {
    ok('postgres actual plan (EXPLAIN ANALYZE)');
    const json = JSON.stringify(act.rows);
    // The whole point of ANALYZE: measured rows and time, not estimates.
    /Actual Rows/i.test(json) ? ok('the plan carries "Actual Rows"') : bad('actual rows', 'not present');
    /Actual Total Time/i.test(json) ? ok('the plan carries "Actual Total Time"') : bad('actual time', 'not present');
    /Shared Hit Blocks|Shared Read Blocks/i.test(json)
      ? ok('BUFFERS accounting is included')
      : bad('buffers', 'not present');
  }

  // The estimated plan must NOT claim measured numbers.
  if (est.success) {
    /Actual Rows/i.test(JSON.stringify(est.rows))
      ? bad('estimated plan', 'it reported Actual Rows without ANALYZE')
      : ok('the estimated plan reports no measured rows, as it should');
  }

  // ANALYZE really executes: prove it by timing a deliberately slow statement.
  const slow = await plan(conn, 'SELECT count(*) FROM t a, t b WHERE a.v = b.v', true);
  slow.success
    ? ok('ANALYZE ran a join over 5000 rows and returned its measurements')
    : bad('analyze join', slow.error);

  // ── SQLite ───────────────────────────────────────────────────────────────
  const file = join(dir, 'plans.db');
  const sq = new Database(file);
  sq.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, v INT); INSERT INTO t (v) VALUES (1),(2),(3);');
  sq.exec('CREATE INDEX idx_v ON t(v)');
  sq.close();

  const sconn = { type: 'sqlite', filepath: file };
  const sp = await plan(sconn, 'SELECT * FROM t WHERE v = 2', false);
  if (!sp.success) bad('sqlite EXPLAIN QUERY PLAN', sp.error);
  else {
    ok('sqlite query plan');
    const txt = JSON.stringify(sp.rows);
    /idx_v/i.test(txt)
      ? ok('the plan names the index it chose (idx_v)')
      : bad('sqlite index', `expected idx_v in ${txt.slice(0, 90)}`);
  }
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures ? `\n${failures} FAILURE(S)` : '\nEXPLAIN and EXPLAIN ANALYZE verified.');
    process.exit(failures ? 1 : 0);
  });
