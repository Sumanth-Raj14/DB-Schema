// Who may use the collaboration socket, how much one person may ask of it, and
// that a connection which is merely quiet is kept.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rmSync } from 'node:fs';
import { freePort, startApp } from './helpers/gateServer.mjs';

// Before anything imports db.js, which reads DB_PATH once: never the user's store.
const DB_PATH = join(tmpdir(), `plc-collab-${process.pid}-${Date.now()}.db`);
const APP_DB_PATH = `${DB_PATH}.app`;
process.env.DB_PATH = DB_PATH;
delete process.env.REQUIRE_AUTH;
const { getDb } = await import('../server/db.js');
const { createSession, destroySession } = await import('../server/auth.js');
const { attachCollabAsync } = await import('../server/collabSocket.js');
const { createDoc } = await import('../server/collab.js');
const { WebSocket: WS } = await import('ws');

after(() => {
  getDb().close();
  for (const base of [DB_PATH, APP_DB_PATH]) {
    for (const f of [base, `${base}-wal`, `${base}-shm`]) { try { rmSync(f, { force: true }); } catch { /* locked */ } }
  }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const within = (promise, ms = 4000) => Promise.race([
  promise,
  new Promise((_, reject) => { setTimeout(() => reject(new Error('timed out')), ms).unref(); }),
]);

/** A client that queues messages; `opened` is 'open' or the status the handshake was refused with. */
function client(url, { token, ...options } = {}) {
  const ws = new WS(url, token ? ['collab', `bearer.${token}`] : [], options);
  const queue = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    const w = waiters.findIndex((x) => x.match(msg));
    if (w !== -1) waiters.splice(w, 1)[0].resolve(msg);
    else queue.push(msg);
  });
  const opened = new Promise((resolve) => {
    ws.on('open', () => resolve('open'));
    ws.on('unexpected-response', (req, res) => { resolve(res.statusCode); req.destroy(); });
    ws.on('error', () => resolve('error'));
  });
  const closed = new Promise((r) => ws.on('close', (code) => r(code)));
  const c = {
    ws,
    opened: within(opened),
    closed: () => within(closed),
    send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    next(match = () => true) {
      const found = queue.findIndex(match);
      if (found !== -1) return Promise.resolve(queue.splice(found, 1)[0]);
      return within(new Promise((resolve) => waiters.push({ match, resolve })));
    },
    type: (t) => c.next((m) => m.type === t),
    /** Say hello and return the welcome. */
    async join(room = 'r', doc = 'd', name = 'Ada') {
      assert.equal(await c.opened, 'open');
      c.send({ type: 'hello', room, doc, name });
      return c.type('welcome');
    },
  };
  return c;
}

async function harness(opts) {
  const http = createServer();
  const collab = await attachCollabAsync(http, opts);
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  const url = `ws://127.0.0.1:${http.address().port}/collab`;
  const clients = [];
  return {
    collab,
    client(options) { const c = client(url, options); clients.push(c); return c; },
    async stop() {
      for (const c of clients) c.ws.terminate();
      await collab.close();
      await new Promise((r) => http.close(r));
    },
  };
}

/** Run `body` against a server, stopping it whatever happens. */
async function using(opts, body) {
  const h = await harness(opts);
  try { await body(h); } finally { await h.stop(); }
}

/** The same with sign-in required, and one account per role asked for. */
async function signedIn(body, opts) {
  process.env.REQUIRE_AUTH = '1';
  try {
    const account = (username, role) => {
      const db = getDb();
      db.prepare('DELETE FROM users WHERE username = ?').run(username);
      const { lastInsertRowid } = db.prepare('INSERT INTO users (username, password_hash, role) VALUES (?,?,?)').run(username, 'x', role);
      return { id: lastInsertRowid, token: createSession(lastInsertRowid) };
    };
    await using(opts, (h) => body(h, account));
  } finally { delete process.env.REQUIRE_AUTH; }
}

const ins = (n, after = '0@root', ch = 'x') => ({ type: 'ins', id: `${n}@A`, ch, after });
const op = (o, doc = 'd') => ({ type: 'op', doc, op: o });

/* ── who may connect ───────────────────────────────────────────────────── */

