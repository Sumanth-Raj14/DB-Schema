// Real-time collaboration. The CRDT has exactly one property that matters:
// every peer ends up with the same text no matter what order the operations
// arrived in. Everything else is presentation. So most of this file is
// convergence testing, including deliberately reordered and duplicated ops.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPresence, colourFor, createDoc, idLess, createRoom, createHub,
} from '../server/collab.js';

/* ── presence ──────────────────────────────────────────────────────────── */

test('peers join, update and leave', () => {
  const p = createPresence();
  p.join('a', { name: 'Ada', where: 'script:1', at: 100 });
  p.join('b', { name: 'Bob', where: 'script:2', at: 100 });
  assert.equal(p.size, 2);
  p.update('a', { cursor: { line: 3, col: 7 }, at: 200 });
  assert.deepEqual(p.list().find((x) => x.id === 'a').cursor, { line: 3, col: 7 });
  p.leave('b');
  assert.equal(p.size, 1);
});

test('updating an unknown peer returns null rather than resurrecting it', () => {
  const p = createPresence();
  assert.equal(p.update('ghost', { at: 1 }), null);
  assert.equal(p.size, 0);
});

test('othersAt finds only the peers looking at the same thing', () => {
  // This is the actual point of presence: knowing someone else has THIS script
  // open, not merely that they are online.
  const p = createPresence();
  p.join('a', { where: 'script:1', at: 0 });
  p.join('b', { where: 'script:1', at: 0 });
  p.join('c', { where: 'script:2', at: 0 });
  assert.deepEqual(p.othersAt('a').map((x) => x.id), ['b']);
  assert.deepEqual(p.othersAt('c'), []);
});

test('a peer with no location has no others', () => {
  const p = createPresence();
  p.join('a', { at: 0 });
  assert.deepEqual(p.othersAt('a'), []);
  assert.deepEqual(p.othersAt('nobody'), []);
});

test('silent peers are reaped — a closed laptop never says goodbye', () => {
  const p = createPresence();
  p.join('fresh', { at: 100_000 });
  p.join('stale', { at: 0 });
  const gone = p.reap(100_000, 45_000);
  assert.deepEqual(gone, ['stale']);
  assert.equal(p.size, 1);
});

