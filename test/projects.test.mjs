import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROJECT_FORMAT, PROJECT_KINDS,
  createProject, loadProjects, getProject, renameProject, deleteProject,
  addItem, removeItem, listItems, exportProject, importProject,
} from '../src/utils/projects.js';
import { owns } from '../src/utils/workspaces.js';

// Same awkward API as localStorage (string values, throwing variants) so the
// real one cannot behave differently in the ways that matter here.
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

/** A private window: reading storage throws rather than returning null. */
function throwingStorage() {
  return {
    get length() { return 0; },
    key: () => null,
    getItem: () => { throw new Error('SecurityError'); },
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => {},
  };
}

const file = (project, extra = {}) => JSON.stringify({ format: PROJECT_FORMAT, version: 1, project, ...extra });

test('a project is created, listed, renamed and deleted', () => {
  const s = fakeStorage();
  const p = createProject(s, '  Billing migration  ');
  assert.equal(p.name, 'Billing migration', 'the name is trimmed');
  assert.deepEqual(loadProjects(s).map((x) => x.name), ['Billing migration']);
  assert.equal(getProject(s, p.id).id, p.id);

  renameProject(s, p.id, 'Billing');
  assert.equal(getProject(s, p.id).name, 'Billing');

  deleteProject(s, p.id);
  assert.deepEqual(loadProjects(s), []);
  assert.equal(getProject(s, p.id), null);
});

test('a blank name is refused rather than stored', () => {
  const s = fakeStorage();
  assert.equal(createProject(s, '   '), null, 'a nameless project could never be picked out of the list');
  assert.deepEqual(loadProjects(s), []);
  const p = createProject(s, 'Keep');
  renameProject(s, p.id, '  ');
  assert.equal(getProject(s, p.id).name, 'Keep', 'a blank rename leaves the old name');
});

test('storage that throws is survivable, and a failed save is reported, not faked', () => {
  const s = throwingStorage();
  assert.deepEqual(loadProjects(s), []);
  assert.equal(createProject(s, 'Billing'), null, 'nothing was stored, so nothing is claimed');
  const r = importProject(s, file({ id: 'p1', name: 'Billing', items: [] }));
  assert.equal(r.project, null);
  assert.match(r.errors.join(' '), /storage is full or unavailable/);
});

test('corrupt storage reads as empty instead of throwing', () => {
  assert.deepEqual(loadProjects(fakeStorage({ bbf_projects: 'not json' })), []);
  assert.deepEqual(loadProjects(fakeStorage({ bbf_projects: '{"a":1}' })), []);
  // Entries of the wrong shape are dropped, the sound ones kept.
  const s = fakeStorage({ bbf_projects: JSON.stringify([{ nope: true }, { id: 'p', name: 'Ok', items: [] }]) });
  assert.deepEqual(loadProjects(s).map((p) => p.name), ['Ok']);
});

test('items are added, grouped by kind and removed', () => {
  const s = fakeStorage();
  const p = createProject(s, 'Billing');
  for (const kind of PROJECT_KINDS) addItem(s, p.id, { kind, name: `a ${kind}` });
  const items = listItems(s, p.id);
  assert.deepEqual(items.map((i) => i.kind), [...PROJECT_KINDS]);

  const after = removeItem(s, p.id, items[1].id);
  assert.equal(after.items.length, PROJECT_KINDS.length - 1);
  assert.equal(listItems(s, p.id).length, PROJECT_KINDS.length - 1, 'the removal was persisted');
});

test('an item of an unknown kind, or with no name, is not stored', () => {
  const s = fakeStorage();
  const p = createProject(s, 'Billing');
  assert.equal(addItem(s, p.id, { kind: 'malware', name: 'x' }), null);
  assert.equal(addItem(s, p.id, { kind: 'query', name: '   ' }), null);
  assert.equal(addItem(s, 'no-such-project', { kind: 'query', name: 'x' }), null);
  assert.deepEqual(listItems(s, p.id), []);
});

test('a connection item keeps a reference and a name, never a password', () => {
  const s = fakeStorage();
  const p = createProject(s, 'Billing');
  const updated = addItem(s, p.id, {
    kind: 'connection',
    name: 'shop (prod)',
    payload: { connectionId: 7, host: 'db.internal', password: 'hunter2', ssl: { sslKey: 'k', mode: 'require' } },
  });
  const stored = updated.items[0].payload;
  assert.equal(stored.connectionId, 7);
  assert.equal(stored.host, 'db.internal');
  assert.equal(stored.password, undefined, 'the store must never hold a credential');
  assert.equal(stored.ssl.sslKey, undefined, 'including a nested one');
  assert.equal(stored.ssl.mode, 'require', 'the rest of the payload survives');
  // And therefore an export cannot leak what the store never held.
  assert.ok(!exportProject(getProject(s, p.id)).includes('hunter2'));
});

/* ── Import: the part that reads data from outside the app ─────────────────── */

