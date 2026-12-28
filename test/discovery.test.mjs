// X3: servers announced over mDNS, and engines listening on this machine.
// The "network" is a UDP responder on loopback and the ports are injected, so
// no real server on this machine or network is ever contacted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import { once } from 'node:events';
import { announcedServers, buildQuery, followUp, localServers, parseMessage, toServers, usualPorts } from '../server/discovery.js';
import { needsAdmin } from '../server/auth.js';

const label = (s) => Buffer.concat([Buffer.from([Buffer.byteLength(s)]), Buffer.from(s)]);
const u16 = (n) => Buffer.from([n >> 8, n & 255]);
/** A reply the way real responders send it: PTR, SRV and A, with compressed names. */
function reply({ service = '_postgresql', instance = 'Shop DB v1.2', port = 6543, ip = [10, 0, 0, 7], host: hostName = 'box' } = {}) {
  const parts = [Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 2])];
  const at = () => parts.reduce((n, b) => n + b.length, 0);
  const ptr = (n) => u16(0xc000 | n);
  const rr = (type, data) => Buffer.concat([u16(type), u16(1), Buffer.from([0, 0, 0, 120]), u16(data.length), data]);
  const svc = at();
  parts.push(label(service), label('_tcp'), label('local'), Buffer.from([0]));
  const inst = at() + 10;
  parts.push(rr(12, Buffer.concat([label(instance), ptr(svc)])));
  const host = at() + 2 + 10 + 6;
  parts.push(ptr(inst), rr(33, Buffer.concat([u16(0), u16(0), u16(port), label(hostName), ptr(svc + service.length + 1 + 5)])));
  if (ip) parts.push(ptr(host), rr(1, Buffer.from(ip)));
  else parts[0][11] = 1;
  return Buffer.concat(parts);
}

test('a server that announces itself is found with its name, address and port', async () => {
  const net4 = dgram.createSocket('udp4');
  net4.bind(0, '127.0.0.1');
  await once(net4, 'listening');
  let asked = 0;
  net4.on('message', (msg, from) => {
    if (!msg.equals(buildQuery())) return;
    asked += 1;
    net4.send(Buffer.from('noise'), from.port, from.address);
    net4.send(reply(), from.port, from.address);
    net4.send(reply({ service: '_redis', instance: 'cache', port: 6400, ip: null, host: 'other' }), from.port, from.address);
    net4.send(reply({ service: '_printer', instance: 'Office', port: 515 }), from.port, from.address);
  });
  const found = await announcedServers({ waitMs: 300, interfaces: ['127.0.0.1'], to: { address: '127.0.0.1', port: net4.address().port } });
  net4.close();
  assert.ok(asked >= 1);
  assert.deepEqual(found, [
    { source: 'announced', type: 'postgresql', name: 'Shop DB v1.2', host: '10.0.0.7', port: 6543 },
    { source: 'announced', type: 'redis', name: 'cache', host: '127.0.0.1', port: 6400 },
  ], 'answers to repeats are merged, a printer is not a database, and a missing address is the sender');
});

test('the query is well formed, and a broken or looping message is refused, not followed', () => {
  assert.equal(buildQuery(['_redis']).toString('latin1').includes('_redis'), true);
  assert.deepEqual(parseMessage(buildQuery()), []);
  const good = reply();
  for (let n = 0; n < good.length; n++) {
    try { toServers(parseMessage(good.subarray(0, n))); } catch (e) { assert.ok(e instanceof RangeError, `${n}: ${e}`); }
  }
  const loop = Buffer.concat([Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]), u16(0xc00c)]);
  assert.throws(() => parseMessage(loop), RangeError);
});

test('a goodbye, a question and an odd service name are not servers', () => {
  const found = (msg) => toServers(parseMessage(msg).map((r) => ({ ...r, from: '10.0.0.9' }))).length;
  assert.equal(found(reply()), 1);
  // 'x' is the time to live reply() writes: 120 seconds.
  assert.equal(found(Buffer.from(reply().toString('latin1').replaceAll('\0\0\0x', '\0\0\0\0'), 'latin1')), 0, 'time to live 0 withdraws a record');
  const question = reply();
  question[2] = 0;
  assert.equal(found(question), 0, 'a question may repeat what its sender knows');
  for (const service of ['constructor', '__proto__']) assert.equal(found(reply({ service })), 0, service);
});

const PTR = 12; const SRV = 33; const A = 1;
const service = [['Shop', '_mysql', '_tcp', 'local'], ['box', 'local']];
const srv = (from, port = 3306) => ({ type: SRV, name: service[0], port, target: service[1], from });
const addr = (address, from) => ({ type: A, name: service[1], address, from });

test('of several addresses, the one the answer came from is used, and one server is listed once', () => {
  const hosts = (heard) => toServers(heard).map((s) => s.host);
  assert.deepEqual(hosts([srv('10.0.0.7'), addr('10.0.0.7'), addr('172.17.0.1')]), ['10.0.0.7']);
  assert.deepEqual(hosts([srv('10.0.0.7'), addr('127.0.1.1')]), ['10.0.0.7'], 'its own loopback is of no use here');
  assert.deepEqual(hosts([srv('10.0.0.7'), addr('10.0.0.8')]), ['10.0.0.8'], 'announced on behalf of another host');
  assert.deepEqual(hosts([srv('10.0.0.7'), addr('10.0.0.7'), srv('10.1.0.7'), addr('10.1.0.7')]), ['10.0.0.7'], 'heard on two network cards');
  assert.deepEqual(hosts([srv('10.0.0.7'), srv('10.0.0.7', 3307)]).length, 2);
});

test('details a responder leaves out are asked for, one step at a time', () => {
  const asks = (heard) => followUp(heard)?.toString('latin1') ?? null;
  const ptr = { type: PTR, name: service[0].slice(1), target: service[0] };
  assert.ok(asks([ptr]).endsWith('\x04Shop\x06_mysql\x04_tcp\x05local\0\0\x21\x80\x01'), 'where is it?');
  assert.ok(asks([ptr, srv('10.0.0.7')]).endsWith('\x03box\x05local\0\0\x01\x80\x01'), 'at which address?');
  assert.equal(asks([ptr, srv('10.0.0.7'), addr('10.0.0.7')]), null, 'nothing is missing');
  assert.equal(asks([{ ...ptr, target: ['Office', '_printer', '_tcp', 'local'] }]), null, 'not a database');
  assert.equal(asks([{ ...ptr, target: ['\ufffd'.repeat(40), ...service[0].slice(1)] }]), null, 'a name too long to ask about');
});

test('an engine listening on this machine is found; a closed port is not', async () => {
  const srv = net.createServer((s) => s.destroy()).listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const open = srv.address().port;
  const shut = net.createServer().listen(0, '127.0.0.1');
  await once(shut, 'listening');
  const closed = shut.address().port;
  shut.close();
  await once(shut, 'close');
  const found = await localServers({ ports: [{ port: open, type: 'mysql', label: 'MySQL' }, { port: closed, type: 'redis', label: 'Redis' }] });
  srv.close();
  assert.deepEqual(found, [{ source: 'local', type: 'mysql', name: 'MySQL on this server', host: 'localhost', port: open }]);
});

test('each usual port is tried once, and looking around is for administrators', () => {
  const ports = usualPorts();
  assert.equal(new Set(ports.map((p) => p.port)).size, ports.length);
  assert.equal(ports.find((p) => p.port === 3306).type, 'mysql');
  assert.equal(needsAdmin('GET', '/api/discover'), true);
});
