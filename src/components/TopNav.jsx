import React, { useEffect, useRef, useState } from 'react';
import anime from 'animejs';
import { Activity, Compass, Table, GitMerge, FileCode2, Binary, FileText, Share2, Undo2, Redo2, Database, Plug, Bot, Users, Lightbulb, FileCode, GraduationCap, Sun, Moon, Wrench, ChevronDown, FlaskConical, GitCompare, FileSearch, ShieldCheck, HelpCircle, Boxes, Keyboard, FolderOpen, MessageSquare, Languages, Puzzle } from 'lucide-react';
import { exportTSDB, generateDocs } from '../utils/exportUtils';
import { useSchema } from '../contexts/SchemaContext';
import { askConfirm } from '../utils/dialogs';
import { LANGUAGES, language, setLanguage } from '../utils/i18n.js';
import styles from './TopNav.module.css';
import { handoff } from './handoff';

export default function TopNav() {
  const {
    activeTab,
    setActiveTab,
    setActiveModal,
    measurements,
    rows,
    config,
    pendingChanges,
    applyChanges,
    discardChanges,
    undo, redo, undoable, redoable,
    requestBrowserAction,
    toast,
    activeConnection,
    theme, toggleTheme
  } = useSchema();

  const navRef = useRef(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const toolsRef = useRef(null);

  useEffect(() => {
    if (!toolsOpen) return;
    const close = (e) => {
      if (toolsRef.current && !toolsRef.current.contains(e.target)) setToolsOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [toolsOpen]);

  useEffect(() => {
    if (navRef.current) {
      anime({
        targets: navRef.current.querySelectorAll(`.${styles.tab}, .${styles.rightControls} > *`),
        translateY: [-6, 0],
        opacity: [0, 1],
        duration: 240,
        easing: 'easeOutSine'
      });
    }
  }, []);

  const TABS = [
    { id: 'learn',   label: 'Learn',          icon: <GraduationCap size={14} /> },
    { id: 'table',   label: 'Table Editor',  icon: <Table size={14} /> },
    { id: 'diagram', label: 'Diagram',        icon: <GitMerge size={14} /> },
    { id: 'sql',     label: 'SQL Editor',     icon: <FileCode2 size={14} /> },
    { id: 'qb',      label: 'Query Builder',  icon: <Binary size={14} /> },
    { id: 'database', label: 'Databases',     icon: <Database size={14} /> }
  ];

  const handleTabSwitch = (id) => {
    setActiveTab(id);
  };

  const pickLanguage = async (id) => {
    setToolsOpen(false);
    if (await askConfirm({ title: 'Change the language?', message: 'The app reloads. Text you have not saved in an open window is lost.', confirmLabel: 'Change and reload' })) setLanguage(id);
  };

  const handleApply = () => {
    applyChanges();
    toast('Changes applied', 'success');
  };

  const handleDiscard = () => {
    handoff.confirm = {
      message: 'Discard all pending changes? This cannot be undone.',
      onConfirm: () => {
        discardChanges();
        toast('Changes discarded', 'warn');
      },
    };
    setActiveModal('confirm');
  };

  return (
    <nav className={styles.topNav} ref={navRef}>
      <div className={styles.tabContainer}>
        {TABS.map(tab => (
          <button
            type="button"
            key={tab.id}
            aria-current={activeTab === tab.id ? 'page' : undefined}
            data-tour={`tab-${tab.id}`}
            className={`${styles.tab} ${activeTab === tab.id ? styles.active : ''}`}
            onClick={() => handleTabSwitch(tab.id)}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </div>

      <div className={styles.rightControls}>
        {/* Status dot: red = unapplied changes, green = live connection, hidden otherwise */}
        <div className={styles.pendingGroup}>
          {(pendingChanges > 0 || activeConnection) && (
            <span
              className={styles.pendingDot}
              style={{ background: pendingChanges > 0 ? 'var(--tint-red-text)' : 'var(--tint-green-text)' }}
              title={pendingChanges > 0
                ? `${pendingChanges} unapplied change${pendingChanges === 1 ? '' : 's'}`
                : `Connected: ${activeConnection.name}`}
            />
          )}
          {pendingChanges > 0 && (
            <>
              <button className={`${styles.btn} ${styles.btnApply}`} onClick={handleApply}>
                Apply changes
              </button>
              <button className={`${styles.btn} ${styles.btnDiscard}`} onClick={handleDiscard}>
                Discard changes
              </button>
            </>
          )}
        </div>

        {/* Guided tour */}
        <button
          className={styles.iconBtn}
          onClick={() => window.dispatchEvent(new Event('bbf:start-tour'))}
          title="Take a guided tour"
          data-tour="help"
        >
          <HelpCircle size={15} />
        </button>

        {/* Undo / Redo. These snapshot the PLC model only — a live database is
            changed by DDL and DML that a client-side stack cannot take back, so
            the button says so rather than looking broken. Real undo for a
            database is the Txn button in the data grid: work inside a
            transaction and roll it back. */}
        <button
          className={styles.iconBtn}
          onClick={undo}
          disabled={!undoable}
          title={undoable ? 'Undo (Ctrl+Z)' : 'Undo — PLC model edits only. For a live database, use Txn in the data grid and roll back.'}
        >
          <Undo2 size={15} />
        </button>
        <button
          className={styles.iconBtn}
          onClick={redo}
          disabled={!redoable}
          title={redoable ? 'Redo (Ctrl+Shift+Z)' : 'Redo — PLC model edits only.'}
        >
          <Redo2 size={15} />
        </button>

        {activeConnection && (
          <>
            <span className={styles.divider} />
            <span className={styles.connectionBadge}>
              <Plug size={12} /> {activeConnection.name}
            </span>
          </>
        )}

        <span className={styles.divider} />

        {/* AI & assistance — text stays, chrome goes quiet */}
        <button
          className={styles.iconBtn}
          onClick={() => setActiveModal('beginnerWizard')}
          title="Quick start wizard"
        >
          <Lightbulb size={15} />
        </button>
        <button
          className={styles.btn}
          onClick={() => setActiveModal('aiAssistant')}
          title="AI schema assistant"
        >
          <Bot size={14} /> Assistant
        </button>
        <button
          className={styles.btn}
          onClick={() => setActiveModal('reveng')}
          title="Import tables from a database, a file or pasted text"
        >
          <FileCode size={14} /> Import schema
        </button>

        {/* Everything secondary lives in one Tools menu */}
        <div className={styles.toolsWrap} ref={toolsRef}>
          <button
            className={`${styles.btn} ${toolsOpen ? styles.btnOpen : ''}`}
            onClick={() => setToolsOpen(o => !o)}
            title="Schema tools"
          >
            <Wrench size={14} /> Tools <ChevronDown size={12} />
          </button>
          {toolsOpen && (
            <div className={styles.toolsMenu}>
              {/* First entry: what this tool can do, and where each thing lives. */}
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('features'); }}>
                <Compass size={14} /> Feature map
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('shortcuts'); }}>
                <Keyboard size={14} /> Keyboard shortcuts
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('workspaces'); }}>
                <FolderOpen size={14} /> Workspaces
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('feedback'); }}>
                <MessageSquare size={14} /> Report a problem
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('serverLogs'); }}>
                <FileText size={14} /> Server log
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('plugins'); }}>
                <Puzzle size={14} /> Plug-ins
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('pgObjects'); }}>
                <Boxes size={14} /> PostgreSQL objects
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('scriptEditor'); }}>
                <FileCode size={14} /> Script editor
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('projects'); }}>
                <FolderOpen size={14} /> Projects and forms
              </button>

              {/* Live-database tools. These exist inside the Databases screen;
                  the toolbar can now reach them, so "Tools" means the database
                  you are connected to rather than always the PLC model. */}
              {activeConnection && (
                <>
                  <div className={styles.menuLabel}>{activeConnection.name}</div>
                  <button className={styles.menuItem} onClick={() => { setToolsOpen(false); requestBrowserAction('compare'); }}>
                    <GitCompare size={14} /> Compare schemas
                  </button>
                  <button className={styles.menuItem} onClick={() => { setToolsOpen(false); requestBrowserAction('logical'); }}>
                    <Boxes size={14} /> Logical model
                  </button>
                  <button className={styles.menuItem} onClick={() => { setToolsOpen(false); requestBrowserAction('search'); }}>
                    <FileSearch size={14} /> Search in tables
                  </button>
                  <button className={styles.menuItem} onClick={() => { setToolsOpen(false); requestBrowserAction('dictionary'); }}>
                    <FileText size={14} /> Data dictionary
                  </button>
                  <button className={styles.menuItem} onClick={() => { setToolsOpen(false); requestBrowserAction('exportSql'); }}>
                    <FileCode size={14} /> Export schema SQL
                  </button>
                  <button className={styles.menuItem} onClick={() => { setToolsOpen(false); requestBrowserAction('serverInfo'); }}>
                    <Database size={14} /> Server info
                  </button>
                  <button className={styles.menuItem} onClick={() => { setToolsOpen(false); requestBrowserAction('sessions'); }}>
                    <Activity size={14} /> Session monitor
                  </button>
                  <button className={styles.menuItem} onClick={() => { setToolsOpen(false); requestBrowserAction('users'); }}>
                    <Users size={14} /> User administration
                  </button>
                  <div className={styles.menuSep} />
                </>
              )}

              <div className={styles.menuLabel}>PLC model</div>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('testdata'); }}>
                <FlaskConical size={14} /> Generate test data
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('diff'); }}>
                <GitCompare size={14} /> Compare schemas
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('reveng'); }}>
                <FileSearch size={14} /> Import schema
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('validator'); }}>
                <ShieldCheck size={14} /> Validate schema
              </button>
              <div className={styles.menuSep} />
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); setActiveModal('collaboration'); }}>
                <Users size={14} /> Share &amp; collaborate
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); exportTSDB(measurements, rows, config); }}>
                <Share2 size={14} /> Export line protocol
              </button>
              <button className={styles.menuItem} onClick={() => { setToolsOpen(false); generateDocs(measurements, rows, config); }}>
                <FileText size={14} /> Generate docs
              </button>
              <div className={styles.menuSep} />
              <label className={styles.menuItem}>
                <Languages size={14} /> Language
                <select className={styles.menuSelect} value={language()} onChange={(e) => pickLanguage(e.target.value)}>
                  {Object.entries(LANGUAGES).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
            </div>
          )}
        </div>

        <span className={styles.divider} />

        <button
          className={styles.iconBtn}
          onClick={toggleTheme}
          title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>
    </nav>
  );
}
