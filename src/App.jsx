import React, { Suspense, useEffect, useRef, useCallback, useState } from 'react';
import anime from 'animejs';
import { AlertTriangle, Check, Info, X } from 'lucide-react';
import Sidebar from './components/Sidebar';
import FeatureMapModal from './components/FeatureMapModal';
import PromptHost from './components/PromptHost';
import SaveConflictBar from './components/SaveConflictBar';
import { closeTopDialog } from './utils/dialog';
import WorkspacesModal from './components/WorkspacesModal';
import ServerLogsModal from './components/ServerLogsModal';
import FeedbackModal from './components/FeedbackModal';
import PgObjectsModal from './components/PgObjectsModal';
import PluginsModal from './components/PluginsModal';
import ScriptEditor from './components/ScriptEditor';
import ProjectManager from './components/ProjectManager';
import { openFormFromHash } from './utils/formHost.js';

import TopNav from './components/TopNav';
import PropertiesPanel from './components/PropertiesPanel';
import Modals from './components/Modals';
import CommandPalette from './components/CommandPalette';
import Tour from './components/Tour';
import { useSchema } from './contexts/SchemaContext';
import { chordFromEvent, resolveCommand } from './utils/keymap';
import { useKeymap } from './hooks/useKeymap';

// First-run guided tour: highlights the main tabs (all persistent in the top nav).
const TOUR_STEPS = [
  { title: 'Database workbench', body: 'Design schemas, run SQL, explore live databases, and learn as you go. Here is a 30-second tour.' },
  { target: '[data-tour="tab-learn"]', title: 'Learn SQL', body: 'New to databases? Start here. Interactive, auto-graded lessons take you from SELECT to JOINs and subqueries.', placement: 'bottom' },
  { target: '[data-tour="tab-table"]', title: 'Table Editor', body: 'Design your schema — add tables, columns, keys and constraints in a spreadsheet-like editor.', placement: 'bottom' },
  { target: '[data-tour="tab-diagram"]', title: 'Diagram (ERD)', body: 'See tables and their relationships as an ER diagram. Drag from one column to another to link tables.', placement: 'bottom' },
  { target: '[data-tour="tab-sql"]', title: 'SQL Editor', body: 'Write and run SQL with autocomplete, visual EXPLAIN plans, charts, and 30+ export formats.', placement: 'bottom' },
  { target: '[data-tour="tab-database"]', title: 'Databases', body: 'Connect to PostgreSQL, MySQL, SQLite and more — browse and edit live data, compare, and back up.', placement: 'bottom' },
  { target: '[data-tour="help"]', title: 'Replay anytime', body: 'Click here to take this tour again whenever you like. Ready? Let us jump into Learn.', placement: 'bottom' },
];

const TableEditor = React.lazy(() => import('./components/TableEditor'));
const DiagramTabs = React.lazy(() => import('./components/DiagramTabs'));
const SqlEditor = React.lazy(() => import('./components/SqlEditor'));
const QueryBuilder = React.lazy(() => import('./components/QueryBuilder'));
const DatabaseBrowser = React.lazy(() => import('./components/DatabaseBrowser'));
const FormWindows = React.lazy(() => import('./components/FormWindow').then((m) => ({ default: m.FormWindows })));
const LearnPanel = React.lazy(() => import('./components/LearnPanel'));

function LazyTab({ children }) {
  return (
    <Suspense fallback={
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        height: '100%', color: 'var(--text-dim)', fontSize: 13, gap: 8
      }}>
        <span style={{
          display: 'inline-block', width: 16, height: 16,
          border: '2px solid var(--border-color)',
          borderTopColor: 'var(--accent-blue)',
          borderRadius: '50%', animation: 'spin 0.6s linear infinite'
        }} />
        Loading...
      </div>
    }>
      {children}
    </Suspense>
  );
}

function ToastContainer() {
  const { toasts } = useSchema();
  return (
    <div className="toast-container" role="status" aria-live="polite">
      {toasts.map(t => (
        <div key={t.id} className={`toast toast-${t.type || 'info'}`}>
          {t.type === 'success' && <Check size={16} aria-hidden="true" />}
          {t.type === 'error' && <X size={16} aria-hidden="true" />}
          {t.type === 'warn' && <AlertTriangle size={16} aria-hidden="true" />}
          {t.type === 'info' && <Info size={16} aria-hidden="true" />}
          {t.msg}
        </div>
      ))}
    </div>
  );
}

