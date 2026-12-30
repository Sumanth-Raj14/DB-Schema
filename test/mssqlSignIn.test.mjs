// How SQL Server is asked to sign in: a SQL login, a Windows account typed as DOMAIN\name, or
// Microsoft Entra ID. None of the last two can be tried here without a domain or a tenant; this
// checks what the driver is handed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signIn } from '../server/drivers/mssql.js';

test('a SQL login stays a SQL login', () => {
  assert.deepEqual(signIn({ username: 'sa', password: 'p' }), { type: 'default', options: { userName: 'sa', password: 'p' } });
  assert.equal(signIn({ username: 'app@server', password: 'p' }).type, 'default');
});

test('DOMAIN\\name signs in as a Windows account', () => {
  assert.deepEqual(signIn({ username: 'ACME\\ada', password: 'p' }), { type: 'ntlm', options: { domain: 'ACME', userName: 'ada', password: 'p' } });
});

test('Entra ID uses this computer\'s Azure sign-in, or an application and its secret', () => {
  assert.equal(signIn({ authMode: 'entra' }).type, 'azure-active-directory-default');
  assert.deepEqual(signIn({ auth_mode: 'entra', username: 'client-1@tenant-1', password: 's' }),
    { type: 'azure-active-directory-service-principal-secret', options: { clientId: 'client-1', tenantId: 'tenant-1', clientSecret: 's' } });
  assert.throws(() => signIn({ authMode: 'entra', username: 'ada', password: 'p' }), /CLIENT_ID@TENANT_ID/);
});
