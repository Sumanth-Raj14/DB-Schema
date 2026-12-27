/**
 * proxyTunnel.js — reach a database through a SOCKS5 / SOCKS4a / HTTP proxy.
 *
 * Same seam as sshTunnel.js: open a local listener, forward everything through
 * the proxy to the real host:port, and hand the driver a local endpoint. Every
 * driver then works unchanged — none of them know what a proxy is.
 *
 * The handshakes are short, exact byte protocols, so they are implemented here
 * and tested against real local proxies rather than pulled in as a dependency.
 *
 * `buildProxyConfig` is pure. `openProxyTunnel` opens sockets.
 */
import net from 'net';

export const PROXY_TYPES = ['', 'socks5', 'socks4', 'http'];

export const proxyEnabled = (conn) =>
  PROXY_TYPES.includes(String(conn?.proxyType ?? conn?.proxy_type ?? '').toLowerCase())
  && !!String(conn?.proxyType ?? conn?.proxy_type ?? '').trim()
  && !!String(conn?.proxyHost ?? conn?.proxy_host ?? '').trim();

/** Pull the proxy fields off a connection row (snake_case) or a form body (camelCase). */
export function buildProxyConfig(conn) {
  const pick = (a, b) => conn?.[a] ?? conn?.[b];
  const type = String(pick('proxyType', 'proxy_type') || '').toLowerCase();
  if (!PROXY_TYPES.includes(type) || !type) throw new Error(`Unsupported proxy type "${type}"`);
  const host = String(pick('proxyHost', 'proxy_host') || '').trim();
  if (!host) throw new Error('A proxy host is required');
  const port = Number(pick('proxyPort', 'proxy_port')) || (type === 'http' ? 8080 : 1080);
  return {
    type,
    host,
    port,
    username: String(pick('proxyUser', 'proxy_user') || ''),
    password: String(pick('proxyPassword', 'proxy_password') || ''),
  };
}

/**
 * Incremental reader over a socket: `need(n)` resolves once n bytes have
 * arrived, `until(marker)` once a byte sequence has. A proxy reply can be split
 * across packets, so reading "the next 2 bytes" is never a single 'data' event.
 */
function makeReader(socket) {
  let buf = Buffer.alloc(0);
  let waiter = null;
  const check = () => {
    if (!waiter) return;
    if (waiter.kind === 'need' && buf.length >= waiter.n) {
      const out = buf.subarray(0, waiter.n);
      buf = buf.subarray(waiter.n);
      const { resolve } = waiter; waiter = null; resolve(out);
    } else if (waiter.kind === 'until') {
      const i = buf.indexOf(waiter.marker);
      if (i >= 0) {
        const out = buf.subarray(0, i + waiter.marker.length);
        buf = buf.subarray(i + waiter.marker.length);
        const { resolve } = waiter; waiter = null; resolve(out);
      }
    }
  };
  socket.on('data', (d) => { buf = Buffer.concat([buf, d]); check(); });
  const wait = (w) => new Promise((resolve, reject) => {
    waiter = { ...w, resolve };
    const fail = (err) => { waiter = null; reject(err instanceof Error ? err : new Error('Proxy closed the connection')); };
    socket.once('error', fail);
    socket.once('close', () => fail(new Error('Proxy closed the connection')));
    check();
  });
  return {
    need: (n) => wait({ kind: 'need', n }),
    until: (marker) => wait({ kind: 'until', marker: Buffer.from(marker) }),
    /** Whatever arrived but hasn't been consumed — must be replayed to the client. */
    rest: () => { const out = buf; buf = Buffer.alloc(0); return out; },
  };
}

const SOCKS5_ERRORS = {
  1: 'general failure', 2: 'connection not allowed', 3: 'network unreachable',
  4: 'host unreachable', 5: 'connection refused', 6: 'TTL expired',
  7: 'command not supported', 8: 'address type not supported',
};

