import { Router } from 'express';
import { getDb } from '../db.js';
import {
  gitAvailable, ensureRepo, status, log, commitScript, diff, showAt, repoDir,
  listVersions, getVersion, lineDiff, listScriptFiles, readScript,
} from '../vcs.js';

// Version control. Two independent things: local history (every save keeps the
// previous text, no setup) and git (commit scripts into a real repository so
// they travel with the project and go through review).
const router = Router();

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
};

/* ── local history ─────────────────────────────────────────────────────────── */

router.get('/history/:scriptId', (req, res) => {
  const id = num(req.params.scriptId);
  if (!id) return res.status(400).json({ success: false, error: 'A script id is required.' });
  try {
    res.json({ success: true, versions: listVersions(getDb(), id) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/version/:id', (req, res) => {
  const id = num(req.params.id);
  if (!id) return res.status(400).json({ success: false, error: 'A version id is required.' });
  const v = getVersion(getDb(), id);
  if (!v) return res.status(404).json({ success: false, error: 'That version no longer exists.' });
  res.json({ success: true, version: v });
});

/** Diff two versions, or one version against text supplied by the client. */
router.post('/diff', (req, res) => {
  const { fromVersionId, toVersionId, toSql, fromSql } = req.body || {};
  const db = getDb();
  // The left side is a saved version, or plain text — e.g. a script's content at
  // a git commit, compared with what is in the editor now.
  const from = typeof fromSql === 'string'
    ? { sql: fromSql }
    : (num(fromVersionId) ? getVersion(db, num(fromVersionId)) : null);
  if (!from) return res.status(404).json({ success: false, error: 'The earlier version no longer exists.' });

  let right = typeof toSql === 'string' ? toSql : null;
  if (right === null) {
    const to = num(toVersionId) ? getVersion(db, num(toVersionId)) : null;
    if (!to) return res.status(400).json({ success: false, error: 'Provide toVersionId or toSql.' });
    right = to.sql;
  }
  res.json({ success: true, diff: lineDiff(from.sql, right) });
});

/* ── git ───────────────────────────────────────────────────────────────────── */

router.get('/git/status', async (_req, res) => {
  const avail = await gitAvailable();
  if (!avail.available) {
    // Not an error: git is optional, and the UI needs to say so rather than
    // show a failure for a feature the user never asked for.
    return res.json({ success: true, available: false, reason: avail.error, dir: repoDir() });
  }
  const st = await status();
  // A repository that has not been created yet is a normal first-run state, not
  // a failure — the UI offers to initialise it.
  if (!st.ok && (st.code === 'NO_REPO_DIR' || /not a git repository/i.test(st.error || ''))) {
    return res.json({
      success: true, available: true, version: avail.version, dir: repoDir(),
      initialised: false, clean: true, files: [], branch: '',
    });
  }
  res.json({ success: true, available: true, version: avail.version, dir: repoDir(), initialised: true, ...st });
});

// Scripts present in the folder, whether or not this app put them there.
router.get('/git/files', (_req, res) => {
  try {
    res.json({ success: true, files: listScriptFiles(), dir: repoDir() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/git/file', (req, res) => {
  try {
    const content = readScript(req.query.name);
    if (content === null) return res.status(404).json({ success: false, error: 'That script is no longer in the git folder.' });
    res.json({ success: true, content });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/git/init', async (_req, res) => {
  const r = await ensureRepo();
  r.ok ? res.json({ success: true, ...r }) : res.status(500).json({ success: false, error: r.error });
});

router.get('/git/log', async (req, res) => {
  const r = await log(repoDir(), num(req.query.limit) || 30);
  r.ok ? res.json({ success: true, commits: r.commits }) : res.status(500).json({ success: false, error: r.error });
});

router.post('/git/commit', async (req, res) => {
  const { name, sql, message } = req.body || {};
  if (!name) return res.status(400).json({ success: false, error: 'A script name is required.' });
  try {
    const author = req.user?.username
      ? { name: req.user.username, email: req.user.email || `${req.user.username}@local` }
      : null;
    const r = await commitScript({ name, sql: sql ?? '', message, author });
    r.ok ? res.json({ success: true, ...r }) : res.status(500).json({ success: false, error: r.error });
  } catch (err) {
    // safeRepoPath throws for a name that would escape the repo.
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/git/diff', async (req, res) => {
  try {
    const r = await diff(repoDir(), req.query.file || null);
    r.ok ? res.json({ success: true, diff: r.diff }) : res.status(500).json({ success: false, error: r.error });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/git/show', async (req, res) => {
  const { file, hash } = req.query;
  if (!file || !hash) return res.status(400).json({ success: false, error: 'file and hash are required.' });
  try {
    const r = await showAt(repoDir(), file, hash);
    r.ok ? res.json({ success: true, content: r.content }) : res.status(404).json({ success: false, error: r.error });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

export default router;
