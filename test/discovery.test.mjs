// X3: servers announced over mDNS, and engines listening on this machine.
// The "network" is a UDP responder on loopback and the ports are injected, so
// no real server on this machine or network is ever contacted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import { once } from 'node:events';
import { announcedServers, buildQuery, localServers, parseMessage, toServers, usualPorts } from '../server/discovery.js';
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
