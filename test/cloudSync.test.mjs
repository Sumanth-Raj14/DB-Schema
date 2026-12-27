// X4: two computers kept the same through one file in a cloud-synced folder.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { forgetSync, merge, parseSyncFile, syncWith } from '../src/utils/cloudSync.js';
import { loadSnippets, saveSnippet, deleteSnippet } from '../src/utils/snippets.js';
import { loadBookmarks, toggleBookmark } from '../src/utils/objectFilter.js';

let cloud;
const file = { read: async () => cloud, write: async (t) => { cloud = t; } };
/** A computer: its own browser storage and its own connection store. */
function computer(firstId) {
  const data = new Map();
  const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
  let id = firstId;
  const pc = {
    connections: [],
    add(c) { pc.connections.push({ id: id++, ...c }); return pc.connections.at(-1).id; },
    api: {
      getConnections: async () => ({ connections: pc.connections }),
      importConnections: async (doc) => { doc.connections.forEach((c) => pc.add(c)); return { success: true }; },
    },
    use(fn) { globalThis.localStorage = storage; return fn?.(); },
    sync() { pc.use(); return syncWith(file, pc.api); },
  };
  return pc;
}
const prefixes = () => loadSnippets().map((s) => s.prefix).sort();
let a; let b;
beforeEach(() => { cloud = ''; a = computer(1); b = computer(50); });

test('snippets, bookmarks and connections reach the other computer, without passwords', async () => {
  a.use(() => saveSnippet({ prefix: 'top', body: 'SELECT 1' }));
  const id = a.add({ name: 'Shop', type: 'postgresql', host: 'db', port: 5432, password: 'hunter2', init_sql: 'SET x', driver_props: 'token=hunter2', hasPassword: true });
  a.use(() => toggleBookmark(id, { schema: 'public', name: 'orders', type: 'table' }));
  await a.sync();
  assert.ok(!cloud.includes('hunter2') && !cloud.includes('init_sql'));
  const r = await b.sync();
  assert.equal(r.addedConnections, 1);
  assert.deepEqual(b.connections, [{ id: 50, name: 'Shop', type: 'postgresql', host: 'db', port: 5432 }]);
  assert.deepEqual(prefixes(), ['top']);
  assert.deepEqual(loadBookmarks().map((x) => [x.connectionId, x.id]), [[50, '50::public::orders']], 'tied to this computer\'s own connection');
});

test('edits and deletions travel; an edit beats a deletion; two edits are both kept', async () => {
  a.use(() => { for (const p of ['edit', 'gone', 'fight', 'saved']) saveSnippet({ prefix: p, body: '1' }); });
  await a.sync(); await b.sync();
  b.use(() => { saveSnippet({ prefix: 'edit', body: '2' }); deleteSnippet('u_gone'); saveSnippet({ prefix: 'fight', body: 'B' }); deleteSnippet('u_saved'); });
  await b.sync();
  a.use(() => { saveSnippet({ prefix: 'fight', body: 'A' }); saveSnippet({ prefix: 'saved', body: 'still wanted' }); });
  const r = await a.sync();
  assert.equal(r.conflicts, 1);
  const of = () => Object.fromEntries(loadSnippets().map((s) => [s.prefix, s.body]));
  const want = { edit: '2', fight: 'A', fight_2: 'B', saved: 'still wanted' };
  assert.deepEqual(of(), want);
  await b.sync();
  assert.deepEqual(of(), want);
  const settled = cloud;
  await a.sync(); await b.sync();
  assert.equal(JSON.parse(cloud).snippets.length, JSON.parse(settled).snippets.length, 'it settles');
});

test('a connection deleted here does not return, and one refused here is not lost', async () => {
  a.add({ name: 'Old', type: 'mysql' }); a.add({ name: 'Keep', type: 'mysql' });
  await a.sync(); await b.sync();
  a.connections = a.connections.filter((c) => c.name !== 'Old');
  await a.sync();
  assert.deepEqual(a.connections.map((c) => c.name), ['Keep']);

  const c = computer(90);
  c.api.importConnections = async () => ({ success: false, error: 'Only an administrator can do this on a shared server.' });
  for (let i = 0; i < 2; i++) {
    const r = await c.sync();
    assert.match(r.connectionError, /administrator/);
    assert.deepEqual(JSON.parse(cloud).connections.map((x) => x.name), ['Keep']);
  }
});

test('a bookmark for a connection this computer lacks stays in the file', async () => {
  const id = a.add({ name: 'Shop', type: 'mysql' });
  a.use(() => toggleBookmark(id, { schema: 's', name: 't' }));
  await a.sync();
  b.api.importConnections = async () => ({ success: false, error: 'no' });
  await b.sync(); await b.sync();
  assert.equal(JSON.parse(cloud).bookmarks.length, 1);
  a.use(() => toggleBookmark(id, { schema: 's', name: 't' }));
  await a.sync();
  assert.equal(JSON.parse(cloud).bookmarks.length, 0);
});

test('a damaged, foreign or newer file is refused and left as it is', async () => {
  a.use(() => saveSnippet({ prefix: 'x', body: '1' }));
  for (const [bad, why] of [['{"format":', /damaged/], ['{"a":1}', /belongs to something else/], ['{"format":"database-workbench-sync","version":9}', /newer version/]]) {
    cloud = bad;
    await assert.rejects(a.sync(), why);
    assert.equal(cloud, bad);
  }
  assert.deepEqual([...parseSyncFile('{"format":"database-workbench-sync","version":1,"snippets":[null,{"id":"a"},{"id":"b","prefix":"b","body":"c"}],"connections":"no"}').snippets.keys()], ['b']);
});

test('when the file cannot be written nothing on this computer changes', async () => {
  a.use(() => saveSnippet({ prefix: 'one', body: '1' }));
  await a.sync();
  b.use(() => saveSnippet({ prefix: 'two', body: '2' }));
  await assert.rejects(syncWith({ read: file.read, write: async () => { throw new Error('disk full'); } }, b.api), /disk full/);
  assert.deepEqual(prefixes(), ['two']);
});

test('merge without a history keeps everything; forgetting the last sync does that', () => {
  assert.deepEqual([...merge(new Map(), new Map([['a', 1]]), new Map([['b', 2]])).keys()], ['a', 'b']);
  a.use(() => { localStorage.setItem('bbf_sync_base', '{}'); forgetSync(); assert.equal(localStorage.getItem('bbf_sync_base'), null); });
});
