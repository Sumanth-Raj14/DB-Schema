// Import modes: insert, skip, upsert, update.
//
// The engines disagree about what "on conflict" even means, and the MySQL
// difference is a semantic one rather than a syntax one — it can update a row
// the user did not intend. That is what most of this file pins down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODES, supportsUpsert, conflictTargetIsExact, checkMode,
  updatableColumns, conflictTail, buildUpdateStatements,
} from '../server/upsertSql.js';

const COLS = ['id', 'name', 'qty'];

/* ── what each engine can do ───────────────────────────────────────────── */

test('the engines that can upsert in one statement are known', () => {
  assert.equal(supportsUpsert('postgres'), true);
  assert.equal(supportsUpsert('sqlite'), true);
  assert.equal(supportsUpsert('duckdb'), true);
  assert.equal(supportsUpsert('mysql'), true);
  assert.equal(supportsUpsert('mssql'), true);
  // This one needs MERGE, which is a different statement shape and is not built.
  assert.equal(supportsUpsert('oracle'), false);
});

test('MySQL cannot target specific conflict columns', () => {
  // ON DUPLICATE KEY UPDATE fires on ANY unique index. Treating it as equivalent
  // to ON CONFLICT (id) means a row clashing on a unique email gets overwritten
  // when the user asked to match on id.
  assert.equal(conflictTargetIsExact('postgres'), true);
  assert.equal(conflictTargetIsExact('sqlite'), true);
  assert.equal(conflictTargetIsExact('mysql'), false);
});

test('the MySQL difference is warned about, not glossed over', () => {
  const r = checkMode('mysql', { mode: 'upsert', keyColumns: ['id'], columns: COLS });
  assert.equal(r.ok, true);
  assert.match(r.warning, /ANY unique index/);
  assert.equal(checkMode('postgres', { mode: 'upsert', keyColumns: ['id'], columns: COLS }).warning, '');
});

test('an engine that needs MERGE says so instead of inserting duplicates', () => {
  const r = checkMode('oracle', { mode: 'upsert', keyColumns: ['id'], columns: COLS });
  assert.equal(r.ok, false);
  assert.match(r.error, /MERGE statement/);
  // "update" is plain UPDATE, so it works there.
  assert.equal(checkMode('oracle', { mode: 'update', keyColumns: ['id'], columns: COLS }).ok, true);
});

/* ── checking the request before anything runs ─────────────────────────── */

test('plain insert needs no key', () => {
  assert.equal(checkMode('postgres', { mode: 'insert' }).ok, true);
});

test('every other mode needs a key', () => {
  for (const mode of ['skip', 'upsert', 'update']) {
    const r = checkMode('postgres', { mode, keyColumns: [], columns: COLS });
    assert.equal(r.ok, false, mode);
    assert.match(r.error, /at least one key column/);
  }
});

test('a key that is not being imported is refused up front', () => {
  // The value simply is not in the file, so the match can never happen. Without
  // this the statement is built and the database reports something unrelated.
  const r = checkMode('postgres', { mode: 'upsert', keyColumns: ['id', 'tenant'], columns: COLS });
  assert.equal(r.ok, false);
  assert.match(r.error, /key column tenant must be among/);
  // Plural when more than one is missing, so the sentence reads correctly.
  const two = checkMode('postgres', { mode: 'upsert', keyColumns: ['tenant', 'region'], columns: COLS });
  assert.match(two.error, /key columns tenant, region must be among/);
});

test('the key match is case-insensitive, like SQL', () => {
  assert.equal(checkMode('postgres', { mode: 'upsert', keyColumns: ['ID'], columns: COLS }).ok, true);
});

test('an unknown mode is refused', () => {
  assert.equal(checkMode('postgres', { mode: 'replace' }).ok, false);
  assert.deepEqual(MODES, ['insert', 'skip', 'upsert', 'update']);
});

/* ── the conflict clause ───────────────────────────────────────────────── */

test('plain insert appends nothing', () => {
  assert.equal(conflictTail('postgres', { mode: 'insert', keyColumns: ['id'], columns: COLS }), '');
});

test('Postgres upsert names the conflict columns and sets the rest', () => {
  assert.equal(
    conflictTail('postgres', { mode: 'upsert', keyColumns: ['id'], columns: COLS }),
    ' ON CONFLICT ("id") DO UPDATE SET "name" = EXCLUDED."name", "qty" = EXCLUDED."qty"',
  );
});

test('the key is never in the SET list', () => {
  // Assigning the conflict target to itself is pointless, and on some engines
  // updating the key you matched on is an error.
  const tail = conflictTail('postgres', { mode: 'upsert', keyColumns: ['id'], columns: COLS });
  assert.ok(!/SET[^]*"id" =/.test(tail));
});

test('a composite key is supported', () => {
  assert.equal(
    conflictTail('postgres', { mode: 'upsert', keyColumns: ['a', 'b'], columns: ['a', 'b', 'v'] }),
    ' ON CONFLICT ("a", "b") DO UPDATE SET "v" = EXCLUDED."v"',
  );
});

