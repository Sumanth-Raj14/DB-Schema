import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  X, RefreshCw, Loader2, ShieldCheck, UserPlus, KeyRound, Trash2, Lock, AlertTriangle, Check,
} from 'lucide-react';
import { api } from '../utils/api';
import { backdrop } from '../utils/backdrop';
import styles from './DbRolesModal.module.css';
import { dialog } from '../utils/dialog';
import { confirmTarget } from '../utils/applyMigration';

/**
 * DbRolesModal — the accounts INSIDE the database.
 *
 * Not to be confused with UserAdminModal, which is who may sign in to this
 * workbench. This is the security node every competing tool has and this did
 * not: before it, giving a colleague read access to one table meant leaving the
 * app for a terminal.
 *
 * Two things drive the design:
 *
 *   1. The statement is always shown before it runs. A GRANT is easy to get
 *      subtly wrong (the wrong role, the wrong schema, one privilege too many),
 *      and reading the line first is how people catch that. The server builds
 *      the preview, so what is shown is what will execute — not a re-creation
 *      in the client that could drift from it.
 *   2. Destructive steps ask for the name back. Dropping a role cascades to
 *      owned objects on some engines and cannot be undone.
 */
export default function DbRolesModal({ open, onClose, connection, toast }) {
  const [state, setState] = useState({ loading: false, error: '', kind: '', roles: [], privileges: null });
  const [selected, setSelected] = useState(null);
  const [grants, setGrants] = useState({ loading: false, rows: [], error: '' });
  const [preview, setPreview] = useState('');       // the statement about to run
  const [pending, setPending] = useState(null);     // the request body it came from
  const [busy, setBusy] = useState(false);

  // create form
  const [newName, setNewName] = useState('');
  const [newPw, setNewPw] = useState('');
  const [canLogin, setCanLogin] = useState(true);

  // grant form
  const [scope, setScope] = useState('table');
  const [gSchema, setGSchema] = useState('');
  const [gObject, setGObject] = useState('');
  const [gPrivs, setGPrivs] = useState([]);
  const [withGrant, setWithGrant] = useState(false);

  const [confirmName, setConfirmName] = useState('');

  const connectionId = connection?.id;

  const load = useCallback(async () => {
    if (!connectionId) return;
    setState((s) => ({ ...s, loading: true, error: '' }));
    try {
      const r = await api.listDbRoles(connectionId);
      if (r.success) {
        setState({ loading: false, error: '', kind: r.kind, roles: r.roles || [], privileges: r.privileges });
      } else {
        setState({ loading: false, error: r.error || 'Could not read the roles.', kind: r.kind || '', roles: [], privileges: null });
      }
    } catch (e) {
      setState({ loading: false, error: e.message, kind: '', roles: [], privileges: null });
    }
  }, [connectionId]);

  useEffect(() => { if (open) load(); }, [open, load]);

  // Reset per-role state when the selection changes, so a half-filled grant
  // form cannot be submitted against a different role than it was typed for.
  useEffect(() => {
    setPreview(''); setPending(null); setConfirmName(''); setGPrivs([]);
  }, [selected]);

  const loadGrants = useCallback(async (roleName) => {
    if (!connectionId || !roleName) return;
    setGrants({ loading: true, rows: [], error: '' });
    try {
      const r = await api.listDbGrants(connectionId, roleName);
      setGrants({ loading: false, rows: r.success ? (r.rows || r.grants || []) : [], error: r.success ? '' : (r.error || '') });
    } catch (e) {
      setGrants({ loading: false, rows: [], error: e.message });
    }
  }, [connectionId]);

  useEffect(() => { if (selected) loadGrants(selected); }, [selected, loadGrants]);

  /** Ask the server what a request WOULD run, and show it. */
  const askPreview = async (body) => {
    setPreview(''); setPending(null);
    try {
      const r = await api.previewRoleSql({ connectionId, ...body });
      if (r.success) { setPreview(r.sql); setPending(body); }
      else toast?.(r.error || 'That is not a valid request.', 'error');
    } catch (e) { toast?.(e.message, 'error'); }
  };

  /** Run whatever is currently previewed. */
  const execute = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      if (!await confirmTarget(connectionId, 'change database users or privileges', toast)) return;
      const body = { connectionId, ...pending };
      let r;
      if (pending.op === 'create') r = await api.createDbRole(body);
      else if (pending.op === 'password') r = await api.setDbRolePassword(body);
      else if (pending.op === 'drop') r = await api.dropDbRole({ ...body, confirm: confirmName });
      else r = await api.grantDbPrivilege(body);

      if (r.success) {
        toast?.(`Done: ${r.sql}`, 'success');
        setPreview(''); setPending(null); setConfirmName('');
        setNewName(''); setNewPw('');
        await load();
        if (selected) await loadGrants(selected);
        if (pending.op === 'drop' && pending.name === selected) setSelected(null);
      } else if (r.code === 'READ_ONLY') {
        toast?.('The server is read-only. Restart it with ALLOW_DB_WRITES=1 to change database users.', 'error');
      } else {
        toast?.(r.error || 'The statement failed.', 'error');
      }
    } catch (e) {
      toast?.(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const privOptions = useMemo(
    () => state.privileges?.[scope] || [],
    [state.privileges, scope],
  );

  // Switching scope must clear privileges: TRUNCATE is valid on a table and
  // rejected on a database, so keeping the old ticks produces a server error
  // that reads like a bug.
  const changeScope = (s) => { setScope(s); setGPrivs([]); setPreview(''); setPending(null); };

  const togglePriv = (p) => {
    setGPrivs((cur) => (cur.includes(p) ? cur.filter((x) => x !== p) : [...cur, p]));
    setPreview(''); setPending(null);
  };

  const dropNeedsConfirm = pending?.op === 'drop';
  const canExecute = !!pending && !busy && (!dropNeedsConfirm || confirmName === pending.name);

  if (!open) return null;
  // While a statement runs the window stays, or a failure goes unnoticed.
  const close = () => { if (!busy) onClose(); };

  const unsupported = !state.loading && !state.roles.length && /no user or role system/i.test(state.error || '');

  return (
    <div className={styles.backdrop} {...backdrop(close)}>
      <div className={styles.modal} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Database users and privileges">
        <div className={styles.head}>
          <div>
            <h2 className={styles.title}><ShieldCheck size={17} /> Database users &amp; privileges</h2>
            <p className={styles.sub}>
              The accounts inside <strong>{connection?.name || 'this database'}</strong>
              {state.kind ? ` (${state.kind})` : ''} — not the people who sign in to this app.
              Every statement is shown before it runs.
            </p>
          </div>
          <div className={styles.headActions}>
            <button className={styles.iconBtn} onClick={load} title="Reload" aria-label="Reload">
              {state.loading ? <Loader2 size={16} className={styles.spin} /> : <RefreshCw size={16} />}
            </button>
            <button data-dialog-close className={styles.iconBtn} onClick={close} disabled={busy} aria-label="Close"><X size={17} /></button>
          </div>
        </div>

        {unsupported && (
          <div className={styles.notice}>
            <Lock size={14} /> {state.error}
          </div>
        )}
        {!unsupported && state.error && <div className={styles.error}>{state.error}</div>}

        {!unsupported && (
          <div className={styles.body}>
            {/* left: the accounts */}
            <div className={styles.pane}>
              <div className={styles.paneHead}>
                {state.roles.length} account{state.roles.length === 1 ? '' : 's'}
              </div>
              <div className={styles.list}>
                {state.roles.map((r) => (
                  <button
                    key={r.name}
                    className={`${styles.roleRow} ${selected === r.name ? styles.roleOn : ''}`}
                    onClick={() => setSelected(r.name)}
                  >
                    <span className={styles.roleName}>{r.name}</span>
                    <span className={styles.tags}>
                      {(r.is_superuser === true || r.is_superuser === 1) && <span className={styles.tagWarn}>superuser</span>}
                      {(r.can_login === false || r.can_login === 0) && <span className={styles.tag}>no login</span>}
                      {r.account_status && <span className={styles.tag}>{r.account_status}</span>}
                      {r.kind && <span className={styles.tag}>{r.kind}</span>}
                    </span>
                  </button>
                ))}
                {!state.loading && !state.roles.length && <div className={styles.empty}>No accounts found.</div>}
              </div>

              <div className={styles.createBox}>
                <div className={styles.boxTitle}><UserPlus size={13} /> New account</div>
                <input
                  className={styles.input}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder={state.kind === 'mysql' ? 'name@host' : 'name'}
                  aria-label="New account name"
                />
                <input
                  className={styles.input}
                  type="password"
                  value={newPw}
                  onChange={(e) => setNewPw(e.target.value)}
                  placeholder="password"
                  aria-label="New account password"
                />
                <label className={styles.check}>
                  <input type="checkbox" checked={canLogin} onChange={(e) => setCanLogin(e.target.checked)} />
                  can log in
                </label>
                <button
                  className={styles.btn}
                  disabled={!newName.trim()}
                  onClick={() => askPreview({ op: 'create', name: newName.trim(), password: newPw, canLogin })}
                >
                  Review statement
                </button>
              </div>
            </div>

            {/* right: what the selected account may do */}
            <div className={styles.pane}>
              {!selected && <div className={styles.empty}>Pick an account to see and change its privileges.</div>}

              {selected && (
                <>
                  <div className={styles.paneHead}>
                    <code>{selected}</code>
                  </div>

                  <div className={styles.grantBox}>
                    <div className={styles.boxTitle}>Grant or revoke</div>
                    <div className={styles.scopeRow}>
                      {['table', 'schema', 'database'].map((s) => (
                        <button
                          key={s}
                          className={`${styles.chip} ${scope === s ? styles.chipOn : ''}`}
                          onClick={() => changeScope(s)}
                          disabled={!(state.privileges?.[s] || []).length}
                          title={(state.privileges?.[s] || []).length ? '' : `${state.kind} has no ${s}-level privileges`}
                        >
                          {s}
                        </button>
                      ))}
                    </div>

                    {scope === 'table' && (
                      <div className={styles.twoUp}>
                        <input className={styles.input} value={gSchema} onChange={(e) => setGSchema(e.target.value)} placeholder="schema (optional)" aria-label="Schema" />
                        <input className={styles.input} value={gObject} onChange={(e) => setGObject(e.target.value)} placeholder="table" aria-label="Table" />
                      </div>
                    )}
                    {scope === 'schema' && (
                      <input className={styles.input} value={gSchema} onChange={(e) => setGSchema(e.target.value)} placeholder="schema" aria-label="Schema" />
                    )}
                    {scope === 'database' && (
                      <input className={styles.input} value={gObject} onChange={(e) => setGObject(e.target.value)} placeholder="database" aria-label="Database" />
                    )}

                    <div className={styles.privs}>
                      {privOptions.map((p) => (
                        <label key={p} className={styles.check}>
                          <input type="checkbox" checked={gPrivs.includes(p)} onChange={() => togglePriv(p)} />
                          {p}
                        </label>
                      ))}
                    </div>

                    <label className={styles.check}>
                      <input type="checkbox" checked={withGrant} onChange={(e) => setWithGrant(e.target.checked)} />
                      with grant option (may pass it on)
                    </label>

                    <div className={styles.btnRow}>
                      <button
                        className={styles.btn}
                        disabled={!gPrivs.length}
                        onClick={() => askPreview({
                          op: 'grant', action: 'GRANT', privileges: gPrivs, scope,
                          schema: gSchema || undefined, object: gObject || undefined,
                          role: selected, withGrantOption: withGrant,
                        })}
                      >
                        Review GRANT
                      </button>
                      <button
                        className={styles.btnGhost}
                        disabled={!gPrivs.length}
                        onClick={() => askPreview({
                          op: 'grant', action: 'REVOKE', privileges: gPrivs, scope,
                          schema: gSchema || undefined, object: gObject || undefined, role: selected,
                        })}
                      >
                        Review REVOKE
                      </button>
                    </div>
                  </div>

                  <div className={styles.grantsList}>
                    <div className={styles.boxTitle}>Currently granted</div>
                    {grants.loading && <div className={styles.empty}>Loading…</div>}
                    {!grants.loading && !grants.rows.length && <div className={styles.empty}>Nothing granted.</div>}
                    {!!grants.rows.length && (
                      <table className={styles.table}>
                        <tbody>
                          {grants.rows.slice(0, 200).map((g, i) => (
                            <tr key={i}>
                              <td>{g.schema || ''}</td>
                              <td><strong>{g.object || g[Object.keys(g)[0]]}</strong></td>
                              <td className={styles.priv}>{g.privilege || ''}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    {grants.rows.length > 200 && <div className={styles.empty}>…and {grants.rows.length - 200} more.</div>}
                  </div>

                  <div className={styles.dangerBox}>
                    <button
                      className={styles.btnGhost}
                      onClick={() => askPreview({ op: 'password', name: selected, password: newPw })}
                      disabled={!newPw}
                      title={newPw ? '' : 'Type a password in the left panel first'}
                    >
                      <KeyRound size={13} /> Change password
                    </button>
                    <button className={styles.btnDanger} onClick={() => askPreview({ op: 'drop', name: selected })}>
                      <Trash2 size={13} /> Drop account
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* the statement, always shown before it runs */}
        {preview && (
          <div className={styles.previewBar}>
            <div className={styles.previewHead}>
              {dropNeedsConfirm ? <AlertTriangle size={14} className={styles.warnIcon} /> : <Check size={14} />}
              This will run:
            </div>
            <pre className={styles.sql}>{preview}</pre>
            {dropNeedsConfirm && (
              <div className={styles.confirmRow}>
                <span>Dropping an account cannot be undone. Type <code>{pending.name}</code> to confirm:</span>
                <input
                  className={styles.input}
                  value={confirmName}
                  onChange={(e) => setConfirmName(e.target.value)}
                  aria-label="Confirm account name"
                />
              </div>
            )}
            <div className={styles.btnRow}>
              <button className={dropNeedsConfirm ? styles.btnDanger : styles.btn} disabled={!canExecute} onClick={execute}>
                {busy ? 'Running…' : 'Run it'}
              </button>
              <button className={styles.btnGhost} onClick={() => { setPreview(''); setPending(null); }}>Cancel</button>
            </div>
          </div>
        )}

        <div className={styles.foot}>
          Passwords are sent to the database and never stored by this app, nor echoed back in a
          statement shown here.
        </div>
      </div>
    </div>
  );
}
