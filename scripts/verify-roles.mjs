/**
 * verify-roles.mjs — prove the security node actually secures anything.
 *
 * A GRANT test that only checks "the statement did not error" is worthless:
 * `GRANT SELECT ON t TO r` succeeds whether or not r ends up able to read t.
 * So this script CONNECTS AS the new role and tries the operations, which is
 * the only evidence that means anything here.
 *
 * It also runs the injection payload for real. The unit tests prove the
 * generated string is well-formed; only a live engine proves the engine agrees.
 *
 * Throwaway embedded PostgreSQL, port 55437, temp datadir — the user's real
 * server on 5432 is never touched.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeQuery } from '../server/drivers.js';
import {
  createRoleSql, dropRoleSql, grantSql, setPasswordSql, listRolesSql, listGrantsSql,
} from '../server/dbRoles.js';

// The server on test is this script's own, so it may be written to.
process.env.ALLOW_DB_WRITES = '1';

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'roles-'));
let pg = null;
const PORT = 55437;

const admin = {
  type: 'postgresql', host: '127.0.0.1', port: PORT,
  username: 'v', password: 'v', database: 'secured', ssl: false,
};
/** The same database, but authenticated as the role under test. */
const asRole = (name, password) => ({ ...admin, username: name, password });

const run = (conn, sql, write = true) => executeQuery(conn, sql, { readOnly: !write });

