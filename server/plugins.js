/**
 * plugins.js — database engines and panels that others have written.
 *
 * They come from ONE folder on this machine and from nowhere else: nothing here
 * installs, uploads or fetches one, and the app can only read what was loaded.
 * An engine plug-in is code in this process, with everything the server may do.
 * See docs/PLUGINS.md.
 */
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { addPluginDriver } from './drivers.js';

const PLUGINS_DIR = resolve(process.env.PLUGINS_DIR
  || join(process.env.APP_DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), 'data'), 'plugins'));

const state = { folder: PLUGINS_DIR, engines: [], panels: [], errors: [] };
const pages = new Map();        // panel id → its HTML, read once
const panelKey = randomUUID();  // part of every panel's address
const codeFrom = [];            // where loaded engine code lives, to know its stray errors

const messageOf = (err) => String(err?.message ?? err);
const report = (plugin, err) => {
  if (state.errors.length < 100) state.errors.push({ plugin, error: messageOf(err) });   // a timer can throw forever
  console.error(`Plug-in "${plugin}": ${messageOf(err)}`);
};

/* ── What an engine plug-in is asked ─────────────────────────────────────── */

// The parts of a saved connection that say where to go. The rest of the row is the app's.
const given = (c) => ({ host: c.host, port: c.port, database: c.database, username: c.username, password: c.password, filepath: c.filepath });
const failed = (err) => ({ success: false, error: messageOf(err) });

/** A plug-in's table as the rest of the app reads one. */
function toTable(t) {
  const columns = (t.columns || []).map((c, i) => ({
    name: String(c.name), type: String(c.type ?? ''), rawType: String(c.type ?? ''),
    nullable: c.nullable !== false, default: null,
    isPk: !!c.primaryKey, isFk: false, isAutoIncrement: false, ordinal: i + 1,
  }));
  return {
    name: String(t.name), schema: String(t.schema || 'main'), type: t.type === 'view' ? 'VIEW' : 'TABLE',
    definition: null, rowCount: null, columns,
    primaryKey: columns.filter((c) => c.isPk).map((c) => c.name),
    foreignKeys: [], indices: [], uniques: [], checks: [],
  };
}

// ponytail: no time limit on a plug-in's calls, so one that never answers holds its
// request. Add one here if a real plug-in needs it.
const driverFor = (plugin) => ({
  async test(conn) {
    try { await plugin.test(given(conn)); return { success: true }; } catch (err) { return failed(err); }
  },
  // drivers.js has already applied the read-only gate; `readOnly` is passed for the plug-in's own session.
  async exec(conn, sql, readOnly, params) {
    try {
      const r = await plugin.query(given(conn), sql, { readOnly, params });
      if (!Array.isArray(r?.rows)) throw new Error('The plug-in returned no list of rows.');
      return { success: true, rows: r.rows, fields: r.fields ?? Object.keys(r.rows[0] ?? {}), rowCount: r.rowCount ?? r.rows.length };
    } catch (err) { return failed(err); }
  },
  async introspect(conn) {
    try {
      const tables = (await plugin.tables(given(conn))).map(toTable);
      const schemas = [...new Set(tables.map((t) => t.schema))];
      return {
        success: true, engine: conn.type, tables, routines: [],
        schemas: schemas.length ? schemas : ['main'], defaultSchema: schemas[0] ?? 'main',
        database: conn.database || String(conn.filepath || '').split(/[/\\]/).pop(),
      };
    } catch (err) { return failed(err); }
  },
});

/* ── Loading ─────────────────────────────────────────────────────────────── */

/** An import that never settles must not keep the server from starting. */
async function within(ms, promise) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Loading took more than ${ms} ms.`)), ms); });
  try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
}

async function loadOne(dir, timeoutMs) {
  const manifest = JSON.parse(readFileSync(join(dir, 'plugin.json'), 'utf8'));
  const { id, label, kind } = manifest;
  if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(id ?? '')) throw new Error('plugin.json: "id" must be lower-case letters, digits and hyphens.');
  if (typeof label !== 'string' || !label.trim()) throw new Error('plugin.json: "label" is missing.');
  if ([...state.engines, ...state.panels].some((p) => p.id === id)) throw new Error(`Another plug-in already has the id "${id}".`);
  const file = (name) => {
    const path = resolve(dir, String(name));
    if (!path.startsWith(dir + sep)) throw new Error(`plugin.json: "${name}" is outside the plug-in's own folder.`);
    return path;
  };

  if (kind === 'panel') {
    pages.set(id, readFileSync(file(manifest.page ?? 'index.html'), 'utf8'));
    state.panels.push({ id, label });
    return;
  }
  if (kind !== 'engine') throw new Error('plugin.json: "kind" must be "engine" or "panel".');
  const module = await within(timeoutMs, import(pathToFileURL(file(manifest.main ?? 'index.mjs')).href));
  const plugin = module.default ?? module;
  const missing = ['test', 'tables', 'query'].filter((name) => typeof plugin[name] !== 'function');
  if (missing.length) throw new Error(`The engine does not export ${missing.join('(), ')}().`);
  const engine = { type: `plugin:${id}`, label, port: Number(manifest.port) || 0, fileBased: !!manifest.fileBased };
  addPluginDriver(engine, driverFor(plugin));
  state.engines.push({ id, ...engine });
  const real = realpathSync(dir);
  codeFrom.push(real + sep, `${pathToFileURL(real).href}/`);
}

/**
 * Node ends the process for an error nobody catches. One thrown by a plug-in's
 * own timer or forgotten promise is reported instead; any other still ends it.
 */
function keepServerUp() {
  process.on('uncaughtException', (err) => {
    if (codeFrom.some((mark) => String(err?.stack).includes(mark))) return report('(running)', err);
    console.error(err);
    process.exit(1);
  });
}

/** Load every sub-folder of the plug-in folder. One that fails is reported and skipped. */
export async function loadPlugins(folder = PLUGINS_DIR, { timeoutMs = 10_000, off = false } = {}) {
  state.folder = resolve(folder);
  let names = [];
  try {
    names = readdirSync(state.folder, { withFileTypes: true })
      .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && !d.name.startsWith('.'))
      .map((d) => d.name).sort();
  } catch (err) {
    if (err.code !== 'ENOENT') report('(folder)', err);   // no folder is the normal case
  }
  if (off) {
    if (names.length) report('(folder)', 'Nothing loaded: on a shared server, start it with PLUGINS=1 to switch plug-ins on.');
    return pluginSummary();
  }
  const guarded = codeFrom.length > 0;
  for (const name of names) {
    try { await loadOne(join(state.folder, name), timeoutMs); } catch (err) { report(name, err); }
  }
  if (!guarded && codeFrom.length) keepServerUp();
  return pluginSummary();
}

/* ── What the app is told ────────────────────────────────────────────────── */

export function pluginSummary() {
  return { ...state, panels: state.panels.map((p) => ({ ...p, path: `plugins/panel/${panelKey}/${p.id}` })) };
}

// An opaque origin even if opened outside the app's frame, so it reaches no stored
// sign-in; and no network at all.
export const PANEL_POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

export function servePanel(req, res) {
  const html = req.params.key === panelKey ? pages.get(req.params.id) : undefined;
  if (html === undefined) return res.status(404).json({ success: false, error: 'No such panel.' });
  res.set({
    'Content-Security-Policy': PANEL_POLICY,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  });
  return res.type('html').send(html);
}
