// Create/alter/drop for views, routines, triggers and sequences.
//
// The interesting content is not "does it emit CREATE" — it is that the engines
// genuinely disagree about whether an object can be replaced in place at all,
// and emitting the wrong form is a syntax error rather than a subtle bug.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  quote, qualify, replaceMode, supportedTypes, dropSql, replaceSql,
  rewriteCreate, wrapView, createSequenceSql, alterSequenceSql, sourceSql,
  ddlKind, objectsFromSchema, pickSource,
} from '../src/utils/objectDdl.js';

/* ── what each engine can actually do ──────────────────────────────────── */

test('replaceMode reflects the real engine capability, not a wish', () => {
  // These four lines are the whole reason this module exists.
  assert.equal(replaceMode('postgres', 'view'), 'replace');   // CREATE OR REPLACE VIEW
  assert.equal(replaceMode('mssql', 'view'), 'alter');        // CREATE OR ALTER VIEW
  assert.equal(replaceMode('sqlite', 'view'), 'recreate');    // neither exists
  assert.equal(replaceMode('mysql', 'procedure'), 'recreate'); // MySQL has never had it
});

test('an engine without an object type says so instead of guessing', () => {
  assert.equal(replaceMode('mysql', 'sequence'), false, 'MySQL has no sequences');
  assert.equal(replaceMode('sqlite', 'procedure'), false, 'SQLite has no stored procedures');
  assert.equal(replaceMode('sqlite', 'sequence'), false);
  assert.equal(replaceMode('redis', 'view'), false);
});

test('supportedTypes lists only what the engine has', () => {
  assert.deepEqual(supportedTypes('sqlite'), ['view', 'trigger']);
  assert.deepEqual(supportedTypes('mysql'), ['view', 'function', 'procedure', 'trigger']);
  assert.deepEqual(supportedTypes('postgres'), ['view', 'function', 'procedure', 'trigger', 'sequence']);
  assert.deepEqual(supportedTypes('cassandra'), []);
});

test('a Postgres trigger is recreated, not replaced', () => {
  // CREATE OR REPLACE TRIGGER only arrived in Postgres 14. Recreating works on
  // every version, so it is the safe default rather than a version guess.
  assert.equal(replaceMode('postgres', 'trigger'), 'recreate');
  assert.equal(replaceMode('oracle', 'trigger'), 'replace', 'Oracle has always had it');
});

test('asking for an object the engine lacks throws', () => {
  assert.throws(() => replaceSql('mysql', { type: 'sequence', name: 's', definition: 'x' }), /no sequence/);
  assert.throws(() => dropSql('sqlite', { type: 'procedure', name: 'p' }), /no procedure/);
  assert.throws(() => createSequenceSql('mysql', { name: 's' }), /no sequences/);
});

/* ── the replace path ──────────────────────────────────────────────────── */

test('an in-place replace produces exactly one statement and is not destructive', () => {
  const r = replaceSql('postgres', {
    type: 'view', schema: 'public', name: 'v', definition: 'CREATE VIEW public.v AS SELECT 1',
  });
  assert.equal(r.statements.length, 1);
  assert.equal(r.destructive, false);
  assert.equal(r.warning, '');
  assert.match(r.statements[0], /^CREATE OR REPLACE VIEW/);
});

test('SQL Server gets OR ALTER, never OR REPLACE', () => {
  // `CREATE OR REPLACE` is a syntax error on SQL Server.
  const r = replaceSql('mssql', { type: 'procedure', name: 'p', definition: 'CREATE PROCEDURE p AS SELECT 1' });
  assert.match(r.statements[0], /^CREATE OR ALTER PROCEDURE/);
  assert.ok(!r.statements[0].includes('OR REPLACE'));
});

test('the recreate path drops first and says what that costs', () => {
  const r = replaceSql('mysql', {
    type: 'procedure', schema: 'shop', name: 'p',
    definition: 'CREATE PROCEDURE shop.p() BEGIN SELECT 1; END',
  });
  assert.equal(r.statements.length, 2);
  assert.match(r.statements[0], /^DROP PROCEDURE IF EXISTS `shop`\.`p`$/);
  assert.match(r.statements[1], /^CREATE PROCEDURE/);
  assert.equal(r.destructive, true);
  // Losing the grants is the consequence people do not expect, so it is stated.
  assert.match(r.warning, /privileges granted on it are lost/);
});

test('the recreate DROP uses IF EXISTS so a first-time create still works', () => {
  // Without IF EXISTS the DROP fails on a brand-new object and the CREATE never
  // runs — the feature would only work the second time.
  assert.match(dropSql('postgres', { type: 'view', name: 'v' }), /DROP VIEW IF EXISTS/);
  assert.match(dropSql('mysql', { type: 'trigger', name: 't' }), /DROP TRIGGER IF EXISTS/);
  // Oracle has no IF EXISTS at all, so it must not be emitted there.
  assert.ok(!dropSql('oracle', { type: 'view', name: 'v' }).includes('IF EXISTS'));
});

