// Loading a large schema in pieces.
//
// The danger is not that lazy loading is slow to write — it is that a PARTIAL
// model is indistinguishable from a complete one with fewer tables. Hand a
// partial model to the schema diff and it reports every unloaded table as
// deleted. Most of these tests are about that being impossible.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVELS, emptyModel, isComplete, schemaName, pendingSchemas, prioritySchemas,
  mergeDetail, danglingReferences, requireComplete, describeModel,
  shouldBeLazy, LAZY_THRESHOLD,
  keepLoaded,
} from '../server/lazyModel.js';

/** An outline: schema names known, no columns anywhere. */
const OUTLINE = {
  ...emptyModel('postgres', 'app'),
  schemas: ['public', 'audit', 'staging'],
  tables: [
    { schema: 'public', name: 'orders' },
    { schema: 'audit', name: 'log' },
  ],
  outlineCounts: { total: 1842 },
};

/** A detail load for one schema. */
const PUBLIC_DETAIL = {
  engine: 'postgres',
  database: 'app',
  tables: [
    { schema: 'public', name: 'orders', columns: [{ name: 'id' }], foreignKeys: [] },
    { schema: 'public', name: 'items', columns: [{ name: 'id' }], foreignKeys: [] },
  ],
  routines: [{ schema: 'public', name: 'f' }],
  sequences: [{ schema: 'public', name: 's' }],
};

/* ── completeness ──────────────────────────────────────────────────────── */

test('an outline is not complete', () => {
  assert.equal(isComplete(OUTLINE), false);
  assert.equal(OUTLINE.partial, true);
  assert.deepEqual(LEVELS, ['outline', 'detail']);
});

test('a model becomes complete only when every schema is loaded', () => {
  let m = mergeDetail(OUTLINE, PUBLIC_DETAIL, ['public']);
  assert.equal(isComplete(m), false, 'one of three is not enough');
  m = mergeDetail(m, { tables: [{ schema: 'audit', name: 'log', columns: [] }] }, ['audit']);
  assert.equal(isComplete(m), false);
  m = mergeDetail(m, { tables: [] }, ['staging']);
  assert.equal(isComplete(m), true);
  assert.equal(m.partial, false);
  assert.equal(m.level, 'full');
});

test('a model from a normal full introspection is complete without any of this', () => {
  // Everything built before lazy loading has no loadedSchemas at all, and must
  // not suddenly be treated as partial.
  assert.equal(isComplete({ level: 'full', schemas: ['public'], tables: [] }), true);
  assert.equal(isComplete({ partial: false, schemas: [], tables: [] }), true);
});

test('an empty model is not complete, because nothing is known yet', () => {
  assert.equal(isComplete(emptyModel('postgres', 'app')), false);
  assert.equal(isComplete(null), false);
});

/* ── merging ───────────────────────────────────────────────────────────── */

test('a detail load fills in one schema and leaves the others alone', () => {
  const m = mergeDetail(OUTLINE, PUBLIC_DETAIL, ['public']);
  assert.deepEqual(m.loadedSchemas, ['public']);
  const pub = m.tables.filter((t) => t.schema === 'public');
  assert.equal(pub.length, 2);
  assert.ok(pub.every((t) => t.columns), 'the loaded ones have columns');
  const audit = m.tables.find((t) => t.schema === 'audit');
  assert.ok(audit && !audit.columns, 'the unloaded one is still name-only');
});

test('loading the same schema twice does not double its tables', () => {
  // Appending rather than replacing is the obvious implementation and is wrong:
  // a refresh would double every table in the schema.
  let m = mergeDetail(OUTLINE, PUBLIC_DETAIL, ['public']);
  m = mergeDetail(m, PUBLIC_DETAIL, ['public']);
  assert.equal(m.tables.filter((t) => t.schema === 'public').length, 2);
  assert.deepEqual(m.loadedSchemas, ['public']);
});

test('a reload picks up a table that has since been dropped', () => {
  // Because the schema's tables are replaced, not merged, a table that no
  // longer exists actually disappears.
  let m = mergeDetail(OUTLINE, PUBLIC_DETAIL, ['public']);
  m = mergeDetail(m, { tables: [{ schema: 'public', name: 'orders', columns: [] }] }, ['public']);
  assert.deepEqual(m.tables.filter((t) => t.schema === 'public').map((t) => t.name), ['orders']);
});

