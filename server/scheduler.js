/**
 * scheduler.js — run saved SQL on a schedule, and keep the results.
 *
 * The workbench could already run a script; it could not run one at 3am. That
 * is the gap between a client and a tool you can operate a database with:
 * nightly rollups, a health check that emails nobody but records a row, a
 * refresh that has to happen whether anyone is logged in.
 *
 * One ticker, once a minute, checks every enabled job. Jobs are stored in the
 * app database so they survive a restart, and each run records its outcome so a
 * silent failure at 3am is still visible at 9am.
 */
import { parseCron, matches, nextRun } from './cron.js';

export function ensureJobTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      schedule TEXT NOT NULL,
      connection_id INTEGER,
      database TEXT DEFAULT '',
      sql TEXT NOT NULL,
      allow_write INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')),
      last_run_at TEXT,
      last_status TEXT
    )
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER NOT NULL,
      started_at TEXT DEFAULT (datetime('now')),
      finished_at TEXT,
      status TEXT NOT NULL,
      row_count INTEGER,
      ms INTEGER,
      error TEXT
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_job_runs_job ON job_runs(job_id, id DESC)');
}

export function listJobs(db) {
  return db.prepare('SELECT * FROM scheduled_jobs ORDER BY id').all().map((j) => ({
    ...j,
    enabled: !!j.enabled,
    allow_write: !!j.allow_write,
    // Computed, not stored: a stored "next run" goes stale the moment the
    // schedule is edited, and then lies.
    next_run: safeNext(j.schedule),
  }));
}

function safeNext(schedule) {
  try {
    const d = nextRun(schedule);
    return d ? d.toISOString() : null;
  } catch {
    return null;
  }
}

export function createJob(db, job) {
  parseCron(job.schedule); // throws with a readable reason before anything is stored
  if (!String(job.name || '').trim()) throw new Error('A job name is required.');
  if (!String(job.sql || '').trim()) throw new Error('A job needs some SQL to run.');

  const r = db.prepare(`
    INSERT INTO scheduled_jobs (name, schedule, connection_id, database, sql, allow_write, enabled)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    String(job.name).trim(),
    String(job.schedule).trim(),
    job.connectionId ?? null,
    String(job.database || ''),
    String(job.sql),
    job.allowWrite ? 1 : 0,
    job.enabled === false ? 0 : 1,
  );
  return { id: Number(r.lastInsertRowid) };
}

export function updateJob(db, id, patch) {
  const existing = db.prepare('SELECT * FROM scheduled_jobs WHERE id = ?').get(id);
  if (!existing) throw new Error('That job no longer exists.');
  if (patch.schedule !== undefined) parseCron(patch.schedule);

  db.prepare(`
    UPDATE scheduled_jobs
       SET name = COALESCE(?, name),
           schedule = COALESCE(?, schedule),
           sql = COALESCE(?, sql),
           database = COALESCE(?, database),
           allow_write = COALESCE(?, allow_write),
           enabled = COALESCE(?, enabled)
     WHERE id = ?
  `).run(
    patch.name ?? null,
    patch.schedule ?? null,
    patch.sql ?? null,
    patch.database ?? null,
    patch.allowWrite === undefined ? null : (patch.allowWrite ? 1 : 0),
    patch.enabled === undefined ? null : (patch.enabled ? 1 : 0),
    id,
  );
  return { ok: true };
}

export function deleteJob(db, id) {
  db.prepare('DELETE FROM job_runs WHERE job_id = ?').run(id);
  const r = db.prepare('DELETE FROM scheduled_jobs WHERE id = ?').run(id);
  return { deleted: r.changes > 0 };
}

export function listRuns(db, jobId, limit = 25) {
  return db.prepare('SELECT * FROM job_runs WHERE job_id = ? ORDER BY id DESC LIMIT ?')
    .all(jobId, Math.max(1, Math.min(200, limit)));
}

/**
 * Run one job now.
 *
 * `deps` supplies the connection lookup and query runner, so this is testable
 * without a database and without the server.
 */
export async function runJob(db, job, deps) {
  const started = Date.now();
  const runId = db.prepare('INSERT INTO job_runs (job_id, status) VALUES (?, ?)')
    .run(job.id, 'running').lastInsertRowid;

  const finish = (status, extra = {}) => {
    db.prepare(`
      UPDATE job_runs
         SET status = ?, finished_at = datetime('now'), ms = ?, row_count = ?, error = ?
       WHERE id = ?
    `).run(status, Date.now() - started, extra.rowCount ?? null, extra.error ?? null, runId);
    db.prepare("UPDATE scheduled_jobs SET last_run_at = datetime('now'), last_status = ? WHERE id = ?")
      .run(status, job.id);
    return { ok: status === 'ok', status, ...extra };
  };

  try {
    const conn = await deps.getConnection(job.connection_id ?? job.connectionId);
    if (!conn) return finish('error', { error: 'The job\'s connection no longer exists.' });

    const res = await deps.executeQuery(
      { ...conn, database: job.database || conn.database },
      job.sql,
      { readOnly: !(job.allow_write ?? job.allowWrite) },
    );
    if (!res.success) return finish('error', { error: res.error });
    return finish('ok', { rowCount: res.rows?.length ?? res.rowCount ?? 0 });
  } catch (err) {
    return finish('error', { error: err.message });
  }
}

/**
 * The ticker.
 *
 * Fires on the minute. Each tick re-reads the jobs, so editing a schedule takes
 * effect without a restart. A job already running is skipped rather than
 * queued — a nightly rollup that takes 90 minutes must not stack up 90 copies.
 */
export function startScheduler(db, deps, opts = {}) {
  const intervalMs = opts.intervalMs ?? 60_000;
  const running = new Set();
  let timer = null;
  let ticks = 0;

  const tick = async (now = new Date()) => {
    ticks++;
    const jobs = db.prepare('SELECT * FROM scheduled_jobs WHERE enabled = 1').all();
    for (const job of jobs) {
      if (running.has(job.id)) continue;
      let parsed;
      try { parsed = parseCron(job.schedule); } catch { continue; } // a bad schedule never fires
      if (!matches(parsed, now)) continue;

      running.add(job.id);
      // Deliberately not awaited: one slow job must not delay the others.
      Promise.resolve(runJob(db, job, deps))
        .catch(() => {})
        .finally(() => running.delete(job.id));
    }
  };

  timer = setInterval(() => { tick().catch(() => {}); }, intervalMs);
  // Do not hold the process open just for the scheduler.
  if (typeof timer.unref === 'function') timer.unref();

  return {
    stop() { if (timer) clearInterval(timer); timer = null; },
    tick,                       // exposed so tests can drive it deterministically
    get ticks() { return ticks; },
    get running() { return [...running]; },
  };
}
