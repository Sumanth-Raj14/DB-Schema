/**
 * erdLayout.js — automatic graph layout for the live ER diagram.
 *
 * Pure and dependency-free so it can be unit-tested and run off the main thread
 * later. Designed to stay browsable on large, sparsely-connected schemas
 * (100+ tables, most with few or no foreign keys) instead of collapsing into an
 * unreadable central ball:
 *
 *   1. Split the FK graph into connected components.
 *   2. Lay each component out on its own with a Fruchterman–Reingold force
 *      pass (box-aware repulsion, seeded placement, overlap resolution).
 *      Components are small, so this is cheap and gives tight local clusters.
 *      A single-node component (no FKs) is simply its own card.
 *   3. Shelf-pack the component bounding boxes into a tidy grid — largest-first,
 *      wrapping at a target row width proportional to sqrt(total area) — so
 *      related tables stay together while the many disconnected tables tile
 *      neatly rather than piling up.
 *
 * This keeps the global step out of O(n²): repulsion only runs *within* a
 * component (and iterations are capped per component), while packing is linear.
 *
 * The layout is deterministic for a given input: same schema → same picture,
 * driven only by the seeded PRNG below, so re-renders don't make it jump.
 */

// Shared with the card's CSS (.nodeHeader, .nodeBody, .col): lines end on rows,
// so a change on one side only would point them between two columns.
export const HEADER_H = 34;
export const ROW_H = 22;
const NODE_W = 232;
export const MAX_VISIBLE_ROWS = 18; // tall tables get a "+N more" footer instead of growing unbounded

