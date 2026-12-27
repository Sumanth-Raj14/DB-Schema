// Per-connection session settings: init SQL, keep-alive, driver properties.
//
// Driver properties are merged into the same config object that holds the host,
// the credentials and the TLS settings, so an unfiltered merge lets a saved
// connection repoint itself or turn TLS off. That is the risk this file exists
// to pin down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDriverProps, initStatements, validateInitSql, keepAliveConfig, sessionConfig, hasInitSql,
} from '../server/sessionSettings.js';

/* ── driver properties ─────────────────────────────────────────────────── */

test('a recognised property is kept', () => {
  const r = parseDriverProps('{"application_name":"workbench","statement_timeout":5000}', 'postgres');
  assert.deepEqual(r.props, { application_name: 'workbench', statement_timeout: 5000 });
  assert.deepEqual(r.rejected, []);
});

test('a property that decides WHERE the connection goes is refused', () => {
  // The whole point of the allow-list: without it, a saved connection could
  // silently point somewhere else than its own dialog says.
  const r = parseDriverProps('{"host":"evil.example.com","port":5432}', 'postgres');
  assert.deepEqual(r.props, {});
  assert.deepEqual(r.rejected.map((x) => x.key).sort(), ['host', 'port']);
  assert.match(r.rejected[0].reason, /where the connection goes/);
});

test('a property that weakens security is refused', () => {
  const r = parseDriverProps('{"ssl":false,"password":"x"}', 'postgres');
  assert.deepEqual(r.props, {});
  assert.deepEqual(r.rejected.map((x) => x.key).sort(), ['password', 'ssl']);
});

test("pg's `options` is refused because it carries server settings", () => {
  // `options: '-c default_transaction_read_only=off'` would undo the read-only
  // session the query layer sets, which is the guard against a bypass writing.
  const r = parseDriverProps(`{"options":"-c default_transaction_read_only=off"}`, 'postgres');
  assert.deepEqual(r.props, {});
  assert.equal(r.rejected[0].key, 'options');
});

test('an unknown property is refused rather than passed through', () => {
  const r = parseDriverProps('{"madeUpKnob":1}', 'postgres');
  assert.deepEqual(r.props, {});
  assert.match(r.rejected[0].reason, /not a recognised postgres property/);
});

test('the allow-list is per engine', () => {
  // charset is a MySQL knob; setting it on Postgres does nothing, so accepting
  // it would be a setting that silently never applies.
  assert.deepEqual(parseDriverProps('{"charset":"utf8mb4"}', 'mysql').props, { charset: 'utf8mb4' });
  assert.deepEqual(parseDriverProps('{"charset":"utf8mb4"}', 'postgres').props, {});
  assert.deepEqual(parseDriverProps('{"requestTimeout":1000}', 'mssql').props, { requestTimeout: 1000 });
});

test('a nested value is refused', () => {
  // A nested object is the shape most likely to smuggle something past a key
  // check, and no legitimate driver property here takes one.
  const r = parseDriverProps('{"application_name":{"toString":"x"}}', 'postgres');
  assert.deepEqual(r.props, {});
  assert.match(r.rejected[0].reason, /string, number or boolean/);
  assert.deepEqual(parseDriverProps('{"max":[1,2]}', 'postgres').props, {});
});

test('rejections are reported, never silently dropped', () => {
  // A setting that looks applied but is not is worse than one visibly refused.
  const r = parseDriverProps('{"application_name":"ok","host":"nope"}', 'postgres');
  assert.deepEqual(Object.keys(r.props), ['application_name']);
  assert.equal(r.rejected.length, 1);
});

test('malformed JSON produces a readable error, not a crash', () => {
  assert.throws(() => parseDriverProps('{not json', 'postgres'), /must be a JSON object/);
  assert.throws(() => parseDriverProps('[1,2,3]', 'postgres'), /must be a JSON object/);
  assert.throws(() => parseDriverProps('"a string"', 'postgres'), /must be a JSON object/);
});

test('nothing configured means nothing applied', () => {
  for (const empty of [null, undefined, '', '   ']) {
    assert.deepEqual(parseDriverProps(empty, 'postgres'), { props: {}, rejected: [] });
  }
});

test('an already-parsed object works as well as a string', () => {
  assert.deepEqual(parseDriverProps({ application_name: 'x' }, 'postgres').props, { application_name: 'x' });
});

/* ── init SQL ──────────────────────────────────────────────────────────── */

