// Scheduled jobs. The ticker is driven manually here rather than by wall-clock
// time, so the tests are deterministic and instant.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {
  ensureJobTables, createJob, updateJob, deleteJob, listJobs, listRuns, runJob, startScheduler,
} from '../server/scheduler.js';

function db() {
  const d = new Database(':memory:');
  ensureJobTables(d);
  return d;
}

const okDeps = (rows = 3) => ({
  getConnection: async () => ({ id: 1, type: 'sqlite', database: 'x' }),
  executeQuery: async () => ({ success: true, rows: Array(rows).fill({}) }),
});

test('a job is created and listed', () => {
  const d = db();
  const { id } = createJob(d, { name: 'nightly', schedule: '0 3 * * *', sql: 'SELECT 1', connectionId: 1 });
  const jobs = listJobs(d);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, id);
  assert.equal(jobs[0].enabled, true);
  assert.equal(jobs[0].allow_write, false, 'jobs must not write unless asked to');
  d.close();
});

test('next_run is computed, never stored', () => {
  // A stored next-run goes stale the moment the schedule is edited, and then
  // the UI confidently shows the wrong time.
  const d = db();
  const { id } = createJob(d, { name: 'j', schedule: '0 3 * * *', sql: 'SELECT 1' });
  const before = listJobs(d)[0].next_run;
  assert.ok(before, 'a valid schedule should have a next run');
  updateJob(d, id, { schedule: '0 4 * * *' });
  assert.notEqual(listJobs(d)[0].next_run, before, 'it must follow the edited schedule');
  d.close();
});

test('an invalid schedule is refused before anything is stored', () => {
  const d = db();
  assert.throws(() => createJob(d, { name: 'bad', schedule: '99 * * * *', sql: 'SELECT 1' }), /minute/);
  assert.equal(listJobs(d).length, 0, 'nothing should have been written');
  d.close();
});

test('a job needs a name and some SQL', () => {
  const d = db();
  assert.throws(() => createJob(d, { name: '', schedule: '* * * * *', sql: 'SELECT 1' }), /name/);
  assert.throws(() => createJob(d, { name: 'x', schedule: '* * * * *', sql: '  ' }), /SQL/);
  d.close();
});

test('updateJob validates a new schedule too', () => {
  const d = db();
  const { id } = createJob(d, { name: 'j', schedule: '0 3 * * *', sql: 'SELECT 1' });
  assert.throws(() => updateJob(d, id, { schedule: 'nope' }), /fields|understand/);
  assert.equal(listJobs(d)[0].schedule, '0 3 * * *', 'the old schedule must survive a rejected edit');
  d.close();
});

test('deleting a job removes its run history too', async () => {
  const d = db();
  const { id } = createJob(d, { name: 'j', schedule: '* * * * *', sql: 'SELECT 1', connectionId: 1 });
  await runJob(d, { ...listJobs(d)[0] }, okDeps());
  assert.equal(listRuns(d, id).length, 1);
  assert.equal(deleteJob(d, id).deleted, true);
  assert.equal(listRuns(d, id).length, 0, 'orphan run rows would accumulate forever');
  d.close();
});

test('a successful run is recorded with its row count', async () => {
  const d = db();
  createJob(d, { name: 'j', schedule: '* * * * *', sql: 'SELECT 1', connectionId: 1 });
  const job = listJobs(d)[0];
  const r = await runJob(d, job, okDeps(7));
  assert.equal(r.ok, true);
  assert.equal(r.status, 'ok');
  assert.equal(r.rowCount, 7);

  const runs = listRuns(d, job.id);
  assert.equal(runs[0].status, 'ok');
  assert.equal(runs[0].row_count, 7);
  assert.ok(runs[0].finished_at, 'the run must be closed out, not left "running"');
  assert.equal(listJobs(d)[0].last_status, 'ok');
  d.close();
});

test('a failed query is recorded as an error, not silently dropped', async () => {
  // The whole point of a 3am job is that nobody is watching, so a failure has
  // to still be visible at 9am.
  const d = db();
  createJob(d, { name: 'j', schedule: '* * * * *', sql: 'SELECT 1', connectionId: 1 });
  const job = listJobs(d)[0];
  const r = await runJob(d, job, {
    getConnection: async () => ({ id: 1 }),
    executeQuery: async () => ({ success: false, error: 'syntax error at or near "SELCT"' }),
  });
  assert.equal(r.ok, false);
  assert.match(listRuns(d, job.id)[0].error, /SELCT/);
  assert.equal(listJobs(d)[0].last_status, 'error');
  d.close();
});

