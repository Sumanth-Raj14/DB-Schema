/**
 * sessionOwner.js — whose a server-side session is.
 *
 * A debugger run and a manual-commit transaction outlive the request that opened them. Each
 * records who opened it and is looked up through ownSession(), so another user's session
 * answers the same as one that does not exist, whichever route asks.
 *
 * No caller means sign-in is off (the desktop app) or the server itself (the idle sweeps).
 *
 * Administrators are no exception: ending a session decides what happens to someone else's
 * uncommitted work. An abandoned one rolls back by itself, and where locks must go sooner,
 * /api/admin/kill ends the connection on a database server. SQLite has none to end, so there
 * it is the idle rollback only.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const caller = new AsyncLocalStorage();

export const asCaller = (userId, fn) => caller.run(userId, fn);
export const callerId = () => caller.getStore();

/** The session, if whoever is asking may have it. */
export function ownSession(session) {
  const id = callerId();
  return id === undefined || session?.owner === id ? session : undefined;
}