/** Deterministic PRNG (mulberry32) so layouts are stable across renders. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable seed from the set of node ids so the layout is content-addressed. */
function seedFrom(ids) {
  let h = 2166136261;
  for (const id of ids) for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// ASCII unit separator, written explicitly: a RAW control byte in the source
// makes tools treat this file as binary (ripgrep skips it entirely).
const ID_SEP = String.fromCharCode(31);

export const nodeId = (schema, name) => `${schema}${ID_SEP}${name}`;

/** Card dimensions for a table — width fixed, height grows with column count. */
export function nodeSize(table, mode = 'all') {
  // The card only reserves height for the rows it will actually draw, so
  // switching to keys-only genuinely compacts the diagram instead of leaving
  // the same footprint with empty space in it.
  const shown = visibleColumns(table, mode);
  const rows = Math.min(shown.length, MAX_VISIBLE_ROWS);
  const extra = shown.length > MAX_VISIBLE_ROWS ? ROW_H : 0;
  return { w: NODE_W, h: HEADER_H + rows * ROW_H + extra };
}

/**
 * Which columns a card shows.
 *   'all'    every column (capped by the card)
 *   'keys'   only primary keys, foreign keys and unique columns
 *   'entity' none — just the table name, the classic entity-level ERD view
 */
export function visibleColumns(table, mode = 'all') {
  const cols = table.columns || [];
  if (mode === 'entity') return [];
  if (mode === 'keys') return cols.filter((c) => c.isPk || c.isFk || c.isUnique);
  return cols;
}

/**
 * How far below the card's top a column's row is centred. The "+N more" row
 * stands for a column the card cuts off, the header for one it does not show.
 */
export function rowOffset(table, column, mode = 'all') {
  const want = String(column ?? '').toLowerCase();
  const i = visibleColumns(table, mode).findIndex((c) => String(c.name).toLowerCase() === want);
  return i < 0 ? HEADER_H / 2 : HEADER_H + (Math.min(i, MAX_VISIBLE_ROWS) + 0.5) * ROW_H;
}

/**
 * Rotate a force-laid component so its long axis runs horizontally.
 *
 * A force pass has no preferred direction, so a chain of tables comes out on a
 * diagonal — which is the single worst use of a landscape screen: the bounding
 * box is huge, fit-to-screen zooms way out, and the diagram reads as a few
 * lonely cards in a sea of empty canvas. Rotating by the principal axis keeps
 * every relative position identical and simply turns the result the right way up.
 */
function orientLandscape(nodes) {
  if (nodes.length < 3) return;
  let cx = 0, cy = 0;
  for (const n of nodes) { cx += n.x; cy += n.y; }
  cx /= nodes.length; cy /= nodes.length;

  // Covariance of the node centres; its principal eigenvector is the long axis.
  let sxx = 0, syy = 0, sxy = 0;
  for (const n of nodes) {
    const dx = n.x - cx, dy = n.y - cy;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  // Already axis-aligned enough that rotating would only add jitter.
  if (Math.abs(sxy) < 1e-6 && sxx >= syy) return;

  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const cos = Math.cos(-theta), sin = Math.sin(-theta);
  for (const n of nodes) {
    const dx = n.x - cx, dy = n.y - cy;
    n.x = cx + dx * cos - dy * sin;
    n.y = cy + dx * sin + dy * cos;
  }
}

/**
 * @param {Table[]} tables
 * @param {Relationship[]} edges
 * @param {Object} [opts] { iterations, padding, spacing, gutter, rowAspect }
 * @returns {{ positions: Record<string,{x,y,w,h}>, bounds:{w,h} }}
 */
export function layoutSchema(tables, edges, opts = {}) {
  const padding = opts.padding ?? 80;
  const gutter = opts.gutter ?? 64;         // gap between packed component boxes (roomier bands)
  const rowAspect = opts.rowAspect ?? 1.6;  // >1 → wider-than-tall grid (fits landscape screens)
  // Components larger than this are gridded rather than force-laid-out: a force
  // pass on a big, densely-connected schema (e.g. a BOM core) just produces a
  // hairball, whereas a tidy grid stays browsable. It also keeps the O(n²) force
  // work confined to small components.
  const maxForceNodes = opts.maxForceNodes ?? 24;

  const nodes = tables.map((t) => ({ id: nodeId(t.schema, t.name), ...nodeSize(t, opts.displayMode) }));
  if (nodes.length === 0) return { positions: {}, bounds: { w: 0, h: 0 } };
  const byId = new Map(nodes.map((n) => [n.id, n]));

  const links = edges
    .map((e) => ({ s: byId.get(nodeId(e.fromSchema, e.fromTable)), t: byId.get(nodeId(e.toSchema, e.toTable)) }))
    .filter((l) => l.s && l.t && l.s !== l.t);

  // ── 1. Connected components over the undirected FK graph ──
  const adj = new Map(nodes.map((n) => [n.id, []]));
  for (const l of links) { adj.get(l.s.id).push(l.t.id); adj.get(l.t.id).push(l.s.id); }
  const compOf = new Map();      // node id → component index
  const components = [];         // { nodes:[node], links:[link], w, h, px, py }
  for (const start of nodes) {   // iterate in input order → deterministic components
    if (compOf.has(start.id)) continue;
    const ci = components.length;
    const members = [];
    const stack = [start.id];
    compOf.set(start.id, ci);
    while (stack.length) {
      const id = stack.pop();
      members.push(byId.get(id));
      for (const nb of adj.get(id)) if (!compOf.has(nb)) { compOf.set(nb, ci); stack.push(nb); }
    }
    components.push({ nodes: members, links: [] });
  }
  for (const l of links) components[compOf.get(l.s.id)].links.push(l);

  // ── 2. Lay each component out internally (top-left offsets in n.lx/n.ly),
  //       then measure its bounding box. Small components get a force pass for
  //       nice local clustering; large ones are gridded to stay browsable. ──
  for (const c of components) {
    if (c.nodes.length > maxForceNodes) {
      gridComponent(c.nodes, gutter, rowAspect);
      c.grid = true;
    } else {
      layoutComponent(c.nodes, c.links, opts); // sets centered n.x/n.y
      orientLandscape(c.nodes);
      let minX = Infinity, minY = Infinity;
      for (const n of c.nodes) { minX = Math.min(minX, n.x - n.w / 2); minY = Math.min(minY, n.y - n.h / 2); }
      for (const n of c.nodes) { n.lx = n.x - n.w / 2 - minX; n.ly = n.y - n.h / 2 - minY; }
    }
    let w = 0, h = 0;
    for (const n of c.nodes) { w = Math.max(w, n.lx + n.w); h = Math.max(h, n.ly + n.h); }
    c.w = w; c.h = h;
  }

  // ── 3. Shelf-pack component boxes, largest-first, wrapping at target width ──
  // Deterministic order: area desc, tie-broken by the component's first node id.
  components.sort((a, b) => (b.w * b.h) - (a.w * a.h) || (a.nodes[0].id < b.nodes[0].id ? -1 : 1));

  const totalArea = components.reduce((s, c) => s + (c.w + gutter) * (c.h + gutter), 0);
  const widest = components.reduce((m, c) => Math.max(m, c.w), 0);
  const targetW = Math.max(widest, Math.sqrt(totalArea) * rowAspect);
  // Gridded (large) components claim their own full-width band so the many small
  // cards tile cleanly below them instead of leaving a ragged tall row.
  shelfPack(components, gutter, targetW, (c) => c.grid);

  // ── 4. Emit absolute positions (normalized to a positive origin + padding) ──
  const positions = {};
  let boundW = 0, boundH = 0;
  for (const c of components) {
    for (const n of c.nodes) {
      const x = c.px + n.lx, y = c.py + n.ly;
      positions[n.id] = { x: Math.round(x + padding), y: Math.round(y + padding), w: n.w, h: n.h };
      boundW = Math.max(boundW, x + n.w); boundH = Math.max(boundH, y + n.h);
    }
  }
  return { positions, bounds: { w: Math.round(boundW + padding * 2), h: Math.round(boundH + padding * 2) } };
}

/**
 * Row-pack a list of boxes ({w,h}) left-to-right, wrapping when the row would
 * exceed `targetW`; assigns each box `.px`/`.py` (top-left, origin at 0,0).
 * If `soloFlag(box)` is true, the box gets its own full-width band (nothing
 * packs beside it — used for large gridded components).
 */
function shelfPack(boxes, gutter, targetW, soloFlag) {
  let cx = 0, rowY = 0, rowH = 0;
  for (const b of boxes) {
    const solo = soloFlag ? soloFlag(b) : false;
    if (cx > 0 && (solo || cx + b.w > targetW)) { rowY += rowH + gutter; cx = 0; rowH = 0; }
    b.px = cx; b.py = rowY;
    cx += b.w + gutter;
    rowH = Math.max(rowH, b.h);
    if (solo) { rowY += rowH + gutter; cx = 0; rowH = 0; }
  }
}

/**
 * Lay a large component out as a plain grid (deterministic, sorted by id so it
 * reads roughly alphabetically like the schema tree). Writes top-left offsets
 * into n.lx/n.ly. No force pass — a hairball helps no one at 100+ tables.
 */
function gridComponent(nodes, gutter, rowAspect) {
  const sorted = [...nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const area = nodes.reduce((s, n) => s + (n.w + gutter) * (n.h + gutter), 0);
  const widest = nodes.reduce((m, n) => Math.max(m, n.w), 0);
  const targetW = Math.max(widest, Math.sqrt(area) * rowAspect);
  shelfPack(sorted, gutter, targetW, null);
  for (const n of nodes) { n.lx = n.px; n.ly = n.py; }
}

/**
 * Fruchterman–Reingold force layout for ONE small connected component (larger
 * components are gridded instead — see gridComponent). Mutates each node's x/y,
 * centered near the origin. Because this only runs on capped-size components the
 * O(n²) repulsion stays cheap; iterations are further bounded for safety.
 */
function layoutComponent(nodes, links, opts) {
  const spacing = opts.spacing ?? 1.0;
  const n = nodes.length;
  if (n === 1) { nodes[0].x = 0; nodes[0].y = 0; return; }

  // Ideal node separation `k`: the larger of an area-based term (keeps dense
  // clusters from piling up) and a node-size term (keeps cards from touching).
  const totalArea = nodes.reduce((a, nd) => a + nd.w * nd.h, 0);
  const maxDim = nodes.reduce((m, nd) => Math.max(m, nd.w, nd.h), 0);
  const k = Math.max(Math.sqrt(totalArea / n) * 1.3, maxDim * 1.15) * spacing;
  // Mild centering gravity keeps loosely-attached nodes from drifting away.
  const gravity = 0.15;

  // Cap iterations so O(n²)·iters stays ~linear in n (small n → full budget).
  const iterations = Math.max(120, Math.min(opts.iterations ?? 400, Math.round(9000 / n)));

  // Seed nodes on a phyllotaxis spiral (deterministic, spreads evenly).
  const rand = mulberry32(seedFrom(nodes.map((nd) => nd.id)));
  const golden = Math.PI * (3 - Math.sqrt(5));
  nodes.forEach((nd, i) => {
    const r = k * Math.sqrt(i + 1) * 0.9;
    const a = i * golden + rand() * 0.001;
    nd.x = Math.cos(a) * r;
    nd.y = Math.sin(a) * r;
  });

  let temp = k * 1.2;
  const cool = temp / (iterations + 1);

  for (let iter = 0; iter < iterations; iter++) {
    for (const nd of nodes) { nd.dx = 0; nd.dy = 0; }

    // Repulsion (box-aware: measure gap between rectangles, not just centers).
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = nodes[i], b = nodes[j];
        let dx = a.x - b.x, dy = a.y - b.y;
        const minGapX = (a.w + b.w) / 2 + 40;
        const minGapY = (a.h + b.h) / 2 + 40;
        let dist = Math.hypot(dx, dy) || 0.01;
        if (dx === 0 && dy === 0) { dx = (rand() - 0.5); dy = (rand() - 0.5); dist = Math.hypot(dx, dy); }
        let force = (k * k) / dist;
        // Stronger push when bounding boxes overlap so cards separate fully.
        if (Math.abs(a.x - b.x) < minGapX && Math.abs(a.y - b.y) < minGapY) force *= 2.5;
        const ux = dx / dist, uy = dy / dist;
        a.dx += ux * force; a.dy += uy * force;
        b.dx -= ux * force; b.dy -= uy * force;
      }
    }

    // Attraction along FK edges.
    for (const l of links) {
      const dx = l.s.x - l.t.x, dy = l.s.y - l.t.y;
      const dist = Math.hypot(dx, dy) || 0.01;
      const force = (dist * dist) / k;
      const ux = dx / dist, uy = dy / dist;
      l.s.dx -= ux * force; l.s.dy -= uy * force;
      l.t.dx += ux * force; l.t.dy += uy * force;
    }

    // Gravity toward the origin (centroid is ~0 from the symmetric seed).
    for (const nd of nodes) {
      nd.dx -= nd.x * gravity;
      nd.dy -= nd.y * gravity;
    }

    // Displace, capped by temperature (simulated annealing cooldown).
    for (const nd of nodes) {
      const d = Math.hypot(nd.dx, nd.dy) || 0.01;
      nd.x += (nd.dx / d) * Math.min(d, temp);
      nd.y += (nd.dy / d) * Math.min(d, temp);
    }
    temp -= cool;
  }

  // Nudge any still-overlapping pairs apart.
  resolveOverlaps(nodes, 6);
}

function resolveOverlaps(nodes, passes) {
  for (let p = 0; p < passes; p++) {
    let moved = false;
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        // Beside each other: room for a marker at both ends and a curve between.
        // Below each other: the "Keys & Indexes" strip is not part of h.
        const ox = (a.w + b.w) / 2 + 72 - Math.abs(a.x - b.x);
        const oy = (a.h + b.h) / 2 + 56 - Math.abs(a.y - b.y);
        if (ox > 0 && oy > 0) {
          moved = true;
          if (ox < oy) { const s = (a.x < b.x ? -1 : 1) * ox / 2; a.x += s; b.x -= s; }
          else { const s = (a.y < b.y ? -1 : 1) * oy / 2; a.y += s; b.y -= s; }
        }
      }
    }
    if (!moved) break;
  }
}

