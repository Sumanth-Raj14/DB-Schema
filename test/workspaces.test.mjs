import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  owns, ownedKeys, captureWorkspace, applyWorkspace,
  saveWorkspace, loadWorkspaces, deleteWorkspace, openWorkspace, describeWorkspace,
} from '../src/utils/workspaces.js';

// A tiny stand-in for localStorage, with the same awkward API (index access,
// string values) so the real one cannot behave differently in the ways that
// matter here.
function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _dump: () => Object.fromEntries(map),
  };
}

const SESSION = {
  bbf_active_tab: 'sql',
  bbf_erd_notation: 'crowsfoot',
  'bbf_sql_tabs_7': '[{"sql":"SELECT 1"}]',
  'bbf_dash_7': '[{"title":"Revenue"}]',
  bbf_theme: 'dark',                 // NOT owned — a preference, not a workspace
  unrelated_key: 'x',
};

test('a workspace owns session state and nothing else', () => {
  assert.equal(owns('bbf_active_tab'), true);
  assert.equal(owns('bbf_sql_tabs_42'), true);
  assert.equal(owns('bbf_dash_42'), true);
  assert.equal(owns('bbf_theme'), false, 'theme is a preference, not part of a workspace');
  assert.equal(owns('unrelated_key'), false);
});

test('a workspace never owns the list of workspaces', () => {
  // Otherwise saving a workspace captures the other workspaces, and restoring
  // one deletes every workspace created since.
  assert.equal(owns('bbf_workspaces'), false);
  const s = fakeStorage({ ...SESSION });
  saveWorkspace(s, 'first');
  saveWorkspace(s, 'second');
  assert.equal(loadWorkspaces(s).length, 2);
  openWorkspace(s, 'first');
  assert.deepEqual(loadWorkspaces(s).map((w) => w.name), ['first', 'second'],
    'restoring must not remove the other workspace');
});

test('capture takes the owned keys and leaves the rest alone', () => {
  const s = fakeStorage({ ...SESSION });
  const ws = captureWorkspace(s, { connectionId: 7 });
  assert.deepEqual(ownedKeys(s), ['bbf_active_tab', 'bbf_dash_7', 'bbf_erd_notation', 'bbf_sql_tabs_7']);
  assert.equal(ws.keys.bbf_theme, undefined);
  assert.equal(ws.connectionId, 7);
});

test('restoring replaces the session rather than merging into it', () => {
  // The bug worth guarding: a workspace saved with ONE sql tab restoring as
  // that tab PLUS whatever the last session left open.
  const s = fakeStorage({ 'bbf_sql_tabs_7': 'A', bbf_active_tab: 'sql' });
  saveWorkspace(s, 'billing');

  s.setItem('bbf_sql_tabs_9', 'B');          // worked somewhere else afterwards
  s.setItem('bbf_active_tab', 'database');

  const r = openWorkspace(s, 'billing');
  assert.deepEqual(r.removed, ['bbf_sql_tabs_9'], 'the newer connection tabs are cleared');
  assert.equal(s.getItem('bbf_sql_tabs_7'), 'A');
  assert.equal(s.getItem('bbf_active_tab'), 'sql', 'the perspective comes back too');
});

test('restoring never touches a key the workspace does not own', () => {
  const s = fakeStorage({ ...SESSION });
  saveWorkspace(s, 'w');
  s.setItem('bbf_theme', 'light');
  s.setItem('unrelated_key', 'changed');
  openWorkspace(s, 'w');
  assert.equal(s.getItem('bbf_theme'), 'light', 'theme survives a workspace switch');
  assert.equal(s.getItem('unrelated_key'), 'changed');
});

test('a snapshot carrying a key it does not own cannot write it', () => {
  // Defence against a hand-edited or imported workspace writing anywhere.
  const s = fakeStorage({});
  const evil = { name: 'x', keys: { bbf_workspaces: '[]', bbf_theme: 'light', bbf_active_tab: 'sql' } };
  const r = applyWorkspace(evil, s);
  assert.deepEqual(r.written, ['bbf_active_tab']);
  assert.equal(s.getItem('bbf_workspaces'), null);
  assert.equal(s.getItem('bbf_theme'), null);
});

