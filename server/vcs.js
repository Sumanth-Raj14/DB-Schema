/**
 * vcs.js — version control for saved scripts and schema snapshots.
 *
 * Two independent things, because they answer different questions:
 *
 *  1. **Local history** — every save of a script keeps the previous text. This
 *     answers "what did this look like an hour ago", needs no setup, and is the
 *     one people actually reach for. DataGrip's Local History; DBeaver has the
 *     same idea per-script.
 *
 *  2. **Git** — commit those scripts into a real repository so they travel with
 *     the rest of a project's code and go through review. This shells out to
 *     the `git` binary rather than reimplementing it: git's own CLI is the only
 *     thing guaranteed to agree with the repo the user already has.
 *
 * Git operations are confined to one configured directory and only ever touch
 * files inside it. Nothing here runs a command the caller composes.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';

const run = promisify(execFile);

/** Where scripts are written for git. Overridable for tests. */
export function repoDir(root = process.cwd()) {
  return process.env.VCS_REPO_DIR ? resolve(process.env.VCS_REPO_DIR) : join(resolve(root), 'data', 'sql-repo');
}

/**
 * A filename is user-supplied, so it must not be able to escape the repo.
 * Rejects rather than sanitising: a silently-renamed file is worse than an
 * error, because the user then cannot find what they saved.
 */
export function safeRepoPath(dir, name) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('A script name is required.');
  if (isAbsolute(clean)) throw new Error('A script name cannot be an absolute path.');
  // The characters Windows forbids in a filename, plus the control range.
  // Written with explicit escapes: the literal control bytes are invisible in
  // an editor and read as an innocent "* -" range, which is how they got here.
  if (/[<>:"|?*]/.test(clean) || [...clean].some((ch) => ch.charCodeAt(0) < 32)) {
    throw new Error(`"${clean}" contains characters a filename cannot hold.`);
  }
  const full = resolve(dir, clean.endsWith('.sql') ? clean : `${clean}.sql`);
  const rel = relative(resolve(dir), full);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('That name would write outside the repository.');
  }
  return full;
}