test('export round-trips through import', () => {
  const a = fakeStorage();
  const p = createProject(a, 'Billing');
  addItem(a, p.id, { kind: 'query', name: 'late invoices', payload: { sql: 'SELECT 1' } });
  addItem(a, p.id, { kind: 'report', name: 'monthly' });

  const b = fakeStorage();
  const { project, errors } = importProject(b, exportProject(getProject(a, p.id)));
  assert.deepEqual(errors, []);
  assert.equal(project.name, 'Billing');
  assert.deepEqual(project.items.map((i) => i.name), ['late invoices', 'monthly']);
  assert.equal(project.items[0].payload.sql, 'SELECT 1');
  assert.equal(loadProjects(b).length, 1, 'and it was actually stored');
});

test('anything that is not a project file is rejected, not stored', () => {
  const cases = [
    ['', /valid JSON/],
    ['{', /valid JSON/],
    ['"just a string"', /bare value/],
    ['[1,2,3]', /bare value/],
    [JSON.stringify({ format: 'something-else', project: { name: 'x', items: [] } }), /Not a bbf-project file/],
    [file(null), /carries no project/],
    [file(['x']), /carries no project/],
    [file({ items: [] }), /no name/],
    [file({ name: '   ', items: [] }), /no name/],
  ];
  for (const [json, expected] of cases) {
    const s = fakeStorage();
    const { project, errors } = importProject(s, json);
    assert.equal(project, null, `should refuse: ${json.slice(0, 40)}`);
    assert.match(errors.join(' '), expected);
    assert.deepEqual(loadProjects(s), [], 'nothing may be stored from a rejected file');
  }
});

test('a hostile item is dropped and said out loud, the sound ones still arrive', () => {
  const s = fakeStorage();
  const { project, errors } = importProject(s, file({
    name: 'Imported',
    items: [
      { kind: 'query', name: 'good', payload: { sql: 'SELECT 1' } },
      { kind: 'rootkit', name: 'bad' },
      'not even an object',
      { kind: 'query' },
    ],
  }));
  assert.deepEqual(project.items.map((i) => i.name), ['good']);
  assert.equal(errors.filter((e) => /Dropped an item/.test(e)).length, 3);
});

test('an imported item cannot smuggle extra fields into the store', () => {
  const s = fakeStorage();
  // Hand-written JSON: JSON.parse keeps "__proto__" as an ordinary own property,
  // which an object literal in this file could not express.
  const { project } = importProject(s, `{"format":"${PROJECT_FORMAT}","project":{"name":"Imported","items":[
    {"kind":"script","name":"nightly","isAdmin":true,"payload":{"__proto__":{"polluted":1},"ok":1}}
  ]}}`);
  assert.deepEqual(Object.keys(project.items[0]).sort(), ['id', 'kind', 'name', 'payload']);
  const payload = project.items[0].payload;
  assert.equal(payload.ok, 1);
  assert.equal(Object.getPrototypeOf(payload), Object.prototype, 'the payload keeps its own prototype');
  assert.equal({}.polluted, undefined);
});

test('an import never carries credentials, however they are nested', () => {
  const s = fakeStorage();
  const { project, errors } = importProject(s, file({
    name: 'Imported',
    items: [{
      kind: 'connection',
      name: 'prod',
      payload: {
        connectionId: 9,
        password: 'hunter2',
        apiKey: 'sk-live-1',
        dsn: 'postgres://u:p@h/db',
        nested: { authToken: 'abc', host: 'db.internal' },
      },
    }],
  }));
  const stored = JSON.stringify(loadProjects(s));
  for (const secret of ['hunter2', 'sk-live-1', 'postgres://u:p@h/db', 'abc']) {
    assert.ok(!stored.includes(secret), `${secret} must not reach storage`);
  }
  assert.equal(project.items[0].payload.nested.host, 'db.internal');
  assert.match(errors.join(' '), /Credentials are never imported/);
});

test('an id collision imports as a new project instead of overwriting one', () => {
  const s = fakeStorage();
  const mine = createProject(s, 'My work');
  addItem(s, mine.id, { kind: 'query', name: 'mine' });

  // A file that claims the id of a project that is already here.
  const { project, errors } = importProject(s, file({ id: mine.id, name: 'Theirs', items: [] }));
  assert.notEqual(project.id, mine.id, 'the import must not take over the existing id');
  assert.match(errors.join(' '), /already uses that id/, 'and must say so');

  const after = loadProjects(s);
  assert.deepEqual(after.map((p) => p.name), ['My work', 'Theirs']);
  assert.deepEqual(listItems(s, mine.id).map((i) => i.name), ['mine'], 'the original is untouched');
});

test('projects are not part of a workspace snapshot', () => {
  // applyWorkspace() removes every owned key a snapshot does not carry, so if a
  // workspace owned bbf_projects, restoring an older workspace would delete
  // every project made since.
  assert.equal(owns('bbf_projects'), false);
});
