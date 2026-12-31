/**
 * respServer.mjs — a minimal Redis-protocol server for tests.
 *
 * Redis has no official Windows build and no embeddable package that works
 * here, so the alternative to this is not testing the Redis driver's command
 * path at all. This speaks real RESP over a real socket, which is what the
 * driver actually talks to — it verifies MY code, and makes no claim to be
 * Redis itself.
 *
 * Supports the connection commands the driver needs, plus the per-type read and
 * edit commands the workbench issues: HGETALL/HSET/HDEL, LRANGE/LSET/LREM/
 * R?PUSH, SMEMBERS/SADD/SREM, ZRANGE/ZADD/ZREM, EXPIRE/PERSIST and SLOWLOG GET.
 * PSUBSCRIBE, PUBLISH and MONITOR push to the sockets that asked, as Redis does.
 * CLIENT LIST and KILL work on `opts.clients`; the caller of them is id 1.
 *
 * Value shapes in `data`: string → string; list → array; set → array (unique);
 * hash → object; zset → array of [member, score].
 */
import { createServer } from 'node:net';

const CRLF = '\r\n';
const simple = (s) => `+${s}${CRLF}`;
const bulk = (s) => (s === null ? `$-1${CRLF}` : `$${Buffer.byteLength(s)}${CRLF}${s}${CRLF}`);
const num = (n) => `:${n}${CRLF}`;
const err = (s) => `-ERR ${s}${CRLF}`;
const array = (items) => `*${items.length}${CRLF}${items.join('')}`;

/** Parse one RESP array command. Returns { args, rest } or null if incomplete. */
function parseCommand(buf) {
  const text = buf.toString('utf8');
  if (!text.startsWith('*')) return null;

  let i = text.indexOf(CRLF);
  if (i === -1) return null;
  const count = Number(text.slice(1, i));
  let pos = i + 2;
  const args = [];

  for (let n = 0; n < count; n++) {
    if (text[pos] !== '$') return null;
    const lenEnd = text.indexOf(CRLF, pos);
    if (lenEnd === -1) return null;
    const len = Number(text.slice(pos + 1, lenEnd));
    const start = lenEnd + 2;
    if (text.length < start + len + 2) return null;
    args.push(text.slice(start, start + len));
    pos = start + len + 2;
  }
  return { args, consumed: Buffer.byteLength(text.slice(0, pos)) };
}

/**
 * Start the server.
 * @param {Map<string,{type:string,value:any,ttl?:number}>} data
 */
