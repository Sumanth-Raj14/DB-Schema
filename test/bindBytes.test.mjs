import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBinder } from '../server/bind.js';

const fromBrowser = { type: 'Buffer', data: [1, 2] };
const bound = (kind, v) => { const b = makeBinder(kind); b.bind(v); return b.params[0]; };

test('bytes from the browser are bound as bytes, or refused where text would be stored', () => {
  for (const kind of ['sqlite', 'postgres', 'mysql', 'mssql', 'oracle', 'bigquery']) assert.deepEqual(bound(kind, fromBrowser), Buffer.from([1, 2]), kind);
  assert.throws(() => bound('clickhouse', fromBrowser), /cannot be written/);
});

test('bytes a copy has read from another database go on as before', () => {
  for (const kind of ['clickhouse', 'snowflake', 'duckdb']) assert.deepEqual(bound(kind, Buffer.from([3])), Buffer.from([3]), kind);
});