const STUB = 20; // straight piece at each end: the marker sits on it

/**
 * The line between two cards: out of the side of one row, a smooth curve, into
 * the side of another. Always left or right, never top or bottom, so it can be
 * followed to the exact column.
 *
 * Beside each other, the cards are joined by their facing sides; in a narrow gap
 * the ends shrink (`k`) so the two markers cannot run into each other. Above
 * each other, or for a table that refers to itself, the line leaves and comes
 * back on the same side in a loop.
 *
 * ponytail: no obstacle avoidance, a line may pass behind a third card.
 *
 * @param {{x,y,w,h}} from
 * @param {{x,y,w,h}} to
 * @param {{ sy?: number, ty?: number, side?: 'left'|'right' }} [opts]
 *   sy/ty: rowOffset() of each end; side: which side a loop should use
 * @returns {{ d: string, mid: string, stubs: string,
 *   s: {x,y}, t: {x,y}, sSide: 'left'|'right', tSide: 'left'|'right', k: number }}
 *   d is the whole line; mid is the part between the markers (the part that may
 *   be dashed) and stubs the two ends.
 */
export function edgePath(from, to, { sy = HEADER_H / 2, ty = HEADER_H / 2, side } = {}) {
  let y1 = from.y + sy, y2 = to.y + ty;
  const right = { s: from.x + from.w, t: to.x + to.w }, left = { s: from.x, t: to.x };
  const gapRight = left.t - right.s, gapLeft = left.s - right.t;
  const gap = Math.max(gapRight, gapLeft);

  if (gap >= 6) {
    const dir = gapRight > gapLeft ? 1 : -1;
    const x1 = dir > 0 ? right.s : left.s, x2 = dir > 0 ? left.t : right.t;
    const k = clamp(gap / (STUB * 2 + 8), 0.3, 1);
    const a = x1 + dir * STUB * k, b = x2 - dir * STUB * k;
    const run = Math.abs(b - a);
    // The handles may reach past the middle: in a narrow gap that rounds the turn.
    const h = dir * Math.max(run / 2, Math.min(Math.abs(y2 - y1) / 3, run / 2 + 24));
    return line(x1, y1, a, x2, y2, b, k, dir, -dir, `C ${p(a + h, y1)} ${p(b - h, y2)} ${p(b, y2)}`);
  }

  const dir = side ? (side === 'left' ? -1 : 1)
    : Math.abs(left.s - left.t) < Math.abs(right.s - right.t) ? -1 : 1;
  const x1 = dir > 0 ? right.s : left.s, x2 = dir > 0 ? right.t : left.t;
  if (Math.abs(y2 - y1) < 14) { y1 -= 7; y2 += 7; } // both ends on one row: open the loop
  const out = dir > 0 ? Math.max(x1, x2) + STUB : Math.min(x1, x2) - STUB;
  const bend = out + dir * clamp(Math.abs(y2 - y1) * 0.35, 22, 70);
  return line(x1, y1, x1 + dir * STUB, x2, y2, x2 + dir * STUB, 1, dir, dir,
    `L ${p(out, y1)} C ${p(bend, y1)} ${p(bend, y2)} ${p(out, y2)} L ${p(x2 + dir * STUB, y2)}`);
}

