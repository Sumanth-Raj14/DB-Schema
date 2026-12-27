import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateDbHtmlDocs, analyzeDocs, anchorId } from '../src/utils/dbDocsGenerate.js';

/* ---------------- fixture ---------------- */

const col = (name, o = {}) => ({
  name,
  type: o.type || 'integer',
  rawType: o.type || 'integer',
  nullable: o.nullable !== false,
  default: o.default ?? null,
  isPk: !!o.isPk,
  isFk: !!o.isFk,
  isUnique: !!o.isUnique,
  isAutoIncrement: !!o.ai,
  comment: o.comment ?? null,
});

const tbl = (name, columns, o = {}) => ({
  name,
  schema: o.schema || 'main',
  kind: o.kind || 'table',
  columns,
  primaryKey: o.pk ?? columns.filter((c) => c.isPk).map((c) => c.name),
  foreignKeys: o.fks || [],
  indexes: o.indexes || [],
  uniques: o.uniques || [],
  checks: o.checks || [],
  rowCount: o.rowCount ?? null,
  comment: o.comment ?? null,
  definition: o.definition ?? null,
});

const customers = tbl('customers', [
  col('id', { isPk: true, nullable: false, ai: true }),
  col('name', { type: 'text', nullable: false }),
  col('email', { type: 'text', comment: 'LIVE_COL_COMMENT' }),
], { comment: 'LIVE_TBL_COMMENT', indexes: [{ name: 'ix_email', columns: ['email'], unique: true, primary: false }] });

const orders = tbl('orders', [
  col('id', { isPk: true, nullable: false }),
  col('customer_id', { nullable: false, isFk: true }),   // declared FK → NOT implied
  col('product_id'),                                     // implied FK → products
  col('userId'),                                         // implied FK (camelCase) → users
  col('note', { type: 'text' }),
], {
  fks: [{ name: 'fk_orders_cust', columns: ['customer_id'], refSchema: null, refTable: 'customers', refColumns: ['id'], onDelete: 'CASCADE', onUpdate: null }],
  checks: [{ name: 'ck_qty', definition: 'CHECK (qty > 0)' }],
});

const products = tbl('products', [
  col('id', { isPk: true, nullable: false }),
  col('name', { type: 'text', nullable: false }),
  col('price', { type: 'real' }),
]);

const users = tbl('users', [
  col('id', { isPk: true, nullable: false }),
  col('email', { type: 'text' }),
]);

// Anomalies: no PK, orphan, and 3/4 = 75% nullable.
const logs = tbl('logs', [
  col('message', { type: 'text' }),
  col('level', { type: 'text' }),
  col('ts', { type: 'text' }),
  col('source', { type: 'text', nullable: false }),
]);

// Orphan control with a PK and 0% nullable: orphan only, nothing else.
const settings = tbl('settings', [
  col('key', { type: 'text', isPk: true, nullable: false }),
  col('value', { type: 'text', nullable: false }),
]);

// View with no PK and all-nullable columns: must be ignored by analyzeDocs.
const orderSummary = tbl('order_summary', [col('total', { type: 'real' })], { kind: 'view', definition: 'SELECT 1' });

const flat = [customers, orders, products, users, logs, settings, orderSummary];

const model = {
  engine: 'sqlite',
  database: 'shop',
  generatedAt: 1750000000000,
  schemas: [{ name: 'main', tables: [customers, orders, products, users, logs, settings], views: [orderSummary] }],
};

/* ---------------- analyzeDocs ---------------- */

test('analyzeDocs: noPk flags only PK-less tables, never views', () => {
  const a = analyzeDocs(flat);
  assert.deepEqual(a.noPk, ['logs']);
});

test('analyzeDocs: orphans = zero declared FKs in or out', () => {
  const a = analyzeDocs(flat);
  assert.ok(a.orphans.includes('settings'));
  assert.ok(a.orphans.includes('logs'));
  assert.ok(!a.orphans.includes('customers')); // referenced by orders
  assert.ok(!a.orphans.includes('orders'));    // has an outgoing FK
  assert.ok(!a.orphans.includes('order_summary')); // view, ignored
});

test('analyzeDocs: implied FKs via x_id/xId heuristic; declared FK is a negative', () => {
  const a = analyzeDocs(flat);
  assert.deepEqual(a.impliedFks, [
    { table: 'orders', column: 'product_id', refTable: 'products', refColumn: 'id' },
    { table: 'orders', column: 'userId', refTable: 'users', refColumn: 'id' },
  ]);
  // customer_id is covered by a declared FK → never implied.
  assert.ok(!a.impliedFks.some((f) => f.column === 'customer_id'));
});

