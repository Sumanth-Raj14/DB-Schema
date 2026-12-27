// Per-type Redis read/edit, and SLOWLOG parsing.
//
// Each Redis type has a different reply shape, and the shapes are where a naive
// client mangles the data — HGETALL is a flat field/value array, ZRANGE
// WITHSCORES is member/score pairs. These tests pin the parsing and the edit
// commands; the live script proves them against a real RESP server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  REDIS_TYPES, readCommand, parseValue, editCommands, ttlCommand, parseSlowlog,
} from '../server/redisTypeOps.js';

/* ── read commands ─────────────────────────────────────────────────────── */

test('each type reads with its own command', () => {
  assert.deepEqual(readCommand('string', 'k'), ['GET', 'k']);
  assert.deepEqual(readCommand('list', 'k'), ['LRANGE', 'k', '0', '-1']);
  assert.deepEqual(readCommand('set', 'k'), ['SMEMBERS', 'k']);
  assert.deepEqual(readCommand('hash', 'k'), ['HGETALL', 'k']);
  assert.deepEqual(readCommand('zset', 'k'), ['ZRANGE', 'k', '0', '-1', 'WITHSCORES']);
  assert.deepEqual(readCommand('stream', 'k'), ['XRANGE', 'k', '-', '+']);
});

test('reading an impossible type is refused', () => {
  assert.throws(() => readCommand('none', 'k'), /Cannot read/);
});

/* ── parsing the reply shapes ──────────────────────────────────────────── */

test('a hash is a FLAT field/value array, parsed to entries', () => {
  // The classic mistake: treating [f, v, f, v] as a list shows every other
  // cell as a value under the wrong field.
  const parsed = parseValue('hash', ['name', 'Ada', 'city', 'London']);
  assert.deepEqual(parsed, [{ field: 'name', value: 'Ada' }, { field: 'city', value: 'London' }]);
});

test('a sorted set is member/score pairs, with numeric scores', () => {
  const parsed = parseValue('zset', ['a', '1.5', 'b', '3']);
  assert.deepEqual(parsed, [{ member: 'a', score: 1.5 }, { member: 'b', score: 3 }]);
});

test('a non-numeric score is left as a string rather than becoming NaN', () => {
  // Redis returns 'inf' / '-inf'; forcing Number would give Infinity/NaN.
  assert.equal(parseValue('zset', ['a', 'inf'])[0].score, 'inf');
});

test('a list and a set parse to arrays of strings', () => {
  assert.deepEqual(parseValue('list', ['x', 'y', 'z']), ['x', 'y', 'z']);
  assert.deepEqual(parseValue('set', ['a', 'b']), ['a', 'b']);
});

test('a string is a string, and a missing key is null', () => {
  assert.equal(parseValue('string', 'hello'), 'hello');
  assert.equal(parseValue('string', null), null);
});

test('a stream parses id and its own field/value pairs', () => {
  const parsed = parseValue('stream', [['1-0', ['temp', '20', 'unit', 'C']]]);
  assert.deepEqual(parsed, [{ id: '1-0', fields: [{ field: 'temp', value: '20' }, { field: 'unit', value: 'C' }] }]);
});

test('an odd-length pair array does not produce a half entry', () => {
  // A truncated reply must not yield {field:'x', value:undefined}.
  assert.deepEqual(parseValue('hash', ['only']), []);
  assert.deepEqual(parseValue('hash', []), []);
});

/* ── edit commands ─────────────────────────────────────────────────────── */

test('a hash field is set, and removed with HDEL', () => {
  assert.deepEqual(editCommands('hash', 'k', { field: 'name', value: 'Ada' }), [['HSET', 'k', 'name', 'Ada']]);
  assert.deepEqual(editCommands('hash', 'k', { field: 'name', remove: true }), [['HDEL', 'k', 'name']]);
});

