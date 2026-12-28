/**
 * verify-export.mjs — prove the streaming export over real HTTP.
 *
 * Unit tests cover the writer and the paging wrapper. What they cannot cover is
 * the two claims that make this feature worth having:
 *
 *   1. Neither side holds the whole file. Tested by exporting more rows than
 *      fit in one page and reading the response as a stream.
 *   2. The pages come from ONE point in time. Tested by INSERTING rows while
 *      the export is mid-flight. Under READ COMMITTED — which is PostgreSQL's
 *      default and what a plain BEGIN gives you — the later pages see the new
 *      rows, every subsequent OFFSET is shifted, and rows get skipped. The file
 *      is still perfectly well-formed CSV, which is exactly why this needs a
 *      test rather than a reading of the manual.
 *
 * Boots the real Express app against a throwaway embedded PostgreSQL on 55441.
 * The user's server on 5432 is never touched.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'exp-'));
// The app stores connections in its own SQLite file; point it at the temp dir
// so the user's real workbench database is untouched.
process.env.DB_PATH = join(dir, 'app.sqlite');
process.env.ALLOW_DB_WRITES = '1';

const PG_PORT = 55441;
const API_PORT = 5788;
// server/index.js starts listening on import; PORT is how it is told where.
process.env.PORT = String(API_PORT);
process.env.HOST = '127.0.0.1';
const ROWS = 12345;          // spans three 5000-row pages, with a short last one

let pg = null;

const api = (path) => `http://127.0.0.1:${API_PORT}/api${path}`;

async function main() {
  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: PG_PORT, persistent: false,
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase('exp');

  const { executeQuery } = await import('../server/drivers.js');
  const conn = {
    type: 'postgresql', host: '127.0.0.1', port: PG_PORT,
    username: 'v', password: 'v', database: 'exp', ssl: false,
  };
  const run = (sql) => executeQuery(conn, sql, { readOnly: false });

  await run('CREATE TABLE big (id int PRIMARY KEY, note text)');
  // One row deliberately carries a comma, a quote and a newline: the values
  // that break a naive CSV writer.
  await run(`INSERT INTO big SELECT g, 'row ' || g FROM generate_series(1, ${ROWS}) g`);
  await run(`UPDATE big SET note = 'has, comma "and quote"' || chr(10) || 'and newline' WHERE id = 7`);

  // ── boot the real app ────────────────────────────────────────────────────
  const { getDb } = await import('../server/db.js');
  const { encryptSecret } = await import('../server/crypto.js');
  const db = getDb();
  const info = db.prepare(`
    INSERT INTO connections (name, type, host, port, database, username, password, ssl)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0)
  `).run('exp', 'postgresql', '127.0.0.1', PG_PORT, 'exp', 'v', encryptSecret('v'));
  const cid = info.lastInsertRowid;

  await import('../server/index.js');   // starts listening on PORT
  // Poll rather than sleep: the server is ready when it answers, not after an
  // arbitrary delay.
  for (let i = 0; i < 100; i++) {
    try {
      const h = await fetch(api('/health'));
      if (h.ok) break;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  const health = await fetch(api('/health')).then((r) => r.ok).catch(() => false);
  health ? ok(`the API is up on ${API_PORT} with connection #${cid}`) : bad('the API never came up');
  if (!health) return;

  const url = (params) => api('/export/stream?' + new URLSearchParams({
    connectionId: String(cid), ...params,
  }));

  // ── estimate ─────────────────────────────────────────────────────────────
  const est = await fetch(api('/export/estimate'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId: cid, sql: 'SELECT * FROM big' }),
  }).then((r) => r.json());
  est.rows === ROWS ? ok(`the estimate is exact (${est.rows} rows) before anything downloads`)
    : bad('estimate', JSON.stringify(est));

  // ── a full CSV export ────────────────────────────────────────────────────
  const res = await fetch(url({ sql: 'SELECT id, note FROM big ORDER BY id', format: 'csv', filename: 'orders' }));
  res.status === 200 ? ok('the export responds 200') : bad('status', String(res.status));
  /text\/csv/.test(res.headers.get('content-type') || '') ? ok('the content type is text/csv') : bad('content-type', res.headers.get('content-type'));
  (res.headers.get('content-disposition') || '').includes('filename="orders.csv"')
    ? ok('the filename is set as a download') : bad('disposition', res.headers.get('content-disposition'));
  res.headers.get('x-export-snapshot') === 'repeatable-read'
    ? ok('the response declares a repeatable-read snapshot')
    : bad('SNAPSHOT NOT ESTABLISHED', String(res.headers.get('x-export-snapshot')));
  // No Content-Length is the signature of a real stream: the server did not
  // know the size, because it never had the whole thing.
  !res.headers.get('content-length')
    ? ok('no Content-Length — the server never knew the total size, i.e. it streamed')
    : bad('NOT STREAMING', `Content-Length: ${res.headers.get('content-length')} means it was buffered`);

  const text = await res.text();
  const lines = text.trimEnd().split('\n');
  // The quoted value spans two physical lines, so the raw count is rows+header+1.
  lines[0] === 'id,note' ? ok('the header is the first line') : bad('header', lines[0]);
  const headerCount = lines.filter((l) => l === 'id,note').length;
  headerCount === 1
    ? ok('the header appears exactly ONCE, not once per page')
    : bad('HEADER REPEATED', `found ${headerCount} header lines — the writer re-emitted it per page`);

  const ids = [...text.matchAll(/^(\d+),/gm)].map((m) => Number(m[1]));
  ids.length === ROWS ? ok(`every one of the ${ROWS} rows is present (three pages)`) : bad('row count', String(ids.length));
  new Set(ids).size === ROWS ? ok('no row was duplicated across the page boundaries') : bad('duplicates', `${ROWS - new Set(ids).size} repeats`);
  ids[0] === 1 && ids[ids.length - 1] === ROWS ? ok('the order held from the first row to the last') : bad('order', `${ids[0]}..${ids[ids.length - 1]}`);
  text.includes('"has, comma ""and quote""\nand newline"')
    ? ok('a value with a comma, a quote and a newline round-tripped correctly')
    : bad('quoting', 'the awkward value was not escaped properly');

  // ── the snapshot claim, tested by writing DURING the export ──────────────
  // The response is read one chunk at a time; between chunks, 5000 rows are
  // inserted at the FRONT of the ordering. Under READ COMMITTED the later
  // pages would see them, every OFFSET after that point would be shifted by
  // 5000, and 5000 real rows would be skipped.
  const slow = await fetch(url({ sql: 'SELECT id, note FROM big ORDER BY id', format: 'csv' }));
  const reader = slow.body.getReader();
  const decoder = new TextDecoder();
  let acc = '';
  let injected = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    acc += decoder.decode(value, { stream: true });
    if (!injected && acc.length > 20000) {
      injected = true;
      // Negative ids sort FIRST, so they shift every subsequent OFFSET page.
      await run(`INSERT INTO big SELECT -g, 'injected' FROM generate_series(1, 5000) g`);
    }
  }
  injected ? ok('5000 rows were inserted while the export was mid-flight') : bad('the injection never happened — the test proves nothing');

  const midIds = [...acc.matchAll(/^(-?\d+),/gm)].map((m) => Number(m[1]));
  midIds.some((i) => i < 0)
    ? bad('SNAPSHOT LEAKED', 'rows inserted during the export appeared in it')
    : ok('none of the concurrently inserted rows leaked into the file');
  midIds.length === ROWS
    ? ok(`the export still contains exactly ${ROWS} rows despite the concurrent writes`)
    : bad('ROWS SKIPPED', `got ${midIds.length} of ${ROWS} — the offsets shifted under it`);
  new Set(midIds).size === midIds.length ? ok('and still no duplicates') : bad('duplicates after injection');

  // ── other formats, across page boundaries ────────────────────────────────
  const jsonText = await fetch(url({ sql: 'SELECT id FROM big WHERE id > 0 ORDER BY id', format: 'json' })).then((r) => r.text());
  let parsed = null;
  try { parsed = JSON.parse(jsonText); } catch (e) { bad('JSON is not valid', e.message); }
  parsed?.length === ROWS
    ? ok(`a ${ROWS}-row JSON array assembled from three pages parses as one document`)
    : bad('json rows', String(parsed?.length));

  const nd = await fetch(url({ sql: 'SELECT id FROM big WHERE id > 0 ORDER BY id', format: 'ndjson' })).then((r) => r.text());
  const ndLines = nd.trim().split('\n');
  ndLines.length === ROWS && ndLines.every((l) => { try { JSON.parse(l); return true; } catch { return false; } })
    ? ok('every NDJSON line is independently parseable') : bad('ndjson', String(ndLines.length));

  // ── failures are reported before the download starts ─────────────────────
  const bad1 = await fetch(url({ sql: 'SELECT * FROM no_such_table' }));
  bad1.status === 400 ? ok('a bad query is a 400 with JSON, not a downloaded file of error text') : bad('bad query status', String(bad1.status));
  const body = await bad1.json();
  /no_such_table/.test(String(body.error)) ? ok('and the error names the problem') : bad('error text', String(body.error));

  const bad2 = await fetch(api('/export/stream?connectionId=' + cid));
  bad2.status === 400 ? ok('a missing statement is refused') : bad('missing sql', String(bad2.status));

  const bad3 = await fetch(url({ sql: 'SELECT 1', format: 'exe' }));
  (bad3.headers.get('content-disposition') || '').includes('.csv')
    ? ok('an unknown format falls back to CSV rather than writing a file named .exe')
    : bad('format fallback', bad3.headers.get('content-disposition'));
  await bad3.text();

  // ── the transaction is not left open ─────────────────────────────────────
  // A snapshot held open blocks vacuum and pins a connection; every export
  // above must have released its own.
  const idle = await executeQuery(conn,
    `SELECT count(*)::int AS n FROM pg_stat_activity WHERE state = 'idle in transaction'`,
    { readOnly: true });
  idle.rows?.[0]?.n === 0
    ? ok('no transaction was left open by any of these exports')
    : bad('LEAKED TRANSACTION', `${idle.rows?.[0]?.n} sessions idle in transaction`);
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.stack || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nStreaming export verified: it streams, it is snapshot-consistent under concurrent writes, and it cleans up.');
    process.exit(failures ? 1 : 0);
  });
