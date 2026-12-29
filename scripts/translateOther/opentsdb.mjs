/** OpenTSDB for scripts/verify-translate-other.mjs: PLC_TS_OPENTSDB as in verify-timeseries.mjs. */
import { executeQuery } from '../../server/drivers.js';

const T0 = Math.floor(Date.now() / 36e5) * 36e5 - 72e5, at = (s) => new Date(T0 + s * 1000).toISOString().slice(0, 19).replace('T', ' '), sec = (s) => T0 / 1000 + s;
const wave = (i, k) => Math.round((60 + 25 * i + 20 * Math.sin((k + i * 7) / 3)) * 100) / 100, MACHINES = [['press-1', 'L1'], ['press-2', 'L1'], ['oven', 'L2']];
export const TABLES = { 'plant.speed': { time: 'timestamp', machine: 'varchar(20)', line: 'varchar(10)', value: 'double precision' } };
export const ROWS = { 'plant.speed': MACHINES.flatMap(([m, l], i) => Array.from({ length: 60 }, (_, k) => [at(k * 60), m, l, wave(i, k)]).filter((_, k) => m !== 'oven' || k < 20 || k > 40)) };

const t = '"plant.speed"', m = 'plant.speed', range = `time >= '${at(0)}' AND time < '${at(3600)}'`, span = `start=${sec(0)}&end=${sec(3599)}`, pg = (sql) => ({ from: 'postgresql', sql });
export const cases = [
  `SELECT * FROM ${t} WHERE ${range}`, `SELECT time, value FROM ${t} WHERE ${range} AND machine = 'press-1' AND line = 'L1' ORDER BY time`, `SELECT machine, max(value) FROM ${t} WHERE ${range} GROUP BY machine`, `SELECT count(*) FROM ${t} WHERE ${range}`, `SELECT sum(value) FROM ${t} WHERE ${range} AND line = 'L1'`,
  `SELECT date_bin('10 minutes', time, '2000-01-01') AS h, line, min(value) FROM ${t} WHERE ${range} GROUP BY 1, 2`, `SELECT date_trunc('hour', time) AS h, machine, line, avg(value) FROM ${t} WHERE ${range} GROUP BY 1, 2, 3`, `SELECT date_trunc('minute', time) AS h, sum(value) FROM ${t} WHERE ${range} AND machine IN ('press-1', 'press-2') GROUP BY 1`,
  `SELECT date_bin('15 minutes', time, '2000-01-01') AS h, max(value) FROM ${t} WHERE ${range} AND machine LIKE 'press%' GROUP BY 1`, `SELECT machine, count(*) FROM ${t} WHERE ${range} AND line <> 'L2' GROUP BY machine`, `SELECT machine, line, avg(value) FROM ${t} WHERE time > now() - interval '3 hours' GROUP BY machine, line`,
].map(pg);
export const queries = [
  `${span}&m=none:${m}`, `${span}&m=none:${m}{machine=press-1}`, `${span}&m=none:10m-avg:${m}`, `${span}&m=zimsum:10m-sum:${m}{line=*}`, `${span}&m=mimmax:1h-max:${m}`, `${span}&m=mimmin:15m-min:${m}{machine=press-1|oven}`, `${span}&m=zimsum:10m-count:${m}{line=*}{machine=wildcard(press*)}`, `${span}&m=sum:10m-avg:${m}{line=L1}`, `${span}&m=avg:1h-avg:${m}{line=*}{machine=not_literal_or(press-2)}`, `${span}&m=zimsum:${m}{line=L1}`, `${span}&m=zimsum:10m-sum:${m}{}{machine=regexp(^o.*)}`, `start=3h-ago&m=none:${m}{line=L2}`,
  JSON.stringify({ start: sec(0), end: sec(3599), queries: [{ aggregator: 'mimmax', metric: m, downsample: '30m-max', filters: [{ type: 'literal_or', tagk: 'line', filter: 'L1', groupBy: true }] }] }),
  ...[`${span}&m=sum:rate:10m-avg:${m}`, `${span}&m=sum:10m-avg-zero:${m}`, `${span}&m=sum:${m}&m=avg:${m}`].map((sql) => ({ sql, refuse: true })),
];

export async function start({ sleep }) {
  const url = new URL(process.env.PLC_TS_OPENTSDB ?? (() => { throw new Error('PLC_TS_OPENTSDB is not set.'); })()), conn = { type: 'opentsdb', host: url.hostname, port: Number(url.port) };
  const points = ROWS[m].map(([time, machine, line, value]) => ({ metric: m, timestamp: Date.parse(`${time.replace(' ', 'T')}Z`) / 1000, value, tags: { machine, line } }));
  for (let i = 0; i < points.length; i += 40) { const r = await fetch(new URL('/api/put?details', url), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(points.slice(i, i + 40)) }); if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 300)}`); }
  for (let i = 0; ; i++) { const r = await executeQuery(conn, `${span}&m=none:${m}`); if (r.rows?.length === points.length) break; if (i > 120) throw new Error(`${r.rows?.length ?? r.error} of ${points.length} samples`); await sleep(500); }
  return [conn];
}
export const flat = ({ metric: _, ...row }) => row;
/** Without the tags that all series of a group happen to share, which it shows besides those it groups by: a hint says so. */
export function rows(list, text) {
  const q = text.startsWith('{') ? JSON.parse(text).queries[0] : undefined, [how, , braces = ''] = q ? [q.aggregator] : /m=(\w+):([^{&]*)(?:\{([^}]*)\})?/.exec(text).slice(1);
  const by = q ? q.filters.filter((f) => f.groupBy).map((f) => f.tagk) : braces.split(',').map((x) => x.split('=')[0]);
  return how === 'none' ? list : list.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !(k in TABLES[m]) || ['time', 'value', ...by].includes(k))));
}
export const always = /^Each metric is read as a table|^OpenTSDB also shows the tags/;
export const sorted = () => false;