export function startRespServer(data = new Map(), opts = {}) {
  const version = opts.version || '7.2.4';

  const sockets = new Set();
  const subscribers = new Map(); // socket → pattern
  const monitors = new Set();
  const glob = (pattern) => new RegExp(`^${String(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
  const publish = (channel, message) => {
    const to = [...subscribers].filter(([, pattern]) => glob(pattern).test(channel));
    for (const [socket, pattern] of to) socket.write(array(['pmessage', pattern, channel, message].map(bulk)));
    return to.length;
  };

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => { sockets.delete(socket); subscribers.delete(socket); monitors.delete(socket); });
    let buf = Buffer.alloc(0);

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const parsed = parseCommand(buf);
        if (!parsed) break;
        buf = buf.subarray(parsed.consumed);
        const cmd = String(parsed.args[0]).toUpperCase();
        // Real Redis keeps AUTH out of what a monitor sees; this one does not, so the app's own hiding is tested.
        for (const m of monitors) m.write(simple(`1700000000.000000 [0 127.0.0.1:1] ${parsed.args.map((a) => JSON.stringify(a)).join(' ')}`));
        if (cmd === 'MONITOR') { monitors.add(socket); socket.write(simple('OK')); }
        else if (cmd === 'PSUBSCRIBE') { subscribers.set(socket, parsed.args[1]); socket.write(array([bulk('psubscribe'), bulk(parsed.args[1]), num(1)])); }
        else if (cmd === 'PUBLISH') socket.write(num(publish(parsed.args[1], parsed.args[2])));
        else socket.write(respond(parsed.args));
      }
    });
    socket.on('error', () => { /* the client hung up */ });
  });

  /** Fetch or create a key with the given type and empty value. */
  function ensure(key, type, empty) {
    let e = data.get(key);
    if (!e || e.type !== type) { e = { type, value: empty }; data.set(key, e); }
    return e;
  }
  /** Resolve LRANGE/ZRANGE negative indices against the length. */
  function normRange(start, stop, len) {
    let s = start < 0 ? len + start : start;
    let e = stop < 0 ? len + stop : stop;
    if (s < 0) s = 0;
    if (e >= len) e = len - 1;
    return [s, e];
  }

  function respond(args) {
    const cmd = String(args[0] || '').toUpperCase();
    switch (cmd) {
      case 'HELLO':
        // node-redis v5 requires HELLO to succeed — it does NOT fall back to
        // RESP2 when the command errors, it gives up. The RESP2 reply is a flat
        // array of alternating key/value pairs.
        return array([
          bulk('server'), bulk('redis'),
          bulk('version'), bulk(version),
          bulk('proto'), num(2),
          bulk('id'), num(1),
          bulk('mode'), bulk('standalone'),
          bulk('role'), bulk('master'),
          bulk('modules'), array([]),
        ]);
      case 'CLIENT': {
        const sub = String(args[1] || '').toUpperCase();
        const clients = opts.clients || [];
        if (sub === 'ID') return num(1);
        if (sub === 'LIST') return bulk(clients.map((c) => Object.entries(c).map(([k, v]) => `${k}=${v}`).join(' ')).join('\n'));
        if (sub === 'KILL') {
          const at = clients.findIndex((c) => String(c.id) === String(args[3]));
          if (at >= 0) clients.splice(at, 1);
          return num(at >= 0 ? 1 : 0);
        }
        return simple('OK');
      }
      case 'AUTH':
      case 'SELECT':
        return simple('OK');
      case 'PING':
        return simple('PONG');
      case 'INFO':
        return bulk(['# Server', `redis_version:${version}`, 'connected_clients:3', 'used_memory:1048576',
          'total_commands_processed:100', 'keyspace_hits:3', 'keyspace_misses:1', ''].join(CRLF));
      case 'DBSIZE':
        return num(data.size);
      case 'SCAN': {
        // SCAN cursor [MATCH pattern] [COUNT n] — one batch, then cursor 0.
        const cursor = Number(args[1] || 0);
        let match = null;
        for (let i = 2; i < args.length; i++) {
          if (String(args[i]).toUpperCase() === 'MATCH') match = args[i + 1];
        }
        let keys = [...data.keys()];
        if (match) {
          const re = new RegExp(`^${String(match).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
          keys = keys.filter((k) => re.test(k));
        }
        if (cursor !== 0) return array([bulk('0'), array([])]);
        return array([bulk('0'), array(keys.map(bulk))]);
      }
      case 'TYPE': {
        const e = data.get(args[1]);
        return simple(e ? e.type : 'none');
      }
      case 'TTL': {
        const e = data.get(args[1]);
        return num(e?.ttl ?? -1);
      }
      case 'GET': {
        const e = data.get(args[1]);
        return bulk(e && e.type === 'string' ? String(e.value) : null);
      }
      case 'SET': {
        data.set(args[1], { type: 'string', value: args[2] });
        return simple('OK');
      }
      case 'DEL': {
        const had = data.delete(args[1]);
        return num(had ? 1 : 0);
      }

      /* ── hash ─────────────────────────────────────────────────────────── */
      case 'HGETALL': {
        const e = data.get(args[1]);
        const obj = (e && e.type === 'hash') ? e.value : {};
        return array(Object.entries(obj).flatMap(([f, v]) => [bulk(f), bulk(String(v))]));
      }
      case 'HSET': {
        const e = ensure(args[1], 'hash', {});
        let n = 0;
        for (let i = 2; i + 1 < args.length; i += 2) { if (!(args[i] in e.value)) n += 1; e.value[args[i]] = args[i + 1]; }
        return num(n);
      }
      case 'HDEL': {
        const e = data.get(args[1]);
        if (!e || e.type !== 'hash') return num(0);
        let n = 0;
        for (let i = 2; i < args.length; i += 1) if (args[i] in e.value) { delete e.value[args[i]]; n += 1; }
        return num(n);
      }

      /* ── list ─────────────────────────────────────────────────────────── */
      case 'LRANGE': {
        const e = data.get(args[1]);
        const arr = (e && e.type === 'list') ? e.value : [];
        const [start, stop] = normRange(Number(args[2]), Number(args[3]), arr.length);
        return array(arr.slice(start, stop + 1).map((v) => bulk(String(v))));
      }
      case 'RPUSH': {
        const e = ensure(args[1], 'list', []);
        for (let i = 2; i < args.length; i += 1) e.value.push(args[i]);
        return num(e.value.length);
      }
      case 'LPUSH': {
        const e = ensure(args[1], 'list', []);
        for (let i = 2; i < args.length; i += 1) e.value.unshift(args[i]);
        return num(e.value.length);
      }
      case 'LSET': {
        const e = data.get(args[1]);
        if (!e || e.type !== 'list') return err('no such key');
        const i = Number(args[2]);
        if (i < 0 || i >= e.value.length) return err('index out of range');
        e.value[i] = args[3];
        return simple('OK');
      }
      // Only the one script the workbench sends: change a list item while it still holds what was read.
      case 'EVAL': {
        if (!args[1].includes('LINDEX')) return err('unknown script');
        const [key, i, old, next, mode] = args.slice(3);
        const e = data.get(key);
        if (!e || e.type !== 'list' || e.value[Number(i)] !== old) return num(0);
        if (mode === 'remove') e.value.splice(Number(i), 1);
        else e.value[Number(i)] = next;
        return num(1);
      }
      case 'LREM': {
        const e = data.get(args[1]);
        if (!e || e.type !== 'list') return num(0);
        const count = Number(args[2]);
        const target = args[3];
        let removed = 0;
        e.value = e.value.filter((v) => {
          if (v === target && (count === 0 || removed < Math.abs(count))) { removed += 1; return false; }
          return true;
        });
        return num(removed);
      }

      /* ── set ──────────────────────────────────────────────────────────── */
      case 'SMEMBERS': {
        const e = data.get(args[1]);
        return array(((e && e.type === 'set') ? e.value : []).map((v) => bulk(String(v))));
      }
      case 'SADD': {
        const e = ensure(args[1], 'set', []);
        let n = 0;
        for (let i = 2; i < args.length; i += 1) if (!e.value.includes(args[i])) { e.value.push(args[i]); n += 1; }
        return num(n);
      }
      case 'SREM': {
        const e = data.get(args[1]);
        if (!e || e.type !== 'set') return num(0);
        let n = 0;
        for (let i = 2; i < args.length; i += 1) { const at = e.value.indexOf(args[i]); if (at !== -1) { e.value.splice(at, 1); n += 1; } }
        return num(n);
      }

      /* ── sorted set ───────────────────────────────────────────────────── */
      case 'ZRANGE': {
        const e = data.get(args[1]);
        const zs = (e && e.type === 'zset') ? [...e.value].sort((a, b) => a[1] - b[1]) : [];
        const withScores = args.some((a) => String(a).toUpperCase() === 'WITHSCORES');
        const [start, stop] = normRange(Number(args[2]), Number(args[3]), zs.length);
        const slice = zs.slice(start, stop + 1);
        return array(slice.flatMap(([m, sc]) => (withScores ? [bulk(String(m)), bulk(String(sc))] : [bulk(String(m))])));
      }
      case 'ZADD': {
        const e = ensure(args[1], 'zset', []);
        const score = Number(args[2]);
        const member = args[3];
        const at = e.value.findIndex(([m]) => m === member);
        if (at === -1) { e.value.push([member, score]); return num(1); }
        e.value[at][1] = score; return num(0);
      }
      case 'ZREM': {
        const e = data.get(args[1]);
        if (!e || e.type !== 'zset') return num(0);
        const at = e.value.findIndex(([m]) => m === args[2]);
        if (at === -1) return num(0);
        e.value.splice(at, 1); return num(1);
      }

      /* ── ttl and slowlog ──────────────────────────────────────────────── */
      case 'EXPIRE': {
        const e = data.get(args[1]);
        if (!e) return num(0);
        e.ttl = Number(args[2]); return num(1);
      }
      case 'PERSIST': {
        const e = data.get(args[1]);
        if (!e || e.ttl == null || e.ttl < 0) return num(0);
        delete e.ttl; return num(1);
      }
      case 'SLOWLOG': {
        if (String(args[1]).toUpperCase() === 'GET') {
          const log = opts.slowlog || [];
          return array(log.map((row) => array([
            num(row[0]), num(row[1]), num(row[2]),
            array((row[3] || []).map(bulk)),
            bulk(row[4] || ''), bulk(row[5] || ''),
          ])));
        }
        return simple('OK');
      }

      case 'QUIT':
        return simple('OK');
      default:
        return err(`unknown command ${cmd}`);
    }
  }

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        data,
        publish,
        watchers: () => subscribers.size + monitors.size,
        stop: () => new Promise((r) => { for (const socket of sockets) socket.destroy(); server.close(r); }),
      });
    });
  });
}
