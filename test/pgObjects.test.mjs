// PostgreSQL schema objects beyond tables: domains, user-defined types,
// LISTEN/NOTIFY channels, FUNCTION vs PROCEDURE, generated columns, and the
// readable signature a DROP confirmation shows.
//
// There is no live PostgreSQL here, so the SQL is tested as TEXT. That is not a
// formality: the server ships read-only by default, so a catalogue query the
// write gate refuses is a feature that silently never runs. Every query is put
// through readOnlyStatement() for that reason.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PG_DOMAINS_SQL, PG_TYPES_SQL, PG_CHANNELS_SQL, PG_ROUTINES_SQL,
  PG_GENERATED_COLUMNS_SQL, PG_OBJECT_MIN_VERSION, pgObjectQueries, mapPgObjects,
} from '../server/introspectPg.js';
import { readOnlyStatement, statementCount } from '../server/writeGate.js';
import { formatFunctionSignature, formatFunctionArgs } from '../src/utils/pgObjects.js';

const QUERIES = {
  domains: PG_DOMAINS_SQL,
  types: PG_TYPES_SQL,
  channels: PG_CHANNELS_SQL,
  routines: PG_ROUTINES_SQL,
  generatedColumns: PG_GENERATED_COLUMNS_SQL,
};

/* ── the write gate ──────────────────────────────────────────────────────── */

test('every catalogue query passes the read-only gate', () => {
  for (const [name, sql] of Object.entries(QUERIES)) {
    const verdict = readOnlyStatement(sql);
    assert.equal(verdict.ok, true, `${name}: ${verdict.reason}`);
  }
});

test('every catalogue query is a single statement', () => {
  // More than one statement is how a "read" smuggles something else in, and the
  // gate refuses it outright — so a stray semicolon disables the whole feature.
  for (const [name, sql] of Object.entries(QUERIES)) {
    assert.equal(statementCount(sql), 1, `${name} is not one statement`);
  }
});

test('no catalogue query reaches into system schemas', () => {
  // pg_catalog's own types and functions outnumber the user's by thousands;
  // without the filter the object list is unusable rather than merely noisy.
  for (const [name, sql] of Object.entries(QUERIES)) {
    if (name === 'channels') continue;   // a session's channels have no schema
    assert.match(sql, /nspname NOT IN \('pg_catalog','information_schema'\)/, name);
  }
});

test('the types query excludes the implicit composite type of every table', () => {
  // Each table owns a typtype='c' row. Without relkind='c' a 400-table database
  // reports 400 user-defined types.
  assert.match(PG_TYPES_SQL, /relkind = 'c'/);
});

test('functions and procedures are told apart by prokind', () => {
  assert.match(PG_ROUTINES_SQL, /p\.prokind/);
  assert.match(PG_ROUTINES_SQL, /pg_get_function_identity_arguments/);
});

/* ── version guards ──────────────────────────────────────────────────────── */

test('an old server degrades to "not supported", not an error', () => {
  const pg10 = pgObjectQueries(100000);
  assert.equal(pg10.routines, null, 'prokind does not exist before PG 11');
  assert.equal(pg10.generatedColumns, null, 'attgenerated does not exist before PG 12');
  // The version-independent ones still work on PG 10.
  assert.equal(pg10.domains, PG_DOMAINS_SQL);
  assert.equal(pg10.types, PG_TYPES_SQL);
  assert.equal(pg10.channels, PG_CHANNELS_SQL);
});

test('each guard releases exactly at its own version', () => {
  const pg11 = pgObjectQueries(PG_OBJECT_MIN_VERSION.routines);
  assert.equal(pg11.routines, PG_ROUTINES_SQL);
  assert.equal(pg11.generatedColumns, null, 'PG 11 has procedures but no generated columns');

  const pg12 = pgObjectQueries(PG_OBJECT_MIN_VERSION.generatedColumns);
  assert.equal(pg12.generatedColumns, PG_GENERATED_COLUMNS_SQL);
});

