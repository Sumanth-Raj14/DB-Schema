import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeQuery } from '../server/drivers.js';

// The file is made by the first query, which a read-only one cannot do.
process.env.ALLOW_DB_WRITES = '1';

test('a SQLite integer past 2^53 keeps every digit, and a smaller one stays a number', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plc-big-'));
  try {
    const r = await executeQuery({ type: 'sqlite', filepath: join(dir, 'a.db') }, 'SELECT 9007199254740993 AS big, -9223372036854775808 AS least, 7 AS n, 1.5 AS f, NULL AS none', { readOnly: false });
    assert.deepEqual(r.rows, [{ big: '9007199254740993', least: '-9223372036854775808', n: 7, f: 1.5, none: null }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
