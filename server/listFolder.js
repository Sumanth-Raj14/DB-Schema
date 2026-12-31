/**
 * listFolder.js — the folders and files of this computer, for picking a database file.
 *
 * A browser does not give a page a file's full path, so the server lists them, and only
 * for the person at this computer: nobody else learns what is on the machine.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { isLocalRequest } from './cliConsole.js';

const LIMIT = 1000; // ponytail: a longer folder is cut off; the path box still takes any file

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

export function listFolder(at) {
  // The path box holds a file, half a path or nothing: start at the nearest folder to it.
  const asked = at ? path.resolve(at) : '';
  const dir = [asked, asked && path.dirname(asked)].find((p) => p && isDir(p)) || homedir();
  const entries = readdirSync(dir, { withFileTypes: true }).map((e) => {
    const full = path.join(dir, e.name);
    return { name: e.name, path: full, folder: e.isSymbolicLink() ? isDir(full) : e.isDirectory() };
  }).sort((a, b) => b.folder - a.folder || a.name.localeCompare(b.name));
  const parent = path.dirname(dir);
  const drives = process.platform === 'win32' ? [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`).filter((d) => existsSync(d)) : [];
  return { dir, parent: parent === dir ? null : parent, drives, entries: entries.slice(0, LIMIT), more: entries.length > LIMIT };
}

export function browseFiles(req, res) {
  if (!isLocalRequest(req)) return res.status(403).json({ success: false, code: 'NOT_LOCAL', error: 'Folders are listed only when the app runs on your own computer.' });
  try {
    return res.json({ success: true, ...listFolder(String(req.query.at || '')) });
  } catch (err) {
    return res.status(400).json({ success: false, error: `That folder cannot be read (${err.code || err.message}).` });
  }
}
