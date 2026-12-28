/**
 * verify-debugger.mjs — drive the script debugger against a real database.
 *
 * The unit tests use a fake transaction layer. This uses the real one against a
 * throwaway SQLite file, so the property that actually matters is proven for
 * real: **stepping through a destructive script and then abandoning it leaves
 * the data untouched.**
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openTxnSession, txnExec, txnEnd } from '../server/drivers.js';
import {
  startSession, step, run, addWatch, setBreakpoint, endSession, reapIdle, _reset,
} from '../server/debugSession.js';

process.env.ALLOW_DB_WRITES = '1';   // only the throwaway file below is written
let failures = 0;
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' — ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'dbg-'));
const file = join(dir, 'debug.db');
const deps = { openTxnSession, txnExec, txnEnd };

function seed() {
  const db = new Database(file);
  db.exec(`
    DROP TABLE IF EXISTS stock;
    CREATE TABLE stock (sku TEXT PRIMARY KEY, qty INTEGER NOT NULL);
    INSERT INTO stock (sku, qty) VALUES ('A-1', 10), ('B-2', 5), ('C-3', 0);
  `);
  db.close();
}

const qtyOf = (sku) => {
  const db = new Database(file, { readonly: true });
  const row = db.prepare('SELECT qty FROM stock WHERE sku = ?').get(sku);
  db.close();
  return row?.qty ?? null;
};

const rowCount = () => {
  const db = new Database(file, { readonly: true });
  const n = db.prepare('SELECT count(*) AS n FROM stock').get().n;
  db.close();
  return n;
};

const conn = { type: 'sqlite', filepath: file };

const SCRIPT = `
UPDATE stock SET qty = qty - 1 WHERE sku = 'A-1';
DELETE FROM stock WHERE qty = 0;
UPDATE stock SET qty = 99 WHERE sku = 'B-2';
`;

async function main() {
  // ── 1. abandoning a session must change nothing ──────────────────────────
  seed();
  _reset();
  const before = { a: qtyOf('A-1'), rows: rowCount() };

  let s = await startSession(conn, SCRIPT, deps);
  s.total === 3 ? ok(`parsed ${s.total} statements`) : bad('statement count', String(s.total));

  const w = addWatch(s.id, "SELECT qty FROM stock WHERE sku = 'A-1'");
  w.success !== false ? ok('watch added') : bad('addWatch', w.error);

  const s1 = await step(s.id);
  s1.lastStep.success ? ok(`step 1 ran (${s1.lastStep.rowCount} row affected)`) : bad('step 1', s1.lastStep.error);
  s1.watches[0].value === before.a - 1
    ? ok(`watch sees the uncommitted change: ${before.a} -> ${s1.watches[0].value}`)
    : bad('watch value', `expected ${before.a - 1}, got ${JSON.stringify(s1.watches[0].value)}`);

  // The change must NOT be visible outside the transaction.
  qtyOf('A-1') === before.a
    ? ok('outside the transaction the row is unchanged')
    : bad('isolation', `an uncommitted change leaked: ${qtyOf('A-1')}`);

  const s2 = await step(s.id);
  s2.lastStep.success ? ok('step 2 ran (the DELETE)') : bad('step 2', s2.lastStep.error);

  const ended = await endSession(s.id); // default: rollback
  ended.action === 'rolled back' ? ok('session ended: rolled back by default') : bad('end action', ended.action);

  qtyOf('A-1') === before.a && rowCount() === before.rows
    ? ok(`nothing changed: qty still ${before.a}, still ${before.rows} rows`)
    : bad('rollback', `qty=${qtyOf('A-1')} rows=${rowCount()} (was ${before.a}/${before.rows})`);

  // ── 2. a breakpoint stops before the statement ───────────────────────────
  seed();
  _reset();
  s = await startSession(conn, SCRIPT, deps, { breakpoints: [2] });
  const r = await run(s.id);
  r.stoppedBecause === 'breakpoint' ? ok('run stopped at the breakpoint') : bad('breakpoint', r.stoppedBecause);
  r.cursor === 2 ? ok('poised before statement 2, not past it') : bad('cursor', String(r.cursor));
  await endSession(s.id);

  // ── 3. committing applies everything ─────────────────────────────────────
  seed();
  _reset();
  s = await startSession(conn, SCRIPT, deps);
  const all = await run(s.id);
  all.stoppedBecause === 'end' ? ok('ran to the end') : bad('run', all.stoppedBecause);
  const committed = await endSession(s.id, 'commit');
  committed.action === 'committed' ? ok(`committed ${committed.statementsRun} statements`) : bad('commit', committed.action);

  qtyOf('A-1') === 9 ? ok('the UPDATE was applied (10 -> 9)') : bad('applied update', String(qtyOf('A-1')));
  qtyOf('C-3') === null ? ok('the DELETE was applied (C-3 gone)') : bad('applied delete', String(qtyOf('C-3')));
  qtyOf('B-2') === 99 ? ok('the third statement was applied (B-2 = 99)') : bad('third statement', String(qtyOf('B-2')));

  // ── 4. a failure stops the run, and the rollback undoes the earlier steps ─
  seed();
  _reset();
  s = await startSession(conn, `
    UPDATE stock SET qty = 1 WHERE sku = 'A-1';
    UPDATE nonexistent_table SET x = 1;
    UPDATE stock SET qty = 2 WHERE sku = 'B-2';
  `, deps);
  const failed = await run(s.id);
  failed.stoppedBecause === 'error' ? ok('run stopped at the failing statement') : bad('failure stop', failed.stoppedBecause);
  failed.cursor === 1 ? ok('the cursor stayed on the failure') : bad('cursor after failure', String(failed.cursor));
  await endSession(s.id);
  qtyOf('A-1') === 10 ? ok('the successful first step was rolled back too') : bad('partial rollback', String(qtyOf('A-1')));

  // ── 5. an abandoned session releases its transaction ─────────────────────
  seed();
  _reset();
  s = await startSession(conn, SCRIPT, deps);
  await step(s.id);
  const reaped = await reapIdle(Date.now() + 10 * 60 * 1000, 5 * 60 * 1000);
  reaped.includes(s.id) ? ok('an idle session was reaped') : bad('reap', JSON.stringify(reaped));
  qtyOf('A-1') === 10 ? ok('reaping rolled its transaction back') : bad('reap rollback', String(qtyOf('A-1')));

  // A fresh write must now succeed — proof the lock was released, which is the
  // whole reason the reaper exists.
  try {
    const db = new Database(file);
    db.prepare("UPDATE stock SET qty = 7 WHERE sku = 'A-1'").run();
    db.close();
    ok('the database is writable again — the lock was released');
  } catch (e) {
    bad('lock released', e.message);
  }
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(() => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures ? `\n${failures} FAILURE(S)` : '\nDebugger verified against a real database.');
    process.exit(failures ? 1 : 0);
  });
