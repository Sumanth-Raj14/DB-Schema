/**
 * collabSocket.js — the WebSocket transport for collaboration.
 *
 * The state machine is in collab.js and has no idea sockets exist; this is the
 * wiring. Keeping them apart is what let the CRDT be fuzz-tested over hundreds
 * of interleavings without opening a single connection.
 *
 * Who may connect: a web page's Origin must pass the same rule as the HTTP
 * API's. With sign-in on, the session token is offered as a subprotocol, so it
 * is never part of a URL: new WebSocket(url, ['collab', `bearer.${token}`])
 *
 * Protocol (JSON, one message per frame):
 *   -> { type:'hello', room, doc?, name }        join, once; with sign-in on the name is the account's
 *   -> { type:'hello', script, epoch? }          join the shared text of a saved script
 *   -> { type:'where', where }                   what I am looking at
 *   -> { type:'cursor', line, col }              where my caret is
 *   -> { type:'op', doc, op | ops }              CRDT operations; ids are counter@site,
 *                                                site of up to 40 letters, digits, _ or -
 *   -> { type:'ping' }                           keepalive (optional: the socket is pinged from here)
 *   <- { type:'welcome', id, peers, snapshot? }  for a script also epoch, saved, fresh, canType
 *   <- { type:'peers', peers }
 *   <- { type:'op', doc, op }  |  { type:'ops', doc, ops }
 *   <- { type:'error', error, doc?, code? }
 *   <- close 4001 the session ended, 1008 too many messages, 1009 message too big
 */
import { randomUUID } from 'node:crypto';
import { createHub } from './collab.js';
import { authEnabled, canWrite, getSessionUser } from './auth.js';
import { getDb } from './db.js';

const HEARTBEAT_MS = 15_000;
const MISSED_BEATS = 2;   // unanswered pings before the next beat drops the socket: 45 s
const JOIN_COST = 100;    // a join can be answered with a whole document
const KEY_MAX = 200;      // room, document and "where" names
const PEERS_DELAY_MS = 50; // cursor moves within this share one peer list

/** Caps, so that one client cannot slow or fill the whole app. */
export const LIMITS = {
  message: 8 * 1024,          // bytes in one frame; a real one is a few hundred
  connections: 100,           // everyone together
  perPerson: 8,               // one person's tabs
  rooms: 50,
  docsPerRoom: 20,
  // ponytail: deleted characters are kept, so a document that has reached this
  // takes no more text until everyone leaves. Compact tombstones if that bites.
  docChars: 50_000,
  allChars: 500_000,          // every document together
  held: 1_000,                // inserts waiting for the character they follow
  burst: 5_000,               // messages one person may send at once (a paste is one per character)
  perSecond: 50,              // and how fast that allowance returns
  backlog: 16 * 1024 * 1024,  // unread bytes before a reader that has stalled is dropped
};

/** A short string from the wire; anything but a string or number is empty. */
const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '');
const position = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);

// One spelling per number (01@A and 1@A would tie), and short, plain site names:
// ids repeat through every snapshot, which has to stay well under the backlog.
const CHAR_ID = /^(0|[1-9]\d{0,14})@[\w-]{1,40}$/;
const isCharId = (v) => typeof v === 'string' && CHAR_ID.test(v);

/** The op rebuilt from its valid parts only, so nothing else is kept or passed on; null if it is not one. */
function cleanOp(op) {
  if (!op || !isCharId(op.id)) return null;
  if (op.type === 'del') return { type: 'del', id: op.id };
  if (op.type !== 'ins' || !isCharId(op.after)) return null;
  if (typeof op.ch !== 'string' || op.ch.length > 2 || [...op.ch].length !== 1) return null;
  return { type: 'ins', id: op.id, ch: op.ch, after: op.after };
}

/**
 * Attach to an existing HTTP server.
 *
 * `originAllowed(origin)` is the HTTP API's rule; without one, only clients that
 * send no Origin (not a web page) get in. `apiToken` is the API's API_TOKEN.
 *
 * Async because `ws` is loaded on demand: it is optional, and a single-user
 * desktop session should not fail to start because a collaboration dependency
 * is missing. (There was a synchronous variant using `require`, which cannot
 * work in an ES module at all — it was removed rather than left as a trap.)
 */