async function main() {
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: PORT, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('secured');

  await run(admin, 'CREATE TABLE ledger (id serial PRIMARY KEY, amount numeric)');
  await run(admin, "INSERT INTO ledger (amount) VALUES (10), (20)");
  await run(admin, 'CREATE TABLE secrets (id int)');

  // ── create ───────────────────────────────────────────────────────────────
  const PW = 'pw-1';
  const c = await run(admin, createRoleSql('postgres', { name: 'analyst', password: PW }));
  c.success ? ok('CREATE ROLE ran') : bad('CREATE ROLE', c.error);

  const list = await run(admin, listRolesSql('postgres'), false);
  const names = (list.rows || []).map((r) => r.name);
  names.includes('analyst') ? ok('the new role appears in the listing') : bad('listing', names.join(','));
  names.some((n) => String(n).startsWith('pg_'))
    ? bad('listing filter', 'internal pg_ roles leaked into the list')
    : ok(`internal pg_* roles are filtered out (${names.length} real roles shown)`);

  // ── the role can log in but can read NOTHING yet ─────────────────────────
  // This is the check that catches a permissive default: a fresh role that can
  // already read every table would make every GRANT below meaningless.
  const login = await run(asRole('analyst', PW), 'SELECT 1 AS ok', false);
  login.success ? ok('the role can log in with its password') : bad('login', login.error);

  const preGrant = await run(asRole('analyst', PW), 'SELECT * FROM ledger', false);
  preGrant.success
    ? bad('DEFAULT TOO PERMISSIVE', 'the role could read ledger before any GRANT')
    : ok('before any GRANT the role is denied: ' + String(preGrant.error).slice(0, 45));

  // Postgres needs USAGE on the schema before a table grant has any effect —
  // granting only SELECT and calling it done is the classic mistake.
  await run(admin, grantSql('postgres', { privileges: ['USAGE'], scope: 'schema', schema: 'public', role: 'analyst' }));

  // ── GRANT SELECT: reads work, writes still do not ────────────────────────
  const g = await run(admin, grantSql('postgres', {
    privileges: ['SELECT'], schema: 'public', object: 'ledger', role: 'analyst',
  }));
  g.success ? ok('GRANT SELECT ran') : bad('GRANT', g.error);

  const read = await run(asRole('analyst', PW), 'SELECT count(*)::int AS n FROM ledger', false);
  read.success && read.rows[0].n === 2
    ? ok('after the GRANT the role really can read the table')
    : bad('GRANT had no effect', read.error || 'wrong count');

  const write = await run(asRole('analyst', PW), 'INSERT INTO ledger (amount) VALUES (99)');
  write.success
    ? bad('OVER-GRANTED', 'SELECT alone allowed an INSERT')
    : ok('SELECT did not silently confer INSERT');

  // A grant on one table must not reach another.
  const other = await run(asRole('analyst', PW), 'SELECT * FROM secrets', false);
  other.success
    ? bad('OVER-GRANTED', 'a grant on ledger also exposed secrets')
    : ok('the grant is scoped to one table, not the whole schema');

  // ── the grant is visible in the grants listing ───────────────────────────
  const grants = await run(admin, listGrantsSql('postgres', 'analyst'), false);
  const found = (grants.rows || []).find((r) => r.object === 'ledger' && r.privilege === 'SELECT');
  found ? ok('the grant shows up in the privileges panel') : bad('grants listing', JSON.stringify(grants.rows || []).slice(0, 90));

  // ── REVOKE takes it back ─────────────────────────────────────────────────
  const rv = await run(admin, grantSql('postgres', {
    action: 'REVOKE', privileges: ['SELECT'], schema: 'public', object: 'ledger', role: 'analyst',
  }));
  rv.success ? ok('REVOKE ran') : bad('REVOKE', rv.error);

  const after = await run(asRole('analyst', PW), 'SELECT * FROM ledger', false);
  after.success
    ? bad('REVOKE HAD NO EFFECT', 'the role can still read after REVOKE')
    : ok('after REVOKE the role is denied again');

  // ── a changed password takes effect, and the old one stops working ───────
  await run(admin, setPasswordSql('postgres', 'analyst', 'pw-2'));
  const newPw = await run(asRole('analyst', 'pw-2'), 'SELECT 1 AS ok', false);
  newPw.success ? ok('the new password works') : bad('new password', newPw.error);
  const oldPw = await run(asRole('analyst', PW), 'SELECT 1 AS ok', false);
  oldPw.success ? bad('OLD PASSWORD STILL VALID', 'ALTER ROLE did not replace it') : ok('the old password no longer works');

  // ── the injection payload, for real ──────────────────────────────────────
  // The unit test proves the string is well-formed. Only the engine proves it
  // is ONE identifier: if the quoting were wrong, this either errors as a
  // syntax problem or drops a table.
  const evil = 'ev"il; DROP TABLE ledger; --';
  const ce = await run(admin, createRoleSql('postgres', { name: evil, password: 'x' }));
  ce.success ? ok('a role name containing a quote and a DROP was created as one identifier') : bad('injection create', ce.error);

  const still = await run(admin, "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name='ledger'", false);
  still.rows?.[0]?.n === 1 ? ok('ledger still exists — the payload did not execute') : bad('INJECTION SUCCEEDED', 'ledger was dropped');

  const eList = await run(admin, listRolesSql('postgres'), false);
  (eList.rows || []).some((r) => r.name === evil)
    ? ok('the role name round-tripped byte-for-byte, quote included')
    : bad('round-trip', 'the stored name differs from what was asked for');

  // Granting to that same awkward name must work too.
  const eg = await run(admin, grantSql('postgres', { privileges: ['SELECT'], schema: 'public', object: 'ledger', role: evil }));
  eg.success ? ok('a GRANT to the awkward name parses') : bad('injection grant', eg.error);

  // ── drop ─────────────────────────────────────────────────────────────────
  // Owned privileges must go first; Postgres refuses to drop a role that still
  // holds any, which is exactly the error a user should see rather than a crash.
  const dropHeld = await run(admin, dropRoleSql('postgres', evil));
  dropHeld.success
    ? bad('unexpected', 'Postgres allowed dropping a role that still held a grant')
    : ok('dropping a role that still holds privileges is refused with a real message');

  await run(admin, grantSql('postgres', { action: 'REVOKE', privileges: ['SELECT'], schema: 'public', object: 'ledger', role: evil }));
  const d2 = await run(admin, dropRoleSql('postgres', evil));
  d2.success ? ok('after revoking, the awkward role drops cleanly') : bad('drop', d2.error);

  await run(admin, grantSql('postgres', { action: 'REVOKE', privileges: ['USAGE'], scope: 'schema', schema: 'public', role: 'analyst' }));
  const d3 = await run(admin, dropRoleSql('postgres', 'analyst'));
  d3.success ? ok('the analyst role drops') : bad('drop analyst', d3.error);

  const gone = await run(asRole('analyst', 'pw-2'), 'SELECT 1', false);
  gone.success ? bad('DROP HAD NO EFFECT', 'the dropped role can still connect') : ok('the dropped role can no longer connect');
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nRoles verified against a live engine: grants take effect, do not over-reach, and revoke.');
    process.exit(failures ? 1 : 0);
  });