async function socks5Handshake(socket, reader, cfg, host, port) {
  const auth = cfg.username ? Buffer.from([0x05, 2, 0x00, 0x02]) : Buffer.from([0x05, 1, 0x00]);
  socket.write(auth);
  const [ver, method] = await reader.need(2);
  if (ver !== 0x05) throw new Error('Not a SOCKS5 proxy');
  if (method === 0xff) throw new Error('The proxy rejected every authentication method offered');
  if (method === 0x02) {
    if (!cfg.username) throw new Error('The proxy requires a username and password');
    const u = Buffer.from(cfg.username, 'utf8');
    const p = Buffer.from(cfg.password, 'utf8');
    socket.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
    const reply = await reader.need(2);
    if (reply[1] !== 0x00) throw new Error('The proxy rejected the username or password');
  } else if (method !== 0x00) {
    throw new Error(`The proxy asked for an unsupported authentication method (0x${method.toString(16)})`);
  }

  // Always send the hostname (ATYP 0x03) and let the proxy resolve it — the
  // database name may only resolve on the proxy's side of the network.
  const h = Buffer.from(host, 'utf8');
  const req = Buffer.concat([
    Buffer.from([0x05, 0x01, 0x00, 0x03, h.length]), h,
    Buffer.from([(port >> 8) & 0xff, port & 0xff]),
  ]);
  socket.write(req);

  const head = await reader.need(4);
  if (head[1] !== 0x00) throw new Error(`Proxy refused the connection: ${SOCKS5_ERRORS[head[1]] || `code ${head[1]}`}`);
  // Consume the bound address so the first database byte isn't eaten with it.
  const atyp = head[3];
  if (atyp === 0x01) await reader.need(4 + 2);
  else if (atyp === 0x04) await reader.need(16 + 2);
  else if (atyp === 0x03) { const [len] = await reader.need(1); await reader.need(len + 2); }
  else throw new Error(`Proxy replied with an unknown address type ${atyp}`);
}

async function socks4Handshake(socket, reader, cfg, host, port) {
  const user = Buffer.from(cfg.username || '', 'utf8');
  const isIp = net.isIPv4(host);
  // SOCKS4a: an invalid 0.0.0.x address means "the hostname follows".
  const addr = isIp ? Buffer.from(host.split('.').map(Number)) : Buffer.from([0, 0, 0, 1]);
  const parts = [Buffer.from([0x04, 0x01, (port >> 8) & 0xff, port & 0xff]), addr, user, Buffer.from([0x00])];
  if (!isIp) parts.push(Buffer.from(host, 'utf8'), Buffer.from([0x00]));
  socket.write(Buffer.concat(parts));

  const reply = await reader.need(8);
  if (reply[1] !== 0x5a) throw new Error(`Proxy refused the connection (SOCKS4 code ${reply[1]})`);
}

async function httpConnect(socket, reader, cfg, host, port) {
  const target = `${host}:${port}`;
  const lines = [`CONNECT ${target} HTTP/1.1`, `Host: ${target}`];
  if (cfg.username) {
    const cred = Buffer.from(`${cfg.username}:${cfg.password}`, 'utf8').toString('base64');
    lines.push(`Proxy-Authorization: Basic ${cred}`);
  }
  socket.write(`${lines.join('\r\n')}\r\n\r\n`);

  const head = (await reader.until('\r\n\r\n')).toString('latin1');
  const status = /^HTTP\/\d\.\d (\d{3})([^\r\n]*)/.exec(head);
  if (!status) throw new Error('The proxy did not reply with an HTTP response');
  if (status[1] !== '200') throw new Error(`Proxy refused the connection: ${status[1]}${status[2] || ''}`);
}

/** Dial the real host:port through the proxy and resolve the connected socket. */
export function connectThroughProxy(cfg, host, port) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: cfg.host, port: cfg.port });
    socket.setTimeout(15000, () => { socket.destroy(new Error('Timed out talking to the proxy')); });
    socket.once('error', reject);
    socket.once('connect', async () => {
      const reader = makeReader(socket);
      try {
        if (cfg.type === 'socks5') await socks5Handshake(socket, reader, cfg, host, port);
        else if (cfg.type === 'socks4') await socks4Handshake(socket, reader, cfg, host, port);
        else await httpConnect(socket, reader, cfg, host, port);
        socket.setTimeout(0);
        socket.removeAllListeners('error');
        socket.removeAllListeners('close');
        resolve({ socket, leftover: reader.rest() });
      } catch (err) {
        socket.destroy();
        reject(err);
      }
    });
  });
}

/**
 * Open a local listener that forwards every connection through the proxy.
 * Mirrors openTunnel's contract so withConn can treat both the same way.
 * @returns {Promise<{host:string, port:number, close:()=>void}>}
 */
export async function openProxyTunnel(conn) {
  const cfg = buildProxyConfig(conn);
  const host = String(conn.host || '');
  const port = Number(conn.port) || 0;
  if (!host || !port) throw new Error('A proxied connection needs a host and port');

  // Fail fast: prove the proxy works now, rather than at the first query.
  const probe = await connectThroughProxy(cfg, host, port);
  probe.socket.destroy();

  const server = net.createServer((client) => {
    connectThroughProxy(cfg, host, port)
      .then(({ socket, leftover }) => {
        // Anything the proxy sent past its own reply belongs to the database.
        if (leftover?.length) client.write(leftover);
        client.pipe(socket);
        socket.pipe(client);
        const kill = () => { socket.destroy(); client.destroy(); };
        socket.on('error', kill);
        client.on('error', kill);
      })
      .catch(() => client.destroy());
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  return {
    host: '127.0.0.1',
    port: server.address().port,
    close: () => { try { server.close(); } catch { /* already closed */ } },
  };
}
