/**
 * objectFilter.js — find things in a tree of a thousand tables, and pin the
 * ones you keep coming back to.
 *
 * A flat alphabetical list is fine at fifty objects and useless at two
 * thousand, which is where real databases live. Two things fix that, and they
 * are different problems:
 *
 *   filters    narrow the tree to what you are looking at right now
 *   bookmarks  keep the six tables you actually work on within one click
 *
 * The filter language is deliberately small but honest about what it does. A
 * bare word is a substring match, because that is what people expect from a
 * search box. Anything more is opt-in:
 *
 *   invoice          contains "invoice"
 *   inv*             starts with "inv"
 *   *_audit          ends with "_audit"
 *   /^tmp_\d+$/      a regular expression, for when the rest will not do
 *   !tmp             everything that does NOT contain "tmp"
 *   a b              both terms (AND), because narrowing is the point
 *   type:view        only views
 *   schema:public    only that schema
 */

/** Split a filter string into terms, keeping a quoted phrase together. */
export function parseFilter(text) {
  const terms = [];
  const raw = String(text ?? '').trim();
  if (!raw) return terms;

  // A quoted phrase is one term even though it has a space in it — otherwise
  // "order items" could never be searched for.
  const re = /"([^"]*)"|(\S+)/g;
  let m;
  while ((m = re.exec(raw))) {
    let t = m[1] !== undefined ? m[1] : m[2];
    if (!t) continue;
    let negate = false;
    if (t.startsWith('!') && t.length > 1) { negate = true; t = t.slice(1); }

    const facet = /^(type|schema|kind):(.*)$/i.exec(t);
    if (facet) {
      terms.push({ kind: facet[1].toLowerCase() === 'kind' ? 'type' : facet[1].toLowerCase(), value: facet[2], negate });
      continue;
    }
    terms.push({ kind: 'name', value: t, negate });
  }
  return terms;
}

/**
 * Compile one term's value into a predicate over a string.
 *
 * A malformed regular expression is the interesting case: someone typing
 * `/[unclosed` mid-thought must not get an exception thrown up through render.
 * It falls back to a substring match, which is what they had a keystroke ago.
 */
export function matcher(value) {
  const v = String(value ?? '');
  if (!v) return () => true;

  const rx = /^\/(.*)\/([a-z]*)$/.exec(v);
  if (rx) {
    try {
      const re = new RegExp(rx[1], rx[2].includes('i') ? rx[2] : `${rx[2]}i`);
      return (s) => re.test(String(s ?? ''));
    } catch {
      // Half-typed regex: behave like a plain search rather than throwing.
      return (s) => String(s ?? '').toLowerCase().includes(v.toLowerCase());
    }
  }

  if (v.includes('*') || v.includes('?')) {
    // A glob. Every regex metacharacter is escaped first, then the two glob
    // characters are put back — the other order lets a `.` in a table name
    // match anything.
    const pattern = v.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    const re = new RegExp(`^${pattern}$`, 'i');
    return (s) => re.test(String(s ?? ''));
  }

  const needle = v.toLowerCase();
  return (s) => String(s ?? '').toLowerCase().includes(needle);
}

/**
 * Does one object satisfy the whole filter?
 *
 * Terms are ANDed. A search box that ORs its words gets wider as you type,
 * which is the opposite of what typing more is for.
 */
export function matches(obj, terms) {
  for (const t of terms) {
    const test = matcher(t.value);
    let hit;
    if (t.kind === 'type') hit = test(obj?.type ?? obj?.kind ?? '');
    else if (t.kind === 'schema') hit = test(obj?.schema ?? '');
    else hit = test(obj?.name ?? '');
    if (t.negate ? hit : !hit) return false;
  }
  return true;
}

/** Filter a list of objects. An empty filter returns the list untouched. */
export function filterObjects(objects, text) {
  const terms = parseFilter(text);
  if (!terms.length) return objects || [];
  return (objects || []).filter((o) => matches(o, terms));
}

/** How close a name is to a plain word: 0 exact, 1 starts with it, 2 starts a word in it, 3 otherwise. */
export function matchScore(name, word) {
  const n = String(name ?? '').toLowerCase();
  const w = String(word ?? '').toLowerCase();
  if (n === w) return 0;
  if (n.startsWith(w)) return 1;
  // A match at a word boundary beats one buried mid-word.
  return new RegExp(`[_.\\s-]${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(n) ? 2 : 3;
}

/**
 * Rank matches so the most likely one is first.
 *
 * Typing "ord" and getting `backordered_items` above `orders` is the thing
 * that makes a filter feel broken even though it matched correctly.
 */
export function rankMatches(objects, text) {
  const raw = String(text ?? '').trim().toLowerCase();
  const filtered = filterObjects(objects, text);
  if (!raw || /[*?/!:]/.test(raw)) return filtered;   // a pattern has no obvious ranking

  const score = (o) => matchScore(o?.name, raw);
  return [...filtered].sort((a, b) => score(a) - score(b)
    || String(a?.name ?? '').localeCompare(String(b?.name ?? '')));
}

/* ── bookmarks ─────────────────────────────────────────────────────────── */

const KEY = 'bbf_object_bookmarks';

/** A bookmark's identity: connection, schema and name together. */
export function bookmarkId(connectionId, schema, name) {
  return `${connectionId}::${String(schema ?? '').toLowerCase()}::${String(name ?? '').toLowerCase()}`;
}

/** Read the saved bookmarks. Never throws: storage can be unavailable. */
export function loadBookmarks() {
  try {
    const raw = localStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    // A private window, cleared storage, or a corrupt value. An empty list is
    // the right answer; throwing here would take the tree down with it.
    return [];
  }
}

function save(list) {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* nothing we can do */ }
  return list;
}

/** Replace the whole list, after a sync. */
export const replaceBookmarks = (list) => save(list);

/** Add or remove one. Returns the new list. */
export function toggleBookmark(connectionId, obj) {
  const id = bookmarkId(connectionId, obj?.schema, obj?.name);
  const list = loadBookmarks();
  const at = list.findIndex((b) => b.id === id);
  if (at !== -1) { list.splice(at, 1); return save(list); }
  list.push({
    id,
    connectionId,
    schema: obj?.schema ?? null,
    name: obj?.name,
    type: obj?.type ?? obj?.kind ?? 'table',
  });
  return save(list);
}

export function isBookmarked(connectionId, obj, list = null) {
  const id = bookmarkId(connectionId, obj?.schema, obj?.name);
  return (list || loadBookmarks()).some((b) => b.id === id);
}

/** The bookmarks for one connection, in a stable order. */
export function bookmarksFor(connectionId, list = null) {
  return (list || loadBookmarks())
    .filter((b) => String(b.connectionId) === String(connectionId))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

/**
 * Drop bookmarks pointing at objects that no longer exist.
 *
 * Called after a refresh. Without it a renamed or dropped table sits in the
 * list forever and fails every time it is clicked.
 */
export function pruneBookmarks(connectionId, existingObjects) {
  const live = new Set((existingObjects || []).map((o) => bookmarkId(connectionId, o.schema, o.name)));
  const list = loadBookmarks();
  const kept = list.filter((b) => String(b.connectionId) !== String(connectionId) || live.has(b.id));
  return kept.length === list.length ? list : save(kept);
}
