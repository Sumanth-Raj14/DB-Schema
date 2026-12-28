import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VALUE_OPS, NULL_OPS, BULK_SCOPES,
  usableFilters, scopeRows, checkFilteredScope, scopeCount, describeBulkScope,
} from '../src/utils/bulkScope.js';
import { buildWhere, makeBinder, transferPaging, quoteIdent, qualifiedTable } from '../server/routes/data.js';
import { readOnlyStatement } from '../server/writeGate.js';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The grid's rows: two with a key, one without (a NULL in the primary key).
const ROWS = [{ id: 1, name: 'a' }, { id: 2, name: 'b' }, { id: null, name: 'c' }];
const editable = (r) => r.id != null;
const selectedIds = new Set([1]);
const isSelected = (r) => selectedIds.has(r.id);

// ── The refusal this module exists for ───────────────────────────────────────

test('filtered scope with NO filters is refused, not silently applied', () => {
  for (const empty of [undefined, null, [], 'id=1', {}]) {
    const got = checkFilteredScope(empty, 500);
    assert.equal(got.ok, false, `${JSON.stringify(empty)} must be refused`);
    assert.match(got.reason, /every row/i);
  }
});

test('filtered scope is refused when every filter would be DROPPED by the WHERE builder', () => {
  // The trap: the array is not empty, so `filters.length` says "safe", but
  // server/routes/data.js buildWhere skips a filter with no `col` and any
  // operator outside the whitelist. Three dropped filters build no WHERE at
  // all, and the UPDATE would hit every row in the table.
  const looksFull = [
    { col: '', op: '=', value: 1 },                // no column
    { col: 'name', op: 'REGEXP', value: 'x' },     // not whitelisted
    { col: 'name', op: 'BETWEEN', value: 'x' },    // not whitelisted
  ];
  assert.equal(usableFilters(looksFull).length, 0);
  assert.equal(checkFilteredScope(looksFull, 9).ok, false);
});

test('a single usable filter is enough, and NULL checks count even with no value', () => {
  assert.equal(checkFilteredScope([{ col: 'name', op: 'LIKE', value: '%a%' }], 7).ok, true);
  assert.equal(checkFilteredScope([{ col: 'name', op: 'is null' }], 7).ok, true);
  // One usable filter rescues a list that is otherwise all junk.
  const mixed = [{ col: 'x', op: 'REGEXP', value: 1 }, { col: 'id', op: '>', value: 10 }];
  assert.deepEqual(usableFilters(mixed), [{ col: 'id', op: '>', value: 10 }]);
});

test('a filter with no explicit op defaults to = and is usable', () => {
  assert.equal(usableFilters([{ col: 'id', value: 3 }]).length, 1);
});

test('the op whitelist matches the one the server builds SQL from', () => {
  // These two Sets are imported by server/routes/data.js buildWhere. If the
  // server stopped accepting an op, the count a user confirms here would be
  // larger than the rows the UPDATE touches.
  assert.ok(VALUE_OPS.has('LIKE') && VALUE_OPS.has('!='));
  assert.ok(NULL_OPS.has('IS NULL') && NULL_OPS.has('IS NOT NULL'));
  assert.equal(VALUE_OPS.has('REGEXP'), false);
  assert.equal(VALUE_OPS.has(';DROP'), false);
});

// ── Which rows each scope touches ────────────────────────────────────────────

test('selected scope takes only ticked rows that have a usable key', () => {
  assert.deepEqual(scopeRows('selected', ROWS, { editable, isSelected }), [ROWS[0]]);
});

test('loaded scope ignores the selection but still skips keyless rows', () => {
  // The keyless row is the point: it cannot be addressed by an UPDATE … WHERE
  // pk = ?, so counting it would promise an update that silently never runs.
  assert.deepEqual(scopeRows('loaded', ROWS, { editable, isSelected }), [ROWS[0], ROWS[1]]);
});

test('filtered scope returns NO loaded rows — the server does that update', () => {
  // Returning the loaded page here would update one page of a million-row table
  // and let the caller report that it had updated everything that matched.
  assert.deepEqual(scopeRows('filtered', ROWS, { editable, isSelected }), []);
});

test('scopeRows survives a missing row buffer', () => {
  assert.deepEqual(scopeRows('loaded', undefined, { editable, isSelected }), []);
});

// ── The number the user is asked to approve ──────────────────────────────────

test('filtered count comes from the server COUNT, and is null when unknown', () => {
  assert.equal(scopeCount('filtered', { rowCount: 3, total: 4200 }), 4200);
  // The grid stops asking for a COUNT once it is appending scroll chunks. An
  // unknown count must stay unknown rather than fall back to the loaded rows,
  // which would show "3" before an update that changes 4200.
  assert.equal(scopeCount('filtered', { rowCount: 3, total: null }), null);
  assert.equal(scopeCount('selected', { rowCount: 3, total: null }), 3);
});

test('a filtered scope matching zero rows is refused as pointless, not run', () => {
  const got = checkFilteredScope([{ col: 'id', op: '=', value: 999 }], 0);
  assert.equal(got.ok, false);
  assert.equal(got.count, 0);
});

// ── The server's half of the same refusal (B28) ──────────────────────────────
// The UI check above is advisory. This is the gate: POST /data/update with
// scope:'filtered' refuses unless buildWhere produced a clause.

