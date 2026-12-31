/**
 * collab.js — real-time collaboration: presence, and a CRDT for shared text.
 *
 * Two halves, and they are worth separating because they have very different
 * costs and very different value:
 *
 *   PRESENCE — who else is here, what are they looking at, where is their
 *   cursor. Cheap, and it is what stops two people editing the same script
 *   without knowing. This is most of the benefit.
 *
 *   SHARED EDITING — two people typing in one document. Needs a CRDT, because
 *   "last write wins" loses keystrokes and operational transform needs a
 *   central authority that can reorder. The RGA below is the simplest CRDT that
 *   converges for text: every character gets a unique id, insertions name the
 *   character they follow, deletions are tombstones. Concurrent edits converge
 *   to the same string on every peer regardless of arrival order — which is the
 *   only property that matters, and the one this file's tests check hardest.
 *
 * Transport-agnostic: this is the state machine. The WebSocket wiring lives in
 * the route so the logic can be tested without sockets.
 */

/* ── presence ──────────────────────────────────────────────────────────── */

export function createPresence() {
  const peers = new Map(); // id -> { id, name, colour, at, where, cursor }
  return {
    join(id, info = {}) {
      peers.set(id, {
        id,
        name: info.name || 'Someone',
        // A stable colour per peer so the same person keeps the same marker
        // for the whole session. Derived from the id, not assigned in order,
        // so a reconnect does not shuffle everyone's colours.
        colour: info.colour || colourFor(id),
        where: info.where || null,
        cursor: null,
        at: info.at ?? 0,
      });
      return this.list();
    },
    update(id, patch = {}) {
      const p = peers.get(id);
      if (!p) return null;
      Object.assign(p, patch, { at: patch.at ?? p.at });
      return p;
    },
    leave(id) { peers.delete(id); return this.list(); },
    list() { return [...peers.values()]; },
    /** Everyone looking at the same thing as this peer. */
    othersAt(id) {
      const me = peers.get(id);
      if (!me?.where) return [];
      return [...peers.values()].filter((p) => p.id !== id && p.where === me.where);
    },
    /** Drop peers that have not been heard from — a closed laptop never says goodbye. */
    reap(now, timeout = 45_000) {
      const gone = [];
      for (const [id, p] of peers) {
        if (now - p.at > timeout) { gone.push(id); peers.delete(id); }
      }
      return gone;
    },
    get size() { return peers.size; },
  };
}

const COLOURS = ['#e11d48', '#0891b2', '#7c3aed', '#ea580c', '#16a34a', '#c026d3', '#0284c7', '#ca8a04'];

export function colourFor(id) {
  let h = 2166136261;
  for (const ch of String(id)) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return COLOURS[Math.abs(h) % COLOURS.length];
}

/* ── RGA: a convergent replicated text ─────────────────────────────────── */

const ROOT = '0@root';

/**
 * A shared text document.
 *
 * Every character is `{ id, ch, after, deleted }`. `id` is `counter@site`,
 * unique across peers without coordination. `after` names the character this
 * one was inserted behind, so two peers inserting at the same place both know
 * where they belong; ties are broken by comparing ids, which every peer does
 * identically. That is what makes it converge.
 */
