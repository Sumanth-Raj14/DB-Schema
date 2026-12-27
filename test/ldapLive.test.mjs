// The LDAP driver against a server that really speaks LDAP.
//
// The unit tests prove escapeFilter produces the right STRING. These prove the
// escaping reaches the wire and actually prevents the bypass — ldapjs matches
// the filter for real, so a wildcard either matches every user or it does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ldapAuthenticate } from '../server/ssoAuth.js';

let present = true;
try { await import('ldapjs'); } catch { present = false; }
const { startLdapServer } = present ? await import('./helpers/ldapServer.mjs') : {};

const USERS = [
  {
    dn: 'uid=alice,dc=example,dc=com',
    password: 'alice-secret',
    attributes: {
      uid: 'alice', cn: 'Alice Smith', displayName: 'Alice Smith', mail: 'alice@example.com',
      objectclass: 'inetOrgPerson',
      memberof: ['CN=DB Admins,OU=Groups,DC=example,DC=com'],
    },
  },
  {
    dn: 'uid=bob,dc=example,dc=com',
    password: 'bob-secret',
    attributes: {
      uid: 'bob', cn: 'Bob Jones', mail: 'bob@example.com', objectclass: 'inetOrgPerson',
      memberof: ['CN=Everyone,DC=example,DC=com'],
    },
  },
];

const cfgFor = (srv, over = {}) => ({
  enabled: true,
  url: srv.url,                        // ldap:// to 127.0.0.1 is allowed
  baseDn: srv.baseDn,
  bindDn: srv.serviceDn,
  bindPassword: srv.servicePassword,
  userFilter: '(uid={username})',
  groupAttribute: 'memberOf',   // deliberately mixed case: the driver asks for both
  adminGroup: 'CN=DB Admins,OU=Groups,DC=example,DC=com',
  writerGroup: 'CN=DB Writers,OU=Groups,DC=example,DC=com',
  tlsRejectUnauthorized: true,
  ...over,
});

test('a correct password authenticates and the directory sets the role', async (t) => {
  if (!present) return t.skip('ldapjs not installed');
  const srv = await startLdapServer(USERS);
  try {
    const r = await ldapAuthenticate('alice', 'alice-secret', cfgFor(srv));
    assert.equal(r.username, 'alice');
    assert.equal(r.dn.toLowerCase(), 'uid=alice,dc=example,dc=com');
    assert.equal(r.email, 'alice@example.com');
    assert.equal(r.displayName, 'Alice Smith');
    assert.equal(r.role, 'admin', 'her group should map to admin');
  } finally { await srv.stop(); }
});

test('a user outside the admin group gets viewer', async (t) => {
  if (!present) return t.skip('ldapjs not installed');
  const srv = await startLdapServer(USERS);
  try {
    const r = await ldapAuthenticate('bob', 'bob-secret', cfgFor(srv));
    assert.equal(r.role, 'viewer');
  } finally { await srv.stop(); }
});

test('a wrong password is rejected', async (t) => {
  if (!present) return t.skip('ldapjs not installed');
  const srv = await startLdapServer(USERS);
  try {
    await assert.rejects(
      () => ldapAuthenticate('alice', 'not-her-password', cfgFor(srv)),
      (e) => { assert.equal(e.code, 'BAD_PASSWORD'); return true; },
    );
  } finally { await srv.stop(); }
});

test('an unknown user is rejected before any user bind', async (t) => {
  if (!present) return t.skip('ldapjs not installed');
  const srv = await startLdapServer(USERS);
  try {
    await assert.rejects(
      () => ldapAuthenticate('nobody', 'whatever', cfgFor(srv)),
      (e) => { assert.equal(e.code, 'NO_SUCH_USER'); return true; },
    );
    // Only the service bind should have happened.
    const userBinds = srv.bindsSeen.filter((b) => !b.dn.startsWith('cn=svc'));
    assert.equal(userBinds.length, 0, 'it must not attempt a bind for a user it did not find');
  } finally { await srv.stop(); }
});

test('a WILDCARD username cannot authenticate as the first user in the directory', async (t) => {
  if (!present) return t.skip('ldapjs not installed');
  // The bypass this whole escaping layer exists to prevent. Unescaped, the
  // filter becomes (uid=*), the search returns alice, and the flow proceeds
  // against her account.
  const srv = await startLdapServer(USERS);
  try {
    await assert.rejects(
      () => ldapAuthenticate('*', 'anything', cfgFor(srv)),
      (e) => {
        assert.equal(e.code, 'NO_SUCH_USER', 'a wildcard must match nobody');
        return true;
      },
    );
    const filter = srv.filtersSeen.at(-1);
    assert.ok(!/\(uid=\*\)/.test(filter), `the wildcard reached the server unescaped: ${filter}`);
  } finally { await srv.stop(); }
});

test('a filter-closing username cannot inject a second clause', async (t) => {
  if (!present) return t.skip('ldapjs not installed');
  const srv = await startLdapServer(USERS);
  try {
    await assert.rejects(
      () => ldapAuthenticate('alice)(uid=*', 'anything', cfgFor(srv)),
      (e) => { assert.equal(e.code, 'NO_SUCH_USER'); return true; },
    );
    const filter = srv.filtersSeen.at(-1);
    assert.ok(!/\|/.test(filter) && !/\(uid=\*\)/.test(filter),
      `injection reached the server: ${filter}`);
  } finally { await srv.stop(); }
});

test('an empty password never reaches the server', async (t) => {
  if (!present) return t.skip('ldapjs not installed');
  // Many directories treat an empty password as an anonymous bind and ACCEPT
  // it, so the guard has to be client-side and before the request.
  const srv = await startLdapServer(USERS);
  try {
    await assert.rejects(
      () => ldapAuthenticate('alice', '', cfgFor(srv)),
      (e) => { assert.equal(e.code, 'EMPTY_PASSWORD'); return true; },
    );
    assert.equal(srv.bindsSeen.length, 0, 'nothing at all should have been sent');
    assert.equal(srv.filtersSeen.length, 0);
  } finally { await srv.stop(); }
});

test('a group change is reflected on the next login', async (t) => {
  if (!present) return t.skip('ldapjs not installed');
  // The directory is authoritative: promoting someone should not need a local edit.
  const users = JSON.parse(JSON.stringify(USERS));
  const srv = await startLdapServer(users);
  try {
    assert.equal((await ldapAuthenticate('bob', 'bob-secret', cfgFor(srv))).role, 'viewer');
    users[1].attributes.memberof = ['CN=DB Admins,OU=Groups,DC=example,DC=com'];
    assert.equal((await ldapAuthenticate('bob', 'bob-secret', cfgFor(srv))).role, 'admin');
  } finally { await srv.stop(); }
});

test('a mail-or-uid filter works and escapes both placeholders', async (t) => {
  if (!present) return t.skip('ldapjs not installed');
  const srv = await startLdapServer(USERS);
  try {
    const cfg = cfgFor(srv, { userFilter: '(|(uid={username})(mail={username}))' });
    const r = await ldapAuthenticate('alice@example.com', 'alice-secret', cfg);
    assert.equal(r.username, 'alice@example.com');
    assert.equal(r.role, 'admin');
  } finally { await srv.stop(); }
});
