/**
 * discovery.js — find database servers without being told where they are.
 *
 *   announced  servers that advertise themselves with Bonjour (mDNS / DNS-SD)
 *   local      engines listening on their usual port on this machine
 *
 * Neither signs in or sends anything to a database: the first asks the network's
 * multicast group, the second opens a TCP connection and closes it.
 */
import dgram from 'node:dgram';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { CATALOG } from '../src/utils/engineCatalog.js';

/** Registered DNS-SD service names → connection type. */
const SERVICES = {
  _postgresql: 'postgresql', _mysql: 'mysql', _mongodb: 'mongodb', _redis: 'redis',
  '_ms-sql-s': 'mssql', _couchdb: 'couchdb', '_elasticsearch-http': 'elasticsearch',
};
const MDNS = { address: '224.0.0.251', port: 5353 };
const PTR = 12; const A = 1; const SRV = 33;

export function buildQuery(services = Object.keys(SERVICES)) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(services.length, 4);
  return Buffer.concat([head, ...services.map((s) => {
    const labels = [s, '_tcp', 'local'].map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)]));
    return Buffer.concat([...labels, Buffer.from([0, 0, PTR, 0x80, 1])]);   // 0x80: answer me directly
  })]);
}

/** Read a possibly compressed name as labels (an instance label may hold dots). */
function readName(buf, at) {
  const labels = [];
  let end = null;
  for (let hops = 0; hops < 64;) {
    const len = buf.readUInt8(at);
    if (len === 0) return { labels, end: end ?? at + 1 };
    if ((len & 0xc0) === 0xc0) {
      end ??= at + 2;
      at = buf.readUInt16BE(at) & 0x3fff;
      hops += 1;
      continue;
    }
    if (labels.length > 32 || at + 1 + len > buf.length) break;
    labels.push(buf.toString('utf8', at + 1, at + 1 + len));
    at += 1 + len;
  }
  throw new RangeError('bad name');
}

/** Records of a DNS message. Throws RangeError on a malformed one. */
export function parseMessage(buf) {
  let at = 12;
  for (let i = buf.readUInt16BE(4); i > 0; i--) at = readName(buf, at).end + 4;
  const records = [];
  for (let i = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10); i > 0; i--) {
    const { labels, end } = readName(buf, at);
    const type = buf.readUInt16BE(end);
    const size = buf.readUInt16BE(end + 8);
    const data = end + 10;
    if (data + size > buf.length) throw new RangeError('record past the end');
    if (type === PTR) records.push({ type, name: labels, target: readName(buf, data).labels });
    else if (type === SRV) records.push({ type, name: labels, port: buf.readUInt16BE(data + 4), target: readName(buf, data + 6).labels });
    else if (type === A && size === 4) records.push({ type, name: labels, address: [...buf.subarray(data, data + 4)].join('.') });
    at = data + size;
  }
  return records;
}

const keyOf = (labels) => labels.join('\0').toLowerCase();

/** Turn the records heard into servers: PTR → SRV → A, else the sender's address. */
export function toServers(heard) {
  const addresses = new Map(heard.filter((r) => r.type === A).map((r) => [keyOf(r.name), r.address]));
  const out = new Map();
  for (const r of heard) {
    if (r.type !== SRV) continue;
    const type = SERVICES[r.name.at(-3)?.toLowerCase()];
    if (!type || !r.port) continue;
    const host = addresses.get(keyOf(r.target)) || r.from;
    out.set(`${type} ${host}:${r.port}`, { source: 'announced', type, name: r.name.slice(0, -3).join('.') || host, host, port: r.port });
  }
  return [...out.values()].slice(0, 200);
}

export async function announcedServers({ waitMs = 1500, to = MDNS, interfaces = null } = {}) {
  const from = interfaces ?? Object.values(networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);
  const heard = [];
  const query = buildQuery();
  // One socket per network card: a multicast query leaves through one card only.
  const sockets = from.map((address) => {
    const s = dgram.createSocket({ type: 'udp4' });
    s.on('error', () => { /* a card that went away or refuses multicast is skipped */ });
    s.on('message', (msg, peer) => {
      if (heard.length > 5000) return;
      try { heard.push(...parseMessage(msg).map((r) => ({ ...r, from: peer.address }))); } catch { /* not a DNS message */ }
    });
    s.bind(0, address, () => {
      try { s.setMulticastInterface(address); } catch { /* loopback */ }
      const ask = () => s.send(query, to.port, to.address, () => {});
      ask();
      s.again = setTimeout(ask, waitMs / 3);   // multicast is not reliable; ask twice
    });
    return s;
  });
  await new Promise((r) => setTimeout(r, waitMs));
  for (const s of sockets) { clearTimeout(s.again); try { s.close(); } catch { /* already closed */ } }
  return toServers(heard);
}

const listening = (host, port, timeout) => new Promise((resolve) => {
  const s = net.connect({ host, port });
  const done = (ok) => { s.destroy(); resolve(ok); };
  s.setTimeout(timeout, () => done(false));
  s.once('connect', () => done(true));
  s.once('error', () => done(false));
});

/** One entry per usual port: the first engine in the catalogue that uses it. */
export function usualPorts() {
  const byPort = new Map();
  for (const e of CATALOG) if (e.support === 'native' && e.port && !byPort.has(e.port)) byPort.set(e.port, { port: e.port, type: e.type, label: e.label });
  return [...byPort.values()];
}

export async function localServers({ ports = usualPorts(), host = '127.0.0.1', timeoutMs = 500 } = {}) {
  const found = await Promise.all(ports.map(async (p) => ((await listening(host, p.port, timeoutMs)) ? p : null)));
  return found.filter(Boolean).map((p) => ({ source: 'local', type: p.type, name: `${p.label} on this server`, host: 'localhost', port: p.port }));
}