test('a Postgres trigger drops with ON <table>, not a qualified name', () => {
  // Found by running it: a trigger name in Postgres is scoped to its table, not
  // to the schema, so `DROP TRIGGER "public"."t"` is a syntax error. Every other
  // engine here takes the qualified form.
  assert.equal(dropSql('postgres', { type: 'trigger', schema: 'public', name: 't_mark', table: 't' }),
    'DROP TRIGGER IF EXISTS "t_mark" ON "public"."t"');
  assert.throws(() => dropSql('postgres', { type: 'trigger', name: 't_mark' }), /needs the table/);
  // MySQL scopes a trigger to the schema and takes no ON clause.
  assert.equal(dropSql('mysql', { type: 'trigger', schema: 'd', name: 't' }), 'DROP TRIGGER IF EXISTS `d`.`t`');
});

test('the recreate plan for a Postgres trigger carries the table through', () => {
  const r = replaceSql('postgres', {
    type: 'trigger', schema: 'public', name: 't_mark', table: 't',
    definition: 'CREATE TRIGGER t_mark BEFORE INSERT ON public.t FOR EACH ROW EXECUTE FUNCTION mark()',
  });
  assert.match(r.statements[0], /ON "public"\."t"$/);
  assert.match(r.statements[1], /^CREATE TRIGGER/);
});

test('CASCADE is only emitted where it is valid', () => {
  assert.match(dropSql('postgres', { type: 'view', name: 'v', cascade: true }), /CASCADE$/);
  assert.match(dropSql('oracle', { type: 'view', name: 'v', cascade: true }), /CASCADE CONSTRAINTS$/);
  // MySQL's DROP VIEW takes no CASCADE that does anything; emitting it is noise.
  assert.ok(!dropSql('mysql', { type: 'view', name: 'v', cascade: true }).includes('CASCADE'));
});

test('an empty definition is refused', () => {
  assert.throws(() => replaceSql('postgres', { type: 'view', name: 'v', definition: '   ' }), /empty/);
  assert.throws(() => replaceSql('postgres', { type: 'view', name: 'v', definition: null }), /empty/);
});

/* ── rewriting the CREATE clause ───────────────────────────────────────── */

test('an existing CREATE clause is replaced, not prefixed', () => {
  // Prefixing produces `CREATE OR REPLACE VIEW v AS CREATE VIEW v AS ...`,
  // which is the bug this function exists to prevent.
  assert.equal(rewriteCreate('CREATE VIEW v AS SELECT 1', 'CREATE OR REPLACE', 'view'),
    'CREATE OR REPLACE VIEW v AS SELECT 1');
  assert.equal(rewriteCreate('CREATE OR REPLACE VIEW v AS SELECT 1', 'CREATE OR ALTER', 'view'),
    'CREATE OR ALTER VIEW v AS SELECT 1');
  assert.equal(rewriteCreate('CREATE OR ALTER VIEW v AS SELECT 1', 'CREATE', 'view'),
    'CREATE VIEW v AS SELECT 1');
});

test('rewriting is case- and whitespace-insensitive about the existing clause', () => {
  assert.match(rewriteCreate('create   or   replace\n view v AS SELECT 1', 'CREATE OR ALTER', 'view'),
    /^CREATE OR ALTER VIEW v AS/);
});

test('a definition with no CREATE clause is left alone for the caller to wrap', () => {
  // Postgres stores a view as its SELECT only; there is no name in it, so this
  // function cannot invent the statement — wrapView does that.
  assert.equal(rewriteCreate(' SELECT 1 ', 'CREATE OR REPLACE', 'view'), 'SELECT 1');
});

test('a trailing semicolon does not survive into the statement', () => {
  // Two statements arrive at the driver as one string otherwise, which several
  // drivers reject outright.
  const r = replaceSql('postgres', { type: 'view', name: 'v', definition: 'CREATE VIEW v AS SELECT 1;' });
  assert.ok(!r.statements[0].endsWith(';'));
});

/* ── wrapView ──────────────────────────────────────────────────────────── */

test('wrapView builds the whole statement from a bare SELECT', () => {
  assert.equal(wrapView('postgres', { schema: 'public', name: 'v', body: 'SELECT 1' }),
    'CREATE OR REPLACE VIEW "public"."v" AS\nSELECT 1');
});

