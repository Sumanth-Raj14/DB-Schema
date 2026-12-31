// Typing together in a saved script: two clients against a real server with sign-in on.
// What is checked: both end up with the same text, typing lands where it was typed, a
// viewer cannot type, and a client that loses the server (and the server its memory)
// loses none of what it typed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rmSync } from 'node:fs';
import { ChangeSet } from '@codemirror/state';
import { freePort, startApp } from './helpers/gateServer.mjs';

// Before anything imports db.js, which reads DB_PATH once: never the user's store.
const DB_PATH = join(tmpdir(), `plc-live-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB_PATH;
const { getDb } = await import('../server/db.js');
const { createSession } = await import('../server/auth.js');
const { sharedScript, difference } = await import('../src/utils/sharedScript.js');
const { WebSocket: WS } = await import('ws');

const port = await freePort();
const env = { PORT: port, DB_PATH, REQUIRE_AUTH: '1', COLLAB: '1' };
const start = async () => {
  const proc = await startApp(env);
  // The socket is attached a moment after the server answers.
  for (let i = 0; i < 100; i++) {
    if ((await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()).collab) return proc;
    await sleep(50);
  }
  throw new Error('no collaboration socket');
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let proc = await start();

const clients = [];
after(() => {
  for (const c of clients) c.session.stop();
  proc.kill();
  getDb().close();
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) { try { rmSync(f, { force: true }); } catch { /* locked */ } }
});

const user = (name, role) => {
  const { lastInsertRowid } = getDb().prepare('INSERT INTO users (username, password_hash, role) VALUES (?,?,?)').run(name, 'x', role);
  return createSession(lastInsertRowid);
};
const saveScript = (sql) => Number(getDb().prepare('INSERT INTO saved_scripts (name, sql) VALUES (?,?)').run(`s${Math.random()}`, sql).lastInsertRowid);

// Generous: with the machine busy a reply has taken 11 seconds, and nothing here measures speed.
async function until(check, what, ms = 30_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(20)) if (check()) return;
  assert.fail(`timed out waiting for ${what}`);
}

/** One editor tab: its text, what it was asked to keep, and how sharing ended. */
function tab(token, id, { text, base = text } = {}) {
  const me = { text, kept: [], ended: null, joined: false, canType: null, down: false, socket: null };
  me.session = sharedScript({
    scriptId: id,
    retryMs: 100,
    connect: () => {
      // A port nothing listens on stands for a network that is away.
      me.socket = new WS(`ws://127.0.0.1:${me.down ? 1 : port}/collab`, ['collab', `bearer.${token}`]);
      return me.socket;
    },
    getText: () => me.text,
    getBase: () => base,
    onText: (t, keep) => { if (keep !== null) me.kept.push(keep); me.text = t; return true; },
    onState: (s) => Object.assign(me, s),
    onEnd: (reason) => { me.ended = reason; },
  });
  /** Type `str` at `at` (the end by default), replacing `gone` characters, as the editor would. */
  me.type = (str, at = me.text.length, gone = 0) => {
    const changes = ChangeSet.of({ from: at, to: at + gone, insert: str }, me.text.length);
    me.text = me.text.slice(0, at) + str + me.text.slice(at + gone);
    me.session.local(changes);
  };
  clients.push(me);
  return me;
}
const same = (a, b, ...pieces) => a.text === b.text && pieces.every((p) => a.text.includes(p));
const done = (...tabs) => { for (const t of tabs) t.session.stop(); };