test('skip becomes DO NOTHING', () => {
  assert.equal(conflictTail('sqlite', { mode: 'skip', keyColumns: ['id'], columns: COLS }),
    ' ON CONFLICT ("id") DO NOTHING');
});

test('an upsert with nothing but keys degrades to DO NOTHING', () => {
  // There is no column left to set, and `DO UPDATE SET` with an empty list is a
  // syntax error.
  assert.equal(conflictTail('postgres', { mode: 'upsert', keyColumns: ['id'], columns: ['id'] }),
    ' ON CONFLICT ("id") DO NOTHING');
});

test('MySQL uses its own clause with VALUES()', () => {
  assert.equal(
    conflictTail('mysql', { mode: 'upsert', keyColumns: ['id'], columns: COLS }),
    ' ON DUPLICATE KEY UPDATE `name` = VALUES(`name`), `qty` = VALUES(`qty`)',
  );
});

test('MySQL skip is a self-assignment, not INSERT IGNORE', () => {
  // INSERT IGNORE also swallows unrelated errors — a truncated value or a bad
  // date becomes a silently mangled row instead of a reported failure.
  assert.equal(conflictTail('mysql', { mode: 'skip', keyColumns: ['id'], columns: COLS }),
    ' ON DUPLICATE KEY UPDATE `id` = `id`');
});

test('identifiers in the clause are quoted per engine and cannot escape', () => {
  assert.match(conflictTail('postgres', { mode: 'upsert', keyColumns: ['a"b'], columns: ['a"b', 'v'] }),
    /ON CONFLICT \("a""b"\)/);
  assert.match(conflictTail('mysql', { mode: 'upsert', keyColumns: ['a`b'], columns: ['a`b', 'v'] }),
    /VALUES\(`v`\)/);
});

/* ── update mode ───────────────────────────────────────────────────────── */

test('update produces one keyed statement per row', () => {
  const st = buildUpdateStatements('postgres', {
    from: '"public"."t"', columns: COLS, keyColumns: ['id'],
    rows: [[1, 'Ada', 5], [2, 'Grace', 9]],
  });
  assert.equal(st.length, 2);
  assert.equal(st[0].sql, 'UPDATE "public"."t" SET "name" = $1, "qty" = $2 WHERE "id" = $3');
  assert.deepEqual(st[0].params, ['Ada', 5, 1]);
  assert.deepEqual(st[1].params, ['Grace', 9, 2]);
});

test('the placeholder style follows the engine', () => {
  const mysql = buildUpdateStatements('mysql', {
    from: '`t`', columns: COLS, keyColumns: ['id'], rows: [[1, 'Ada', 5]],
  });
  assert.equal(mysql[0].sql, 'UPDATE `t` SET `name` = ?, `qty` = ? WHERE `id` = ?');
  const mssql = buildUpdateStatements('mssql', {
    from: '[t]', columns: COLS, keyColumns: ['id'], rows: [[1, 'Ada', 5]],
  });
  assert.equal(mssql[0].sql, 'UPDATE [t] SET [name] = @p0, [qty] = @p1 WHERE [id] = @p2');
});

test('rows given as objects work as well as arrays', () => {
  const st = buildUpdateStatements('postgres', {
    from: '"t"', columns: COLS, keyColumns: ['id'], rows: [{ id: 7, name: 'Ada', qty: 1 }],
  });
  assert.deepEqual(st[0].params, ['Ada', 1, 7]);
});

test('a composite key builds an ANDed WHERE', () => {
  const st = buildUpdateStatements('postgres', {
    from: '"t"', columns: ['a', 'b', 'v'], keyColumns: ['a', 'b'], rows: [[1, 2, 'x']],
  });
  assert.equal(st[0].sql, 'UPDATE "t" SET "v" = $1 WHERE "a" = $2 AND "b" = $3');
});

test('a NULL key is refused rather than updating nothing silently', () => {
  // `WHERE id = NULL` matches no row on every engine, so the row would vanish
  // from the import with no explanation.
  assert.throws(() => buildUpdateStatements('postgres', {
    from: '"t"', columns: COLS, keyColumns: ['id'], rows: [[null, 'Ada', 5]],
  }), /no value for the key column "id"/);
});

test('nullEmpty turns a blank into NULL in the SET list', () => {
  const st = buildUpdateStatements('postgres', {
    from: '"t"', columns: COLS, keyColumns: ['id'], rows: [[1, '', 5]], nullEmpty: true,
  });
  assert.deepEqual(st[0].params, [null, 5, 1]);
});

test('an update with nothing to set is refused', () => {
  assert.throws(() => buildUpdateStatements('postgres', {
    from: '"t"', columns: ['id'], keyColumns: ['id'], rows: [[1]],
  }), /nothing to update/);
});

test('updatableColumns excludes the keys, case-insensitively', () => {
  assert.deepEqual(updatableColumns(COLS, ['ID']), ['name', 'qty']);
  assert.deepEqual(updatableColumns(COLS, []), COLS);
  assert.deepEqual(updatableColumns([], ['id']), []);
});
