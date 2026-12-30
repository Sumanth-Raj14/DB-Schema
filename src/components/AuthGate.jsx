import React, { useState, useEffect, useCallback, useRef } from 'react';
import { api, auth } from '../utils/api';

// Back from a single sign-on provider: the session is waiting for this browser to collect it.
async function collectSingleSignOn() {
  const back = new URLSearchParams(window.location.search).get('sso');
  if (!back) return null;
  window.history.replaceState(null, '', window.location.pathname + window.location.hash);
  if (back !== 'done') return 'failed';
  try {
    const res = await api.ssoFinish();
    if (res?.success) { auth.setToken(res.token); return 'done'; }
  } catch { /* said on the sign-in screen */ }
  return 'failed';
}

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
  const [sso, setSso] = useState(null);             // null = not offered, else { ok, problems }
  const ssoReturn = useRef(null);                   // collected once, even if React runs the effect twice

  const check = useCallback(async () => {
    try {
      const back = await (ssoReturn.current ??= collectSingleSignOn());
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
        if (p?.success && p.providers?.oidc) setSso(p.providers.oidc);
      } catch { /* local sign-in still works */ }
      if (back === 'failed') setError('Single sign-on did not complete. Try again, or ask an administrator.');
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
        <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>Loading…</div>
      </div>
    );
  }

  if (status === 'login') {
    return (
      <div style={shell}>
        <form onSubmit={submit} style={card}>
          <h1 style={{ fontSize: 18, fontWeight: 600, margin: 0, color: 'var(--text-main)' }}>Database Workbench</h1>
          <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '4px 0 12px' }}>
            {mode === 'register' ? (needsOwner ? 'Create the owner account for this server' : 'Create an account to continue')
              : mode === 'ldap' ? 'Sign in with your directory (LDAP / Active Directory) account'
                : 'Sign in to continue'}
          </p>
          {ldap && (
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: 'var(--text-main)' }}>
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
            <div role="note" style={{ color: 'var(--tint-orange-text)', fontSize: 12 }}>
              Directory sign-in is configured but will not work: {(ldap.problems || []).join(' ')}
            </div>
          )}
          <input style={input} placeholder="Username" aria-label="Username" value={username} autoFocus
            onChange={e => setUsername(e.target.value)} />
          <input style={input} placeholder="Password" aria-label="Password" type="password" value={password}
            onChange={e => setPassword(e.target.value)} />
          {window.isSecureContext === false && (
            <div style={{ color: 'var(--tint-orange-text)', fontSize: 12 }}>
              This connection is not encrypted. Do not reuse a password from anywhere else.
            </div>
          )}
          {error && <div style={{ color: 'var(--tint-red-text)', fontSize: 12 }}>{error}</div>}
          <button type="submit" disabled={busy || !username || !password} style={primaryBtn}>
            {busy ? '…' : (mode === 'register' ? 'Create account' : 'Sign in')}
          </button>
          {sso?.ok && (
            <a href={sso.start} style={{ ...primaryBtn, textAlign: 'center', textDecoration: 'none', background: 'transparent', color: 'var(--text-main)', border: '1px solid var(--border-color)' }}>Sign in with single sign-on</a>
          )}
          {sso && !sso.ok && (
            <div role="note" style={{ color: 'var(--tint-orange-text)', fontSize: 12 }}>
              Single sign-on is configured but will not work: {(sso.problems || []).join(' ')}
            </div>
          )}
          {mode !== 'ldap' && !signupOpen && (
            <div role="note" style={{ color: 'var(--text-muted)', fontSize: 12 }}>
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
  background: 'var(--bg-main)', fontFamily: 'inherit',
};
const card = {
  background: 'var(--bg-panel)', border: '1px solid var(--border-color)', borderRadius: 12, padding: 28,
  width: 320, display: 'flex', flexDirection: 'column', gap: 10,
};
const input = {
  background: 'var(--bg-main)', border: '1px solid var(--border-color)', borderRadius: 6, padding: '10px 12px',
  color: 'var(--text-main)', fontSize: 13, outline: 'none',
};
const primaryBtn = {
  background: 'var(--accent-primary)', border: 'none', borderRadius: 6, padding: '10px', color: 'var(--on-primary)',
  fontSize: 13, fontWeight: 600, cursor: 'pointer', marginTop: 4,
};
const linkBtn = {
  background: 'none', border: 'none', color: 'var(--tint-blue-text)', fontSize: 12, cursor: 'pointer', marginTop: 2,
};