test('a detail load does not shrink the list of known schemas', () => {
  // The outline is authoritative about what exists; a detail load knows only
  // about itself, and letting it win would hide every other schema.
  const m = mergeDetail(OUTLINE, { ...PUBLIC_DETAIL, schemas: ['public'] }, ['public']);
  assert.deepEqual(m.schemas, ['public', 'audit', 'staging']);
});

test('routines and sequences are replaced per schema too', () => {
  let m = mergeDetail(OUTLINE, PUBLIC_DETAIL, ['public']);
  assert.equal(m.routines.length, 1);
  m = mergeDetail(m, { tables: [], routines: [], sequences: [] }, ['public']);
  assert.equal(m.routines.length, 0, 'a routine dropped since last load goes away');
});

test('several schemas can be loaded in one call', () => {
  const m = mergeDetail(OUTLINE, {
    tables: [{ schema: 'public', name: 'a', columns: [] }, { schema: 'audit', name: 'b', columns: [] }],
  }, ['public', 'audit']);
  assert.deepEqual(m.loadedSchemas.sort(), ['audit', 'public']);
});

test('merging into nothing produces a usable model', () => {
  const m = mergeDetail(null, PUBLIC_DETAIL, ['public']);
  assert.equal(m.tables.length, 2);
  assert.equal(m.engine, 'postgres');
});

/* ── choosing what to load ─────────────────────────────────────────────── */

test('what is already loaded is not asked for again', () => {
  const m = mergeDetail(OUTLINE, PUBLIC_DETAIL, ['public']);
  assert.deepEqual(pendingSchemas(m, ['public', 'audit']), ['audit']);
  assert.deepEqual(pendingSchemas(m, ['public']), []);
});

test('a repeated request is de-duplicated', () => {
  assert.deepEqual(pendingSchemas(OUTLINE, ['audit', 'audit']), ['audit']);
  assert.deepEqual(pendingSchemas(OUTLINE, []), []);
});

test('the default schema is offered first, not the alphabetical one', () => {
  // On a database with three hundred schemas the one the user means is almost
  // always public/dbo or the one the connection names.
  const m = { schemas: ['zzz', 'audit', 'public', 'aaa'] };
  assert.equal(prioritySchemas(m)[0], 'public');
  assert.deepEqual(prioritySchemas(m).slice(1), ['aaa', 'audit', 'zzz'], 'the rest alphabetical');
  assert.equal(prioritySchemas(m, { defaultSchema: 'audit' })[0], 'audit');
  assert.equal(prioritySchemas({ schemas: ['x', 'dbo'] })[0], 'dbo');
});

test('schemas given as objects work as well as strings', () => {
  assert.equal(schemaName({ name: 'public' }), 'public');
  assert.equal(schemaName('public'), 'public');
  assert.deepEqual(prioritySchemas({ schemas: [{ name: 'b' }, { name: 'public' }] }), ['public', 'b']);
});

/* ── the guard that makes this safe ────────────────────────────────────── */

test('an operation needing everything REFUSES a partial model', () => {
  // This is the whole point. A diff against a partial model reports every
  // unloaded table as deleted and offers to drop them.
  const m = mergeDetail(OUTLINE, PUBLIC_DETAIL, ['public']);
  const r = requireComplete(m, 'A schema comparison');
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing.sort(), ['audit', 'staging']);
  assert.match(r.error, /A schema comparison needs the whole schema/);
  assert.match(r.error, /audit, staging/);
  assert.match(r.error, /silently be missing most of the database/);
});

test('and allows a complete one', () => {
  let m = mergeDetail(OUTLINE, PUBLIC_DETAIL, ['public']);
  m = mergeDetail(m, { tables: [] }, ['audit', 'staging']);
  assert.equal(requireComplete(m, 'Export').ok, true);
});

test('the refusal names only the first few schemas when there are many', () => {
  const many = { ...emptyModel('postgres', 'x'), schemas: Array.from({ length: 20 }, (_, i) => `s${i}`) };
  const r = requireComplete(many, 'Export');
  assert.match(r.error, /…/, 'the list is truncated rather than filling the dialog');
  assert.equal(r.missing.length, 20, 'but the full list is still available to the caller');
});

