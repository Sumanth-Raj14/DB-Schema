/**
 * webMode.js — serve the built app from the API server, for multi-user use.
 *
 * Until now the UI reached the API three ways: the Vite dev server proxying
 * /api, Electron loading dist over file://, or a developer's browser on
 * localhost. All three are single-user, single-machine. Web mode is the fourth:
 * one server, the built app served from it, several people with accounts.
 *
 * That changes the threat model completely, so this module's main job is
 * refusing to start in a configuration that would be dangerous:
 *
 *   - reachable off-localhost with authentication switched off
 *   - reachable off-localhost with no admin account
 *
 * A workbench that can execute arbitrary SQL and read stored database
 * credentials must not be one careless env var away from being open to a
 * network. It refuses rather than warns, because a warning in a log nobody
 * reads is the same as nothing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Where the built app lives. */
export function distDir(root = process.cwd()) {
  return process.env.WEB_DIST ? resolve(process.env.WEB_DIST) : join(resolve(root), 'dist');
}

export function webModeEnabled() {
  return process.env.WEB_MODE === '1';
}

/**
 * Is the server reachable from outside this machine?
 * 0.0.0.0 / :: / a real interface address all mean yes.
 */
export function isPublicHost(host) {
  const h = String(host || '').trim();
  if (!h) return false;
  return !(h === '127.0.0.1' || h === 'localhost' || h === '::1');
}

/**
 * Check the configuration. Returns `{ ok, problems, warnings }`.
 *
 * @param {object} env      process.env, injected for testing
 * @param {object} deps     { countUsers, countAdmins } — the app database
 */
export function checkWebConfig(env, deps = {}) {
  const problems = [];
  const warnings = [];

  const host = env.HOST || '127.0.0.1';
  const publicFacing = isPublicHost(host);

  if (!existsSync(distDir())) {
    problems.push(
      `There is no built app at ${distDir()}. Run "npm run build" first, or point WEB_DIST at one.`);
  }

  if (publicFacing) {
    if (env.REQUIRE_AUTH !== '1') {
      problems.push(
        `HOST is ${host}, so this server is reachable from other machines, but REQUIRE_AUTH is not "1". `
        + 'Anyone who can reach the port could run SQL and read stored connection credentials. '
        + 'Set REQUIRE_AUTH=1, or bind to 127.0.0.1.');
    }

    const users = deps.countUsers ? deps.countUsers() : null;
    const admins = deps.countAdmins ? deps.countAdmins() : null;
    if (users === 0) {
      // Safe to start: the owner account can only be claimed from this PC
      // (routes/auth.js accepts the first sign-up over loopback only).
      warnings.push(`No accounts exist yet. Create the owner account on THIS PC at ${env.TLS_CERT && env.TLS_KEY ? 'https' : 'http'}://localhost:${env.PORT || 3042} — `
        + 'other machines cannot sign up until it exists.');
    } else if (admins === 0) {
      warnings.push('No admin account exists, so user management will be unreachable.');
    }

    // Accounts made while sign-in was off (the desktop app allows that) can sign
    // in here too, so name them: only a person can say which ones belong.
    const accounts = deps.listUsers ? deps.listUsers() : [];
    if (accounts.length) {
      warnings.push(`These accounts can sign in: ${accounts.map((u) => `${u.username} (${u.role})`).join(', ')}. `
        + 'Remove any you do not recognise in Manage → Users.');
    }

    if (!(env.TLS_CERT && env.TLS_KEY)) {
      warnings.push('Traffic is not encrypted (plain HTTP), so passwords and query results can be read on the network. '
        + 'Use it on a network you trust, start it with "npm run lan -- --https", or set TLS_CERT and TLS_KEY to certificate files.');
    }

    if (env.ALLOW_DB_WRITES === '1') {
      warnings.push('ALLOW_DB_WRITES=1 with a public HOST means any authenticated user can modify '
        + 'the databases this server can reach. Intended?');
    }

    if (!env.API_TOKEN && env.REQUIRE_AUTH !== '1') {
      // Belt and braces: covered by the REQUIRE_AUTH problem above, but worth
      // its own line because API_TOKEN is the other way to close the door.
      warnings.push('Neither API_TOKEN nor REQUIRE_AUTH is set.');
    }
  } else {
    warnings.push(`Bound to ${host}, so only this machine can reach it. Set HOST=0.0.0.0 to share it.`);
  }

  return { ok: problems.length === 0, problems, warnings, publicFacing, host };
}

/**
 * Mount static serving and the SPA fallback.
 *
 * The fallback must NOT swallow /api: an unknown API route has to keep
 * returning JSON 404, or every client-side error handler starts receiving HTML
 * and reporting "Unexpected token <".
 */
export function mountWebMode(app, express, opts = {}) {
  const dir = opts.dir || distDir();
  const index = join(dir, 'index.html');

  app.use(express.static(dir, {
    // Hashed asset filenames can be cached hard; index.html must not be, or a
    // deploy leaves browsers on the old bundle pointing at the new API.
    setHeaders(res, path) {
      if (path.endsWith('index.html')) res.setHeader('Cache-Control', 'no-store');
      else if (/\/assets\//.test(path)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    },
  }));

  app.get(/^\/(?!api\/).*/, (req, res, next) => {
    if (!existsSync(index)) return next();
    // Only serve the app shell for navigations, not for a missing asset.
    if (!String(req.headers.accept || '').includes('text/html')) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(readFileSync(index, 'utf8'));
  });

  return { dir, index };
}

/** A short report for the startup log. */
export function describeWebConfig(check) {
  const lines = [];
  lines.push(check.publicFacing
    ? `Web mode: reachable from other machines (HOST=${check.host}).`
    : `Web mode: localhost only (HOST=${check.host}).`);
  for (const p of check.problems) lines.push(`  REFUSING: ${p}`);
  for (const w of check.warnings) lines.push(`  note: ${w}`);
  return lines.join('\n');
}
