// The feature map is a promise to the user: every entry must name a real place.
// These keep it from drifting into a list of things that used to exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FEATURE_GROUPS, FEATURE_COUNT, searchFeatures } from '../src/utils/featureCatalog.js';

const ALL = FEATURE_GROUPS.flatMap((g) => g.items);
const TABS = new Set(['learn', 'table', 'diagram', 'sql', 'qb', 'database']);

test('every entry has a name and a real path', () => {
  for (const it of ALL) {
    assert.ok(it.name?.trim(), 'a feature with no name is not findable');
    assert.ok(it.path?.trim(), `${it.name} has no path`);
    // Every path must START at something the user can actually reach. Most are
    // on screen; a few are a server setting or a terminal command, and those
    // must SAY so via `entry` rather than being listed as if they had a button
    // somebody could hunt for.
    if (it.entry) {
      assert.ok(['server', 'cli'].includes(it.entry), `${it.name}: unknown entry "${it.entry}"`);
      assert.match(it.path, /^(Server|Terminal|Sign in)\b/,
        `${it.name}: a non-UI entry should name where it lives`);
    } else {
      assert.match(
        it.path,
        /^(Databases|Table Editor|Diagram|SQL Editor|Query Builder|Learn|Tools|Data grid|Report)\b/,
        `${it.name}: "${it.path}" does not start at a visible entry point`,
      );
    }
  }
});

test('a tab hint always names a perspective that exists', () => {
  for (const it of ALL) {
    if (it.tab) assert.ok(TABS.has(it.tab), `${it.name} points at unknown tab "${it.tab}"`);
  }
});

test('no feature is listed twice', () => {
  const seen = new Set();
  for (const it of ALL) {
    const key = it.name.toLowerCase();
    assert.equal(seen.has(key), false, `"${it.name}" is listed twice`);
    seen.add(key);
  }
});

test('the count matches what is actually in the list', () => {
  assert.equal(FEATURE_COUNT, ALL.length);
  assert.ok(FEATURE_COUNT > 60, 'the catalogue should cover the whole workbench');
});

test('search finds features by name, path and note', () => {
  const byName = searchFeatures('barcode').flatMap((g) => g.items);
  assert.equal(byName.length, 1);
  assert.match(byName[0].name, /Barcodes/);

  // by path fragment
  assert.ok(searchFeatures('Query Builder').flatMap((g) => g.items).length >= 3);
  // by note text — Teradata is named only in the ODBC and JDBC notes, and both
  // genuinely reach it, so both must surface.
  const byNote = searchFeatures('teradata').flatMap((g) => g.items);
  assert.equal(byNote.length, 2);
  assert.deepEqual(byNote.map((f) => f.name.split(' ')[0]).sort(), ['JDBC', 'ODBC']);

  assert.deepEqual(searchFeatures('nothing-like-this'), []);
  assert.equal(searchFeatures('').length, FEATURE_GROUPS.length, 'a blank search shows everything');
});

test('the headline capabilities of each phase are actually listed', () => {
  const names = ALL.map((i) => i.name.toLowerCase()).join(' | ');
  for (const must of [
    'odbc', 'duckdb', 'proxy', 'ssh tunnel', 'production guard',
    'all columns', 'properties rail', 'form view', 'form designer',
    'saved filters', 'column layouts', 'bulk set one column', 'manual-commit transactions',
    'geometry preview', 'report designer', 'barcodes', 'labels layout',
    'query builder writes', 'parquet', 'jdbc', 'foundations track', 'operations track',
  ]) {
    assert.ok(names.includes(must), `"${must}" is built but missing from the feature map`);
  }
});
