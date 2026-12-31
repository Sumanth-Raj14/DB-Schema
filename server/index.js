import express from 'express';
import cors from 'cors';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { getDb } from './db.js';
import connectionsRouter from './routes/connections.js';
import queryRouter from './routes/query.js';
import dataRouter from './routes/data.js';
import historyRouter from './routes/history.js';
import schemaRouter from './routes/schema.js';
import schemasRouter from './routes/schemas.js';
import aiRouter from './routes/ai.js';
import authRouter from './routes/auth.js';
import auditRouter from './routes/audit.js';
import adminRouter from './routes/admin.js';
import scriptsRouter from './routes/scripts.js';
import projectsRouter from './routes/projects.js';
import usersRouter from './routes/users.js';
import vfkRouter from './routes/vfk.js';
import driversRouter from './routes/drivers.js';
import vcsRouter from './routes/vcs.js';
import jobsRouter, { jobDeps } from './routes/jobs.js';
import debugRouter from './routes/debug.js';
import cloudRouter from './routes/cloud.js';
import discoverRouter from './routes/discover.js';
import pythonRuntimeRouter from './routes/pythonRuntime.js';
import { webModeEnabled, checkWebConfig, mountWebMode, describeWebConfig } from './webMode.js';
import backupRouter from './routes/backup.js';
import rolesRouter from './routes/roles.js';
import exportRouter from './routes/export.js';
import searchRouter from './routes/search.js';
import learnRouter from './routes/learn.js';
import sandboxRouter from './routes/sandbox.js';
import practiceRouter from './routes/practice.js';
import txnRouter from './routes/txn.js';
import { requireAuth, authEnabled } from './auth.js';
import { networkInterfaces } from 'node:os';
import { readFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { auditMutations } from './audit.js';
import { loadPlugins, pluginSummary, servePanel } from './plugins.js';
import { forRequest } from './windowsSignIn.js';
import { isLocalRequest } from './cliConsole.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3042;
const HOST = process.env.HOST || '127.0.0.1';

// This is a local helper for the desktop app. Allow only requests with no Origin
// (same-origin / non-browser), a localhost Origin, or the desktop app's file://,
// and reject everything else to stop arbitrary web pages from driving the API
// (which can execute SQL and read stored connections).
//
// Electron's packaged renderer IS a file:// page (main.js loads dist/index.html).
// Electron 42 sends its requests with no Origin at all (measured); "file://" is what
// Chromium sends when it does send one. The Origin "null" (sandboxed iframes, data:
// URLs) is not accepted.
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;
const FILE_ORIGIN = new Set(['file://']);
// Network mode (npm run lan): the page is served by THIS machine on its LAN
// address, so that is the Origin a browser on another PC sends. Accepted only
// while sign-in is required — without it this would be an open SQL API for
// the whole network. Read per request, so a DHCP renewal does not lock it out.
function ownLanOrigin(origin) {
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  // The page and the API share one port in network mode; another service on this
  // machine is a different origin and stays out.
  if (Number(url.port || (url.protocol === 'https:' ? 443 : 80)) !== Number(PORT)) return false;
  return Object.values(networkInterfaces()).flat()
    .some((a) => a && (a.family === 'IPv4' || a.family === 4) && a.address === url.hostname);
}
// Single sign-on names the app's public address, which a browser there sends as its Origin.
const PUBLIC_ORIGIN = (() => { try { return new URL(process.env.OIDC_REDIRECT_URI).origin; } catch { return ''; } })();
// One rule for the HTTP API and the collaboration socket, which CORS does not cover.
const originAllowed = (origin) => !origin || FILE_ORIGIN.has(origin) || LOCAL_ORIGIN.test(origin)
  || (authEnabled() && (ownLanOrigin(origin) || origin === PUBLIC_ORIGIN));
app.use(cors({
  origin(origin, cb) {
    if (originAllowed(origin)) return cb(null, true);
    return cb(Object.assign(new Error('Origin not allowed'), { status: 403, expose: true }));
  },
}));

// A plug-in panel's page, for a sandboxed frame: the frame can send no sign-in and no
// Origin, so it goes before the checks below. Its address holds a key only GET
// /api/plugins gives out.
app.get('/api/plugins/panel/:key/:id', servePanel);

// With sign-in off, whatever reaches the API is trusted, so it has to come from here.
// A page elsewhere can send a plain GET with no Origin (an image, a link), and a name
// it controls can be pointed at 127.0.0.1: the browser shows both in these headers.
// The desktop app is "cross-site" with no Origin too, but in `cors` mode, which a web
// page cannot use without sending its Origin.
const LOOPBACK_BIND = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
app.use('/api', (req, res, next) => {
  if (authEnabled()) return next();
  const foreign = !req.headers.origin && /^(cross|same)-site$/.test(req.headers['sec-fetch-site'] || '')
    && req.headers['sec-fetch-mode'] !== 'cors';
  if (foreign || (LOOPBACK_BIND && !LOOPBACK_HOST.test(req.headers.host || ''))) {
    return res.status(403).json({ success: false, error: 'Origin not allowed. With sign-in off, this server answers only this computer (localhost).' });
  }
  return next();
});
// Saving one row may carry a file in a cell, so those two routes read their own, larger body,
// after sign-in (routes/data.js). Every other route keeps the limit here.
const parseJson = express.json({ limit: '10mb' });
const ROW_SAVE = /^\/api\/data\/(update|insert)\/?$/i;
app.use((req, res, next) => (req.method === 'POST' && ROW_SAVE.test(req.path) ? next() : parseJson(req, res, next)));

// Optional bearer-token auth. When API_TOKEN is set (e.g. generated by the
// Electron main process and shared with the renderer), every /api request must
// carry `Authorization: Bearer <token>`. Left unset, the API is open — relying on
// the loopback bind + localhost-only CORS above. Health check stays public.
const API_TOKEN = process.env.API_TOKEN || '';
if (API_TOKEN) {
  app.use('/api', (req, res, next) => {
    if (req.path === '/health') return next();
    const auth = req.get('authorization') || '';
    if (auth === `Bearer ${API_TOKEN}`) return next();
    return res.status(401).json({ success: false, error: 'Unauthorized' });
  });
}

// Initialize the connections database
getDb();
// On a shared server, someone who may write through a file database could put files on this
// machine, so a plug-in (code run by the server) loads there only when its owner says so.
await loadPlugins(undefined, { off: (!LOOPBACK_BIND || process.env.REQUIRE_AUTH === '1') && process.env.PLUGINS !== '1' });

// Auth routes are always public (login/register/me). Everything else is gated by
// requireAuth, which is a no-op unless REQUIRE_AUTH=1. Mutating requests are audited.
app.use('/api/auth', auditMutations, authRouter);

// A driver that can sign in as the app's own account asks whether this request came from here.
app.use('/api', (req, _res, next) => forRequest(isLocalRequest(req), next));

// API routes (session-gated when REQUIRE_AUTH=1; mutations recorded in the audit log)
app.use('/api/connections', requireAuth, auditMutations, connectionsRouter);
app.use('/api/query', requireAuth, auditMutations, queryRouter);
app.use('/api/data', requireAuth, auditMutations, dataRouter);
app.use('/api/history', requireAuth, auditMutations, historyRouter);
app.use('/api/schema', requireAuth, auditMutations, schemaRouter);
app.use('/api/schemas', requireAuth, auditMutations, schemasRouter);
app.use('/api/ai', requireAuth, auditMutations, aiRouter);
app.use('/api/admin', requireAuth, auditMutations, adminRouter);
app.use('/api/scripts', requireAuth, auditMutations, scriptsRouter);
app.use('/api/projects', requireAuth, auditMutations, projectsRouter);
app.use('/api/users', requireAuth, auditMutations, usersRouter);
app.use('/api/vfk', requireAuth, auditMutations, vfkRouter);
app.use('/api/backup', requireAuth, auditMutations, backupRouter);
// Database users/roles/GRANT. Audited like every other mutation, and every
// mutating route inside also demands ALLOW_DB_WRITES.
app.use('/api/roles', requireAuth, auditMutations, rolesRouter);
// Streaming export. Reads only, so no auditMutations — but it IS behind auth,
// because it can pull an entire table out of the database in one request.
app.use('/api/export', requireAuth, exportRouter);
// Downloading a driver jar writes to disk, so it is audited like any mutation.
app.use('/api/drivers', requireAuth, auditMutations, driversRouter);
// Version control: local script history, and git commits of those scripts.
app.use('/api/vcs', requireAuth, auditMutations, vcsRouter);
app.use('/api/jobs', requireAuth, auditMutations, jobsRouter);
// The debugger holds a transaction open, so its writes are audited too.
app.use('/api/debug', requireAuth, auditMutations, debugRouter);
// Cloud discovery is read-only: it can list managed databases, never change them.
app.use('/api/cloud', requireAuth, cloudRouter);
app.use('/api/discover', requireAuth, discoverRouter);
app.use('/api/python-runtime', requireAuth, pythonRuntimeRouter);
app.use('/api/search', requireAuth, searchRouter);
// The learning sandboxes need sign-in like everything else once REQUIRE_AUTH=1
// (requireAuth is a no-op otherwise, so the desktop app is unchanged): they run
// SQL on this server, which is not something to offer a network anonymously.
app.use('/api/learn', requireAuth, learnRouter); // read-only tutorial sandbox
app.use('/api/sandbox', requireAuth, sandboxRouter); // writable, disposable hands-on sandbox (grade-by-effect)
app.use('/api/practice', requireAuth, practiceRouter); // learner's own uploaded SQLite DB, read-only sandbox
app.use('/api/txn', requireAuth, auditMutations, txnRouter); // manual-commit editing sessions (write-mode gated)
app.use('/api/audit', requireAuth, auditRouter);
// What the plug-in folder holds. A read only: nothing adds a plug-in over the API.
app.get('/api/plugins', requireAuth, (req, res) => res.json({ success: true, ...pluginSummary() }));

// Health check. `collab` says whether the collaboration socket really attached.
let collabOn = false;
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), collab: collabOn });
});

