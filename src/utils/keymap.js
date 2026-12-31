/**
 * keymap.js — customisable keyboard shortcuts.
 *
 * The shortcuts were `if (isMod && e.key === 's')` scattered through App and a
 * dozen components. That is un-remappable by definition, and a workbench whose
 * Ctrl+Enter someone cannot move to Cmd+Enter loses to one they can.
 *
 * The whole thing turns on ONE canonical form for a key chord, because that is
 * where every keyboard bug lives:
 *
 *   - Ctrl on Windows/Linux and ⌘ on macOS are the SAME shortcut. Storing them
 *     apart means a Mac user's remap does not apply on their Linux box, and a
 *     config shared between them fights itself. Both normalise to `Mod`.
 *   - modifier ORDER must be fixed, or `Ctrl+Shift+K` and `Shift+Ctrl+K` are two
 *     different strings for one chord and a conflict check misses them.
 *   - the key is case-folded (`K` not `k`) but a letter and its shifted symbol
 *     stay distinct (`/` vs `?`).
 *
 * Pure: an event or a string in, a canonical chord out; a keymap in, the
 * command out. No DOM beyond reading a KeyboardEvent's own fields.
 */

const MOD_ORDER = ['Mod', 'Ctrl', 'Alt', 'Shift'];

/**
 * Named keys whose value is normalised to a stable token, keyed by the
 * lower-case form. Covers both the abbreviations people type (esc, del, up) and
 * the full DOM names in lower case (enter, tab, arrowup) — a chord typed as
 * "shift+ctrl+enter" must land on the same "Enter" the browser reports.
 */
const KEY_ALIASES = {
  ' ': 'Space', space: 'Space', spacebar: 'Space',
  esc: 'Escape', escape: 'Escape', del: 'Delete', delete: 'Delete',
  return: 'Enter', enter: 'Enter', tab: 'Tab', backspace: 'Backspace',
  home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', insert: 'Insert',
  up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight',
  arrowup: 'ArrowUp', arrowdown: 'ArrowDown', arrowleft: 'ArrowLeft', arrowright: 'ArrowRight',
};

/** Canonicalise one key name. */
function normalizeKey(key) {
  const k = String(key ?? '');
  const alias = KEY_ALIASES[k.toLowerCase()];
  if (alias) return alias;
  // A single letter is upper-cased so 'k' and 'K' (shift held) are one key; the
  // Shift modifier already records whether shift was down.
  if (k.length === 1) return k.toUpperCase();
  // A named key ('Enter', 'ArrowUp', 'F5') keeps its case.
  return k;
}

/**
 * The canonical chord for a KeyboardEvent.
 *
 * Returns '' for a bare modifier press (holding Ctrl alone is not a chord), so
 * the handler does not fire a command while the user is still assembling one.
 */
export function chordFromEvent(e) {
  if (!e) return '';
  const key = normalizeKey(e.key);
  if (['Control', 'Meta', 'Alt', 'Shift'].includes(key)) return '';

  const parts = [];
  // Ctrl and Meta both become Mod — the cross-platform "the command key".
  if (e.ctrlKey || e.metaKey) parts.push('Mod');
  if (e.altKey) parts.push('Alt');
  // When Shift is a meaningful modifier:
  //   - a LETTER: yes. Its shifted form is the same letter uppercased, so it
  //     carries no distinguishing character — Ctrl+Z and Ctrl+Shift+Z are
  //     different chords and every editor treats them so.
  //   - a named key (Enter, Tab, arrows, F-keys): yes.
  //   - a digit or symbol: NO. Shift+/ already arrives as '?', Shift+1 as '!',
  //     so the character encodes the shift; recording it too would double-count.
  if (e.shiftKey && shiftIsModifier(key)) parts.push('Shift');
  parts.push(key);
  return orderChord(parts);
}

/** Does Shift act as a distinct modifier for this (already-normalised) key? */
function shiftIsModifier(key) {
  if (key.length !== 1) return true;      // Enter, Tab, ArrowUp, F5 … — Shift is real
  return /^[A-Z]$/.test(key);             // a letter — keep Shift; a digit/symbol carries it
}

/** Put the modifiers of a parsed chord into the fixed order. */
function orderChord(parts) {
  const mods = parts.filter((p) => MOD_ORDER.includes(p)).sort((a, b) => MOD_ORDER.indexOf(a) - MOD_ORDER.indexOf(b));
  const keys = parts.filter((p) => !MOD_ORDER.includes(p));
  return [...mods, ...keys].join('+');
}

/**
 * Parse a written chord ("Mod+Shift+K", "ctrl+k", "Cmd+Enter") into the
 * canonical form, tolerating the spellings people actually type.
 */
