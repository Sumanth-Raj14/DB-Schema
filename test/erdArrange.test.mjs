// Align / distribute / grid / guides / undo for the ERD. Pure geometry, so it
// is checked here rather than by dragging boxes in a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  alignNodes, distributeNodes, gridArrange, alignmentGuides, createLayoutHistory, ALIGN_MODES, placeInColumns,
} from '../src/utils/erdArrange.js';

const P = {
  a: { x: 10, y: 10, w: 100, h: 60 },
  b: { x: 200, y: 45, w: 140, h: 100 },
  c: { x: 400, y: 5, w: 80, h: 40 },
};

test('alignNodes(left) moves everything to the leftmost edge', () => {
  const out = alignNodes(P, ['a', 'b', 'c'], 'left');
  assert.equal(out.a, undefined, 'the anchor itself must not move');
  assert.equal(out.b.x, 10);
  assert.equal(out.c.x, 10);
});

test('alignNodes(right) aligns right edges, accounting for differing widths', () => {
  const out = alignNodes(P, ['a', 'b', 'c'], 'right');
  const rightmost = 400 + 80; // c
  assert.equal(out.a.x + P.a.w, rightmost);
  assert.equal(out.b.x + P.b.w, rightmost);
});

test('alignNodes(top/bottom/middle) work on the vertical axis only', () => {
  const top = alignNodes(P, ['a', 'b', 'c'], 'top');
  assert.equal(top.c, undefined, 'c is the topmost (y=5) and is the anchor');
  assert.equal(top.a.y, 5);
  assert.equal(top.b.y, 5);
  // x must be untouched by a vertical align
  assert.equal(top.b.x, P.b.x);

  const mid = alignNodes(P, ['a', 'b'], 'middle');
  const centre = (v) => v.y + (v.h ?? 0) / 2;
  const ca = centre({ ...P.a, ...mid.a });
  const cb = centre({ ...P.b, ...mid.b });
  assert.ok(Math.abs(ca - cb) < 1, `centres should match, got ${ca} and ${cb}`);
});

test('alignNodes needs at least two nodes and a known mode', () => {
  assert.deepEqual(alignNodes(P, ['a'], 'left'), {});
  assert.deepEqual(alignNodes(P, ['a', 'b'], 'sideways'), {});
  assert.deepEqual(alignNodes(P, ['a', 'nope'], 'left'), {}, 'unknown ids are dropped');
});

test('every documented align mode is implemented', () => {
  for (const mode of ALIGN_MODES) {
    const out = alignNodes(P, ['a', 'b', 'c'], mode);
    assert.ok(Object.keys(out).length > 0, `${mode} moved nothing`);
  }
});

test('distributeNodes equalises the GAPS, not the centres', () => {
  // Deliberately different widths: equal centres would leave uneven whitespace.
  const wide = {
    a: { x: 0, y: 0, w: 50, h: 20 },
    b: { x: 100, y: 0, w: 200, h: 20 },
    c: { x: 400, y: 0, w: 50, h: 20 },
  };
  const out = distributeNodes(wide, ['a', 'b', 'c'], 'h');
  const pos = { ...wide, b: { ...wide.b, ...out.b } };
  const gap1 = pos.b.x - (pos.a.x + pos.a.w);
  const gap2 = pos.c.x - (pos.b.x + pos.b.w);
  assert.ok(Math.abs(gap1 - gap2) < 1, `gaps should match: ${gap1} vs ${gap2}`);
});

test('distributeNodes never moves the two extremes', () => {
  const out = distributeNodes(P, ['a', 'b', 'c'], 'h');
  assert.equal(out.a, undefined);
  assert.equal(out.c, undefined);
});

test('distributeNodes is a no-op below three nodes', () => {
  assert.deepEqual(distributeNodes(P, ['a', 'b'], 'h'), {});
});

test('gridArrange packs without overlapping rows of differing height', () => {
  const many = {};
  for (let i = 0; i < 6; i++) many['t' + i] = { x: i * 7, y: i * 3, w: 100, h: i === 2 ? 300 : 60 };
  const out = gridArrange(many, Object.keys(many), { columns: 3, gap: 20 });
  const merged = Object.fromEntries(Object.entries(many).map(([k, v]) => [k, { ...v, ...(out[k] || {}) }]));
  // Row 0 is t0,t1,t2 (t2 is 300 tall); row 1 must start below it.
  const row0Bottom = Math.max(merged.t0.y + merged.t0.h, merged.t1.y + merged.t1.h, merged.t2.y + merged.t2.h);
  assert.ok(merged.t3.y >= row0Bottom, `row 1 (y=${merged.t3.y}) overlaps row 0 (bottom=${row0Bottom})`);
});