test('an unknown version keeps every query', () => {
  // A failed version probe must not disable features on a modern server.
  for (const unknown of [0, undefined, null, 'not a version']) {
    const q = pgObjectQueries(unknown);
    assert.equal(q.routines, PG_ROUTINES_SQL, String(unknown));
    assert.equal(q.generatedColumns, PG_GENERATED_COLUMNS_SQL, String(unknown));
  }
});

/* ── the signature: what a DROP confirmation shows ───────────────────────── */

test('overloads never read as the same object', () => {
  // The failure this prevents: a confirmation saying "drop function public.f"
  // for two different functions, where approving the wrong one is unrecoverable.
  const byInt = formatFunctionSignature({ schema: 'public', name: 'f', args: 'a integer', returns: 'void' });
  const byText = formatFunctionSignature({ schema: 'public', name: 'f', args: 'a text', returns: 'void' });
  assert.equal(byInt, 'public.f(a integer) returns void');
  assert.equal(byText, 'public.f(a text) returns void');
  assert.notEqual(byInt, byText);
});

test('overloads differing only in arity are distinct', () => {
  const one = formatFunctionSignature({ schema: 'public', name: 'f', args: 'a integer', returns: 'integer' });
  const two = formatFunctionSignature({ schema: 'public', name: 'f', args: 'a integer, b text', returns: 'integer' });
  assert.equal(two, 'public.f(a integer, b text) returns integer');
  assert.notEqual(one, two);
});

test('a parameterised type is not split at its own comma', () => {
  // `split(',')` here yields "a numeric(10" and "2)" — a signature matching no
  // real function, shown on the one dialog that has to be exact.
  assert.equal(
    formatFunctionSignature({ schema: 'public', name: 'round_it', args: 'a numeric(10,2), b text', returns: 'numeric(10,2)' }),
    'public.round_it(a numeric(10,2), b text) returns numeric(10,2)',
  );
});

test('a procedure gets no returns clause', () => {
  // pg_get_function_result() is NULL for a procedure; "returns null" would be a
  // lie about the object being dropped.
  assert.equal(
    formatFunctionSignature({ schema: 'app', name: 'reindex_all', args: '', returns: null, kind: 'procedure' }),
    'app.reindex_all()',
  );
  // Even if the row somehow carries a result, PROCEDURE wins.
  assert.equal(
    formatFunctionSignature({ name: 'p', args: 'x integer', returns: 'void', kind: 'PROCEDURE' }),
    'p(x integer)',
  );
});

test('no arguments prints empty parentheses, not whitespace', () => {
  for (const args of [undefined, null, '', '   ', []]) {
    assert.equal(formatFunctionSignature({ schema: 'public', name: 'now2', args, returns: 'timestamptz' }),
      'public.now2() returns timestamptz');
  }
});

test('an unqualified name and an array of args both work', () => {
  assert.equal(
    formatFunctionSignature({ name: 'public.f', args: ['a integer', 'b text'], returns: 'SETOF record' }),
    'public.f(a integer, b text) returns SETOF record',
  );
});

test('argument whitespace is normalised', () => {
  assert.equal(formatFunctionArgs('  a   integer ,\n   b  text '), 'a integer, b text');
});

test('a nameless signature throws instead of rendering', () => {
  // A confirmation reading "(integer) returns void" would have the user approve
  // a drop without knowing what is dropped. Failing loudly is the safe side.
  for (const spec of [undefined, {}, { name: null }, { name: '' }, { name: '   ', args: 'a integer' }]) {
    assert.throws(() => formatFunctionSignature(spec), /needs a name/);
  }
});

/* ── mapping rows ────────────────────────────────────────────────────────── */

test('enum labels keep their declared order, not alphabetical order', () => {
  // Rows arrive in whatever order the server returned them; sorting by label
  // would turn low/medium/high into high/low/medium and misreport the type.
  const { types } = mapPgObjects({
    types: [
      { schema: 'public', name: 'level', kind: 'enum', member: 'high', member_type: null, ord: 3 },
      { schema: 'public', name: 'level', kind: 'enum', member: 'low', member_type: null, ord: 1 },
      { schema: 'public', name: 'level', kind: 'enum', member: 'medium', member_type: null, ord: 2 },
    ],
  });
  assert.deepEqual(types, [{
    schema: 'public', name: 'level', kind: 'enum',
    members: [{ name: 'low', type: null }, { name: 'medium', type: null }, { name: 'high', type: null }],
  }]);
});

