/**
 * verify-objects.mjs — prove the object DDL runs on real engines.
 *
 * The unit tests prove the right FORM is chosen per engine. Only a live engine
 * proves the form is accepted, and the two claims are genuinely different: a
 * statement can be well-formed by my reading of the manual and still rejected.
 *
 * Two engines on purpose, because they exercise the two opposite paths:
 *   SQLite   — cannot replace anything: DROP + CREATE, the destructive path
 *   Postgres — replaces views and functions in place, recreates triggers
 *
 * Throwaway databases only: a temp .sqlite file and an embedded PostgreSQL on
 * port 55438. The user's server on 5432 is never touched.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeQuery } from '../server/drivers.js';
import { replaceSql, dropSql, wrapView, createSequenceSql, alterSequenceSql, sourceSql } from '../src/utils/objectDdl.js';

// The server on test is this script's own, so it may be written to.
process.env.ALLOW_DB_WRITES = '1';

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'objddl-'));
let pg = null;

const run = (conn, sql, write = true) => executeQuery(conn, sql, { readOnly: !write });

/** Apply a replaceSql result the way the UI does: in order, stopping on error. */
async function apply(conn, plan) {
  for (const stmt of plan.statements) {
    const r = await run(conn, stmt);
    if (!r.success) return { ok: false, error: r.error, stmt };
  }
  return { ok: true };
}

async function sqlitePart() {
  console.log('\nSQLite — the recreate path (no CREATE OR REPLACE anywhere)');
  const conn = { type: 'sqlite', filepath: join(dir, 'objects.sqlite') };

  await run(conn, 'CREATE TABLE t (id INTEGER PRIMARY KEY, n TEXT, qty INTEGER)');
  await run(conn, "INSERT INTO t (n, qty) VALUES ('a', 1), ('b', 5), ('c', 9)");

  // ── a view, created for the first time ───────────────────────────────────
  // The DROP must tolerate the object not existing yet, or this only ever
  // works the second time it is run.
  const v1 = replaceSql('sqlite', { type: 'view', name: 'big', definition: wrapView('sqlite', { name: 'big', body: 'SELECT * FROM t WHERE qty > 4' }) });
  v1.destructive ? ok('SQLite reports the change as destructive (it is a DROP + CREATE)') : bad('destructive flag');
  const a1 = await apply(conn, v1);
  a1.ok ? ok('a view was created from nothing, with no prior DROP failure') : bad('create view', a1.error);

  const q1 = await run(conn, 'SELECT count(*) AS n FROM big', false);
  q1.rows?.[0]?.n === 2 ? ok('the view returns the right rows') : bad('view rows', JSON.stringify(q1.rows));

  // ── replacing it ─────────────────────────────────────────────────────────
  const v2 = replaceSql('sqlite', { type: 'view', name: 'big', definition: wrapView('sqlite', { name: 'big', body: 'SELECT * FROM t WHERE qty > 0' }) });
  const a2 = await apply(conn, v2);
  a2.ok ? ok('the same view was replaced') : bad('replace view', a2.error);
  const q2 = await run(conn, 'SELECT count(*) AS n FROM big', false);
  q2.rows?.[0]?.n === 3 ? ok('the replacement definition is the one in force') : bad('replaced rows', JSON.stringify(q2.rows));

  // ── the source comes back, and round-trips ───────────────────────────────
  const src = await run(conn, sourceSql('sqlite', { type: 'view', name: 'big' }), false);
  const text = src.rows?.[0]?.src || '';
  /CREATE VIEW/i.test(text) ? ok('the stored source can be read back for editing') : bad('source', text.slice(0, 60));

  // Feeding the read-back source straight into replaceSql must work — this is
  // exactly what the editor does when someone opens an object and saves it.
  const round = await apply(conn, replaceSql('sqlite', { type: 'view', name: 'big', definition: text }));
  round.ok ? ok('the read-back source re-applies unchanged (no double CREATE)') : bad('round trip', round.error);

  // ── a trigger ────────────────────────────────────────────────────────────
  const trig = `CREATE TRIGGER bump AFTER INSERT ON t BEGIN UPDATE t SET n = n || '!' WHERE id = NEW.id; END`;
  const at = await apply(conn, replaceSql('sqlite', { type: 'trigger', name: 'bump', definition: trig }));
  at.ok ? ok('a trigger was created') : bad('create trigger', at.error);
  await run(conn, "INSERT INTO t (n, qty) VALUES ('d', 2)");
  const fired = await run(conn, "SELECT n FROM t WHERE qty = 2", false);
  fired.rows?.[0]?.n === 'd!' ? ok('the trigger actually fires') : bad('trigger effect', JSON.stringify(fired.rows));

  // Replacing a trigger must not leave the old one behind and double-fire.
  const trig2 = `CREATE TRIGGER bump AFTER INSERT ON t BEGIN UPDATE t SET n = n || '?' WHERE id = NEW.id; END`;
  await apply(conn, replaceSql('sqlite', { type: 'trigger', name: 'bump', definition: trig2 }));
  await run(conn, "INSERT INTO t (n, qty) VALUES ('e', 3)");
  const f2 = await run(conn, "SELECT n FROM t WHERE qty = 3", false);
  f2.rows?.[0]?.n === 'e?'
    ? ok('replacing a trigger removed the old one — it did not double-fire')
    : bad('trigger replace', `got ${JSON.stringify(f2.rows)}`);

  // ── drop ─────────────────────────────────────────────────────────────────
  const d = await run(conn, dropSql('sqlite', { type: 'view', name: 'big' }));
  d.success ? ok('DROP VIEW works') : bad('drop', d.error);
  const gone = await run(conn, 'SELECT 1 FROM big', false);
  gone.success ? bad('drop had no effect') : ok('the dropped view is really gone');
  // A second drop must be harmless, because IF EXISTS is in the statement.
  const d2 = await run(conn, dropSql('sqlite', { type: 'view', name: 'big' }));
  d2.success ? ok('dropping it twice is harmless (IF EXISTS)') : bad('idempotent drop', d2.error);
}

