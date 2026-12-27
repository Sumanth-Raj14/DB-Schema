// Customisable keyboard shortcuts.
//
// Every keyboard bug lives in the canonical form of a chord, so that is what
// most of these test: Ctrl and Cmd are one modifier, order is fixed, a letter
// and its shifted symbol stay distinct, and a conflict check that ignores
// context would fire on deliberate shadows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  chordFromEvent, parseChord, formatChord, DEFAULT_KEYMAP, buildKeymap,
  resolveCommand, findConflicts, remap, resetBinding, loadOverrides, saveOverrides,
  toCodeMirrorKey, chordFor, KEYMAP_EVENT,
} from '../src/utils/keymap.js';

const ev = (o) => ({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...o });

/* ── the canonical chord ───────────────────────────────────────────────── */

test('Ctrl and Cmd normalise to the same modifier', () => {
  // A Mac user's Cmd+K and a Linux user's Ctrl+K are ONE shortcut. Storing them
  // apart breaks a shared config and a cross-machine remap.
  assert.equal(chordFromEvent(ev({ ctrlKey: true, key: 'k' })), 'Mod+K');
  assert.equal(chordFromEvent(ev({ metaKey: true, key: 'k' })), 'Mod+K');
});

test('modifier order is fixed regardless of which was pressed first', () => {
  // Shift+Ctrl and Ctrl+Shift must not be two strings, or a conflict check on
  // one misses the other. Uses a non-printable key so Shift is a real modifier.
  const a = chordFromEvent(ev({ ctrlKey: true, shiftKey: true, key: 'Enter' }));
  const b = chordFromEvent(ev({ shiftKey: true, ctrlKey: true, key: 'Enter' }));
  assert.equal(a, b);
  assert.equal(a, 'Mod+Shift+Enter');
});

test('a letter is case-folded, and Ctrl+Z differs from Ctrl+Shift+Z', () => {
  // A letter's shifted form is the same letter uppercased, carrying no
  // distinguishing character — so Shift MUST be recorded, or Ctrl+Z (undo) and
  // Ctrl+Shift+Z (redo) collapse to one chord. Caught by a live resolution
  // check that had redo firing undo.
  assert.equal(chordFromEvent(ev({ ctrlKey: true, key: 'z' })), 'Mod+Z');
  assert.equal(chordFromEvent(ev({ ctrlKey: true, shiftKey: true, key: 'Z' })), 'Mod+Shift+Z');
  assert.equal(chordFromEvent(ev({ ctrlKey: true, key: 'K' })), 'Mod+K', 'case alone does not add Shift');
});

test('a shifted DIGIT or SYMBOL does not double-record Shift', () => {
  // Shift+1 arrives as '!', Shift+/ as '?', so the character already encodes
  // the shift; adding a Shift modifier would make a chord nothing produces.
  assert.equal(chordFromEvent(ev({ shiftKey: true, key: '?' })), '?');
  assert.equal(chordFromEvent(ev({ ctrlKey: true, shiftKey: true, key: '!' })), 'Mod+!');
});

test('a shifted SYMBOL is distinct from its base key', () => {
  // '/' and '?' are different keys to the user even though ? is Shift+/.
  assert.equal(chordFromEvent(ev({ key: '?' })), '?');
  assert.equal(chordFromEvent(ev({ key: '/' })), '/');
});

test('Shift IS a modifier for non-printable keys', () => {
  assert.equal(chordFromEvent(ev({ shiftKey: true, key: 'Tab' })), 'Shift+Tab');
  assert.equal(chordFromEvent(ev({ shiftKey: true, key: 'ArrowUp' })), 'Shift+ArrowUp');
});

test('a bare modifier press is not a chord', () => {
  // Holding Ctrl while reaching for the next key must not fire anything.
  assert.equal(chordFromEvent(ev({ ctrlKey: true, key: 'Control' })), '');
  assert.equal(chordFromEvent(ev({ metaKey: true, key: 'Meta' })), '');
  assert.equal(chordFromEvent(ev({ shiftKey: true, key: 'Shift' })), '');
});

test('key aliases normalise', () => {
  assert.equal(chordFromEvent(ev({ key: ' ' })), 'Space');
  assert.equal(chordFromEvent(ev({ ctrlKey: true, key: 'Escape' })), 'Mod+Escape');
});

