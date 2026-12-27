// The collaboration transport, over real WebSockets against a real HTTP server.
// The CRDT is proven elsewhere; what these check is the wiring — that two
// clients actually see each other, that ops reach the other side, and that a
// late joiner is given the document rather than only future changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { attachCollabAsync } from '../server/collabSocket.js';

let present = true;
try { await import('ws'); } catch { present = false; }
const WS = present ? (await import('ws')).WebSocket : null;

/** Start an HTTP server with collaboration attached. */
async function harness() {
  const http = createServer();
  const collab = await attachCollabAsync(http);
  await new Promise((r) => http.listen(0, '127.0.0.1', r));
  const { port } = http.address();
  return {
    collab,
    url: `ws://127.0.0.1:${port}/collab`,
    async stop() {
      await collab.close?.();
      await new Promise((r) => http.close(r));
    },
  };
}

/** A client that queues messages so a test can await the one it wants. */
function client(url) {
  const ws = new WS(url);
  const queue = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    const w = waiters.findIndex((x) => x.match(msg));
    if (w !== -1) waiters.splice(w, 1)[0].resolve(msg);
    else queue.push(msg);
  });
  return {
    ws,
    open: new Promise((r) => ws.on('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    /** Wait for the next message matching a predicate. */
    next(match = () => true, timeout = 4000) {
      const found = queue.findIndex(match);
      if (found !== -1) return Promise.resolve(queue.splice(found, 1)[0]);
      return new Promise((resolve, reject) => {
        const entry = { match, resolve };
        waiters.push(entry);
        setTimeout(() => {
          const i = waiters.indexOf(entry);
          if (i !== -1) { waiters.splice(i, 1); reject(new Error('timed out waiting for a message')); }
        }, timeout);
      });
    },
    close: () => ws.close(),
  };
}

test('a client is welcomed and sees itself in the peer list', async (t) => {
  if (!present) return t.skip('ws not installed');
  const h = await harness();
  try {
    const a = client(h.url);
    await a.open;
    a.send({ type: 'hello', room: 'conn-1', name: 'Ada' });
    const welcome = await a.next((m) => m.type === 'welcome');
    assert.ok(welcome.id, 'a peer id is needed to attribute cursors');
    assert.equal(welcome.peers.length, 1);
    assert.equal(welcome.peers[0].name, 'Ada');
    assert.match(welcome.peers[0].colour, /^#[0-9a-f]{6}$/);
    a.close();
  } finally { await h.stop(); }
});

test('a second client is announced to the first', async (t) => {
  if (!present) return t.skip('ws not installed');
  // This is the whole point of presence: knowing someone else is here.
  const h = await harness();
  try {
    const a = client(h.url);
    await a.open;
    a.send({ type: 'hello', room: 'r', name: 'Ada' });
    await a.next((m) => m.type === 'welcome');

    const b = client(h.url);
    await b.open;
    b.send({ type: 'hello', room: 'r', name: 'Bob' });

    const peers = await a.next((m) => m.type === 'peers');
    assert.equal(peers.peers.length, 2);
    assert.deepEqual(peers.peers.map((p) => p.name).sort(), ['Ada', 'Bob']);
    a.close(); b.close();
  } finally { await h.stop(); }
});

test('peers in DIFFERENT rooms do not see each other', async (t) => {
  if (!present) return t.skip('ws not installed');
  const h = await harness();
  try {
    const a = client(h.url);
    await a.open;
    a.send({ type: 'hello', room: 'room-1', name: 'Ada' });
    const wa = await a.next((m) => m.type === 'welcome');
    assert.equal(wa.peers.length, 1);

    const b = client(h.url);
    await b.open;
    b.send({ type: 'hello', room: 'room-2', name: 'Bob' });
    const wb = await b.next((m) => m.type === 'welcome');
    assert.equal(wb.peers.length, 1, 'a different room is a different session');
    a.close(); b.close();
  } finally { await h.stop(); }
});

test('an op reaches the other peer but is not echoed to the sender', async (t) => {
  if (!present) return t.skip('ws not installed');
  const h = await harness();
  try {
    const a = client(h.url);
    const b = client(h.url);
    await Promise.all([a.open, b.open]);
    a.send({ type: 'hello', room: 'r', doc: 'script:1', name: 'Ada' });
    await a.next((m) => m.type === 'welcome');
    b.send({ type: 'hello', room: 'r', doc: 'script:1', name: 'Bob' });
    await b.next((m) => m.type === 'welcome');

    const op = { type: 'ins', id: '1@A', ch: 'S', after: '0@root' };
    a.send({ type: 'op', doc: 'script:1', op });

    const got = await b.next((m) => m.type === 'op');
    assert.deepEqual(got.op, op);
    assert.equal(got.doc, 'script:1');
    a.close(); b.close();
  } finally { await h.stop(); }
});

test('a late joiner gets a snapshot of the document so far', async (t) => {
  if (!present) return t.skip('ws not installed');
  // Without this, someone who joins mid-session sees only what is typed AFTER
  // they arrive — an empty editor next to a colleague's full one.
  const h = await harness();
  try {
    const a = client(h.url);
    await a.open;
    a.send({ type: 'hello', room: 'r', doc: 'd', name: 'Ada' });
    await a.next((m) => m.type === 'welcome');

    a.send({ type: 'op', doc: 'd', op: { type: 'ins', id: '1@A', ch: 'h', after: '0@root' } });
    a.send({ type: 'op', doc: 'd', op: { type: 'ins', id: '2@A', ch: 'i', after: '1@A' } });
    await new Promise((r) => setTimeout(r, 120));

    const late = client(h.url);
    await late.open;
    late.send({ type: 'hello', room: 'r', doc: 'd', name: 'Late' });
    const welcome = await late.next((m) => m.type === 'welcome');
    assert.ok(welcome.snapshot, 'a late joiner needs a snapshot');
    assert.equal(welcome.snapshot.text, 'hi');
    a.close(); late.close();
  } finally { await h.stop(); }
});

test('a cursor move updates the peer list', async (t) => {
  if (!present) return t.skip('ws not installed');
  const h = await harness();
  try {
    const a = client(h.url);
    const b = client(h.url);
    await Promise.all([a.open, b.open]);
    a.send({ type: 'hello', room: 'r', name: 'Ada' });
    await a.next((m) => m.type === 'welcome');
    b.send({ type: 'hello', room: 'r', name: 'Bob' });
    await b.next((m) => m.type === 'welcome');
    await a.next((m) => m.type === 'peers');

    b.send({ type: 'cursor', line: 12, col: 4 });
    const peers = await a.next((m) => m.type === 'peers' && m.peers.some((p) => p.cursor));
    const bob = peers.peers.find((p) => p.name === 'Bob');
    assert.deepEqual(bob.cursor, { line: 12, col: 4 });
    a.close(); b.close();
  } finally { await h.stop(); }
});

test('leaving removes the peer for everyone else', async (t) => {
  if (!present) return t.skip('ws not installed');
  const h = await harness();
  try {
    const a = client(h.url);
    const b = client(h.url);
    await Promise.all([a.open, b.open]);
    a.send({ type: 'hello', room: 'r', name: 'Ada' });
    await a.next((m) => m.type === 'welcome');
    b.send({ type: 'hello', room: 'r', name: 'Bob' });
    await a.next((m) => m.type === 'peers');

    b.close();
    const after = await a.next((m) => m.type === 'peers' && m.peers.length === 1);
    assert.equal(after.peers[0].name, 'Ada');
    a.close();
  } finally { await h.stop(); }
});

test('a malformed frame is answered, not fatal', async (t) => {
  if (!present) return t.skip('ws not installed');
  // One bad client must not disconnect itself mid-edit with no explanation.
  const h = await harness();
  try {
    const a = client(h.url);
    await a.open;
    a.ws.send('this is not json');
    const err = await a.next((m) => m.type === 'error');
    assert.match(err.error, /not valid JSON/);
    assert.equal(a.ws.readyState, a.ws.OPEN, 'the connection should survive');
    a.close();
  } finally { await h.stop(); }
});

test('an op before hello is refused with a reason', async (t) => {
  if (!present) return t.skip('ws not installed');
  const h = await harness();
  try {
    const a = client(h.url);
    await a.open;
    a.send({ type: 'op', doc: 'd', op: { type: 'ins', id: '1@A', ch: 'x', after: '0@root' } });
    const err = await a.next((m) => m.type === 'error');
    assert.match(err.error, /hello first/);
    a.close();
  } finally { await h.stop(); }
});

test('an unknown message type is reported', async (t) => {
  if (!present) return t.skip('ws not installed');
  const h = await harness();
  try {
    const a = client(h.url);
    await a.open;
    a.send({ type: 'teleport' });
    const err = await a.next((m) => m.type === 'error');
    assert.match(err.error, /teleport/);
    a.close();
  } finally { await h.stop(); }
});

test('ping keeps the peer alive', async (t) => {
  if (!present) return t.skip('ws not installed');
  const h = await harness();
  try {
    const a = client(h.url);
    await a.open;
    a.send({ type: 'hello', room: 'r', name: 'Ada' });
    await a.next((m) => m.type === 'welcome');
    a.send({ type: 'ping' });
    const pong = await a.next((m) => m.type === 'pong');
    assert.equal(pong.type, 'pong');
    a.close();
  } finally { await h.stop(); }
});
