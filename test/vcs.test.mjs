// Version control for scripts: local history (no setup needed) and git.
// The git tests create a throwaway repo in a temp dir and never touch any
// repository the user has.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  safeRepoPath, ensureRepo, status, log, commitScript, diff, showAt, readScript,
  gitAvailable, ensureHistoryTable, recordVersion, listVersions, getVersion, lineDiff, listScriptFiles,
} from '../server/vcs.js';

// ── path safety ──────────────────────────────────────────────────────────────

test('safeRepoPath appends .sql and stays inside the repo', () => {
  const dir = join(tmpdir(), 'repo');
  assert.ok(safeRepoPath(dir, 'report').endsWith('report.sql'));
  assert.ok(safeRepoPath(dir, 'report.sql').endsWith('report.sql'));
});

test('safeRepoPath refuses to escape the repository', () => {
  const dir = join(tmpdir(), 'repo');
  // A traversal here would let a script name overwrite any file the process
  // can reach, which is the whole reason this function exists.
  assert.throws(() => safeRepoPath(dir, '../../etc/passwd'), /outside the repository|cannot hold/);
  assert.throws(() => safeRepoPath(dir, '/etc/passwd'), /absolute path|cannot hold/);
  assert.throws(() => safeRepoPath(dir, ''), /required/);
  assert.throws(() => safeRepoPath(dir, '   '), /required/);
});

test('safeRepoPath refuses characters a filename cannot hold', () => {
  const dir = join(tmpdir(), 'repo');
  for (const bad of ['a<b', 'a>b', 'a:b', 'a"b', 'a|b', 'a?b', 'a*b']) {
    assert.throws(() => safeRepoPath(dir, bad), /cannot hold/, `${bad} should be refused`);
  }
});

// ── local history ────────────────────────────────────────────────────────────

function memDb() {
  const db = new Database(':memory:');
  ensureHistoryTable(db);
  return db;
}

test('recordVersion stores a version and lists it', () => {
  const db = memDb();
  assert.equal(recordVersion(db, { scriptId: 1, name: 'a', sql: 'SELECT 1' }).recorded, true);
  const versions = listVersions(db, 1);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].name, 'a');
  assert.equal(versions[0].size, 'SELECT 1'.length);
  db.close();
});

test('an unchanged save records nothing', () => {
  // Saving is reflexive; a history that is 90% identical entries is useless.
  const db = memDb();
  recordVersion(db, { scriptId: 1, name: 'a', sql: 'SELECT 1' });
  const again = recordVersion(db, { scriptId: 1, name: 'a', sql: 'SELECT 1' });
  assert.equal(again.recorded, false);
  assert.equal(again.reason, 'unchanged');
  assert.equal(listVersions(db, 1).length, 1);
  db.close();
});

test('a changed save records a new version, newest first', () => {
  const db = memDb();
  recordVersion(db, { scriptId: 1, name: 'a', sql: 'v1' });
  recordVersion(db, { scriptId: 1, name: 'a', sql: 'v2' });
  const v = listVersions(db, 1);
  assert.equal(v.length, 2);
  assert.equal(getVersion(db, v[0].id).sql, 'v2', 'the newest must be first');
  db.close();
});

test('history is bounded per script', () => {
  const db = memDb();
  for (let i = 0; i < 20; i++) recordVersion(db, { scriptId: 1, name: 'a', sql: `v${i}`, keep: 5 });
  assert.equal(listVersions(db, 1).length, 5);
  assert.equal(getVersion(db, listVersions(db, 1)[0].id).sql, 'v19', 'the newest must survive');
  db.close();
});

test('history is per script, not global', () => {
  const db = memDb();
  recordVersion(db, { scriptId: 1, name: 'a', sql: 'x' });
  recordVersion(db, { scriptId: 2, name: 'b', sql: 'y' });
  assert.equal(listVersions(db, 1).length, 1);
  assert.equal(listVersions(db, 2).length, 1);
  db.close();
});