test('a list element is edited by position with LSET', () => {
  // Position IS the identity in a list.
  assert.deepEqual(editCommands('list', 'k', { index: 2, value: 'x' }), [['LSET', 'k', '2', 'x']]);
  assert.deepEqual(editCommands('list', 'k', { push: 'right', value: 'x' }), [['RPUSH', 'k', 'x']]);
  assert.deepEqual(editCommands('list', 'k', { push: 'left', value: 'x' }), [['LPUSH', 'k', 'x']]);
});

test('deleting a list element uses the marker-then-LREM idiom', () => {
  // Redis has no "delete element i"; a fixed marker lets the test be exact.
  const cmds = editCommands('list', 'k', { index: 1, remove: true, marker: '__X__' });
  assert.deepEqual(cmds, [['LSET', 'k', '1', '__X__'], ['LREM', 'k', '1', '__X__']]);
});

test('a set adds and removes members', () => {
  assert.deepEqual(editCommands('set', 'k', { member: 'a' }), [['SADD', 'k', 'a']]);
  assert.deepEqual(editCommands('set', 'k', { member: 'a', remove: true }), [['SREM', 'k', 'a']]);
});

test('a sorted-set member carries its score, and ZADD puts the score first', () => {
  // ZADD key score member — getting the order wrong stores the member as the
  // score and fails.
  assert.deepEqual(editCommands('zset', 'k', { member: 'a', score: 5 }), [['ZADD', 'k', '5', 'a']]);
  assert.deepEqual(editCommands('zset', 'k', { member: 'a', remove: true }), [['ZREM', 'k', 'a']]);
});

test('a string is set whole', () => {
  assert.deepEqual(editCommands('string', 'k', { value: 'v' }), [['SET', 'k', 'v']]);
});

test('bad edit inputs are refused with a clear message', () => {
  assert.throws(() => editCommands('hash', 'k', { value: 'v' }), /field is required/);
  assert.throws(() => editCommands('list', 'k', { index: -1, value: 'v' }), /non-negative/);
  assert.throws(() => editCommands('zset', 'k', { member: 'a', score: 'high' }), /score must be a number/);
  assert.throws(() => editCommands('string', '', { value: 'v' }), /key is required/);
  assert.throws(() => editCommands('stream', 'k', {}), /not supported/);
});

/* ── TTL ───────────────────────────────────────────────────────────────── */

test('setting a TTL uses EXPIRE, clearing it uses PERSIST', () => {
  assert.deepEqual(ttlCommand('k', 60), ['EXPIRE', 'k', '60']);
  assert.deepEqual(ttlCommand('k', 0), ['PERSIST', 'k']);
  assert.deepEqual(ttlCommand('k', null), ['PERSIST', 'k']);
  assert.deepEqual(ttlCommand('k', ''), ['PERSIST', 'k']);
});

/* ── SLOWLOG ───────────────────────────────────────────────────────────── */

test('the SLOWLOG reply is parsed from its positional shape', () => {
  const raw = [
    [1, 1700000000, 15000, ['GET', 'big'], '10.0.0.1:5000', 'app'],
    [2, 1700000100, 2500, ['SET', 'k', 'v'], '10.0.0.2:5001', ''],
  ];
  const parsed = parseSlowlog(raw);
  // Sorted slowest-first, so the 15ms entry leads.
  assert.equal(parsed[0].id, 1);
  assert.equal(parsed[0].ms, 15);
  assert.equal(parsed[0].command, 'GET big');
  assert.equal(parsed[0].client, '10.0.0.1:5000');
  assert.match(parsed[0].at, /^20/);
  assert.equal(parsed[1].command, 'SET k v');
});

test('an empty slowlog parses to nothing', () => {
  assert.deepEqual(parseSlowlog([]), []);
  assert.deepEqual(parseSlowlog(null), []);
});

test('the type list is complete', () => {
  assert.deepEqual(REDIS_TYPES, ['string', 'list', 'set', 'hash', 'zset', 'stream', 'none']);
});