test('a composite type keeps its attribute types', () => {
  const { types } = mapPgObjects({
    types: [
      { schema: 'public', name: 'addr', kind: 'composite', member: 'city', member_type: 'text', ord: 2 },
      { schema: 'public', name: 'addr', kind: 'composite', member: 'street', member_type: 'text', ord: 1 },
    ],
  });
  assert.deepEqual(types[0].members, [{ name: 'street', type: 'text' }, { name: 'city', type: 'text' }]);
});

test('a domain with no CHECK still appears', () => {
  // The LEFT JOIN gives it a row with null constraint columns; dropping those
  // rows would hide the most common kind of domain entirely.
  const { domains } = mapPgObjects({
    domains: [
      { schema: 'public', name: 'plain', base_type: 'text', not_null: false, default_expr: null, check_name: null, check_definition: null },
      { schema: 'public', name: 'positive', base_type: 'integer', not_null: true, default_expr: '0', check_name: 'positive_check', check_definition: 'CHECK ((VALUE > 0))' },
      { schema: 'public', name: 'positive', base_type: 'integer', not_null: true, default_expr: '0', check_name: 'positive_max', check_definition: 'CHECK ((VALUE < 100))' },
    ],
  });
  assert.equal(domains.length, 2);
  assert.deepEqual(domains[0], {
    schema: 'public', name: 'plain', baseType: 'text', notNull: false, default: null, checks: [],
  });
  assert.equal(domains[1].notNull, true);
  assert.deepEqual(domains[1].checks.map((c) => c.name), ['positive_check', 'positive_max']);
});

test('a routine carries its kind, its identity args and a ready signature', () => {
  const { routines } = mapPgObjects({
    routines: [
      { schema: 'public', name: 'f', kind: 'function', args: 'a integer, OUT b text', identity_args: 'integer', returns: 'text', language: 'sql', volatility: 'i' },
      { schema: 'public', name: 'f', kind: 'function', args: 'a text', identity_args: 'text', returns: 'text', language: 'sql', volatility: 'i' },
      { schema: 'app', name: 'nightly', kind: 'procedure', args: '', identity_args: '', returns: null, language: 'plpgsql', volatility: 'v' },
    ],
  });
  assert.deepEqual(routines.map((r) => r.signature), [
    'public.f(a integer, OUT b text) returns text',
    'public.f(a text) returns text',
    'app.nightly()',
  ]);
  // The readable args and the args a DROP needs are NOT the same string.
  assert.equal(routines[0].identityArgs, 'integer');
  assert.equal(routines[2].kind, 'procedure');
});

test('channels are de-duplicated and accept either row shape', () => {
  const { channels } = mapPgObjects({ channels: [{ channel: 'jobs' }, { channel: 'jobs' }, 'alerts', { channel: null }] });
  assert.deepEqual(channels, ['jobs', 'alerts']);
});

test('generated columns survive the mapping intact', () => {
  const { generatedColumns } = mapPgObjects({
    generatedColumns: [{ schema: 'public', table: 'people', column: 'full_name', ordinal: 4, kind: 'stored', expression: '((first || \' \'::text) || last)' }],
  });
  assert.deepEqual(generatedColumns, [{
    schema: 'public', table: 'people', column: 'full_name',
    kind: 'stored', expression: '((first || \' \'::text) || last)', ordinal: 4,
  }]);
});

test('an absent row set is not an error', () => {
  // A server that could not answer one query (old version, missing grants) must
  // still get everything else.
  const out = mapPgObjects();
  assert.deepEqual(out, { domains: [], types: [], channels: [], routines: [], generatedColumns: [] });
});
