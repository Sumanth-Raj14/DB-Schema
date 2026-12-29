/**
 * Redis commands and SQL. Redis has keys and no tables, so this rests on the
 * usual naming: the hash `machines:5` is the row of the table machines whose id
 * is 5. Whatever is not one key, or the keys of one name, is refused.
 */
import { No, parts } from './translatePlain.js';
import { ident } from './translateFromMongo.js';
import { redisArgs } from './drivers/nosql.js';

const no = (what) => { throw new No(what); };
const word = (v) => (/^[^\s"'\\]+$/.test(v) ? v : JSON.stringify(String(v)));
const glob = (v) => v.replace(/[*?[\]\\]/g, '\\$&');

export function toRedis(q, say) {
  if (q.union) no('UNION');
  if (q.joins.length) no('JOIN');
  if (!q.from?.table) no('a query without a table');
  if (q.distinct || q.having || q.offset) no(q.distinct ? 'DISTINCT' : q.having ? 'HAVING' : 'OFFSET');
  const t = q.from.table, cols = q.from.cols && [...q.from.cols.keys()], own = cols?.includes('key') && cols.includes('value'), id = own ? 'key' : 'id';
  const set = cols?.includes('member') && cols.every((c) => ['id', 'member', 'score'].includes(c)), bare = (e) => (e.is === 'cast' ? bare(e.a) : e), isId = (e) => bare(e).is === 'col' && bare(e).name === id, text = (e) => (bare(e).is === 'lit' && bare(e).v !== null ? String(bare(e).v) : no('a key that is not a fixed value'));
  const key = (v) => word(own ? v : `${t}:${v}`);
  let ids, pattern;
  for (const e of parts(q.where)) {
    if (ids || pattern) no('several conditions: Redis finds a row by its key alone');
    if (e.is === 'cmp' && e.op === '=' && isId(e.a)) ids = [text(e.b)];
    else if (e.is === 'in' && e.list && !e.not && isId(e.a)) ids = e.list.map(text);
    else if (e.is === 'like' && !e.not && !e.any && isId(e.a) && /^[^%_\\]*%$/.test(e.pattern)) pattern = `${own ? '' : `${t}:`}${glob(e.pattern.slice(0, -1))}*`;
    else no('this condition: Redis finds a row by its key alone, and has no index to look for a value');
  }
  const { select } = q, count = select.length === 1 && select[0].e?.is === 'agg' && select[0].e.name === 'count' && !select[0].e.a;
  if ((q.grouped || q.group.length) && !(count && !q.group.length)) no('totals and groups');
  const names = select.every((s) => s.star) ? undefined : count ? [] : select.map((s) => (s.e?.is === 'col' ? s.e.name : no('something other than a column')));
  if (set) {
    const at = word(ids ? (ids.length === 1 ? `${t}:${ids[0]}` : no('several sets at once')) : cols.includes('id') ? no('all sets at once') : t), scored = cols.includes('score');
    if (count) return { text: `${scored ? 'ZCARD' : 'SCARD'} ${at}`, fields: ['result'] };
    if (!scored) { if (q.order.length || q.limit !== undefined) no('ORDER BY in a set'); if (names?.join() !== 'member') no('columns besides the member'); return { text: `SMEMBERS ${at}`, fields: ['value'] }; }
    const [o] = q.order, by = o && (o.e ?? select[o.at]?.e)?.name;
    if (by && by !== 'score') no('another order than that of the score');
    if (names && names.some((n) => n === 'id')) no('the column id beside the members');
    return { text: `${o?.desc ? 'ZREVRANGE' : 'ZRANGE'} ${at} 0 ${q.limit === undefined ? -1 : q.limit - 1}${names?.join() === 'member' ? '' : ' WITHSCORES'}`, fields: names?.join() === 'member' ? ['value'] : names };
  }
  say(own ? `The keys of ${t} are taken to be in the column key.` : `Each row of ${t} is taken to be a hash called ${t}:<id>, with a field for each column.`);
  if (ids) {
    const keys = ids.map(key).join(' ');
    if (count) return { text: `EXISTS ${keys}`, fields: ['result'] };
    if (own) {
      const [n] = names?.length === 1 ? names : no('several columns of a key: Redis reads the value, the type and the time to live one by one');
      if (n === 'value') return { text: `${ids.length > 1 ? 'MGET' : 'GET'} ${keys}`, fields: [ids.length > 1 ? 'value' : 'result'] };
      return { text: `${{ ttl: 'TTL', type: 'TYPE' }[n] ?? no(`the column ${n}`)} ${ids.length > 1 ? no('several keys at once') : keys}`, fields: ['result'] };
    }
    if (ids.length > 1) no('several rows at once: Redis reads one hash with each command');
    if (!cols) say(`The columns of ${t} are not known here, so its keys are taken for hashes. For a set, a list or a text use SMEMBERS, LRANGE or GET.`);
    if (!names || (cols && names.length === cols.length)) return { text: `HGETALL ${keys}` };
    return names.length === 1 ? { text: `HGET ${keys} ${word(names[0])}`, fields: ['result'] } : { text: `HMGET ${keys} ${names.map(word).join(' ')}` };
  }
  if (count) no('counting keys');
  if (q.limit !== undefined) no('LIMIT');
  if (q.order.length) say.hint('Redis gives the keys in no order.');
  if (names?.join() !== id) say('Redis gives the names of the keys. Read each with HGETALL, or GET for a text.');
  return { text: `SCAN ${word(pattern ?? (own ? no('all keys at once: write a pattern') : `${glob(t)}:*`))}` };
}

const quote = (v) => (/^-?(0|[1-9]\d{0,14})$/.test(v) ? v : `'${v.replaceAll("'", "''")}'`);
const isId = (s) => /^\d+$|^[0-9a-f-]{16,}$/i.test(s);

export function fromRedis(source, _given, say) {
  const args = redisArgs(source), cmd = args[0]?.toUpperCase() ?? no('nothing'), [k, ...more] = args.slice(1), flag = (f) => args.slice(2).some((a) => a.toUpperCase() === f);
  /** user:1 → user with id 1; user:1:orders → user_orders with user_id 1. */
  const place = (key = no(`${cmd} without a key`)) => {
    const names = [], where = [], p = key.split(':');
    const inside = p.slice(1, -1).some(isId);
    p.forEach((s, i) => { if (i && (isId(s) || (i === p.length - 1 && !inside))) where.push([i === p.length - 1 ? 'id' : `${p[i - 1]}_id`, s]); else names.push(s); });
    if (!names.every((n) => /^[\w.-]+$/.test(n))) no(`the key ${key}`);
    return { table: ident(names.join('_')), where: where.map(([c, v]) => `${ident(c)} = ${quote(v)}`), id: where.at(-1)?.[1] };
  };
  const from = ({ table, where }, extra = []) => { const w = [...where, ...extra]; return `FROM ${table}${w.length ? ` WHERE ${w.join(' AND ')}` : ''}`; };
  const hash = () => { say(`The hash ${k} is taken to be one row of a table, with a column for each field.`); return place(k); };
  const member = (what) => { say(`${what} ${k} is taken to be a table with a row for each member.`); return place(k); };
  const holder = (key) => (key.includes(':') ? ident(key.split(':')[0]) : 'keys');
  const value = (column, keys) => { if (new Set(keys.map(holder)).size > 1) no('keys of several names at once'); say(`The keys are taken to be in a table ${holder(keys[0])} with the columns key and value.`); return `SELECT ${column} FROM ${holder(keys[0])} WHERE key ${keys.length > 1 ? `IN (${keys.map((x) => `'${x.replaceAll("'", "''")}'`).join(', ')})` : `= '${keys[0].replaceAll("'", "''")}'`}`; };
  const int = (v) => (/^-?\d+$/.test(v ?? '') ? Number(v) : no(`${cmd} with ${v ?? 'nothing'}`));
  const window = (a, b) => { const [lo, hi] = [int(a), int(b)]; if (lo < 0 || hi < -1) no('places counted from the end'); return `${hi === -1 ? '' : ` LIMIT ${Math.max(0, hi - lo + 1)}`}${lo ? ` OFFSET ${lo}` : ''}`; };
  const bound = (v, less) => { const open = v.startsWith('('), n = open ? v.slice(1) : v; return /^[-+]?inf$/i.test(n) ? [] : Number.isFinite(Number(n)) ? [`score ${less ? '<' : '>'}${open ? '' : '='} ${n}`] : no(`the score ${v}`); };
  const scored = flag('WITHSCORES') ? 'member, score' : 'member', back = flag('REV') || /^ZREV/.test(cmd), sort = back ? 'ORDER BY score DESC, member DESC' : 'ORDER BY score, member';
  const setOf = (word1) => { say('Each set is taken to be the rows of one id in a table with the column member.'); return [k, ...more].map((x) => `SELECT member ${from(place(x))}`).join(` ${word1} `); };
  switch (cmd) {
    case 'GET': case 'MGET': return value('value', [k ?? no(`${cmd} without a key`), ...more]);
    case 'TTL': return value('ttl', [k]);
    case 'TYPE': return value('type', [k]);
    case 'EXISTS': { const p = [k, ...more].map(place); if (p.some((x) => x.table !== p[0].table || x.where.length !== 1)) no('EXISTS of these keys'); say(`Each key is taken to be one row of ${p[0].table}.`); return `SELECT COUNT(*) AS result FROM ${p[0].table} WHERE ${p.length > 1 ? `id IN (${p.map((x) => quote(x.id)).join(', ')})` : p[0].where[0]}`; }
    case 'HGETALL': return `SELECT * ${from(hash())}`;
    case 'HGET': return `SELECT ${ident(more[0] ?? no('HGET without a field'))} ${from(hash())}`;
    case 'HMGET': return `SELECT ${more.map(ident).join(', ')} ${from(hash())}`;
    case 'HEXISTS': return `SELECT COUNT(${ident(more[0])}) AS result ${from(hash())}`;
    case 'SCAN': case 'KEYS': {
      const pattern = cmd === 'KEYS' || !/^\d+$/.test(k) ? k : more[more.findIndex((x) => /^match$/i.test(x)) + 1] ?? no('SCAN without a pattern'), m = /^([\w.-]+):(.*)$/.exec(pattern) ?? no('all keys at once: write a pattern such as user:*');
      if (/[?[\]\\:]/.test(m[2]) || !m[2].includes('*')) no(`the pattern ${pattern}`);
      say(`Each key is taken to be one row of ${m[1]}, and what comes after the colon its id.`);
      return `SELECT id FROM ${ident(m[1])}${m[2] === '*' ? '' : ` WHERE CAST(id AS TEXT) LIKE '${m[2].replace(/[%_]/g, '\\$&').replaceAll('*', '%').replaceAll("'", "''")}'`}`;
    }
    case 'SMEMBERS': return `SELECT member ${from(member('The set'))}`;
    case 'SCARD': return `SELECT COUNT(*) AS result ${from(member('The set'))}`;
    case 'SISMEMBER': return `SELECT COUNT(*) AS result ${from(member('The set'), [`member = '${(more[0] ?? '').replaceAll("'", "''")}'`])}`;
    case 'SINTER': return setOf('INTERSECT');
    case 'SUNION': return setOf('UNION');
    case 'SDIFF': return setOf('EXCEPT');
    case 'LRANGE': { const p = place(k); say(`The list ${k} is taken to be a table with the columns position, from 0, and value.`); return `SELECT value ${from(p)} ORDER BY position${window(...more)}`; }
    case 'LLEN': { const p = place(k); say(`The list ${k} is taken to be a table with a row for each value.`); return `SELECT COUNT(*) AS result ${from(p)}`; }
    case 'ZCARD': return `SELECT COUNT(*) AS result ${from(member('The sorted set'))}`;
    case 'ZSCORE': return `SELECT score ${from(member('The sorted set'), [`member = '${(more[0] ?? '').replaceAll("'", "''")}'`])}`;
    case 'ZCOUNT': return `SELECT COUNT(*) AS result ${from(member('The sorted set'), [...bound(more[0] ?? '', false), ...bound(more[1] ?? '', true)])}`;
    case 'ZRANGE': case 'ZREVRANGE': if (flag('BYSCORE') || flag('BYLEX')) no('ZRANGE by score or by text: write ZRANGEBYSCORE'); return `SELECT ${scored} ${from(member('The sorted set'))} ${sort}${window(more[0], more[1])}`;
    case 'ZRANGEBYSCORE': case 'ZREVRANGEBYSCORE': {
      const [a, b] = back ? [more[1], more[0]] : more, l = more.findIndex((x) => /^limit$/i.test(x));
      return `SELECT ${scored} ${from(member('The sorted set'), [...bound(a ?? '', false), ...bound(b ?? '', true)])} ${sort}${l > 0 ? ` LIMIT ${int(more[l + 2])}${int(more[l + 1]) ? ` OFFSET ${int(more[l + 1])}` : ''}` : ''}`;
    }
    default: return no(cmd);
  }
}
