/**
 * erdArrange.js — align, distribute and snap ERD nodes.
 *
 * Dragging tables one at a time gets a diagram roughly right and never exactly
 * right; every other diagramming tool has align/distribute for the last 10%.
 * Kept pure (positions in, override patch out) so the geometry is testable
 * without a DOM, and so the component only has to merge the patch.
 *
 * Every function takes the effective positions map (`{id: {x,y,w,h}}`) and the
 * ids to act on, and returns ONLY the ids that actually move. Returning an
 * unchanged id would push a no-op onto the undo stack.
 */

/** Alignment edges. `center`/`middle` are the two axes' centre lines. */
export const ALIGN_MODES = ['left', 'center', 'right', 'top', 'middle', 'bottom'];

const changed = (before, after) => Math.abs(before - after) > 0.5;

/**
 * Align nodes to a shared edge.
 *
 * The anchor is the extreme of the selection, not the average: aligning left
 * should move everything to the leftmost node's edge, which is what a user
 * pointing at that node expects. Averaging would move the anchor too.
 */
export function alignNodes(positions, ids, mode) {
  const nodes = ids.map((id) => [id, positions[id]]).filter(([, p]) => p);
  if (nodes.length < 2) return {};

  const xs = nodes.map(([, p]) => p.x);
  const ys = nodes.map(([, p]) => p.y);
  const rights = nodes.map(([, p]) => p.x + p.w);
  const bottoms = nodes.map(([, p]) => p.y + p.h);

  const out = {};
  for (const [id, p] of nodes) {
    let { x, y } = p;
    switch (mode) {
      case 'left':   x = Math.min(...xs); break;
      case 'right':  x = Math.max(...rights) - p.w; break;
      case 'center': {
        const l = Math.min(...xs), r = Math.max(...rights);
        x = (l + r) / 2 - p.w / 2; break;
      }
      case 'top':    y = Math.min(...ys); break;
      case 'bottom': y = Math.max(...bottoms) - p.h; break;
      case 'middle': {
        const t = Math.min(...ys), b = Math.max(...bottoms);
        y = (t + b) / 2 - p.h / 2; break;
      }
      default: return {};
    }
    if (changed(p.x, x) || changed(p.y, y)) out[id] = { x: Math.round(x), y: Math.round(y) };
  }
  return out;
}

/**
 * Space nodes evenly between the two extremes along one axis.
 *
 * Gaps are equalised, not centres: boxes here have very different heights (a
 * 3-column table next to a 30-column one), and even centres would leave visibly
 * uneven whitespace. The first and last node never move — they define the span.
 */
export function distributeNodes(positions, ids, axis = 'h') {
  const nodes = ids.map((id) => [id, positions[id]]).filter(([, p]) => p);
  if (nodes.length < 3) return {}; // two nodes are already evenly spaced

  const horizontal = axis === 'h';
  const size = ([, p]) => (horizontal ? p.w : p.h);
  const start = ([, p]) => (horizontal ? p.x : p.y);

  const sorted = [...nodes].sort((a, b) => start(a) - start(b));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];

  const span = (start(last) + size(last)) - start(first);
  const used = sorted.reduce((n, e) => n + size(e), 0);
  const gap = (span - used) / (sorted.length - 1);

  const out = {};
  let cursor = start(first);
  for (let i = 0; i < sorted.length; i++) {
    const [id, p] = sorted[i];
    if (i > 0 && i < sorted.length - 1) {
      const want = Math.round(cursor);
      const cur = horizontal ? p.x : p.y;
      if (changed(cur, want)) {
        out[id] = horizontal ? { x: want, y: Math.round(p.y) } : { x: Math.round(p.x), y: want };
      }
    }
    cursor += size(sorted[i]) + gap;
  }
  return out;
}

/**
 * Pack selected nodes into a tidy grid, ordered by their current reading order.
 * Useful after a lasso-select of scattered tables.
 */
export function gridArrange(positions, ids, opts = {}) {
  const gap = opts.gap ?? 48;
  const nodes = ids.map((id) => [id, positions[id]]).filter(([, p]) => p);
  if (nodes.length < 2) return {};

  // Reading order: top-to-bottom in bands, then left-to-right inside a band.
  const band = opts.band ?? 120;
  const sorted = [...nodes].sort((a, b) => {
    const ra = Math.floor(a[1].y / band), rb = Math.floor(b[1].y / band);
    return ra - rb || a[1].x - b[1].x;
  });

  const cols = opts.columns ?? Math.ceil(Math.sqrt(sorted.length));
  const colW = Math.max(...sorted.map(([, p]) => p.w)) + gap;
  const x0 = Math.min(...sorted.map(([, p]) => p.x));
  const y0 = Math.min(...sorted.map(([, p]) => p.y));

  // Row height is the tallest node in that row, so a tall table does not
  // overlap the row beneath it.
  const out = {};
  let y = y0;
  for (let r = 0; r * cols < sorted.length; r++) {
    const row = sorted.slice(r * cols, r * cols + cols);
    for (let c = 0; c < row.length; c++) {
      const [id, p] = row[c];
      const nx = Math.round(x0 + c * colW);
      const ny = Math.round(y);
      if (changed(p.x, nx) || changed(p.y, ny)) out[id] = { x: nx, y: ny };
    }
    y += Math.max(...row.map(([, p]) => p.h)) + gap;
  }
  return out;
}

