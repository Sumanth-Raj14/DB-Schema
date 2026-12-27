// Database users, roles and GRANT/REVOKE.
//
// A role name is an IDENTIFIER, so it cannot be a bind parameter — there is no
// engine anywhere where `GRANT SELECT ON t TO $1` parses. That makes the
// quoting the security boundary, and that is what most of this file tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  quoteIdent, quoteLiteral, privilegesFor, listRolesSql, listGrantsSql,
  createRoleSql, dropRoleSql, setPasswordSql, grantSql, splitMysqlName, supportsRoles,
} from '../server/dbRoles.js';

/* ── quoting ───────────────────────────────────────────────────────────── */

test('each engine gets its own quoting character', () => {
  assert.equal(quoteIdent('postgres', 'app'), '"app"');
  assert.equal(quoteIdent('oracle', 'app'), '"app"');
  assert.equal(quoteIdent('mysql', 'app'), '`app`');
  assert.equal(quoteIdent('mssql', 'app'), '[app]');
});

test('the closing character is doubled, not stripped', () => {
  // Stripping would silently rename the role; doubling keeps the name exact
  // AND keeps the quote from ending the identifier early.
  assert.equal(quoteIdent('postgres', 'a"b'), '"a""b"');
  assert.equal(quoteIdent('mysql', 'a`b'), '`a``b`');
  assert.equal(quoteIdent('mssql', 'a]b'), '[a]]b]');
});

