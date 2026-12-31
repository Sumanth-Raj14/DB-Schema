#!/usr/bin/env node
// Network mode: the workbench on this PC's network address, so another PC can
// open it in a browser. `npm run lan`, or option 9 in start.bat.
//
// What makes it safe to put on a network:
//  - it runs the server's existing web mode (server/webMode.js): one server
//    serving the BUILT app (dist/) and the API, which refuses to start
//    network-facing without sign-in. The Vite dev server is never put on the
//    network: it also serves raw files from the project folder —
//    data/connections.db, the app store holding saved connections and sign-in
//    sessions, among them.
//  - sign-in is required (REQUIRE_AUTH=1). The owner account can be created
//    only from this PC's own browser (http://localhost:<port>); after that
//    nobody signs themselves up, and the owner adds people from the Users panel.
//  - the API accepts the page's LAN Origin only while sign-in is on.
//  - databases stay read-only unless you also start with ALLOW_DB_WRITES=1.
//  - the SQL editor shows who else has a saved script open (COLLAB=0 turns it off).
//  - plain http unless asked: `npm run lan -- --https` makes a certificate and keeps
//    it in data/tls (ignored by git), or TLS_CERT and TLS_KEY name your own.
import { spawn, spawnSync } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { ensureCert } from './selfCert.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const UI_PORT = process.env.UI_PORT || '5175';

export function lanAddresses(ifaces = networkInterfaces()) {
  return Object.values(ifaces).flat()
    .filter((a) => a && (a.family === 'IPv4' || a.family === 4) && !a.internal)
    .map((a) => a.address);
}

// ponytail: by adapter name. WSL, Hyper-V's default switch and Docker get a new
// address at every restart, which must not replace the certificate each time.
export const lastingAddresses = (ifaces = networkInterfaces()) => lanAddresses(Object.fromEntries(
  Object.entries(ifaces).filter(([name]) => !/^(vEthernet \((WSL|Default Switch)|docker|br-|veth)/i.test(name))));

/** The environment --https adds: the app's own certificate, unless one is named already. */
export function httpsEnv(env, dataDir, ifaces = networkInterfaces()) {
  if (env.TLS_CERT && env.TLS_KEY) return { env: {}, notes: ['--https: using the certificate named by TLS_CERT and TLS_KEY.'] };
  const c = ensureCert(join(dataDir, 'tls'), lanAddresses(ifaces), lastingAddresses(ifaces));
  return {
    env: { TLS_CERT: c.certPath, TLS_KEY: c.keyPath },
    notes: [
      'Encrypted, with a certificate this app made itself. Browsers do not know it, so every',
      'computer (this one too) first shows a warning such as "Your connection is not private".',
      'Check in the browser that the certificate\'s SHA-256 fingerprint is this one, then choose',
      'Advanced and continue:',
      `  ${c.fingerprint}`,
      ...(c.made ? ['It was made just now (first time, new network address or old one running out): a',
        'computer that accepted an earlier one is warned again.'] : []),
      `It is kept with its private key in ${join(dataDir, 'tls')}; give the key to nobody.`,
    ],
  };
}

if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  const VITE = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  console.log('Building the app (the network is served the build, never the project folder)…');
  const build = spawnSync(process.execPath, [VITE, 'build', '--logLevel', 'warn'], { cwd: ROOT, stdio: 'inherit' });
  if (build.status !== 0) { console.error('The build failed, so nothing was put on the network.'); process.exit(build.status || 1); }

  const https = process.argv.includes('--https')
    ? httpsEnv(process.env, process.env.APP_DATA_DIR || join(ROOT, 'data')) : { env: {}, notes: [] };
  const env = { ...process.env, ...https.env, WEB_MODE: '1', HOST: '0.0.0.0', PORT: UI_PORT, REQUIRE_AUTH: '1', COLLAB: process.env.COLLAB ?? '1' };
  const server = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, stdio: 'inherit', env });
  server.on('exit', (code) => { process.exitCode = code ?? 0; });
  process.on('SIGINT', () => { if (server.exitCode === null) server.kill(); process.exit(0); });

  const scheme = env.TLS_CERT && env.TLS_KEY ? 'https' : 'http';
  const urls = lanAddresses().map((ip) => `${scheme}://${ip}:${UI_PORT}`);
  console.log('\nOpen the workbench from another PC on this network:');
  for (const u of urls.length ? urls : ['(no network address found — is this PC connected?)']) console.log(`  ${u}`);
  console.log(`On this PC: ${scheme}://localhost:${UI_PORT}  (first time: create the owner account here)`);
  if (https.notes.length) console.log(`\n${https.notes.join('\n')}\n`);
  console.log('Sign-in is required. If another PC cannot connect, allow Node.js through Windows Defender Firewall for the network type this PC is on (Private or Public).');
  console.log(process.env.ALLOW_DB_WRITES === '1' ? 'Databases are WRITABLE (ALLOW_DB_WRITES=1).\n' : 'Databases are read-only.\n');
}
