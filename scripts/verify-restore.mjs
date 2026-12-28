/**
 * verify-restore.mjs — prove a .sql dump can be loaded back.
 *
 * Backup existed; restore did not, so a backup was half a feature. The property
 * that matters most is not that a good dump applies — it is that a BAD one
 * leaves nothing behind, because a half-restored database is worse than no
 * restore at all.
 *
 * Runs against a throwaway PostgreSQL (embedded, port 55436, temp datadir).
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeQuery, openTxnSession, txnExec, txnEnd } from '../server/drivers.js';
import { splitStatements } from '../src/utils/sqlInspect.js';

// These fixtures write to a throwaway database through the drivers directly,
// and the drivers refuse writes unless the server's write switch is on.
process.env.ALLOW_DB_WRITES = '1';


let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' — ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'restore-'));
let pg = null;

/** The same loop the route runs. */
async function restore(conn, sql, { continueOnError = false } = {}) {
  const statements = splitStatements(sql)
    .filter((st) => st.masked.trim())
    .map((st) => st.text.trim())
    .filter(Boolean);

  // Mirrors the route: no transaction when continuing past errors, because a
  // failed statement aborts a Postgres transaction and everything after it.
  const opened = continueOnError ? null : await openTxnSession(conn);
  const transactional = !!opened?.success;
  const sid = opened?.sessionId;
  let failed = null;
  let ran = 0;

  for (const stmt of statements) {
    const r = transactional ? await txnExec(sid, stmt) : await executeQuery(conn, stmt, { readOnly: false });
    ran++;
    if (!r?.success) { failed = r?.error; if (!continueOnError) break; }
  }
  if (transactional) {
    await txnEnd(sid, failed && !continueOnError ? 'rollback' : 'commit').catch(() => {});
  }
  return { ok: !failed, transactional, statements: statements.length, ran, error: failed };
}

const count = async (conn, table) => {
  const r = await executeQuery(conn, `SELECT count(*)::int AS n FROM ${table}`, { readOnly: true });
  return r.success ? r.rows[0].n : null;
};

const tableExists = async (conn, name) => {
  const r = await executeQuery(conn,
    `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = '${name}'`,
    { readOnly: true });
  return r.success && r.rows[0].n > 0;
};

async function main() {
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: 55436, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('restored');
  const conn = {
    type: 'postgresql', host: '127.0.0.1', port: 55436,
    username: 'v', password: 'v', database: 'restored', ssl: false,
  };

  // ── a good dump applies completely ───────────────────────────────────────
  const good = `
    -- a comment line, which must not count as a statement
    CREATE TABLE staff (id serial PRIMARY KEY, name text NOT NULL, dept text);
    INSERT INTO staff (name, dept) VALUES ('Ada', 'eng'), ('Grace', 'eng'), ('Alan', 'ops');
    CREATE INDEX idx_staff_dept ON staff(dept);
  `;
  const r1 = await restore(conn, good);
  r1.ok ? ok(`a good dump applied (${r1.statements} statements, transactional=${r1.transactional})`)
        : bad('good dump', r1.error);
  (await count(conn, 'staff')) === 3 ? ok('all three rows are present') : bad('row count', String(await count(conn, 'staff')));

  // ── a bad dump leaves NOTHING behind ─────────────────────────────────────
  const bad1 = `
    CREATE TABLE temp_a (id int);
    INSERT INTO temp_a VALUES (1);
    INSERT INTO nonexistent_table VALUES (1);
    CREATE TABLE temp_b (id int);
  `;
  const r2 = await restore(conn, bad1);
  r2.ok ? bad('a failing dump reported success') : ok(`a failing dump stopped at the bad statement: ${String(r2.error).slice(0, 50)}`);
  r2.ran === 3 ? ok('it stopped at the failure rather than running on') : bad('stop point', `ran ${r2.ran}`);

  (await tableExists(conn, 'temp_a'))
    ? bad('ROLLBACK FAILED', 'temp_a survived a failed restore')
    : ok('the whole failed restore was rolled back — temp_a does not exist');

  // The earlier good data must be untouched by the failed attempt.
  (await count(conn, 'staff')) === 3
    ? ok('the previously restored data is intact')
    : bad('collateral damage', 'the earlier restore was affected');

  // ── continueOnError pushes through, and says so ──────────────────────────
  const r3 = await restore(conn, bad1, { continueOnError: true });
  r3.ran === 4 ? ok('continueOnError ran every statement') : bad('continueOnError', `ran ${r3.ran}`);
  (await tableExists(conn, 'temp_a')) && (await tableExists(conn, 'temp_b'))
    ? ok('with continueOnError the good statements were committed')
    : bad('continueOnError commit', 'the surviving statements were not applied');

  // ── a comment-only file is refused as empty ──────────────────────────────
  const r4 = await restore(conn, '-- nothing but a comment\n\n');
  r4.statements === 0 ? ok('a comment-only file yields no statements') : bad('empty dump', `${r4.statements}`);
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures ? `\n${failures} FAILURE(S)` : '\nRestore verified, including rollback of a failed dump.');
    process.exit(failures ? 1 : 0);
  });
