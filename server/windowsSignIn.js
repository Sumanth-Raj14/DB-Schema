/**
 * Who may use a connection that signs in as the account the app runs under.
 *
 * ODBC and JDBC drivers can sign in with Windows or Kerberos, and then it is
 * the account of this process, not of the person asking. On a shared server,
 * or for a request from another computer, such a connection is refused.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { isPublicHost } from './webMode.js';

const fromHere = new AsyncLocalStorage();

/** Run the rest of a request knowing what isLocalRequest said of it. */
export const forRequest = (local, fn) => fromHere.run(local, fn);

// Outside a request (a scheduled job) only the way the app was started can tell.
const allowed = (env) => fromHere.getStore() ?? !(env.WEB_MODE === '1' || env.REQUIRE_AUTH === '1' || isPublicHost(env.HOST));

const ASKED = /(trusted_?\s*connection|integrated[\s_]*security)\s*=\s*\{?\s*(yes|true|sspi|1)\b|authentication\s*=\s*\{?\s*activedirectoryintegrated|authenticationscheme\s*=\s*\{?\s*(javakerberos|nativeauthentication)/i;
// A data source name hides its settings, and the PostgreSQL drivers use Windows whenever the server asks, password or not.
const UNKNOWABLE = /(^|;)\s*(file)?dsn\s*=|(^jdbc:|driver\s*=\s*\{?[^;}]*)(postgres|psqlodbc)/i;

/** Could signing in with this take the account the app runs under? */
export const mayTakeOwnAccount = (text, hasPassword) => !hasPassword || ASKED.test(text) || UNKNOWABLE.test(text);

export function checkOwnAccount(text, hasPassword, env = process.env) {
  if (!allowed(env) && mayTakeOwnAccount(text, hasPassword)) {
    throw new Error('Refused: this connection could sign in as the Windows account that runs the app, so it is not used on a shared server or from another computer. Give it its own user and password without Windows sign-in (for PostgreSQL, use the PostgreSQL connection type).');
  }
}