test('a web page is refused unless the server\'s origin rule lets it in', async () => {
  await using({}, async (h) => {
    assert.equal(await h.client({ origin: 'http://evil.example' }).opened, 403);
    assert.equal(await h.client().opened, 'open', 'a client that is not a web page sends no Origin');
  });
  await using({ originAllowed: (o) => o === 'http://app.example' }, async (h) => {
    assert.equal(await h.client({ origin: 'http://app.example' }).opened, 'open');
    assert.equal(await h.client({ origin: 'http://evil.example' }).opened, 403);
  });
});

test('with sign-in on, a session is required and the name is the account\'s', async () => {
  await signedIn(async (h, account) => {
    assert.equal(await h.client().opened, 401);
    assert.equal(await h.client({ token: 'not-a-session' }).opened, 401);
    const c = h.client({ token: account('ada', 'editor').token });
    const welcome = await c.join('r', 'd', 'The Administrator');
    assert.deepEqual(welcome.peers.map((p) => p.name), ['ada']);
    assert.equal(c.ws.protocol, 'collab', 'the token is not echoed back');
  });
});

test('a viewer watches but cannot change shared text', async () => {
  await signedIn(async (h, account) => {
    const editor = h.client({ token: account('ed', 'editor').token });
    const viewer = h.client({ token: account('vi', 'viewer').token });
    await editor.join();
    await viewer.join();

    viewer.send(op(ins(1)));
    assert.match((await viewer.type('error')).error, /watch/);
    assert.equal(h.collab.hub.room('r').hasDoc('d'), false);

    editor.send(op(ins(2)));
    assert.deepEqual((await viewer.type('op')).op, ins(2));
  });
});

test('a role taken away applies to the next change', async () => {
  await signedIn(async (h, account) => {
    const ed = account('ed', 'editor');
    const c = h.client({ token: ed.token });
    await c.join();
    getDb().prepare("UPDATE users SET role = 'viewer' WHERE id = ?").run(ed.id);
    c.send(op(ins(1)));
    assert.match((await c.type('error')).error, /watch/);
  });
});

test('a session that ends closes the connection, whether it speaks or only watches', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  await signedIn(async (h, account) => {
    const [a, b] = [account('one', 'editor'), account('two', 'editor')];
    const speaks = h.client({ token: a.token });
    const watches = h.client({ token: b.token });
    await speaks.join();
    await watches.join();

    destroySession(a.token);
    speaks.send({ type: 'ping' });
    assert.equal(await speaks.closed(), 4001);

    destroySession(b.token);
    t.mock.timers.tick(15_000);
    assert.equal(await watches.closed(), 4001);
  });
});

test('API_TOKEN, when set, is required here too', async () => {
  await using({ apiToken: 'sekret' }, async (h) => {
    assert.equal(await h.client().opened, 401);
    assert.equal(await h.client({ token: 'wrong' }).opened, 401);
    assert.equal(await h.client({ token: 'sekret' }).opened, 'open');
  });
});

