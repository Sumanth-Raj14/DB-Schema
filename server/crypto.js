import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Symmetric key used to encrypt stored connection passwords. Persisted to a
// 0600 file alongside the database so secrets are never at rest in plaintext.
// This protects against someone reading connections.db on its own; it is not a
// substitute for OS-level disk encryption.
// An installed app sets APP_DATA_DIR: an update replaces the install folder, and with it the key.
const KEY_PATH = join(process.env.APP_DATA_DIR || join(__dirname, 'data'), 'secret.key');
const ENC_PREFIX = 'enc:v1:';

let key;

function getKey() {
  if (key) return key;
  mkdirSync(dirname(KEY_PATH), { recursive: true });
  if (existsSync(KEY_PATH)) {
    key = Buffer.from(readFileSync(KEY_PATH, 'utf8').trim(), 'hex');
  } else {
    key = crypto.randomBytes(32);
    // mode 0600: readable only by the owner.
    writeFileSync(KEY_PATH, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  }
  return key;
}

// Encrypt a secret with AES-256-GCM. Returns "enc:v1:<iv>:<tag>:<ciphertext>"
// (all hex). Empty/falsy values are returned unchanged so blank passwords stay blank.
export function encryptSecret(plain) {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${ct.toString('hex')}`;
}

// Decrypt a value produced by encryptSecret. Values without the prefix are
// treated as legacy plaintext and returned as-is, so existing rows keep working.
export function decryptSecret(stored) {
  if (!stored) return '';
  if (!stored.startsWith(ENC_PREFIX)) return stored; // legacy plaintext
  try {
    const [ivHex, tagHex, ctHex] = stored.slice(ENC_PREFIX.length).split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(ctHex, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

// Decrypt all secret fields on a connection row (db password + SSH credentials)
// in place, returning the same object. Used before handing a connection to a driver.
export function decryptConnSecrets(conn) {
  if (!conn) return conn;
  conn.password = decryptSecret(conn.password);
  if (conn.ssh_password) conn.ssh_password = decryptSecret(conn.ssh_password);
  if (conn.ssh_private_key) conn.ssh_private_key = decryptSecret(conn.ssh_private_key);
  // ODBC hides its password inline in the connection string.
  if (conn.connection_string) conn.connection_string = decryptSecret(conn.connection_string);
  if (conn.proxy_password) conn.proxy_password = decryptSecret(conn.proxy_password);
  // The passphrase on a TLS client key. The key FILE stays on disk untouched —
  // only this is stored, and only encrypted.
  if (conn.ssl_key_password) conn.ssl_key_password = decryptSecret(conn.ssl_key_password);
  if (conn.aws_secret_access_key) conn.aws_secret_access_key = decryptSecret(conn.aws_secret_access_key);
  return conn;
}
