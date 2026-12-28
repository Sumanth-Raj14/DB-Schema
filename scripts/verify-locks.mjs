/**
 * verify-locks.mjs — prove the blocking chain against a real pile-up.
 *
 * The unit tests prove the graph logic on synthetic edges. What they cannot
 * prove is that `pg_blocking_pids` reports what this code assumes, or that the
 * root it nominates is the one whose death actually frees everybody.
 *
 * So this builds a genuine three-deep chain with three real sessions —
 * A holds a row lock, B waits on A, C waits on B — then:
 *   - checks the analysis names A (not B) as the root
 *   - KILLS A and checks B and C both complete
 *
 * That last step is the whole feature. A tool that identifies the wrong session
 * gets someone to kill an innocent query during an incident.
 *
 * Throwaway embedded PostgreSQL on 55443. Never touches the user's 5432.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// These fixtures write to a throwaway database through the drivers directly,
// and the drivers refuse writes unless the server's write switch is on.
process.env.ALLOW_DB_WRITES = '1';


let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'locks-'));
const PORT = 55443;
let pg = null;
const clients = [];

const CONN = {
  type: 'postgresql', host: '127.0.0.1', port: PORT,
  username: 'v', password: 'v', database: 'locks', ssl: false,
};

/** A raw pg client we can hold a transaction open on. */
async function openClient(pgLib) {
  const c = new pgLib.Client({
    host: '127.0.0.1', port: PORT, database: 'locks', user: 'v', password: 'v',
  });
  await c.connect();
  // A killed backend makes pg emit 'error' on the client, and an unhandled
  // 'error' event throws and takes the whole script down — which is exactly
  // what this test does on purpose.
  c.on('error', () => { /* expected when we terminate it */ });
  clients.push(c);
  return c;
}

/** Wait until a condition holds, rather than sleeping a guessed interval. */
async function until(fn, label, ms = 8000) {
  const started = Date.now();
  for (;;) {
    if (await fn()) return true;
    if (Date.now() - started > ms) { bad(`timed out waiting for ${label}`); return false; }
    await new Promise((r) => setTimeout(r, 100));
  }
}

