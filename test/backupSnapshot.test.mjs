// A backup reads through one connection that sees one moment: rows changed while it is read are
// neither doubled nor missed, and a table with no key is one statement read a page at a time.
// A real server and a real SQLite file (in WAL mode, where a writer can go on meanwhile).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import Database from 'better-sqlite3';
import { freePort, startApp } from './helpers/gateServer.mjs';

const PORT = await freePort();
const dir = mkdtempSync(join(tmpdir(), 'plc-snap-'));
const target = join(dir, 'busy.db');
let srv; let id; let writer;
const post = async (path, body) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/data${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
};

before(async () => {
  writer = new Database(target);
  writer.pragma('journal_mode = WAL');
  writer.exec(`CREATE TABLE keyed (id INTEGER PRIMARY KEY); CREATE TABLE loose (n INTEGER);
    WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 2500) INSERT INTO loose SELECT x FROM c;
    INSERT INTO keyed SELECT n FROM loose;`);
  srv = await startApp({ PORT, DB_PATH: join(dir, 'app.db'), REQUIRE_AUTH: '', API_TOKEN: '', WEB_MODE: '', ALLOW_DB_WRITES: '' });
  const r = await fetch(`http://127.0.0.1:${PORT}/api/connections`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Busy', type: 'sqlite', filepath: target }) });
  id = (await r.json()).id;
});
after(async () => {
  writer?.close();
  if (srv) { const gone = new Promise((r) => srv.once('exit', r)); srv.kill(); await gone; }
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('rows changed while a backup is read are neither doubled nor missed', async () => {
  const opened = await post('/snapshot', { connectionId: id });
  assert.equal(opened.success, true, opened.error);
  const rows = (table, more) => post('/rows', { connectionId: id, table, snapshot: opened.sessionId, withCount: false, ...more });
  const first = await rows('keyed', { tieBreak: ['id'], page: 0, pageSize: 1000 });
  assert.equal(first.rows.length, 1000);
  const loose = (page) => rows('loose', { whole: true, page, pageSize: 1000 });
  const start = await loose(0);
  assert.equal(start.rows.length, 1000, 'a page, not the whole table');

  writer.exec('DELETE FROM keyed WHERE id <= 10; DELETE FROM loose WHERE n <= 10; INSERT INTO loose VALUES (9999)');

  const rest = [];
  for (const page of [1, 2]) rest.push(...(await rows('keyed', { tieBreak: ['id'], page, pageSize: 1000 })).rows);
  assert.deepEqual([...first.rows, ...rest].map((r) => r.id), Array.from({ length: 2500 }, (_, i) => i + 1));
  // Another table was read in between: going on must fail, never look like the end of the table.
  assert.equal((await loose(1)).success, false);
  const parts = [];
  for (const page of [0, 1, 2]) parts.push(...(await loose(page)).rows);
  assert.deepEqual(parts.map((r) => r.n), Array.from({ length: 2500 }, (_, i) => i + 1), 'each once, as it was when the backup began');
  assert.deepEqual((await loose(3)).rows, [], 'asked past the end');
  const some = await rows('loose', { whole: true, page: 0, pageSize: 1000, cap: 40 });
  assert.equal(some.rows.length, 40, 'no more than the backup will take');
  await loose(0);   // left half read: ending the snapshot must still work

  assert.equal((await post('/snapshot-end', { sessionId: opened.sessionId })).success, true);
  assert.equal((await rows('loose', { pageSize: 10 })).success, false, 'an ended snapshot is not quietly read around');
});
