import { Router } from 'express';
import { getDb } from '../db.js';
import { decryptConnSecrets } from '../crypto.js';
import { executeQuery } from '../drivers.js';
import { listJobs, createJob, updateJob, deleteJob, listRuns, runJob } from '../scheduler.js';
import { describeCron, isValidCron, nextRun } from '../cron.js';

// Scheduled jobs: run saved SQL on a cron schedule and keep the outcome, so a
// failure at 3am is still visible at 9am.
const router = Router();

const id = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** The connection lookup the runner needs, decrypted like the HTTP routes do. */
const deps = {
  getConnection: async (connId) => {
    const row = getDb().prepare('SELECT * FROM connections WHERE id = ?').get(connId);
    if (!row) return null;
    decryptConnSecrets(row);
    return row;
  },
  executeQuery,
};

router.get('/', (_req, res) => {
  try {
    res.json({
      success: true,
      jobs: listJobs(getDb()).map((j) => ({ ...j, description: describeCron(j.schedule) })),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/', (req, res) => {
  try {
    res.json({ success: true, ...createJob(getDb(), req.body || {}) });
  } catch (err) {
    // A bad schedule is user error with a readable reason, not a server fault.
    res.status(400).json({ success: false, error: err.message });
  }
});

router.put('/:id', (req, res) => {
  const jobId = id(req.params.id);
  if (!jobId) return res.status(400).json({ success: false, error: 'A job id is required.' });
  try {
    res.json({ success: true, ...updateJob(getDb(), jobId, req.body || {}) });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.delete('/:id', (req, res) => {
  const jobId = id(req.params.id);
  if (!jobId) return res.status(400).json({ success: false, error: 'A job id is required.' });
  res.json({ success: true, ...deleteJob(getDb(), jobId) });
});

router.get('/:id/runs', (req, res) => {
  const jobId = id(req.params.id);
  if (!jobId) return res.status(400).json({ success: false, error: 'A job id is required.' });
  res.json({ success: true, runs: listRuns(getDb(), jobId, Number(req.query.limit) || 25) });
});

/** Run a job now, without waiting for its schedule. */
router.post('/:id/run', async (req, res) => {
  const jobId = id(req.params.id);
  if (!jobId) return res.status(400).json({ success: false, error: 'A job id is required.' });
  const job = getDb().prepare('SELECT * FROM scheduled_jobs WHERE id = ?').get(jobId);
  if (!job) return res.status(404).json({ success: false, error: 'That job no longer exists.' });
  const r = await runJob(getDb(), job, deps);
  res.json({ success: true, ...r });
});

/** Explain a schedule before it is saved. */
router.post('/explain', (req, res) => {
  const schedule = String(req.body?.schedule || '');
  if (!isValidCron(schedule)) {
    return res.json({ success: true, valid: false, description: describeCron(schedule) });
  }
  const next = nextRun(schedule);
  res.json({
    success: true,
    valid: true,
    description: describeCron(schedule),
    nextRun: next ? next.toISOString() : null,
  });
});

export { deps as jobDeps };
export default router;