async function main() {
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: PORT, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('locks');

  const { executeQuery } = await import('../server/drivers.js');
  const { blockingSql, analyseLocks, chainFor, summarise } = await import('../server/lockChain.js');
  const { default: pgLib } = await import('pg');

  await executeQuery(CONN, 'CREATE TABLE t (id int PRIMARY KEY, v int)', { readOnly: false });
  await executeQuery(CONN, 'INSERT INTO t VALUES (1, 0)', { readOnly: false });

  /** Read the chain the way the route does. */
  const look = async () => {
    const r = await executeQuery(CONN, blockingSql('postgres'), { readOnly: true });
    if (!r.success) throw new Error(r.error);
    return analyseLocks(r.rows || []);
  };

  // ── nothing blocked yet ──────────────────────────────────────────────────
  const idle = await look();
  !idle.anyBlocking ? ok('with nothing contending, nothing is reported as blocked')
                    : bad('false positive', summarise(idle));

  // ── A takes the row and holds it ─────────────────────────────────────────
  const a = await openClient(pgLib);
  const aPid = (await a.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  await a.query('BEGIN');
  // Asked for the pid BEFORE the UPDATE: pg_stat_activity.query holds the LAST
  // statement a session ran, so asking afterwards would leave the root
  // displaying "SELECT pg_backend_pid()" instead of the statement holding the
  // lock — useless to whoever has to decide whether to kill it.
  await a.query('UPDATE t SET v = 1 WHERE id = 1');

  // ── B waits on A ─────────────────────────────────────────────────────────
  const b = await openClient(pgLib);
  const bPid = (await b.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  await b.query('BEGIN');
  let bDone = false;
  const bPromise = b.query('UPDATE t SET v = 2 WHERE id = 1').then(() => { bDone = true; }).catch(() => { bDone = true; });

  // ── C waits behind B ─────────────────────────────────────────────────────
  const c = await openClient(pgLib);
  const cPid = (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
  await c.query('BEGIN');
  let cDone = false;
  const cPromise = c.query('UPDATE t SET v = 3 WHERE id = 1').then(() => { cDone = true; }).catch(() => { cDone = true; });

  const piled = await until(async () => (await look()).blocked.length >= 2, 'two sessions to pile up');
  if (!piled) return;
  ok(`a real three-deep pile-up: A=${aPid} holds the row, B=${bPid} and C=${cPid} wait`);

  // ── the analysis ─────────────────────────────────────────────────────────
  const chain = await look();
  chain.anyBlocking ? ok(`blocking detected: ${summarise(chain)}`) : bad('nothing detected');

  const rootPids = chain.roots.map((r) => r.pid);
  rootPids.length === 1 && rootPids[0] === aPid
    ? ok(`the root is A (${aPid}) — the only session that is not itself waiting`)
    : bad('WRONG ROOT', `named ${rootPids.join(',')} instead of ${aPid}`);

  // The point of the whole exercise: B is a blocker too, but killing it frees
  // nobody, because it is itself stuck behind A.
  !rootPids.includes(bPid)
    ? ok(`B (${bPid}) blocks C but is NOT offered as a root — killing it would free nobody`)
    : bad('B offered as a root', 'the middle of a chain is not the culprit');

  chain.roots[0].waitingBehind === 2
    ? ok('the root is reported as holding up 2 sessions')
    : bad('waitingBehind', String(chain.roots[0]?.waitingBehind));

  const byPid = new Map(chain.sessions.map((x) => [x.pid, x]));
  const cChain = chainFor(byPid, cPid);
  cChain.path[cChain.path.length - 1] === aPid && !cChain.cyclic
    ? ok(`the chain from C walks up to A: ${cChain.path.join(' → ')}`)
    : bad('chain', JSON.stringify(cChain));

  // A is idle-in-transaction, not waiting — so it is present only because the
  // graph inferred it or because pg_stat_activity lists it. Either way it must
  // be there, and it must carry its query text for the operator to judge by.
  const aRow = byPid.get(aPid);
  aRow && /UPDATE t/i.test(String(aRow.query || ''))
    ? ok('the root carries its statement text, so the operator can see what they are killing')
    : bad('no query text on the root', JSON.stringify(aRow?.query));

  // ── kill the root, and check that actually frees the others ──────────────
  const killed = await executeQuery(CONN, `SELECT pg_terminate_backend(${aPid}) AS done`, { readOnly: true });
  killed.success ? ok(`killed the root (${aPid})`) : bad('kill failed', killed.error);

  await Promise.race([bPromise, new Promise((r) => setTimeout(r, 8000))]);
  bDone
    ? ok('B proceeded the moment the root was gone — the right session was identified')
    : bad('STILL BLOCKED', 'killing the nominated root did not free the next session');

  // C is still waiting, and correctly so: B now holds the row and its own
  // transaction is still open. The chain has not gone away, it has SHORTENED,
  // and the analysis should now nominate B — which is the real proof that the
  // root is computed from the live graph rather than remembered.
  !cDone ? ok('C is still waiting, because B now holds the row in its own open transaction')
         : bad('unexpected', 'C completed while B still held the lock');

  const shortened = await look();
  shortened.roots.map((r) => r.pid).join() === String(bPid)
    ? ok(`the chain shortened and B (${bPid}) is now the root — recomputed, not remembered`)
    : bad('root after kill', `named ${shortened.roots.map((r) => r.pid).join(',')} instead of ${bPid}`);
  shortened.roots[0]?.waitingBehind === 1 ? ok('now holding up 1 session rather than 2') : bad('count after kill');

  // Release B properly and the whole thing drains.
  await b.query('COMMIT');
  await Promise.race([cPromise, new Promise((r) => setTimeout(r, 8000))]);
  cDone ? ok('committing B released C') : bad('C never completed');
  await c.query('COMMIT');

  await until(async () => !(await look()).anyBlocking, 'the pile-up to clear');
  const after = await look();
  !after.anyBlocking ? ok('and nothing is reported as blocked any more') : bad('still blocked', summarise(after));
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    for (const c of clients) { try { await c.end(); } catch { /* already gone */ } }
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nBlocking chain verified: the nominated root was the one whose death freed everybody.');
    process.exit(failures ? 1 : 0);
  });
