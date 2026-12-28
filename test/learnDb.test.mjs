// The practice database is not in the repository (data/ holds user files), so
// the server has to make it. Without that every read lesson failed on a clone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ensureLearnDb } from '../scripts/seed-learn-db.mjs';

test('the practice database is created when it is missing, folder included, and kept when it is there', () => {
  const dir = mkdtempSync(join(tmpdir(), 'learn-'));
  try {
    const file = join(dir, 'data', 'learn.db');
    assert.equal(ensureLearnDb(file), file);
    const db = new Database(file, { readonly: true, fileMustExist: true });
    assert.ok(db.prepare('SELECT COUNT(*) n FROM orders').get().n > 0);
    db.close();
    assert.equal(existsSync(`${file}-wal`), false);

    const other = join(dir, 'mine.db');
    writeFileSync(other, 'left alone');
    ensureLearnDb(other);
    assert.equal(readFileSync(other, 'utf8'), 'left alone');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
