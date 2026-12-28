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

/** Registered DNS-SD service names → connection type. No prototype: names come from the network. */
const SERVICES = {
  __proto__: null,
  _postgresql: 'postgresql', _mysql: 'mysql', _mongodb: 'mongodb', _redis: 'redis',
  '_ms-sql-s': 'mssql', _couchdb: 'couchdb', '_elasticsearch-http': 'elasticsearch',
};
const MDNS = { address: '224.0.0.251', port: 5353 };
const PTR = 12; const A = 1; const SRV = 33;

const serviceOf = (labels) => SERVICES[labels.at(-3)?.toLowerCase()];

function ask(questions) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(questions.length, 4);
  return Buffer.concat([head, ...questions.map(({ name, type }) => {
    const labels = name.map((l) => Buffer.concat([Buffer.from([Buffer.byteLength(l)]), Buffer.from(l)]));
    return Buffer.concat([...labels, Buffer.from([0, 0, type, 0x80, 1])]);   // 0x80: answer me directly
  })]);
}

export const buildQuery = (services = Object.keys(SERVICES)) => ask(services.map((s) => ({ name: [s, '_tcp', 'local'], type: PTR })));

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
    if (len > 63 || labels.length > 32 || at + 1 + len > buf.length) break;
    labels.push(buf.toString('utf8', at + 1, at + 1 + len));
    at += 1 + len;
  }
  throw new RangeError('bad name');
}

/** Records of a DNS answer, without those it withdraws. Throws RangeError on a malformed one. */
export function parseMessage(buf) {
  if (!(buf.readUInt8(2) & 0x80)) return [];   // a question; it may repeat answers its sender knows
  let at = 12;
  for (let i = buf.readUInt16BE(4); i > 0; i--) at = readName(buf, at).end + 4;
  const records = [];
  for (let i = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10); i > 0; i--) {
    const { labels, end } = readName(buf, at);
    const type = buf.readUInt16BE(end);
    const size = buf.readUInt16BE(end + 8);
    const data = end + 10;
    if (data + size > buf.length) throw new RangeError('record past the end');
    if (buf.readUInt32BE(end + 4) === 0) { /* time to live 0: this service is going away */ }
    else if (type === PTR) records.push({ type, name: labels, target: readName(buf, data).labels });
    else if (type === SRV) records.push({ type, name: labels, port: buf.readUInt16BE(data + 4), target: readName(buf, data + 6).labels });
    else if (type === A && size === 4) records.push({ type, name: labels, address: [...buf.subarray(data, data + 4)].join('.') });
    at = data + size;
  }
  return records;
}

const keyOf = (labels) => labels.join('\0').toLowerCase();

/**
 * What is still missing: a responder may send only the record it was asked for,
 * and the rest has to be asked in turn (RFC 6763, section 12).
 */
export function followUp(heard) {
  const known = new Set(heard.map((r) => `${r.type} ${keyOf(r.name)}`));
  const missing = new Map();
  for (const r of heard) {
    if (r.type === A || !serviceOf(r.type === PTR ? r.target : r.name)) continue;
    const type = r.type === PTR ? SRV : A;
    const key = `${type} ${keyOf(r.target)}`;
    if (!known.has(key) && r.target.every((l) => Buffer.byteLength(l) <= 63)) missing.set(key, { name: r.target, type });
  }
  // ponytail: 20 a round keeps the question in about one packet; more only matters
  // on a network with dozens of servers whose responders leave the details out.
  return missing.size ? ask([...missing.values()].slice(0, 20)) : null;
}

/** Turn the records heard into servers: PTR → SRV → A, else the sender's address. */
export function toServers(heard) {
  const addresses = new Map();
  for (const r of heard) {
    if (r.type !== A) continue;
    if (!addresses.has(keyOf(r.name))) addresses.set(keyOf(r.name), []);
    addresses.get(keyOf(r.name)).push(r.address);
  }
  const seen = new Set();
  const out = new Map();
  for (const r of heard) {
    if (r.type !== SRV) continue;
    const type = serviceOf(r.name);
    if (!type || !r.port) continue;
    // The same server heard again, or through another network card, is one server.
    const id = keyOf([...r.name, ...r.target, String(r.port)]);
    if (seen.has(id)) continue;
    seen.add(id);
    // A host may list addresses only it can reach (a container bridge, 127.0.1.1):
    // the one its answer came from is known to work.
    const listed = addresses.get(keyOf(r.target)) || [];
    const host = listed.includes(r.from) ? r.from : listed.find((a) => !a.startsWith('127.')) || r.from;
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
      const send = (q) => { if (q) s.send(q, to.port, to.address, () => {}); };
      send(query);
      // Multicast is not reliable, and details may be missing: ask again, twice.
      s.again = [1, 2].map((n) => setTimeout(() => { send(query); send(followUp(heard)); }, (n * waitMs) / 3));
    });
    return s;
  });
  await new Promise((r) => setTimeout(r, waitMs));
  for (const s of sockets) { s.again?.forEach(clearTimeout); try { s.close(); } catch { /* already closed */ } }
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
