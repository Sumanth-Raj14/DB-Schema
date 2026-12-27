import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  X, RefreshCw, Loader2, Users, UserPlus, KeyRound, Trash2, Check, ShieldAlert, CheckCircle2,
} from 'lucide-react';
import { api } from '../utils/api';
import styles from './UserAdminModal.module.css';

const MIN_PASSWORD = 8;

/** Title-case a role token for display while preserving the raw value. */
const roleLabel = (r) => {
  const s = String(r || '');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
};

/** Format an ISO/epoch created_at into a compact local string. */
function fmtDate(v) {
  if (v == null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

/**
 * UserAdminModal — a modal panel for managing application users and their roles.
 *
 * Props:
 *   open     {boolean}      Whether the modal is mounted/visible.
 *   onClose  {() => void}   Close the panel (also bound to Esc + backdrop click).
 *
 * Data: api.listUsers() → { success, users:[{id,username,role,created_at}], roles:[...] };
 *       api.createUser / api.updateUserRole / api.resetUserPassword / api.deleteUser.
 * All list methods use allowFailure envelopes, so every call checks `res.success`
 * and surfaces `res.error` inline rather than assuming a throw.
 */
export default function UserAdminModal({ open, onClose }) {
  const [users, setUsers] = useState([]);
  const [roles, setRoles] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState(null); // { kind:'success'|'error', msg }

  // Add-user form
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState('editor');
  const [addError, setAddError] = useState(null);
  const [adding, setAdding] = useState(false);

  // Per-row transient state
  const [savingRole, setSavingRole] = useState(null); // id in flight
  const [confirmDelete, setConfirmDelete] = useState(null); // id pending confirm
  const [deleting, setDeleting] = useState(null); // id in flight
  const [resetFor, setResetFor] = useState(null); // id with reset form open
  const [resetPw, setResetPw] = useState('');
  const [resetError, setResetError] = useState(null);
  const [resetting, setResetting] = useState(null); // id in flight

  const reqRef = useRef(0);
  const mounted = useRef(true);
  // Set true on (re)mount, not just once: StrictMode dev double-mounts, and a
  // cleanup that only ever sets false would leave every resolved fetch skipped.
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // ── Fetch ───────────────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    const rid = ++reqRef.current;
    setLoading(true); setError(null);
    try {
      const res = await api.listUsers();
      if (!mounted.current || rid !== reqRef.current) return;
      if (res && res.success) {
        setUsers(Array.isArray(res.users) ? res.users : []);
        setRoles(Array.isArray(res.roles) ? res.roles : []);
      } else {
        setUsers([]);
        setError((res && res.error) || 'Failed to load users');
      }
    } catch (e) {
      if (mounted.current && rid === reqRef.current) setError(e.message);
    } finally {
      if (mounted.current && rid === reqRef.current) { setLoading(false); setLoaded(true); }
    }
  }, []);

  // Fetch whenever the modal opens.
  useEffect(() => { if (open) load(); }, [open, load]);

  // Keep the "Add user" role default valid against the server's role list.
  useEffect(() => {
    if (roles.length && !roles.includes(newRole)) {
      setNewRole(roles.includes('editor') ? 'editor' : roles[0]);
    }
  }, [roles, newRole]);

  // Reset transient UI when the modal closes.
  useEffect(() => {
    if (!open) {
      setConfirmDelete(null); setResetFor(null); setResetPw('');
      setNotice(null); setAddError(null); setResetError(null);
    }
  }, [open]);

  // Esc closes the panel (only while open).
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // ── Mutations ───────────────────────────────────────────────────────────────
  const changeRole = async (id, role) => {
    setSavingRole(id); setNotice(null);
    try {
      const res = await api.updateUserRole(id, role);
      if (res && res.success) {
        setNotice({ kind: 'success', msg: 'Role updated' });
      } else {
        setNotice({ kind: 'error', msg: (res && res.error) || 'Failed to update role' });
      }
    } catch (e) {
      setNotice({ kind: 'error', msg: e.message });
    } finally {
      // Refresh either way: on success to confirm, on failure to revert the select.
      await load();
      if (mounted.current) setSavingRole(null);
    }
  };

  const addUser = async (e) => {
    if (e) e.preventDefault();
    const username = newUsername.trim();
    if (!username) { setAddError('Username is required'); return; }
    if (newPassword.length < MIN_PASSWORD) {
      setAddError(`Password must be at least ${MIN_PASSWORD} characters`); return;
    }
    setAdding(true); setAddError(null); setNotice(null);
    try {
      const res = await api.createUser({ username, password: newPassword, role: newRole });
      if (res && res.success) {
        setNewUsername(''); setNewPassword('');
        setNotice({ kind: 'success', msg: `User "${username}" created` });
        await load();
      } else {
        setAddError((res && res.error) || 'Failed to create user');
      }
    } catch (e2) {
      setAddError(e2.message);
    } finally {
      if (mounted.current) setAdding(false);
    }
  };

  const doDelete = async (id) => {
    setConfirmDelete(null); setDeleting(id); setNotice(null);
    try {
      const res = await api.deleteUser(id);
      if (res && res.success) {
        setNotice({ kind: 'success', msg: 'User deleted' });
        setUsers((list) => list.filter((u) => u.id !== id));
        await load();
      } else {
        setNotice({ kind: 'error', msg: (res && res.error) || 'Failed to delete user' });
      }
    } catch (e) {
      setNotice({ kind: 'error', msg: e.message });
    } finally {
      if (mounted.current) setDeleting(null);
    }
  };

  const openReset = (id) => {
    setResetFor(id); setResetPw(''); setResetError(null);
  };

  const submitReset = async (id) => {
    if (resetPw.length < MIN_PASSWORD) {
      setResetError(`Password must be at least ${MIN_PASSWORD} characters`); return;
    }
    setResetting(id); setResetError(null); setNotice(null);
    try {
      const res = await api.resetUserPassword(id, resetPw);
      if (res && res.success) {
        setResetFor(null); setResetPw('');
        setNotice({ kind: 'success', msg: 'Password reset' });
      } else {
        setResetError((res && res.error) || 'Failed to reset password');
      }
    } catch (e) {
      setResetError(e.message);
    } finally {
      if (mounted.current) setResetting(null);
    }
  };

  if (!open) return null;

  const count = users.length;

  return (
    <div className={styles.overlay} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={styles.modal} role="dialog" aria-label="Users and roles">
        {/* Header */}
        <div className={styles.header}>
          <Users size={15} className={styles.icon} />
          <span className={styles.title}>Users &amp; roles</span>
          {loaded && !error && (
            <span className={styles.sub}>{count} user{count === 1 ? '' : 's'}</span>
          )}
          <div className={styles.spacer} />
          <button className={`btn ${styles.tool}`} onClick={() => load()} disabled={loading} title="Refresh now">
            <RefreshCw size={13} className={loading ? styles.spin : ''} /> Refresh
          </button>
          <button className={styles.iconBtn} onClick={onClose} title="Close (Esc)"><X size={16} /></button>
        </div>

        {/* Notice banner (surfaces 409s and successes as an inline message) */}
        {notice && (
          <div className={`${styles.notice} ${notice.kind === 'error' ? styles.noticeError : styles.noticeSuccess}`}>
            {notice.kind === 'error' ? <ShieldAlert size={13} /> : <CheckCircle2 size={13} />}
            <span>{notice.msg}</span>
            <button className={styles.noticeClose} onClick={() => setNotice(null)} title="Dismiss"><X size={13} /></button>
          </div>
        )}

        {/* Body */}
        <div className={styles.body}>
          {/* Add user */}
          <form className={styles.addSection} onSubmit={addUser}>
            <div className={styles.sectionLabel}>Add user</div>
            <div className={styles.addForm}>
              <input
                className={`input ${styles.grow}`}
                type="text"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="Username"
                aria-label="New username"
                autoComplete="off"
              />
              <input
                className={`input ${styles.grow}`}
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Password (min 8)"
                aria-label="New password"
                autoComplete="new-password"
              />
              <select
                className={`select ${styles.roleSelectAdd}`}
                value={newRole}
                onChange={(e) => setNewRole(e.target.value)}
                aria-label="New user role"
              >
                {(roles.length ? roles : [newRole]).map((r) => (
                  <option key={r} value={r}>{roleLabel(r)}</option>
                ))}
              </select>
              <button className={`btn btn-primary ${styles.addBtn}`} type="submit" disabled={adding}>
                {adding ? <Loader2 size={13} className={styles.spin} /> : <UserPlus size={13} />} Add
              </button>
            </div>
            {addError && <div className={styles.formError}><ShieldAlert size={12} /> {addError}</div>}
          </form>

          {/* Users table */}
          <div className={styles.tableSection}>
            <div className={styles.sectionLabel}>Users</div>
            {loading && !loaded ? (
              <div className={styles.center}><Loader2 size={20} className={styles.spin} /> Loading users…</div>
            ) : error ? (
              <div className={styles.center}>
                <ShieldAlert size={24} className={styles.muted} />
                <div>{error}</div>
              </div>
            ) : count === 0 ? (
              <div className={styles.center}>
                <Users size={24} className={styles.muted} />
                <div>No users yet.</div>
                <div className={styles.centerSub}>Add the first user with the form above.</div>
              </div>
            ) : (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Username</th>
                      <th>Role</th>
                      <th>Created</th>
                      <th className={styles.actionsHead}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((u) => {
                      const created = fmtDate(u.created_at);
                      const isResetting = resetting === u.id;
                      return (
                        <React.Fragment key={u.id}>
                          <tr>
                            <td className={styles.nowrap}>{u.username}</td>
                            <td className={styles.nowrap}>
                              <span className={styles.roleCell}>
                                <select
                                  className={`select ${styles.roleSelect}`}
                                  value={u.role}
                                  disabled={savingRole === u.id}
                                  onChange={(e) => changeRole(u.id, e.target.value)}
                                  aria-label={`Role for ${u.username}`}
                                >
                                  {(roles.includes(u.role) ? roles : [u.role, ...roles]).map((r) => (
                                    <option key={r} value={r}>{roleLabel(r)}</option>
                                  ))}
                                </select>
                                {savingRole === u.id && <Loader2 size={12} className={styles.spin} />}
                              </span>
                            </td>
                            <td className={`${styles.nowrap} ${styles.muted}`}>
                              {created || <span className={styles.nullTag}>—</span>}
                            </td>
                            <td className={styles.actions}>
                              {confirmDelete === u.id ? (
                                <span className={styles.confirm}>
                                  <button
                                    className={`btn btn-danger ${styles.confirmYes}`}
                                    onClick={() => doDelete(u.id)}
                                    title="Confirm delete"
                                  >
                                    <Check size={12} /> Delete
                                  </button>
                                  <button className={styles.cancelBtn} onClick={() => setConfirmDelete(null)} title="Cancel">
                                    <X size={12} />
                                  </button>
                                </span>
                              ) : (
                                <span className={styles.rowBtns}>
                                  <button
                                    className={`btn ${styles.smallBtn}`}
                                    onClick={() => (resetFor === u.id ? setResetFor(null) : openReset(u.id))}
                                    title="Reset password"
                                  >
                                    <KeyRound size={12} /> Reset
                                  </button>
                                  <button
                                    className={`btn btn-r ${styles.smallBtn}`}
                                    disabled={deleting === u.id}
                                    onClick={() => setConfirmDelete(u.id)}
                                    title={`Delete ${u.username}`}
                                  >
                                    {deleting === u.id ? <Loader2 size={12} className={styles.spin} /> : <Trash2 size={12} />} Delete
                                  </button>
                                </span>
                              )}
                            </td>
                          </tr>
                          {resetFor === u.id && (
                            <tr className={styles.resetRow}>
                              <td colSpan={4}>
                                <div className={styles.resetForm}>
                                  <span className={styles.resetLabel}>New password for {u.username}</span>
                                  <input
                                    className={`input ${styles.resetInput}`}
                                    type="password"
                                    value={resetPw}
                                    onChange={(e) => setResetPw(e.target.value)}
                                    placeholder="Password (min 8)"
                                    aria-label={`New password for ${u.username}`}
                                    autoComplete="new-password"
                                    onKeyDown={(e) => { if (e.key === 'Enter') submitReset(u.id); }}
                                  />
                                  <button
                                    className={`btn btn-primary ${styles.smallBtn}`}
                                    onClick={() => submitReset(u.id)}
                                    disabled={isResetting}
                                  >
                                    {isResetting ? <Loader2 size={12} className={styles.spin} /> : <Check size={12} />} Save
                                  </button>
                                  <button className={styles.cancelBtn} onClick={() => setResetFor(null)} title="Cancel">
                                    <X size={12} />
                                  </button>
                                  {resetError && <span className={styles.resetError}><ShieldAlert size={12} /> {resetError}</span>}
                                </div>
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className={styles.footer}>
          <span className={styles.footInfo}>{count} user{count === 1 ? '' : 's'}</span>
          <div className={styles.spacer} />
          {roles.length > 0 && <span className={styles.footNote}>{roles.length} role{roles.length === 1 ? '' : 's'}</span>}
        </div>
      </div>
    </div>
  );
}
