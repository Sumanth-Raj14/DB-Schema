// The blocking chain.
//
// A flat lock list cannot answer the only question that matters in an incident:
// which single session should I kill. Blocking is transitive, a session can be
// blocked by several others at once, and the graph can contain a cycle — so the
// tests here are about the graph, not about the SQL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  blockingSql, supportsLockChain, parseBlockers, analyseLocks,
  descendants, chainFor, findCycles, summarise,
} from '../server/lockChain.js';

/** Shorthand: a session row. */
const s = (pid, blockedBy = [], extra = {}) => ({ pid, blocked_by: blockedBy, ...extra });

/* ── the blocked_by column, spelled six ways ───────────────────────────── */

test('a real array is taken as is', () => {
  assert.deepEqual(parseBlockers([1, 2]), [1, 2]);
  assert.deepEqual(parseBlockers([]), []);
});

test('a Postgres array that arrived as text is parsed', () => {
  // Some drivers hand int[] back as the literal "{123,456}".
  assert.deepEqual(parseBlockers('{123,456}'), [123, 456]);
  assert.deepEqual(parseBlockers('{}'), []);
});

test('a single id, however it is typed, becomes a one-element list', () => {
  assert.deepEqual(parseBlockers(42), [42]);
  assert.deepEqual(parseBlockers('42'), [42]);
});

test('the not-blocked cases all come back empty', () => {
  // SQL Server uses 0 for "not blocked", the others NULL. A 0 treated as a pid
  // invents a phantom blocker that can never be killed.
  for (const v of [null, undefined, '', 0, '0', '{}']) {
    assert.deepEqual(parseBlockers(v), [], String(v));
  }
});

/* ── the simple chain ──────────────────────────────────────────────────── */

test('nothing blocked is reported as nothing blocked', () => {
  const a = analyseLocks([s(1), s(2)]);
  assert.equal(a.anyBlocking, false);
  assert.deepEqual(a.roots, []);
  assert.equal(summarise(a), 'Nothing is blocked.');
});

test('the root of a chain is the session to kill, not the nearest blocker', () => {
  // C waits on B, B waits on A. Killing C or B frees nobody; only A does.
  const a = analyseLocks([s(1), s(2, [1]), s(3, [2])]);
  assert.deepEqual(a.roots.map((r) => r.pid), [1]);
  assert.equal(a.roots[0].waitingBehind, 2, 'two sessions are stuck behind it');
  assert.deepEqual(a.blocked.map((b) => b.pid).sort(), [2, 3]);
});

test('the full chain from a blocked session up to the root is walkable', () => {
  const a = analyseLocks([s(1), s(2, [1]), s(3, [2])]);
  const byPid = new Map(a.sessions.map((x) => [x.pid, x]));
  assert.deepEqual(chainFor(byPid, 3), { path: [3, 2, 1], cyclic: false });
});

test('a blocker that never appears as a row of its own is still in the graph', () => {
  // An idle-in-transaction session holding a lock is not waiting for anything,
  // so a waits-only view omits it — and the chain would stop one short of the
  // session that actually needs killing.
  const a = analyseLocks([s(2, [99])]);
  const root = a.roots.find((r) => r.pid === 99);
  assert.ok(root, 'the unseen blocker was inferred');
  assert.equal(root.inferred, true);
  assert.equal(root.waitingBehind, 1);
});

test('several roots are ranked by how many sessions they hold up', () => {
  // 1 blocks two sessions, 10 blocks one. The bigger problem comes first.
  const a = analyseLocks([s(1), s(2, [1]), s(3, [1]), s(10), s(11, [10])]);
  assert.deepEqual(a.roots.map((r) => r.pid), [1, 10]);
  assert.equal(a.roots[0].waitingBehind, 2);
  assert.equal(a.roots[1].waitingBehind, 1);
});

test('a tie is broken by the longer-running transaction', () => {
  const a = analyseLocks([
    s(1, [], { txn_seconds: 5 }), s(2, [1]),
    s(10, [], { txn_seconds: 500 }), s(11, [10]),
  ]);
  assert.deepEqual(a.roots.map((r) => r.pid), [10, 1]);
});

/* ── the awkward shapes ────────────────────────────────────────────────── */

test('a session blocked by two others is a graph, not a pair', () => {
  const a = analyseLocks([s(1), s(2), s(3, [1, 2])]);
  assert.deepEqual(a.roots.map((r) => r.pid).sort(), [1, 2]);
  assert.deepEqual(a.sessions.find((x) => x.pid === 3).blockedBy, [1, 2]);
});

