// Proxy tunnelling, exercised against real local proxies implemented in this
// file. A handshake that is one byte off still "connects" and then corrupts the
// first thing the driver reads, so these assert on actual bytes over a socket.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {
  buildProxyConfig, proxyEnabled, connectThroughProxy, openProxyTunnel,
} from '../server/proxyTunnel.js';

/** A stand-in database: greets, then echoes whatever it is sent. */
function startEchoServer() {
  const server = net.createServer((s) => {
    s.write('HELLO');
    s.on('data', (d) => s.write(Buffer.concat([Buffer.from('echo:'), d])));
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res(server)));
}

/** Minimal SOCKS5 proxy. `auth` demands username/password when set. */
function startSocks5(auth = null) {
  const server = net.createServer((c) => {
    let stage = 'greet';
    c.on('data', (d) => {
      if (stage === 'greet') {
        const methods = [...d.subarray(2, 2 + d[1])];
        if (auth) {
          if (!methods.includes(0x02)) { c.end(Buffer.from([0x05, 0xff])); return; }
          c.write(Buffer.from([0x05, 0x02]));
          stage = 'auth';
        } else {
          c.write(Buffer.from([0x05, 0x00]));
          stage = 'request';
        }
        return;
      }
      if (stage === 'auth') {
        const ulen = d[1];
        const user = d.subarray(2, 2 + ulen).toString();
        const plen = d[2 + ulen];
        const pass = d.subarray(3 + ulen, 3 + ulen + plen).toString();
        const ok = user === auth.user && pass === auth.pass;
        c.write(Buffer.from([0x01, ok ? 0x00 : 0x01]));
        if (!ok) { c.end(); return; }
        stage = 'request';
        return;
      }
      // Once piping, the pipe owns the data — this listener must stay out of it.
      if (stage === 'piping') return;
      // CONNECT: ver, cmd, rsv, atyp=3, len, host, port
      const len = d[4];
      const host = d.subarray(5, 5 + len).toString();
      const port = d.readUInt16BE(5 + len);
      const up = net.connect({ host, port }, () => {
        // Reply with a DOMAIN bound address, which is the awkward case to parse.
        const name = Buffer.from('bound.local');
        c.write(Buffer.concat([
          Buffer.from([0x05, 0x00, 0x00, 0x03, name.length]), name, Buffer.from([0x00, 0x00]),
        ]));
        c.pipe(up); up.pipe(c);
      });
      up.on('error', () => { c.write(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0])); c.end(); });
      stage = 'piping';
    });
    c.on('error', () => {});
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res(server)));
}

