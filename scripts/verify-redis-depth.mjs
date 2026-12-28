/**
 * verify-redis-depth.mjs — per-type Redis read/edit over a real socket.
 *
 * There is no embeddable Redis on this platform, so the target is the RESP
 * wire-protocol server in test/helpers — a real socket speaking real RESP,
 * exercising MY code (the driver command path + redisTypeOps), which is the
 * part that can be wrong. It makes no claim to be Redis itself.
 *
 * The point is the round trip: for each type, seed a value, read it with the
 * command redisTypeOps chose, parse the reply it returned, apply an edit, and
 * read it back changed. A parser that mangled a hash into a list, or a ZADD
 * with the score and member swapped, fails here.
 */
import { createClient } from 'redis';
import { startRespServer } from '../test/helpers/respServer.mjs';

let failures = 0;
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

let server = null;
let client = null;

async function main() {
  const t = await import('../server/redisTypeOps.js');

  const data = new Map([
    ['name', { type: 'string', value: 'Ada' }],
    ['tags', { type: 'list', value: ['red', 'green', 'blue'] }],
    ['perms', { type: 'set', value: ['read', 'write'] }],
    ['user', { type: 'hash', value: { name: 'Ada', city: 'London' } }],
    ['scores', { type: 'zset', value: [['ada', 10], ['grace', 30], ['alan', 20]] }],
  ]);
  const slowlog = [
    [1, 1700000000, 15000, ['GET', 'big'], '10.0.0.1:5000', 'app'],
    [2, 1700000100, 2500, ['HGETALL', 'user'], '10.0.0.2:5001', ''],
  ];

  server = await startRespServer(data, { slowlog });
  client = createClient({ socket: { host: '127.0.0.1', port: server.port } });
  await client.connect();
  ok(`connected to the RESP server on ${server.port}`);

  // Run a raw command array the way the driver's exec path does.
  const run = (cmd) => client.sendCommand(cmd.map(String));
  const readParse = async (type, key) => t.parseValue(type, await run(t.readCommand(type, key)));

  // ── string ────────────────────────────────────────────────────────────
  (await readParse('string', 'name')) === 'Ada' ? ok('string reads back') : bad('string read');
  await Promise.all(t.editCommands('string', 'name', { value: 'Grace' }).map(run));
  (await readParse('string', 'name')) === 'Grace' ? ok('string edited') : bad('string edit');

  // ── hash (the flat field/value shape) ───────────────────────────────────
  const hash = await readParse('hash', 'user');
  hash.length === 2 && hash.find((e) => e.field === 'name').value === 'Ada'
    ? ok('hash reads back as field/value entries, not a mangled list')
    : bad('hash read', JSON.stringify(hash));
  await Promise.all(t.editCommands('hash', 'user', { field: 'city', value: 'Leeds' }).map(run));
  await Promise.all(t.editCommands('hash', 'user', { field: 'name', remove: true }).map(run));
  const hash2 = await readParse('hash', 'user');
  hash2.length === 1 && hash2[0].field === 'city' && hash2[0].value === 'Leeds'
    ? ok('hash field set and another removed')
    : bad('hash edit', JSON.stringify(hash2));

  // ── list (position is identity) ─────────────────────────────────────────
  const list = await readParse('list', 'tags');
  JSON.stringify(list) === JSON.stringify(['red', 'green', 'blue']) ? ok('list reads back in order') : bad('list read', JSON.stringify(list));
  await Promise.all(t.editCommands('list', 'tags', { index: 1, value: 'GREEN' }).map(run));
  (await readParse('list', 'tags'))[1] === 'GREEN' ? ok('list element edited by position') : bad('list LSET');
  await Promise.all(t.editCommands('list', 'tags', { push: 'right', value: 'yellow' }).map(run));
  (await readParse('list', 'tags')).includes('yellow') ? ok('list RPUSH appended') : bad('list push');
  await Promise.all(t.editCommands('list', 'tags', { index: 0, remove: true, marker: '__DEL__' }).map(run));
  !(await readParse('list', 'tags')).includes('red') ? ok('list element removed via the marker+LREM idiom') : bad('list remove');

  // ── set ──────────────────────────────────────────────────────────────────
  await Promise.all(t.editCommands('set', 'perms', { member: 'admin' }).map(run));
  const perms = (await readParse('set', 'perms')).sort();
  JSON.stringify(perms) === JSON.stringify(['admin', 'read', 'write']) ? ok('set member added') : bad('set add', JSON.stringify(perms));
  await Promise.all(t.editCommands('set', 'perms', { member: 'write', remove: true }).map(run));
  !(await readParse('set', 'perms')).includes('write') ? ok('set member removed') : bad('set remove');

  // ── sorted set (member/score pairs, ZADD order) ─────────────────────────
  const z = await readParse('zset', 'scores');
  // ZRANGE returns ascending by score: ada(10), alan(20), grace(30).
  z[0].member === 'ada' && z[0].score === 10 && z[2].member === 'grace'
    ? ok('zset reads back as member/score, ordered by score')
    : bad('zset read', JSON.stringify(z));
  await Promise.all(t.editCommands('zset', 'scores', { member: 'ada', score: 99 }).map(run));
  const z2 = await readParse('zset', 'scores');
  z2[z2.length - 1].member === 'ada' && z2[z2.length - 1].score === 99
    ? ok('zset score changed, re-ordering the member to the top')
    : bad('zset edit', JSON.stringify(z2));

  // ── TTL ──────────────────────────────────────────────────────────────────
  await run(t.ttlCommand('name', 120));
  Number(await run(['TTL', 'name'])) === 120 ? ok('EXPIRE set the TTL') : bad('ttl set');
  await run(t.ttlCommand('name', 0));
  Number(await run(['TTL', 'name'])) < 0 ? ok('PERSIST cleared the TTL') : bad('ttl persist');

  // ── SLOWLOG ────────────────────────────────────────────────────────────
  const parsed = t.parseSlowlog(await run(['SLOWLOG', 'GET']));
  parsed.length === 2 && parsed[0].ms === 15 && parsed[0].command === 'GET big'
    ? ok('SLOWLOG parsed from its nested positional shape, slowest first')
    : bad('slowlog', JSON.stringify(parsed));
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (client) await client.quit(); } catch { /* already closed */ }
    try { if (server) await server.stop(); } catch { /* already down */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nRedis depth verified over a real socket: every type round-trips through its own commands and reply shape.');
    process.exit(failures ? 1 : 0);
  });