// An unknown /api route must answer in JSON. Express's default 404 is an HTML
// page, and a client fetch that receives it fails with "Unexpected token <" —
// which says nothing about the actual mistake (a mistyped path).
app.use('/api', (req, res) => {
  res.status(404).json({
    success: false,
    error: `No such API route: ${req.method} /api${req.path === '/' ? '' : req.path}`,
  });
});

// Web mode: serve the built app from this server so several people with
// accounts can use one instance. Checked BEFORE listening, and it refuses
// rather than warns — this is the mode where a careless env var would expose a
// tool that runs arbitrary SQL and stores database credentials.
if (webModeEnabled()) {
  const check = checkWebConfig(process.env, {
    countUsers: () => {
      try { return getDb().prepare('SELECT count(*) AS n FROM users').get().n; } catch { return null; }
    },
    listUsers: () => {
      try { return getDb().prepare('SELECT username, role FROM users ORDER BY id').all(); } catch { return []; }
    },
    countAdmins: () => {
      try { return getDb().prepare("SELECT count(*) AS n FROM users WHERE role IN ('owner', 'admin')").get().n; } catch { return null; }
    },
  });
  console.log(describeWebConfig(check));
  if (!check.ok) {
    console.error('Web mode not started. Fix the items above, or unset WEB_MODE to run API-only.');
    process.exit(1);
  }
  mountWebMode(app, express);
}

