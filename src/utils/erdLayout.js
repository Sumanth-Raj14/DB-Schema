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

const HEADER_H = 34;
const ROW_H = 22;
const NODE_W = 232;
const MAX_VISIBLE_ROWS = 18; // tall tables get a "+N more" footer instead of growing unbounded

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
  const cardGutter = Math.round(gutter * 0.75);
  const sorted = [...nodes].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const area = nodes.reduce((s, n) => s + (n.w + cardGutter) * (n.h + cardGutter), 0);
  const widest = nodes.reduce((m, n) => Math.max(m, n.w), 0);
  const targetW = Math.max(widest, Math.sqrt(area) * rowAspect);
  shelfPack(sorted, cardGutter, targetW, null);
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
        const ox = (a.w + b.w) / 2 + 28 - Math.abs(a.x - b.x);
        const oy = (a.h + b.h) / 2 + 24 - Math.abs(a.y - b.y);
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

const EDGE_ANCHOR_PAD = 12; // keep anchors this far inside a box corner
const EDGE_ELBOW_R = 10;    // corner rounding radius for the Manhattan path

/**
 * Compute an orthogonal (Manhattan) connector between two laid-out node boxes,
 * anchored on their facing edges with rounded elbows. Pure, deterministic and
 * cheap — a clean one/two-elbow route through the midpoint, no obstacle
 * avoidance.
 *
 * The facing edges are chosen from the boxes' relative position: when the
 * horizontal separation dominates the connector leaves the right/left edges
 * (H-V-H); otherwise it leaves the bottom/top edges (V-H-V).
 *
 * @param {{x:number,y:number,w:number,h:number}} from  source box
 * @param {{x:number,y:number,w:number,h:number}} to    target box
 * @returns {{
 *   d: string,                                    // SVG path (starts with 'M')
 *   s: {x:number, y:number},                      // start anchor on `from`
 *   t: {x:number, y:number},                      // end anchor on `to`
 *   sSide: 'left'|'right'|'top'|'bottom',         // edge of `from` s sits on
 *   tSide: 'left'|'right'|'top'|'bottom',         // edge of `to` t sits on
 * }}
 */
export function edgePath(from, to) {
  const a = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
  const b = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
  const horizontal = Math.abs(b.x - a.x) >= Math.abs(b.y - a.y);

  let sx, sy, tx, ty, sSide, tSide, pts;
  if (horizontal) {
    const rightward = a.x < b.x;
    sSide = rightward ? 'right' : 'left';
    tSide = rightward ? 'left' : 'right';
    sx = rightward ? from.x + from.w : from.x;
    tx = rightward ? to.x : to.x + to.w;
    // Anchor each end level with the *other* box centre, clamped inside the edge.
    sy = clamp(b.y, from.y + EDGE_ANCHOR_PAD, from.y + from.h - EDGE_ANCHOR_PAD);
    ty = clamp(a.y, to.y + EDGE_ANCHOR_PAD, to.y + to.h - EDGE_ANCHOR_PAD);
    const mx = (sx + tx) / 2; // H-V-H: turn at the horizontal midpoint
    pts = [{ x: sx, y: sy }, { x: mx, y: sy }, { x: mx, y: ty }, { x: tx, y: ty }];
  } else {
    const downward = a.y < b.y;
    sSide = downward ? 'bottom' : 'top';
    tSide = downward ? 'top' : 'bottom';
    sy = downward ? from.y + from.h : from.y;
    ty = downward ? to.y : to.y + to.h;
    sx = clamp(b.x, from.x + EDGE_ANCHOR_PAD, from.x + from.w - EDGE_ANCHOR_PAD);
    tx = clamp(a.x, to.x + EDGE_ANCHOR_PAD, to.x + to.w - EDGE_ANCHOR_PAD);
    const my = (sy + ty) / 2; // V-H-V: turn at the vertical midpoint
    pts = [{ x: sx, y: sy }, { x: sx, y: my }, { x: tx, y: my }, { x: tx, y: ty }];
  }

  return { d: roundedPath(pts, EDGE_ELBOW_R), s: { x: sx, y: sy }, t: { x: tx, y: ty }, sSide, tSide };
}

/**
 * Build SVG path data for a polyline with rounded corners. Collinear or
 * zero-length segments collapse to straight `L`s, so a degenerate (straight)
 * route still yields a valid path. Coordinates are rounded to keep `d` compact
 * and the output byte-stable for a given input (determinism).
 */
function roundedPath(pts, radius) {
  if (!pts.length) return '';
  if (pts.length === 1) return `M ${r1(pts[0].x)} ${r1(pts[0].y)}`;
  let d = `M ${r1(pts[0].x)} ${r1(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
    const l1 = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
    const l2 = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
    const rad = Math.min(radius, l1 / 2, l2 / 2);
    const bx = p1.x - ((p1.x - p0.x) / l1) * rad, by = p1.y - ((p1.y - p0.y) / l1) * rad;
    const ax = p1.x + ((p2.x - p1.x) / l2) * rad, ay = p1.y + ((p2.y - p1.y) / l2) * rad;
    d += ` L ${r1(bx)} ${r1(by)} Q ${r1(p1.x)} ${r1(p1.y)} ${r1(ax)} ${r1(ay)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${r1(last.x)} ${r1(last.y)}`;
  return d;
}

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
