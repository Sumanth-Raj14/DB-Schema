import React, { useEffect, useState } from 'react';
import { Keyboard, AlertTriangle, RotateCcw } from 'lucide-react';
import { useKeymap } from '../hooks/useKeymap';
import {
  chordFromEvent, formatChord, remap, resetBinding, conflictsIn, loadOverrides, saveOverrides,
  KEYMAP_SETS, activeSetId,
} from '../utils/keymap';
import styles from './Modals.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';

const CONTEXT_LABEL = { global: 'Everywhere', editor: 'SQL editor' };

/** Gestures that are not key chords, so not remappable — listed for reference. */
const FIXED = [
  { keys: 'Ctrl + Y', desc: 'Redo (fixed alternative to the Redo binding)' },
  { keys: 'Ctrl + Click', desc: 'Multi-select rows' },
  { keys: 'Shift + Click', desc: 'Range-select rows' },
  { keys: 'Right-click', desc: 'Context menu' },
];

/**
 * ShortcutsModal — the keyboard reference, and where shortcuts are remapped.
 *
 * Rendered from the live keymap, so it cannot drift from what the keys actually
 * do (the old sheet was a hardcoded list). "Change" captures the next chord on
 * the window's CAPTURE phase and stops it, so the chord being recorded is not
 * also executed by App, the palette or the editor. A chord that already belongs
 * to another command is not silently stolen: the user is told which, and that
 * the other command will be left unbound.
 */
export default function ShortcutsModal({ close }) {
  const keymap = useKeymap();
  const [overrides, setOverrides] = useState(() => loadOverrides());
  const [capturing, setCapturing] = useState(null);   // command being rebound
  const [pending, setPending] = useState(null);       // { command, chord, overrides, displaced }

  const commit = (next) => { saveOverrides(next); setOverrides(next); };

  useEffect(() => {
    if (!capturing) return;
    const onKey = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { setCapturing(null); return; }
      const chord = chordFromEvent(e);
      if (!chord) return;                       // a bare modifier: still assembling the chord
      const r = remap(overrides, keymap, capturing, chord);
      setCapturing(null);
      if (r.displaced) setPending({ command: capturing, chord, overrides: r.overrides, displaced: r.displaced });
      else commit(r.overrides);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [capturing, overrides, keymap]);

  const labelOf = (command) => keymap.find((b) => b.command === command)?.label || command;
  const conflicts = conflictsIn(keymap);
  const setId = activeSetId(overrides);
  // Picking a set REPLACES the overrides rather than merging into them: a merge
  // would leave the previous set's remaps behind, which is a keymap the user
  // never chose and cannot name.
  const pickSet = (id) => {
    const set = KEYMAP_SETS.find((s) => s.id === id);
    if (set) commit({ ...set.overrides });
  };
  const groups = Object.entries(CONTEXT_LABEL)
    .map(([when, title]) => ({ when, title, rows: keymap.filter((b) => b.when === when) }))
    .filter((g) => g.rows.length);

  return (
    <div className={`${styles.modal} anime-popup u-width-min-560px-94vw`} {...dialog} aria-label="Keyboard shortcuts">
      <h3 className={styles.title}><Keyboard size={16} /> Keyboard shortcuts</h3>

      <label className={[extra.field, 'u-font-size-12px u-margin-bottom-8px'].filter(Boolean).join(' ')}>Shortcut set
        <select value={setId || 'custom'} onChange={(e) => pickSet(e.target.value)} aria-label="Shortcut set">
          {KEYMAP_SETS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          {/* Only offered once the bindings are a mix, and never as a destination:
              there is nothing to switch "to" when you are already there. */}
          {!setId && <option value="custom">Custom</option>}
        </select>
      </label>

      {conflicts.length > 0 && (
        <div role="alert" className="u-color-tint-orange-text u-font-size-12px u-margin-bottom-8px">
          {/* The scope is named because the fix differs: two commands clashing in
              the SQL editor and two clashing everywhere are not the same problem. */}
          <AlertTriangle size={12} /> {conflicts.map((c) => `${formatChord(c.chord)} is bound to ${c.commands.map(labelOf).join(' and ')} (${CONTEXT_LABEL[c.when] || c.when})`).join('; ')}.
        </div>
      )}

      {pending && (
        <div {...dialog} role="alertdialog" aria-modal={undefined} aria-label="Shortcut already in use" className="u-font-size-12px u-margin-bottom-8px u-padding-8px u-border-1px-solid-border-color u-border-radius-6px">
          <strong>{formatChord(pending.chord)}</strong> is already <strong>{labelOf(pending.displaced)}</strong>.
          {' '}Use it for <strong>{labelOf(pending.command)}</strong> and leave {labelOf(pending.displaced)} unbound?
          <div className="u-display-flex u-gap-6px u-margin-top-6px">
            <button className="btn btn-primary" onClick={() => { commit({ ...pending.overrides, [pending.displaced]: '' }); setPending(null); }}>Reassign</button>
            <button data-dialog-close className="btn" onClick={() => setPending(null)}>Keep both as they were</button>
          </div>
        </div>
      )}

      {groups.map((g) => (
        <div key={g.when} className="u-margin-bottom-10px">
          <div className={[extra.muted, 'u-font-size-10px u-margin-6px-0-2px'].filter(Boolean).join(' ')}>{g.title}</div>
          <table className={extra.table} aria-label={`${g.title} shortcuts`}>
            <tbody>
              {g.rows.map((b) => (
                <tr key={b.command}>
                  <td>{b.label}</td>
                  <td className="u-width-150px">
                    {capturing === b.command
                      ? <span className={extra.muted} aria-live="polite">Press the new shortcut… (Esc cancels)</span>
                      : <code className={extra.mono} aria-label={`${b.label} shortcut`}>{b.chord ? formatChord(b.chord) : 'unbound'}</code>}
                    {b.custom && <span className={extra.muted}> · custom</span>}
                  </td>
                  <td className="u-width-140px u-text-align-right">
                    <button className="btn" onClick={() => { setPending(null); setCapturing(b.command); }} aria-label={`Change ${b.label}`}>Change</button>
                    {b.custom && (
                      <button className="btn" onClick={() => commit(resetBinding(overrides, b.command))} aria-label={`Reset ${b.label}`} title="Back to the default"><RotateCcw size={12} /></button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}

      <div className={[extra.muted, 'u-font-size-10px u-margin-6px-0-2px'].filter(Boolean).join(' ')}>Fixed</div>
      <table className={extra.table} aria-label="Fixed shortcuts">
        <tbody>
          {FIXED.map((f) => <tr key={f.keys}><td>{f.desc}</td><td><code className={extra.mono}>{f.keys}</code></td></tr>)}
        </tbody>
      </table>

      <div className={styles.footer}>
        {Object.keys(overrides).length > 0 && <button className="btn" onClick={() => commit({})}>Reset all</button>}
        <button data-dialog-close className="btn" onClick={close}>Close</button>
      </div>
    </div>
  );
}