/**
 * Alignment guides: the edges a dragged node is close enough to snap to.
 *
 * Returns the lines to draw AND the adjusted position, so the caller does not
 * have to re-derive the snap from the guides. Only the nearest candidate per
 * axis wins — drawing every near-miss turns the canvas into graph paper.
 */
export function alignmentGuides(positions, dragId, pos, tolerance = 6) {
  const guides = [];
  let snapX = null;
  let snapY = null;
  let bestX = tolerance + 1;
  let bestY = tolerance + 1;

  const myL = pos.x, myR = pos.x + pos.w, myCx = pos.x + pos.w / 2;
  const myT = pos.y, myB = pos.y + pos.h, myCy = pos.y + pos.h / 2;

  for (const id in positions) {
    if (id === dragId) continue;
    const p = positions[id];
    const L = p.x, R = p.x + p.w, Cx = p.x + p.w / 2;
    const T = p.y, B = p.y + p.h, Cy = p.y + p.h / 2;

    // [my edge, their edge, resulting x for the node]
    for (const [mine, theirs, nx] of [
      [myL, L, L], [myL, R, R], [myR, R, R - pos.w], [myR, L, L - pos.w], [myCx, Cx, Cx - pos.w / 2],
    ]) {
      const d = Math.abs(mine - theirs);
      if (d <= tolerance && d < bestX) { bestX = d; snapX = nx; guides.push({ axis: 'x', at: theirs }); }
    }
    for (const [mine, theirs, ny] of [
      [myT, T, T], [myT, B, B], [myB, B, B - pos.h], [myB, T, T - pos.h], [myCy, Cy, Cy - pos.h / 2],
    ]) {
      const d = Math.abs(mine - theirs);
      if (d <= tolerance && d < bestY) { bestY = d; snapY = ny; guides.push({ axis: 'y', at: theirs }); }
    }
  }

  return {
    x: snapX ?? pos.x,
    y: snapY ?? pos.y,
    guides: guides.filter((g) => (g.axis === 'x' ? snapX !== null : snapY !== null)),
    snapped: snapX !== null || snapY !== null,
  };
}

/**
 * A bounded undo stack for layout changes.
 *
 * Dragging was destructive: there was no way back to an arrangement you liked
 * except redoing it by hand. Entries are whole override maps — they are small
 * (an {x,y} per moved table) and a whole-map snapshot cannot desynchronise the
 * way a diff-based stack can.
 */
export function createLayoutHistory(limit = 50) {
  let past = [];
  let future = [];
  return {
    /** Record the state BEFORE a change. */
    push(snapshot) {
      past.push(JSON.parse(JSON.stringify(snapshot || {})));
      if (past.length > limit) past.shift();
      future = []; // a new branch discards the redo path
    },
    undo(current) {
      if (!past.length) return null;
      future.push(JSON.parse(JSON.stringify(current || {})));
      return past.pop();
    },
    redo(current) {
      if (!future.length) return null;
      past.push(JSON.parse(JSON.stringify(current || {})));
      return future.pop();
    },
    canUndo: () => past.length > 0,
    canRedo: () => future.length > 0,
    clear() { past = []; future = []; },
    get depth() { return past.length; },
  };
}

/**
 * A place for every box that has none: below the last box of the shortest
 * column. Boxes that have one stay. Returns `positions` itself if all have.
 */
export function placeInColumns(boxes, positions, { cols, x, y, stepX, gapY }) {
  const missing = boxes.filter((b) => !positions[b.id]);
  if (!missing.length) return positions;
  const next = { ...positions };
  const bottoms = Array.from({ length: cols }, (_, c) => Math.max(y - gapY, ...boxes
    .filter((b) => positions[b.id] && Math.abs(positions[b.id].x - (x + c * stepX)) < stepX)
    .map((b) => positions[b.id].y + b.h)));
  for (const b of missing) {
    const c = bottoms.indexOf(Math.min(...bottoms));
    next[b.id] = { x: x + c * stepX, y: bottoms[c] + gapY };
    bottoms[c] += gapY + b.h;
  }
  return next;
}
