import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOG_SOURCES } from '../server/routes/admin.js';
import { readOnlyStatement } from '../server/writeGate.js';
import { newestRows } from '../server/drivers/mssql.js';

// B18. Reading the server's log must work with the server in its DEFAULT
// locked-down mode — needing ALLOW_DB_WRITES=1 to read a log would be absurd,
// and would quietly push people into running the whole tool in write mode.
// That makes "does this SQL pass the read-only gate" the single assertion the
// feature actually depends on.

test('every log query passes the read-only gate', () => {
  for (const [kind, sources] of Object.entries(LOG_SOURCES)) {
    for (const src of sources.filter((x) => x.sql)) {
      const verdict = readOnlyStatement(src.sql);
      assert.equal(verdict.ok, true, `${kind}/${src.id} refused: ${verdict.reason}`);
    }
  }
});

test('every log source is a single statement', () => {
  // A second statement would be refused by the gate anyway, but failing here
  // names the source rather than surfacing as a runtime refusal.
  for (const sources of Object.values(LOG_SOURCES)) {
    for (const src of sources.filter((x) => x.sql)) {
      assert.equal(src.sql.split(';').filter((p) => p.trim()).length, 1, src.id);
    }
  }
});

test('every log source is complete and self-describing', () => {
  for (const [kind, sources] of Object.entries(LOG_SOURCES)) {
    assert.ok(sources.length > 0, `${kind} has no sources`);
    for (const src of sources) {
      for (const field of ['id', 'label', 'needs']) {
        assert.ok(src[field], `${kind}/${src.id || '?'} is missing ${field}`);
      }
      assert.ok(src.sql || src.read, `${kind}/${src.id} has nothing to read it with`);
      // `needs` is the whole point of the failure path: a permission error is
      // the NORMAL outcome here, so the user must be told what to grant.
      assert.ok(src.needs.length > 10, `${kind}/${src.id} needs a usable explanation`);
    }
    const ids = sources.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length, `${kind} has duplicate source ids`);
  }
});

test('nothing from a request is interpolated into the SQL', () => {
  // The route selects a hard-coded spec by id. If a template placeholder ever
  // appears here, someone has started building the SQL from input.
  for (const sources of Object.values(LOG_SOURCES)) {
    for (const src of sources) {
      assert.ok(!/\$\{|\{\{|\?\?/.test(src.sql ?? ''), `${src.id} looks templated`);
    }
  }
});

test('SQL Server’s log does not open the gate for EXEC', () => {
  // Its log is only in a stored procedure. The one statement that reads it is
  // inside a driver function, so no route has SQL that needs the gate opened.
  assert.deepEqual(LOG_SOURCES.mssql.map((x) => [x.id, x.sql, typeof x.read]), [['errorlog', undefined, 'function']]);
  assert.equal(readOnlyStatement('EXEC sp_readerrorlog 0', { kind: 'mssql' }).ok, false);
  assert.deepEqual(Object.keys(LOG_SOURCES).sort(), ['mssql', 'mysql', 'postgres']);
});

test('the newest lines of a long log, newest first', async () => {
  const pages = [{ rows: [1, 2, 3], fields: ['n'], done: false }, { rows: [4, 5], fields: ['n'], done: true }];
  assert.deepEqual(await newestRows(async () => pages.shift(), 4), { rows: [5, 4, 3, 2], fields: ['n'] });
});
