/**
 * verify-ssl.mjs — prove the TLS modes are actually different guarantees.
 *
 * The unit tests prove the right OPTIONS are built. Only a real TLS handshake
 * proves the options mean what the names promise, and the three claims worth
 * proving are precisely the ones that are easy to get subtly wrong:
 *
 *   require      connects to a server whose certificate it cannot verify
 *   verify-ca    REFUSES that same server without the CA, accepts it with one
 *   verify-full  REFUSES a certificate issued for a DIFFERENT hostname, even
 *                though the CA is trusted and verify-ca is perfectly happy
 *
 * That last pair is the whole point. A verify-ca that quietly also checked the
 * hostname, or a verify-full that quietly did not, would pass every unit test
 * and every casual manual check.
 *
 * Builds a throwaway CA, a server certificate for "localhost", and a second
 * certificate for a name the server is NOT reachable by. Runs an embedded
 * PostgreSQL with TLS on port 55442. Requires openssl on PATH; skips with a
 * clear message when it is absent. Never touches the user's server on 5432.
 */
import EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, appendFileSync, chmodSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let failures = 0;
// embedded-postgres has an exit hook that ends an unfinished run with 0.
process.on('exit', () => { if (failures) process.exitCode = 1; });
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'ssl-'));
const PORT = 55442;
let pg = null;

// This machine has OPENSSL_CONF pointing at a file a PostgreSQL ODBC installer
// left behind and then removed, which makes every openssl invocation fail with
// an error about the CONFIG rather than about the command. A minimal config of
// our own is written below and pointed at explicitly, so the script does not
// depend on whatever the host happens to have.
const openssl = (args) => execFileSync('openssl', args, {
  cwd: dir,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, OPENSSL_CONF: p('openssl.cnf') },
});
const p = (f) => join(dir, f);

