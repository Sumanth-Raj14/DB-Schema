/**
 * sshTunnel.js — optional SSH tunnel for database connections.
 *
 * `buildTunnelConfig` is pure (unit-tested). `openTunnel` lazy-loads `ssh2`;
 * when the package is absent the import throws "Cannot find package", which the
 * error classifier surfaces as DRIVER_MISSING. Connections without SSH never
 * touch this module. Live path: scripts/verify-ssh.mjs (against ssh2's own server).
 */
import net from 'net';

export const sshEnabled = (conn) => !!(conn.sshEnabled ?? conn.ssh_enabled);

/** Build the ssh2 client config from a connection's SSH fields. Pure. */
export function buildTunnelConfig(conn) {
  const cfg = {
    host: conn.sshHost ?? conn.ssh_host,
    port: Number(conn.sshPort ?? conn.ssh_port) || 22,
    username: conn.sshUser ?? conn.ssh_user,
    readyTimeout: 15000,
  };
  const key = conn.sshPrivateKey ?? conn.ssh_private_key;
  const secret = conn.sshPassword ?? conn.ssh_password;
  if (key) {
    cfg.privateKey = key;
    // With a key, the one secret box holds its passphrase. ssh2 ignores it for an open key,
    // except a PuTTY one, which would then fail its integrity check.
    if (secret && !/^Encryption: none\s*$/m.test(key)) cfg.passphrase = secret;
  } else cfg.password = secret;
  return cfg;
}

/**
 * Open an SSH tunnel that forwards a fresh local port to the connection's
 * host:port through the bastion. Returns the local endpoint + a close().
 * @returns {Promise<{host:string, port:number, close:()=>void}>}
 */
export async function openTunnel(conn) {
  const ssh2 = await import('ssh2'); // throws DRIVER_MISSING-style error if absent
  const Client = ssh2.Client || (ssh2.default && ssh2.default.Client);
  const cfg = buildTunnelConfig(conn);
  const dstHost = conn.host;
  const dstPort = Number(conn.port) || 0;

  return new Promise((resolve, reject) => {
    const ssh = new Client();
    ssh.on('ready', () => {
      const server = net.createServer((sock) => {
        ssh.forwardOut('127.0.0.1', sock.remotePort || 0, dstHost, dstPort, (err, stream) => {
          if (err) { sock.destroy(); return; }
          sock.pipe(stream).pipe(sock);
        });
      });
      server.on('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        resolve({
          host: '127.0.0.1',
          port,
          close: () => { try { server.close(); } catch { /* noop */ } try { ssh.end(); } catch { /* noop */ } },
        });
      });
    });
    ssh.on('error', reject);
    ssh.connect(cfg);
  });
}