/* ── parsing written chords ────────────────────────────────────────────── */

test('the spellings people type all parse to one canonical form', () => {
  for (const s of ['Mod+K', 'ctrl+k', 'Cmd+K', 'Command+k', 'Meta+K', 'CTRL+SHIFT+... no']) {
    // (last one is nonsense on purpose and is not asserted equal)
    if (s.includes('no')) continue;
    assert.equal(parseChord(s), 'Mod+K', s);
  }
  assert.equal(parseChord('shift+ctrl+enter'), 'Mod+Shift+Enter');
  assert.equal(parseChord('option+f'), 'Alt+F');
});

test('a duplicate modifier collapses', () => {
  assert.equal(parseChord('Ctrl+Cmd+K'), 'Mod+K');
});

test('an empty chord parses to empty', () => {
  assert.equal(parseChord(''), '');
  assert.equal(parseChord('  '), '');
  assert.equal(parseChord(null), '');
});

/* ── display ───────────────────────────────────────────────────────────── */

test('the display form is platform-specific but the stored form is not', () => {
  assert.equal(formatChord('Mod+Shift+K', 'mac'), '⌘⇧K');
  assert.equal(formatChord('Mod+Shift+K', 'other'), 'Ctrl+Shift+K');
  assert.equal(formatChord('Mod+Enter', 'mac'), '⌘↩');
});

/* ── the keymap ────────────────────────────────────────────────────────── */

test('the defaults build cleanly with no conflicts', () => {
  // A shipped keymap that fights itself is an obvious own-goal.
  const km = buildKeymap();
  assert.deepEqual(findConflicts(km), [], 'the shipped defaults must be conflict-free');
});

test('every default command has a label and a parseable chord', () => {
  for (const b of DEFAULT_KEYMAP) {
    assert.ok(b.label, `${b.command} has no label`);
    assert.equal(parseChord(b.chord), parseChord(b.chord), b.command);
    assert.ok(b.chord === '' || parseChord(b.chord), `${b.command} chord "${b.chord}" does not parse`);
  }
});

test('resolving a chord returns the bound command', () => {
  const km = buildKeymap();
  assert.equal(resolveCommand(km, 'Mod+Enter', 'editor'), 'query.run');
  assert.equal(resolveCommand(km, 'Mod+K'), 'nav.commandPalette');
  assert.equal(resolveCommand(km, 'Mod+Q'), null, 'an unbound chord returns nothing');
});

test('a scoped binding shadows the global one on the same chord', () => {
  // Rebind Run to Mod+S: inside the SQL editor Mod+S runs the query; everywhere
  // else it is still the global Save.
  const km = buildKeymap({ 'query.run': 'Mod+S' });
  assert.equal(resolveCommand(km, 'Mod+S', 'editor'), 'query.run');
  assert.equal(resolveCommand(km, 'Mod+S', 'global'), 'query.save');
  assert.equal(resolveCommand(km, 'Mod+S', 'diagram'), 'query.save', 'an unknown context falls back to global');
});

/* ── conflicts ─────────────────────────────────────────────────────────── */

test('two commands on one chord in one context is a conflict', () => {
  const km = buildKeymap({ 'query.format': 'Mod+S' });   // editor vs global: a shadow, NOT a conflict
  assert.deepEqual(findConflicts(km), []);
  // A real one: two globals on the same chord.
  const km2 = buildKeymap({ 'edit.redo': 'Mod+K' });     // nav.commandPalette is also Mod+K, both global
  const conflicts = findConflicts(km2);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].chord, 'Mod+K');
  assert.deepEqual(conflicts[0].commands.sort(), ['edit.redo', 'nav.commandPalette']);
});

test('the same chord in DIFFERENT contexts is not a conflict', () => {
  // This is the shadow case; flagging it would cry wolf.
  const km = buildKeymap({ 'query.run': 'Mod+Z' }); // editor Mod+Z vs global Undo — different contexts
  assert.deepEqual(findConflicts(km), []);
});

/* ── remapping ─────────────────────────────────────────────────────────── */

test('remapping a command records the override in canonical form', () => {
  const km = buildKeymap();
  const { overrides } = remap({}, km, 'query.run', 'cmd+shift+r');
  assert.equal(overrides['query.run'], 'Mod+Shift+R');
});

