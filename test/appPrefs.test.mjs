import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPrefs, setPref, sslPathHints, DEFAULT_PREFS } from '../src/utils/appPrefs.js';

// Storage can throw, not merely return null: a private window or blocked site
// data makes localStorage raise on access. Preferences must never be the reason
// the app fails to start, so every case below checks it degrades to defaults.

function fakeStorage(initial = {}, { throwOnGet = false, throwOnSet = false } = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => { if (throwOnGet) throw new Error('blocked'); return map.has(k) ? map.get(k) : null; },
    setItem: (k, v) => { if (throwOnSet) throw new Error('quota'); map.set(k, String(v)); },
    _dump: () => Object.fromEntries(map),
  };
}

test('an empty store returns the documented defaults', () => {
  assert.deepEqual(loadPrefs(fakeStorage()), { ...DEFAULT_PREFS });
});

test('a saved preference wins over its default', () => {
  const s = fakeStorage();
  setPref(s, 'showExampleSnippets', false);
  assert.equal(loadPrefs(s).showExampleSnippets, false);
  assert.equal(loadPrefs(s).showSslPathHints, true, 'the others keep their defaults');
});

test('storage that throws on read degrades to defaults instead of crashing', () => {
  assert.deepEqual(loadPrefs(fakeStorage({}, { throwOnGet: true })), { ...DEFAULT_PREFS });
});

test('storage that throws on write does not propagate', () => {
  const s = fakeStorage({}, { throwOnSet: true });
  assert.doesNotThrow(() => setPref(s, 'showExampleSnippets', false));
});

test('corrupt stored JSON reads as defaults', () => {
  for (const raw of ['not json', '[]', 'null', '42', '"text"']) {
    assert.deepEqual(loadPrefs(fakeStorage({ bbf_app_prefs: raw })), { ...DEFAULT_PREFS }, raw);
  }
});

test('a stored value of the wrong type is ignored, not coerced', () => {
  // The failure this prevents: a boolean stored as the string "false", which is
  // truthy, silently inverting the preference forever.
  const s = fakeStorage({ bbf_app_prefs: JSON.stringify({ showExampleSnippets: 'false' }) });
  assert.equal(loadPrefs(s).showExampleSnippets, true);
});

test('an unknown key is not stored', () => {
  const s = fakeStorage();
  setPref(s, 'notARealPreference', true);
  assert.equal(loadPrefs(s).notARealPreference, undefined);
  assert.ok(!JSON.stringify(s._dump()).includes('notARealPreference'));
});

test('setPref returns the full preference set, so a caller can use it directly', () => {
  const s = fakeStorage();
  const after = setPref(s, 'showSslPathHints', false);
  assert.deepEqual(after, { ...DEFAULT_PREFS, showSslPathHints: false });
});

/* ── SSL hints ─────────────────────────────────────────────────────────────── */

test('PostgreSQL hints name the real per-user default locations', () => {
  const unix = sslPathHints('postgres');
  assert.match(unix.key, /\.postgresql\/postgresql\.key$/);
  assert.match(unix.ca, /\.postgresql\/root\.crt$/);
  const win = sslPathHints('postgres', 'win');
  assert.match(win.key, /APPDATA/);
  assert.notEqual(win.key, unix.key, 'the platforms differ');
});

test('an engine with no convention returns null rather than inventing one', () => {
  // A made-up path is worse than none: it sends the user looking for a file
  // that was never going to be there.
  assert.equal(sslPathHints('sqlite'), null);
  assert.equal(sslPathHints('mssql'), null);
  assert.equal(sslPathHints(''), null);
  assert.equal(sslPathHints(undefined), null);
});

test('every hint set is complete', () => {
  for (const kind of ['postgres', 'mysql']) {
    for (const platform of ['unix', 'win']) {
      const h = sslPathHints(kind, platform);
      for (const field of ['note', 'ca', 'cert', 'key']) {
        assert.ok(h[field], `${kind}/${platform} missing ${field}`);
      }
    }
  }
});
