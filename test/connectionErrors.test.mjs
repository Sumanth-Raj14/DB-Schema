import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyConnectionError } from '../server/connectionErrors.js';

const cases = [
  ['connect ECONNREFUSED 127.0.0.1:5432', { type: 'postgresql', port: 5432 }, 'CONN_REFUSED'],
  ['getaddrinfo ENOTFOUND db.internal', { type: 'postgresql', host: 'db.internal' }, 'DNS_FAILURE'],
  ['Connection terminated due to connectionTimeoutMillis', { type: 'postgresql' }, 'TIMEOUT'],
  ['password authentication failed for user "bob"', { type: 'postgresql', username: 'bob' }, 'AUTH_FAILED'],
  ['ER_ACCESS_DENIED_ERROR: Access denied for user \'root\'@\'localhost\'', { type: 'mysql' }, 'AUTH_FAILED'],
  ['Login failed for user \'sa\'.', { type: 'mssql' }, 'AUTH_FAILED'],
  ['database "shop" does not exist', { type: 'postgresql', database: 'shop' }, 'DB_NOT_FOUND'],
  ['ER_BAD_DB_ERROR: Unknown database \'shop\'', { type: 'mysql', database: 'shop' }, 'DB_NOT_FOUND'],
  ['no pg_hba.conf entry for host, no encryption', { type: 'postgresql' }, 'SSL_REQUIRED'],
  ['self signed certificate in certificate chain', { type: 'postgresql' }, 'SSL_ERROR'],
  ['permission denied for table secrets', { type: 'postgresql' }, 'PERMISSION_DENIED'],
  ['Cannot find module \'oracledb\'', { type: 'oracle' }, 'DRIVER_MISSING'],
  ['Cannot find package \'mongodb\' imported from /app/server/drivers.js', { type: 'mongodb' }, 'DRIVER_MISSING'],
  ['Cannot find package \'ssh2\' imported from /app/server/sshTunnel.js', { type: 'postgresql' }, 'DRIVER_MISSING'],
  ['SQLITE_CANTOPEN: unable to open database file', { type: 'sqlite', filepath: '/x/y.db' }, 'FILE_NOT_FOUND'],
  ['no such table: nonexistent_table', { type: 'sqlite' }, 'SQL_ERROR'],
  ['relation "ordrs" does not exist', { type: 'postgresql' }, 'SQL_ERROR'],
  ['near "SELCT": syntax error', { type: 'sqlite' }, 'SQL_ERROR'],
  ['something totally weird happened', { type: 'postgresql' }, 'UNKNOWN'],
];

for (const [msg, conn, expected] of cases) {
  test(`classify: ${expected} ← "${msg.slice(0, 40)}"`, () => {
    const d = classifyConnectionError(new Error(msg), conn);
    assert.equal(d.code, expected);
    assert.ok(d.title && d.title.length > 0, 'has title');
    assert.ok(Array.isArray(d.hints) && d.hints.length > 0, 'has recovery hints');
    assert.equal(d.detail, msg, 'preserves raw detail');
  });
}

test('DRIVER_MISSING names the actual missing package', () => {
  const d = classifyConnectionError(new Error("Cannot find package 'ssh2' imported from x"), { type: 'postgresql' });
  assert.equal(d.code, 'DRIVER_MISSING');
  assert.match(d.title, /ssh2/);
  assert.match(d.hints.join(' '), /npm install ssh2/);
});

test('accepts a plain string too', () => {
  const d = classifyConnectionError('connect ECONNREFUSED 1.2.3.4:3306', { type: 'mysql', port: 3306 });
  assert.equal(d.code, 'CONN_REFUSED');
});