test('a thrown exception is recorded, not left as "running"', async () => {
  const d = db();
  createJob(d, { name: 'j', schedule: '* * * * *', sql: 'SELECT 1', connectionId: 1 });
  const job = listJobs(d)[0];
  const r = await runJob(d, job, {
    getConnection: async () => { throw new Error('connection refused'); },
    executeQuery: async () => ({ success: true, rows: [] }),
  });
  assert.equal(r.ok, false);
  const run = listRuns(d, job.id)[0];
  assert.equal(run.status, 'error');
  assert.match(run.error, /connection refused/);
  assert.ok(run.finished_at);
  d.close();
});

test('a missing connection is an error with a readable reason', async () => {
  const d = db();
  createJob(d, { name: 'j', schedule: '* * * * *', sql: 'SELECT 1', connectionId: 99 });
  const job = listJobs(d)[0];
  const r = await runJob(d, job, { getConnection: async () => null, executeQuery: async () => ({}) });
  assert.equal(r.ok, false);
  assert.match(r.error, /no longer exists/);
  d.close();
});

test('a read-only job runs read-only; allow_write is honoured', async () => {
  const d = db();
  createJob(d, { name: 'ro', schedule: '* * * * *', sql: 'SELECT 1', connectionId: 1 });
  createJob(d, { name: 'rw', schedule: '* * * * *', sql: 'DELETE FROM t', connectionId: 1, allowWrite: true });
  const seen = [];
  const deps = {
    getConnection: async () => ({ id: 1 }),
    executeQuery: async (_c, _sql, opts) => { seen.push(opts.readOnly); return { success: true, rows: [] }; },
  };
  const jobs = listJobs(d);
  await runJob(d, jobs[0], deps);
  await runJob(d, jobs[1], deps);
  assert.deepEqual(seen, [true, false]);
  d.close();
});

test('the ticker runs a job whose schedule matches, and skips one that does not', async () => {
  const d = db();
  createJob(d, { name: 'every-minute', schedule: '* * * * *', sql: 'SELECT 1', connectionId: 1 });
  createJob(d, { name: 'at-3am', schedule: '0 3 * * *', sql: 'SELECT 1', connectionId: 1 });

  const sched = startScheduler(d, okDeps(), { intervalMs: 1e9 });
  try {
    await sched.tick(new Date(2026, 5, 10, 14, 30, 0));
    await new Promise((r) => setTimeout(r, 60));
    const jobs = listJobs(d);
    assert.equal(listRuns(d, jobs[0].id).length, 1, 'the every-minute job should have run');
    assert.equal(listRuns(d, jobs[1].id).length, 0, 'the 3am job should not have');
  } finally {
    sched.stop();
  }
  d.close();
});

test('a disabled job never fires', async () => {
  const d = db();
  const { id } = createJob(d, { name: 'off', schedule: '* * * * *', sql: 'SELECT 1', connectionId: 1, enabled: false });
  const sched = startScheduler(d, okDeps(), { intervalMs: 1e9 });
  try {
    await sched.tick(new Date(2026, 5, 10, 14, 30, 0));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(listRuns(d, id).length, 0);
  } finally { sched.stop(); }
  d.close();
});

test('a job with a corrupt schedule is skipped, not crashed on', async () => {
  const d = db();
  createJob(d, { name: 'good', schedule: '* * * * *', sql: 'SELECT 1', connectionId: 1 });
  // Bypass validation the way a hand-edited database row would.
  d.prepare("UPDATE scheduled_jobs SET schedule = 'garbage' WHERE id = 1").run();
  const sched = startScheduler(d, okDeps(), { intervalMs: 1e9 });
  try {
    await assert.doesNotReject(() => sched.tick(new Date(2026, 5, 10, 14, 30, 0)));
  } finally { sched.stop(); }
  d.close();
});

test('a job already running is skipped rather than stacked', async () => {
  // A nightly rollup that takes 90 minutes must not accumulate 90 copies.
  const d = db();
  const { id } = createJob(d, { name: 'slow', schedule: '* * * * *', sql: 'SELECT 1', connectionId: 1 });
  let release;
  const gate = new Promise((r) => { release = r; });
  const sched = startScheduler(d, {
    getConnection: async () => ({ id: 1 }),
    executeQuery: async () => { await gate; return { success: true, rows: [] }; },
  }, { intervalMs: 1e9 });

  try {
    const when = new Date(2026, 5, 10, 14, 30, 0);
    await sched.tick(when);
    await new Promise((r) => setTimeout(r, 20));
    await sched.tick(when);
    await sched.tick(when);
    assert.deepEqual(sched.running, [id], 'only one instance should be in flight');
    release();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(listRuns(d, id).length, 1, 'the later ticks must not have started a second run');
  } finally { sched.stop(); }
  d.close();
});
