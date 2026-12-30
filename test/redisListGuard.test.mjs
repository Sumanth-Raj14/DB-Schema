// A Redis list item has no identity but its position, and positions move. The live tests
// need a throwaway server, and say so when there is none:
//   PLC_TEST_REDIS_PORT=45003 PLC_TEST_REDIS_USER=... PLC_TEST_REDIS_PASSWORD=... node --test test/redisListGuard.test.mjs
// It works in one key of its own, which it deletes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { redisTypeOp, execRedis } from '../server/drivers/nosql.js';

const port = Number(process.env.PLC_TEST_REDIS_PORT);
const live = { skip: port ? false : 'set PLC_TEST_REDIS_PORT to a throwaway Redis' };
const { PLC_TEST_REDIS_USER: username = '', PLC_TEST_REDIS_PASSWORD: password = '' } = process.env;
const conn = { type: 'redis', host: '127.0.0.1', port, username, password };
const KEY = `plc-test:list-guard:${process.pid}`;
let writes;

before(() => { writes = process.env.ALLOW_DB_WRITES; process.env.ALLOW_DB_WRITES = '1'; });
after(async () => {
  if (port) await run(`DEL ${KEY}`);
  if (writes === undefined) delete process.env.ALLOW_DB_WRITES; else process.env.ALLOW_DB_WRITES = writes;
});

async function run(command) {
  const r = await execRedis(conn, command, false);
  assert.equal(r.success, true, r.error);
  return r.rows.map((x) => x.value ?? x.result);
}
const fill = async (...items) => { await run(`DEL ${KEY}`); await run(`RPUSH ${KEY} ${items.join(' ')}`); };
const list = () => run(`LRANGE ${KEY} 0 -1`);
const edit = (change, old) => redisTypeOp(conn, { op: 'edit', key: KEY, edit: change, ...(old === undefined ? {} : { old }) }, false);

test('an item pushed between the read and the edit: refused, and the list is untouched', live, async () => {
  await fill('a', 'b', 'c');
  const read = await redisTypeOp(conn, { op: 'read', key: KEY });
  assert.deepEqual(read.value, ['a', 'b', 'c']);
  await run(`LPUSH ${KEY} newest`);

  for (const change of [{ index: 1, value: 'B' }, { index: 1, remove: true }]) {
    const r = await edit(change, 'b');
    assert.equal(r.success, false);
    assert.equal(r.code, 'CHANGED');
    assert.deepEqual(r.value, ['newest', 'a', 'b', 'c']);
    assert.deepEqual(await list(), ['newest', 'a', 'b', 'c']);
  }
});

test('an item that still matches is changed, or removed: that one and no other', live, async () => {
  await fill('a', 'b', 'a');
  assert.deepEqual((await edit({ index: 2, value: 'z' }, 'a')).value, ['a', 'b', 'z']);
  await fill('a', 'b', 'a');
  assert.deepEqual((await edit({ index: 2, remove: true }, 'a')).value, ['a', 'b']);
});

test('the empty string is an old value like any other', live, async () => {
  await fill('a', '""', 'c');
  assert.deepEqual((await edit({ index: 1, value: 'b' }, '')).value, ['a', 'b', 'c']);
});

test('a key that is gone, or is no longer a list, is refused and left as it is', live, async () => {
  await run(`DEL ${KEY}`);
  assert.equal((await edit({ index: 0, value: 'x' }, 'a')).code, 'CHANGED');
  assert.deepEqual(await run(`EXISTS ${KEY}`), [0]);
  await run(`SET ${KEY} precious`);
  assert.equal((await edit({ index: 0, value: 'x' }, 'a')).code, 'CHANGED');
  assert.deepEqual(await run(`GET ${KEY}`), ['precious']);
});

test('a change by position that does not say what was there is refused', live, async () => {
  await fill('a', 'b');
  for (const change of [{ index: 0, value: 'x' }, { index: 0, remove: true }]) {
    const r = await edit(change);
    assert.equal(r.success, false);
    assert.match(r.error, /value it had/);
  }
  assert.deepEqual(await list(), ['a', 'b']);
});
