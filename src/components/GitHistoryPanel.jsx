import React, { useEffect, useState } from 'react';
import { X, GitCommitVertical, FileDiff } from 'lucide-react';
import { api } from '../utils/api';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';

/**
 * GitHistoryPanel — the git side of a saved script: its commits, the script as
 * it was at any one of them, a diff of that version against the editor, and
 * the repository's own uncommitted changes to the file.
 *
 * Commit already existed; without this nothing committed could be looked at
 * again from inside the app, which made the commit history write-only.
 */
export default function GitHistoryPanel({ scriptName, editorSql, onRestore, onClose }) {
  const [state, setState] = useState({ loading: true });   // { available, reason, commits }
  const [picked, setPicked] = useState(null);              // { hash, short, content?, error? }
  const [lines, setLines] = useState(null);                // line diff vs editor
  const [worktree, setWorktree] = useState(null);          // raw `git diff` text
  const [error, setError] = useState(null);

  useEffect(() => {
    (async () => {
      try {
        const st = await api.gitStatus();
        if (!st.available) { setState({ available: false, reason: st.reason }); return; }
        const lg = await api.gitLog(50);
        setState({ available: true, commits: lg.commits || [] });
      } catch (e) {
        setState({ available: false, reason: e.message });
      }
    })();
  }, []);

  const show = async (c) => {
    setLines(null); setError(null);
    setPicked({ ...c, loading: true });
    const r = await api.gitShow(scriptName, c.hash);
    setPicked(r.success
      ? { ...c, content: r.content }
      // The usual reason: this commit is older than the script, or is a commit of another file.
      : { ...c, error: /exists on disk, but not in|does not exist in|bad revision|unknown revision/i.test(r.error || '')
        ? `${scriptName} is not in commit ${c.short}.` : (r.error || 'Could not read that version.') });
  };

  const compare = async () => {
    const r = await api.scriptDiff({ fromSql: picked.content, toSql: editorSql ?? '' });
    if (r.success) setLines(r.diff); else setError(r.error);
  };

  const loadWorktree = async () => {
    const r = await api.gitDiff(scriptName);
    if (r.success) setWorktree(r.diff || ''); else setError(r.error);
  };

  const added = lines?.filter((l) => l.type === 'added').length || 0;
  const removed = lines?.filter((l) => l.type === 'removed').length || 0;

  return (
    <div className={base.backdrop} onClick={onClose}>
      <div className={[base.modal, 'u-width-min-900px-96vw'].filter(Boolean).join(' ')} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Git history">
        <div className={base.head}>
          <div>
            <h2 className={base.title}><GitCommitVertical size={17} /> Git history — {scriptName}</h2>
            <p className={base.sub}>Pick a commit to see this script as it was, compare it with the editor, or put it back.</p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={base.body}>
          {state.loading && <div className={extra.muted}>Reading the repository…</div>}
          {state.available === false && <div className={base.errBox} role="alert">git is not available: {state.reason}</div>}
          {error && <div className={base.errBox} role="alert">{error}</div>}

          {state.available && (
            <div className="u-display-grid u-grid-template-columns-minmax-240px-1fr-2fr u-gap-12px">
              <div className="u-max-height-420px u-overflow-auto" aria-label="Commits">
                {!state.commits.length && <div className={extra.muted}>Nothing has been committed yet.</div>}
                {state.commits.map((c) => (
                  <button key={c.hash} className={[base.btnGhost, 'u-display-block u-width-100pct u-text-align-left u-margin-bottom-3px'].filter(Boolean).join(' ')} aria-pressed={picked?.hash === c.hash} onClick={() => show(c)}>
                    <span className={extra.mono}>{c.short}</span> {c.subject}
                    <div className={extra.muted}>{c.author} · {c.date}</div>
                  </button>
                ))}
                <button className={[base.btnGhost, 'u-margin-top-8px'].filter(Boolean).join(' ')} onClick={loadWorktree}><FileDiff size={12} /> Uncommitted changes in the repo</button>
              </div>

              <div>
                {!picked && worktree === null && <div className={extra.muted}>Pick a commit.</div>}
                {picked?.error && <div className={base.errBox}>{picked.error}</div>}
                {picked?.content !== undefined && (
                  <>
                    <div className={extra.row}>
                      <strong>At {picked.short}</strong>
                      <button className={base.btnGhost} onClick={compare}>Compare with editor</button>
                      <button className={extra.btnPrimary} onClick={() => { onRestore?.(picked.content); onClose?.(); }}>Put this version in the editor</button>
                    </div>
                    {!lines && <pre className={[extra.stmts, 'u-max-height-360px'].filter(Boolean).join(' ')} aria-label="Script at commit">{picked.content}</pre>}
                    {lines && (
                      <div aria-label="Diff with editor">
                        <div className={base.stats}>{added || removed ? `${added} line(s) added, ${removed} removed since ${picked.short}` : 'The editor matches this version.'}</div>
                        <pre className={[extra.stmts, 'u-max-height-360px'].filter(Boolean).join(' ')}>
                          {lines.map((l, i) => (
                            <div key={i} style={{ color: l.type === 'added' ? 'var(--tint-green-text, #4ade80)' : l.type === 'removed' ? 'var(--tint-red-text, #f87171)' : undefined }}>
                              {l.type === 'added' ? '+ ' : l.type === 'removed' ? '- ' : '  '}{l.text}
                            </div>
                          ))}
                        </pre>
                      </div>
                    )}
                  </>
                )}
                {worktree !== null && (
                  <div aria-label="Uncommitted changes">
                    <div className={base.stats}>Uncommitted changes to {scriptName} in the repository</div>
                    <pre className={[extra.stmts, 'u-max-height-300px'].filter(Boolean).join(' ')}>{worktree || 'None — the file matches the last commit.'}</pre>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
