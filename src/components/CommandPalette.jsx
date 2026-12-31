import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useSchema } from '../contexts/SchemaContext';
import { filterCommands } from '../utils/commandFilter';
import { useKeymap } from '../hooks/useKeymap';
import { chordFromEvent, resolveCommand } from '../utils/keymap';
import { dialog } from '../utils/dialog';

// Global command palette — Ctrl/Cmd+K. "Search everywhere": navigate, open tools,
// run actions, and jump to any table. Keyboard-first power-user workflow.
export default function CommandPalette() {
  const {
    setActiveTab, setActiveModal, toggleTheme, undo, redo,
    applyChanges, discardChanges, measurements, setSelectedSub, toast,
  } = useSchema();

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [sel, setSel] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);

  // Build the command registry (memoized; tables are dynamic).
  const commands = useMemo(() => {
    const go = (tab) => () => setActiveTab(tab);
    const modal = (m) => () => setActiveModal(m);
    const base = [
      { id: 'tab-table', label: 'Go to Table Editor', hint: 'tab', run: go('table') },
      { id: 'tab-diagram', label: 'Go to Diagram', hint: 'tab erd', run: go('diagram') },
      { id: 'tab-sql', label: 'Go to SQL Editor', hint: 'tab query', run: go('sql') },
      { id: 'tab-qb', label: 'Go to Query Builder', hint: 'tab visual', run: go('qb') },
      { id: 'tab-db', label: 'Go to Databases', hint: 'connections', run: go('database') },
      { id: 'new-table', label: 'New Table / Measurement', hint: 'create add', run: modal('newMeasurement') },
      { id: 'validate', label: 'Validate Schema & Health', hint: 'health score lint', run: modal('validator') },
      { id: 'diff', label: 'Schema Diff & Migration', hint: 'compare migration', run: modal('diff') },
      { id: 'reveng', label: 'Import schema', hint: 'reverse engineer sql dbml json connection', run: modal('reveng') },
      { id: 'testdata', label: 'Generate Test Data', hint: 'mock', run: modal('testdata') },
      { id: 'ai', label: 'AI Schema Assistant', hint: 'generate chat', run: modal('aiAssistant') },
      { id: 'collab', label: 'Share / Versions / Activity', hint: 'collaboration audit', run: modal('collaboration') },
      { id: 'config', label: 'Configuration', hint: 'settings', run: modal('config') },
      { id: 'shortcuts', label: 'Keyboard Shortcuts', hint: 'help keys', run: modal('shortcuts') },
      { id: 'apply', label: 'Apply Changes', hint: 'save', run: () => { applyChanges(); toast('Changes applied', 'success'); } },
      { id: 'discard', label: 'Discard Changes', hint: 'revert', run: discardChanges },
      { id: 'undo', label: 'Undo', hint: 'ctrl z', run: undo },
      { id: 'redo', label: 'Redo', hint: 'ctrl y', run: redo },
      { id: 'theme', label: 'Toggle Light / Dark Theme', hint: 'appearance', run: toggleTheme },
    ];
    const jumps = (measurements || []).map((m) => ({
      id: `goto-${m.id}`,
      label: `Go to table: ${m.label || m.id}`,
      hint: `${m.id} ${m.objType || 'table'}`,
      run: () => { setActiveTab('table'); setSelectedSub(m.id); },
    }));
    return [...base, ...jumps];
  }, [setActiveTab, setActiveModal, toggleTheme, undo, redo, applyChanges, discardChanges, measurements, setSelectedSub, toast]);

  const results = useMemo(() => filterCommands(commands, query).slice(0, 50), [commands, query]);

  // Global hotkey (Ctrl/Cmd+K by default, remappable) toggles the palette. Reset
  // query/selection here (not in an effect) so opening starts fresh without a
  // synchronous setState-in-effect.
  const keymap = useKeymap();
  useEffect(() => {
    const onKey = (e) => {
      if (resolveCommand(keymap, chordFromEvent(e), 'global') === 'nav.commandPalette') {
        e.preventDefault();
        setQuery('');
        setSel(0);
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keymap]);

  // Focus the input when the palette opens (no state mutation → no cascading render).
  useEffect(() => {
    if (open) { const id = setTimeout(() => inputRef.current?.focus(), 0); return () => clearTimeout(id); }
  }, [open]);

  const onChange = (v) => { setQuery(v); setSel(0); };

  const exec = useCallback((cmd) => {
    if (!cmd) return;
    setOpen(false);
    try { cmd.run(); } catch { /* command failed; ignore */ }
  }, []);

  const onInputKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, results.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); exec(results[sel]); }
  };

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.querySelector(`[data-i="${sel}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [sel, open]);

  if (!open) return null;

  return (
    <div onMouseDown={() => setOpen(false)} style={overlay}>
      <div onMouseDown={(e) => e.stopPropagation()} style={panel} {...dialog} aria-label="Command palette">
        <button type="button" hidden data-dialog-close onClick={() => setOpen(false)} />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onInputKey}
          placeholder="Type a command or table…  (↑↓ to move, Enter to run, Esc to close)"
          style={input}
        />
        <div ref={listRef} style={list}>
          {results.length === 0 ? (
            <div style={{ padding: '14px 16px', color: 'var(--text-dim)', fontSize: 13 }}>No matches</div>
          ) : results.map((c, i) => (
            <div
              key={c.id}
              data-i={i}
              onMouseEnter={() => setSel(i)}
              onClick={() => exec(c)}
              style={{ ...row, background: i === sel ? 'var(--accent-primary)' : 'transparent', color: i === sel ? '#000' : 'var(--text-main)' }}
            >
              <span>{c.label}</span>
              {c.hint && <span style={{ fontSize: 11, opacity: 0.6 }}>{c.hint}</span>}
            </div>
          ))}
        </div>
        <div style={footer}>⌘/Ctrl + K to toggle · {results.length} result{results.length === 1 ? '' : 's'}</div>
      </div>
    </div>
  );
}

const overlay = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', zIndex: 1000, paddingTop: '12vh' };
const panel = { width: 560, maxWidth: '92vw', background: 'var(--bg-panel, #161b24)', border: '1px solid var(--border-color, #30363d)', borderRadius: 12, boxShadow: '0 16px 48px rgba(0,0,0,0.5)', overflow: 'hidden' };
const input = { width: '100%', boxSizing: 'border-box', padding: '14px 16px', background: 'transparent', border: 'none', borderBottom: '1px solid var(--border-color, #30363d)', color: 'var(--text-main, #e2e8f0)', fontSize: 14, outline: 'none' };
const list = { maxHeight: '50vh', overflowY: 'auto', padding: 6 };
const row = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '9px 12px', borderRadius: 6, cursor: 'pointer', fontSize: 13 };
const footer = { padding: '8px 14px', borderTop: '1px solid var(--border-color, #30363d)', color: 'var(--text-dim, #64748b)', fontSize: 11 };