test('wrapView does not double-wrap a complete statement', () => {
  assert.equal(wrapView('postgres', { schema: 'public', name: 'v', body: 'CREATE VIEW other AS SELECT 2' }),
    'CREATE OR REPLACE VIEW other AS SELECT 2');
});

test('wrapView respects what the engine supports', () => {
  assert.match(wrapView('mssql', { name: 'v', body: 'SELECT 1' }), /^CREATE OR ALTER VIEW/);
  // SQLite cannot replace, so even asking for it yields a plain CREATE — the
  // DROP is the caller's separate statement.
  assert.match(wrapView('sqlite', { name: 'v', body: 'SELECT 1' }), /^CREATE VIEW/);
  assert.throws(() => wrapView('cassandra', { name: 'v', body: 'SELECT 1' }), /no views/);
});

/* ── sequences ─────────────────────────────────────────────────────────── */

test('CREATE SEQUENCE emits the shared options', () => {
  assert.equal(createSequenceSql('postgres', { schema: 'public', name: 's', start: 100, increment: 5 }),
    'CREATE SEQUENCE "public"."s" START WITH 100 INCREMENT BY 5 NO CYCLE');
});

test('CYCLE is always stated explicitly', () => {
  // The engines disagree on the default, so saying nothing means the sequence
  // behaves differently depending on where it was created.
  assert.match(createSequenceSql('postgres', { name: 's', cycle: true }), /\bCYCLE$/);
  assert.match(createSequenceSql('postgres', { name: 's', cycle: false }), /NO CYCLE$/);
});

test('a sequence bound is only emitted when given', () => {
  const bare = createSequenceSql('postgres', { name: 's' });
  assert.ok(!bare.includes('MINVALUE') && !bare.includes('MAXVALUE'));
  assert.match(createSequenceSql('postgres', { name: 's', maxValue: 9999 }), /MAXVALUE 9999/);
  // An empty string is "not given", not zero.
  assert.ok(!createSequenceSql('postgres', { name: 's', minValue: '' }).includes('MINVALUE'));
  assert.match(createSequenceSql('postgres', { name: 's', minValue: 0 }), /MINVALUE 0/);
});

test('a sequence number is a number, never interpolated text', () => {
  // This is the one place in the module where a non-identifier goes into the
  // statement, so it is the one injection point.
  assert.throws(() => createSequenceSql('postgres', { name: 's', start: '1; DROP TABLE t' }), /not a whole number/);
  assert.throws(() => createSequenceSql('postgres', { name: 's', increment: 1.5 }), /not a whole number/);
  assert.throws(() => alterSequenceSql('postgres', { name: 's', restartWith: 'NaN' }), /not a whole number/);
});

test('ALTER SEQUENCE refuses a no-op', () => {
  assert.throws(() => alterSequenceSql('postgres', { name: 's' }), /Nothing to change/);
  assert.equal(alterSequenceSql('postgres', { schema: 'public', name: 's', restartWith: 1 }),
    'ALTER SEQUENCE "public"."s" RESTART WITH 1');
});

/* ── identifiers and source lookup ─────────────────────────────────────── */

test('identifiers are quoted per engine and cannot escape', () => {
  assert.equal(qualify('postgres', 'a"b', 'c"d'), '"a""b"."c""d"');
  assert.equal(qualify('mysql', null, 'a`b'), '`a``b`');
  assert.equal(qualify('mssql', 's', 'a]b'), '[s].[a]]b]');
  assert.throws(() => quote('postgres', ''), /empty name/);
  assert.throws(() => quote('postgres', 'a\0b'), /null byte/);
});

test('a regclass literal escapes for BOTH parsers', () => {
  // The identifier parser reads the doubled double-quote; the SQL parser reads
  // the doubled single-quote. Getting either wrong is a live syntax error.
  const sql = sourceSql('postgres', { type: 'view', schema: 'pub"lic', name: "it's" });
  assert.equal(sql, `SELECT pg_get_viewdef('"pub""lic"."it''s"'::regclass, true) AS src`);
});

test('the source query matches how each engine stores definitions', () => {
  assert.match(sourceSql('postgres', { type: 'function', name: 'f' }), /pg_get_functiondef/);
  assert.match(sourceSql('mysql', { type: 'procedure', schema: 'd', name: 'p' }), /SHOW CREATE PROCEDURE `d`\.`p`/);
  assert.match(sourceSql('mssql', { type: 'view', schema: 'dbo', name: 'v' }), /OBJECT_DEFINITION\(OBJECT_ID\('dbo\.v'\)\)/);
  assert.match(sourceSql('sqlite', { type: 'view', name: 'v' }), /FROM sqlite_master WHERE name = 'v'/);
  // Oracle folds unquoted names to upper case in the catalogue.
  assert.match(sourceSql('oracle', { type: 'view', name: 'lower' }), /view_name = 'LOWER'/);
  assert.equal(sourceSql('duckdb', { type: 'view', name: 'v' }), null, 'no better source than introspection');
});

