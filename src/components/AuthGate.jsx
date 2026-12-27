import React, { useState, useEffect, useCallback } from 'react';
import { api, auth } from '../utils/api';

// Gates the app behind authentication when the server enforces it (REQUIRE_AUTH=1).
// When auth is not required, renders children immediately — the default desktop flow.
export default function AuthGate({ children }) {
  const [status, setStatus] = useState('loading'); // loading | authed | login
  const [mode, setMode] = useState('login');       // login | register | ldap
  const [ldap, setLdap] = useState(null);          // null = not offered, else { ok, problems }
  const [signupOpen, setSignupOpen] = useState(true); // false once the server has its owner
  const [needsOwner, setNeedsOwner] = useState(false); // nobody has an account yet
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const check = useCallback(async () => {
    try {
      const res = await api.me();
      if (!res.authRequired) { setStatus('authed'); return; }
      if (res.user) { setStatus("authed"); return; }
      setSignupOpen(res.signupOpen !== false);
      setNeedsOwner(res.needsOwner === true);
      // On the server PC, before anyone has an account: straight to creating the owner.
      if (res.needsOwner && res.signupOpen) setMode('register');
      // Which sign-in methods does this server offer? Directory sign-in is only
      // shown when LDAP is configured — and flagged, not offered, when that
      // configuration is broken (every attempt would fail with a config error).
      try {
        const p = await api.authProviders();
        if (p?.success && p.providers?.ldap) setLdap(p.providers.ldap);
      } catch { /* local sign-in still works */ }
      setStatus('login');
    } catch {
      // Server unreachable — fall through to the app (offline desktop / dev).
      setStatus('authed');
    }
  }, []);

  useEffect(() => { check(); }, [check]);

  const submit = async (e) => {
    e.preventDefault();
    setError(''); setBusy(true);
    try {
      if (mode === 'ldap') {
        // The directory decides the password AND the role. The server does not
        // say whether the user or the password was wrong, and neither do we.
        const res = await api.loginLdap(username.trim(), password);
        if (!res?.success) throw new Error(res?.error || 'Directory sign-in failed');
        auth.setToken(res.token);
        setStatus('authed');
        return;
      }
      const fn = mode === 'register' ? api.register : api.login;
      const res = await fn(username.trim(), password);
      auth.setToken(res.token);
      setStatus('authed');
    } catch (err) {
      setError(err.message || 'Authentication failed');
    } finally {
      setBusy(false);
    }
  };

  if (status === 'loading') {
    return (
      <div style={shell}>
        <div style={{ color: '#94a3b8', fontSize: 13 }}>Loading…</div>
      </div>
    );
  }

  if (status === 'login') {
    return (
      <div style={shell}>
        <form onSubmit={submit} style={card}>
          <h1 style={{ fontSize: 18, fontWeight: 700, margin: 0, color: '#e2e8f0' }}>Database Workbench</h1>
          <p style={{ fontSize: 13, color: '#94a3b8', margin: '4px 0 12px' }}>
            {mode === 'register' ? (needsOwner ? 'Create the owner account for this server' : 'Create an account to continue')
              : mode === 'ldap' ? 'Sign in with your directory (LDAP / Active Directory) account'
                : 'Sign in to continue'}
          </p>
          {ldap && (
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: '#cbd5e1' }}>
              <input
                type="checkbox"
                checked={mode === 'ldap'}
                disabled={!ldap.ok}
                onChange={(e) => { setMode(e.target.checked ? 'ldap' : 'login'); setError(''); }}
              />
              Use directory account
            </label>
          )}
          {ldap && !ldap.ok && (
            <div role="note" style={{ color: '#fbbf24', fontSize: 12 }}>
              Directory sign-in is configured but will not work: {(ldap.problems || []).join(' ')}
            </div>
          )}
          <input style={input} placeholder="Username" aria-label="Username" value={username} autoFocus
            onChange={e => setUsername(e.target.value)} />
          <input style={input} placeholder="Password" aria-label="Password" type="password" value={password}
            onChange={e => setPassword(e.target.value)} />
          {window.isSecureContext === false && (
            <div style={{ color: '#fbbf24', fontSize: 12 }}>
              This connection is not encrypted. Do not reuse a password from anywhere else.
            </div>
          )}
          {error && <div style={{ color: '#fca5a5', fontSize: 12 }}>{error}</div>}
          <button type="submit" disabled={busy || !username || !password} style={primaryBtn}>
            {busy ? '…' : (mode === 'register' ? 'Create account' : 'Sign in')}
          </button>
          {mode !== 'ldap' && !signupOpen && (
            <div role="note" style={{ color: '#94a3b8', fontSize: 12 }}>
              {needsOwner
                ? 'This server has no accounts yet. Its owner account is created on the server PC itself, at http://localhost.'
                : 'No account? Ask an administrator to add you.'}
            </div>
          )}
          {mode !== 'ldap' && signupOpen && (
            // Directory accounts are created by the directory, not here.
            <button type="button" onClick={() => { setMode(mode === 'register' ? 'login' : 'register'); setError(''); }}
              style={linkBtn}>
              {mode === 'register' ? 'Have an account? Sign in' : 'No account? Register'}
            </button>
          )}
        </form>
      </div>
    );
  }

  return children;
}

const shell = {
  height: '100vh', width: '100vw', display: 'flex', alignItems: 'center', justifyContent: 'center',
  background: '#0d1117', fontFamily: "'Inter', system-ui, sans-serif",
};
const card = {
  background: '#161b24', border: '1px solid #30363d', borderRadius: 12, padding: 28,
  width: 320, display: 'flex', flexDirection: 'column', gap: 10,
};
const input = {
  background: '#0d1117', border: '1px solid #30363d', borderRadius: 6, padding: '10px 12px',
  color: '#e2e8f0', fontSize: 13, outline: 'none',
};
const primaryBtn = {
  background: '#3b82f6', border: 'none', borderRadius: 6, padding: '10px', color: '#fff',
  fontSize: 13, fontWeight: 600, cursor: 'pointer', marginTop: 4,
};
const linkBtn = {
  background: 'none', border: 'none', color: '#60a5fa', fontSize: 12, cursor: 'pointer', marginTop: 2,
};
