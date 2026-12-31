/**
 * node-postgres knows no Windows (SSPI), GSSAPI or Kerberos sign-in, and throws
 * from inside its socket, where nothing can catch it: the app would stop. Here
 * that request is turned into an ordinary failed connection that says so.
 */
import { createRequire } from 'node:module';

// ponytail: a patch of the parser pg uses; gone when pg reports this itself. test/windowsSignIn.test.mjs fails if it stops taking.
const { Parser } = createRequire(import.meta.url)('pg-protocol/dist/parser.js');

export const NO_SSPI = 'This server asks for Windows (SSPI) or Kerberos sign-in, which the PostgreSQL connection type cannot do. Make an ODBC connection with the PostgreSQL ODBC driver and no password.';

const handle = Parser.prototype.handlePacket;
Parser.prototype.handlePacket = function handlePacket(offset, code, length, bytes) {
  // 'R' asks to sign in: 2 is Kerberos V5, 7 GSSAPI, 9 SSPI.
  if (code === 0x52 && [2, 7, 9].includes(bytes.readInt32BE(offset))) return Object.assign(new Error(NO_SSPI), { name: 'error', length });
  return handle.call(this, offset, code, length, bytes);
};

// The server now waits for an answer that cannot come: hang up, or the socket stays until it gives up.
const Connection = createRequire(import.meta.url)('pg/lib/connection.js');
const { emit } = Connection.prototype;
Connection.prototype.emit = function emitAndHangUp(name, message, ...rest) {
  const heard = emit.call(this, name, message, ...rest);
  if (name === 'errorMessage' && message?.message === NO_SSPI) this.stream.destroy();
  return heard;
};
