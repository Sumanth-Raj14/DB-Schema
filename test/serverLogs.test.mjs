import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOG_SOURCES } from '../server/routes/admin.js';
import { readOnlyStatement } from '../server/writeGate.js';

// B18. Reading the server's log must work with the server in its DEFAULT
// locked-down mode — needing ALLOW_DB_WRITES=1 to read a log would be absurd,
// and would quietly push people into running the whole tool in write mode.
// That makes "does this SQL pass the read-only gate" the single assertion the
// feature actually depends on.

test('every log query passes the read-only gate', () => {
  for (const [kind, sources] of Object.entries(LOG_SOURCES)) {
    for (const src of sources) {
      const verdict = readOnlyStatement(src.sql);
      assert.equal(verdict.ok, true, `${kind}/${src.id} refused: ${verdict.reason}`);
    }
  }
});

test('every log source is a single statement', () => {
  // A second statement would be refused by the gate anyway, but failing here
  // names the source rather than surfacing as a runtime refusal.
  for (const sources of Object.values(LOG_SOURCES)) {
    for (const src of sources) {
      assert.equal(src.sql.split(';').filter((p) => p.trim()).length, 1, src.id);
    }
  }
});

test('every log source is complete and self-describing', () => {
  for (const [kind, sources] of Object.entries(LOG_SOURCES)) {
    assert.ok(sources.length > 0, `${kind} has no sources`);
    for (const src of sources) {
      for (const field of ['id', 'label', 'sql', 'needs']) {
        assert.ok(src[field], `${kind}/${src.id || '?'} is missing ${field}`);
      }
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
      assert.ok(!/\$\{|\{\{|\?\?/.test(src.sql), `${src.id} looks templated`);
    }
  }
});

test('SQL Server is absent on purpose, not by oversight', () => {
  // sp_readerrorlog is a stored procedure, and EXEC is not a read verb.
  // Relaxing the gate to reach this one view would expose every procedure on
  // the server. If someone adds mssql here, this test should make them justify it.
  assert.equal(LOG_SOURCES.mssql, undefined);
  assert.equal(readOnlyStatement('EXEC sp_readerrorlog 0').ok, false,
    'and EXEC must still be refused');
});

test('the engines that ARE supported are the ones with a SELECT-shaped log', () => {
  assert.deepEqual(Object.keys(LOG_SOURCES).sort(), ['mysql', 'postgres']);
});