test('init SQL splits into statements and drops comments', () => {
  assert.deepEqual(
    initStatements("-- set us up\nSET search_path TO app;\nSET statement_timeout = 5000;\n"),
    ['SET search_path TO app', 'SET statement_timeout = 5000'],
  );
  assert.deepEqual(initStatements(''), []);
  assert.deepEqual(initStatements('   ;;  '), []);
  assert.deepEqual(initStatements(null), []);
});

test('session-configuring statements are allowed', () => {
  for (const s of [
    'SET search_path TO app',
    'set role reporting',
    'ALTER SESSION SET NLS_DATE_FORMAT = \'YYYY-MM-DD\'',
    'USE analytics',
    'PRAGMA foreign_keys = ON',
  ]) {
    assert.equal(validateInitSql(s).ok, true, s);
  }
});

test('init SQL that is not session setup is refused', () => {
  // Init SQL runs automatically on EVERY connection, including ones opened for
  // a read-only query — so a DELETE here means a read-only session writes.
  for (const s of [
    'DELETE FROM audit',
    'UPDATE users SET admin = true',
    'DROP TABLE t',
    'INSERT INTO log VALUES (1)',
    'CREATE TABLE t (id int)',
  ]) {
    const r = validateInitSql(s);
    assert.equal(r.ok, false, s);
    assert.match(r.error, /may only configure the session/);
  }
});

test('one bad statement rejects the whole init script', () => {
  const r = validateInitSql('SET search_path TO app;\nDELETE FROM t;');
  assert.equal(r.ok, false);
  // Both statements are still reported, so the dialog can show what was parsed.
  assert.equal(r.statements.length, 2);
  assert.match(r.error, /DELETE FROM t/);
});

test('a comment hiding a write does not sneak through', () => {
  // The comment is stripped before the check, so what is validated is what runs.
  const r = validateInitSql('SET a = 1; -- DELETE FROM t\nSET b = 2;');
  assert.equal(r.ok, true);
  assert.deepEqual(r.statements, ['SET a = 1', 'SET b = 2']);
});

test('empty init SQL is valid and does nothing', () => {
  assert.equal(validateInitSql('').ok, true);
  assert.deepEqual(validateInitSql('').statements, []);
  assert.equal(hasInitSql({ init_sql: '' }), false);
  assert.equal(hasInitSql({ init_sql: 'SET a = 1' }), true);
  assert.equal(hasInitSql({ initSql: 'SET a = 1' }), true, 'camelCase from the API layer works too');
  assert.equal(hasInitSql({}), false);
});

/* ── keep-alive ────────────────────────────────────────────────────────── */

test('keep-alive is expressed the way each driver wants it', () => {
  assert.deepEqual(keepAliveConfig('postgres', 30), { keepAlive: true, keepAliveInitialDelayMillis: 30000 });
  assert.deepEqual(keepAliveConfig('mysql', 30), { enableKeepAlive: true, keepAliveInitialDelay: 30000 });
});

test('no keep-alive means the driver default is left alone', () => {
  // 0 is "leave it alone", not "every 0 seconds".
  for (const v of [0, '', null, undefined, -5, 'abc']) {
    assert.deepEqual(keepAliveConfig('postgres', v), {}, String(v));
  }
});

test('an engine with no keep-alive knob gets nothing rather than a fake one', () => {
  assert.deepEqual(keepAliveConfig('sqlite', 30), {});
  assert.deepEqual(keepAliveConfig('oracle', 30), {});
});

/* ── the whole thing together ──────────────────────────────────────────── */

test('sessionConfig merges keep-alive and properties', () => {
  const r = sessionConfig(
    { keep_alive: 15, driver_props: '{"application_name":"wb"}' }, 'postgres',
  );
  assert.deepEqual(r.config, {
    keepAlive: true, keepAliveInitialDelayMillis: 15000, application_name: 'wb',
  });
  assert.deepEqual(r.rejected, []);
});

test('an explicit driver property beats the keep-alive checkbox', () => {
  // Typing the property by hand is a deliberate override of the simple control.
  const r = sessionConfig({ keep_alive: 15, driver_props: '{"keepAlive":false}' }, 'postgres');
  assert.equal(r.config.keepAlive, false);
  assert.equal(r.config.keepAliveInitialDelayMillis, 15000);
});

test('sessionConfig on a bare connection contributes nothing', () => {
  assert.deepEqual(sessionConfig({}, 'postgres'), { config: {}, rejected: [] });
  assert.deepEqual(sessionConfig(null, 'postgres'), { config: {}, rejected: [] });
});
