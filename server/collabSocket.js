/**
 * collabSocket.js — the WebSocket transport for collaboration.
 *
 * The state machine is in collab.js and has no idea sockets exist; this is the
 * wiring. Keeping them apart is what let the CRDT be fuzz-tested over hundreds
 * of interleavings without opening a single connection.
 *
 * Protocol (JSON, one message per frame):
 *   -> { type:'hello', room, doc?, name }        join
 *   -> { type:'where', where }                   what I am looking at
 *   -> { type:'cursor', line, col }              where my caret is
 *   -> { type:'op', doc, op }                    a CRDT operation
 *   -> { type:'ping' }                           keepalive
 *   <- { type:'welcome', id, peers, snapshot? }
 *   <- { type:'peers', peers }
 *   <- { type:'op', doc, op }
 *   <- { type:'error', error }
 */
import { randomUUID } from 'node:crypto';
import { createHub } from './collab.js';

const HEARTBEAT_MS = 15_000;
const PEER_TIMEOUT_MS = 45_000;
const MAX_MESSAGE = 64 * 1024;

/**
 * Attach to an existing HTTP server.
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
  const wss = new WebSocketServer({ server, path: opts.path || '/collab', maxPayload: MAX_MESSAGE });
  const sockets = new Map(); // ws -> { id, room, name }

  const send = (ws, msg) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };

  /** Everyone in a room except, optionally, one socket. */
  const broadcast = (roomName, msg, except) => {
    for (const [ws, meta] of sockets) {
      if (meta.room !== roomName || ws === except) continue;
      send(ws, msg);
    }
  };

  const peersOf = (roomName) => hub.room(roomName).presence.list();

  wss.on('connection', (ws) => {
    const id = randomUUID();
    sockets.set(ws, { id, room: null, name: 'Someone' });

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        // A malformed frame must not take the connection down: one bad client
        // would otherwise disconnect itself mid-edit with no explanation.
        return send(ws, { type: 'error', error: 'That was not valid JSON.' });
      }

      const meta = sockets.get(ws);
      if (!meta) return undefined;
      const now = Date.now();

      switch (msg.type) {
        case 'hello': {
          const roomName = String(msg.room || 'default');
          meta.room = roomName;
          meta.name = String(msg.name || 'Someone').slice(0, 60);
          const room = hub.room(roomName);
          room.presence.join(id, { name: meta.name, where: msg.doc || null, at: now });

          send(ws, {
            type: 'welcome',
            id,
            peers: peersOf(roomName),
            // A late joiner needs the document as it stands, not just future ops.
            snapshot: msg.doc ? room.snapshot(msg.doc) : null,
          });
          broadcast(roomName, { type: 'peers', peers: peersOf(roomName) }, ws);
          return undefined;
        }

        case 'where':
        case 'cursor': {
          if (!meta.room) return send(ws, { type: 'error', error: 'Send hello first.' });
          const room = hub.room(meta.room);
          room.presence.update(id, msg.type === 'where'
            ? { where: msg.where || null, cursor: null, at: now }
            : { cursor: { line: msg.line, col: msg.col }, at: now });
          broadcast(meta.room, { type: 'peers', peers: peersOf(meta.room) });
          return undefined;
        }

        case 'op': {
          if (!meta.room) return send(ws, { type: 'error', error: 'Send hello first.' });
          const key = String(msg.doc || '');
          if (!key) return send(ws, { type: 'error', error: 'An op needs a doc.' });
          const doc = hub.room(meta.room).doc(key, 'server');
          // The server holds a replica too, so a peer arriving later gets a
          // correct snapshot rather than a partial replay.
          const changed = doc.apply(msg.op);
          hub.room(meta.room).presence.update(id, { at: now });
          if (changed) broadcast(meta.room, { type: 'op', doc: key, op: msg.op }, ws);
          return undefined;
        }

        case 'ping': {
          if (meta.room) hub.room(meta.room).presence.update(id, { at: now });
          return send(ws, { type: 'pong' });
        }

        default:
          return send(ws, { type: 'error', error: `Unknown message type "${msg.type}".` });
      }
    });

    ws.on('close', () => {
      const meta = sockets.get(ws);
      sockets.delete(ws);
      if (meta?.room) {
        hub.room(meta.room).presence.leave(id);
        broadcast(meta.room, { type: 'peers', peers: peersOf(meta.room) });
      }
    });

    ws.on('error', () => { /* close fires next and does the cleanup */ });
  });

  // A dropped connection is not always a clean close (a laptop lid, a lost
  // network). Sweep on a timer so a ghost peer does not stay in the list.
  const timer = setInterval(() => {
    const now = Date.now();
    for (const name of hub.list()) {
      const gone = hub.room(name).presence.reap(now, PEER_TIMEOUT_MS);
      if (gone.length) broadcast(name, { type: 'peers', peers: peersOf(name) });
    }
    hub.sweep(now, PEER_TIMEOUT_MS);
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
