/**
 * dumpStore.js — SQL dumps kept on the server, beside its own database file.
 *
 * Without this a dump is a download somebody has to file and find again. Here
 * each one is listed with its connection, database, date and size, so it can be
 * filtered and restored later, from any machine that uses this server.
 *
 * The text is gzipped on disk (SQL shrinks about tenfold) and named by id only:
 * no part of a file name ever comes from a request.
 */
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { getDb } from './db.js';

const zip = promisify(gzip);
const unzip = promisify(gunzip);
export const MAX_DUMP_BYTES = 256 * 1024 * 1024;

const dir = () => join(dirname(getDb().name), 'dumps');
const fileOf = (id) => join(dir(), `${Number(id)}.sql.gz`);

export function ensureDumpTable(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS dumps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    connection_id INTEGER, connection_name TEXT NOT NULL, engine TEXT DEFAULT '',
    database TEXT DEFAULT '', name TEXT NOT NULL, bytes INTEGER NOT NULL,
    incomplete TEXT DEFAULT '', created_by TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now'))
  )`);
}

export async function saveDump({ conn, database = '', name = '', sql, incomplete = '', user = '' }) {
  const bytes = Buffer.byteLength(sql);
  if (!sql.trim()) throw Object.assign(new Error('The dump is empty.'), { status: 400 });
  if (bytes > MAX_DUMP_BYTES) throw Object.assign(new Error(`The dump is larger than ${MAX_DUMP_BYTES / 1048576} MB.`), { status: 413 });
  const db = getDb();
  const packed = await zip(sql);
  await mkdir(dir(), { recursive: true });
  // The file is complete under a temporary name before any row points at it, so
  // a full disk cannot leave a listed dump that will not restore.
  const tmp = join(dir(), `.${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
  let id = null;
  try {
    await writeFile(tmp, packed);
    id = db.prepare(`INSERT INTO dumps (connection_id, connection_name, engine, database, name, bytes, incomplete, created_by)
      VALUES (?,?,?,?,?,?,?,?)`).run(conn.id, conn.name, conn.type || '', String(database), String(name || `${database || conn.name} dump`).slice(0, 200), bytes, String(incomplete).slice(0, 2000), user).lastInsertRowid;
    await rename(tmp, fileOf(id));
  } catch (e) {
    if (id != null) db.prepare('DELETE FROM dumps WHERE id=?').run(id);
    await rm(tmp, { force: true });
    throw e;
  }
  return getDump(id);
}

export const getDump = (id) => getDb().prepare('SELECT * FROM dumps WHERE id=?').get(Number(id));

/** Newest first; `q` matches the dump, connection, database or engine name. */
export function listDumps({ connectionId, q = '' } = {}) {
  const like = `%${String(q).trim().replace(/[\\%_]/g, '\\$&')}%`;
  const where = [`(name LIKE @like ESCAPE '\\' OR connection_name LIKE @like ESCAPE '\\' OR database LIKE @like ESCAPE '\\' OR engine LIKE @like ESCAPE '\\')`];
  if (connectionId) where.push('connection_id = @connectionId');
  return getDb().prepare(`SELECT * FROM dumps WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 500`)
    .all({ like, ...(connectionId ? { connectionId: Number(connectionId) } : {}) });
}

export async function readDump(id) {
  if (!getDump(id)) return null;
  return (await unzip(await readFile(fileOf(id)), { maxOutputLength: MAX_DUMP_BYTES })).toString('utf8');
}

export async function deleteDump(id) {
  if (!getDump(id)) return false;
  await rm(fileOf(id), { force: true });
  getDb().prepare('DELETE FROM dumps WHERE id=?').run(Number(id));
  return true;
}
