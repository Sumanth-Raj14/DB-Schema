// Scoping snippets to engines (gate B16).
//
// Two failures this exists to prevent, in order of how much damage they do:
//
//   1. an upgrade that empties everyone's snippet library, because snippets
//      saved before scoping existed carry no `engines` field and a strict
//      filter reads that as "applies nowhere";
//   2. a snippet that vanishes with no explanation, which the user reads as
//      lost data rather than as a filter they can turn off. Hence the count of
//      what is hidden.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_SNIPPETS, matchPrefix, appliesTo, snippetsFor, hiddenCount,
  loadSnippets, saveSnippet, allSnippets,
} from '../src/utils/snippets.js';

const PG = { id: 'u_pg', prefix: 'pg', label: 'Postgres only', body: 'SELECT 1', engines: ['postgres'] };
const MY = { id: 'u_my', prefix: 'my', label: 'MySQL only', body: 'SELECT 1', engines: ['mysql'] };
const BOTH = { id: 'u_both', prefix: 'both', label: 'Either', body: 'SELECT 1', engines: ['postgres', 'mysql'] };
const ANY = { id: 'u_any', prefix: 'any', label: 'Unscoped', body: 'SELECT 1' };
const SAMPLE = [PG, MY, BOTH, ANY];

/* ── the default, which is the whole back-compatibility story ──────────── */

test('a snippet with no engines field is visible on every engine', () => {
  for (const engine of ['postgres', 'mysql', 'sqlite', 'oracle', 'mssql']) {
    assert.ok(appliesTo(engine, ANY), `should apply on ${engine}`);
  }
});

test('an empty engines array also means everywhere, not nowhere', () => {
  // A form that writes `engines: []` when the box is left blank must not be a
  // way to hide a snippet from every connection.
  assert.ok(appliesTo('postgres', { ...ANY, engines: [] }));
  assert.equal(snippetsFor('postgres', [{ ...ANY, engines: [] }]).length, 1);
});

test('a shipped snippet without an engine is visible on every engine, one with an engine only there', () => {
  const general = BUILTIN_SNIPPETS.filter((s) => !s.engines).map((s) => s.id);
  assert.ok(general.length >= 12);
  for (const engine of ['mysql', 'sqlite', 'mssql', 'oracle', 'duckdb']) {
    assert.deepEqual(snippetsFor(engine, BUILTIN_SNIPPETS).map((s) => s.id), general);
  }
  const extra = (engine) => snippetsFor(engine, BUILTIN_SNIPPETS).filter((s) => s.engines).map((s) => s.id);
  assert.deepEqual(extra('timescaledb'), ['bucket']);
  assert.deepEqual(extra('questdb'), ['sample', 'latest']);
  assert.deepEqual(extra('influxdb'), ['groupby', 'flux']);
  assert.deepEqual(extra('victoriametrics'), ['rate', 'avgover']);
});

/* ── filtering ─────────────────────────────────────────────────────────── */

test('scoping hides the snippets written for another engine', () => {
  assert.deepEqual(snippetsFor('postgres', SAMPLE).map((s) => s.id), ['u_pg', 'u_both', 'u_any']);
  assert.deepEqual(snippetsFor('mysql', SAMPLE).map((s) => s.id), ['u_my', 'u_both', 'u_any']);
});

test('an engine named in no scope keeps only the unscoped snippets', () => {
  assert.deepEqual(snippetsFor('sqlite', SAMPLE).map((s) => s.id), ['u_any']);
});

test('an engine TYPE works as well as a kind, on the snippet and the query', () => {
  // The call site usually holds the connection's type ('supabase'), not the
  // wire kind ('postgres'); matching the wrong one of the two has broken this
  // codebase before.
  assert.ok(appliesTo('supabase', PG));
  assert.ok(appliesTo('mariadb', MY));
  assert.ok(appliesTo('postgres', { ...PG, engines: ['postgresql'] }));
  assert.ok(!appliesTo('mariadb', PG));
});

test('scoping is case- and whitespace-insensitive', () => {
  assert.ok(appliesTo('POSTGRES', { ...PG, engines: [' Postgres '] }));
});

/* ── saying what was hidden ────────────────────────────────────────────── */

test('hiddenCount reports exactly what the filter removed', () => {
  assert.equal(hiddenCount('postgres', SAMPLE), 1);   // the MySQL one
  assert.equal(hiddenCount('mysql', SAMPLE), 1);      // the Postgres one
  assert.equal(hiddenCount('sqlite', SAMPLE), 3);     // all three scoped ones
  assert.equal(hiddenCount('', SAMPLE), 0);
});

test('visible plus hidden always accounts for every snippet', () => {
  for (const engine of ['postgres', 'mysql', 'sqlite', '', 'nonsense']) {
    assert.equal(snippetsFor(engine, SAMPLE).length + hiddenCount(engine, SAMPLE), SAMPLE.length);
  }
});

