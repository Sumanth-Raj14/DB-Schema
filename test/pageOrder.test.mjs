// Pages of a table must not repeat or miss rows, and a dialog must not close on a drag.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { backdrop } from '../src/utils/backdrop.js';
import { startServer } from './helpers/gateServer.mjs';

test('rows that sort alike stay in key order from page to page', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'plc-page-'));
  const db = new Database(join(dir, 'a.sqlite'));
  db.exec("CREATE TABLE t (id TEXT PRIMARY KEY, g INTEGER); INSERT INTO t VALUES ('c',1),('b',1),('a',1)");
  db.close();
  const app = await startServer({ appDb: join(dir, 'app.db'), writes: false });
  t.after(async () => { app.stop(); await new Promise((r) => { app.proc.on('exit', r); }); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  const { id } = (await app.call('POST', '/connections', { name: 'a', type: 'sqlite', filepath: join(dir, 'a.sqlite') })).json;
  const ids = async (body) => {
    const got = [];
    for (let page = 0; page < 3; page++) got.push(...(await app.call('POST', '/data/rows', { connectionId: id, table: 't', page, pageSize: 1, ...body })).json.rows.map((r) => r.id));
    return got.join('');
  };
  assert.equal(await ids({ orderList: [{ col: 'g', dir: 'ASC' }], tieBreak: ['id'] }), 'abc');
  assert.equal(await ids({ tieBreak: ['id'] }), 'abc');
  assert.equal(await ids({ orderList: [{ col: 'id', dir: 'DESC' }], tieBreak: ['id'] }), 'cba', 'a key already sorted on is not added again');
});

test('a backdrop closes on its own click, not on a drag from inside', () => {
  let closed = 0;
  const props = backdrop(() => { closed += 1; });
  const layer = { dataset: {} };
  const press = (down, up) => { if (down) props.onMouseDown({ currentTarget: layer, target: down }); props.onClick({ currentTarget: layer, target: up }); };
  press({}, layer);
  assert.equal(closed, 0, 'the drag');
  press(layer, layer);
  press(null, layer);
  press(layer, {});
  assert.equal(closed, 2);
});
