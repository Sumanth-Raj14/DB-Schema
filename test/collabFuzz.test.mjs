// Convergence fuzzing.
//
// A CRDT has exactly one contract: every replica that has seen the same set of
// operations shows the same text, whatever order they arrived in. Hand-written
// cases found two real bugs here (a subtree-skipping error, then an ordering
// dependence when a parent arrived late). Neither was obvious. Randomised
// interleavings are the only way to be reasonably sure there is no third.
//
// The seed is fixed so a failure is reproducible — a fuzz test that cannot be
// re-run on the same input is not much use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDoc } from '../server/collab.js';

/** mulberry32: small, deterministic, good enough to shuffle with. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const shuffled = (arr, rand) => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/**
 * Run one scenario: `peers` replicas each make random local edits from a shared
 * starting point, then every operation is delivered to everyone in a random
 * order. Returns the resulting texts.
 */
function scenario(seed, peerCount, editsEach) {
  const rand = rng(seed);

  // A shared starting document, so the peers have common history.
  const origin = createDoc('origin', 'SELECT * FROM t');
  const seedOps = origin.ops();

  const sites = Array.from({ length: peerCount }, (_, i) => String.fromCharCode(65 + i));
  const docs = sites.map((s) => {
    const d = createDoc(s);
    for (const op of seedOps) d.apply(op);
    return d;
  });

  // Each peer edits locally, seeing none of the others' work yet.
  const opsBySite = docs.map((d) => {
    const produced = [];
    for (let i = 0; i < editsEach; i++) {
      const len = d.text().length;
      const roll = rand();
      if (roll < 0.55 || len === 0) {
        const at = Math.floor(rand() * (len + 1));
        produced.push(d.insert(at, LETTERS[Math.floor(rand() * LETTERS.length)]));
      } else {
        const at = Math.floor(rand() * len);
        const op = d.delete(at);
        if (op) produced.push(op);
      }
    }
    return produced;
  });

  // Deliver everything to everyone, each peer in its own random order, with
  // some operations delivered twice to check idempotence under reordering.
  docs.forEach((d, i) => {
    const foreign = opsBySite.flatMap((ops, j) => (i === j ? [] : ops));
    const withDupes = [...foreign, ...shuffled(foreign, rand).slice(0, Math.ceil(foreign.length / 4))];
    for (const op of shuffled(withDupes, rand)) d.apply(op);
  });

  return docs.map((d) => d.text());
}

test('two peers converge across 60 random interleavings', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const texts = scenario(seed, 2, 6);
    assert.equal(new Set(texts).size, 1,
      `seed ${seed} diverged:\n  ${texts.join('\n  ')}`);
  }
});

test('three peers converge across 60 random interleavings', () => {
  for (let seed = 101; seed <= 160; seed++) {
    const texts = scenario(seed, 3, 5);
    assert.equal(new Set(texts).size, 1,
      `seed ${seed} diverged:\n  ${texts.join('\n  ')}`);
  }
});

test('five peers converge, including deletes of the same character', () => {
  for (let seed = 201; seed <= 240; seed++) {
    const texts = scenario(seed, 5, 4);
    assert.equal(new Set(texts).size, 1,
      `seed ${seed} diverged:\n  ${texts.join('\n  ')}`);
  }
});

test('heavier editing still converges', () => {
  for (let seed = 301; seed <= 315; seed++) {
    const texts = scenario(seed, 3, 25);
    assert.equal(new Set(texts).size, 1,
      `seed ${seed} diverged:\n  ${texts.join('\n  ')}`);
  }
});

test('a peer that receives ops in reverse matches one that receives them forwards', () => {
  const rand = rng(7);
  const a = createDoc('A', 'hello world');
  for (let i = 0; i < 20; i++) {
    const len = a.text().length;
    if (rand() < 0.6) a.insert(Math.floor(rand() * (len + 1)), LETTERS[Math.floor(rand() * 26)]);
    else a.delete(Math.floor(rand() * len));
  }

  // The COMPLETE history, including the initial text's inserts. Replaying only
  // the later edits would leave their parents undelivered, and those ops would
  // sit in the causal buffer for ever — correct behaviour, but not what this
  // test is about.
  const all = a.ops();

  const forwards = createDoc('F');
  for (const op of all) forwards.apply(op);

  const backwards = createDoc('B');
  for (const op of [...all].reverse()) backwards.apply(op);

  assert.equal(backwards.text(), forwards.text(),
    `order changed the result:\n  forwards:  ${forwards.text()}\n  backwards: ${backwards.text()}`);
  assert.equal(forwards.text(), a.text(), 'and both should match the origin');
});

test('an op whose ancestors never arrive is buffered, not applied at a guessed position', () => {
  // Causal delivery: a replica cannot place a character until it knows what it
  // follows. Guessing would make the text depend on arrival order — the exact
  // bug this buffer was added to fix. So an orphaned op contributes nothing
  // until its history shows up, and then contributes correctly.
  const a = createDoc('A', 'base');
  const later = a.insert(4, '!');

  const partial = createDoc('P');
  assert.equal(partial.apply(later), true, 'the op is accepted…');
  assert.equal(partial.text(), '', '…but not shown, because its parent is unknown');

  for (const op of a.ops()) partial.apply(op);
  assert.equal(partial.text(), a.text(), 'once the history arrives it converges');
});

test('every op delivered twice changes nothing', () => {
  const a = createDoc('A', 'abc');
  const ops = [a.insert(3, 'd'), a.insert(0, 'z'), a.delete(1)];
  const b = createDoc('B');
  for (const op of a.ops()) b.apply(op);
  const before = b.text();
  for (const op of [...ops, ...ops, ...a.ops()]) b.apply(op);
  assert.equal(b.text(), before, 'redelivery must be a no-op');
  assert.equal(b.text(), a.text());
});

test('no peer ever loses a character that nobody deleted', () => {
  // Convergence alone is not enough: two replicas could agree on the WRONG
  // text. This checks the surviving characters are exactly the undeleted ones.
  const rand = rng(99);
  const a = createDoc('A');
  const inserted = [];
  for (let i = 0; i < 30; i++) {
    const ch = LETTERS[Math.floor(rand() * 26)];
    a.insert(Math.floor(rand() * (a.text().length + 1)), ch);
    inserted.push(ch);
  }
  const b = createDoc('B');
  for (const op of shuffled(a.ops(), rand)) b.apply(op);

  assert.equal(b.text().length, inserted.length, 'a character went missing');
  assert.deepEqual([...b.text()].sort(), [...inserted].sort(), 'the multiset of characters must match');
});
