import React, { useEffect, useRef, useState } from 'react';
import { X, SquareTerminal, RotateCcw, ShieldAlert } from 'lucide-react';
import { api } from '../utils/api';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';

// Only the newest text is kept: one large result can be many megabytes.
const KEEP = 200_000;
const ENDED_HINTS = {
  idle: 'The program was closed after 30 minutes with nothing typed and nothing printed.',
  limit: 'The program was closed after 12 hours.',
  exit: 'The program has ended.',
};

/**
 * ConsoleModal — the database's own command-line program for one saved connection.
 * The program is one open request: closing the window ends it.
 */
export default function ConsoleModal({ connection, info, onAllowed, onClose }) {
  const [output, setOutput] = useState('');
  const [session, setSession] = useState(null);
  const [note, setNote] = useState('');
  const [text, setText] = useState('');
  const [run, setRun] = useState(0);
  const screen = useRef(null);
  const ready = info.writes && info.allowed;
  const show = (more) => setOutput((old) => (old + more).slice(-KEEP));

  useEffect(() => {
    if (!ready) return undefined;
    const abort = new AbortController();
    const onEvents = (events) => {
      if (abort.signal.aborted) return;
      for (const e of events) {
        if (e.type === 'ready') setSession(e.id);
        if (e.type === 'output') show(e.text);
        if (e.type === 'error') { setNote(e.error); setSession(null); }
        if (e.type === 'end') { setNote(ENDED_HINTS[e.reason]); setSession(null); }
      }
    };
    api.openConsole(connection.id, { signal: abort.signal, onEvents })
      .catch((err) => { if (!abort.signal.aborted) setNote(err.message); });
    return () => abort.abort();
  }, [connection.id, ready, run]);

  useEffect(() => { if (screen.current) screen.current.scrollTop = screen.current.scrollHeight; }, [output]);

  const send = async () => {
    const line = text;
    setText('');
    show(`> ${line}\n`);
    try { await api.consoleInput(connection.id, session, line); }
    catch (err) { setNote(err.message); }
  };

  const restart = () => { setOutput(''); setNote(''); setSession(null); setRun((n) => n + 1); };
  const allow = async (value) => {
    setNote('');
    try {
      await api.consoleAllow(connection.id, value);
      setSession(null);
      onAllowed(value);
    } catch (err) { setNote(err.message); }
  };

  return (
    <div className={base.backdrop}>
      <div className={[base.modal, 'u-width-min-960px-96vw'].filter(Boolean).join(' ')} {...dialog} aria-label="Command-line console">
        <div className={base.head}>
          <div>
            <h2 className={base.title}><SquareTerminal size={17} /> {info.program} — {connection.name}</h2>
            <p className={base.sub}>The command-line program of the database, run on this computer.</p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>
        <div className={base.body}>
          <div className={base.warn}>
            <ShieldAlert size={14} /> This program does not obey the read-only protections of the app: what you type here can change or delete data. It runs under your account, and its own commands can run other programs and read or write files.
          </div>
          {!info.writes && <div className={base.errBox} role="alert">The app is read-only. Start it with ALLOW_DB_WRITES=1 to use the console.</div>}
          {info.writes && !info.allowed && (
            <div className={extra.row}>
              <span>The console is not allowed for this connection yet.</span>
              <button className={extra.btnPrimary} onClick={() => allow(true)}>Allow the console for this connection</button>
            </div>
          )}
          {note && <div className={base.errBox} role="alert">{note}</div>}
          {ready && (
            <>
              <pre ref={screen} className={[extra.mono, 'u-height-360px u-overflow-auto u-margin-8px-0 u-padding-8px u-border-1px-solid-border-color u-border-radius-6px'].filter(Boolean).join(' ')} aria-label="Program output">{output}</pre>
              <label className={extra.field}>
                Command (Enter sends it, Shift+Enter starts a new line)
                <textarea rows={2} value={text} autoFocus spellCheck={false} disabled={!session} aria-label="Command"
                  onChange={(e) => setText(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (session) send(); } }} />
              </label>
              <div className={extra.row}>
                <button className={base.btnGhost} onClick={restart}><RotateCcw size={13} /> Restart the program</button>
                <button className={base.btnGhost} onClick={() => allow(false)}>Stop allowing the console for this connection</button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
