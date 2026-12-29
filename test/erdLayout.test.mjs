// ERD layout. The orientation pass is the difference between a diagram that
// fills the screen and one that reads as a few lonely cards in empty space,
// so it is asserted on numbers rather than eyeballed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutSchema, nodeSize, visibleColumns, nodeId, edgePath, rowOffset, HEADER_H, ROW_H, MAX_VISIBLE_ROWS } from '../src/utils/erdLayout.js';

const col = (name, extra = {}) => ({ name, type: 'INTEGER', ...extra });
const table = (name, cols) => ({ schema: 'main', name, columns: cols });

const CHAIN = [
  table('categories', [col('id', { isPk: true }), col('name')]),
  table('products', [col('id', { isPk: true }), col('category_id', { isFk: true }), col('name'), col('price')]),
  table('order_items', [col('id', { isPk: true }), col('order_id', { isFk: true }), col('product_id', { isFk: true }), col('qty')]),
  table('orders', [col('id', { isPk: true }), col('customer_id', { isFk: true }), col('total')]),
  table('customers', [col('id', { isPk: true }), col('email', { isUnique: true }), col('name'), col('city')]),
];
const EDGES = [
  ['products', 'categories'], ['order_items', 'products'],
  ['order_items', 'orders'], ['orders', 'customers'],
].map(([a, b]) => ({ fromSchema: 'main', fromTable: a, toSchema: 'main', toTable: b }));

test('a chain of tables lays out wide, not on a diagonal', () => {
  const { bounds } = layoutSchema(CHAIN, EDGES);
  // A force pass has no preferred direction and used to emit a diagonal, whose
  // bounding box is nearly square — that is what made the canvas look empty.
  const aspect = bounds.w / bounds.h;
  assert.ok(aspect > 2, `expected a landscape layout, got ${Math.round(bounds.w)}x${Math.round(bounds.h)} (aspect ${aspect.toFixed(2)})`);
});

test('layout is deterministic — the same schema always draws the same', () => {
  const a = JSON.stringify(layoutSchema(CHAIN, EDGES).positions);
  const b = JSON.stringify(layoutSchema(CHAIN, EDGES).positions);
  assert.equal(a, b);
});

test('every table gets a position, and none overlap', () => {
  const { positions } = layoutSchema(CHAIN, EDGES);
  assert.equal(Object.keys(positions).length, CHAIN.length);
  const boxes = Object.values(positions);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]; const b = boxes[j];
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      assert.equal(overlap, false, 'two table cards overlap');
    }
  }
});

test('display mode decides which columns a card shows', () => {
  const t = CHAIN[4]; // customers: id (pk), email (unique), name, city
  assert.deepEqual(visibleColumns(t, 'all').map((c) => c.name), ['id', 'email', 'name', 'city']);
  assert.deepEqual(visibleColumns(t, 'keys').map((c) => c.name), ['id', 'email']);
  assert.deepEqual(visibleColumns(t, 'entity'), []);
  assert.deepEqual(visibleColumns(t).map((c) => c.name), ['id', 'email', 'name', 'city'], 'default is all');
});

test('a card shrinks with the display mode, so the diagram re-packs', () => {
  const t = CHAIN[4];
  const all = nodeSize(t, 'all').h;
  const keys = nodeSize(t, 'keys').h;
  const entity = nodeSize(t, 'entity').h;
  assert.ok(keys < all, 'keys-only must be shorter than all-columns');
  assert.ok(entity < keys, 'entity-only must be shortest');
});

test('keys-only produces a genuinely tighter diagram', () => {
  const all = layoutSchema(CHAIN, EDGES, { displayMode: 'all' }).bounds;
  const keys = layoutSchema(CHAIN, EDGES, { displayMode: 'keys' }).bounds;
  assert.ok(keys.w * keys.h < all.w * all.h, 'switching to keys-only should shrink the canvas');
});

test('a single table and an empty schema do not crash', () => {
  assert.deepEqual(layoutSchema([], []).positions, {});
  const one = layoutSchema([CHAIN[0]], []);
  assert.equal(Object.keys(one.positions).length, 1);
});

test('node ids stay unique across schemas with the same table name', () => {
  assert.notEqual(nodeId('main', 'orders'), nodeId('sales', 'orders'));
  assert.equal(nodeId('main', 'orders'), nodeId('main', 'orders'));
});

const at = (x, y, w = 232, h = 200) => ({ x, y, w, h });
const numbers = (d) => d.match(/-?[\d.]+/g).map(Number);

test('a line meets the row of its column, whatever the card shows', () => {
  const t = table('orders', [col('id', { isPk: true }), col('note'), col('Customer_Id', { isFk: true })]);
  assert.equal(rowOffset(t, 'customer_id'), HEADER_H + 2.5 * ROW_H, 'names compare without case');
  assert.equal(rowOffset(t, 'customer_id', 'keys'), HEADER_H + 1.5 * ROW_H, 'hidden columns take no room');
  assert.equal(rowOffset(t, 'customer_id', 'entity'), HEADER_H / 2, 'no columns: the header');
  assert.equal(rowOffset(t, 'gone'), HEADER_H / 2);
  const long = table('wide', Array.from({ length: 30 }, (_, i) => col(`c${i}`)));
  assert.equal(rowOffset(long, 'c29'), HEADER_H + (MAX_VISIBLE_ROWS + 0.5) * ROW_H, 'a column under "+N more" ends at that row');
});

test('a line leaves and arrives on the facing sides, without passing under either table', () => {
  for (const [from, to, sides] of [[at(0, 0), at(400, 90), ['right', 'left']], [at(400, 90), at(0, 0), ['left', 'right']]]) {
    const g = edgePath(from, to, { sy: 45, ty: 67 });
    assert.deepEqual([g.sSide, g.tSide], sides);
    assert.deepEqual([g.s.y, g.t.y], [from.y + 45, to.y + 67]);
    const xs = numbers(g.d).filter((_, i) => i % 2 === 0);
    assert.ok(Math.min(...xs) >= 232 && Math.max(...xs) <= 400, g.d);
  }
});

test('two tables close together get smaller markers that do not run into each other', () => {
  const g = edgePath(at(0, 0), at(232 + 16, 0), { sy: 45, ty: 67 });
  assert.ok(g.k < 0.5, `markers at ${g.k}`);
  assert.ok(15 * g.k * 2 < 16, 'a marker is 15 long at full size, and there are two');
  assert.equal(edgePath(at(0, 0), at(500, 0)).k, 1, 'full size where there is room');
});

test('stacked tables, and a table that refers to itself, get a loop beside them', () => {
  const stacked = edgePath(at(0, 0), at(20, 300), { sy: 45, ty: 45 });
  assert.equal(stacked.sSide, stacked.tSide);
  for (const side of ['left', 'right']) {
    const own = edgePath(at(0, 0), at(0, 0), { sy: 89, ty: 45, side });
    assert.deepEqual([own.sSide, own.tSide], [side, side]);
    const xs = numbers(own.mid).filter((_, i) => i % 2 === 0);
    assert.ok(side === 'left' ? Math.max(...xs) < 0 : Math.min(...xs) > 232, own.mid);
  }
  const sameRow = edgePath(at(0, 0), at(0, 0), { sy: 45, ty: 45 });
  assert.ok(Math.abs(sameRow.s.y - sameRow.t.y) >= 14, 'both ends on one row still leave a visible loop');
});