/** A CA, a server cert for `localhost`, and a decoy cert for another name. */
function makeCerts() {
  writeFileSync(p('openssl.cnf'), [
    '[req]',
    'distinguished_name = dn',
    'prompt = no',
    '[dn]',
    'CN = placeholder',
    '',
  ].join('\n'));
  openssl(['genrsa', '-out', 'ca.key', '2048']);
  openssl(['req', '-x509', '-new', '-nodes', '-key', 'ca.key', '-sha256', '-days', '2',
    '-out', 'ca.crt', '-subj', '/CN=Test CA',
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);

  const issue = (name, cn) => {
    openssl(['genrsa', '-out', `${name}.key`, '2048']);
    openssl(['req', '-new', '-key', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${cn}`]);
    // extendedKeyUsage=serverAuth is required. OpenSSL 3 rejects a leaf without
    // it as an "unsuitable certificate purpose" — which reads as a verification
    // failure, and made the verify-full test below pass for the wrong reason.
    writeFileSync(p(`${name}.ext`), [
      `subjectAltName=DNS:${cn}`,
      'basicConstraints=CA:FALSE',
      'keyUsage=digitalSignature,keyEncipherment',
      'extendedKeyUsage=serverAuth',
      '',
    ].join('\n'));
    openssl(['x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.crt', '-CAkey', 'ca.key',
      '-CAcreateserial', '-out', `${name}.crt`, '-days', '2', '-sha256',
      '-extfile', `${name}.ext`]);
  };
  // The name the server is actually reachable by...
  issue('server', 'localhost');
  // ...and one it is not. Serving this is how verify-full gets tested.
  issue('decoy', 'not-the-right-host.example');
}

/** Point PostgreSQL at a certificate and restart it. */
async function serveCert(which) {
  const conf = join(dir, 'pgdata', 'postgresql.conf');
  const base = readFileSync(conf, 'utf8').replace(/^ssl.*$/gm, '');
  writeFileSync(conf, base);
  appendFileSync(conf,
    `\nssl = on\nssl_cert_file = '${p(which + '.crt').replace(/\\/g, '/')}'\n`
    + `ssl_key_file = '${p(which + '.key').replace(/\\/g, '/')}'\n`);
  await pg.stop();
  await pg.start();
}

/** Try one connection and report only whether it worked. */
async function tryConnect(extra, executeQuery) {
  const conn = {
    type: 'postgresql', host: 'localhost', port: PORT,
    username: 'v', password: 'v', database: 'postgres', ...extra,
  };
  const r = await executeQuery(conn, 'SELECT 1 AS ok', { readOnly: true }).catch((e) => ({ success: false, error: e.message }));
  return { ok: !!r.success, error: String(r.error || '') };
}

/** Is this session actually encrypted? Asked of the server, not assumed. */
async function isEncrypted(extra, executeQuery) {
  const conn = {
    type: 'postgresql', host: 'localhost', port: PORT,
    username: 'v', password: 'v', database: 'postgres', ...extra,
  };
  const r = await executeQuery(conn,
    'SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()', { readOnly: true });
  return r.success && (r.rows?.[0]?.ssl === true || r.rows?.[0]?.ssl === 't');
}

async function main() {
  try { execFileSync('openssl', ['version'], { stdio: 'ignore', env: { ...process.env, OPENSSL_CONF: '' } }); }
  catch { console.log('  SKIP  openssl is not on PATH — cannot build a certificate chain.'); return; }

  makeCerts();
  existsSync(p('ca.crt')) && existsSync(p('server.crt')) && existsSync(p('decoy.crt'))
    ? ok('built a CA, a certificate for "localhost", and a decoy for another name')
    : bad('certificate generation');

  pg = new EmbeddedPostgres({
    postgresFlags: ['-c', 'io_method=sync'],
    databaseDir: join(dir, 'pgdata'), user: 'v', password: 'v', port: PORT,
    // persistent:true because this script RESTARTS the server to swap
    // certificates, and persistent:false deletes the data directory on stop —
    // the second start then fails with "could not access directory". The whole
    // temp tree is removed in the finally block instead.
    persistent: true,
  });
  await pg.initialise();
  // PostgreSQL refuses to start if the key is group/world readable. On Windows
  // this is a no-op, which is why it is wrapped rather than assumed to work.
  try { chmodSync(p('server.key'), 0o600); chmodSync(p('decoy.key'), 0o600); } catch { /* windows */ }
  await pg.start();
  await serveCert('server');

  const { executeQuery } = await import('../server/drivers.js');

  // ── the server really is speaking TLS ────────────────────────────────────
  const enc = await isEncrypted({ ssl_mode: 'require' }, executeQuery);
  enc ? ok('the server negotiated TLS — pg_stat_ssl confirms the session is encrypted')
      : bad('THE TEST PROVES NOTHING', 'the server is not actually using TLS');
  if (!enc) return;

  const plain = await isEncrypted({ ssl_mode: 'disable' }, executeQuery);
  !plain ? ok('and "disable" really does connect in the clear (the modes differ)')
         : bad('disable still encrypted');

  // ── require: encrypted, but accepts a certificate it cannot verify ───────
  const req = await tryConnect({ ssl_mode: 'require' }, executeQuery);
  req.ok ? ok('"require" connected to a server whose certificate it cannot verify — as documented')
         : bad('require', req.error);

  // ── verify-ca: refuses without the CA, accepts with it ───────────────────
  // Without a CA the module refuses before dialling, so this is the honest
  // shape of the test: give it the WRONG CA rather than none.
  const wrongCa = p('decoy.crt');
  const vcaWrong = await tryConnect({ ssl_mode: 'verify-ca', ssl_ca: wrongCa }, executeQuery);
  !vcaWrong.ok
    ? ok(`"verify-ca" REFUSED a server not signed by the given CA: ${vcaWrong.error.slice(0, 44)}`)
    : bad('VERIFY-CA IS NOT VERIFYING', 'it accepted a certificate from an untrusted issuer');

  const vca = await tryConnect({ ssl_mode: 'verify-ca', ssl_ca: p('ca.crt') }, executeQuery);
  vca.ok ? ok('"verify-ca" accepted the same server once given the right CA') : bad('verify-ca', vca.error);

  // ── verify-full: the hostname must match, verify-ca's does not ───────────
  const vfull = await tryConnect({ ssl_mode: 'verify-full', ssl_ca: p('ca.crt') }, executeQuery);
  vfull.ok ? ok('"verify-full" accepted a certificate issued for the host it dialled')
           : bad('verify-full on a matching name', vfull.error);

  // Now serve the decoy: same trusted CA, WRONG hostname.
  await serveCert('decoy');
  const vcaDecoy = await tryConnect({ ssl_mode: 'verify-ca', ssl_ca: p('ca.crt') }, executeQuery);
  vcaDecoy.ok
    ? ok('with a wrong-hostname certificate, "verify-ca" still connects — it checks the CA only')
    : bad('verify-ca rejected on hostname', `it is checking the name, which is verify-full's job: ${vcaDecoy.error.slice(0, 50)}`);

  const vfullDecoy = await tryConnect({ ssl_mode: 'verify-full', ssl_ca: p('ca.crt') }, executeQuery);
  !vfullDecoy.ok
    ? ok(`but "verify-full" REFUSES it: ${vfullDecoy.error.slice(0, 52)}`)
    : bad('VERIFY-FULL IS NOT CHECKING THE HOSTNAME', 'it accepted a certificate for another host');

  // servername exists exactly for this: tell it which name to expect.
  const named = await tryConnect({
    ssl_mode: 'verify-full', ssl_ca: p('ca.crt'), ssl_server_name: 'not-the-right-host.example',
  }, executeQuery);
  named.ok
    ? ok('and accepts it when servername names the certificate\'s host (the tunnel case)')
    : bad('servername override', named.error);

  // ── require must NOT silently downgrade when the server drops TLS ────────
  await serveCert('server');
  const conf = join(dir, 'pgdata', 'postgresql.conf');
  writeFileSync(conf, readFileSync(conf, 'utf8').replace(/^ssl = on$/m, 'ssl = off'));
  await pg.stop();
  await pg.start();

  const preferNoTls = await tryConnect({ ssl_mode: 'prefer' }, executeQuery);
  preferNoTls.ok ? ok('against a server with TLS off, "prefer" falls back to plaintext') : bad('prefer fallback', preferNoTls.error);

  const requireNoTls = await tryConnect({ ssl_mode: 'require' }, executeQuery);
  !requireNoTls.ok
    ? ok(`"require" REFUSES to downgrade: ${requireNoTls.error.slice(0, 48)}`)
    : bad('SILENT DOWNGRADE', 'require connected in plaintext — the setting did nothing');

  // ── a saved connection from before modes existed keeps working ───────────
  const legacy = await tryConnect({ ssl: 1, ssl_reject_unauthorized: 0 }, executeQuery);
  legacy.ok ? ok('a pre-existing connection with the old ssl booleans still connects') : bad('legacy connection broke', legacy.error);
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { if (pg) await pg.stop(); } catch { /* already down */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nTLS modes verified against a real handshake: require, verify-ca and verify-full are three different guarantees.');
    process.exit(failures ? 1 : 0);
  });