test('a Postgres trigger is looked up by name and excludes internal ones', () => {
  // Constraint triggers are internal implementation detail; showing them as
  // editable objects would offer an edit that always fails.
  const sql = sourceSql('postgres', { type: 'trigger', name: 't' });
  assert.match(sql, /NOT tgisinternal/);
});

/* ── mapping a connection and its introspection onto the module ────────── */

test('ddlKind folds a vendor label onto the engine family that shares its DDL', () => {
  assert.equal(ddlKind('postgresql'), 'postgres');
  assert.equal(ddlKind('cockroach'), 'postgres');
  assert.equal(ddlKind('redshift'), 'postgres');
  assert.equal(ddlKind('mariadb'), 'mysql');
  assert.equal(ddlKind('sqlserver'), 'mssql');
  assert.equal(ddlKind('synapse'), 'mssql');
  // An engine with no object DDL falls through unchanged and gets no types.
  assert.deepEqual(supportedTypes(ddlKind('mongodb')), []);
});

test('ddlKind knows the REAL connection types of the pg-wire engines', () => {
  // The name heuristics only matched "cockroach"; the connection type is
  // "cockroachdb", so it — and yugabytedb/timescaledb — fell through as
  // unknown kinds. The engine table's wire protocol now decides.
  for (const t of ['cockroachdb', 'yugabytedb', 'timescaledb', 'aurora-postgresql']) {
    assert.equal(ddlKind(t), 'postgres', t);
  }
  assert.equal(ddlKind('aurora-mysql'), 'mysql');
  assert.equal(ddlKind('synapse'), 'mssql');
  assert.equal(ddlKind('duckdb'), 'duckdb', 'a file engine keeps its own kind');
});

test('objectsFromSchema pulls views out of the tables list', () => {
  // Introspection returns views alongside tables with kind='view', so reading
  // only `routines` would miss every view on Postgres.
  const objs = objectsFromSchema({
    tables: [
      { name: 't', kind: 'table' },
      { name: 'v', kind: 'view', schema: 'public', definition: 'SELECT 1' },
      { name: 'mv', kind: 'matview', schema: 'public' },
    ],
  });
  assert.deepEqual(objs.map((o) => o.name), ['mv', 'v']);
  assert.ok(objs.every((o) => o.type === 'view'));
});

test('objectsFromSchema classifies routines by their engine label', () => {
  const objs = objectsFromSchema({
    routines: [
      { name: 'f', type: 'FUNCTION' },
      { name: 'p', type: 'PROCEDURE' },
      { name: 'tg', type: 'TRIGGER' },
    ],
  });
  assert.deepEqual(objs.map((o) => `${o.name}:${o.type}`).sort(),
    ['f:function', 'p:procedure', 'tg:trigger']);
});

test('objectsFromSchema is stable and survives a missing model', () => {
  const model = { tables: [{ name: 'b', kind: 'view' }, { name: 'a', kind: 'view' }] };
  assert.deepEqual(objectsFromSchema(model).map((o) => o.name), ['a', 'b']);
  assert.deepEqual(objectsFromSchema(null), []);
  assert.deepEqual(objectsFromSchema({}), []);
});

test('pickSource copes with MySQL naming the column after the object type', () => {
  // There is no single column name to read, so the longest string wins.
  assert.equal(pickSource({ src: 'SELECT 1' }), 'SELECT 1');
  assert.equal(pickSource({ Procedure: 'p', 'Create Procedure': 'CREATE PROCEDURE p() BEGIN END' }),
    'CREATE PROCEDURE p() BEGIN END');
  assert.equal(pickSource({ View: 'v', 'Create View': 'CREATE VIEW v AS SELECT 1', character_set_client: 'utf8' }),
    'CREATE VIEW v AS SELECT 1');
  // An empty src is a real answer (the object has no body), not a reason to
  // fall through to some other column.
  assert.equal(pickSource({ src: '' }), '');
  assert.equal(pickSource(null), '');
});

test('Oracle spells restart and no-cycle its own way, and large values keep every digit', () => {
  assert.equal(alterSequenceSql('oracle', { name: 's', restartWith: 5 }), 'ALTER SEQUENCE "s" RESTART START WITH 5');
  assert.match(createSequenceSql('oracle', { name: 's' }), /NOCYCLE$/);
  assert.equal(alterSequenceSql('postgres', { name: 's', restartWith: '9007199254740993' }), 'ALTER SEQUENCE "s" RESTART WITH 9007199254740993');
});