/** Minimal HTTP CONNECT proxy. `requireAuth` demands Basic credentials. */
function startHttpProxy(requireAuth = false) {
  const server = net.createServer((c) => {
    c.once('data', (d) => {
      const head = d.toString('latin1');
      const m = /^CONNECT ([^:]+):(\d+)/.exec(head);
      if (requireAuth && !/Proxy-Authorization: Basic /.test(head)) {
        c.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
        return;
      }
      if (!m) { c.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
      const up = net.connect({ host: m[1], port: Number(m[2]) }, () => {
        c.write('HTTP/1.1 200 Connection established\r\n\r\n');
        c.pipe(up); up.pipe(c);
      });
      up.on('error', () => c.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    });
    c.on('error', () => {});
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res(server)));
}

let echo;
before(async () => { echo = await startEchoServer(); });
after(() => echo?.close());

const dbPort = () => echo.address().port;

test('a connection is only proxied when a type and host are both set', () => {
  assert.equal(proxyEnabled({}), false);
  assert.equal(proxyEnabled({ proxy_type: 'socks5' }), false, 'a type with no host is not configured');
  assert.equal(proxyEnabled({ proxy_type: '', proxy_host: 'p' }), false);
  assert.equal(proxyEnabled({ proxy_type: 'socks5', proxy_host: 'p' }), true);
  assert.equal(proxyEnabled({ proxyType: 'HTTP', proxyHost: 'p' }), true, 'case and camelCase both work');
});

test('the config reads either casing and defaults the port per proxy kind', () => {
  assert.deepEqual(buildProxyConfig({ proxy_type: 'socks5', proxy_host: 'p', proxy_user: 'u', proxy_password: 's' }),
    { type: 'socks5', host: 'p', port: 1080, username: 'u', password: 's' });
  assert.equal(buildProxyConfig({ proxyType: 'http', proxyHost: 'p' }).port, 8080);
  assert.equal(buildProxyConfig({ proxyType: 'http', proxyHost: 'p', proxyPort: '3128' }).port, 3128);
  assert.throws(() => buildProxyConfig({ proxyType: 'ftp', proxyHost: 'p' }), /Unsupported proxy type/);
  assert.throws(() => buildProxyConfig({ proxyType: 'socks5' }), /proxy host is required/);
});

test('SOCKS5 without authentication reaches the server and passes bytes through', async () => {
  const proxy = await startSocks5();
  const cfg = { type: 'socks5', host: '127.0.0.1', port: proxy.address().port, username: '', password: '' };
  const { socket, leftover } = await connectThroughProxy(cfg, '127.0.0.1', dbPort());
  const greeting = await new Promise((res) => {
    if (leftover.length) return res(leftover);
    return socket.once('data', res);
  });
  assert.equal(greeting.toString(), 'HELLO', 'the DOMAIN bound address must be fully consumed');
  socket.write('ping');
  const back = await new Promise((res) => socket.once('data', res));
  assert.equal(back.toString(), 'echo:ping');
  socket.destroy(); proxy.close();
});

test('SOCKS5 with username and password authenticates, and reports a bad one', async () => {
  const proxy = await startSocks5({ user: 'u', pass: 'p' });
  const port = proxy.address().port;
  const good = { type: 'socks5', host: '127.0.0.1', port, username: 'u', password: 'p' };
  const { socket } = await connectThroughProxy(good, '127.0.0.1', dbPort());
  socket.destroy();

  const bad = { ...good, password: 'nope' };
  await assert.rejects(() => connectThroughProxy(bad, '127.0.0.1', dbPort()), /rejected the username or password/);

  const none = { ...good, username: '', password: '' };
  await assert.rejects(() => connectThroughProxy(none, '127.0.0.1', dbPort()), /rejected every authentication method/);
  proxy.close();
});

test('SOCKS5 surfaces a refusal from the proxy with a readable reason', async () => {
  const proxy = await startSocks5();
  const cfg = { type: 'socks5', host: '127.0.0.1', port: proxy.address().port, username: '', password: '' };
  // Port 1 is closed, so the proxy replies "connection refused" (code 5).
  await assert.rejects(() => connectThroughProxy(cfg, '127.0.0.1', 1), /connection refused/);
  proxy.close();
});

test('HTTP CONNECT works, with and without credentials', async () => {
  const open = await startHttpProxy(false);
  const cfg = { type: 'http', host: '127.0.0.1', port: open.address().port, username: '', password: '' };
  const { socket, leftover } = await connectThroughProxy(cfg, '127.0.0.1', dbPort());
  const greeting = await new Promise((res) => (leftover.length ? res(leftover) : socket.once('data', res)));
  assert.equal(greeting.toString(), 'HELLO');
  socket.destroy(); open.close();

  const secured = await startHttpProxy(true);
  const port = secured.address().port;
  await assert.rejects(
    () => connectThroughProxy({ type: 'http', host: '127.0.0.1', port, username: '', password: '' }, '127.0.0.1', dbPort()),
    /407/,
  );
  const ok = await connectThroughProxy(
    { type: 'http', host: '127.0.0.1', port, username: 'u', password: 'p' }, '127.0.0.1', dbPort(),
  );
  ok.socket.destroy();
  secured.close();
});

test('the tunnel hands back a local endpoint every driver can use unchanged', async () => {
  const proxy = await startSocks5();
  const tunnel = await openProxyTunnel({
    host: '127.0.0.1', port: dbPort(),
    proxy_type: 'socks5', proxy_host: '127.0.0.1', proxy_port: proxy.address().port,
  });
  assert.equal(tunnel.host, '127.0.0.1');
  assert.ok(tunnel.port > 0);

  const client = net.connect({ host: tunnel.host, port: tunnel.port });
  const greeting = await new Promise((res) => client.once('data', res));
  assert.equal(greeting.toString(), 'HELLO', 'bytes flow end to end through the local port');
  client.destroy();
  tunnel.close();
  proxy.close();
});

test('a proxy that is not there fails when the tunnel opens, not at the first query', async () => {
  await assert.rejects(() => openProxyTunnel({
    host: '127.0.0.1', port: dbPort(),
    proxy_type: 'socks5', proxy_host: '127.0.0.1', proxy_port: 1,
  }), /ECONNREFUSED|closed/i);
});

test('a proxied connection still needs a host and port of its own', async () => {
  await assert.rejects(
    () => openProxyTunnel({ proxy_type: 'socks5', proxy_host: '127.0.0.1', proxy_port: 1080 }),
    /needs a host and port/,
  );
});