export function parseChord(str) {
  const raw = String(str ?? '').trim();
  if (!raw) return '';
  const tokens = raw.split('+').map((t) => t.trim()).filter(Boolean);
  const parts = [];
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (low === 'mod' || low === 'cmd' || low === 'command' || low === 'ctrl' || low === 'control') parts.push('Mod');
    else if (low === 'meta' || low === 'super' || low === 'win') parts.push('Mod');
    else if (low === 'alt' || low === 'option' || low === 'opt') parts.push('Alt');
    else if (low === 'shift') parts.push('Shift');
    else parts.push(normalizeKey(tok));
  }
  // De-duplicate (Ctrl+Cmd+K → one Mod) while keeping the key.
  return orderChord([...new Set(parts)]);
}

/**
 * Render a chord for display on the current platform. On macOS the symbols;
 * elsewhere the words. This is presentation only — the stored form stays Mod+K.
 */
export function formatChord(chord, platform = detectPlatform()) {
  const mac = platform === 'mac';
  const symbol = {
    Mod: mac ? '⌘' : 'Ctrl', Alt: mac ? '⌥' : 'Alt', Shift: mac ? '⇧' : 'Shift',
    Enter: mac ? '↩' : 'Enter', Space: 'Space',
    ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    Escape: 'Esc', Delete: 'Del',
  };
  const parts = String(chord ?? '').split('+').filter(Boolean).map((p) => symbol[p] || p);
  return parts.join(mac ? '' : '+');
}

function detectPlatform() {
  if (typeof navigator === 'undefined') return 'other';
  return /mac/i.test(navigator.platform || navigator.userAgent || '') ? 'mac' : 'other';
}

/* ── the command table ─────────────────────────────────────────────────── */

/**
 * The commands and their default chords. `when` scopes a command to a context
 * (the SQL editor) so the same chord can mean different things in different
 * places without being a conflict; a `global` binding applies everywhere.
 *
 * Every entry here is DISPATCHED somewhere through this keymap — App (global),
 * CommandPalette, SqlEditor (editor), LiveDiagram (diagram undo/redo). A command
 * listed here that nothing dispatched would be a remap screen that lies, so the
 * table holds only what is wired.
 */
export const DEFAULT_KEYMAP = [
  { command: 'query.run', label: 'Run query', chord: 'Mod+Enter', when: 'editor' },
  { command: 'query.explain', label: 'Explain plan', chord: 'Mod+Shift+Enter', when: 'editor' },
  { command: 'query.format', label: 'Format SQL', chord: 'Mod+Shift+F', when: 'editor' },
  { command: 'query.save', label: 'Save / apply changes', chord: 'Mod+S', when: 'global' },
  { command: 'edit.undo', label: 'Undo', chord: 'Mod+Z', when: 'global' },
  { command: 'edit.redo', label: 'Redo', chord: 'Mod+Shift+Z', when: 'global' },
  { command: 'nav.commandPalette', label: 'Command palette', chord: 'Mod+K', when: 'global' },
  { command: 'nav.closeModal', label: 'Close dialog', chord: 'Escape', when: 'global' },
  { command: 'help.shortcuts', label: 'Keyboard shortcuts', chord: '?', when: 'global' },
];

/** The chord a command is bound to in a keymap, or '' when unbound. */
export function chordFor(keymap, command) {
  return (keymap || []).find((b) => b.command === command)?.chord || '';
}

/**
 * The same chord in CodeMirror's key syntax: `Mod+Shift+F` → `Mod-Shift-f`.
 *
 * CodeMirror matches a shifted letter against its LOWER-case base key with an
 * explicit Shift, so the letter must be lower-cased or the binding never fires.
 * Named keys (Enter, ArrowUp) keep their names. '' for an unbound chord.
 */
export function toCodeMirrorKey(chord) {
  const parts = String(chord || '').split('+').filter(Boolean);
  if (!parts.length) return '';
  const key = parts[parts.length - 1];
  const mods = parts.slice(0, -1);
  return [...mods, /^[A-Z]$/.test(key) ? key.toLowerCase() : key].join('-');
}

/** Build a keymap (command → chord) from the defaults plus saved overrides. */
export function buildKeymap(overrides = {}) {
  return DEFAULT_KEYMAP.map((b) => {
    const override = overrides[b.command];
    return { ...b, chord: override === undefined ? b.chord : parseChord(override), custom: override !== undefined };
  });
}

/**
 * Which command a chord fires in a given context.
 *
 * A `global` binding applies everywhere; a scoped one only in its own context.
 * A scoped binding SHADOWS a global one on the same chord — Mod+C copies grid
 * cells in the grid but is still the browser copy elsewhere.
 */
export function resolveCommand(keymap, chord, context = 'global') {
  const c = parseChord(chord);
  // An unbound command's chord is also '' — and '' is what chordFromEvent
  // returns for a bare modifier press. Without this, unbinding the command
  // palette made tapping Ctrl alone toggle it.
  if (!c) return null;
  const scoped = keymap.find((b) => b.chord === c && b.when === context);
  if (scoped) return scoped.command;
  const global = keymap.find((b) => b.chord === c && b.when === 'global');
  return global ? global.command : null;
}

