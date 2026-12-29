/** Cassandra for scripts/verify-translate-other.mjs: PLC_NOSQL_CASSANDRA as in verify-nosql.mjs. It makes a keyspace of its own and drops it. */
import { executeQuery } from '../../server/drivers.js';
import { cases, queries } from './cassandraQueries.mjs';

export { cases, queries };

export const TABLES = {
  machines: { id: 'int', name: 'varchar(40)', line: 'varchar(10)', speed: 'decimal(8,2)', running: 'boolean', installed: 'date', seen: 'timestamp' },
  readings: { machine: 'varchar(20)', time: 'timestamp', line: 'varchar(10)', speed: 'double precision', temp: 'double precision', parts: 'int', ok: 'boolean' },
  faults: { machine_id: 'int', happened: 'timestamp', code: 'varchar(10)', minutes: 'int', note: 'varchar(40)' },
  assets: { id: 'int', tags: 'varchar(60)', limits: 'varchar(60)' },
};
/** What finds a row there, and how the rows of one partition are sorted. */
const KEYS = { machines: '(id)', readings: '((machine), time)) WITH CLUSTERING ORDER BY (time DESC', faults: '((machine_id), happened, code)', assets: '(id)' };
const TYPE = { 'double precision': 'double' }, SETS = { tags: 'set<text>', limits: 'map<text, int>' };

const at = (ms) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
const ago = (minutes) => at(Math.floor(Date.now() / 60000 - minutes) * 60000);
export const ROWS = {
  machines: [
    [1, 'Press A', 'L1', 120.5, true, '2024-01-15', '2026-03-01 08:30:00'], [2, 'press B', 'L1', 98.25, false, '2024-02-29', '2026-03-01 09:45:10'], [3, 'Mixer', 'L2', null, true, '2025-06-30', '2026-02-27 23:59:59'],
    [4, 'Oven_1', 'L2', 40, true, '2023-12-31', null], [5, 'Oven 2', null, 41.75, null, '2025-06-01', '2026-01-31 00:00:00'], [6, 'Pack', 'L3', 0, false, null, '2026-03-01 00:00:00'],
  ],
  readings: [
    ['press-1', '2026-02-26 22:10:00', 'L1', 91.5, 60.25, 14, true], ['oven', '2026-02-26 23:59:59', 'L2', null, 180.5, null, true], ['oven', '2026-02-27 00:00:00', 'L2', 12.25, 181, 3, false],
    ['press-2', '2026-02-27 09:30:00', 'L1', 77, 58.75, 11, true], ['Mixer', '2026-02-27 17:45:10', null, 33.5, null, 5, true],
    ['press-1', '2026-03-01 06:00:00', 'L1', 100.5, 61.5, 10, true], ['press-2', '2026-03-01 06:00:00', 'L1', 80.25, 59, 8, true], ['oven', '2026-03-01 06:00:00', 'L2', 20.75, 199.5, null, true],
    ['press-1', '2026-03-01 06:10:00', 'L1', 104, 62.25, 12, true], ['press-2', '2026-03-01 06:12:30', 'L1', null, 60.5, 9, false], ['press-1', '2026-03-01 06:20:00', 'L1', 98.75, null, 10, null],
    ['oven', '2026-03-01 06:25:00', 'L2', 21.5, 203.25, 2, true], ['Mixer', '2026-03-01 06:31:15', null, 45, 30.5, 6, true], ['press-1', '2026-03-01 07:00:00', 'L1', 110.25, 64, 15, true],
    ['oven', '2026-03-01 07:05:00', 'L2', 22, null, 4, false], ['press-2', '2026-03-01 07:15:00', 'L1', 79.5, 62.5, 8, true], ['press-1', '2026-03-01 07:59:59', 'L1', 90, 66.5, 12, false],
    ['press-1', '2026-03-02 09:00:00', 'L1', 95.25, 60, 11, true], ['oven', '2026-03-02 09:10:00', 'L2', 19.5, 210.75, 1, true], ['spare', '2026-03-02 10:00:00', 'L3', null, null, null, null],
    [`press-1`, ago(290), 'L1', 101.5, 63, 21, true], ['oven', ago(130), 'L2', 23.5, 190.25, 3, true], ['press-1', ago(50), 'L1', 105.75, 64.25, 17, true], ['press-2', ago(25), 'L1', 82.5, null, 6, false],
  ],
  faults: [
    [1, '2026-03-01 08:00:00', 'E10', 5, 'belt'], [1, '2026-03-01 08:20:00', 'E11', 15, null], [1, '2026-03-01 08:20:00', 'W01', 2, 'door open'], [2, '2026-02-28 10:05:00', 'E10', null, 'belt'],
    [3, '2026-02-27 11:00:00', 'W01', 60, 'Late shift'], [3, '2026-01-31 12:00:00', 'E10', 7, null], [9, '2025-12-31 23:00:00', 'X99', 1, 'no machine'],
  ],
  // A set and a map there, JSON in SQL.
  assets: [[1, '["big","new"]', '{"max":130,"min":10}'], [2, '["big_one","old"]', '{"max":90}'], [3, null, null]],
};

/** Without a name of its own, a result is called system.avg(cast(parts as double)) there and avg_cast_parts_as_double here. */
export const flat = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [/[([]/.test(k) ? k.replace(/system\./g, '').replace(/\W+/g, '_').replace(/^_|_$/g, '') : k, v]));
/** Hints that come with nearly every query. */
export const always = /^ALLOW FILTERING/;

export async function start({ stops }) {
  const at = process.env.PLC_NOSQL_CASSANDRA?.split(' ')[0]; if (!at) throw new Error('Set PLC_NOSQL_CASSANDRA to the address of a throwaway Cassandra.');
  const url = new URL(at), database = `plc_translate_${process.pid}`, conn = { type: 'cassandra', host: url.hostname, port: Number(url.port), username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) };
  const run = async (text, more) => { const r = await executeQuery({ ...conn, ...more }, text, { readOnly: false }); if (!r.success) throw new Error(`${r.error}\n${text}`); };
  await run(`CREATE KEYSPACE ${database} WITH replication = {'class': 'SimpleStrategy', 'replication_factor': 1}`);
  stops.push(() => run(`DROP KEYSPACE ${database}`));
  const value = (v, type) => (typeof v !== 'string' ? String(v) : /^[[{]/.test(v) ? `fromJson('${v}')` : `'${v.replaceAll("'", "''")}${type === 'timestamp' ? '+0000' : ''}'`);
  for (const [t, cols] of Object.entries(TABLES)) {
    await run(`CREATE TABLE ${t} (${Object.entries(cols).map(([c, x]) => `${c} ${SETS[c] ?? TYPE[x] ?? x.replace(/^varchar.*/, 'text').replace(/\(.*/, '')}`).join(', ')}, PRIMARY KEY ${KEYS[t]})`, { database });
    await run(`BEGIN UNLOGGED BATCH ${ROWS[t].map((r) => `INSERT INTO ${t} (${Object.keys(cols).join(', ')}) VALUES (${r.map((v, i) => value(v, Object.values(cols)[i])).join(', ')});`).join(' ')} APPLY BATCH`, { database });
  }
  return [{ ...conn, database }];
}
