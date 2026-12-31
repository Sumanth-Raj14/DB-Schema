/** A connected InfluxDB 3 is written for in SQL; 1 and 2 are not told about 3. And the pairs that are refused. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import express from 'express';

const dir = mkdtempSync(join(tmpdir(), 'influx3-'));
process.env.DB_PATH = join(dir, 'app.db');
const { getDb } = await import('../server/db.js');
const { default: queryRouter } = await import('../server/routes/query.js');
const { translateAny } = await import('../server/translateOther.js');

const PG = { dialect: 'postgresql', ran: true }, INFLUX = { language: 'influxql', ran: true };
const SELECT = "SELECT date_trunc('hour', time) AS h, avg(speed) AS s FROM readings GROUP BY 1";

test('a known InfluxDB 1 or 2 hears nothing of InfluxDB 3; an unknown one does', () => {
  for (const [from, to, text] of [[PG, INFLUX, SELECT], [INFLUX, PG, 'SELECT first(speed) FROM readings']]) {
    assert.match(translateAny(text, from, to).hints.join(), /InfluxDB 3/);
    for (const influx of [1, 2]) {
      const r = translateAny(text, from, to, { influx });
      assert.equal(r.success, true);
      assert.doesNotMatch(r.hints.join(), /InfluxDB 3/);
    }
  }
});

test('for InfluxDB 3 the query is SQL, and SQL written in its editor is read as SQL', () => {
  const r = translateAny(SELECT, PG, INFLUX, { influx: 3 });
  assert.equal(r.sql, SELECT);
  assert.match(r.hints.join(), /takes SQL/);
  assert.deepEqual(r.notes, []);
  assert.match(translateAny(SELECT, INFLUX, { dialect: 'mysql' }, { influx: 3 }).sql, /DATE_FORMAT|TIMESTAMP|DATE/i);
  // InfluxQL stays InfluxQL.
  assert.match(translateAny('SELECT mean(speed) FROM readings WHERE time > now() - 1h', INFLUX, PG, { influx: 3 }).sql, /AVG\(speed\)/);
});

test('what InfluxDB 3 answers otherwise, without an error, is warned about', () => {
  const notes = (sql) => translateAny(sql, PG, INFLUX, { influx: 3 }).notes.join();
  assert.match(notes("SELECT to_char(time, 'YYYY-MM-DD') FROM readings"), /to_char/);
  assert.equal(notes("SELECT to_char(time, '%Y-%m-%d') FROM readings"), '');
  assert.match(notes("SELECT speed FROM readings WHERE time::date = '2026-03-01'"), /cast to a date/);
  assert.equal(notes('SELECT time::date AS d FROM readings'), '');
  assert.match(notes('SELECT count(*) FILTER (WHERE NOT ok) FROM readings GROUP BY machine'), /IS TRUE/);
});

test('pairs without one right answer are refused with the reason', () => {
  const refused = (from, to, text, why) => {
    const r = translateAny(text, { language: from }, { language: to });
    assert.equal(r.success, false, `${from} to ${to}`);
    assert.match(r.error, why, `${from} to ${to}`);
  };
  for (const [from, text] of [['graphite', 'servers.web1.cpu'], ['opentsdb', 'start=1h-ago&m=none:speed'], ['promql', 'speed']]) {
    refused(from, 'redis', text, /no Redis command does the same/);
    refused(from, 'cql', text, /names a metric/);
  }
  for (const to of ['elasticsearch', 'cypher', 'influxql']) {
    refused('graphite', to, 'servers.web1.cpu', /by the name of its metric/);
    refused('opentsdb', to, 'start=1h-ago&m=none:speed', /by the name of its metric/);
  }
  refused('graphite', 'opentsdb', 'servers.web1.cpu', /which of its parts are tags/);
});

/* The route asks the connected server its version. */
let app; let influx; let base; let version = '3.9.0';
before(async () => {
  influx = createServer((_req, res) => { res.writeHead(200, { 'x-influxdb-version': version }); res.end('{}'); });
  await new Promise((ok) => { influx.listen(0, '127.0.0.1', ok); });
  getDb().prepare("INSERT INTO connections (id, name, type, host, port) VALUES (1, 'i', 'influxdb', '127.0.0.1', ?)").run(influx.address().port);
  const server = express().use(express.json()).use('/q', queryRouter);
  await new Promise((ok) => { app = server.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${app.address().port}/q/translate`;
});
after(() => { app.close(); influx.close(); getDb().close(); rmSync(dir, { recursive: true, force: true }); });

const post = async (body) => (await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();

test('the route writes SQL for a connected InfluxDB 3 and InfluxQL for 1.x', async () => {
  const body = { sql: SELECT, from: 'postgresql', to: 'influxdb', connectionId: 1 };
  const three = await post(body);
  assert.deepEqual([three.sql, three.isSql, three.level], [SELECT, true, 'same']);
  version = '1.8.10';
  const one = await post(body);
  assert.match(one.sql, /mean\(speed\)/);
  assert.equal(one.isSql, undefined);
  assert.doesNotMatch(one.hints.join(), /InfluxDB 3/);
  // No connection, or one that does not answer: as before.
  assert.match((await post({ ...body, connectionId: undefined })).hints.join(), /InfluxDB 3/);
  assert.match((await post({ ...body, connectionId: 99 })).sql, /mean\(speed\)/);
});