test('a colour is stable for an id, so a reconnect keeps the same marker', () => {
  const first = colourFor('user-42');
  assert.equal(colourFor('user-42'), first);
  assert.notEqual(colourFor('user-43'), undefined);
  assert.match(first, /^#[0-9a-f]{6}$/);
});

test('different ids mostly get different colours', () => {
  const seen = new Set(Array.from({ length: 8 }, (_, i) => colourFor(`peer-${i}`)));
  assert.ok(seen.size >= 4, `only ${seen.size} distinct colours across 8 peers`);
});

/* ── the CRDT ──────────────────────────────────────────────────────────── */

test('local editing produces the expected text', () => {
  const d = createDoc('A');
  for (const ch of 'SELECT') d.insert(d.text().length, ch);
  assert.equal(d.text(), 'SELECT');
  d.insert(0, ' ');
  assert.equal(d.text(), ' SELECT');
  d.delete(0);
  assert.equal(d.text(), 'SELECT');
});

test('an initial value is loaded', () => {
  assert.equal(createDoc('A', 'hello').text(), 'hello');
  assert.equal(createDoc('A').text(), '');
});

test('deleting an out-of-range index is a no-op, not a crash', () => {
  const d = createDoc('A', 'ab');
  assert.equal(d.delete(99), null);
  assert.equal(d.text(), 'ab');
});

test('two peers converge on concurrent inserts at the same position', () => {
  // The core CRDT property. Both insert at index 0 without seeing each other.
  const a = createDoc('A', 'X');
  const b = createDoc('B');
  for (const op of a.ops()) b.apply(op);
  assert.equal(b.text(), 'X');

  const opA = a.insert(0, 'a');
  const opB = b.insert(0, 'b');
  b.apply(opA);
  a.apply(opB);

  assert.equal(a.text(), b.text(), `diverged: ${a.text()} vs ${b.text()}`);
  assert.equal(a.text().length, 3);
});

test('convergence does not depend on arrival ORDER', () => {
  const build = (order) => {
    const d = createDoc('C');
    for (const op of order) d.apply(op);
    return d.text();
  };
  const a = createDoc('A');
  const ops = [a.insert(0, 'h'), a.insert(1, 'i'), a.insert(2, '!')];

  const forwards = build(ops);
  const backwards = build([...ops].reverse());
  const shuffled = build([ops[1], ops[2], ops[0]]);

  assert.equal(forwards, 'hi!');
  assert.equal(backwards, forwards, 'reversed arrival diverged');
  assert.equal(shuffled, forwards, 'shuffled arrival diverged');
});

test('applying the same op twice changes nothing', () => {
  // Networks redeliver. A CRDT that is not idempotent doubles characters.
  const a = createDoc('A');
  const op = a.insert(0, 'z');
  const b = createDoc('B');
  assert.equal(b.apply(op), true);
  assert.equal(b.apply(op), false, 'the second application should be recognised as a duplicate');
  assert.equal(b.text(), 'z');
});

test('a delete arriving BEFORE its insert still removes the character', () => {
  // Out-of-order delivery is normal, and this is the case that would otherwise
  // resurrect deleted text.
  const a = createDoc('A', 'ab');
  const del = a.delete(0);
  const inserts = a.ops().filter((o) => o.type === 'ins');

  const b = createDoc('B');
  b.apply(del);                       // the tombstone lands first
  for (const op of inserts) b.apply(op);
  assert.equal(b.text(), a.text(), `expected ${a.text()}, got ${b.text()}`);
});

test('an insert whose parent has not arrived yet is not lost', () => {
  const a = createDoc('A');
  const first = a.insert(0, 'x');
  const second = a.insert(1, 'y');   // "after" is first

  const b = createDoc('B');
  b.apply(second);                    // parent unknown
  b.apply(first);
  assert.equal(b.text().length, 2, 'both characters must survive');
  assert.ok(b.text().includes('x') && b.text().includes('y'));
});

test('three peers editing concurrently all converge', () => {
  const a = createDoc('A', 'base');
  const seed = a.ops();
  const b = createDoc('B');
  const c = createDoc('C');
  for (const op of seed) { b.apply(op); c.apply(op); }

  const opsA = [a.insert(0, '1'), a.insert(1, '2')];
  const opsB = [b.insert(4, '3')];
  const opsC = [c.delete(0), c.insert(0, '4')];

  // Deliver everything to everyone, each in a different order.
  for (const op of [...opsB, ...opsC]) a.apply(op);
  for (const op of [...opsC, ...opsA]) b.apply(op);
  for (const op of [...opsA, ...opsB]) c.apply(op);

  assert.equal(a.text(), b.text(), `A/B diverged: ${a.text()} vs ${b.text()}`);
  assert.equal(b.text(), c.text(), `B/C diverged: ${b.text()} vs ${c.text()}`);
});

test('a late peer can rebuild the document from ops()', () => {
  const a = createDoc('A', 'hello');
  a.delete(0);
  a.insert(4, '!');
  const late = createDoc('L');
  for (const op of a.ops()) late.apply(op);
  assert.equal(late.text(), a.text());
});

test('idLess is a strict total order, identical on every peer', () => {
  assert.equal(idLess('1@A', '2@A'), false, 'higher counter sorts first');
  assert.equal(idLess('2@A', '1@A'), true);
  assert.equal(idLess('1@A', '1@B'), false);
  assert.equal(idLess('1@B', '1@A'), true, 'ties break on site name');
  assert.equal(idLess('1@A', '1@A'), false, 'not less than itself');
});

test('a receiving peer cannot mint a colliding id', () => {
  // If A's counter lagged behind an op it received from itself (after a
  // reconnect and replay), the next local insert would reuse an id.
  const a = createDoc('A');
  a.apply({ type: 'ins', id: '99@A', ch: 'x', after: '0@root' });
  const next = a.insert(1, 'y');
  const n = Number(next.id.split('@')[0]);
  assert.ok(n > 99, `the new id ${next.id} must be beyond the replayed 99`);
});

/* ── rooms and the hub ─────────────────────────────────────────────────── */

test('a room hands out a document per key', () => {
  const room = createRoom('conn-1');
  const d1 = room.doc('script:1', 'A');
  d1.insert(0, 'a');
  assert.equal(room.doc('script:1', 'A').text(), 'a', 'the same key must be the same doc');
  assert.equal(room.doc('script:2', 'A').text(), '', 'a different key is a different doc');
  assert.equal(room.hasDoc('script:3'), false);
});

test('a snapshot lets someone join mid-session', () => {
  const room = createRoom('r');
  room.doc('s', 'A').insert(0, 'q');
  const snap = room.snapshot('s');
  assert.equal(snap.text, 'q');
  assert.ok(snap.ops.length >= 1);
  assert.equal(room.snapshot('missing'), null);
});

test('the hub creates rooms on demand and sweeps empty ones', () => {
  const hub = createHub();
  hub.room('a').presence.join('p1', { at: 0 });
  hub.room('b').presence.join('p2', { at: 100_000 });
  assert.equal(hub.size, 2);

  const closed = hub.sweep(100_000, 45_000);
  assert.deepEqual(closed, ['a'], 'the room whose only peer went silent should close');
  assert.deepEqual(hub.list(), ['b']);
});

test('sweeping twice does not throw or double-close', () => {
  const hub = createHub();
  hub.room('a').presence.join('p', { at: 0 });
  hub.sweep(100_000);
  assert.deepEqual(hub.sweep(100_000), []);
  assert.equal(hub.size, 0);
});

test('a second writer types where they typed, not after the end of the text', () => {
  const server = createDoc('server', 'abcdef');
  const late = createDoc('late');
  for (const op of server.ops()) late.apply(op);
  server.apply(late.insert(2, 'X'));
  for (const op of late.insertText(0, '12')) server.apply(op);
  for (const op of late.deleteRange(5, 2)) server.apply(op);
  assert.equal(late.text(), '12abXef');
  assert.equal(server.text(), late.text());
});
