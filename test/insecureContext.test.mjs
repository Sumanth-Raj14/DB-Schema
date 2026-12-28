import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { fillInsecureContext } from '../src/utils/insecureContext.js';
import { schemas, places, forget } from '../src/utils/schemaCache.js';

test('a page on a network address gets ids and a clipboard', async () => {
  const copied = [];
  const box = { style: {}, select() {}, remove() {} };
  const document = { activeElement: null, body: { append() {} }, createElement: () => box, execCommand: (c) => { copied.push([c, box.value]); return true; } };
  const win = { crypto: { getRandomValues: (a) => webcrypto.getRandomValues(a) }, navigator: {}, document };
  fillInsecureContext(win);
  const ids = Array.from({ length: 200 }, () => win.crypto.randomUUID());
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(new Set(ids).size, 200);
  await win.navigator.clipboard.writeText('SELECT 1');
  assert.deepEqual(copied, [['copy', 'SELECT 1']]);
  document.execCommand = () => false;
  await assert.rejects(win.navigator.clipboard.writeText('x'), /refused/);
});

test('the browser’s own are left alone', () => {
  const own = { writeText() {} }; const randomUUID = () => 'own';
  const win = { crypto: { randomUUID }, navigator: { clipboard: own }, document: {} };
  fillInsecureContext(win);
  assert.equal(win.crypto.randomUUID, randomUUID);
  assert.equal(win.navigator.clipboard, own);
});

test('forgetting connection 1 leaves connection 12 alone', () => {
  for (const k of ['1:a', '1:', '12:a']) { schemas.set(k, {}); places.set(k, {}); }
  forget(1);
  assert.deepEqual([[...schemas.keys()], [...places.keys()]], [['12:a'], ['12:a']]);
  forget();
  assert.equal(schemas.size + places.size, 0);
});
