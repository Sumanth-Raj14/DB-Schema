// Helpers for the write-switch tests: start a real server with or without
// ALLOW_DB_WRITES, and snapshot a SQLite file to prove it did not change.
import { spawn } from 'node:child_process';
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

export async function startServer({ port, appDb, writes }) {
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_PATH: appDb };
  delete env.ALLOW_DB_WRITES;
  delete env.REQUIRE_AUTH;
  if (writes) env.ALLOW_DB_WRITES = '1';
  const proc = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}/api`;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* not up yet */ }
    await sleep(100);
  }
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