test('typing lands where it was typed, on both sides', async () => {
  const ann = user('ann', 'editor');
  const bo = user('bo', 'editor');
  const id = saveScript('SELECT a\nFROM t\nWHERE x = 1');
  const a = tab(ann, id, { text: 'SELECT a\nFROM t\nWHERE x = 1' });
  await until(() => a.joined, 'ann to join');
  const b = tab(bo, id, { text: 'SELECT a\nFROM t\nWHERE x = 1' });
  await until(() => b.joined, 'bo to join');
  b.type(', b', 'SELECT a'.length); // the second to join types in the middle
  await until(() => a.text === 'SELECT a, b\nFROM t\nWHERE x = 1', 'ann to see it in place');
  a.type('y = 2', a.text.indexOf('x = 1'), 'x = 1'.length); // and a replacement
  await until(() => same(a, b, 'WHERE y = 2'), 'bo to see it');
  assert.equal(b.text, 'SELECT a, b\nFROM t\nWHERE y = 2');
  done(a, b);
});

test('two people typing at the same time end up with the same text, holding all of it', async () => {
  const cat = user('cat', 'editor');
  const dan = user('dan', 'editor');
  const id = saveScript('SELECT 1\nFROM t');
  const a = tab(cat, id, { text: 'SELECT 1\nFROM t' });
  const b = tab(dan, id, { text: 'SELECT 1\nFROM t' });
  await until(() => a.joined && b.joined, 'both to join');
  a.type('-- cat\n', 0);
  b.type('\nWHERE x = 1');
  for (let i = 0; i < 25; i++) {
    a.type(String.fromCharCode(97 + i), 3 + i);
    b.type('.', b.text.length);
    if (i % 5 === 0) await sleep(5);
  }
  await until(() => same(a, b, '-- abcdefghijklmnopqrstuvwxycat\n', `WHERE x = 1${'.'.repeat(25)}`), 'the same text on both sides');
  assert.equal(a.text.length, 'SELECT 1\nFROM t'.length + '-- cat\n'.length + '\nWHERE x = 1'.length + 50);
  assert.equal(a.text, a.session.text());
  assert.deepEqual([...a.kept, ...b.kept], []);
  done(a, b);
});

test('unsaved typing of the first one there is shared; a different text is kept apart', async () => {
  const eve = user('eve', 'editor');
  const fay = user('fay', 'editor');
  const id = saveScript('SELECT 1');
  const a = tab(eve, id, { text: 'SELECT 1 -- mine, not saved', base: 'SELECT 1' });
  await until(() => a.joined, 'eve to join');
  const b = tab(fay, id, { text: 'SELECT 2 -- fay wrote this', base: 'SELECT 1' });
  const c = tab(fay, id, { text: 'SELECT 1' }); // only opened it: nothing to keep
  await until(() => b.joined && c.joined, 'fay to join');
  assert.equal(b.text, 'SELECT 1 -- mine, not saved');
  assert.equal(c.text, 'SELECT 1 -- mine, not saved');
  assert.deepEqual(b.kept, ['SELECT 2 -- fay wrote this']);
  assert.deepEqual(c.kept, []);
  done(a, b, c);
});

test('a viewer sees the typing and cannot type; nobody unsigned gets in', async () => {
  const gil = user('gil', 'editor');
  const vi = user('vi', 'viewer');
  const id = saveScript('SELECT 1');
  const a = tab(gil, id, { text: 'SELECT 1' });
  await until(() => a.joined, 'gil to join');
  const v = tab(vi, id, { text: 'SELECT 1' });
  await until(() => v.joined, 'the viewer to join');
  assert.equal(v.canType, false);
  v.session.local(ChangeSet.of({ from: 0, insert: 'DROP ' }, v.text.length));
  a.type(', 2');
  await until(() => v.text === 'SELECT 1, 2', 'the viewer to see it');
  // Past the client: the server refuses a viewer's change whatever it sends.
  v.socket.send(JSON.stringify({ type: 'op', doc: `script:${id}`, op: { type: 'ins', id: '999@v', ch: 'X', after: '0@root' } }));
  await until(() => v.ended, 'the refusal');
  assert.equal(v.ended, 'readOnly');
  assert.equal(a.text, 'SELECT 1, 2');
  const nobody = tab('not-a-session', id, { text: 'SELECT 1' });
  await until(() => nobody.ended, 'the refusal');
  assert.equal(nobody.ended, 'unreachable');
  done(a, v);
});