// Express's own error page is HTML with a stack trace. Answer in JSON, and keep
// the detail of an unexpected failure in this log rather than the response.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(`${req.method} ${req.path} failed:`, err);
  res.status(status).json({ success: false, error: status < 500 && err.expose ? err.message : 'Internal server error' });
});

// HTTPS when a certificate is supplied; plain HTTP otherwise (webMode warns).
const TLS = !!(process.env.TLS_CERT && process.env.TLS_KEY);
const httpServer = TLS
  ? createHttpsServer({ cert: readFileSync(process.env.TLS_CERT), key: readFileSync(process.env.TLS_KEY) }, app)
  : createHttpServer(app);
httpServer.listen(PORT, HOST, () => {
  console.log(`BBF Database Workbench server running on ${TLS ? 'https' : 'http'}://${HOST}:${PORT}`);

  // Real-time collaboration rides on the same HTTP server. Off unless asked
  // for: a single-user desktop session has nobody to collaborate with, and an
  // open WebSocket that nothing uses is just a surface.
  if (process.env.COLLAB === '1') {
    import('./collabSocket.js')
      .then(({ attachCollabAsync }) => attachCollabAsync(httpServer, { originAllowed, apiToken: API_TOKEN }))
      .then((c) => {
        collabOn = c.enabled;
        console.log(c.enabled
          ? `Collaboration on ${TLS ? 'wss' : 'ws'}://${HOST}:${PORT}${c.path}`
          : `Collaboration unavailable: ${c.reason}`);
      })
      .catch((e) => console.error('Collaboration failed to start:', e.message));
  }

  // Scheduled jobs tick once a minute. Off by default: a workbench that starts
  // running SQL on a timer because someone opened it would be a surprise, and
  // the desktop app is not the right place for it. Set SCHEDULER=1 to enable.
  if (process.env.SCHEDULER === '1') {
    import('./scheduler.js').then(({ startScheduler }) => {
      startScheduler(getDb(), jobDeps);
      console.log('Scheduler started — jobs will run on their schedules.');
    }).catch((e) => console.error('Scheduler failed to start:', e.message));
  }
});

// Warm the heavy DB drivers in the background so the FIRST connection test
// doesn't pay their one-time import cost (tedious/oracledb/mongodb take
// 10-20s cold on this disk — measured; warm tests answer in ms). Missing
// optional drivers (cloud SDKs etc.) are silently skipped.
setTimeout(() => {
  for (const mod of ['tedious', 'oracledb', 'mongodb', 'pg', 'mysql2', 'better-sqlite3']) {
    import(mod).catch(() => { /* optional driver not installed — fine */ });
  }
}, 2000);
