// A backup must contain every row, not just the first page of them.
//
// The dump asked the server for ONE page of `maxRows` (5000). The server clamps
// pageSize to 1000, so it got 1000 rows — and the truncation check compared
// that 1000 against 5000, read as "not truncated", and wrote a short backup
// with no warning. Restoring it lost every row past the first thousand.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readAllRows, SERVER_PAGE_CAP } from '../src/utils/sqlDumpExport.js';

const calls = [];
let tableRows = [];
let failFromPage = null;

/** Stands in for the server, INCLUDING its page-size clamp. */
const server = async ({ page, pageSize }) => {
  calls.push({ page, pageSize });
  if (failFromPage !== null && page >= failFromPage) return { success: false, error: 'connection lost' };
  const size = Math.min(SERVER_PAGE_CAP, Math.max(1, pageSize));
  return { success: true, rows: tableRows.slice(page * size, page * size + size) };
};
const rowsOf = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
const args = { database: 'shop', schema: 'public', table: 't' };

beforeEach(() => { calls.length = 0; failFromPage = null; });

test('a table larger than the server page cap is read in full', async () => {
  tableRows = rowsOf(2500);
  const r = await readAllRows(server, args, 5000);
  assert.equal(r.rows.length, 2500, 'every row must reach the backup');
  assert.equal(r.capped, false);
  // 1000 + 1000 + 500: the short third page ends it, so there is no fourth call.
  assert.deepEqual(calls.map((c) => c.page), [0, 1, 2]);
  assert.ok(calls.every((c) => c.pageSize <= SERVER_PAGE_CAP), 'never asks for more than the server allows');
});

test('the rows are the real rows, in order — not the same page repeated', async () => {
  tableRows = rowsOf(2500);
  const r = await readAllRows(server, args, 5000);
  assert.equal(r.rows[0].id, 1);
  assert.equal(r.rows[1000].id, 1001, 'the second page really is the next page');
  assert.equal(r.rows[2499].id, 2500);
  assert.equal(new Set(r.rows.map((x) => x.id)).size, 2500, 'no duplicates');
});

test('an exactly-cap-sized table is not cut short', async () => {
  tableRows = rowsOf(SERVER_PAGE_CAP);
  const r = await readAllRows(server, args, 5000);
  assert.equal(r.rows.length, SERVER_PAGE_CAP);
  assert.deepEqual(calls.map((c) => c.page), [0, 1], 'a full page needs one more look to know it ended');
});

test('a small table still takes a single request', async () => {
  tableRows = rowsOf(12);
  const r = await readAllRows(server, args, 5000);
  assert.equal(r.rows.length, 12);
  assert.equal(calls.length, 1);
});

test('an empty table takes one request and reports nothing', async () => {
  tableRows = [];
  const r = await readAllRows(server, args, 5000);
  assert.deepEqual(r, { rows: [], capped: false, error: null });
  assert.equal(calls.length, 1);
});

test('the row cap is honoured and REPORTED, so a capped backup cannot look complete', async () => {
  tableRows = rowsOf(4000);
  const r = await readAllRows(server, args, 2000);
  assert.equal(r.rows.length, 2000, 'stops at the cap');
  assert.equal(r.capped, true, 'and says it stopped');
  assert.ok(calls.length <= 2, 'does not keep paging past the cap');
});

test('a cap below the server page size is respected exactly', async () => {
  tableRows = rowsOf(900);
  const r = await readAllRows(server, args, 10);
  assert.equal(r.rows.length, 10);
  assert.equal(r.capped, true);
});

test('rows read before a failure are kept, and the failure is still reported', async () => {
  tableRows = rowsOf(2500);
  failFromPage = 1;                       // first page lands, then the link drops
  const r = await readAllRows(server, args, 5000);
  assert.equal(r.rows.length, 1000, 'the rows that did arrive are not thrown away');
  assert.match(r.error, /connection lost/);
});

test('a failure on the very first page reports the error and no rows', async () => {
  tableRows = rowsOf(2500);
  failFromPage = 0;
  const r = await readAllRows(server, args, 5000);
  assert.equal(r.rows.length, 0);
  assert.match(r.error, /connection lost/);
});
