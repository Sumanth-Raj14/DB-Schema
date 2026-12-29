/** Redis for scripts/verify-translate-other.mjs: PLC_NOSQL_REDIS5 or PLC_NOSQL_REDIS8 as in verify-nosql.mjs, a throwaway server without data. */
import { redisArgs } from '../../server/drivers/nosql.js';

const pg = (sql) => ({ from: 'postgresql', sql });
export const cases = [
  'SELECT * FROM machines WHERE id = 1', 'SELECT name FROM machines WHERE id = 2', 'SELECT name, line, speed FROM machines WHERE id = 3', 'SELECT count(*) FROM machines WHERE id = 4', 'SELECT count(*) FROM machines WHERE id IN (1, 2, 99)', 'SELECT id FROM machines', 'SELECT id FROM machines ORDER BY id', "SELECT value FROM config WHERE key = 'config:site'", "SELECT value FROM config WHERE key IN ('config:site', 'config:shift name')", "SELECT type FROM config WHERE key = 'config:site'", "SELECT ttl FROM config WHERE key = 'config:site'", "SELECT count(*) FROM config WHERE key = 'config:nothing'",
  'SELECT member FROM tags WHERE id = 1', 'SELECT count(*) FROM tags WHERE id = 2', 'SELECT member, score FROM board ORDER BY score DESC LIMIT 2', 'SELECT member FROM board ORDER BY score', 'SELECT count(*) FROM board',
].map(pg).concat(["SELECT * FROM machines WHERE line = 'L1'", 'SELECT count(*) FROM machines', 'SELECT avg(speed) FROM machines', 'SELECT * FROM machines m JOIN faults f ON f.machine_id = m.id', 'SELECT * FROM machines WHERE id IN (1, 2)', 'SELECT name FROM machines WHERE id = 1 AND running'].map((sql) => ({ ...pg(sql), refuse: true })));
export const queries = [
  'HGETALL machines:1', 'HGET machines:2 name', 'hget machines:3 speed', 'HMGET machines:1 name line', 'HEXISTS machines:3 speed', 'EXISTS machines:1', 'EXISTS machines:1 machines:2 machines:99', 'SCAN machines:*', 'KEYS machines:1*', 'SCAN 0 MATCH faults:* COUNT 100', 'GET config:site', 'GET "config:shift name"', 'MGET config:site "config:shift name"', 'TYPE config:site', 'TTL config:site',
  'SMEMBERS tags:1', 'SCARD tags:1', 'SISMEMBER tags:1 old', 'SISMEMBER tags:1 none', 'SINTER tags:1 tags:2', 'SUNION tags:1 tags:2', 'SDIFF tags:1 tags:2', 'LRANGE queue:1 0 -1', 'LRANGE queue:1 1 2', 'LLEN queue:1', 'ZCARD board', 'ZSCORE board press-1', 'ZCOUNT board 10 (30', 'ZRANGE board 0 -1 WITHSCORES', 'ZRANGE board 0 1', 'ZREVRANGE board 0 1 WITHSCORES', 'ZRANGEBYSCORE board (10 +inf WITHSCORES', 'ZRANGEBYSCORE board -inf 40 LIMIT 1 2', 'ZREVRANGEBYSCORE board +inf 15',
  ...['DBSIZE', 'KEYS *', 'INFO', 'LRANGE queue:1 -2 -1', 'SET a 1', 'DEL machines:1'].map((sql) => ({ sql, refuse: true })),
];
export const TABLES = {
  machines: { id: 'int', name: 'varchar(40)', line: 'varchar(10)', speed: 'decimal(8,2)', running: 'boolean', installed: 'date' },
  faults: { id: 'int', machine_id: 'int', code: 'varchar(10)' },
  config: { key: 'varchar(40)', type: 'varchar(10)', ttl: 'int', value: 'varchar(40)' },
  tags: { id: 'int', member: 'varchar(20)' }, queue: { id: 'int', position: 'int', value: 'varchar(20)' }, board: { member: 'varchar(20)', score: 'decimal(8,2)' },
};
export const ROWS = {
  machines: [[1, 'Press A', 'L1', 120.5, true, '2024-01-15'], [2, 'press "B"', 'L1', 98.25, false, '2024-02-29'], [3, 'Mixer', 'L2', null, true, '2025-06-30'], [4, 'Oven', null, 40, true, '2023-12-31'], [11, 'Belt', 'L1', 7, false, null]],
  faults: [[1, 1, 'E10'], [2, 3, 'W01']],
  config: [['config:site', 'string', -1, 'north'], ['config:shift name', 'string', -1, 'early shift']],
  tags: [[1, 'new'], [1, 'old'], [1, 'big one'], [2, 'old']], queue: [[1, 0, 'a'], [1, 1, 'b'], [1, 2, 'c'], [1, 3, 'd']], board: [['press-1', 40], ['press-2', 10], ['oven', 30.5], ['mixer', 15]],
};