test('a dropped connection: each side hands the other what it missed', async () => {
  const hal = user('hal', 'editor');
  const ida = user('ida', 'editor');
  const id = saveScript('abc');
  const a = tab(hal, id, { text: 'abc' });
  const b = tab(ida, id, { text: 'abc' });
  await until(() => a.joined && b.joined, 'both to join');
  b.down = true;
  b.socket.terminate();
  await until(() => b.online === false, 'the drop');
  b.type('B', 0);
  b.type('', 2, 1); // deletes the b while away
  a.type('A');
  await sleep(150);
  b.down = false;
  await until(() => b.online && a.text === 'BacA' && b.text === 'BacA', 'catching up');
  assert.deepEqual([...a.kept, ...b.kept], []);
  done(a, b);
});

test('the server restarts and forgets the session: nothing typed is lost', async () => {
  const jan = user('jan', 'editor');
  const kim = user('kim', 'editor');
  const id = saveScript('SELECT 1');
  const a = tab(jan, id, { text: 'SELECT 1' });
  const b = tab(kim, id, { text: 'SELECT 1' });
  await until(() => a.joined && b.joined, 'both to join');
  a.type(' -- unsaved');
  await until(() => same(a, b, 'unsaved'), 'b to have it');

  proc.kill();
  await until(() => a.online === false && b.online === false, 'both to notice');
  a.type(' +jan-offline');
  b.type(' +kim-offline', 0);
  proc = await start();
  await until(() => a.online && b.online && a.text === b.text, 'both back and the same', 15000);
  await sleep(200);
  assert.equal(a.text, b.text);
  // Each piece is in the shared text or was handed back to be kept.
  for (const [who, piece] of [[a, ' -- unsaved'], [a, '+jan-offline'], [b, '+kim-offline'], [b, ' -- unsaved']]) {
    assert.ok(who.text.includes(piece) || who.kept.some((k) => k.includes(piece)), `${piece} is nowhere`);
  }
  assert.equal(a.ended, null);
  assert.equal(b.ended, null);
  done(a, b);
});

test('a large paste and emoji arrive whole; too much text and a missing script are refused', async () => {
  const lee = user('lee', 'editor');
  const max = user('max', 'editor');
  const id = saveScript('-- 😀 start\n');
  const a = tab(lee, id, { text: '-- 😀 start\n' });
  const b = tab(max, id, { text: '-- 😀 start\n' });
  await until(() => a.joined && b.joined, 'both to join');
  const paste = 'SELECT 1; -- 🚀\n'.repeat(2500); // 40,000 characters in one go
  a.type(paste);
  await until(() => b.text === `-- 😀 start\n${paste}`, 'the paste');
  b.type('!', b.text.indexOf('start'));
  b.type('', 3, 2); // the whole emoji
  await until(() => a.text.startsWith('--  !start\n') && a.text === b.text, 'the edits');
  b.type('y'.repeat(20000));
  await until(() => b.ended, 'the refusal');
  assert.equal(b.ended, 'tooBig');
  assert.ok(b.text.endsWith('y'.repeat(20000))); // still here
  done(a);

  const long = tab(lee, saveScript('x'.repeat(50_001)), { text: '' });
  const gone = tab(lee, 999_999, { text: '' });
  await until(() => long.ended && gone.ended, 'both refusals');
  assert.equal(long.ended, 'tooBig');
  assert.equal(gone.ended, 'gone');
});

test('the one stretch two texts differ in does not split a character', () => {
  assert.deepEqual(difference('abc', 'abXc'), [2, 2, 'X']);
  assert.deepEqual(difference('a😀b', 'a😂b'), [1, 3, '😂']);
  assert.deepEqual(difference('aaa', 'aa'), [2, 3, '']);
});
