// Extension included: node --test imports this module directly, and plain Node
// ESM does not resolve extensionless paths the way Vite does.
import { askText } from './dialogs.js';

// Per-connection environment marking (DBeaver-style production guards).
//
// A connection can be tagged '', 'dev', 'staging' or 'production'. The tag is
// advisory metadata — it changes nothing about how a statement executes — but it
// lets the UI colour a risky target and demand one extra, deliberate confirmation
// before anything schema-changing or destructive runs against it.

export const ENVIRONMENTS = [
  { value: '', label: 'Unmarked', short: '' },
  { value: 'dev', label: 'Development', short: 'DEV' },
  { value: 'staging', label: 'Staging', short: 'STAGING' },
  { value: 'production', label: 'Production', short: 'PROD' },
];

const norm = (c) => String(c?.environment || '').toLowerCase();

export const envOf = (conn) => ENVIRONMENTS.find((e) => e.value === norm(conn)) || ENVIRONMENTS[0];

/** True only for connections explicitly marked production. */
export const isProduction = (conn) => norm(conn) === 'production';

/**
 * Gate a risky action behind an explicit confirmation when the target is marked
 * production. `action` is a short human phrase ("apply 3 statements", "VACUUM").
 * Unmarked / dev / staging connections are NOT interrupted — over-prompting
 * trains people to click through, which is how the guard stops working.
 * Returns true when the caller may proceed.
 */
export async function confirmProduction(conn, action, extra = '') {
  if (!isProduction(conn)) return true;
  const name = conn?.name || 'this connection';
  // Async, and an in-app modal rather than window.prompt: Electron does not
  // implement window.prompt — it throws — so in the packaged desktop app this
  // guard failed instead of asking. The one check that must never fail quietly.
  const typed = await askText({
    title: `"${name}" is marked PRODUCTION`,
    message: `You are about to ${action}.${extra ? `\n${extra}` : ''}\n\nType the connection name to confirm.`,
    placeholder: name,
    // A typed name, not an OK button: the whole point is to break autopilot.
    confirmWord: name,
    confirmLabel: 'I understand — proceed',
    danger: true,
  });
  return typed != null && typed.trim() === String(name).trim();
}