test('analyzeDocs: implied FK requires the target to have a PK', () => {
  const noPkTarget = tbl('tag', [col('label', { type: 'text' })]); // no PK
  const src = tbl('posts', [col('id', { isPk: true, nullable: false }), col('tag_id')]);
  const a = analyzeDocs([noPkTarget, src]);
  assert.deepEqual(a.impliedFks, []);
});

test('analyzeDocs: nullableHeavy = strictly more than 60% nullable columns', () => {
  const a = analyzeDocs(flat);
  assert.deepEqual(a.nullableHeavy, [{ table: 'logs', pct: 75 }]); // orders is exactly 60% → excluded
});

test('analyzeDocs: non-anomalous control appears in no list', () => {
  const a = analyzeDocs(flat);
  assert.ok(!a.noPk.includes('customers'));
  assert.ok(!a.orphans.includes('customers'));
  assert.ok(!a.impliedFks.some((f) => f.table === 'customers'));
  assert.ok(!a.nullableHeavy.some((t) => t.table === 'customers'));
});

/* ---------------- generateDbHtmlDocs ---------------- */

test('header counts and analysis section render', () => {
  const html = generateDbHtmlDocs(model);
  assert.ok(html.startsWith('<!doctype html>'));
  assert.ok(html.includes('shop'));
  assert.ok(html.includes('sqlite'));
  assert.ok(html.includes('Foreign keys'));
  assert.ok(html.includes('id="analysis"'));
  assert.ok(html.includes('Implied foreign keys'));
  assert.ok(html.includes('Nullable-heavy tables'));
});

test('every fragment href resolves to an id in the document (FK/anchor consistency)', () => {
  const html = generateDbHtmlDocs(model);
  const ids = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const hrefs = [...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length > 0);
  for (const h of hrefs) assert.ok(ids.has(h), `dangling anchor #${h}`);
  // Declared FK links from orders to customers, and reverse "Referenced by" link back.
  assert.ok(html.includes(`href="#${anchorId('main', 'customers')}"`));
  assert.ok(html.includes(`href="#${anchorId('main', 'orders')}"`));
  // Implied FK in analysis links to products.
  assert.ok(html.includes(`href="#${anchorId('main', 'products')}"`));
});

test('overlay descriptions win over live comments', () => {
  const overlay = {
    tables: {
      customers: { description: 'OVERLAY_TBL_DESC', columns: { email: 'OVERLAY_COL_DESC' } },
    },
  };
  const withOverlay = generateDbHtmlDocs(model, { overlay });
  assert.ok(withOverlay.includes('OVERLAY_TBL_DESC'));
  assert.ok(withOverlay.includes('OVERLAY_COL_DESC'));
  assert.ok(!withOverlay.includes('LIVE_TBL_COMMENT'));
  assert.ok(!withOverlay.includes('LIVE_COL_COMMENT'));
  // Without an overlay the live comments show.
  const plain = generateDbHtmlDocs(model);
  assert.ok(plain.includes('LIVE_TBL_COMMENT'));
  assert.ok(plain.includes('LIVE_COL_COMMENT'));
});

test('all interpolations are escaped (hostile table name, comment, check)', () => {
  const evilName = '<script>alert(1)</script>';
  const evil = tbl(evilName, [col('id', { isPk: true, nullable: false, comment: '<img src=x onerror=alert(2)>' })], {
    comment: '<b>bold "live"</b>',
    checks: [{ name: null, definition: "CHECK (a < 1 AND b > '<x>')" }],
  });
  const html = generateDbHtmlDocs({ engine: 'sqlite', database: 'e', schemas: [{ name: 'main', tables: [evil], views: [] }] });
  assert.ok(!html.includes(evilName), 'raw table name leaked');
  assert.ok(!html.includes('<img src=x'), 'raw column comment leaked');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'));
  assert.ok(html.includes('CHECK (a &lt; 1 AND b &gt; &#39;&lt;x&gt;&#39;)'));
});

test('output is fully self-contained (nothing is fetched)', () => {
  const html = generateDbHtmlDocs(model);
  // The point is that opening this file offline, years later, renders fully.
  // The SVG namespace is an identifier, not a resource — browsers never fetch
  // it — so the check is on things that actually cause a request.
  const withoutNs = html.split('http://www.w3.org/2000/svg').join('');
  assert.ok(!withoutNs.includes('http://'), 'an http: URL would be a fetch');
  assert.ok(!withoutNs.includes('https://'), 'an https: URL would be a fetch');
  // Belt and braces: no tag that can pull a remote resource.
  assert.equal(/<script\s+src|<link\s+rel="stylesheet"|<img\s|@import|<iframe/.test(html), false);
});