export async function start({ stops }) {
  const address = process.env.PLC_NOSQL_REDIS5 ?? process.env.PLC_NOSQL_REDIS8 ?? process.env.PLC_NOSQL_REDIS; if (!address) throw new Error('PLC_NOSQL_REDIS5 or PLC_NOSQL_REDIS8 is not set: redis://:password@host:port of an empty throwaway server.');
  const url = new URL(address.split(/\s+/)[0]), client = (await import('redis')).createClient({ url: url.href, RESP: 2 }); client.on('error', () => {}); await client.connect();
  if (await client.sendCommand(['DBSIZE'])) { client.destroy(); throw new Error(`${url.host} is not empty. Nothing was changed.`); }
  const made = [], put = async (...a) => { made.push(a[1]); await client.sendCommand(a.map(String)); };
  stops.push(async () => { await client.sendCommand(['DEL', ...new Set(made)]); client.destroy(); });
  for (const t of ['machines', 'faults']) for (const r of ROWS[t]) await put('HSET', `${t}:${r[0]}`, ...Object.keys(TABLES[t]).flatMap((c, i) => (r[i] === null ? [] : [c, typeof r[i] === 'boolean' ? Number(r[i]) : r[i]])));
  for (const [k, , , v] of ROWS.config) await put('SET', k, v);
  for (const [i, m] of ROWS.tags) await put('SADD', `tags:${i}`, m);
  for (const [i, , v] of ROWS.queue) await put('RPUSH', `queue:${i}`, v);
  for (const [m, s] of ROWS.board) await put('ZADD', 'board', s, m);
  return [{ type: 'redis', host: url.hostname, port: Number(url.port), username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) }];
}
/** An answer as SQL would give it: Redis has no names for what it returns, and one row for each field of a hash. */
export function rows(list, text) {
  const [cmd, , ...more] = redisArgs(text), up = cmd.toUpperCase();
  if (up === 'HGETALL') return [Object.fromEntries(list.map((r) => [r.field, r.value]))];
  if (up === 'HMGET') return [Object.fromEntries(list.map((r, i) => [more[i], r.value]))];
  if (up === 'SCAN' || up === 'KEYS') return (up === 'KEYS' || 'key' in (list[0] ?? {}) ? list.map((r) => r.key ?? r.value) : JSON.parse(list[1].value)).map((k) => ({ id: k.split(':')[1] }));
  const name = { HGET: more[0], GET: 'value', MGET: 'value', TYPE: 'type', TTL: 'ttl', SMEMBERS: 'member', SINTER: 'member', SUNION: 'member', SDIFF: 'member', LRANGE: 'value', ZSCORE: 'score' }[up] ?? (/^Z(REV)?RANGE/.test(up) ? 'member' : undefined);
  return list.map(({ '#': _, ...r }) => (name ? ('result' in r ? { [name]: r.result } : 'member' in r ? r : { [name]: r.value }) : r));
}
export const sorted = (text) => /^(Z(REV)?RANGE|LRANGE)/i.test(text);
export const always = /\b(is|are) taken to be\b/;