/** Run one git command in the repo. Arguments are always an array — never a shell string. */
async function git(args, dir, opts = {}) {
  try {
    const { stdout, stderr } = await run('git', args, {
      cwd: dir,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      ...opts,
    });
    return { ok: true, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (err) {
    if (err.code === 'ENOENT') {
      // ENOENT is ambiguous: it means either the git binary is missing OR the
      // cwd does not exist. Reporting "git is not installed" for a directory
      // that has simply not been created yet sends people to fix the wrong
      // thing, so check which it actually is.
      if (!existsSync(dir)) {
        return { ok: false, error: `No repository directory yet at ${dir}. Initialise it first.`, code: 'NO_REPO_DIR' };
      }
      return { ok: false, error: 'git is not installed, or not on PATH for this process.', code: 'NO_GIT' };
    }
    // git writes useful detail to stderr and exits non-zero for ordinary
    // situations (nothing to commit, not a repo), so pass it through.
    return { ok: false, error: (err.stderr || err.stdout || err.message).trim() };
  }
}

export async function gitAvailable() {
  const r = await git(['--version'], process.cwd());
  return r.ok ? { available: true, version: r.stdout.trim() } : { available: false, error: r.error };
}

/**
 * Create the directory and `git init` it if it is not ALREADY ITS OWN repo.
 *
 * The distinction matters more than it looks. The script repo lives under the
 * app's data directory, which is usually inside the user's own project — and
 * `rev-parse --is-inside-work-tree` answers "yes" for a subdirectory of ANY
 * enclosing repository. Trusting that answer means every script commit lands in
 * the user's project history instead of a repo of ours. It did exactly that
 * once; hence the toplevel comparison rather than the cheaper check.
 */
export async function ensureRepo(dir = repoDir()) {
  mkdirSync(dir, { recursive: true });

  const top = await git(['rev-parse', '--show-toplevel'], dir);
  if (top.ok) {
    const found = resolve(top.stdout.trim());
    const want = resolve(dir);
    // Windows paths differ in case and separator; compare normalised.
    if (found.toLowerCase() === want.toLowerCase()) {
      return { ok: true, created: false, dir };
    }
    // Inside someone else's repository: make our own nested one rather than
    // writing into theirs.
  }

  const init = await git(['init'], dir);
  if (!init.ok) return { ok: false, error: init.error, dir };
  return { ok: true, created: true, dir, nestedIn: top.ok ? resolve(top.stdout.trim()) : null };
}

/** Porcelain status, parsed. */
export async function status(dir = repoDir()) {
  const r = await git(['status', '--porcelain=v1', '--branch'], dir);
  // Pass `code` through: the caller distinguishes "no repo yet" (a normal first
  // run) from a real failure, and cannot do that from the message alone.
  if (!r.ok) return { ok: false, error: r.error, code: r.code };

  const lines = r.stdout.split('\n').filter(Boolean);
  let branch = '';
  const files = [];
  for (const line of lines) {
    if (line.startsWith('##')) {
      branch = line.slice(2).trim().split('...')[0];
      continue;
    }
    files.push({ state: line.slice(0, 2).trim(), path: line.slice(3) });
  }
  return { ok: true, branch, files, clean: files.length === 0 };
}

/** Recent commits, newest first. */
export async function log(dir = repoDir(), limit = 30) {
  // A record separator no commit message will contain, so parsing cannot be
  // confused by a subject line with tabs or pipes in it.
  const SEP = '';
  const r = await git(
    ['log', `-${Math.max(1, Math.min(200, limit))}`, `--pretty=format:%H${SEP}%an${SEP}%ad${SEP}%s`, '--date=iso'],
    dir,
  );
  if (!r.ok) {
    // An empty repository has no HEAD; that is not an error worth showing.
    if (/does not have any commits|unknown revision/i.test(r.error)) return { ok: true, commits: [] };
    return { ok: false, error: r.error };
  }
  const commits = r.stdout.split('\n').filter(Boolean).map((line) => {
    const [hash, author, date, subject] = line.split(SEP);
    return { hash, short: hash.slice(0, 8), author, date, subject };
  });
  return { ok: true, commits };
}

/** Write a script into the repo and commit it. */
export async function commitScript({ name, sql, message, author, dir = repoDir() }) {
  const ready = await ensureRepo(dir);
  if (!ready.ok) return { ok: false, error: ready.error };

  const file = safeRepoPath(dir, name);
  writeFileSync(file, String(sql ?? ''), 'utf8');

  const rel = relative(dir, file);
  const add = await git(['add', '--', rel], dir);
  if (!add.ok) return { ok: false, error: add.error };

  const args = ['commit', '-m', message || `Update ${rel}`];
  // Identify the commit without touching the user's global git config.
  if (author?.name && author?.email) {
    args.unshift('-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`);
  }
  const done = await git(args, dir);
  if (!done.ok) {
    if (/nothing to commit|no changes added/i.test(done.error)) {
      return { ok: true, committed: false, reason: 'No change since the last commit.', file: rel };
    }
    return { ok: false, error: done.error };
  }
  const head = await git(['rev-parse', 'HEAD'], dir);
  return { ok: true, committed: true, file: rel, hash: head.ok ? head.stdout.trim() : null };
}

/** Diff of one file against HEAD, or the whole working tree. */
export async function diff(dir = repoDir(), file = null) {
  const args = ['diff', '--no-color'];
  if (file) args.push('--', relative(dir, safeRepoPath(dir, file)));
  const r = await git(args, dir);
  return r.ok ? { ok: true, diff: r.stdout } : { ok: false, error: r.error };
}

/** A file's content at a given commit. */
export async function showAt(dir, file, hash) {
  const rel = relative(dir, safeRepoPath(dir, file)).replace(/\\/g, '/');
  const r = await git(['show', `${hash}:${rel}`], dir);
  return r.ok ? { ok: true, content: r.stdout } : { ok: false, error: r.error };
}

/** Read a script back out of the repo working tree. */
export function readScript(name, dir = repoDir()) {
  const file = safeRepoPath(dir, name);
  if (!existsSync(file)) return null;
  // A link that arrived with a pull may point anywhere on this machine.
  const rel = relative(realpathSync(dir), realpathSync(file));
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('That script is a link to a file outside the repository.');
  return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
}

/**
 * Every script in the working tree, including ones this app never saved (pulled
 * from someone else). Names are what readScript and commitScript take: relative,
 * forward slashes, no ".sql". Links and dot-folders are left out.
 */
export function listScriptFiles(dir = repoDir()) {
  if (!existsSync(dir)) return [];
  const walk = (at) => readdirSync(at, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith('.')) return [];
    const full = join(at, e.name);
    if (e.isDirectory()) return walk(full);
    return e.isFile() && e.name.endsWith('.sql') ? [relative(dir, full).replace(/\\/g, '/').slice(0, -4)] : [];
  });
  return walk(dir).sort((a, b) => a.localeCompare(b));
}

// ─────────────────────────────────────────────────────────────────────────────
// Local history — independent of git, and the one that needs no setup.
// ─────────────────────────────────────────────────────────────────────────────

/** Create the history table. Called from db.js migrations. */
export function ensureHistoryTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS script_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      script_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      sql TEXT NOT NULL,
      saved_at TEXT DEFAULT (datetime('now'))
    )
  `);
  db.exec('CREATE INDEX IF NOT EXISTS idx_script_history_script ON script_history(script_id, id DESC)');
}

/**
 * Record a version — but only when the text actually changed.
 *
 * Saving is often reflexive (Ctrl+S after every thought), and a history where
 * 90% of entries are identical is a history nobody scrolls through.
 */
export function recordVersion(db, { scriptId, name, sql, keep = 50 }) {
  const last = db.prepare(
    'SELECT sql FROM script_history WHERE script_id = ? ORDER BY id DESC LIMIT 1',
  ).get(scriptId);
  if (last && last.sql === sql) return { recorded: false, reason: 'unchanged' };

  db.prepare('INSERT INTO script_history (script_id, name, sql) VALUES (?, ?, ?)')
    .run(scriptId, name, String(sql ?? ''));

  // Bounded: keep the most recent N per script.
  db.prepare(`
    DELETE FROM script_history
     WHERE script_id = ?
       AND id NOT IN (SELECT id FROM script_history WHERE script_id = ? ORDER BY id DESC LIMIT ?)
  `).run(scriptId, scriptId, keep);

  return { recorded: true };
}

export function listVersions(db, scriptId, limit = 50) {
  return db.prepare(`
    SELECT id, name, saved_at, length(sql) AS size
      FROM script_history
     WHERE script_id = ?
     ORDER BY id DESC
     LIMIT ?
  `).all(scriptId, limit);
}

export function getVersion(db, versionId) {
  return db.prepare('SELECT * FROM script_history WHERE id = ?').get(versionId) || null;
}

/**
 * A minimal line diff, so the UI can show what changed between two versions
 * without pulling in a diff library for a few dozen lines of SQL.
 * Longest-common-subsequence based, so it does not report a whole file changed
 * when one line was inserted at the top.
 */
export function lineDiff(a, b) {
  // An empty script has no lines. ''.split() would yield one phantom empty
  // line, so an empty side would show as "one line added".
  const lines = (v) => (String(v ?? '') === '' ? [] : String(v).split('\n'));
  const A = lines(a);
  const B = lines(b);
  const n = A.length;
  const m = B.length;

  const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = A[i] === B[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const out = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ type: 'same', text: A[i] }); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) { out.push({ type: 'removed', text: A[i] }); i++; }
    else { out.push({ type: 'added', text: B[j] }); j++; }
  }
  while (i < n) { out.push({ type: 'removed', text: A[i] }); i++; }
  while (j < m) { out.push({ type: 'added', text: B[j] }); j++; }
  return out;
}