export async function attachCollabAsync(server, opts = {}) {
  let WebSocketServer;
  try {
    ({ WebSocketServer } = await import('ws'));
  } catch {
    return { enabled: false, reason: 'the "ws" package is not installed' };
  }
  return start(WebSocketServer, server, opts);
}

function start(WebSocketServer, server, opts) {
  const hub = opts.hub || createHub();
  const limits = { ...LIMITS, ...opts.limits };
  const originAllowed = opts.originAllowed || ((origin) => !origin);
  const sockets = new Map(); // ws -> { id, room, who, token, missed }
  const buckets = new Map(); // who -> { left, at }; per person, so reconnecting does not reset it

  /** Why this handshake is refused, as [status, message]; otherwise notes on the request who it is. */
  const refusal = (req) => {
    if (!originAllowed(req.headers.origin)) return [403, 'Origin not allowed'];
    const offered = String(req.headers['sec-websocket-protocol'] || '').split(',').map((p) => p.trim());
    const token = offered.find((p) => p.startsWith('bearer.'))?.slice('bearer.'.length) || '';
    let user = null;
    if (authEnabled()) {
      user = getSessionUser(token);
      if (!user) return [401, 'Authentication required'];
    } else if (opts.apiToken && token !== opts.apiToken) {
      return [401, 'Unauthorized'];
    }
    const who = user ? `user:${user.id}` : `address:${req.socket.remoteAddress}`;
    if (sockets.size >= limits.connections) return [503, 'Too many connections'];
    if ([...sockets.values()].filter((m) => m.who === who).length >= limits.perPerson) return [429, 'Too many connections'];
    req.collab = { who, token };
    return null;
  };

  const wss = new WebSocketServer({
    server,
    path: opts.path || '/collab',
    maxPayload: limits.message,
    // Never the token: it must not come back in the response.
    handleProtocols: (offered) => (offered.has('collab') ? 'collab' : false),
    verifyClient: ({ req }, done) => {
      let no;
      try {
        no = refusal(req);
      } catch (e) {
        console.error('Collaboration sign-in check failed:', e.message);
        no = [500, 'Internal server error'];
      }
      if (no) done(false, ...no); else done(true);
    },
  });

  const sendText = (ws, data) => {
    if (ws.readyState !== ws.OPEN) return;
    // A reader that stopped reading would otherwise have everything queued for it here.
    if (ws.bufferedAmount > limits.backlog) ws.terminate();
    else ws.send(data);
  };
  const send = (ws, msg) => sendText(ws, JSON.stringify(msg));

  /** Everyone in a room except, optionally, one socket. */
  const broadcast = (roomName, msg, except) => {
    const data = JSON.stringify(msg);
    for (const [ws, meta] of sockets) {
      if (meta.room !== roomName || ws === except) continue;
      sendText(ws, data);
    }
  };

  const peersOf = (roomName) => hub.room(roomName).presence.list();
  const due = new Set(); // rooms with a peer list waiting to go out
  /** One peer list for a run of moves: one per move costs the square of the room's size. */
  const peersSoon = (roomName) => {
    if (due.has(roomName)) return;
    due.add(roomName);
    setTimeout(() => {
      due.delete(roomName);
      // Looked up first: peersOf would bring a closed room back.
      if (hub.list().includes(roomName)) broadcast(roomName, { type: 'peers', peers: peersOf(roomName) });
    }, PEERS_DELAY_MS).unref();
  };
  const allChars = () => hub.list().reduce((n, name) => n + hub.room(name).size, 0);

  /** Take `cost` from this person's allowance; false once it has run out. */
  const spend = (who, cost) => {
    const now = Date.now();
    const b = buckets.get(who) || { left: limits.burst, at: now };
    b.left = Math.min(limits.burst, b.left + ((now - b.at) / 1000) * limits.perSecond) - cost;
    b.at = now;
    buckets.set(who, b);
    return b.left >= 0;
  };

  wss.on('connection', (ws, req) => {
    const id = randomUUID();
    const { who, token } = req.collab;
    const meta = { id, room: null, who, token, missed: 0 };
    sockets.set(ws, meta);
    const fail = (error, extra) => send(ws, { type: 'error', error, ...extra });
    // Closing, not dropping one message: a silently lost op makes documents differ.
    const tooMany = () => ws.close(1008, 'Too many messages');

    const handle = (raw) => {
      if (!spend(who, 1)) return tooMany();
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        // A malformed frame must not take the connection down: one bad client
        // would otherwise disconnect itself mid-edit with no explanation.
        return fail('That was not valid JSON.');
      }
      if (!msg || typeof msg !== 'object') return fail('That was not a message.');

      // Read again each time: a session can end, or a role change, while the socket is open.
      const user = authEnabled() ? getSessionUser(token) : null;
      if (authEnabled() && !user) return ws.close(4001, 'Signed out');
      const now = Date.now();

      switch (msg.type) {
        case 'hello': {
          if (meta.room !== null) return fail('This connection has already joined a room.');
          if (!spend(who, JOIN_COST)) return tooMany();
          // A saved script, typed in together: the server says which room and text that is.
          // Who may read it is who may join, as with GET /api/scripts.
          const script = Number.isSafeInteger(msg.script) ? msg.script : null;
          let saved = null;
          if (script !== null) {
            const row = getDb().prepare('SELECT sql FROM saved_scripts WHERE id=?').get(script);
            if (!row) return fail('Script not found', { code: 'gone' });
            saved = String(row.sql).replace(/\r\n?/g, '\n'); // as an editor holds it
          }
          const roomName = script !== null ? `edit:${script}` : text(msg.room, KEY_MAX) || 'default';
          if (!hub.list().includes(roomName)) {
            if (hub.size >= limits.rooms) hub.sweep(now, Infinity);   // empty rooms go first
            if (hub.size >= limits.rooms) return fail('This server has no room for another shared session.', { code: 'full' });
          }
          const name = user ? user.username : text(msg.name, 60) || 'Someone';
          const key = script !== null ? `script:${script}` : text(msg.doc, KEY_MAX);
          const room = hub.room(roomName);
          let shared = {};
          if (script !== null) {
            // An emptied session is kept only for whoever comes back to it (they name its
            // epoch); anybody else starts from the script as it is saved now.
            const fresh = !room.hasDoc(key) || (room.presence.size === 0 && room.doc(key).site !== msg.epoch);
            if (fresh) {
              if (saved.length > limits.docChars) return fail('This script is too long to type together.', { code: 'tooBig' });
              if (allChars() + saved.length > limits.allChars) return fail('This server has no room for another shared session.', { code: 'full' });
              room.reset(key, `s-${randomUUID().slice(0, 8)}`, saved);
            }
            shared = { epoch: room.doc(key).site, saved, fresh, canType: !user || canWrite(user.role) };
          }
          meta.room = roomName;
          room.presence.join(id, { name, where: key || null, at: now });

          send(ws, {
            type: 'welcome',
            id,
            peers: peersOf(roomName),
            // A late joiner needs the document as it stands, not just future ops.
            snapshot: key ? room.snapshot(key) : null,
            ...shared,
          });
          broadcast(roomName, { type: 'peers', peers: peersOf(roomName) }, ws);
          return undefined;
        }

        case 'where':
        case 'cursor': {
          if (!meta.room) return fail('Send hello first.');
          const room = hub.room(meta.room);
          room.presence.update(id, msg.type === 'where'
            ? { where: text(msg.where, KEY_MAX) || null, cursor: null, at: now }
            : { cursor: { line: position(msg.line), col: position(msg.col) }, at: now });
          peersSoon(meta.room);
          return undefined;
        }

        case 'op': {
          if (!meta.room) return fail('Send hello first.');
          const key = text(msg.doc, KEY_MAX);
          if (!key) return fail('An op needs a doc.');
          if (user && !canWrite(user.role)) return fail('Your account can watch but not change shared text.', { doc: key, code: 'readOnly' });
          const many = Array.isArray(msg.ops);
          const ops = (many ? msg.ops : [msg.op]).map(cleanOp);
          if (ops.includes(null)) return fail('That was not a valid op.', { doc: key });
          // A list is one message but the work of many, so it costs more of the allowance.
          if (!spend(who, Math.floor(ops.length / 20))) return tooMany();
          const room = hub.room(meta.room);
          if (!room.hasDoc(key) && room.docCount >= limits.docsPerRoom) {
            return fail('This room has no room for another document.', { doc: key });
          }
          const doc = room.doc(key, 'server');
          const changed = [];
          let total = allChars();
          let full = false;
          for (const op of ops) {
            // Only what is new takes space, so deleting existing text always works.
            // Waiting inserts are capped whether or not the id was seen (deleted early).
            full = (!doc.has(op.id) && (doc.size >= limits.docChars || total >= limits.allChars))
              || (op.type === 'ins' && doc.held >= limits.held && !doc.placed(op.after));
            if (full) break;
            const before = doc.size;
            // The server holds a replica too, so a peer arriving later gets a
            // correct snapshot rather than a partial replay.
            if (doc.apply(op)) changed.push(op);
            total += doc.size - before;
          }
          room.presence.update(id, { at: now });
          if (changed.length) broadcast(meta.room, many ? { type: 'ops', doc: key, ops: changed } : { type: 'op', doc: key, op: changed[0] }, ws);
          if (full) fail('This shared document is full.', { doc: key, code: 'tooBig' });
          return undefined;
        }

        case 'ping': {
          if (meta.room) hub.room(meta.room).presence.update(id, { at: now });
          return send(ws, { type: 'pong' });
        }

        default:
          return fail(`Unknown message type "${text(msg.type, 40)}".`);
      }
    };

    ws.on('message', (raw) => {
      if (ws.readyState !== ws.OPEN) return;   // already told to go
      meta.missed = 0;
      // An error thrown out of this listener would end the whole server process.
      try {
        handle(raw);
      } catch (e) {
        console.error('Collaboration message failed:', e.message);
        fail('That message could not be handled.');
      }
    });

    ws.on('pong', () => { meta.missed = 0; });

    ws.on('close', () => {
      sockets.delete(ws);
      if (meta.room !== null) {
        hub.room(meta.room).presence.leave(id);
        broadcast(meta.room, { type: 'peers', peers: peersOf(meta.room) });
      }
    });

    ws.on('error', () => { /* close fires next and does the cleanup */ });
  });

  // Alive is what the socket says, not how long its person has been quiet:
  // browsers answer a ping by themselves. A socket that stops answering (a
  // laptop lid, a lost network) is dropped, and its close handler tidies up.
  const timer = setInterval(() => {
    for (const [ws, meta] of sockets) {
      try {
        if (meta.missed >= MISSED_BEATS) ws.terminate();
        else if (authEnabled() && !getSessionUser(meta.token)) ws.close(4001, 'Signed out');
        else { meta.missed++; ws.ping(); }
      } catch (e) {
        console.error('Collaboration heartbeat failed:', e.message);
      }
    }
    const now = Date.now();
    hub.sweep(now, Infinity);   // empty rooms only: people leave when their socket does
    for (const [who, b] of buckets) {
      if (now - b.at > (limits.burst / limits.perSecond) * 1000) buckets.delete(who);   // full again
    }
  }, HEARTBEAT_MS);
  if (typeof timer.unref === 'function') timer.unref();

  return {
    enabled: true,
    hub,
    path: opts.path || '/collab',
    get connections() { return sockets.size; },
    close() {
      clearInterval(timer);
      for (const ws of sockets.keys()) { try { ws.close(); } catch { /* already gone */ } }
      return new Promise((r) => wss.close(r));
    },
  };
}