export function createDoc(site, initial = '') {
  const chars = new Map();          // id -> char
  const order = [];                 // insertion-resolved order, ROOT first
  let counter = 0;
  const clock = new Map();          // site -> highest counter seen
  const pending = new Map();        // parent id -> inserts waiting for it
  let held = 0;                     // how many inserts are waiting, over all parents
  let last = 0;                     // where the last character went in: a run of text continues there

  const doc = {
    site,
    /** The visible text. */
    text() {
      let out = '';
      for (const c of order) if (!c.deleted) out += c.ch;
      return out;
    },
    /** Every id in order, for tests and cursor mapping. */
    ids() { return order.map((c) => c.id); },
    /** What the document keeps: every character, deleted ones included, and inserts still waiting. */
    get size() { return chars.size - 1 + held; },
    get held() { return held; },
    has(id) { return chars.has(id); },
    placed(id) { return isPlaced(id); },

    /** Local insert at a visible index. Returns the op to broadcast. */
    insert(index, ch) {
      const after = visibleIdAt(order, index);
      const op = { type: 'ins', id: `${++counter}@${site}`, ch, after };
      applyLocal(op);
      return op;
    },

    /** Local insert of a run of text at a visible index. Returns the ops to broadcast. */
    insertText(index, text) {
      let after = visibleIdAt(order, index);
      return [...text].map((ch) => {
        const op = { type: 'ins', id: `${++counter}@${site}`, ch, after };
        applyLocal(op);
        after = op.id;
        return op;
      });
    },

    /** Local delete of `count` visible characters from `index`, in one pass. */
    deleteRange(index, count) {
      const ops = [];
      let at = 0;
      for (let i = 0; i < order.length && ops.length < count; i++) {
        const c = order[i];
        if (c.deleted || at++ < index) continue;
        c.deleted = true;
        ops.push({ type: 'del', id: c.id });
      }
      return ops;
    },

    /** Local delete of the visible character at `index`. */
    delete(index) {
      const target = order.filter((c) => !c.deleted)[index];
      if (!target) return null;
      const op = { type: 'del', id: target.id };
      applyLocal(op);
      return op;
    },

    /** Apply an op from anywhere. Idempotent: replaying is harmless. */
    apply(op) {
      if (!op) return false;
      if (op.type === 'ins') {
        if (chars.has(op.id) && !chars.get(op.id).orphan) return false;   // already seen
        // Keep the local counter ahead of everything received, not only of this
        // site's own ids: a new character must outrank what is already behind the
        // same parent, or typing in the middle of a text lands after its end.
        const [n, s] = String(op.id).split('@');
        clock.set(s, Math.max(clock.get(s) || 0, Number(n)));
        counter = Math.max(counter, Number(n));

        // CAUSAL DELIVERY. An insert whose parent has not arrived cannot be
        // placed yet: guessing a position (the front, say) makes the result
        // depend on arrival order, which is exactly what a CRDT must not do —
        // measured as "hi!" arriving reversed and converging to "!ih". So hold
        // it until the parent lands, then drain.
        if (op.after && op.after !== ROOT && !isPlaced(op.after)) {
          const waiting = pending.get(op.after) || [];
          if (!waiting.some((w) => w.id === op.id)) { waiting.push(op); held++; }
          pending.set(op.after, waiting);
          return true;
        }

        insertChar(op);
        drainPending(op.id);
        return true;
      }
      if (op.type === 'del') {
        const c = chars.get(op.id);
        // A delete may arrive BEFORE the insert it refers to. Recording the
        // tombstone anyway means the character is already dead when it lands.
        if (!c) { chars.set(op.id, { id: op.id, ch: '', after: null, deleted: true, orphan: true }); return true; }
        if (c.deleted) return false;
        c.deleted = true;
        return true;
      }
      return false;
    },

    /** Every op needed to rebuild this document, for a peer joining late. */
    ops() {
      return order.filter((c) => c.id !== ROOT).map((c) => ({
        type: 'ins', id: c.id, ch: c.ch, after: c.after,
      })).concat(
        order.filter((c) => c.deleted && c.id !== ROOT).map((c) => ({ type: 'del', id: c.id })),
      );
    },
  };

  function applyLocal(op) {
    if (op.type === 'ins') insertChar(op);
    else chars.get(op.id).deleted = true;
  }

  function insertChar(op) {
    // Depth in the insertion tree; ROOT is 0.
    const depth = (chars.get(op.after)?.depth ?? 0) + 1;
    // The id's two halves are kept, so the loop below splits no strings.
    const [n, from] = String(op.id).split('@');
    const c = { id: op.id, ch: op.ch, after: op.after, deleted: false, depth, n: Number(n), from };
    // An orphan tombstone means a delete for this character already arrived.
    const existing = chars.get(op.id);
    if (existing?.orphan) c.deleted = true;
    chars.set(op.id, c);

    const parentIdx = order[last]?.id === op.after ? last : order.findIndex((x) => x.id === op.after);
    // Callers buffer until the parent exists, so -1 should be unreachable;
    // appending rather than prepending keeps a stray replay in order.
    let at = parentIdx === -1 ? order.length : parentIdx + 1;

    // Find the insertion point among the parent's children.
    //
    // Skipping only the immediate siblings is WRONG, and it took a three-peer
    // test to show it: after a sibling come that sibling's own descendants, so
    // stopping at the next sibling drops the new character into the middle of
    // someone else's subtree — and two peers doing that in different orders
    // end up with different text ("142ase3" vs "124ase3"). The whole point of
    // the CRDT is that this cannot happen, so a winning sibling's entire
    // subtree has to be skipped.
    // `order` lists a parent before its whole subtree, so depth alone says where
    // each element sits: deeper than a child of the parent is inside a sibling we
    // just skipped, shallower is outside the parent. Walking up each element's
    // chain instead made one insert quadratic, which stalls the server.
    while (at < order.length) {
      const e = order[at];
      if (e.depth < depth) break;   // we have left the parent's subtree entirely
      // A direct sibling. Ids are compared identically on every peer (the order
      // of idLess), which is what makes the resulting order the same everywhere.
      if (e.depth === depth && !(e.n > c.n || (e.n === c.n && e.from > c.from))) break;
      at++;
    }
    order.splice(at, 0, c);
    last = at;
  }

  /** A character is "placed" once it actually sits in `order`. */
  function isPlaced(id) {
    const c = chars.get(id);
    return !!c && !c.orphan;
  }

  /** Apply anything that was waiting for `id` to arrive, and whatever waited for that. */
  function drainPending(id) {
    // A list, not recursion: a long chain received backwards overflowed the stack.
    const landed = [id];
    while (landed.length) {
      const parent = landed.pop();
      const waiting = pending.get(parent);
      if (!waiting) continue;
      pending.delete(parent);
      held -= waiting.length;
      for (const op of waiting) {
        if (chars.has(op.id) && !chars.get(op.id).orphan) continue;
        insertChar(op);
        landed.push(op.id);
      }
    }
  }

  order.push({ id: ROOT, ch: '', after: null, deleted: true, depth: 0 });
  chars.set(ROOT, order[0]);
  doc.insertText(0, initial);

  return doc;
}