test('duplicate rows for one session are merged, not overwritten', () => {
  // Engines that report one row per lock wait list the same session repeatedly,
  // each time with a different blocker. Letting the last row win loses edges.
  const a = analyseLocks([s(3, [1]), s(3, [2]), s(1), s(2)]);
  const three = a.sessions.find((x) => x.pid === 3);
  assert.deepEqual(three.blockedBy.sort(), [1, 2]);
  assert.equal(a.sessions.filter((x) => x.pid === 3).length, 1);
});

test('a deadlock cycle is reported as a cycle, not as a root', () => {
  // 1 waits on 2, 2 waits on 1. Nominating either as "the culprit" would be
  // wrong: this is a different problem with a different remedy.
  const a = analyseLocks([s(1, [2]), s(2, [1])]);
  assert.equal(a.deadlocks.length, 1);
  assert.deepEqual([...a.deadlocks[0]].sort(), [1, 2]);
  assert.deepEqual(a.roots, [], 'nothing in a cycle is offered as a root');
  assert.match(summarise(a), /deadlock cycle/);
});

test('a cycle is reported once, not once per participant', () => {
  const sessions = new Map([
    [1, { pid: 1, blockedBy: [2] }],
    [2, { pid: 2, blockedBy: [3] }],
    [3, { pid: 3, blockedBy: [1] }],
  ]);
  assert.equal(findCycles(sessions).length, 1);
});

test('a cycle does not hang the traversal', () => {
  // Every walk here is bounded by a seen-set; without one this never returns.
  const a = analyseLocks([s(1, [2]), s(2, [3]), s(3, [1])]);
  const byPid = new Map(a.sessions.map((x) => [x.pid, x]));
  assert.equal(chainFor(byPid, 1).cyclic, true);
  assert.equal(descendants(byPid, 1).length, 2, 'each other session counted once');
});

test('a session blocked by itself does not loop forever', () => {
  // Should not happen, but a self-edge from a malformed view must not hang.
  const a = analyseLocks([s(1, [1])]);
  assert.equal(a.deadlocks.length, 1);
  const byPid = new Map(a.sessions.map((x) => [x.pid, x]));
  assert.equal(chainFor(byPid, 1).cyclic, true);
});

test('a chain and a separate cycle coexist without confusing each other', () => {
  const a = analyseLocks([s(1), s(2, [1]), s(10, [11]), s(11, [10])]);
  assert.deepEqual(a.roots.map((r) => r.pid), [1]);
  assert.equal(a.deadlocks.length, 1);
});

test('a row with an unusable pid is skipped rather than poisoning the graph', () => {
  // Number(null) and Number('') are both 0 and pass a finite check, so these
  // used to become a phantom "session 0" that inflated every blocker's count.
  for (const junk of [null, undefined, '', 'abc', 0]) {
    const a = analyseLocks([{ pid: junk, blocked_by: [1] }, s(1), s(2, [1])]);
    assert.deepEqual(a.roots.map((r) => r.pid), [1], String(junk));
    assert.equal(a.roots[0].waitingBehind, 1, `${junk} invented a session`);
  }
});

test('no rows at all is not an error', () => {
  assert.equal(analyseLocks([]).anyBlocking, false);
  assert.equal(analyseLocks(null).anyBlocking, false);
});

/* ── the summary and the per-engine SQL ────────────────────────────────── */

test('the summary names the size of the problem', () => {
  const a = analyseLocks([s(1), s(2, [1]), s(3, [2])]);
  assert.match(summarise(a), /2 sessions blocked/);
  assert.match(summarise(a), /1 root blocker/);
  assert.match(summarise(a), /worst holds up 2/);
});

test('the engines that can report a chain are known', () => {
  assert.equal(supportsLockChain('postgres'), true);
  assert.equal(supportsLockChain('mysql'), true);
  assert.equal(supportsLockChain('mssql'), true);
  assert.equal(supportsLockChain('oracle'), true);
  assert.equal(supportsLockChain('sqlite'), false, 'one writer at a time — no chain to report');
  assert.equal(supportsLockChain('mongodb'), false);
  assert.equal(blockingSql('sqlite'), null);
});

test('every engine query selects the same column names', () => {
  // One renderer serves all four, so a missing alias shows as a blank column.
  for (const kind of ['postgres', 'mysql', 'mssql', 'oracle']) {
    const sql = blockingSql(kind);
    for (const col of ['pid', 'blocked_by', 'state', 'query']) {
      assert.match(sql, new RegExp(col.replace('_', '_'), 'i'), `${kind} is missing ${col}`);
    }
  }
});

test('Postgres uses pg_blocking_pids rather than deriving it from pg_locks', () => {
  // Working the chain out from pg_locks by hand misses lock types and gets
  // tuple locks wrong; the built-in is the only reliable source.
  assert.match(blockingSql('postgres'), /pg_blocking_pids/);
  // And it excludes this very session, which is always "active" and would show
  // up as a phantom.
  assert.match(blockingSql('postgres'), /pg_backend_pid\(\)/);
});
