import React, { useEffect, useRef, useState } from 'react';
import { Play, Square } from 'lucide-react';
import { api } from '../utils/api';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';

// Only the newest lines are kept: a busy server sends thousands a second.
const KEEP = 500;
const ENDED_HINTS = {
  idle: 'The watch stopped because nothing arrived for 10 minutes.',
  limit: 'The watch stopped after 30 minutes. Start it again to go on.',
};

/**
 * Messages on channels that match a pattern, or every command the server runs.
 * The watch is one open request, so leaving this view or closing the window ends it.
 */
export default function RedisWatch({ connectionId, mode }) {
  const [pattern, setPattern] = useState('*');
  const [lines, setLines] = useState([]);
  const [state, setState] = useState('stopped'); // stopped | starting | watching
  const [note, setNote] = useState('');
  const [missed, setMissed] = useState(0);
  const watch = useRef(null);
  useEffect(() => () => watch.current?.abort(), []);

  const start = async () => {
    const abort = new AbortController();
    watch.current = abort;
    setState('starting'); setNote(''); setLines([]); setMissed(0);
    const onEvents = (events) => {
      const fresh = events.filter((e) => e.type === 'line');
      if (fresh.length) setLines((old) => old.concat(fresh).slice(-KEEP));
      for (const e of events) {
        if (e.type === 'ready') setState('watching');
        if (e.type === 'dropped') setMissed((n) => n + e.count);
        if (e.type === 'end') setNote(ENDED_HINTS[e.reason]);
        if (e.type === 'error') setNote(e.error);
      }
    };
    try {
      await api.redisWatch(connectionId, { mode, pattern }, { signal: abort.signal, onEvents });
    } catch (err) {
      if (!abort.signal.aborted) setNote(err.message);
    }
    if (watch.current === abort) setState('stopped');
  };

  return (
    <div>
      <p className={base.hint}>
        {mode === 'channels'
          ? 'Shows the messages other clients publish to channels that match the pattern.'
          : 'Shows every command this server runs, from all clients, with their keys and values. Watching commands slows a busy server.'}
      </p>
      <div className={extra.row}>
        {mode === 'channels' && (
          <label className={extra.field}>
            Channel pattern
            <input value={pattern} onChange={(e) => setPattern(e.target.value)} disabled={state !== 'stopped'} aria-label="Channel pattern" />
          </label>
        )}
        {state === 'stopped'
          ? <button className={extra.btnPrimary} onClick={start}><Play size={13} /> Start watching</button>
          : <button className={base.btnGhost} onClick={() => watch.current.abort()}><Square size={13} /> Stop</button>}
        {state === 'watching' && <span className={extra.muted} role="status">Watching…</span>}
      </div>
      {note && <div className={base.errBox} role="alert">{note}</div>}
      {missed > 0 && <div className={extra.muted}>{missed} lines were skipped because they arrived faster than they could be shown.</div>}
      <pre className={[extra.mono, 'u-max-height-320px u-min-height-160px u-overflow-auto u-margin-8px-0-0 u-white-space-pre-wrap u-word-break-break-all'].filter(Boolean).join(' ')} aria-label="Watched lines">
        {lines.map((l) => (l.channel === undefined ? l.text : `${l.channel}  ${l.text}`)).join('\n')}
      </pre>
    </div>
  );
}
