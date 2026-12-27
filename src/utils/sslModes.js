/**
 * sslModes.js — the TLS modes, and what each one actually promises.
 *
 * Split out of `server/sslConfig.js` so the connection dialog can show these
 * without dragging `node:tls` into the browser bundle. The server module
 * imports from here, so there is one list and one set of wordings rather than
 * two that drift.
 */

export const SSL_MODES = ['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full'];

/** Does this mode encrypt at all? */
export const encrypts = (mode) => mode !== 'disable';

/** Does this mode refuse to fall back to plaintext? */
export const requiresTls = (mode) => ['require', 'verify-ca', 'verify-full'].includes(mode);

/** Does this mode actually authenticate the server? */
export const authenticatesServer = (mode) => ['verify-ca', 'verify-full'].includes(mode);

/** A short label for a dropdown. */
export function labelMode(mode) {
  switch (mode) {
    case 'disable': return 'Disable — no encryption';
    case 'allow': return 'Allow — plaintext unless required';
    case 'prefer': return 'Prefer — encrypt if offered';
    case 'require': return 'Require — always encrypt';
    case 'verify-ca': return 'Verify CA — check the issuer';
    case 'verify-full': return 'Verify full — check issuer and hostname';
    default: return mode;
  }
}

/**
 * What a mode really gives you, in one sentence.
 *
 * Written out because "require" reads like the safe option in a dropdown and is
 * not: it encrypts to whoever answers, and checks nothing about who that is.
 */
export function describeMode(mode) {
  switch (mode) {
    case 'disable': return 'No encryption. Anyone on the network path can read the traffic.';
    case 'allow': return 'Plaintext unless the server demands TLS. Effectively unencrypted.';
    case 'prefer': return 'Encrypts when the server offers TLS, silently falls back to plaintext when it does not, and never checks the certificate.';
    case 'require': return 'Always encrypted, but the certificate is NOT checked — this does not protect against an impostor server.';
    case 'verify-ca': return 'Encrypted, and the server certificate must be signed by your CA. The hostname is not checked.';
    case 'verify-full': return 'Encrypted, the certificate must be signed by your CA, and it must have been issued for this hostname. The safe choice.';
    default: return '';
  }
}

/** How strong the guarantee is, for a colour cue: 0 none, 1 weak, 2 strong. */
export function modeStrength(mode) {
  if (!encrypts(mode) || mode === 'allow') return 0;
  return authenticatesServer(mode) ? 2 : 1;
}
