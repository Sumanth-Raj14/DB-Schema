// The Redis key editor and slow log go through the connection's proxy, as the
// watch and the query editor do. The server's name resolves only at the proxy,
// so a request that skips the proxy cannot arrive. SSH takes the same route.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, rmSync } from 'node:fs';
import { freePort, startApp } from './helpers/gateServer.mjs';
import { startRespServer } from './helpers/respServer.mjs';

const PORT = await freePort();
const DB_PATH = join(tmpdir(), `plc-redis-hop-${process.pid}-${Date.now()}.db`);
let srv; let redis; let proxy; let id;
const dialled = [];

/** HTTP CONNECT proxy that knows one private name. */
function startProxy() {
  const server = net.createServer((client) => {
    client.on('error', () => {});
    client.once('data', (head) => {
      dialled.push(/^CONNECT (\S+)/.exec(head.toString('latin1'))?.[1]);
      const up = net.connect(redis.port, '127.0.0.1', () => {
        client.write('HTTP/1.1 200 Connection established\r\n\r\n');
        client.pipe(up).pipe(client);
      });
      up.on('error', () => client.destroy());
    });
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

const call = async (path, body) => {
  const r = await fetch(`http://127.0.0.1:${PORT}/api${path}`, {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  });
  return r.json();
};

before(async () => {
  redis = await startRespServer(new Map([['greeting', { type: 'string', value: 'hello' }]]));
  proxy = await startProxy();
  srv = await startApp({ PORT, DB_PATH, REQUIRE_AUTH: '', API_TOKEN: '', ALLOW_DB_WRITES: '1' });
  ({ id } = await call('/connections', {
    name: 'behind a proxy', type: 'redis', host: 'redis.internal.invalid', port: 6379,
    proxyType: 'http', proxyHost: '127.0.0.1', proxyPort: proxy.address().port,
  }));
});
after(async () => {
  srv?.kill();
  proxy?.close();
  await redis?.stop();
  for (const f of [DB_PATH, `${DB_PATH}-wal`, `${DB_PATH}-shm`]) if (existsSync(f)) { try { rmSync(f); } catch { /* locked */ } }
});

for (const body of [
  { op: 'keys' },
  { op: 'read', key: 'greeting' },
  { op: 'ttl', key: 'greeting', seconds: 60 },
  { op: 'slowlog' },
]) {
  test(`redis ${body.op} goes through the proxy`, async () => {
    const before = dialled.length;
    const out = await call('/data/redis', { connectionId: id, ...body });
    assert.equal(out.success, true, out.error);
    // Dialled twice: the tunnel probes the proxy before it forwards.
    assert.deepEqual([...new Set(dialled.slice(before))], ['redis.internal.invalid:6379']);
  });
}

test('a proxy that is down is named, not the Redis server', async () => {
  await new Promise((done) => proxy.close(done));
  const out = await call('/data/redis', { connectionId: id, op: 'keys' });
  assert.equal(out.success, false);
  assert.equal(out.diagnostics?.code, 'PROXY_FAILED');
  assert.match(out.error, /HTTP proxy at 127\.0\.0\.1/);
});