test('remapping onto an occupied chord reports what it displaced', () => {
  // A remap that silently steals another command's chord is how a shortcut
  // "stops working" for no visible reason.
  const km = buildKeymap();
  const { displaced } = remap({}, km, 'edit.redo', 'Mod+K'); // Mod+K is the command palette, both global
  assert.equal(displaced, 'nav.commandPalette');
});

test('remapping within a context does not report a different-context binding', () => {
  const km = buildKeymap();
  // query.run is 'editor'; Mod+S is the GLOBAL Save — a shadow, not a displacement.
  const { displaced } = remap({}, km, 'query.run', 'Mod+S');
  assert.equal(displaced, null);
});

test('an unusable chord is refused', () => {
  const km = buildKeymap();
  assert.throws(() => remap({}, km, 'query.run', ''), /not a usable/);
});

test('a binding resets to its default by dropping the override', () => {
  const overrides = { 'query.run': 'Mod+R' };
  const cleared = resetBinding(overrides, 'query.run');
  assert.equal('query.run' in cleared, false);
  assert.equal(buildKeymap(cleared).find((b) => b.command === 'query.run').chord, 'Mod+Enter');
});

test('a custom binding is flagged as custom', () => {
  const km = buildKeymap({ 'query.run': 'Mod+R' });
  assert.equal(km.find((b) => b.command === 'query.run').custom, true);
  assert.equal(km.find((b) => b.command === 'query.save').custom, false);
});

/* ── persistence ───────────────────────────────────────────────────────── */

test('overrides persist and a corrupt store reads as empty', () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    saveOverrides({ 'query.run': 'Mod+R' });
    assert.deepEqual(loadOverrides(), { 'query.run': 'Mod+R' });
    store.set('bbf_keymap_overrides', 'not json');
    assert.deepEqual(loadOverrides(), {});
    store.set('bbf_keymap_overrides', '["an","array"]');
    assert.deepEqual(loadOverrides(), {}, 'an array is not a valid override map');
  } finally { delete globalThis.localStorage; }
});

/* ── wiring the keymap to the places that act on it ────────────────────── */

test('toCodeMirrorKey lower-cases the letter CodeMirror matches against', () => {
  // CodeMirror matches a shifted letter by its lower-case base key plus an
  // explicit Shift, so 'Mod-Shift-F' would never fire.
  assert.equal(toCodeMirrorKey('Mod+Shift+F'), 'Mod-Shift-f');
  assert.equal(toCodeMirrorKey('Mod+Enter'), 'Mod-Enter');
  assert.equal(toCodeMirrorKey('Mod+Shift+Enter'), 'Mod-Shift-Enter');
  assert.equal(toCodeMirrorKey('Alt+ArrowUp'), 'Alt-ArrowUp');
  assert.equal(toCodeMirrorKey(''), '', 'an unbound command has no CodeMirror key');
});

test('chordFor reads a binding, and an unbound one is empty', () => {
  const km = buildKeymap({ 'query.explain': '' });
  assert.equal(chordFor(km, 'query.run'), 'Mod+Enter');
  assert.equal(chordFor(km, 'query.explain'), '');
  assert.equal(resolveCommand(km, '', 'editor'), null, 'an empty chord never fires anything');
});

test('saving overrides announces the change, so mounted consumers rebuild', () => {
  const store = new Map();
  const events = [];
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
  globalThis.window = { dispatchEvent: (e) => events.push(e.type) };
  try {
    saveOverrides({ 'query.run': 'Mod+R' });
    assert.deepEqual(events, [KEYMAP_EVENT]);
  } finally { delete globalThis.localStorage; delete globalThis.window; }
});

test('every command in the table is dispatched somewhere — the remap screen cannot lie', () => {
  // A command listed but handled by nothing (or by a hardcoded key check) would
  // show a binding the user could "change" to no effect. That is exactly what
  // the first version shipped, with grid.copy, nav.find and tab.next.
  const root = path.resolve(import.meta.dirname, '../src');
  const files = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else if (/\.(jsx?|mjs)$/.test(e.name) && !p.endsWith(path.join('utils', 'keymap.js'))) files.push(fs.readFileSync(p, 'utf8'));
  } };
  walk(root);
  const all = files.join('\n');
  for (const b of DEFAULT_KEYMAP) {
    assert.ok(all.includes(`'${b.command}'`), `${b.command} is in the keymap but nothing dispatches it`);
  }
});