/* ── an empty picker reads as broken ───────────────────────────────────── */

test('no connection yet shows everything rather than nothing', () => {
  for (const engine of [undefined, null, '', '   ']) {
    assert.deepEqual(snippetsFor(engine, SAMPLE).map((s) => s.id), SAMPLE.map((s) => s.id));
    assert.equal(hiddenCount(engine, SAMPLE), 0);
  }
});

test('an engine this build does not model shows everything rather than nothing', () => {
  // A connection type we cannot name gives no basis to judge a scope, and a
  // blank picker would be read as the feature being broken.
  assert.deepEqual(snippetsFor('frobinator', SAMPLE).map((s) => s.id), SAMPLE.map((s) => s.id));
  assert.equal(hiddenCount('frobinator', SAMPLE), 0);
});

test('a scope naming only unknown engines leaves the snippet visible, not lost', () => {
  const typo = { ...ANY, engines: ['postgrez'] };
  assert.ok(appliesTo('postgres', typo), 'a typo must not hide a snippet everywhere');
});

/* ── composing with the prefix search ──────────────────────────────────── */

test('matchPrefix searches whatever set it is given, including a scoped one', () => {
  const visible = snippetsFor('mysql', SAMPLE);
  assert.deepEqual(matchPrefix('my', visible).map((s) => s.id), ['u_my']);
  // The Postgres-only one is searchable unscoped and gone once scoped out.
  assert.deepEqual(matchPrefix('pg', SAMPLE).map((s) => s.id), ['u_pg']);
  assert.deepEqual(matchPrefix('pg', visible), []);
});

/* ── saved snippets ────────────────────────────────────────────────────── */

function withStorage(fn, seed = null) {
  const store = new Map();
  if (seed !== null) store.set('bbf_sql_snippets', JSON.stringify(seed));
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try { return fn(store); } finally { delete globalThis.localStorage; }
}

test('snippets saved before this change still load and still appear everywhere', () => {
  // Written exactly as the old saveSnippet wrote them: no engines field.
  const old = [
    { id: 'u_mine', prefix: 'mine', label: 'Mine', body: 'SELECT ${x}' },
    { id: 'u_sel', prefix: 'sel', label: 'My own sel', body: 'SELECT 1' },
  ];
  withStorage(() => {
    assert.deepEqual(loadSnippets().map((s) => s.id), ['u_mine', 'u_sel']);
    for (const engine of ['postgres', 'mysql', 'sqlite', '']) {
      const visible = snippetsFor(engine, allSnippets());
      assert.ok(visible.some((s) => s.id === 'u_mine'), `u_mine missing on ${engine}`);
      assert.equal(visible.filter((s) => !s.engines).length, allSnippets().filter((s) => !s.engines).length, `nothing hidden on ${engine}`);
    }
  }, old);
});

test('a saved scope round-trips and then filters', () => {
  withStorage(() => {
    saveSnippet({ prefix: 'pgonly', body: 'SELECT 1', engines: ['postgres'] });
    assert.deepEqual(loadSnippets()[0].engines, ['postgres']);
    assert.ok(snippetsFor('postgres', loadSnippets()).length === 1);
    assert.ok(snippetsFor('mysql', loadSnippets()).length === 0);
    assert.equal(hiddenCount('mysql', loadSnippets()), 1);
  });
});

test('saving with no scope stores no engines field at all', () => {
  // Byte-identical to a pre-scoping snippet, so round-tripping through the
  // editor cannot quietly rewrite everybody's library.
  withStorage(() => {
    saveSnippet({ prefix: 'plain', body: 'SELECT 1' });
    saveSnippet({ prefix: 'blanked', body: 'SELECT 1', engines: [] });
    for (const s of loadSnippets()) {
      assert.ok(!('engines' in s), `${s.prefix} should carry no engines field`);
    }
  });
});

test('a scope given as text or as engine types is stored as kinds', () => {
  // The field is free text in the form and arbitrary in an imported workspace.
  withStorage(() => {
    saveSnippet({ prefix: 'a', body: 'x', engines: 'postgresql, mariadb' });
    saveSnippet({ prefix: 'b', body: 'x', engines: ['supabase', 'neon'] });
    const [a, b] = loadSnippets();
    assert.deepEqual(a.engines, ['postgres', 'mysql']);
    assert.deepEqual(b.engines, ['postgres'], 'duplicates collapse to one kind');
  });
});

test('an editing round-trip of a saved snippet keeps its scope', () => {
  withStorage(() => {
    saveSnippet({ prefix: 'keep', body: 'v1', engines: ['mysql'] });
    const existing = loadSnippets()[0];
    saveSnippet({ ...existing, body: 'v2' });
    const after = loadSnippets();
    assert.equal(after.length, 1, 'edited, not duplicated');
    assert.deepEqual(after[0].engines, ['mysql']);
    assert.equal(after[0].body, 'v2');
  });
});
