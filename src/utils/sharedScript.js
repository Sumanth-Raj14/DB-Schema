// sharedScript.js — one saved script being typed in together, over the collaboration
// socket (server/collabSocket.js) with its shared text (server/collab.js). No DOM and no
// React, so a test can run two of these against a real server.
//
// The rule it keeps: text typed here is never dropped without a trace. After a lost
// connection the two copies hand each other what is missing. When the server's session is
// a new one (restarted, or left empty), a text that would be lost that way is handed to
// the caller to keep.
import { createDoc } from '../../server/collab.js';

const FRAME = 80; // changes in one message, which the socket limits to 8 KiB
const lf = (s) => String(s ?? '').replace(/\r\n?/g, '\n');
const opKey = (op) => `${op.type} ${op.id}`;

/** The one stretch in which `b` differs from `a`, as [from, to, insert] in `a`. */
export function difference(a, b) {
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  // Never between the two halves of one character.
  if (start && /[\uD800-\uDBFF]/.test(a[start - 1])) start--;
  if (end && /[\uDC00-\uDFFF]/.test(a[a.length - end])) end--;
  return [start, a.length - end, b.slice(start, b.length - end)];
}

/**
 * `connect()`: a new WebSocket to /collab, signed in.
 * `getText` / `getBase`: this side's text before joining, and as last loaded or saved.
 * `onText(text, keep)`: show this text; `keep`, unless null, has to be put somewhere else
 *   first, and false means it could not be.
 * `onState(patch)`, `onEnd(reason, detail)`.
 */
export function sharedScript({ scriptId, connect, getText, getBase, onText, onState, onEnd, retryMs = 1000 }) {
  const site = `c-${Math.random().toString(36).slice(2, 10)}`;
  const key = `script:${scriptId}`;
  let doc = null;      // this side's copy of the shared text
  let epoch = null;    // which session of the server's that copy belongs to
  let saved = null;    // the saved script, as the server last gave it
  let canType = false;
  let joined = false;  // the socket now open is in the session
  let stopped = false;
  let socket = null;
  let wait = retryMs;

  const stop = () => { stopped = true; socket?.close(); };
  const end = (reason, detail) => { if (stopped) return; stop(); onEnd(reason, detail); };
  // While there is no connection, changes stay in `doc`; joining again sends them.
  const send = (ops) => {
    if (!joined) return;
    for (let i = 0; i < ops.length; i += FRAME) socket.send(JSON.stringify({ type: 'op', doc: key, ops: ops.slice(i, i + FRAME) }));
  };

  /** Make the changes [from, to, insert], given in the text this side has. */
  function edit(changes) {
    const before = doc.text();
    const ops = [];
    // From the last one back, so that the earlier positions still hold. The shared text
    // counts characters, not the two units an editor gives an emoji.
    for (const [from, to, insert] of [...changes].reverse()) {
      const at = [...before.slice(0, from)].length;
      for (const op of doc.deleteRange(at, [...before.slice(from, to)].length)) ops.push(op);
      for (const op of doc.insertText(at, insert)) ops.push(op);
    }
    send(ops);
  }

  function welcome(msg) {
    canType = msg.canType;
    const theirs = msg.snapshot.ops;
    if (msg.epoch === epoch) {
      // The same session as before: each side takes what the other has and it has not.
      const there = new Set(theirs.map(opKey));
      for (const op of theirs) doc.apply(op);
      joined = true;
      if (canType) send(doc.ops().filter((op) => !there.has(opKey(op))));
      onText(doc.text(), null);
    } else {
      const mine = lf(doc ? doc.text() : getText());
      const next = createDoc(site);
      for (const op of theirs) next.apply(op);
      const text = next.text();
      const differs = mine !== text && mine !== msg.saved;
      // Nobody else has been in this session and nobody saved over what this side started
      // from: its unsaved typing becomes the shared text.
      const seed = differs && msg.fresh && canType && (msg.saved === lf(getBase()) || msg.saved === saved);
      if (onText(seed ? mine : text, differs && !seed && mine.trim() ? mine : null) === false) { end('noRoom'); return; }
      doc = next;
      epoch = msg.epoch;
      joined = true;
      if (seed) edit([difference(text, mine)]);
    }
    saved = msg.saved;
    wait = retryMs;
    onState({ joined: true, online: true, canType, count: msg.peers.length });
  }

  function receive(msg) {
    if (msg.type === 'welcome') { welcome(msg); return; }
    if (msg.type === 'peers') onState({ count: msg.peers.length });
    else if (msg.type === 'error') end(msg.code || 'failed', msg.error);
    else if (joined && msg.doc === key && (msg.type === 'op' || msg.type === 'ops')) {
      for (const op of msg.ops || [msg.op]) doc.apply(op);
      onText(doc.text(), null);
    }
  }

  function open() {
    if (stopped) return;
    socket = connect();
    socket.onopen = () => socket.send(JSON.stringify({ type: 'hello', script: scriptId, epoch }));
    socket.onmessage = (e) => { if (!stopped) receive(JSON.parse(e.data)); };
    socket.onerror = () => {}; // a close follows
    socket.onclose = (e) => {
      joined = false;
      if (stopped) return;
      if (e.code === 4001) { end('signedOut'); return; }
      if (e.code === 1008) { end('failed', 'Too many messages'); return; }
      if (!doc) { end('unreachable'); return; }
      onState({ online: false });
      setTimeout(open, wait);
      wait = Math.min(wait * 2, retryMs * 5);
    };
  }
  open();

  return {
    stop,
    text: () => (doc ? doc.text() : null),
    /** A change made in this editor (a CodeMirror ChangeSet on the text this side has). */
    local(changes) {
      if (stopped || !doc || !canType) return;
      const list = [];
      changes.iterChanges((from, to, _from, _to, inserted) => list.push([from, to, inserted.toString()]));
      edit(list);
    },
  };
}