async function postgresPart() {
  console.log('\nPostgreSQL — the in-place replace path');
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: 55438, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('objects');
  const conn = {
    type: 'postgresql', host: '127.0.0.1', port: 55438,
    username: 'v', password: 'v', database: 'objects', ssl: false,
  };

  await run(conn, 'CREATE TABLE t (id serial PRIMARY KEY, qty int)');
  await run(conn, 'INSERT INTO t (qty) VALUES (1), (5), (9)');

  // ── a view, replaced in place ────────────────────────────────────────────
  const v1 = replaceSql('postgres', { type: 'view', schema: 'public', name: 'big', definition: wrapView('postgres', { schema: 'public', name: 'big', body: 'SELECT * FROM t WHERE qty > 4' }) });
  v1.statements.length === 1 && !v1.destructive
    ? ok('Postgres replaces a view in ONE non-destructive statement')
    : bad('plan shape', JSON.stringify(v1.statements));
  const a1 = await apply(conn, v1);
  a1.ok ? ok('CREATE OR REPLACE VIEW was accepted') : bad('create view', a1.error);

  // The point of replacing in place rather than dropping: grants survive.
  await run(conn, 'CREATE ROLE viewer NOLOGIN');
  await run(conn, 'GRANT SELECT ON public.big TO viewer');
  const v2 = replaceSql('postgres', { type: 'view', schema: 'public', name: 'big', definition: wrapView('postgres', { schema: 'public', name: 'big', body: 'SELECT * FROM t WHERE qty > 0' }) });
  const a2 = await apply(conn, v2);
  a2.ok ? ok('the view was replaced') : bad('replace view', a2.error);

  const grants = await run(conn,
    `SELECT count(*)::int AS n FROM information_schema.role_table_grants
      WHERE grantee='viewer' AND table_name='big'`, false);
  grants.rows?.[0]?.n > 0
    ? ok('the grant SURVIVED the replace — this is why the recreate path is flagged destructive')
    : bad('grant lost', 'CREATE OR REPLACE dropped the privilege');

  const q = await run(conn, 'SELECT count(*)::int AS n FROM big', false);
  q.rows?.[0]?.n === 3 ? ok('the new definition is in force') : bad('rows', JSON.stringify(q.rows));

  // ── the read-back source re-applies ──────────────────────────────────────
  // Postgres returns a view as a bare SELECT with no CREATE clause, which is
  // exactly the case wrapView exists for.
  const src = await run(conn, sourceSql('postgres', { type: 'view', schema: 'public', name: 'big' }), false);
  const body = src.rows?.[0]?.src || '';
  !/^\s*CREATE/i.test(body)
    ? ok('Postgres returns a view as a bare SELECT (so wrapView is required, not optional)')
    : bad('unexpected', 'the source already had a CREATE clause');
  const round = await apply(conn, replaceSql('postgres', {
    type: 'view', schema: 'public', name: 'big',
    definition: wrapView('postgres', { schema: 'public', name: 'big', body }),
  }));
  round.ok ? ok('the read-back definition re-applies unchanged') : bad('round trip', round.error);

  // ── a function ───────────────────────────────────────────────────────────
  const fn = `CREATE FUNCTION public.double_it(n int) RETURNS int LANGUAGE sql AS $$ SELECT n * 2 $$`;
  const af = await apply(conn, replaceSql('postgres', { type: 'function', schema: 'public', name: 'double_it', definition: fn }));
  af.ok ? ok('a function was created') : bad('create function', af.error);
  const fr = await run(conn, 'SELECT public.double_it(21) AS n', false);
  fr.rows?.[0]?.n === 42 ? ok('the function returns the right answer') : bad('function result', JSON.stringify(fr.rows));

  const fn2 = `CREATE FUNCTION public.double_it(n int) RETURNS int LANGUAGE sql AS $$ SELECT n * 3 $$`;
  const af2 = await apply(conn, replaceSql('postgres', { type: 'function', schema: 'public', name: 'double_it', definition: fn2 }));
  af2.ok ? ok('CREATE OR REPLACE FUNCTION was accepted') : bad('replace function', af2.error);
  const fr2 = await run(conn, 'SELECT public.double_it(21) AS n', false);
  fr2.rows?.[0]?.n === 63 ? ok('the replaced body is the one that runs') : bad('replaced function', JSON.stringify(fr2.rows));

  // The generated source must be readable back — pg_get_functiondef needs a
  // regproc cast that resolves, which a wrong quoting would break.
  const fsrc = await run(conn, sourceSql('postgres', { type: 'function', schema: 'public', name: 'double_it' }), false);
  /CREATE OR REPLACE FUNCTION/i.test(fsrc.rows?.[0]?.src || '')
    ? ok('pg_get_functiondef resolves the qualified name and returns the source')
    : bad('function source', String(fsrc.error || fsrc.rows?.[0]?.src).slice(0, 70));

  // ── a sequence ───────────────────────────────────────────────────────────
  const cs = await run(conn, createSequenceSql('postgres', { schema: 'public', name: 'ticket', start: 100, increment: 5 }));
  cs.success ? ok('CREATE SEQUENCE with START/INCREMENT/NO CYCLE was accepted') : bad('create sequence', cs.error);
  // nextval MUTATES the sequence, so it must not go through the read-only path.
  const n1 = await run(conn, "SELECT nextval('public.ticket')::int AS n");
  const n2 = await run(conn, "SELECT nextval('public.ticket')::int AS n");
  n1.rows?.[0]?.n === 100 && n2.rows?.[0]?.n === 105
    ? ok('the sequence starts and steps exactly as specified')
    : bad('sequence values', `${n1.rows?.[0]?.n}, ${n2.rows?.[0]?.n}`);

  const as = await run(conn, alterSequenceSql('postgres', { schema: 'public', name: 'ticket', restartWith: 1 }));
  as.success ? ok('ALTER SEQUENCE RESTART WITH was accepted') : bad('alter sequence', as.error);
  const n3 = await run(conn, "SELECT nextval('public.ticket')::int AS n");
  n3.rows?.[0]?.n === 1 ? ok('the sequence restarted') : bad('restart', String(n3.rows?.[0]?.n));

  // ── a trigger: Postgres takes the recreate path ──────────────────────────
  await run(conn, `CREATE FUNCTION public.mark() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN NEW.qty := NEW.qty + 1000; RETURN NEW; END $$`);
  const tg = `CREATE TRIGGER t_mark BEFORE INSERT ON public.t FOR EACH ROW EXECUTE FUNCTION public.mark()`;
  const plan = replaceSql('postgres', { type: 'trigger', schema: 'public', name: 't_mark', table: 't', definition: tg });
  plan.destructive ? ok('a Postgres trigger is reported as recreate (works on every version)') : bad('trigger mode');
  // A trigger DROP needs its table; the generated schema-qualified form is what
  // gets checked here, and Postgres wants "DROP TRIGGER name ON table".
  const dt = await run(conn, plan.statements[0]);
  const at2 = await run(conn, plan.statements[1]);
  at2.success ? ok('the trigger was created') : bad('create trigger', at2.error);
  if (!dt.success) {
    console.log(`  NOTE  the generated DROP TRIGGER was rejected: ${String(dt.error).slice(0, 80)}`);
  }
  await run(conn, 'INSERT INTO t (qty) VALUES (7)');
  const tf = await run(conn, 'SELECT max(qty)::int AS n FROM t', false);
  tf.rows?.[0]?.n === 1007 ? ok('the trigger fires') : bad('trigger effect', String(tf.rows?.[0]?.n));

  return dt.success;
}

async function main() {
  await sqlitePart();
  const triggerDropOk = await postgresPart();
  if (!triggerDropOk) {
    bad('DROP TRIGGER on Postgres',
      'Postgres requires "DROP TRIGGER name ON table" — the generated form omits the table');
  }
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.stack || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nObject DDL verified on SQLite and PostgreSQL: both paths run, and replace keeps grants.');
    process.exit(failures ? 1 : 0);
  });