function line(x1, y1, a, x2, y2, b, k, sDir, tDir, curve) {
  return {
    d: `M ${p(x1, y1)} L ${p(a, y1)} ${curve} L ${p(x2, y2)}`,
    mid: `M ${p(a, y1)} ${curve}`,
    stubs: `M ${p(x1, y1)} L ${p(a, y1)} M ${p(x2, y2)} L ${p(b, y2)}`,
    s: { x: x1, y: y1 }, t: { x: x2, y: y2 },
    sSide: sDir > 0 ? 'right' : 'left', tSide: tDir > 0 ? 'right' : 'left', k,
  };
}

const p = (x, y) => `${r1(x)} ${r1(y)}`;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const r1 = (v) => Math.round(v * 10) / 10; // 0.1px precision → compact, stable path data

/**
 * Viewport culling: ids of nodes whose box intersects the visible world rect
 * (expanded by `margin`). Lets the diagram render only on-screen cards on large
 * databases instead of thousands of off-screen DOM nodes.
 * @param {Record<string,{x,y,w,h}>} positions
 * @param {{x,y,w,h}} view  visible rect in world (un-zoomed) coordinates
 * @param {number} [margin]
 * @returns {Set<string>}
 */
export function visibleNodeIds(positions, view, margin = 300) {
  const ids = new Set();
  const x0 = view.x - margin, y0 = view.y - margin;
  const x1 = view.x + view.w + margin, y1 = view.y + view.h + margin;
  for (const id in positions) {
    const p = positions[id];
    if (p.x < x1 && p.x + p.w > x0 && p.y < y1 && p.y + p.h > y0) ids.add(id);
  }
  return ids;
}