test('an identifier cannot escape its quotes', () => {
  // The attack: a name chosen so the quote closes and a second statement runs.
  const evil = 'x"; DROP TABLE users; --';
  const sql = grantSql('postgres', { privileges: ['SELECT'], object: 't', role: evil });
  assert.equal(sql, 'GRANT SELECT ON "t" TO "x""; DROP TABLE users; --"');
  // The whole payload sits inside ONE identifier: no unbalanced quote is left,
  // and blanking every well-formed identifier leaves no statement behind it.
  assert.equal((sql.match(/"/g) || []).length % 2, 0);
  const blanked = sql.replace(/"[^"]*(?:""[^"]*)*"/g, 'ID');
  assert.equal(blanked, 'GRANT SELECT ON ID TO ID');
});

test('a MySQL backtick payload cannot escape either', () => {
  const sql = grantSql('mysql', { privileges: ['SELECT'], object: '`t`; DROP DATABASE d; -- ', role: 'r' });
  assert.equal(sql, "GRANT SELECT ON ```t``; DROP DATABASE d; -- ` TO 'r'@'%'");
});

test('an empty name is refused rather than producing ""', () => {
  assert.throws(() => quoteIdent('postgres', ''), /empty name/);
  assert.throws(() => quoteIdent('postgres', '   '), /empty name/);
  assert.throws(() => quoteIdent('postgres', null), /empty name/);
});

test('a null byte is refused', () => {
  // Some client libraries truncate the statement at a NUL, so everything after
  // it would silently not run — including a WHERE clause.
  assert.throws(() => quoteIdent('postgres', 'a\0b'), /null byte/);
  assert.throws(() => quoteLiteral('p\0w'), /null byte/);
});

test('a literal doubles the single quote', () => {
  assert.equal(quoteLiteral("O'Brien"), "'O''Brien'");
  assert.equal(quoteLiteral("' OR 1=1 --"), "''' OR 1=1 --'");
});

test('a password full of quotes survives intact', () => {
  const pw = "a'b''c\"d`e";
  const sql = createRoleSql('postgres', { name: 'r', password: pw });
  // Extract what was actually emitted and un-double it: it must equal the input.
  const emitted = /PASSWORD '((?:[^']|'')*)'/.exec(sql)[1].replace(/''/g, "'");
  assert.equal(emitted, pw);
});

/* ── privileges are a fixed list, not free text ────────────────────────── */

test('an unknown privilege is refused', () => {
  // A privilege is a keyword, so it cannot be quoted — a fixed list is the only
  // defence. This is the one interpolation point that is not an identifier.
  assert.throws(() => grantSql('postgres', { privileges: ['SELECT; DROP TABLE t'], object: 't', role: 'r' }),
    /is not a privilege/);
  assert.throws(() => grantSql('postgres', { privileges: ['ALL PRIVILEGES'], object: 't', role: 'r' }),
    /is not a privilege/);
});

test('privileges are accepted case-insensitively and normalised', () => {
  assert.match(grantSql('postgres', { privileges: ['select', ' insert '], object: 't', role: 'r' }),
    /^GRANT SELECT, INSERT ON /);
});

test('no privileges at all is refused', () => {
  assert.throws(() => grantSql('postgres', { privileges: [], object: 't', role: 'r' }), /at least one/);
  assert.throws(() => grantSql('postgres', { privileges: null, object: 't', role: 'r' }), /at least one/);
});

test('the privilege list is engine-specific', () => {
  assert.ok(privilegesFor('postgres', 'table').includes('TRUNCATE'));
  assert.ok(!privilegesFor('mysql', 'table').includes('TRUNCATE'), 'MySQL has no TRUNCATE privilege');
  assert.ok(privilegesFor('mssql', 'table').includes('CONTROL'));
  // Offering a privilege the engine rejects produces a confusing server error,
  // so a scope with no privileges reports none rather than the standard set.
  assert.deepEqual(privilegesFor('mssql', 'schema'), []);
});

test('a privilege valid for a table is refused at database scope', () => {
  assert.throws(() => grantSql('postgres', { privileges: ['SELECT'], scope: 'database', object: 'd', role: 'r' }),
    /is not a privilege/);
  assert.equal(grantSql('postgres', { privileges: ['CONNECT'], scope: 'database', object: 'd', role: 'r' }),
    'GRANT CONNECT ON DATABASE "d" TO "r"');
});

/* ── statements ────────────────────────────────────────────────────────── */

test('GRANT and REVOKE differ in the preposition, not just the verb', () => {
  const base = { privileges: ['SELECT'], schema: 'public', object: 'orders', role: 'reader' };
  assert.equal(grantSql('postgres', base), 'GRANT SELECT ON "public"."orders" TO "reader"');
  assert.equal(grantSql('postgres', { ...base, action: 'REVOKE' }),
    'REVOKE SELECT ON "public"."orders" FROM "reader"');
});

test('WITH GRANT OPTION applies to GRANT only', () => {
  const base = { privileges: ['SELECT'], object: 't', role: 'r', withGrantOption: true };
  assert.match(grantSql('postgres', base), /WITH GRANT OPTION$/);
  // "REVOKE ... FROM r WITH GRANT OPTION" is not valid syntax.
  assert.ok(!grantSql('postgres', { ...base, action: 'REVOKE' }).includes('WITH GRANT OPTION'));
});

test('a table grant without a schema is unqualified', () => {
  assert.equal(grantSql('postgres', { privileges: ['SELECT'], object: 't', role: 'r' }),
    'GRANT SELECT ON "t" TO "r"');
});

test('a missing table is refused', () => {
  assert.throws(() => grantSql('postgres', { privileges: ['SELECT'], role: 'r' }), /table is required/);
});

test('MySQL grants at database scope use db.* rather than DATABASE db', () => {
  // `GRANT ... ON DATABASE d` is a syntax error in MySQL.
  assert.equal(grantSql('mysql', { privileges: ['SELECT'], scope: 'database', schema: 'shop', role: 'r@%' }),
    "GRANT SELECT ON `shop`.* TO 'r'@'%'");
});

test('a MySQL account is quoted as two literals, not one identifier', () => {
  assert.equal(splitMysqlName('app@10.0.0.1').host, '10.0.0.1');
  assert.equal(splitMysqlName('app').host, '%', 'no host means any host');
  // An @ inside the username is legal; the LAST @ separates the host.
  assert.deepEqual(splitMysqlName('a@b@host'), { user: 'a@b', host: 'host' });
  assert.equal(splitMysqlName('app@').host, '%');
  assert.equal(createRoleSql('mysql', { name: "o'brien@localhost", password: 'p' }),
    "CREATE USER 'o''brien'@'localhost' IDENTIFIED BY 'p'");
});

test('CREATE ROLE spells login the engine way', () => {
  assert.equal(createRoleSql('postgres', { name: 'r', password: 'p' }), `CREATE ROLE "r" LOGIN PASSWORD 'p'`);
  assert.match(createRoleSql('postgres', { name: 'g', canLogin: false }), /CREATE ROLE "g" NOLOGIN$/);
  assert.match(createRoleSql('mssql', { name: 'r' }), /WITHOUT LOGIN$/);
});

test('Oracle refuses a passwordless user because Oracle does', () => {
  assert.throws(() => createRoleSql('oracle', { name: 'r' }), /requires a password/);
});

test('DROP is engine-specific', () => {
  assert.equal(dropRoleSql('postgres', 'r'), 'DROP ROLE "r"');
  assert.equal(dropRoleSql('mysql', 'r@%'), "DROP USER 'r'@'%'");
  assert.equal(dropRoleSql('oracle', 'r'), 'DROP USER "r" CASCADE');
});

test('setting a password requires one', () => {
  assert.throws(() => setPasswordSql('postgres', 'r', ''), /password is required/);
  assert.equal(setPasswordSql('postgres', 'r', 'p'), `ALTER ROLE "r" PASSWORD 'p'`);
  assert.equal(setPasswordSql('mysql', 'r@h', 'p'), "ALTER USER 'r'@'h' IDENTIFIED BY 'p'");
});

test('an engine with no role system throws rather than emitting nonsense', () => {
  assert.equal(supportsRoles('sqlite'), false);
  assert.equal(supportsRoles('mongodb'), false);
  assert.equal(supportsRoles('postgres'), true);
  assert.throws(() => createRoleSql('sqlite', { name: 'r' }), /no role system/);
  assert.equal(listRolesSql('sqlite'), null);
});

/* ── listing ───────────────────────────────────────────────────────────── */

test("the role list excludes the engine's own internal roles", () => {
  // Without this, pg_read_all_data and friends fill the panel and the real
  // accounts are lost among them.
  assert.match(listRolesSql('postgres'), /rolname NOT LIKE 'pg\\_%'/);
  assert.match(listRolesSql('mssql'), /NOT LIKE 'db_%'/);
});

test('every listing query names a `name` column so one renderer works', () => {
  for (const kind of ['postgres', 'mysql', 'mssql', 'oracle']) {
    assert.match(listRolesSql(kind), /AS name\b|SELECT name\b/, kind);
  }
});

test('a grant filter for one role is quoted as a literal', () => {
  // grantee is compared as a VALUE here, so it is a literal, not an identifier.
  assert.match(listGrantsSql('postgres', "o'brien"), /grantee = 'o''brien'/);
  assert.ok(!listGrantsSql('postgres').includes('grantee ='), 'no filter when no role given');
});
