import React, { useState, useMemo, useEffect, useRef } from 'react';
import { X, Search, Plus, Trash2, Code2 } from 'lucide-react';
import {
  allSnippets, loadSnippets, saveSnippet, deleteSnippet, snippetsFor, hiddenCount,
  BUILTIN_SNIPPETS,
  parsePlaceholders, defaultValues, expand,
} from '../utils/snippets';
import styles from './SnippetPicker.module.css';
import { loadPrefs, setPref } from '../utils/appPrefs';
import { backdrop } from '../utils/backdrop';
import { dialog } from '../utils/dialog';

/**
 * SnippetPicker — pick a live template, fill it in, insert it.
 *
 * The preview is the point. A snippet library where you pick a name and
 * something appears in your editor is a guessing game; showing the expanded
 * text as the fields are typed means you know what you are inserting before it
 * lands in the middle of a statement you were writing.
 *
 * Mounted only while open (the parent does `{open && <SnippetPicker/>}`), so
 * every open starts from initial state. That is why there is no reset effect
 * here: resetting five pieces of state in an effect is both more code and a
 * render behind.
 */
export default function SnippetPicker({ onClose, onInsert, toast, engine = null }) {
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState(null);
  const [values, setValues] = useState({});
  const [mine, setMine] = useState(() => loadSnippets());
  const [editing, setEditing] = useState(null);   // a new/edited snippet being written
  const searchRef = useRef(null);

  // Focus on mount, so the picker is usable from the keyboard alone.
  useEffect(() => { searchRef.current?.focus(); }, []);

  // A snippet written for PostgreSQL is noise on a MySQL connection. Scoping is
  // opt-in per snippet; one with no declared engines stays visible everywhere,
  // which is what keeps every snippet saved before scoping existed working.
  // "Prefs: Enable | Disable Examples". The bundled snippets help on day one
  // and are clutter once you have your own, so they can be switched off. Read
  // here rather than passed in, so no caller has to thread the preference down.
  const [showExamples, setShowExamples] = useState(
    () => (typeof localStorage === 'undefined' ? true : loadPrefs(localStorage).showExampleSnippets),
  );
  const builtinIds = useMemo(() => new Set(BUILTIN_SNIPPETS.map((s) => s.prefix)), []);
  const visible = useMemo(
    () => (showExamples ? allSnippets(mine) : allSnippets(mine).filter((s) => !builtinIds.has(s.prefix))),
    [mine, showExamples, builtinIds],
  );
  const scoped = useMemo(() => snippetsFor(engine, visible), [visible, engine]);
  // How many the engine filter removed. Without this a snippet simply vanishes
  // and reads as lost rather than filtered.
  const hidden = useMemo(() => hiddenCount(engine, visible), [visible, engine]);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return scoped;
    return scoped.filter((s) => s.prefix.toLowerCase().includes(needle)
      || s.label.toLowerCase().includes(needle)
      || s.body.toLowerCase().includes(needle));
  }, [scoped, q]);

  const choose = (s) => {
    setSelected(s);
    setValues(defaultValues(s.body));
  };

  const fields = useMemo(
    () => (selected ? parsePlaceholders(selected.body).placeholders : []),
    [selected],
  );
  const preview = useMemo(
    () => (selected ? expand(selected.body, values).text : ''),
    [selected, values],
  );

  const saveMine = () => {
    try {
      setMine(saveSnippet(editing));
      setEditing(null);
      toast?.('Snippet saved', 'success');
    } catch (e) {
      toast?.(e.message, 'error');
    }
  };

  const removeMine = (id) => {
    setMine(deleteSnippet(id));
    if (selected?.id === id) setSelected(null);
    searchRef.current?.focus();   // the button that had focus has just gone
  };

  return (
    <div className={styles.backdrop} {...backdrop(onClose)}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Snippets">
        <div className={styles.head}>
          <h2 className={styles.title}><Code2 size={16} /> Snippets</h2>
          <button
            className={styles.newBtn}
            onClick={() => { setEditing({ prefix: '', label: '', body: '' }); setSelected(null); }}
          >
            <Plus size={12} /> New
          </button>
          <button data-dialog-close className={styles.iconBtn} onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>

        <div className={styles.body}>
          <div className={styles.side}>
            <div className={styles.search}>
              <Search size={13} />
              <input
                ref={searchRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search snippets…"
                aria-label="Search snippets"
              />
            </div>
            <div className={styles.list}>
              {list.map((s) => (
                // Delete sits beside the row, not inside it: a button in a button cannot be reached by keyboard.
                <div key={s.id} className={styles.itemRow}>
                  <button
                    className={`${styles.item} ${selected?.id === s.id ? styles.itemOn : ''}`}
                    onClick={() => choose(s)}
                  >
                    <span className={styles.prefix}>{s.prefix}</span>
                    <span className={styles.label}>{s.label}</span>
                  </button>
                  {s.id?.startsWith('u_') && (
                    <button
                      type="button"
                      className={styles.del}
                      title="Delete this snippet"
                      aria-label={`Delete ${s.label}`}
                      onClick={() => removeMine(s.id)}
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              ))}
              {!list.length && <div className={styles.empty}>Nothing matches “{q}”.</div>}
          <label className="u-display-flex u-align-items-center u-gap-6px u-font-size-11px u-opacity-0p8 u-padding-4px-0">
            <input
              type="checkbox"
              checked={showExamples}
              onChange={(e) => {
                setShowExamples(e.target.checked);
                if (typeof localStorage !== 'undefined') setPref(localStorage, 'showExampleSnippets', e.target.checked);
              }}
            />
            Show the bundled example snippets
          </label>
          {hidden > 0 && (
            <div className={[styles.empty, 'u-font-size-11px u-opacity-0p7'].filter(Boolean).join(' ')}>
              {hidden} snippet{hidden === 1 ? " is" : "s are"} hidden because they are scoped to another engine.
            </div>
          )}
            </div>
          </div>

          <div className={styles.main}>
            {editing && (
              <>
                <div className={styles.formRow}>
                  <label className={styles.field}>
                    <span>Type this</span>
                    <input value={editing.prefix} onChange={(e) => setEditing({ ...editing, prefix: e.target.value })} placeholder="sel" />
                  </label>
                  <label className={styles.field}>
                    <span>Called</span>
                    <input value={editing.label} onChange={(e) => setEditing({ ...editing, label: e.target.value })} placeholder="Select with a filter" />
                  </label>
                </div>
                <textarea
                  className={styles.editor}
                  value={editing.body}
                  spellCheck={false}
                  onChange={(e) => setEditing({ ...editing, body: e.target.value })}
                  placeholder={'SELECT *\n  FROM ${table}\n WHERE ${column} = ${value};$0'}
                />
                <p className={styles.hint}>
                  <code>{'${name}'}</code> is a field you fill in, <code>{'${name:default}'}</code> gives it a
                  starting value, and the same name used twice is filled in once and appears in both
                  places. <code>$0</code> is where the cursor ends up.
                </p>
                <div className={styles.actions}>
                  <button className={styles.btn} onClick={saveMine}>Save</button>
                  <button className={styles.btnGhost} onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </>
            )}

            {!editing && !selected && <div className={styles.empty}>Pick a snippet to fill it in.</div>}

            {!editing && selected && (
              <>
                {!!fields.length && (
                  <div className={styles.fields}>
                    {fields.map((f) => (
                      <label key={f.name} className={styles.field}>
                        <span>
                          {f.name}
                          {f.count > 1 && <em className={styles.repeats}> ×{f.count}</em>}
                        </span>
                        <input
                          value={values[f.name] ?? ''}
                          placeholder={f.default || ''}
                          onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                        />
                      </label>
                    ))}
                  </div>
                )}
                {/* Shown as it is typed: inserting something you have not seen
                    into the middle of a statement is how snippets get a bad name. */}
                <pre className={styles.preview}>{preview}</pre>
                <div className={styles.actions}>
                  <button className={styles.btn} onClick={() => onInsert(selected, values)}>
                    Insert at cursor
                  </button>
                  <button
                    className={styles.btnGhost}
                    onClick={() => { setEditing({ ...selected, id: undefined, prefix: `${selected.prefix}2`, label: `${selected.label} (copy)` }); setSelected(null); }}
                  >
                    Copy &amp; edit
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