test('saving the same name twice replaces, never duplicates', () => {
  const s = fakeStorage({ bbf_active_tab: 'sql' });
  saveWorkspace(s, 'work');
  s.setItem('bbf_active_tab', 'diagram');
  const list = saveWorkspace(s, 'WORK');                 // same name, different case
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'WORK');
  assert.equal(list[0].keys.bbf_active_tab, 'diagram', 'the newer snapshot wins');
});

test('a blank name is not a save', () => {
  const s = fakeStorage({ bbf_active_tab: 'sql' });
  for (const n of ['', '   ', null, undefined]) {
    assert.deepEqual(saveWorkspace(s, n), [], JSON.stringify(n));
  }
});

test('deleting removes one and keeps the others', () => {
  const s = fakeStorage({ bbf_active_tab: 'sql' });
  saveWorkspace(s, 'a');
  saveWorkspace(s, 'b');
  assert.deepEqual(deleteWorkspace(s, 'a').map((w) => w.name), ['b']);
});

test('opening a name that does not exist returns null, never throws', () => {
  const s = fakeStorage({});
  assert.equal(openWorkspace(s, 'nope'), null);
});

test('corrupt storage reads as no workspaces rather than crashing', () => {
  assert.deepEqual(loadWorkspaces(fakeStorage({ bbf_workspaces: 'not json' })), []);
  assert.deepEqual(loadWorkspaces(fakeStorage({ bbf_workspaces: '{"not":"an array"}' })), []);
  assert.deepEqual(loadWorkspaces(fakeStorage({ bbf_workspaces: '[1,2,null]' })), [],
    'entries without a name are dropped, not surfaced as broken rows');
});

test('the description says what is actually in it', () => {
  const s = fakeStorage({ 'bbf_sql_tabs_1': 'a', 'bbf_sql_tabs_2': 'b', 'bbf_dash_1': 'c' });
  const [ws] = saveWorkspace(s, 'w', { savedAt: '5 Jan' });
  assert.match(describeWorkspace(ws), /2 connections with SQL tabs/);
  assert.match(describeWorkspace(ws), /1 dashboard/);
  assert.match(describeWorkspace(ws), /saved 5 Jan/);
  assert.match(describeWorkspace({ keys: {} }), /no open editors/);
});

test('B17: a workspace also captures bookmarks, recent databases and snippets', () => {
  // Valentina lists these as separate workspace contents. Returning to a line
  // of work with the wrong favourites is returning to the wrong desk.
  const s = fakeStorage({
    bbf_conn_favorites: '[1,2]',
    bbf_conn_recent: '[3]',
    bbf_sql_snippets: '[{"id":"a"}]',
    bbf_import_mappings: '{"t":[]}',
    bbf_cell_formats: '{"t":{"n":{"id":"currency"}}}',
    bbf_theme: 'dark',
  });
  const [ws] = saveWorkspace(s, 'billing');

  for (const k of ['bbf_conn_favorites', 'bbf_conn_recent', 'bbf_sql_snippets',
    'bbf_import_mappings', 'bbf_cell_formats']) {
    assert.ok(Object.prototype.hasOwnProperty.call(ws.keys, k), `${k} should be in the workspace`);
  }
  assert.equal(ws.keys.bbf_theme, undefined, 'theme is still a preference, not workspace state');
});

test('B17: switching workspace swaps the bookmarks rather than merging them', () => {
  const s = fakeStorage({ bbf_conn_favorites: '[1]' });
  saveWorkspace(s, 'first');
  s.setItem('bbf_conn_favorites', '[9,9,9]');
  saveWorkspace(s, 'second');

  openWorkspace(s, 'first');
  assert.equal(s.getItem('bbf_conn_favorites'), '[1]');
  openWorkspace(s, 'second');
  assert.equal(s.getItem('bbf_conn_favorites'), '[9,9,9]');
});
