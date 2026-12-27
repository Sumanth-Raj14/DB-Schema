// The script debugger. Driven with a fake transaction layer so every path —
// including the ones that matter most, failure and abandonment — is exercised
// without a database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  startSession, step, run, setBreakpoint, addWatch, removeWatch,
  endSession, reapIdle, listSessions, getSession, _reset,
} from '../server/debugSession.js';

/** A transaction layer that records what it was asked to do. */
function fakeTxn(behaviour = {}) {
  const calls = [];
  return {
    calls,
    openTxnSession: async () => ({ success: true, sessionId: 'txn-1' }),
    txnExec: async (_id, sql) => {
      calls.push(sql);
      if (behaviour.failOn && behaviour.failOn.test(sql)) {
        return { success: false, error: 'relation "nope" does not exist' };
      }
      if (/^\s*select\s+count/i.test(sql)) return { success: true, rows: [{ n: behaviour.count ?? 7 }] };
      if (/^\s*select/i.test(sql)) return { success: true, rows: [{ a: 1 }, { a: 2 }], fields: ['a'] };
      return { success: true, affected: 1, notices: behaviour.notices || [] };
    },
    txnEnd: async (_id, action) => { calls.push(`__end:${action}`); return { success: true }; },
  };
}

const SCRIPT = `
  UPDATE stock SET qty = qty - 1 WHERE sku = 'A';
  INSERT INTO audit (what) VALUES ('decrement');
  SELECT count(*) FROM stock;
`;

test('a session parses the script into statements without running any', async () => {
  _reset();
  const deps = fakeTxn();
  const s = await startSession({}, SCRIPT, deps);
  assert.equal(s.total, 3);
  assert.equal(s.cursor, 0);
  assert.equal(s.state, 'ready');
  assert.equal(deps.calls.length, 0, 'starting a session must not execute anything');
  await endSession(s.id);
});

test('statements carry their line numbers', async () => {
  _reset();
  const s = await startSession({}, SCRIPT, fakeTxn());
  assert.deepEqual(s.statements.map((x) => x.line), [2, 3, 4]);
  await endSession(s.id);
});

test('an empty script is refused rather than opening a transaction', async () => {
  _reset();
  const deps = fakeTxn();
  await assert.rejects(() => startSession({}, '   \n-- just a comment\n', deps), /nothing to step through/);
  assert.equal(deps.calls.length, 0);
});

test('a comment between statements is not a step', async () => {
  // Stepping through a bare comment would be nonsense, and it would also make
  // the step count disagree with what the user sees.
  _reset();
  const s = await startSession({}, 'SELECT 1;\n-- a note\nSELECT 2;', fakeTxn());
  assert.equal(s.total, 2);
  assert.deepEqual(s.statements.map((x) => x.index), [0, 1], 'indexes must stay contiguous');
  await endSession(s.id);
});

test('step runs exactly one statement', async () => {
  _reset();
  const deps = fakeTxn();
  const s = await startSession({}, SCRIPT, deps);
  const r = await step(s.id);
  assert.equal(r.lastStep.index, 0);
  assert.equal(r.lastStep.success, true);
  assert.equal(r.cursor, 1);
  assert.equal(deps.calls.length, 1);
  assert.match(deps.calls[0], /UPDATE stock/);
  await endSession(s.id);
});

test('stepping to the end reports done', async () => {
  _reset();
  const s = await startSession({}, SCRIPT, fakeTxn());
  await step(s.id);
  await step(s.id);
  const last = await step(s.id);
  assert.equal(last.done, true);
  assert.equal(last.state, 'finished');
  const past = await step(s.id);
  assert.equal(past.done, true, 'stepping past the end is not an error');
  await endSession(s.id);
});

test('a failing statement stops the run and does not advance', async () => {
  // Continuing past a failure would run the rest against a half-applied state.
  _reset();
  const deps = fakeTxn({ failOn: /INSERT INTO audit/ });
  const s = await startSession({}, SCRIPT, deps);
  await step(s.id);
  const r = await step(s.id);
  assert.equal(r.failed, true);
  assert.equal(r.lastStep.success, false);
  assert.match(r.lastStep.error, /does not exist/);
  assert.equal(r.cursor, 1, 'the cursor must not move past a failed statement');

  const after = await step(s.id);
  assert.equal(after.failed, true, 'it should keep failing on the same statement, not skip it');
  await endSession(s.id);
});

test('run() executes to the end when nothing stops it', async () => {
  _reset();
  const deps = fakeTxn();
  const s = await startSession({}, SCRIPT, deps);
  const r = await run(s.id);
  assert.equal(r.stoppedBecause, 'end');
  assert.equal(r.cursor, 3);
  assert.equal(deps.calls.filter((c) => !c.startsWith('__')).length, 3);
  await endSession(s.id);
});

test('run() stops BEFORE the statement with the breakpoint', async () => {
  // Stopping after it would be useless: the state you wanted to inspect has
  // already changed.
  _reset();
  const deps = fakeTxn();
  const s = await startSession({}, SCRIPT, deps, { breakpoints: [2] });
  const r = await run(s.id);
  assert.equal(r.stoppedBecause, 'breakpoint');
  assert.equal(r.cursor, 2, 'it should be poised to run statement 2, not past it');
  assert.ok(!deps.calls.some((c) => /count\(\*\)/.test(c)), 'the breakpointed statement must not have run');
  await endSession(s.id);
});

test('run() stops at a failure', async () => {
  _reset();
  const s = await startSession({}, SCRIPT, fakeTxn({ failOn: /INSERT/ }));
  const r = await run(s.id);
  assert.equal(r.stoppedBecause, 'error');
  await endSession(s.id);
});

