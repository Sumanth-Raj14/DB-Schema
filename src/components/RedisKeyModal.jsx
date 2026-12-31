import React, { useCallback, useEffect, useState } from 'react';
import { X, KeyRound, Search, Timer, Gauge, Trash2, Plus, Radio, Activity } from 'lucide-react';
import { api } from '../utils/api';
import RedisWatch from './RedisWatch';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';
import { confirmTarget } from '../utils/applyMigration';

const NEW_TYPES = ['string', 'hash', 'list', 'set', 'zset'];

/**
 * RedisKeyModal — browse keys and edit each type with its OWN shape.
 *
 * A hash is field/value pairs, a list is positions, a set has no positions at
 * all, a sorted set is member/score. redisTypeOps.js (server) owns the commands
 * and reply parsing; this renders each shape and sends one edit at a time. After
 * every edit the server returns the re-read value, so what is shown is what is
 * stored — not what the UI assumed it wrote.
 */
export default function RedisKeyModal({ connection, onClose, toast }) {
  const [tab, setTab] = useState('keys');
  const [pattern, setPattern] = useState('*');
  const [keys, setKeys] = useState(null);
  const [current, setCurrent] = useState(null);   // { key, type, ttl, value }
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [slowlog, setSlowlog] = useState(null);
  const [newKey, setNewKey] = useState({ key: '', type: 'string', a: '', b: '' });
  // Watching shows what other clients do, so it is offered only when the server says this person may.
  const [mayWatch, setMayWatch] = useState(false);
  useEffect(() => {
    api.connectionTools?.(connection.id).then((r) => setMayWatch(!!r.redisWatch), () => {});
  }, [connection.id]);

  const call = useCallback(async (body) => {
    setBusy(true);
    setError(null);
    try {
      if ((body.op === 'edit' || body.op === 'ttl')
        && !await confirmTarget(connection.id, `change the key ${body.key}`, toast)) return { success: false };
      const r = await api.redisOp({ connectionId: connection.id, ...body });
      if (!r.success) {
        setError(r.code === 'READ_ONLY'
          ? 'The server is read-only. Restart it with ALLOW_DB_WRITES=1 to edit keys.'
          : r.code === 'CHANGED'
            ? 'The list changed since it was read, so nothing was changed. These are its items now.'
            : r.error || 'The Redis command failed.');
      }
      return r;
    } catch (e) {
      setError(e.message);
      return { success: false };
    } finally {
      setBusy(false);
    }
  }, [connection.id, toast]);

  const scan = useCallback(async () => {
    const r = await call({ op: 'keys', pattern: pattern || '*' });
    if (r.success) setKeys(r);
  }, [call, pattern]);

  const open = async (key) => {
    const r = await call({ op: 'read', key });
    if (r.success) setCurrent(r);
  };

  // `old` is what a list position held when it was read; the server changes it only if it still does.
  const edit = async (e, old) => {
    if (!current) return;
    const r = await call({ op: 'edit', key: current.key, edit: e, ...(old === undefined ? {} : { old }) });
    if (r.success || r.code === 'CHANGED') setCurrent((c) => ({ ...c, value: r.value, type: r.type }));
    if (r.success) toast?.(`${current.key} updated`, 'success');
  };

  const setTtl = async (seconds) => {
    const r = await call({ op: 'ttl', key: current.key, seconds });
    if (r.success) setCurrent((c) => ({ ...c, ttl: r.ttl }));
  };

  const createKey = async () => {
    const { key, type, a, b } = newKey;
    const first = {
      string: { value: a }, hash: { field: a, value: b }, list: { push: 'right', value: a },
      set: { member: a }, zset: { member: a, score: b },
    }[type];
    const r = await call({ op: 'edit', key, type, edit: first });
    if (r.success) {
      setNewKey({ key: '', type: 'string', a: '', b: '' });
      setCurrent({ key, type: r.type, ttl: -1, value: r.value });
      scan();
    }
  };

  const loadSlowlog = useCallback(async () => {
    const r = await call({ op: 'slowlog' });
    if (r.success) setSlowlog(r.entries);
  }, [call]);

  // Initial listing / slowlog on tab entry — each is a fetch from the server,
  // i.e. syncing with an external system, which is what an effect is for.
  useEffect(() => {
    if (tab === 'keys' && keys === null) scan();
    if (tab === 'slowlog' && slowlog === null) loadSlowlog();
  }, [tab, keys, slowlog, scan, loadSlowlog]);

  return (
    <div className={base.backdrop} onClick={onClose}>
      <div className={[base.modal, 'u-width-min-860px-96vw'].filter(Boolean).join(' ')} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Redis keys" data-busy={busy || undefined}>
        <div className={base.head}>
          <div>
            <h2 className={base.title}><KeyRound size={17} /> Redis — {connection?.name}</h2>
            <p className={base.sub}>Each type is edited with its own commands: HSET for a field, LSET for a list position, ZADD for a score.</p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={base.body}>
          <div className={extra.row} role="tablist">
            <button role="tab" aria-selected={tab === 'keys'} className={tab === 'keys' ? extra.btnPrimary : base.btnGhost} onClick={() => setTab('keys')}>Keys</button>
            <button role="tab" aria-selected={tab === 'slowlog'} className={tab === 'slowlog' ? extra.btnPrimary : base.btnGhost} onClick={() => setTab('slowlog')}><Gauge size={13} /> Slow log</button>
            {mayWatch && <button role="tab" aria-selected={tab === 'channels'} className={tab === 'channels' ? extra.btnPrimary : base.btnGhost} onClick={() => setTab('channels')}><Radio size={13} /> Watch channels</button>}
            {mayWatch && <button role="tab" aria-selected={tab === 'commands'} className={tab === 'commands' ? extra.btnPrimary : base.btnGhost} onClick={() => setTab('commands')}><Activity size={13} /> Watch commands</button>}
          </div>

          {error && <div className={base.errBox} role="alert">{error}</div>}

          {tab === 'keys' && (
            <div className="u-display-grid u-grid-template-columns-minmax-220px-1fr-2fr u-gap-12px u-min-height-320px">
              <div>
                <div className={extra.row}>
                  <label className={extra.field}>
                    Pattern
                    <input value={pattern} onChange={(e) => setPattern(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') scan(); }} aria-label="Key pattern" />
                  </label>
                  <button className={base.btnGhost} onClick={scan} disabled={busy} aria-label="Scan keys"><Search size={13} /></button>
                </div>
                <div className="u-max-height-300px u-overflow-auto u-margin-top-6px" aria-label="Keys">
                  {keys?.keys?.map((k) => (
                    <button key={k.key} className={[base.btnGhost, 'u-display-flex u-width-100pct u-justify-content-space-between u-margin-bottom-2px'].filter(Boolean).join(' ')}
                      onClick={() => open(k.key)} aria-pressed={current?.key === k.key}>
                      <span className={extra.mono}>{k.key}</span>
                      <span className={extra.muted}>{k.type}{k.ttl >= 0 ? ` · ${k.ttl}s` : ''}</span>
                    </button>
                  ))}
                  {keys && !keys.keys?.length && <div className={extra.muted}>No keys match.</div>}
                  {keys?.truncated && <div className={extra.muted}>Showing the first {keys.keys.length} — narrow the pattern.</div>}
                </div>

                <fieldset className="u-margin-top-10px u-border-1px-solid-border-color u-border-radius-6px u-padding-8px">
                  <legend className={extra.muted}>New key</legend>
                  <label className={extra.field}>Name<input value={newKey.key} onChange={(e) => setNewKey((n) => ({ ...n, key: e.target.value }))} aria-label="New key name" /></label>
                  <label className={extra.field}>Type
                    <select value={newKey.type} onChange={(e) => setNewKey((n) => ({ ...n, type: e.target.value }))} aria-label="New key type">
                      {NEW_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </label>
                  <label className={extra.field}>{newKey.type === 'hash' ? 'Field' : newKey.type === 'string' ? 'Value' : 'Member'}
                    <input value={newKey.a} onChange={(e) => setNewKey((n) => ({ ...n, a: e.target.value }))} aria-label="New key first value" />
                  </label>
                  {(newKey.type === 'hash' || newKey.type === 'zset') && (
                    <label className={extra.field}>{newKey.type === 'hash' ? 'Value' : 'Score'}
                      <input value={newKey.b} onChange={(e) => setNewKey((n) => ({ ...n, b: e.target.value }))} aria-label="New key second value" />
                    </label>
                  )}
                  <button className={[extra.btnPrimary, 'u-margin-top-6px'].filter(Boolean).join(' ')} disabled={busy || !newKey.key} onClick={createKey}><Plus size={13} /> Create</button>
                </fieldset>
              </div>

              <div>
                {!current && <div className={extra.muted}>Pick a key to see and edit its value.</div>}
                {current && (
                  <>
                    <div className={extra.row}>
                      <strong className={extra.mono}>{current.key}</strong>
                      <span className={extra.muted}>{current.type}</span>
                      <TtlEditor ttl={current.ttl} onSet={setTtl} busy={busy} />
                    </div>
                    <ValueEditor key={`${current.key} ${current.type}`} type={current.type} value={current.value} onEdit={edit} busy={busy} />
                  </>
                )}
              </div>
            </div>
          )}

          {(tab === 'channels' || tab === 'commands') && <RedisWatch key={tab} connectionId={connection.id} mode={tab} />}

          {tab === 'slowlog' && (
            <table className={extra.table} aria-label="Slow log">
              <thead><tr><th>ms</th><th>Command</th><th>Client</th><th>At</th></tr></thead>
              <tbody>
                {(slowlog || []).map((e) => (
                  <tr key={e.id}><td>{e.ms}</td><td className={extra.mono}>{e.command}</td><td>{e.client || ''}</td><td>{e.at}</td></tr>
                ))}
                {slowlog && !slowlog.length && <tr><td colSpan={4} className={extra.muted}>The slow log is empty.</td></tr>}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}

function TtlEditor({ ttl, onSet, busy }) {
  const [secs, setSecs] = useState('');
  return (
    <span className={[extra.row, 'u-margin-left-auto u-align-items-center'].filter(Boolean).join(' ')}>
      <Timer size={13} />
      <span className={extra.muted} aria-label="TTL">{ttl >= 0 ? `expires in ${ttl}s` : 'no expiry'}</span>
      <input className="u-width-70px" value={secs} placeholder="seconds" onChange={(e) => setSecs(e.target.value)} aria-label="TTL seconds" />
      <button className={base.btnGhost} disabled={busy || !secs} onClick={() => onSet(secs)}>Expire</button>
      {ttl >= 0 && <button className={base.btnGhost} disabled={busy} onClick={() => onSet(null)}>Persist</button>}
    </span>
  );
}

/** One editor per Redis type — the shapes genuinely differ. */
function ValueEditor({ type, value, onEdit, busy }) {
  const [draft, setDraft] = useState({ a: '', b: '' });
  const [text, setText] = useState(typeof value === 'string' ? value : '');

  if (type === 'string') {
    return (
      <div>
        <label className={extra.field}>Value<textarea value={text} onChange={(e) => setText(e.target.value)} aria-label="String value" /></label>
        <button className={extra.btnPrimary} disabled={busy} onClick={() => onEdit({ value: text })}>Save</button>
      </div>
    );
  }
  if (type === 'stream') {
    return (
      <table className={extra.table} aria-label="Stream entries">
        <thead><tr><th>ID</th><th>Fields</th></tr></thead>
        <tbody>{(value || []).map((e) => (
          <tr key={e.id}><td className={extra.mono}>{e.id}</td><td className={extra.mono}>{e.fields.map((f) => `${f.field}=${f.value}`).join('  ')}</td></tr>
        ))}</tbody>
      </table>
    );
  }

  const rows = {
    hash: (value || []).map((e) => ({ k: e.field, v: e.value, edit: (v) => ({ field: e.field, value: v }), remove: { field: e.field, remove: true } })),
    list: (value || []).map((v, i) => ({ k: String(i), v, old: v, edit: (nv) => ({ index: i, value: nv }), remove: { index: i, remove: true } })),
    set: (value || []).map((m) => ({ k: m, v: null, remove: { member: m, remove: true } })),
    zset: (value || []).map((e) => ({ k: e.member, v: String(e.score), edit: (s) => ({ member: e.member, score: s }), remove: { member: e.member, remove: true } })),
  }[type] || [];
  const heads = { hash: ['Field', 'Value'], list: ['Index', 'Value'], set: ['Member', null], zset: ['Member', 'Score'] }[type] || ['', ''];

  const add = () => {
    const e = {
      hash: { field: draft.a, value: draft.b }, list: { push: 'right', value: draft.a },
      set: { member: draft.a }, zset: { member: draft.a, score: draft.b },
    }[type];
    if (e) onEdit(e).then(() => setDraft({ a: '', b: '' }));
  };

  return (
    <div>
      <table className={extra.table} aria-label={`${type} value`}>
        <thead><tr><th>{heads[0]}</th>{heads[1] && <th>{heads[1]}</th>}<th></th></tr></thead>
        <tbody>
          {rows.map((r) => (
            // Keyed by content, not position: deleting list item 2 shifts every
            // later index, and an index key would hand item 3's input state to
            // what is now a different value.
            <EditableRow key={`${r.k} ${r.v ?? ''}`} row={r} withValue={!!heads[1]} onEdit={onEdit} busy={busy} />
          ))}
          <tr>
            <td><input value={draft.a} onChange={(e) => setDraft((d) => ({ ...d, a: e.target.value }))} aria-label={`New ${heads[0].toLowerCase()}`} placeholder={type === 'list' ? 'append a value' : heads[0]} /></td>
            {heads[1] && type !== 'list' && <td><input value={draft.b} onChange={(e) => setDraft((d) => ({ ...d, b: e.target.value }))} aria-label={`New ${heads[1].toLowerCase()}`} /></td>}
            {type === 'list' && <td></td>}
            <td><button className={base.btnGhost} disabled={busy || !draft.a} onClick={add} aria-label="Add"><Plus size={12} /></button></td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function EditableRow({ row, withValue, onEdit, busy }) {
  const [v, setV] = useState(row.v ?? '');
  const changed = withValue && v !== (row.v ?? '');
  return (
    <tr>
      <td className={extra.mono}>{row.k}</td>
      {withValue && (
        <td>
          <input value={v} onChange={(e) => setV(e.target.value)} aria-label={`Value of ${row.k}`} />
          {changed && <button className={base.btnGhost} disabled={busy} onClick={() => onEdit(row.edit(v), row.old)}>Save</button>}
        </td>
      )}
      <td><button className={base.btnGhost} disabled={busy} onClick={() => onEdit(row.remove, row.old)} aria-label={`Remove ${row.k}`}><Trash2 size={12} /></button></td>
    </tr>
  );
}