test('buildWhere returns NO clause for filters the UI would also call unusable', () => {
  const junk = [
    { col: '', op: '=', value: 1 },
    { col: 'name', op: 'REGEXP', value: 'x' },
    null,
  ];
  const { params, bind } = makeBinder('postgres');
  assert.equal(buildWhere('postgres', bind, junk), '');
  assert.deepEqual(params, []);          // nothing bound, so nothing to match on
  assert.equal(usableFilters(junk).length, 0); // the two agree, which is the point
});

test('buildWhere binds every value and never interpolates one', () => {
  const { params, bind } = makeBinder('postgres');
  const where = buildWhere('postgres', bind, [
    { col: 'name', op: 'LIKE', value: "%'; DROP TABLE t; --" },
    { col: 'deleted_at', op: 'IS NULL' },
  ]);
  assert.equal(where, ' WHERE CAST("name" AS text) LIKE $1 AND "deleted_at" IS NULL');
  assert.deepEqual(params, ["%'; DROP TABLE t; --"]);
  assert.equal(where.includes('DROP'), false);
});

test('buildWhere quotes a column name that tries to break out', () => {
  const { bind } = makeBinder('postgres');
  const where = buildWhere('postgres', bind, [{ col: 'a" OR "1"="1', op: '=', value: 1 }]);
  assert.equal(where, ' WHERE "a"" OR ""1""=""1" = $1');
});

// The statement POST /data/update builds for scope:'filtered', run against a
// throwaway SQLite file. A shape that is merely plausible is not enough here —
// an UPDATE that loses its WHERE rewrites a table, so it is executed and the
// untouched rows are counted.
test('the filtered UPDATE touches ONLY the matching rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bulkscope-'));
  const db = new Database(join(dir, 't.db'));
  try {
    db.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT, note TEXT)');
    db.exec("INSERT INTO orders VALUES (1,'open','a'),(2,'open','b'),(3,'closed','c')");

    // Built exactly as the route builds it: SET bound first, then WHERE.
    const kind = 'sqlite';
    const { params, bind } = makeBinder(kind);
    const setClause = `${quoteIdent(kind, 'status')} = ${bind('archived')}`;
    const where = buildWhere(kind, bind, [{ col: 'status', op: '=', value: 'closed' }]);
    assert.notEqual(where, '');
    const sql = `UPDATE ${qualifiedTable(kind, null, 'orders')} SET ${setClause}${where}`;

    const info = db.prepare(sql).run(...params);
    assert.equal(info.changes, 1);
    assert.deepEqual(
      db.prepare('SELECT id, status FROM orders ORDER BY id').all(),
      [{ id: 1, status: 'open' }, { id: 2, status: 'open' }, { id: 3, status: 'archived' }],
    );
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the filtered UPDATE is a write, so the read-only server refuses it', () => {
  // If this ever passed readOnlyStatement, the whole ALLOW_DB_WRITES promise
  // would be a comment. The route's own 403 is the first gate; this is the
  // driver-level one behind it.
  const check = readOnlyStatement('UPDATE "orders" SET "status" = ? WHERE "status" = ?');
  assert.equal(check.ok, false);
});

// ── Paged transfer (B6) ──────────────────────────────────────────────────────

test('no primary key means NO paging — one capped read, not overlapping pages', () => {
  // Paging by a non-unique order duplicates and skips rows between pages. A
  // short-but-correct copy beats a complete-but-corrupt one, so with no PK the
  // transfer stays on the old single capped read.
  const p = transferPaging(0, []);
  assert.equal(p.paged, false);
  assert.equal(p.ceiling, 100000);
  assert.equal(p.pageSize, p.ceiling); // one read covers the whole allowance
  assert.equal(p.ourCeiling, true);    // so capped:true if it comes back full
});

test('a primary key raises the ceiling and slices the read into pages', () => {
  const p = transferPaging(0, ['id']);
  assert.equal(p.paged, true);
  assert.equal(p.ceiling, 5000000);
  assert.ok(p.pageSize < p.ceiling, 'a paged read must take more than one page');
});

test("the caller's own limit is never reported as our cap", () => {
  // requested 50 of a 1000-row table: 50 rows back is what they asked for, not
  // a ceiling we imposed, so `capped` must stay false.
  assert.equal(transferPaging(50, []).ourCeiling, false);
  assert.equal(transferPaging(50, ['id']).ourCeiling, false);
  // Asking for more than the hard ceiling IS capped by us.
  assert.equal(transferPaging(9000000, ['id']).ourCeiling, true);
  assert.equal(transferPaging(9000000, ['id']).ceiling, 5000000);
});

test('a small explicit limit never pages beyond itself', () => {
  const p = transferPaging(10, ['id']);
  assert.equal(p.ceiling, 10);
  assert.equal(p.pageSize, 10); // not TRANSFER_PAGE: never read past the limit
});

test('every scope has a sentence naming the count and the table', () => {
  for (const s of BULK_SCOPES) {
    const msg = describeBulkScope(s.id, { count: 1234, table: 'orders', column: 'status' });
    assert.match(msg, /1,234/);
    assert.match(msg, /orders/);
    assert.match(msg, /status/);
  }
  assert.match(describeBulkScope('filtered', { count: null, table: 'orders' }), /unknown number/i);
  assert.match(describeBulkScope('filtered', { count: 2, table: 'orders' }), /cannot be undone/i);
});