test('alignmentGuides snaps to a neighbour edge inside the tolerance', () => {
  const world = { other: { x: 100, y: 100, w: 80, h: 40 } };
  const r = alignmentGuides(world, 'me', { x: 103, y: 300, w: 50, h: 30 }, 6);
  assert.equal(r.snapped, true);
  assert.equal(r.x, 100, 'left edge should snap to the neighbour left edge');
  assert.equal(r.y, 300, 'y is far away and must not move');
  assert.ok(r.guides.some((g) => g.axis === 'x' && g.at === 100));
});

test('alignmentGuides leaves a distant node alone', () => {
  const world = { other: { x: 100, y: 100, w: 80, h: 40 } };
  const r = alignmentGuides(world, 'me', { x: 400, y: 400, w: 50, h: 30 }, 6);
  assert.equal(r.snapped, false);
  assert.equal(r.x, 400);
  assert.deepEqual(r.guides, []);
});

test('alignmentGuides ignores the node being dragged', () => {
  const world = { me: { x: 100, y: 100, w: 50, h: 30 } };
  const r = alignmentGuides(world, 'me', { x: 100, y: 100, w: 50, h: 30 }, 6);
  assert.equal(r.snapped, false, 'a node must not snap to itself');
});

test('layout history undoes and redoes whole snapshots', () => {
  const h = createLayoutHistory();
  const s0 = {};
  const s1 = { a: { x: 10, y: 10 } };
  const s2 = { a: { x: 99, y: 99 } };

  assert.equal(h.canUndo(), false);
  h.push(s0);
  h.push(s1);
  assert.equal(h.canUndo(), true);

  assert.deepEqual(h.undo(s2), s1);
  assert.deepEqual(h.undo(s1), s0);
  assert.equal(h.canUndo(), false);
  assert.deepEqual(h.redo(s0), s1);
});

test('layout history snapshots are deep copies', () => {
  const h = createLayoutHistory();
  const live = { a: { x: 1, y: 1 } };
  h.push(live);
  live.a.x = 999; // mutate after pushing
  assert.equal(h.undo({}).a.x, 1, 'the stack must not alias live state');
});

test('a new change discards the redo branch', () => {
  const h = createLayoutHistory();
  h.push({ v: 1 });
  h.undo({ v: 2 });
  assert.equal(h.canRedo(), true);
  h.push({ v: 3 });
  assert.equal(h.canRedo(), false);
});

test('layout history is bounded', () => {
  const h = createLayoutHistory(5);
  for (let i = 0; i < 20; i++) h.push({ i });
  assert.equal(h.depth, 5);
});

test('new boxes go below what is there, whatever the heights, and nothing placed moves', () => {
  const grid = { cols: 3, x: 60, y: 80, stepX: 340, gapY: 50 };
  const heights = { a: 200, b: 900, c: 400, d: 150, e: 150, f: 700, g: 100 };
  const boxes = Object.entries(heights).map(([id, h]) => ({ id, h }));
  const before = placeInColumns(boxes.slice(0, 4), {}, grid);
  assert.deepEqual([before.a, before.b, before.c], [{ x: 60, y: 80 }, { x: 400, y: 80 }, { x: 740, y: 80 }]);
  assert.deepEqual(before.d, { x: 60, y: 330 }, 'below the shortest column');
  const after = placeInColumns(boxes, before, grid);
  for (const id of 'abcd') assert.equal(after[id], before[id]);
  for (const p of boxes) for (const q of boxes) {
    if (p.id >= q.id || after[p.id].x !== after[q.id].x) continue;
    const [up, low] = after[p.id].y < after[q.id].y ? [p, q] : [q, p];
    assert.ok(after[up.id].y + up.h < after[low.id].y, `${up.id} runs into ${low.id}`);
  }
  assert.equal(placeInColumns(boxes, after, grid), after, 'nothing to place, nothing changed');
});
