import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { browseFiles, listFolder } from '../server/listFolder.js';

const root = mkdtempSync(path.join(tmpdir(), 'browse-'));
mkdirSync(path.join(root, 'z-folder'));
writeFileSync(path.join(root, 'a.db'), '');
test.after(() => rmSync(root, { recursive: true, force: true }));

test('folders come first, and each entry carries its full path', () => {
  const list = listFolder(root);
  assert.deepEqual(list.entries.map((e) => [e.name, e.folder]), [['z-folder', true], ['a.db', false]]);
  assert.equal(list.entries[1].path, path.join(root, 'a.db'));
  assert.equal(list.parent, path.dirname(root));
});

test('a file, or a name not typed to the end, starts at the folder that holds it', () => {
  assert.equal(listFolder(path.join(root, 'a.db')).dir, root);
  assert.equal(listFolder(path.join(root, 'half-a-na')).dir, root);
});

const ask = (req) => {
  const out = { status: 200 };
  const res = { status(n) { out.status = n; return res; }, json(body) { out.body = body; return res; } };
  browseFiles({ headers: {}, socket: { remoteAddress: '127.0.0.1' }, query: { at: root }, ...req }, res);
  return out;
};

test('only the person at this computer is told what is on it', () => {
  assert.equal(ask({}).body.entries.length, 2);
  for (const req of [{ socket: { remoteAddress: '192.0.2.1' } }, { headers: { 'x-forwarded-for': '192.0.2.1' } }]) {
    const refused = ask(req);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'NOT_LOCAL');
    assert.equal(refused.body.entries, undefined);
  }
  const before = process.env.WEB_MODE;
  process.env.WEB_MODE = '1';
  try { assert.equal(ask({}).status, 403); } finally { if (before === undefined) delete process.env.WEB_MODE; else process.env.WEB_MODE = before; }
});
