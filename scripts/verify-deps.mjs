/**
 * verify-deps.mjs — prove the dependency graph against a real catalogue.
 *
 * The unit tests prove the traversal on synthetic edges. The thing they cannot
 * prove is that the PostgreSQL query returns the edges at all: a view's
 * dependency on its table is recorded against the view's REWRITE RULE rather
 * than the view, so a query against `pg_depend` alone comes back empty and the
 * whole feature would quietly report "nothing depends on anything".
 *
 * The strongest check available is the database's own opinion: build a chain,
 * ask what our graph says would break, then actually try `DROP ... RESTRICT`
 * and confirm the server refuses for the same reason.
 *
 * Throwaway embedded PostgreSQL on 55444. Never touches the user's 5432.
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

const dir = mkdtempSync(join(tmpdir(), 'deps-'));
const PORT = 55444;
let pg = null;

const CONN = {
  type: 'postgresql', host: '127.0.0.1', port: PORT,
  username: 'v', password: 'v', database: 'deps', ssl: false,
};

async function main() {
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: PORT, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('deps');

  const { executeQuery } = await import('../server/drivers.js');
  const deps = await import('../server/dependencies.js');
  const run = (sql) => executeQuery(CONN, sql, { readOnly: false });

  // t ← v1 ← v2 ← v3, plus a second branch and an unrelated table.
  await run('CREATE TABLE t (id int PRIMARY KEY, v int)');
  await run('CREATE VIEW v1 AS SELECT id, v FROM t');
  await run('CREATE VIEW v2 AS SELECT id FROM v1');
  await run('CREATE VIEW v3 AS SELECT count(*) AS n FROM v2');
  await run('CREATE VIEW branch AS SELECT v FROM v1');
  await run('CREATE TABLE unrelated (id int)');
  await run('CREATE MATERIALIZED VIEW mv AS SELECT id FROM t');

  const q = deps.dependencySql('postgres');
  const r = await executeQuery(CONN, q.sql, { readOnly: true, params: q.params });
  r.success ? ok(`the catalogue query ran and returned ${r.rows.length} edges`) : bad('query', r.error);
  if (!r.success) return;

  r.rows.length > 0
    ? ok('edges were actually found — pg_depend alone would have returned none')
    : bad('EMPTY GRAPH', 'the pg_rewrite join is not working; every object would look independent');

  const graph = deps.buildGraph(r.rows);

  // ── what breaks if t goes ────────────────────────────────────────────────
  const impact = deps.impactOf(graph, 'public', 't');
  const names = impact.map((i) => i.name).sort();
  // mv is a materialized view on t; it must be in there too.
  ['branch', 'mv', 'v1', 'v2', 'v3'].every((n) => names.includes(n))
    ? ok(`dropping t is reported as breaking: ${names.join(', ')}`)
    : bad('missing dependents', names.join(', '));
  !names.includes('unrelated') ? ok('and NOT the unrelated table') : bad('false positive', 'unrelated was included');

  impact.find((i) => i.name === 'v1')?.depth === 1 ? ok('v1 is reported at depth 1') : bad('depth of v1');
  impact.find((i) => i.name === 'v3')?.depth === 3 ? ok('v3 is reported at depth 3 — the chain was followed') : bad('depth of v3', String(impact.find((i) => i.name === 'v3')?.depth));

  const mv = impact.find((i) => i.name === 'mv');
  mv?.type === 'matview' ? ok('a materialized view is recognised as its own kind') : bad('mv type', String(mv?.type));

  // ── the other direction ──────────────────────────────────────────────────
  const needs = deps.requiresOf(graph, 'public', 'v3').map((n) => n.name);
  needs.join(',') === 'v2,v1,t' ? ok(`v3 is built on: ${needs.join(' → ')}`) : bad('requires', needs.join(','));

  // ── the database's own opinion ───────────────────────────────────────────
  // This is the real check: our graph says v1 blocks dropping t, so Postgres
  // must refuse the same DROP for the same reason.
  const restrict = await run('DROP TABLE t RESTRICT');
  !restrict.success && /depend/i.test(String(restrict.error))
    ? ok(`PostgreSQL refuses DROP TABLE t RESTRICT for the same reason: ${String(restrict.error).slice(0, 46)}`)
    : bad('the database disagrees with the graph', restrict.error || 'the drop succeeded');

  // And an object our graph says is free really is.
  const free = await run('DROP TABLE unrelated RESTRICT');
  free.success
    ? ok('and the table the graph called independent dropped without complaint')
    : bad('false positive confirmed', free.error);

  // ── drop order actually works ────────────────────────────────────────────
  // The strongest possible test of the ordering: run it.
  const keys = ['t', 'v1', 'v2', 'v3', 'branch', 'mv'].map((n) => deps.keyOf('public', n));
  const order = deps.dropOrder(graph, keys);
  order.complete ? ok('a complete drop order was produced') : bad('ordering incomplete', order.cyclic.join(','));

  let allDropped = true;
  let failedAt = null;
  for (const key of order.order) {
    const node = graph.nodes.get(key);
    const kw = node.type === 'matview' ? 'MATERIALIZED VIEW' : node.type === 'table' ? 'TABLE' : 'VIEW';
    const res = await run(`DROP ${kw} "${node.schema}"."${node.name}" RESTRICT`);
    if (!res.success) { allDropped = false; failedAt = `${node.name}: ${res.error}`; break; }
  }
  allDropped
    ? ok('every object dropped in that order with RESTRICT — the ordering is correct, not just plausible')
    : bad('THE ORDER DOES NOT WORK', failedAt);

  const left = await executeQuery(CONN,
    `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r','v','m')`, { readOnly: true });
  left.rows?.[0]?.n === 0 ? ok('nothing was left behind') : bad('leftovers', String(left.rows?.[0]?.n));
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nDependencies verified: the graph matches the database\'s own opinion, and the drop order runs.');
    process.exit(failures ? 1 : 0);
  });
