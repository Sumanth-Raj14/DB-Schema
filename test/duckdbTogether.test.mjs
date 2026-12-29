import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { execDuckdb } from '../server/drivers/duckdb.js';

test('queries that overlap on one DuckDB file all get their rows', async () => {
  // The library lets go of a file when its memory is cleaned up, so clean up often.
  setFlagsFromString('--expose-gc');
  const gc = runInNewContext('gc'), cleaning = setInterval(gc, 1);
  const dir = mkdtempSync(join(tmpdir(), 'duck-'));
  try {
    const conn = { type: 'duckdb', filepath: join(dir, 'a.duckdb') };
    assert.ok((await execDuckdb(conn, 'CREATE TABLE t AS SELECT * FROM range(2000) AS r(n)', false)).success);
    const wrong = [];
    // Each worker asks again as soon as it has an answer, so one query closes while another opens.
    await Promise.all(Array.from({ length: 6 }, async (_, w) => {
      for (let i = 0; i < 60; i++) {
        const r = await execDuckdb(conn, `SELECT count(*) AS c FROM t WHERE n % ${w + 2} = 0`, true);
        if (!r.success) wrong.push(r.error);
        if ((i + w) % 3 === 0) await new Promise((ok) => { setTimeout(ok, w); });
      }
    }));
    assert.deepEqual(wrong.slice(0, 2), []);
    // Nobody is using it now, so the file is free again: Windows refuses to rename one that is open.
    renameSync(conn.filepath, join(dir, 'b.duckdb'));
    assert.ok(existsSync(join(dir, 'b.duckdb')));
  } finally { clearInterval(cleaning); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