/* ── dangling references ───────────────────────────────────────────────── */

test('a foreign key into an unloaded schema is reported', () => {
  // The edge is real, but the far table has no columns yet, so the diagram
  // would draw an empty box rather than admit it has not loaded it.
  const m = mergeDetail(OUTLINE, {
    tables: [{
      schema: 'public', name: 'orders', columns: [],
      foreignKeys: [{ columns: ['aid'], refSchema: 'archive', refTable: 'old_orders' }],
    }],
  }, ['public']);
  const dangling = danglingReferences(m);
  assert.equal(dangling.length, 1);
  assert.equal(dangling[0].to.schema, 'archive');
  assert.equal(dangling[0].schemaLoaded, false);
});

test('a reference to a table that IS present is not dangling', () => {
  const m = mergeDetail(OUTLINE, {
    tables: [
      { schema: 'public', name: 'orders', columns: [], foreignKeys: [{ refTable: 'items' }] },
      { schema: 'public', name: 'items', columns: [], foreignKeys: [] },
    ],
  }, ['public']);
  assert.deepEqual(danglingReferences(m), []);
});

test('a reference with no schema is assumed to be in the same one', () => {
  const m = mergeDetail(OUTLINE, {
    tables: [
      { schema: 'public', name: 'a', columns: [], foreignKeys: [{ refTable: 'b' }] },
      { schema: 'public', name: 'b', columns: [], foreignKeys: [] },
    ],
  }, ['public']);
  assert.equal(danglingReferences(m).length, 0);
});

test('dangling detection copes with a model that has nothing in it', () => {
  assert.deepEqual(danglingReferences(null), []);
  assert.deepEqual(danglingReferences({ tables: [] }), []);
});

/* ── when to bother ────────────────────────────────────────────────────── */

test('a small database is loaded whole, because pieces would be worse', () => {
  // A tool that makes you click twice for a ten-table database is worse than
  // one that just loads it.
  assert.equal(shouldBeLazy(10), false);
  assert.equal(shouldBeLazy(LAZY_THRESHOLD), false, 'the threshold itself is not over it');
  assert.equal(shouldBeLazy(LAZY_THRESHOLD + 1), true);
});

test('the choice can be forced either way', () => {
  assert.equal(shouldBeLazy(10, { force: true }), true);
  assert.equal(shouldBeLazy(100000, { force: false }), false);
  assert.equal(shouldBeLazy(50, { threshold: 10 }), true);
});

/* ── the sentence in the header ────────────────────────────────────────── */

test('the description says what is loaded and what is only listed', () => {
  const m = mergeDetail(OUTLINE, PUBLIC_DETAIL, ['public']);
  const s = describeModel(m);
  assert.match(s, /1,842 objects across 3 schemas/);
  assert.match(s, /1 loaded in full, the rest listed by name only/);
});

test('a complete model does not mention loading at all', () => {
  let m = mergeDetail(OUTLINE, PUBLIC_DETAIL, ['public']);
  m = mergeDetail(m, { tables: [] }, ['audit', 'staging']);
  assert.ok(!describeModel(m).includes('loaded in full'));
  assert.equal(describeModel(emptyModel('postgres', 'x')), 'Nothing loaded.');
});

test('a refresh keeps the schemas opened since, and drops those that are gone', () => {
  const t = (schema, name, columns) => ({ schema, name, columns });
  const outline = { schemas: ['a', 'b'], tables: [t('a', 'x', []), t('b', 'y', [])], partial: true, loadedSchemas: [] };
  const fresh = mergeDetail(outline, { tables: [t('a', 'x', ['new'])] }, ['a']);
  const current = { schemas: ['a', 'b', 'gone'], loadedSchemas: ['a', 'b', 'gone'], tables: [t('a', 'x', ['old']), t('b', 'y', ['kept']), t('gone', 'z', ['no'])] };
  const kept = keepLoaded(fresh, current);
  assert.deepEqual(kept.tables.map((x) => [x.name, ...x.columns]).sort(), [['x', 'new'], ['y', 'kept']]);
  assert.equal(isComplete(kept), true);
  assert.equal(keepLoaded(fresh, undefined), fresh);
});