/** Total order over ids: higher counter first, then site name. Deterministic everywhere. */
export function idLess(a, b) {
  const [an, as] = String(a).split('@');
  const [bn, bs] = String(b).split('@');
  const ai = Number(an);
  const bi = Number(bn);
  if (ai !== bi) return ai > bi;
  return as > bs;
}

function visibleIdAt(order, index) {
  const visible = order.filter((c) => !c.deleted);
  if (index <= 0) return ROOT;
  const c = visible[index - 1];
  return c ? c.id : (order[order.length - 1]?.id ?? ROOT);
}

/* ── a room: presence plus one document ────────────────────────────────── */

export function createRoom(name) {
  const presence = createPresence();
  const docs = new Map();
  return {
    name,
    presence,
    doc(key, site) {
      if (!docs.has(key)) docs.set(key, createDoc(site || 'server'));
      return docs.get(key);
    },
    /** Start a document over, from a given text. */
    reset(key, site, initial) {
      docs.set(key, createDoc(site, initial));
      return docs.get(key);
    },
    hasDoc(key) { return docs.has(key); },
    get docCount() { return docs.size; },
    /** Characters kept across this room's documents. */
    get size() { let n = 0; for (const d of docs.values()) n += d.size; return n; },
    /** Broadcast payload for a peer joining a document mid-session. */
    snapshot(key) {
      const d = docs.get(key);
      return d ? { text: d.text(), ops: d.ops() } : null;
    },
  };
}

export function createHub() {
  const rooms = new Map();
  return {
    room(name) {
      if (!rooms.has(name)) rooms.set(name, createRoom(name));
      return rooms.get(name);
    },
    /** Drop rooms nobody is in, so an idle server does not grow forever. */
    sweep(now, timeout = 45_000) {
      const closed = [];
      for (const [name, room] of rooms) {
        room.presence.reap(now, timeout);
        if (room.presence.size === 0) { rooms.delete(name); closed.push(name); }
      }
      return closed;
    },
    get size() { return rooms.size; },
    list() { return [...rooms.keys()]; },
  };
}