test('breakpoints can be toggled', async () => {
  _reset();
  const s = await startSession({}, SCRIPT, fakeTxn());
  let v = setBreakpoint(s.id, 1, true);
  assert.equal(v.statements[1].breakpoint, true);
  v = setBreakpoint(s.id, 1, false);
  assert.equal(v.statements[1].breakpoint, false);
  await endSession(s.id);
});

test('a watch is re-evaluated after every step', async () => {
  _reset();
  const deps = fakeTxn({ count: 41 });
  const s = await startSession({}, SCRIPT, deps);
  addWatch(s.id, 'SELECT count(*) FROM stock');
  const r = await step(s.id);
  assert.equal(r.watches[0].value, 41, 'a single scalar should read as a scalar');
  assert.equal(r.watches[0].error, null);
  await endSession(s.id);
});

test('a non-SELECT watch is refused', async () => {
  // A watch that writes would make the debugger the cause of the bug.
  _reset();
  const s = await startSession({}, SCRIPT, fakeTxn());
  for (const bad of ['DELETE FROM stock', 'UPDATE x SET y=1', 'DROP TABLE t']) {
    const r = addWatch(s.id, bad);
    assert.equal(r.success, false, `${bad} should be refused`);
    assert.match(r.error, /has to be a SELECT/);
  }
  assert.equal(addWatch(s.id, '  ').success, false);
  await endSession(s.id);
});

test('a failing watch reports its error without stopping the session', async () => {
  _reset();
  const s = await startSession({}, SCRIPT, fakeTxn({ failOn: /FROM nope/ }));
  addWatch(s.id, 'SELECT 1 FROM nope');
  const r = await step(s.id);
  assert.equal(r.lastStep.success, true, 'the step itself should still have worked');
  assert.match(r.watches[0].error, /does not exist/);
  await endSession(s.id);
});

test('watches can be removed', async () => {
  _reset();
  const s = await startSession({}, SCRIPT, fakeTxn());
  addWatch(s.id, 'SELECT count(*) FROM stock');
  const v = removeWatch(s.id, 1);
  assert.equal(v.watches.length, 0);
  await endSession(s.id);
});

test('ending rolls back by DEFAULT', async () => {
  // "Let me see what this does" must not be destructive.
  _reset();
  const deps = fakeTxn();
  const s = await startSession({}, SCRIPT, deps);
  await step(s.id);
  const r = await endSession(s.id);
  assert.equal(r.action, 'rolled back');
  assert.ok(deps.calls.includes('__end:rollback'));
  assert.ok(!deps.calls.includes('__end:commit'));
});

test('committing is possible but must be asked for', async () => {
  _reset();
  const deps = fakeTxn();
  const s = await startSession({}, SCRIPT, deps);
  await run(s.id);
  const r = await endSession(s.id, 'commit');
  assert.equal(r.action, 'committed');
  assert.equal(r.statementsRun, 3);
  assert.ok(deps.calls.includes('__end:commit'));
});

test('anything other than "commit" rolls back', async () => {
  _reset();
  const deps = fakeTxn();
  const s = await startSession({}, SCRIPT, deps);
  await endSession(s.id, 'COMMIT_MAYBE');
  assert.ok(deps.calls.includes('__end:rollback'), 'only an exact "commit" should commit');
});

test('a session cannot be used after it ends', async () => {
  _reset();
  const s = await startSession({}, SCRIPT, fakeTxn());
  await endSession(s.id);
  assert.equal((await step(s.id)).success, false);
  assert.equal(getSession(s.id), null);
  assert.equal((await endSession(s.id)).success, false);
});

test('an abandoned session is rolled back and forgotten', async () => {
  // An open transaction holds locks and blocks vacuum, and nobody remembers to
  // close a tab.
  _reset();
  const deps = fakeTxn();
  const s = await startSession({}, SCRIPT, deps);
  await step(s.id);

  assert.deepEqual(await reapIdle(Date.now(), 60_000), [], 'a fresh session must not be reaped');
  const reaped = await reapIdle(Date.now() + 10 * 60 * 1000, 5 * 60 * 1000);
  assert.deepEqual(reaped, [s.id]);
  assert.ok(deps.calls.includes('__end:rollback'), 'the transaction must be released, not leaked');
  assert.equal(getSession(s.id), null);
});

test('listSessions reports what is open', async () => {
  _reset();
  const a = await startSession({}, SCRIPT, fakeTxn());
  const b = await startSession({}, SCRIPT, fakeTxn());
  const list = listSessions();
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((x) => x.total), [3, 3]);
  await endSession(a.id);
  await endSession(b.id);
  assert.equal(listSessions().length, 0);
});

test('a long statement is previewed, not returned whole', async () => {
  _reset();
  const long = `SELECT '${'x'.repeat(500)}';`;
  const s = await startSession({}, long, fakeTxn());
  assert.ok(s.statements[0].preview.length < 200, 'the preview should be short');
  assert.ok(s.statements[0].preview.endsWith('…'));
  await endSession(s.id);
});

test('server notices are captured per step', async () => {
  // RAISE NOTICE / PRINT output is how procedure internals actually get
  // debugged, so it must not be discarded.
  _reset();
  const s = await startSession({}, SCRIPT, fakeTxn({ notices: ['NOTICE: qty is now 4'] }));
  const r = await step(s.id);
  assert.deepEqual(r.lastStep.notices, ['NOTICE: qty is now 4']);
  await endSession(s.id);
});

test('a failed transaction open is reported, not swallowed', async () => {
  _reset();
  const deps = { ...fakeTxn(), openTxnSession: async () => ({ success: false, error: 'too many clients' }) };
  await assert.rejects(() => startSession({}, SCRIPT, deps), /too many clients/);
});
