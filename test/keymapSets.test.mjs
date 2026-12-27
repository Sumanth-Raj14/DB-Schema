// Named keymap sets, and the conflict check that has to earn its warning.
//
// A conflict warning that fires on a deliberate shadow (the same chord meaning
// one thing in the SQL editor and another everywhere else) is worse than no
// warning: people learn to click past it, and the real double-binding goes with
// it. Most of this file is that distinction.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  KEYMAP_SETS, activeSetId, conflictsIn, findConflicts,
  buildKeymap, resolveCommand, parseChord, chordFor, DEFAULT_KEYMAP,
} from '../src/utils/keymap.js';

/* ── conflicts are per-scope ───────────────────────────────────────────── */

test('the same chord in two scopes is NOT a conflict', () => {
  // query.run is scoped to the editor, edit.undo is global. Both on Mod+Z is a
  // shadow, which resolveCommand implements on purpose — flagging it would make
  // the warning meaningless.
  const km = buildKeymap({ 'query.run': 'Mod+Z' });
  assert.deepEqual(conflictsIn(km), []);
  assert.equal(resolveCommand(km, 'Mod+Z', 'editor'), 'query.run');
  assert.equal(resolveCommand(km, 'Mod+Z', 'global'), 'edit.undo');
});

test('two commands on one chord in ONE scope is a conflict, with both names', () => {
  // Both global: nothing decides which one runs, so this is the case worth a
  // warning.
  const km = buildKeymap({ 'edit.redo': 'Mod+K' });
  const [c, ...rest] = conflictsIn(km);
  assert.deepEqual(rest, [], 'exactly one conflict');
  assert.equal(c.chord, 'Mod+K');
  assert.deepEqual([...c.commands].sort(), ['edit.redo', 'nav.commandPalette']);
});

test('a conflict inside the EDITOR scope is found too', () => {
  // The scope rule must not degrade into "only global conflicts count".
  const km = buildKeymap({ 'query.explain': 'Mod+Enter' }); // query.run is also Mod+Enter, both editor
  const [c] = conflictsIn(km);
  assert.equal(c.when, 'editor');
  assert.deepEqual([...c.commands].sort(), ['query.explain', 'query.run']);
});

test('unbound commands do not pile up into a fake conflict', () => {
  // Two commands with no chord share the empty string. Counting that as a
  // collision would warn about shortcuts that cannot fire at all.
  const km = buildKeymap({ 'edit.undo': '', 'edit.redo': '' });
  assert.deepEqual(conflictsIn(km), []);
});

test('findConflicts is still the same function under its old name', () => {
  // Older callers import that name; the alias has to be the real check, not a
  // stub that quietly returns nothing.
  assert.equal(findConflicts, conflictsIn);
});

/* ── the sets ──────────────────────────────────────────────────────────── */

test('every shipped set is conflict-free once applied', () => {
  // A set that fights itself — or fights a default it does not override — would
  // ship the exact warning the picker is meant to avoid.
  for (const s of KEYMAP_SETS) {
    assert.deepEqual(conflictsIn(buildKeymap(s.overrides)), [], `${s.id} has a conflict`);
  }
});

test('every set binds real commands to parseable, canonical chords', () => {
  const commands = new Set(DEFAULT_KEYMAP.map((b) => b.command));
  for (const s of KEYMAP_SETS) {
    assert.ok(s.id && s.label, 'a set needs an id and a label');
    for (const [command, chord] of Object.entries(s.overrides)) {
      assert.ok(commands.has(command), `${s.id} binds unknown command ${command}`);
      assert.ok(parseChord(chord), `${s.id}: "${chord}" is not a usable chord`);
      // Written canonically, so activeSetId and the saved form agree without a
      // normalising pass on load.
      assert.equal(parseChord(chord), chord, `${s.id}: ${command} is not canonical`);
    }
  }
});

test('Default is the EMPTY set, so it tracks later default changes', () => {
  const def = KEYMAP_SETS.find((s) => s.id === 'default');
  assert.deepEqual(def.overrides, {});
  // Applying it leaves nothing marked custom — it clears, it does not re-write
  // today's defaults into storage where tomorrow's would never reach the user.
  assert.equal(buildKeymap(def.overrides).some((b) => b.custom), false);
});

test('the DataGrip set actually moves the bindings it claims', () => {
  // The failure a set prevents is being a label with no effect, so check what
  // the app asks at keypress time, not the table.
  const dg = KEYMAP_SETS.find((s) => s.id === 'datagrip');
  const km = buildKeymap(dg.overrides);
  assert.equal(resolveCommand(km, 'Mod+Alt+L', 'editor'), 'query.format');
  assert.equal(resolveCommand(km, 'Mod+Shift+A', 'global'), 'nav.commandPalette');
  assert.equal(resolveCommand(km, 'Mod+K', 'global'), null, 'the default palette chord is released');
  // Mod+Shift+Enter is Complete Statement in those IDEs, so Explain must leave it.
  assert.equal(resolveCommand(km, 'Mod+Shift+Enter', 'editor'), null);
  // …and what the set does NOT list stays at the default rather than being unbound.
  assert.equal(chordFor(km, 'query.run'), 'Mod+Enter');
});

/* ── which set am I on ─────────────────────────────────────────────────── */

test('a set recognises itself, and a hand remap makes it Custom', () => {
  for (const s of KEYMAP_SETS) assert.equal(activeSetId(s.overrides), s.id);
  const dg = KEYMAP_SETS.find((s) => s.id === 'datagrip');
  assert.equal(activeSetId({ ...dg.overrides, 'edit.undo': 'Mod+Y' }), null);
  // One binding short of the set is not the set either.
  const short = { ...dg.overrides };
  delete short['query.format'];
  assert.equal(activeSetId(short), null);
});

test('a set is recognised through another spelling of the same chord', () => {
  // Overrides can arrive from a hand-edited store or an older save; 'ctrl+alt+l'
  // and 'Mod+Alt+L' are one chord, and a picker that showed Custom for the set
  // the user is plainly on would invite them to re-apply it.
  const dg = KEYMAP_SETS.find((s) => s.id === 'datagrip');
  const typed = Object.fromEntries(Object.entries(dg.overrides).map(([k, v]) => [k, v.toLowerCase().replace('mod', 'ctrl')]));
  assert.equal(activeSetId(typed), 'datagrip');
});

test('no overrides at all reads as Default, including undefined', () => {
  assert.equal(activeSetId({}), 'default');
  assert.equal(activeSetId(undefined), 'default');
});
