/**
 * verify-lazy.mjs — prove lazy introspection against a genuinely large schema.
 *
 * The unit tests cover the merging and the guards on synthetic models. Only a
 * real database can answer the two questions that matter:
 *
 *   1. Is the outline actually CHEAPER, or has this just moved the same work
 *      around? Measured, on 600 tables across 12 schemas.
 *   2. Does a restricted read actually restrict? A filter that a single query
 *      forgot would silently return the whole database, and everything would
 *      look like it worked — just as slowly as before.
 *
 * And the property the whole design rests on: a partial model must be refused
 * by anything that would misread it.
 *
 * Throwaway embedded PostgreSQL on 55445. Never touches the user's 5432.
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

const dir = mkdtempSync(join(tmpdir(), 'lazy-'));
const PORT = 55445;
let pg = null;

const CONN = {
  type: 'postgresql', host: '127.0.0.1', port: PORT,
  username: 'v', password: 'v', database: 'big', ssl: false,
};

const SCHEMAS = 12;
const TABLES_PER = 50;          // 600 tables, 3000 columns

async function main() {
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: PORT, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('big');

  const { executeQuery, introspectSchema } = await import('../server/drivers.js');
  const lazy = await import('../server/lazyModel.js');
  const run = (sql) => executeQuery(CONN, sql, { readOnly: false });

  // ── build something big enough for the difference to be real ─────────────
  const built = Date.now();
  for (let s = 0; s < SCHEMAS; s++) {
    const name = s === 0 ? 'public' : `s${s}`;
    if (s > 0) await run(`CREATE SCHEMA ${name}`);
    // One statement per schema: 50 CREATE TABLEs in a round trip rather than 50.
    const stmts = [];
    for (let t = 0; t < TABLES_PER; t++) {
      stmts.push(`CREATE TABLE ${name}.t${t} (id int PRIMARY KEY, a text, b int, c timestamptz, d numeric)`);
    }
    // A cross-schema foreign key, so the dangling-reference case is real.
    if (s > 0) stmts.push(`ALTER TABLE ${name}.t0 ADD COLUMN pub_id int REFERENCES public.t0(id)`);
    const r = await run(stmts.join('; '));
    if (!r.success) { bad(`building ${name}`, r.error); return; }
  }
  ok(`built ${SCHEMAS * TABLES_PER} tables across ${SCHEMAS} schemas in ${((Date.now() - built) / 1000).toFixed(1)}s`);

  // ── the outline ──────────────────────────────────────────────────────────
  // Each read five times in turn, and the best of each: one sample of 200 ms is
  // decided by whatever else the computer does.
  const reads = [{ level: 'outline' }, undefined, { schemas: ['public'] }];
  const best = [Infinity, Infinity, Infinity]; const last = [];
  for (let i = 0; i < 5; i++) for (const [k, what] of reads.entries()) {
    const t = performance.now();
    last[k] = await introspectSchema(CONN, what);
    best[k] = Math.min(best[k], Math.round(performance.now() - t));
  }
  const [outline, full, one] = last;
  const [outlineMs, fullMs, oneMs] = best;
  outline.success ? ok(`outline read in ${outlineMs}ms`) : bad('outline', outline.error);
  if (!outline.success) return;

  outline.tables.length === SCHEMAS * TABLES_PER
    ? ok(`it lists every one of the ${outline.tables.length} tables`)
    : bad('outline count', String(outline.tables.length));
  outline.schemas.length === SCHEMAS ? ok(`and all ${SCHEMAS} schemas`) : bad('schemas', String(outline.schemas.length));
  outline.tables.every((t) => t.columns === null)
    ? ok('with no columns anywhere — null, which is "not loaded" rather than "none"')
    : bad('outline carries columns', 'the outline is not actually cheap');
  outline.partial === true && outline.level === 'outline'
    ? ok('and it is MARKED partial') : bad('not marked partial');

  // ── the full read, for comparison ────────────────────────────────────────
  full.success ? ok(`the eager read of the same database took ${fullMs}ms`) : bad('full', full.error);

  // The claim is that the outline is cheap. If it is not meaningfully cheaper
  // there is no reason for any of this to exist.
  outlineMs * 2 < fullMs
    ? ok(`the outline is ${(fullMs / Math.max(outlineMs, 1)).toFixed(1)}x faster — the point of the feature holds`)
    : bad('NOT ACTUALLY CHEAPER', `outline ${outlineMs}ms vs full ${fullMs}ms; lazy loading buys nothing here`);

  const fullBytes = JSON.stringify(full).length;
  const outlineBytes = JSON.stringify(outline).length;
  outlineBytes * 4 < fullBytes
    ? ok(`and ${(fullBytes / outlineBytes).toFixed(1)}x smaller (${(outlineBytes / 1024).toFixed(0)}KB vs ${(fullBytes / 1024).toFixed(0)}KB)`)
    : bad('payload not smaller', `${outlineBytes} vs ${fullBytes}`);

  full.partial === false && full.level === 'full'
    ? ok('an unrestricted read still reports itself complete, as it always did')
    : bad('full read marked partial', `${full.level}/${full.partial}`);

  // ── a restricted read really restricts ───────────────────────────────────
  one.success ? ok(`one schema read in full in ${oneMs}ms`) : bad('detail', one.error);

  const schemasSeen = [...new Set(one.tables.map((t) => t.schema))];
  schemasSeen.length === 1 && schemasSeen[0] === 'public'
    ? ok('it contains ONLY that schema — every query honoured the filter')
    : bad('THE FILTER LEAKED', `saw ${schemasSeen.join(', ')}`);
  one.tables.length === TABLES_PER ? ok(`all ${TABLES_PER} of its tables`) : bad('detail count', String(one.tables.length));
  one.tables.every((t) => Array.isArray(t.columns) && t.columns.length === 5)
    ? ok('each with its five columns — the detail really is detailed')
    : bad('columns missing from a detail read');
  one.tables.every((t) => (t.primaryKey || []).length === 1)
    ? ok('and its primary key') : bad('no primary keys in the detail read');
  one.partial === true ? ok('and it is marked partial, because 11 schemas are not in it') : bad('not marked');

  // A restricted read must also be faster than the whole thing, or the schema
  // filter is being applied after the fact rather than in the query.
  oneMs < fullMs ? ok(`and faster than the full read (${oneMs}ms vs ${fullMs}ms)`) : bad('no gain', `${oneMs} vs ${fullMs}`);

  // ── merging pieces reconstructs the whole ────────────────────────────────
  let model = outline;
  const mergeStart = Date.now();
  for (const s of outline.schemas) {
    const part = await introspectSchema(CONN, { schemas: [s] });
    if (!part.success) { bad(`loading ${s}`, part.error); return; }
    model = lazy.mergeDetail(model, part, [s]);
  }
  ok(`loaded all ${SCHEMAS} schemas one at a time in ${((Date.now() - mergeStart) / 1000).toFixed(1)}s`);

  lazy.isComplete(model) ? ok('the merged model reports itself COMPLETE') : bad('still partial after loading everything');
  model.tables.length === full.tables.length
    ? ok(`and holds the same ${model.tables.length} tables as the eager read`)
    : bad('MERGE LOST TABLES', `${model.tables.length} vs ${full.tables.length}`);

  // Column-for-column, not just table counts: a merge that dropped columns
  // would still match on length.
  const colsOf = (m) => m.tables.reduce((n, t) => n + (t.columns?.length || 0), 0);
  colsOf(model) === colsOf(full)
    ? ok(`and the same ${colsOf(model)} columns`)
    : bad('MERGE LOST COLUMNS', `${colsOf(model)} vs ${colsOf(full)}`);

  // ── the guard ────────────────────────────────────────────────────────────
  const partial = lazy.mergeDetail(outline, one, ['public']);
  const guard = lazy.requireComplete(partial, 'A schema comparison');
  !guard.ok && guard.missing.length === SCHEMAS - 1
    ? ok(`a partial model is REFUSED for a comparison, naming the ${guard.missing.length} missing schemas`)
    : bad('THE GUARD DOES NOT HOLD', JSON.stringify(guard).slice(0, 90));
  lazy.requireComplete(model, 'Export').ok ? ok('and the complete one is allowed') : bad('complete model refused');

  // ── the cross-schema foreign key ─────────────────────────────────────────
  // s1.t0 references public.t0. Load s1 alone and public is not there.
  const s1 = await introspectSchema(CONN, { schemas: ['s1'] });
  const justS1 = lazy.mergeDetail(lazy.emptyModel('postgresql', 'big'), s1, ['s1']);
  const dangling = lazy.danglingReferences(justS1);
  dangling.some((d) => d.to.schema === 'public' && d.to.table === 't0')
    ? ok('a foreign key into an unloaded schema is reported rather than drawn as an empty box')
    : bad('dangling reference missed', JSON.stringify(dangling).slice(0, 80));
  lazy.danglingReferences(model).length === 0
    ? ok('and once everything is loaded, nothing dangles')
    : bad('dangling after full load', String(lazy.danglingReferences(model).length));

  // ── the threshold ────────────────────────────────────────────────────────
  lazy.shouldBeLazy(outline.outlineCounts.total)
    ? ok(`${outline.outlineCounts.total} objects is over the threshold, so this database loads lazily`)
    : bad('threshold', 'a 600-table database was judged small');
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nLazy introspection verified: the outline is genuinely cheap, the filter genuinely filters, and a partial model cannot be mistaken for a whole one.');
    process.exit(failures ? 1 : 0);
  });