test('the running server applies its own origin rule and sign-in to the socket', async () => {
  const PORT = await freePort();
  const app = await startApp({ PORT, DB_PATH: APP_DB_PATH, REQUIRE_AUTH: '1', COLLAB: '1', API_TOKEN: '', OIDC_REDIRECT_URI: '' });
  const url = `ws://127.0.0.1:${PORT}/collab`;
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/auth/register`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'own', password: 'password123' }),
    });
    const { token } = await r.json();
    const attempt = async (options) => {
      const c = client(url, options);
      const got = await c.opened;
      c.ws.terminate();
      return got;
    };
    // The socket is attached just after the server starts answering.
    let got;
    for (let i = 0; i < 100 && (got = await attempt({ token, origin: 'http://localhost:5173' })) !== 'open'; i++) await sleep(100);
    assert.equal(got, 'open');
    assert.equal(await attempt({ token, origin: 'http://evil.example' }), 403);
    assert.equal(await attempt({ origin: 'http://localhost:5173' }), 401);
  } finally { app.kill(); }
});

/* ── quiet is not gone ─────────────────────────────────────────────────── */

/** Let two minutes of server time pass, giving real sockets a moment at each beat. */
async function twoMinutes(t) {
  for (let i = 0; i < 8; i++) { t.mock.timers.tick(15_000); await sleep(40); }
}

test('an idle connection is kept, with the text it shares', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  await using({}, async (h) => {
    const a = h.client();
    await a.join();
    a.send(op(ins(1, '0@root', 'h')));
    await sleep(40);
    await twoMinutes(t);

    const welcome = await h.client().join('r', 'd', 'Late');
    assert.equal(welcome.peers.length, 2);
    assert.equal(welcome.snapshot?.text, 'h');
    assert.equal(a.ws.readyState, a.ws.OPEN);
  });
});

test('a connection that stops answering is dropped', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.now() });
  await using({}, async (h) => {
    const watcher = h.client();
    await watcher.join();
    const dead = h.client({ autoPong: false });
    await dead.join('r', 'd', 'Gone');
    await watcher.type('peers');
    await twoMinutes(t);

    assert.equal((await watcher.next((m) => m.type === 'peers' && m.peers.length === 1)).peers.length, 1);
    assert.equal(h.collab.connections, 1);
  });
});

/* ── caps ──────────────────────────────────────────────────────────────── */

test('an oversized message closes the connection', async () => {
  await using({}, async (h) => {
    const c = h.client();
    await c.join();
    c.send({ type: 'where', where: 'x'.repeat(20_000) });
    assert.equal(await c.closed(), 1009);
  });
});

test('one person, and everyone together, hold a limited number of connections', async () => {
  await using({ limits: { perPerson: 2 } }, async (h) => {
    assert.equal(await h.client().opened, 'open');
    assert.equal(await h.client().opened, 'open');
    assert.equal(await h.client().opened, 429);
  });
  await using({ limits: { connections: 1 } }, async (h) => {
    assert.equal(await h.client().opened, 'open');
    assert.equal(await h.client().opened, 503);
  });
});

test('rooms are limited, joined once, and freed when empty', async () => {
  await using({ limits: { rooms: 1 } }, async (h) => {
    const a = h.client();
    await a.join('one');
    a.send({ type: 'hello', room: 'two' });
    assert.match((await a.type('error')).error, /already joined/);

    const b = h.client();
    await b.opened;
    b.send({ type: 'hello', room: 'two' });
    assert.match((await b.type('error')).error, /no room/);

    a.ws.close();
    await a.closed();
    await sleep(40);
    assert.equal((await h.client().join('two')).type, 'welcome');
  });
});

test('documents are limited in number and in size, and deleting still works when full', async () => {
  await using({ limits: { docsPerRoom: 1, docChars: 2 } }, async (h) => {
    const a = h.client();
    const b = h.client();
    await a.join();
    await b.join();

    a.send(op(ins(1)));
    a.send(op(ins(2, '1@A')));
    a.send(op(ins(3, '2@A')));
    assert.match((await a.type('error')).error, /full/);
    a.send(op(ins(1), 'another'));
    assert.match((await a.type('error')).error, /another document/);

    a.send(op({ type: 'del', id: '1@A' }));
    assert.equal((await b.next((m) => m.op?.type === 'del')).op.id, '1@A');
    assert.equal(h.collab.hub.room('r').doc('d').text(), 'x');
  });
});

test('all documents together, and inserts left waiting, are limited', async () => {
  await using({ limits: { allChars: 2 } }, async (h) => {
    const a = h.client();
    await a.join();
    a.send(op(ins(1), 'd'));
    a.send(op(ins(2), 'e'));
    a.send(op(ins(3), 'f'));
    assert.equal((await a.type('error')).doc, 'f');
  });
  await using({ limits: { held: 2 } }, async (h) => {
    const a = h.client();
    await a.join();
    for (const n of [1, 2, 3]) a.send(op(ins(n, `${n + 100}@A`)));
    assert.match((await a.type('error')).error, /full/);
    a.send(op({ type: 'del', id: '4@A' }));
    a.send(op(ins(4, '104@A')));       // deleted before it arrived, and would still have to wait
    assert.match((await a.type('error')).error, /full/);
    assert.equal(h.collab.hub.room('r').doc('d').held, 2);
  });
});

test('a flood closes the connection, and reconnecting does not reset the allowance', async () => {
  await using({ limits: { burst: 150, perSecond: 0.001 } }, async (h) => {
    const a = h.client();
    await a.join();
    for (let i = 0; i < 100; i++) a.send({ type: 'ping' });
    assert.equal(await a.closed(), 1008);

    const again = h.client();
    await again.opened;
    again.send({ type: 'hello', room: 'r' });
    assert.equal(await again.closed(), 1008);
  });
});

test('a run of cursor moves is answered with one peer list, not one each', async () => {
  await using({}, async (h) => {
    const watcher = h.client();
    const mover = h.client();
    await watcher.join();
    await mover.join('r', 'd', 'Bob');
    await watcher.type('peers');
    let lists = 0;
    watcher.ws.on('message', (raw) => { if (JSON.parse(String(raw)).type === 'peers') lists++; });

    for (let line = 1; line <= 200; line++) mover.send({ type: 'cursor', line, col: 0 });
    await watcher.next((m) => m.peers?.some((p) => p.cursor?.line === 200));
    await sleep(150);
    assert.ok(lists >= 1 && lists <= 10, `${lists} peer lists for 200 moves`);
  });
});

test('a reader that stops reading is dropped before its backlog fills memory', async () => {
  const limits = { backlog: 256 * 1024, burst: 1e9, perSecond: 1e9, docChars: 1e9, allChars: 1e9 };
  await using({ limits }, async (h) => {
    const slow = h.client();
    const busy = h.client();
    await slow.join();
    await busy.join();
    slow.ws.pause();
    const key = 'k'.repeat(200);
    for (let i = 0; i < 500 && h.collab.connections > 1; i++) {
      for (let j = 1; j <= 100; j++) busy.send(op(ins(i * 100 + j), key));
      await sleep(5);
    }
    assert.equal(h.collab.connections, 1);
    assert.equal(busy.ws.readyState, busy.ws.OPEN);
  });
});

/* ── nothing a client sends stops the server ───────────────────────────── */

test('messages of the wrong shape are answered, not fatal', async () => {
  await using({}, async (h) => {
    const c = h.client();
    await c.opened;
    for (const bad of ['null', '7', '{"type":{"toString":1}}']) {
      c.send(bad);
      assert.equal((await c.type('error')).type, 'error', bad);
    }
    c.send('{"type":"hello","room":{"toString":1},"name":{"toString":1},"doc":{"toString":1}}');
    assert.equal((await c.type('welcome')).peers[0].name, 'Someone');
  });
});

test('only a well-formed op is applied, and only its own parts are passed on', async () => {
  await using({}, async (h) => {
    const a = h.client();
    const b = h.client();
    await a.join();
    await b.join();
    const bads = [
      null, { type: 'ins' }, ins(1, '0@root', 'many'), ins(1, 'nowhere'), { type: 'del', id: {} },
      ins('01'),                                        // a second spelling of 1@A
      { ...ins(1), id: `1@${'\u0001'.repeat(60)}` },   // swells every later snapshot
    ];
    for (const bad of bads) {
      a.send(op(bad));
      assert.match((await a.type('error')).error, /valid op/, JSON.stringify(bad));
    }
    a.send(op({ ...ins(1), extra: 'y'.repeat(500) }));
    assert.deepEqual((await b.type('op')).op, ins(1));
  });
});

test('a long run of text received backwards does not overflow', () => {
  const doc = createDoc('server');
  const chain = Array.from({ length: 20_000 }, (_, i) => ins(i + 1, i ? `${i}@A` : '0@root'));
  for (const o of chain.reverse()) doc.apply(o);
  assert.equal(doc.text().length, 20_000);
  assert.equal(doc.held, 0);
});

test('the costliest insert into a long document stays quick', () => {
  const doc = createDoc('server');
  for (let i = 1; i <= 20_000; i++) doc.apply(ins(i + 1, i > 1 ? `${i}@A` : '0@root'));
  const start = performance.now();
  doc.apply(ins(1, '0@root', 'y'));   // older than everything at the top, so all of it is passed over
  assert.ok(performance.now() - start < 500);
  assert.equal(doc.text().at(-1), 'y');
});
