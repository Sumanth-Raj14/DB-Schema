/**
 * redisTypeOps.js — read and edit each Redis type correctly.
 *
 * "Redis support" that only does GET/SET covers one of the six types. The
 * others — hash, list, set, sorted set, stream — each have their own commands
 * AND their own reply SHAPE, and the shapes are where a naive client goes
 * wrong:
 *
 *   HGETALL   a FLAT array [field, value, field, value, …], not an object
 *   ZRANGE …WITHSCORES  [member, score, member, score, …], scores as strings
 *   LRANGE    an ordered array; position IS the identity, so an edit is LSET i
 *   SMEMBERS  unordered; there is no "third element" to edit, only add/remove
 *
 * A per-type editor that treated a hash reply as a list would show every other
 * cell as a value under the wrong field. So this owns two things per type: the
 * command to read it, and how to turn the raw reply into a structure — plus the
 * commands to apply one edit. Pure: no socket here.
 */

export const REDIS_TYPES = ['string', 'list', 'set', 'hash', 'zset', 'stream', 'none'];

/** The command that reads a whole value of this type. */
export function readCommand(type, key) {
  switch (type) {
    case 'string': return ['GET', key];
    case 'list': return ['LRANGE', key, '0', '-1'];
    case 'set': return ['SMEMBERS', key];
    case 'hash': return ['HGETALL', key];
    case 'zset': return ['ZRANGE', key, '0', '-1', 'WITHSCORES'];
    case 'stream': return ['XRANGE', key, '-', '+'];
    case 'ReJSON-RL': return ['JSON.GET', key];
    default: throw new Error(`Cannot read a key of type "${type}".`);
  }
}

/**
 * Turn a raw RESP reply into a structure the editor can render.
 *
 * @returns for hash/zset an array of {field/member, value/score}; for
 *   list/set an array of items; for string the string.
 */
export function parseValue(type, raw) {
  switch (type) {
    case 'string': return raw === null || raw === undefined ? null : String(raw);
    case 'list': return (raw || []).map(String);
    case 'set': return (raw || []).map(String);
    case 'hash': return pairsToEntries(raw, 'field', 'value');
    case 'zset': {
      // Alternating member, score. Scores come back as strings; keep them as
      // numbers where they parse, because a zset editor sorts and steps by them.
      const entries = pairsToEntries(raw, 'member', 'score');
      return entries.map((e) => ({ member: e.member, score: numericScore(e.score) }));
    }
    case 'stream': return parseStream(raw);
    default: return raw;
  }
}

/** A flat [a, b, a, b, …] array → [{k:a, v:b}, …]. The Redis reply shape. */
function pairsToEntries(flat, kName, vName) {
  const out = [];
  const arr = flat || [];
  for (let i = 0; i + 1 < arr.length; i += 2) {
    out.push({ [kName]: String(arr[i]), [vName]: arr[i + 1] === null ? null : String(arr[i + 1]) });
  }
  return out;
}

function numericScore(s) {
  const n = Number(s);
  return Number.isFinite(n) ? n : s;
}

/** A stream reply: [ [id, [field, value, …]], … ]. */
function parseStream(raw) {
  return (raw || []).map((entry) => {
    const [id, fields] = entry;
    return { id: String(id), fields: pairsToEntries(fields, 'field', 'value') };
  });
}

// A list position changed only while it still holds what was read there. A script runs alone on the
// server, so nothing can be pushed or popped between the look and the change. A delete marks the
// item and removes the mark: removing by value would take the first of two equal items.
const LIST_ITEM_IF_SAME = `if redis.call('LINDEX', KEYS[1], ARGV[1]) ~= ARGV[2] then return 0 end
redis.call('LSET', KEYS[1], ARGV[1], ARGV[3])
if ARGV[4] == 'remove' then redis.call('LREM', KEYS[1], 1, ARGV[3]) end
return 1`;

