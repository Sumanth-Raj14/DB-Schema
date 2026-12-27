import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SQL_FUNCTIONS, dialectOf, functionsFor, groupFunctions, snippetFor,
} from '../src/utils/sqlFunctions.js';

// The point of a function browser is answering "what is THIS engine's version
// of that?" — so the thing worth testing is that it never offers a function the
// connected engine does not have.

test('every entry is complete', () => {
  for (const f of SQL_FUNCTIONS) {
    for (const field of ['name', 'returns', 'summary', 'group']) {
      assert.ok(f[field], `${f.name} is missing ${field}`);
    }
    assert.ok(Array.isArray(f.dialects) && f.dialects.length, `${f.name} lists no dialect`);
    assert.match(f.name, /^[A-Z_]+$/, `${f.name} should be upper case`);
  }
});

test('every dialect named is one we can map a connection to', () => {
  const known = new Set(['postgresql', 'mysql', 'sqlite', 'mssql', 'oracle']);
  for (const f of SQL_FUNCTIONS) {
    for (const d of f.dialects) assert.ok(known.has(d), `${f.name} names unknown dialect "${d}"`);
  }
});

test('connection kinds map to a dialect', () => {
  assert.equal(dialectOf('postgres'), 'postgresql');
  assert.equal(dialectOf('mysql'), 'mysql');
  assert.equal(dialectOf('mariadb'), 'mysql', 'MariaDB is MySQL for this purpose');
  assert.equal(dialectOf('mssql'), 'mssql');
  assert.equal(dialectOf('sqlite'), 'sqlite');
  assert.equal(dialectOf('oracle'), 'oracle');
});

test('an unknown engine shows everything rather than nothing', () => {
  // An empty panel reads as "this feature is broken"; a Postgres function
  // against an unrecognised engine reads as a reference.
  assert.equal(dialectOf('cassandra'), null);
  assert.equal(functionsFor(null).length, SQL_FUNCTIONS.length);
});

test('the dialect filter is the whole point — no foreign functions', () => {
  const pg = functionsFor('postgresql').map((f) => f.name);
  const my = functionsFor('mysql').map((f) => f.name);
  const ss = functionsFor('mssql').map((f) => f.name);

  assert.ok(pg.includes('STRING_AGG'));
  assert.ok(!pg.includes('GROUP_CONCAT'), 'GROUP_CONCAT is not Postgres');
  assert.ok(my.includes('GROUP_CONCAT'));
  assert.ok(!my.includes('STRING_AGG'), 'STRING_AGG is not MySQL');
  assert.ok(ss.includes('LEN') && !ss.includes('LENGTH'), 'SQL Server has LEN, not LENGTH');
  assert.ok(!ss.includes('NOW'), 'SQL Server has GETDATE');
  assert.ok(functionsFor('oracle').includes !== undefined);
  assert.ok(functionsFor('oracle').map((f) => f.name).includes('NVL'));
});

test('the portable ones are offered on every dialect', () => {
  for (const d of ['postgresql', 'mysql', 'sqlite', 'mssql', 'oracle']) {
    const names = functionsFor(d).map((f) => f.name);
    for (const must of ['COUNT', 'COALESCE', 'CAST', 'CASE', 'ROUND']) {
      assert.ok(names.includes(must), `${must} should be available on ${d}`);
    }
  }
});

test('every dialect gets a usable number of functions', () => {
  for (const d of ['postgresql', 'mysql', 'sqlite', 'mssql', 'oracle']) {
    assert.ok(functionsFor(d).length >= 25, `${d} only has ${functionsFor(d).length}`);
  }
});

test('search matches name, summary and group', () => {
  assert.ok(functionsFor('postgresql', 'string_agg').some((f) => f.name === 'STRING_AGG'));
  assert.ok(functionsFor('postgresql', 'STRING_AGG').some((f) => f.name === 'STRING_AGG'), 'case-insensitive');
  assert.ok(functionsFor('postgresql', 'not null').some((f) => f.name === 'COALESCE'), 'matches the summary');
  assert.ok(functionsFor('postgresql', 'window').every((f) => f.group === 'Window'), 'matches the group');
  assert.deepEqual(functionsFor('postgresql', 'zzzznope'), []);
});

test('an empty search is not a filter', () => {
  assert.equal(functionsFor('mysql', '').length, functionsFor('mysql').length);
  assert.equal(functionsFor('mysql', '   ').length, functionsFor('mysql').length);
});

test('grouping keeps every function and the order groups first appear', () => {
  const list = functionsFor('postgresql');
  const grouped = groupFunctions(list);
  assert.equal(grouped.reduce((n, g) => n + g.items.length, 0), list.length);
  assert.equal(grouped[0].group, 'Aggregate');
  assert.equal(new Set(grouped.map((g) => g.group)).size, grouped.length, 'no group appears twice');
});

test('the inserted snippet is something you can actually run', () => {
  assert.equal(snippetFor({ name: 'COUNT', args: '(expr | *)' }), 'COUNT(expr | *)');
  assert.equal(snippetFor({ name: 'CURRENT_TIMESTAMP', args: '' }), 'CURRENT_TIMESTAMP');
  assert.equal(snippetFor({ name: 'CASE', args: 'WHEN cond THEN a ELSE b END' }), 'CASE WHEN cond THEN a ELSE b END');
  assert.equal(snippetFor(null), '');
});