function App() {
  const {
    activeTab, setActiveTab, applyChanges, setActiveModal, activeModal,
    undo, redo, toast, editorLane, rows, queryResults,
  } = useSchema();
  const mainRef = useRef(null);
  const [tourOpen, setTourOpen] = useState(false);

  // Auto-open the tour on first run; allow replay via the TopNav help button
  // (which dispatches a 'bbf:start-tour' window event).
  useEffect(() => {
    const start = () => setTourOpen(true);
    window.addEventListener('bbf:start-tour', start);
    let t;
    try {
      if (!localStorage.getItem('bbf_tour_seen')) t = setTimeout(() => setTourOpen(true), 700);
    } catch { /* ignore */ }
    return () => { window.removeEventListener('bbf:start-tour', start); if (t) clearTimeout(t); };
  }, []);

  // An address ending in #form=12 opens that form: a shared link, or `dbwb form`.
  useEffect(() => {
    const follow = () => openFormFromHash(window.location.hash).then((e) => { if (e) toast(e, 'error'); }).catch((e) => toast(e.message, 'error'));
    const first = setTimeout(follow, 0);
    window.addEventListener('hashchange', follow);
    return () => { clearTimeout(first); window.removeEventListener('hashchange', follow); };
    // toast is a new function on every render; the address is followed once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const endTour = useCallback(() => {
    setTourOpen(false);
    try { localStorage.setItem('bbf_tour_seen', '1'); } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    anime({
      targets: '.anime-slide-up',
      translateY: [8, 0],
      opacity: [0, 1],
      duration: 320,
      easing: 'easeOutCubic',
      delay: anime.stagger(40, { start: 0 })
    });
  }, []);

  /* ── Keyboard shortcuts ──
   * Driven by the remappable keymap (src/utils/keymap.js) rather than a wall of
   * hardcoded key checks, so a user's rebinding actually takes effect. The
   * chord is canonicalised once and looked up; the command it resolves to is
   * dispatched here. Editor-scoped bindings (query.run, query.explain,
   * query.format) are dispatched by the SQL editor itself, and nav.commandPalette
   * by the palette — all through the same live keymap, so a remap reaches them. */
  const keymap = useKeymap();
  const handleKeyDown = useCallback((e) => {
    // '?' opens the shortcut sheet only when not typing into a field.
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '') || e.target?.isContentEditable;
    const chord = chordFromEvent(e);
    if (!chord) return;
    const command = resolveCommand(keymap, chord, 'global');

    // undo/redo/applyChanges here are the PLC MODEL's. They used to run on
    // every tab and inside text fields, so Ctrl+Z on the live ERD, or in a
    // dialog's input, silently reverted a PLC edit instead of the typing — and
    // Ctrl+S on the Databases tab applied PLC changes. They belong to the PLC
    // model, so they only fire where that model is what is being edited.
    const plcEditing = editorLane === 'plc'
      && (activeTab === 'table' || activeTab === 'diagram' || activeTab === 'qb');
    const plcCommand = !typing && plcEditing;

    switch (command) {
      case 'query.save':
        if (plcCommand) { e.preventDefault(); applyChanges(); toast('Changes saved', 'success'); }
        break;
      case 'edit.undo':
        if (plcCommand) { e.preventDefault(); undo(); }
        break;
      case 'edit.redo':
        if (plcCommand) { e.preventDefault(); redo(); }
        break;
      case 'nav.closeModal':
        // Escape has already been dealt with in utils/dialog; this is for a remapped key.
        if (!e.defaultPrevented) closeTopDialog(); break;
      case 'help.shortcuts':
        if (!typing && !activeModal) { e.preventDefault(); setActiveModal('shortcuts'); } break;
      default:
        // Ctrl+Y is a second, non-configurable redo alias kept for muscle memory.
        if (plcCommand && (e.ctrlKey || e.metaKey) && e.key === 'y') { e.preventDefault(); redo(); }
    }
  }, [keymap, applyChanges, activeModal, setActiveModal, undo, redo, toast, editorLane, activeTab]);

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  // Contextual chrome: the PLC-model sidebar only makes sense on the perspectives
  // that edit/visualize the PLC model; Properties only where a selection exists.
  // Learn, SQL editor and Databases are full-width workbench perspectives.
  // (Query Builder is full-width: its PLC mode has its own table pane.)
  // The Table Editor hosts two lanes; only the PLC one owns this chrome.
  // PLC is opt-in: its sidebar and properties rail appear only once the user
  // has explicitly opened the PLC model, never by default.
  const plcLane = editorLane === 'plc';
  const showSidebar = (activeTab === 'table' || activeTab === 'diagram') && plcLane;
  const showProperties = showSidebar;

  return (
    <div style={{ display: 'flex', height: '100vh', width: '100vw', overflow: 'hidden' }}>
      {showSidebar && <Sidebar />}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
        <TopNav />
        <main ref={mainRef} style={{ flex: 1, position: 'relative', overflow: 'hidden', background: 'var(--bg-main)' }}>
          {activeTab === 'table' && <LazyTab><TableEditor /></LazyTab>}
          {activeTab === 'diagram' && <LazyTab><DiagramTabs /></LazyTab>}
          {activeTab === 'sql' && <LazyTab><SqlEditor /></LazyTab>}
          {activeTab === 'qb' && <LazyTab><QueryBuilder /></LazyTab>}
          {activeTab === 'database' && <LazyTab><DatabaseBrowser /></LazyTab>}
          {activeTab === 'learn' && <LazyTab><LearnPanel toast={toast} /></LazyTab>}
        </main>
      </div>
      {showProperties && <PropertiesPanel />}
      <Modals />
      {activeModal === 'features' && <FeatureMapModal onClose={() => setActiveModal(null)} />}
      {activeModal === 'workspaces' && <WorkspacesModal close={() => setActiveModal(null)} />}
      {activeModal === 'serverLogs' && <ServerLogsModal close={() => setActiveModal(null)} />}
      {activeModal === 'feedback' && <FeedbackModal close={() => setActiveModal(null)} />}
      {activeModal === 'pgObjects' && <PgObjectsModal close={() => setActiveModal(null)} />}
      {activeModal === 'plugins' && <PluginsModal close={() => setActiveModal(null)} />}
      {activeModal === 'scriptEditor' && <ScriptEditor rows={queryResults ?? rows} fromQuery={!!queryResults} onClose={() => setActiveModal(null)} />}
      {activeModal === 'projects' && <ProjectManager close={() => setActiveModal(null)} />}
      <Suspense fallback={null}><FormWindows /></Suspense>
      <CommandPalette />
      <PromptHost />
      <SaveConflictBar />
      <ToastContainer />
      {tourOpen && (
        <Tour
          steps={TOUR_STEPS}
          onSkip={endTour}
          onFinish={() => { endTour(); setActiveTab('learn'); }}
        />
      )}
    </div>
  );
}

export default App;
