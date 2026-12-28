/**
 * verify-session.mjs — prove per-connection session settings reach the session.
 *
 * The failure mode this guards against is subtle and silent: init SQL that runs
 * on a DIFFERENT connection than the query. `SET search_path TO app` on one
 * session does nothing for a query on another, and the query still succeeds —
 * it just resolves the wrong tables. So the test is not "did the init SQL run"
 * but "did the QUERY see it".
 *
 * Throwaway embedded PostgreSQL on 55439. The user's server on 5432 is untouched.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeQuery, executeTransaction, introspectSchema, openTxnSession, testConnection, txnEnd, txnExec } from '../server/drivers.js';

// The server on test is this script's own, so it may be written to.
process.env.ALLOW_DB_WRITES = '1';

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'sess-'));
let pg = null;
const PORT = 55439;

const base = {
  type: 'postgresql', host: '127.0.0.1', port: PORT,
  username: 'v', password: 'v', database: 'sess', ssl: false,
};
const run = (conn, sql, write = false) => executeQuery(conn, sql, { readOnly: !write });

async function main() {
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: PORT, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('sess');

  // Two schemas with a same-named table. Which one a bare `SELECT * FROM item`
  // resolves to is decided entirely by search_path — so it is a direct readout
  // of whether the init SQL applied to THIS session.
  await run(base, 'CREATE SCHEMA app', true);
  await run(base, 'CREATE SCHEMA archive', true);
  await run(base, 'CREATE TABLE app.item (tag text)', true);
  await run(base, 'CREATE TABLE archive.item (tag text)', true);
  await run(base, "INSERT INTO app.item VALUES ('live')", true);
  await run(base, "INSERT INTO archive.item VALUES ('old')", true);

  // ── without init SQL, a bare name does not resolve at all ────────────────
  const none = await run(base, 'SELECT tag FROM item');
  none.success
    ? bad('baseline', 'item resolved with no search_path set — the test proves nothing')
    : ok('without init SQL a bare "item" does not resolve (baseline holds)');

  // ── with init SQL, the query sees it ─────────────────────────────────────
  const withApp = { ...base, init_sql: 'SET search_path TO app' };
  const r1 = await run(withApp, 'SELECT tag FROM item');
  r1.success && r1.rows?.[0]?.tag === 'live'
    ? ok('init SQL applied to the query\'s OWN session — "item" resolved to app.item')
    : bad('init SQL did not reach the query session', r1.error || JSON.stringify(r1.rows));

  // Point it at the other schema: the same query must now return the other row.
  const withArchive = { ...base, init_sql: 'SET search_path TO archive' };
  const r2 = await run(withArchive, 'SELECT tag FROM item');
  r2.rows?.[0]?.tag === 'old'
    ? ok('changing the init SQL changes what the same query resolves')
    : bad('init SQL is not being re-read per connection', JSON.stringify(r2.rows));

  // ── it does not leak into a connection that did not ask for it ───────────
  const after = await run(base, 'SELECT tag FROM item');
  after.success
    ? bad('LEAK', 'a connection with no init SQL inherited a previous search_path')
    : ok('the setting does not leak to a connection that did not ask for it');

  // ── several statements all run, in order ─────────────────────────────────
  const multi = {
    ...base,
    init_sql: "-- two settings\nSET search_path TO app;\nSET statement_timeout = 7000;\n",
  };
  const r3 = await run(multi, 'SHOW statement_timeout');
  const timeout = r3.rows?.[0]?.statement_timeout;
  timeout === '7s' ? ok(`every init statement ran (statement_timeout = ${timeout})`) : bad('multi-statement init', String(timeout));
  const r4 = await run(multi, 'SELECT tag FROM item');
  r4.rows?.[0]?.tag === 'live' ? ok('and the earlier statement in the same script also applied') : bad('first statement lost');

  // ── a failing init statement fails the QUERY, loudly ─────────────────────
  // Silently continuing is the dangerous outcome: the query would run against
  // the wrong search_path and the results would look perfectly fine.
  const broken = { ...base, init_sql: 'SET search_path TO app; SET bogus_setting = 1' };
  const r5 = await run(broken, 'SELECT 1');
  r5.success
    ? bad('SILENT FAILURE', 'a broken init statement was swallowed and the query ran anyway')
    : ok('a failing init statement fails the query with a message naming it');
  /bogus_setting/i.test(String(r5.error))
    ? ok('the error names the init statement, not the query')
    : bad('unhelpful error', String(r5.error).slice(0, 70));

  // ── init SQL that is not session setup is refused before it runs ─────────
  const writey = { ...base, init_sql: 'DELETE FROM app.item' };
  const r6 = await run(writey, 'SELECT 1');
  r6.success
    ? bad('DANGEROUS', 'a DELETE in init SQL ran on a read-only query')
    : ok('a write in init SQL is refused: ' + String(r6.error).slice(0, 52));
  const stillThere = await run(base, 'SELECT count(*)::int AS n FROM app.item');
  stillThere.rows?.[0]?.n === 1 ? ok('and the row it would have deleted is still there') : bad('the DELETE ran');

  // ── driver properties reach the driver ───────────────────────────────────
  const named = { ...base, driver_props: '{"application_name":"workbench-verify"}' };
  const r7 = await run(named, 'SHOW application_name');
  r7.rows?.[0]?.application_name === 'workbench-verify'
    ? ok('an allow-listed driver property reached the live connection')
    : bad('driver property not applied', JSON.stringify(r7.rows));

  // A refused property must not silently change where the connection goes.
  const hijack = { ...base, driver_props: '{"host":"127.0.0.2","application_name":"kept"}' };
  const r8 = await run(hijack, 'SHOW application_name');
  r8.success && r8.rows?.[0]?.application_name === 'kept'
    ? ok('a refused "host" property was dropped and the connection still went to the right server')
    : bad('allow-list', r8.error || JSON.stringify(r8.rows));

  // ── read-only stays read-only ────────────────────────────────────────────
  // The allow-list refuses pg's `options`, which is the one property that could
  // undo the read-only session the query layer sets.
  const sneaky = { ...base, driver_props: `{"options":"-c default_transaction_read_only=off"}` };
  const w = await executeQuery(sneaky, "INSERT INTO app.item VALUES ('sneaked')", { readOnly: true });
  w.success
    ? bad('READ-ONLY BYPASSED', 'a driver property re-enabled writes on a read-only session')
    : ok('a driver property cannot undo the read-only session');
  const count = await run(base, 'SELECT count(*)::int AS n FROM app.item');
  count.rows?.[0]?.n === 1 ? ok('nothing was written') : bad('a row got in', String(count.rows?.[0]?.n));

  // ── a manual-commit session is set up like any other ─────────────────────
  const s = await openTxnSession(withArchive);
  const inside = await txnExec(s.sessionId, 'SELECT tag FROM item');
  inside.rows?.[0]?.tag === 'old' ? ok('init SQL applied to a manual-commit session') : bad('manual-commit init', s.error || inside.error);
  await txnEnd(s.sessionId, 'rollback');
  const half = await openTxnSession(broken);
  /bogus_setting/.test(half.error) ? ok('and a failing one stops it from opening') : bad('manual-commit init failure', JSON.stringify(half));

  // ── a pooled connection starts clean every time ──────────────────────────
  const pooled = { ...base, pooled: 1 };
  await Promise.all(Array.from({ length: 5 }, () => run(pooled, 'SET search_path TO app', true)));
  await Promise.all(Array.from({ length: 5 }, () => run(pooled, 'BEGIN', true)));
  const clean = await Promise.all(Array.from({ length: 5 }, () => run(pooled, "SELECT current_setting('search_path') AS p, now() = statement_timestamp() AS alone", true)));
  clean.every((r) => /public/.test(r.rows?.[0]?.p) && r.rows[0].alone) ? ok('a pooled connection keeps neither settings nor a transaction') : bad('LEAK in the pool', JSON.stringify(clean.map((r) => r.rows || r.error)));
  const ro = await run(pooled, "INSERT INTO app.item VALUES ('pooled')");
  !ro.success ? ok('a pooled read-only connection still refuses a write') : bad('READ-ONLY BYPASSED in the pool');

  // ── "encryption required" holds on every path (this server has none) ─────
  const strict = { ...base, ssl: true, ssl_mode: 'require' };
  const paths = {
    test: () => testConnection(strict), query: () => run(strict, 'SELECT 1'), pooled: () => run({ ...strict, pooled: 1 }, 'SELECT 1'),
    transaction: () => executeTransaction(strict, [{ sql: 'SELECT 1' }]), session: () => openTxnSession(strict), schema: () => introspectSchema(strict),
  };
  for (const [name, go] of Object.entries(paths)) {
    const r = await go();
    !r.success && /ssl/i.test(r.error) ? ok(`encryption required: ${name} refuses a server without it`) : bad(`ENCRYPTION DROPPED: ${name}`, JSON.stringify(r).slice(0, 120));
  }
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nSession settings verified: init SQL reaches the query\'s own session and cannot weaken it.');
    process.exit(failures ? 1 : 0);
  });