/**
 * The commands to apply one edit, per type.
 *
 * `edit` shape depends on the type:
 *   string  { value }
 *   hash    { field, value }  or { field, remove:true }
 *   list    { index, value }  or { push:'left'|'right', value }; with `old`, the value
 *           read at `index`, the one command answers 0 and changes nothing if it has moved
 *   set     { member, remove?:true }
 *   zset    { member, score } or { member, remove:true }
 *
 * A missing key is not special-cased: HSET, RPUSH, SADD and ZADD all create the
 * key, which is what a user adding the first element expects.
 */
export function editCommands(type, key, edit) {
  if (!key) throw new Error('A key is required.');
  switch (type) {
    case 'string':
      return [['SET', key, str(edit.value)]];
    case 'hash':
      if (edit.remove) return [['HDEL', key, req(edit.field, 'field')]];
      return [['HSET', key, req(edit.field, 'field'), str(edit.value)]];
    case 'list': {
      if (edit.push === 'left') return [['LPUSH', key, str(edit.value)]];
      if (edit.push === 'right') return [['RPUSH', key, str(edit.value)]];
      // Editing in place: a list element's identity is its position, so LSET.
      // There is no "delete element i"; the Redis idiom is a sentinel + LREM,
      // which is surprising, so it is spelled out rather than hidden.
      const marker = edit.marker || `__DELETED__${Date.now()}`;   // ponytail: caller passes a fixed marker in tests
      const next = edit.remove ? marker : str(edit.value);
      if (edit.old !== undefined) {
        return [['EVAL', LIST_ITEM_IF_SAME, '1', key, idx(edit.index), str(edit.old), next, edit.remove ? 'remove' : 'set']];
      }
      const set = ['LSET', key, idx(edit.index), next];
      return edit.remove ? [set, ['LREM', key, '1', marker]] : [set];
    }
    case 'set':
      if (edit.remove) return [['SREM', key, str(edit.member)]];
      return [['SADD', key, str(edit.member)]];
    case 'zset':
      if (edit.remove) return [['ZREM', key, str(edit.member)]];
      return [['ZADD', key, scoreStr(edit.score), str(edit.member)]];
    default:
      throw new Error(`Editing a "${type}" is not supported.`);
  }
}

/** Set a key's time-to-live, or clear it. */
export function ttlCommand(key, seconds) {
  if (seconds === null || seconds === undefined || seconds === '' || Number(seconds) <= 0) {
    return ['PERSIST', key];
  }
  const n = Math.floor(Number(seconds));
  if (!Number.isFinite(n)) throw new Error('TTL must be a number of seconds.');
  return ['EXPIRE', key, String(n)];
}

/* ── SLOWLOG ───────────────────────────────────────────────────────────── */

/**
 * Parse `SLOWLOG GET` into readable entries.
 *
 * The reply is deeply nested and positional:
 *   [ [id, timestamp, micros, [arg, …], clientAddr, clientName], … ]
 * Reading it by index is exactly the kind of thing that is wrong until it is
 * tested, so this is a function with a test rather than inline in a component.
 */
export function parseSlowlog(raw) {
  return (raw || []).map((e) => ({
    id: Number(e[0]),
    at: new Date(Number(e[1]) * 1000).toISOString(),
    micros: Number(e[2]),
    ms: Math.round(Number(e[2]) / 1000 * 100) / 100,
    command: (e[3] || []).map(String).join(' '),
    client: e[4] ? String(e[4]) : null,
    clientName: e[5] ? String(e[5]) : null,
  })).sort((a, b) => b.micros - a.micros);
}

/* ── helpers ───────────────────────────────────────────────────────────── */

function str(v) { return v === null || v === undefined ? '' : String(v); }
function req(v, what) { if (v === null || v === undefined || v === '') throw new Error(`A ${what} is required.`); return String(v); }
function idx(i) {
  const n = Math.floor(Number(i));
  if (!Number.isFinite(n) || n < 0) throw new Error('A list index must be a non-negative number.');
  return String(n);
}
function scoreStr(s) {
  const n = Number(s);
  if (!Number.isFinite(n)) throw new Error('A sorted-set score must be a number.');
  return String(n);
}
