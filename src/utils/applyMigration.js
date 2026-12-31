import { api } from './api';
import { splitStatements } from './ddlGenerate';
import { confirmProduction } from './environment';

/**
 * A production connection asks for its name to be typed before anything is changed.
 * `what` is a number of DDL statements, or what is about to happen, in words.
 */
export async function confirmTarget(connectionId, what, toast) {
  const r = await api.getConnections().catch((e) => ({ error: e.message }));
  if (!r.connections) { toast?.(r.error, 'error'); return false; }
  const conn = r.connections.find((c) => String(c.id) === String(connectionId));
  return confirmProduction(conn, typeof what === 'number' ? `apply ${what} DDL statement${what !== 1 ? 's' : ''}` : what);
}

/**
 * Apply a migration script to a connection, statement-by-statement.
 * Requires the server to be running in write mode (ALLOW_DB_WRITES=1); otherwise
 * the server returns 403 and we surface that. Never called without explicit user
 * confirmation in the UI.
 * @returns {Promise<{applied:number, ok:boolean, error?:object}>}
 */
export async function applyMigration(connectionId, sql, toast) {
  const stmts = splitStatements(sql);
  if (!stmts.length) { toast?.('Nothing to apply (comments only)', 'warn'); return { applied: 0, ok: false }; }
  if (!await confirmTarget(connectionId, stmts.length, toast)) return { applied: 0, ok: false };
  const results = await api.applyMigration(connectionId, stmts);
  const failed = results.find((r) => !r.success);
  const applied = results.filter((r) => r.success).length;
  if (failed) {
    // READ_ONLY is the server's default mode, not a failure — say so calmly.
    toast?.(failed.diagnostics?.title || failed.error || 'Apply failed', failed.code === 'READ_ONLY' ? 'warn' : 'error');
    return { applied, ok: false, error: failed };
  }
  toast?.(`Applied ${results.length} statement${results.length !== 1 ? 's' : ''}`, 'success');
  return { applied: results.length, ok: true };
}