/**
 * Conflicts: two commands bound to the same chord in the SAME context.
 *
 * The context matters — Mod+C on the grid and Mod+C globally are NOT a conflict,
 * they are a deliberate shadow. Flagging those would train the user to ignore
 * the warning that catches the real double-binding.
 */
export function conflictsIn(keymap) {
  const byKey = new Map();
  for (const b of keymap) {
    if (!b.chord) continue;
    const key = `${b.when}\x00${b.chord}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(b.command);
  }
  const conflicts = [];
  for (const [key, commands] of byKey) {
    if (commands.length > 1) {
      const [when, chord] = key.split('\x00');
      conflicts.push({ chord, when, commands });
    }
  }
  return conflicts;
}

/** The name this check shipped under; kept so existing importers keep working. */
export const findConflicts = conflictsIn;

/* ── named sets ────────────────────────────────────────────────────────── */

/**
 * Keymap sets: one click to the muscle memory you already have.
 *
 * A set is nothing but a bundle of overrides — the same shape a hand remap
 * saves — so applying one needs no second storage slot, no merge rule, and
 * leaves no way for a set to express something the remap screen cannot.
 *
 * Default is deliberately the EMPTY set rather than a copy of DEFAULT_KEYMAP:
 * picking it clears every override, so a later change to a default chord
 * reaches the user who chose Default instead of being frozen at today's chord.
 */
export const KEYMAP_SETS = [
  { id: 'default', label: 'Default', overrides: {} },
  {
    id: 'datagrip',
    label: 'DataGrip / IntelliJ',
    // Only what DIFFERS. Run (Ctrl+Enter), Save (Ctrl+S), Undo (Ctrl+Z) and
    // Redo (Ctrl+Shift+Z) are already the IntelliJ chords, so they are absent
    // on purpose — listing them would be a second place to keep in sync.
    overrides: {
      'query.format': 'Mod+Alt+L',          // Reformat Code
      'nav.commandPalette': 'Mod+Shift+A',  // Find Action
      // Explain moves off Mod+Shift+Enter because in the IDEs that chord is
      // Complete Statement; someone with that reflex would explain a plan every
      // time they meant to finish a line.
      'query.explain': 'Mod+Shift+E',
    },
  },
];

/**
 * Which set the saved overrides are, or null when they are a custom mix.
 *
 * Compared through parseChord so a set still identifies itself after the
 * overrides have been through a save/load round trip, or were hand-written in
 * another spelling ('ctrl+alt+l').
 */
export function activeSetId(overrides) {
  const fingerprint = (o) => Object.entries(o || {})
    .map(([command, chord]) => `${command}=${parseChord(chord)}`)
    .sort()
    .join('|');
  const mine = fingerprint(overrides);
  return KEYMAP_SETS.find((s) => fingerprint(s.overrides) === mine)?.id || null;
}

/**
 * Remap a command, reporting what the new chord displaced.
 *
 * A remap that silently steals a chord from another command is how a user ends
 * up with a shortcut that "stopped working" for no visible reason, so the
 * displaced command is returned for the UI to surface.
 *
 * @returns {{ overrides, displaced }}
 */
export function remap(overrides, keymap, command, chord) {
  const c = parseChord(chord);
  if (!c) throw new Error('That is not a usable key combination.');
  const target = keymap.find((b) => b.command === command);
  if (!target) throw new Error(`Unknown command "${command}".`);

  const displaced = keymap.find((b) => b.command !== command && b.chord === c && b.when === target.when);
  return {
    overrides: { ...overrides, [command]: c },
    displaced: displaced ? displaced.command : null,
  };
}

/** Reset one command to its default (drop the override). */
export function resetBinding(overrides, command) {
  const next = { ...overrides };
  delete next[command];
  return next;
}

/* ── persistence ───────────────────────────────────────────────────────── */

const KEY = 'bbf_keymap_overrides';

/** Fired on window after the overrides change, so every consumer rebuilds. */
export const KEYMAP_EVENT = 'bbf-keymap-changed';

export function loadOverrides() {
  try {
    const raw = localStorage.getItem(KEY);
    const obj = raw ? JSON.parse(raw) : {};
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
  } catch {
    return {};
  }
}

export function saveOverrides(overrides) {
  try { localStorage.setItem(KEY, JSON.stringify(overrides || {})); } catch { /* storage unavailable */ }
  // A remap has to take effect in the editor, palette and diagram that are
  // already mounted — not only after a reload.
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try { window.dispatchEvent(new Event(KEYMAP_EVENT)); } catch { /* no Event constructor */ }
  }
  return overrides;
}