test('getVersion returns null for an unknown id rather than throwing', () => {
  const db = memDb();
  assert.equal(getVersion(db, 999), null);
  db.close();
});

// ── line diff ────────────────────────────────────────────────────────────────

test('lineDiff reports only the changed lines', () => {
  const d = lineDiff('a\nb\nc', 'a\nB\nc');
  assert.deepEqual(d.map((x) => x.type), ['same', 'removed', 'added', 'same']);
});

test('an inserted line does not report the whole file as changed', () => {
  // A naive line-by-line compare would mark every line after the insert.
  const d = lineDiff('a\nb\nc', 'NEW\na\nb\nc');
  assert.equal(d.filter((x) => x.type === 'added').length, 1);
  assert.equal(d.filter((x) => x.type === 'removed').length, 0);
  assert.equal(d.filter((x) => x.type === 'same').length, 3);
});

test('lineDiff treats an empty side as zero lines, not one blank one', () => {
  assert.deepEqual(lineDiff('', ''), []);
  assert.deepEqual(lineDiff('a\nb', '').map((x) => x.type), ['removed', 'removed']);
  assert.deepEqual(lineDiff('', 'a\nb').map((x) => x.type), ['added', 'added']);
});

// ── git ──────────────────────────────────────────────────────────────────────

test('git integration works against a throwaway repository', async (t) => {
  const avail = await gitAvailable();
  if (!avail.available) return t.skip(`git not available: ${avail.error}`);

  const dir = mkdtempSync(join(tmpdir(), 'vcsrepo-'));
  try {
    const init = await ensureRepo(dir);
    assert.equal(init.ok, true, init.error);
    assert.equal(init.created, true);

    const second = await ensureRepo(dir);
    assert.equal(second.created, false, 'a second call must not re-init');

    const author = { name: 'Test', email: 'test@example.invalid' };
    const c1 = await commitScript({ name: 'report', sql: 'SELECT 1;\n', message: 'first', author, dir });
    assert.equal(c1.ok, true, c1.error);
    assert.equal(c1.committed, true);
    assert.ok(existsSync(join(dir, 'report.sql')));

    // Committing identical content is a no-op, not an error.
    const c2 = await commitScript({ name: 'report', sql: 'SELECT 1;\n', message: 'again', author, dir });
    assert.equal(c2.ok, true);
    assert.equal(c2.committed, false);
    assert.match(c2.reason, /No change/);

    const c3 = await commitScript({ name: 'report', sql: 'SELECT 2;\n', message: 'second', author, dir });
    assert.equal(c3.committed, true);

    const st = await status(dir);
    assert.equal(st.ok, true);
    assert.equal(st.clean, true, 'everything committed, so the tree should be clean');
    assert.ok(st.branch, 'a branch name should be reported');

    const l = await log(dir);
    assert.equal(l.ok, true);
    assert.equal(l.commits.length, 2);
    assert.equal(l.commits[0].subject, 'second', 'newest first');
    assert.equal(l.commits[0].author, 'Test');
    assert.equal(l.commits[0].short.length, 8);

    // The old content is recoverable — the point of committing at all.
    const old = await showAt(dir, 'report', l.commits[1].hash);
    assert.equal(old.ok, true);
    assert.match(old.content, /SELECT 1/);

    assert.match(readScript('report', dir), /SELECT 2/);
    assert.equal(readScript('nope', dir), null);

    const d = await diff(dir);
    assert.equal(d.ok, true, 'a clean tree still diffs, just emptily');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a repo dir INSIDE another repo gets its own .git, not the parent history', async (t) => {
  // This is the bug that put a script commit into the user's own project
  // history: `rev-parse --is-inside-work-tree` says "yes" for any subdirectory
  // of any enclosing repo, so the code happily committed into it.
  const avail = await gitAvailable();
  if (!avail.available) return t.skip('git not available');

  const outer = mkdtempSync(join(tmpdir(), 'outerrepo-'));
  try {
    const init = await ensureRepo(outer);
    assert.equal(init.ok, true);

    const inner = join(outer, 'data', 'sql-repo');
    const innerInit = await ensureRepo(inner);
    assert.equal(innerInit.ok, true);
    assert.equal(innerInit.created, true, 'the nested dir must be initialised as its own repo');
    assert.ok(existsSync(join(inner, '.git')), 'the nested repo needs its own .git');

    const author = { name: 'T', email: 't@example.invalid' };
    await commitScript({ name: 'inner', sql: 'SELECT 1;', message: 'inner only', author, dir: inner });

    // The outer repository must be untouched.
    const outerLog = await log(outer);
    assert.equal(outerLog.ok, true);
    assert.equal(outerLog.commits.length, 0, 'the commit leaked into the parent repository');

    const innerLog = await log(inner);
    assert.equal(innerLog.commits.length, 1);
    assert.equal(innerLog.commits[0].subject, 'inner only');
  } finally {
    rmSync(outer, { recursive: true, force: true });
  }
});

test('log on an empty repository is empty, not an error', async (t) => {
  const avail = await gitAvailable();
  if (!avail.available) return t.skip('git not available');
  const dir = mkdtempSync(join(tmpdir(), 'vcsempty-'));
  try {
    await ensureRepo(dir);
    const l = await log(dir);
    assert.equal(l.ok, true, 'a repo with no commits is a normal state');
    assert.deepEqual(l.commits, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('git operations report a clear error outside a repository', async (t) => {
  const avail = await gitAvailable();
  if (!avail.available) return t.skip('git not available');
  const dir = mkdtempSync(join(tmpdir(), 'notarepo-'));
  try {
    const st = await status(dir);
    assert.equal(st.ok, false);
    assert.match(st.error, /not a git repository/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── files put there by someone else ──────────────────────────────────────────

test('a script this app never saved is listed and can be read over the routes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vcs-pulled-'));
  const dir = join(root, 'repo');
  const outside = join(root, 'outside');
  for (const d of [join(dir, 'team'), join(dir, '.git'), outside]) mkdirSync(d, { recursive: true });
  writeFileSync(join(dir, 'pulled.sql'), '\uFEFFSELECT 1;');
  writeFileSync(join(dir, 'team', 'monthly.sql'), 'SELECT 2;');
  writeFileSync(join(dir, 'notes.txt'), 'not a script');
  writeFileSync(join(dir, '.git', 'hook.sql'), 'internal');
  writeFileSync(join(outside, 'private.sql'), 'not yours');
  symlinkSync(outside, join(dir, 'away'), 'junction');

  const before = process.env.VCS_REPO_DIR;
  process.env.VCS_REPO_DIR = dir;
  const { default: express } = await import('express');
  const { default: router } = await import('../server/routes/vcs.js');
  const server = express().use('/api/vcs', router).listen(0, '127.0.0.1');
  try {
    await new Promise((ok) => server.once('listening', ok));
    const get = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}/api/vcs${path}`)).json();

    assert.deepEqual((await get('/git/files')).files, ['pulled', 'team/monthly']);
    assert.equal((await get('/git/file?name=pulled')).content, 'SELECT 1;');
    assert.equal((await get(`/git/file?name=${encodeURIComponent('team/monthly')}`)).content, 'SELECT 2;');
    assert.equal((await get('/git/file?name=gone')).success, false);
    const linked = await get(`/git/file?name=${encodeURIComponent('away/private')}`);
    assert.equal(linked.success, false);
    assert.equal(linked.content, undefined);
    assert.deepEqual(listScriptFiles(join(root, 'nowhere')), []);
  } finally {
    server.close();
    if (before === undefined) delete process.env.VCS_REPO_DIR; else process.env.VCS_REPO_DIR = before;
    rmSync(root, { recursive: true, force: true });
  }
});

