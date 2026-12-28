// Helpers for tests that need a real server: start one on a port of its own,
// with or without ALLOW_DB_WRITES, and snapshot a SQLite file to prove it did
// not change.
import { spawn } from 'node:child_process';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function makeUserDb(file) {
  const db = new Database(file);
  db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO t VALUES (1, 'a'), (2, 'b'), (3, 'c');");
  db.close();
}

/** Every table's definition and rows, as one comparable string. */
export function snapshot(file) {
  const db = new Database(file, { readonly: true });
  try {
    const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    return JSON.stringify(tables.map((t) => ({ ...t, rows: db.prepare(`SELECT * FROM "${t.name}" ORDER BY 1`).all() })));
  } finally { db.close(); }
}

const listen = (port) => new Promise((resolve) => {
  const s = net.createServer();
  s.once('error', () => resolve(null));
  s.listen(port, '127.0.0.1', () => resolve(s));
});

/**
 * A port for a server under test that no other test run on this PC gets. With
 * fixed ports, two overlapping runs talk to each other's server, or to one that
 * was just stopped. So the test process keeps the port 10000 below this one open
 * until it ends, and a run that cannot open that one picks another.
 * (PORT=0 would not do: the server compares web origins with the port it is told.)
 */
export async function freePort() {
  for (let i = 0; i < 200; i++) {
    const lock = await listen(10000 + Math.floor(Math.random() * 10000));
    if (!lock) continue;
    const port = lock.address().port + 10000;
    const probe = await listen(port);
    if (probe) {
      await new Promise((r) => probe.close(r));
      lock.unref();
      return port;
    }
    lock.close();
  }
  throw new Error('no free port between 20000 and 29999');
}

/** Run server/index.js and return its process once it answers. `env` names PORT and DB_PATH. */
export async function startApp(env) {
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, HOST: '127.0.0.1', ...env } });
  // About a second on an idle PC; the limit is for one that is running other suites too.
  for (let i = 0; i < 300 && proc.exitCode === null; i++) {
    try { if ((await fetch(`http://127.0.0.1:${env.PORT}/api/health`)).ok) return proc; } catch { /* not up yet */ }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`the server on port ${env.PORT} did not start${proc.exitCode === null ? '' : `: it stopped with code ${proc.exitCode}`}`);
}

export async function startServer({ port, appDb, writes }) {
  port ??= await freePort();
  const proc = await startApp({ PORT: port, DB_PATH: appDb, ALLOW_DB_WRITES: writes ? '1' : undefined, REQUIRE_AUTH: undefined });
  const base = `http://127.0.0.1:${port}/api`;
  const call = async (method, path, body) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON (an export body) */ }
    return { status: r.status, json, text };
  };
  const addSqlite = async (name, file) => {
    await call('POST', '/connections', { name, type: 'sqlite', filepath: file });
    const list = await call('GET', '/connections');
    return list.json.connections.find((c) => c.name === name).id;
  };
  return { proc, call, addSqlite, stop: () => proc.kill() };
}
