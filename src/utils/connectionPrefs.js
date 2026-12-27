/**
 * connectionPrefs.js — client-side connection UX state (favorites + recents).
 *
 * These are per-user preferences, not connection definitions, so they live in
 * localStorage rather than the server store. Pure helpers around a tiny schema
 * so they can be unit-tested and shared by the manager and the picker.
 */

const FAV_KEY = 'bbf_conn_favorites';
const RECENT_KEY = 'bbf_conn_recent';
const RECENT_MAX = 8;

function read(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota / unavailable */ }
}

/** @returns {Set<number>} favorite connection ids. */
export function loadFavorites() {
  return new Set((read(FAV_KEY, []) || []).map(Number));
}

/** Toggle a favorite and persist. @returns {Set<number>} the new set. */
export function toggleFavorite(id) {
  const set = loadFavorites();
  set.has(Number(id)) ? set.delete(Number(id)) : set.add(Number(id));
  write(FAV_KEY, [...set]);
  return set;
}

export function isFavorite(id) {
  return loadFavorites().has(Number(id));
}

/** @returns {number[]} recently-connected ids, most-recent first. */
export function loadRecent() {
  return (read(RECENT_KEY, []) || []).map(Number);
}

/** Record a successful connect. @returns {number[]} the new recent list. */
export function pushRecent(id) {
  const next = [Number(id), ...loadRecent().filter((x) => x !== Number(id))].slice(0, RECENT_MAX);
  write(RECENT_KEY, next);
  return next;
}

/** Drop ids that no longer correspond to a saved connection. */
export function pruneMissing(existingIds) {
  const keep = new Set(existingIds.map(Number));
  const favs = [...loadFavorites()].filter((id) => keep.has(id));
  write(FAV_KEY, favs);
  write(RECENT_KEY, loadRecent().filter((id) => keep.has(id)));
}
