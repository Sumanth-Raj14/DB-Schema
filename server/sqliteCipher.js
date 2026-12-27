/**
 * sqliteCipher.js — open, encrypt, re-key and decrypt SQLCipher databases.
 *
 * Plain SQLite files keep using better-sqlite3 exactly as before. The build
 * that understands encryption is loaded only for a file that needs it. It is set
 * to the SQLCipher 4 format, so files open in SQLCipher and vice versa.
 */
import { closeSync, copyFileSync, existsSync, openSync, readSync, renameSync, rmSync, statSync } from 'node:fs';

const PLAIN_HEADER = 'SQLite format 3\0';
let plain; let cipher;
const loadPlain = async () => (plain ??= (await import('better-sqlite3')).default);
const loadCipher = async () => (cipher ??= (await import('better-sqlite3-multiple-ciphers')).default);

/** 'missing' (or empty), 'plain', or 'other': encrypted, or not a database. */
export function sqliteFileKind(file) {
  if (!existsSync(file) || !statSync(file).isFile() || statSync(file).size === 0) return 'missing';
  const head = Buffer.alloc(16);
  const fd = openSync(file, 'r');
  try { readSync(fd, head, 0, 16, 0); } finally { closeSync(fd); }
  return head.toString('latin1') === PLAIN_HEADER ? 'plain' : 'other';
}

const quoted = (key) => `'${String(key).replaceAll("'", "''")}'`;

function unlock(db, key) {
  db.pragma("cipher='sqlcipher'");
  db.pragma('legacy=4');
  if (key) db.pragma(`key=${quoted(key)}`);
}

/**
 * Open a SQLite file, with `key` when it is encrypted. A plain file ignores the
 * key, so one left on a connection from earlier does no harm.
 */
export async function openSqlite(file, key = '', options = {}) {
  const kind = sqliteFileKind(file);
  if (kind === 'plain' || (kind === 'missing' && !key)) return new (await loadPlain())(file, options);
  if (!key) throw new Error('This file is not a database, or it is encrypted. If it is encrypted, add its encryption key to the connection.');
  const db = new (await loadCipher())(file, options);
  try {
    unlock(db, key);
    db.prepare('SELECT count(*) FROM sqlite_master').get();   // a wrong key only shows on the first read
    return db;
  } catch (e) {
    db.close();
    throw e.code === 'SQLITE_NOTADB'
      ? new Error('The encryption key is wrong, or this file is not a database.')
      : e;
  }
}

/**
 * Encrypt (no old key), change the key, or decrypt (no new key).
 *
 * Everything happens on a copy, which is opened again and checked before it
 * takes the original's place, so a failure at any point leaves the file as it
 * was. Like VACUUM, encrypting renumbers rows that have no INTEGER PRIMARY KEY.
 */
export async function changeSqliteKey(file, oldKey, newKey) {
  const kind = sqliteFileKind(file);
  if (kind === 'missing') throw new Error('The database file does not exist or is empty.');
  if (kind === 'plain') oldKey = '';
  if (!oldKey && !newKey) throw new Error('This database is not encrypted.');
  const Database = await loadCipher();
  const copy = `${file}.rekey-${process.pid}-${Date.now()}`;
  const src = await openSqlite(file, oldKey, { timeout: 3000, fileMustExist: true });
  let wal = false;
  try {
    let stamp;
    try {
      // Leaving WAL folds the log into the file. It needs the file to itself,
      // so it also refuses while anything else has the database open.
      wal = src.pragma('journal_mode', { simple: true }) === 'wal';
      if (wal && src.pragma('journal_mode=DELETE', { simple: true }) !== 'delete') throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' });
      src.exec('BEGIN IMMEDIATE');
      stamp = statSync(file).mtimeMs;
      copyFileSync(file, copy);
      src.exec('ROLLBACK');
    } finally { src.close(); }

    const work = new Database(copy);
    try {
      unlock(work, oldKey);
      if (!oldKey && work.pragma('page_size', { simple: true }) !== 4096) {   // what SQLCipher 4 reads
        work.pragma('page_size=4096');
        work.exec('VACUUM');
      }
      work.pragma(`rekey=${newKey ? quoted(newKey) : "''"}`);
    } finally { work.close(); }

    const check = await openSqlite(copy, newKey);
    try {
      const said = check.pragma('integrity_check', { simple: true });
      if (said !== 'ok') throw new Error(`The converted copy did not pass its integrity check (${said}). Your database was not changed.`);
      if (wal) check.pragma('journal_mode=WAL');
    } finally { check.close(); }
    if (sqliteFileKind(copy) !== (newKey ? 'other' : 'plain')) throw new Error('The converted copy is not in the expected format. Your database was not changed.');
    // ponytail: a write landing between this check and the rename would be lost;
    // closing that gap needs an exclusive handle Windows will not rename under.
    if (statSync(file).mtimeMs !== stamp) throw new Error('The database changed while it was being converted, so nothing was replaced. Try again.');
    renameSync(copy, file);
  } catch (e) {
    if (['SQLITE_BUSY', 'SQLITE_LOCKED', 'EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
      throw new Error('Something else has this database open. Close it and try again. Your database was not changed.');
    }
    throw e;
  } finally {
    for (const f of [copy, `${copy}-wal`, `${copy}-shm`, `${copy}-journal`]) rmSync(f, { force: true });
  }
}
