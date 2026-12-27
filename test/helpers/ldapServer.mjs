/**
 * ldapServer.mjs — a small LDAP server for tests.
 *
 * ldapjs can act as a server as well as a client, so the driver's real
 * two-bind flow (search as a service account, then bind as the user) can be
 * exercised against something that actually speaks LDAP.
 *
 * It also records every search filter it receives, which is how the injection
 * tests prove the escaping reached the wire rather than just the string.
 */
import ldap from 'ldapjs';

/**
 * @param {Array<{dn:string, attributes:object, password:string}>} users
 */
export function startLdapServer(users = [], opts = {}) {
  const baseDn = opts.baseDn || 'dc=example,dc=com';
  const serviceDn = opts.serviceDn || 'cn=svc,dc=example,dc=com';
  const servicePassword = opts.servicePassword || 'svcpw';

  const filtersSeen = [];
  const bindsSeen = [];
  const server = ldap.createServer();

  // Bind: the service account, or a user with their own password.
  server.bind(baseDn, (req, res, next) => {
    const dn = req.dn.toString().toLowerCase();
    const pw = req.credentials;
    bindsSeen.push({ dn, empty: !pw });

    if (dn === serviceDn.toLowerCase()) {
      if (pw === servicePassword) { res.end(); return next(); }
      return next(new ldap.InvalidCredentialsError());
    }

    const user = users.find((u) => u.dn.toLowerCase() === dn);
    // An empty password must NOT succeed. A real directory would often treat
    // it as an anonymous bind and allow it, which is the trap the driver
    // guards against; this server refuses so the test is unambiguous.
    if (!user || !pw || pw !== user.password) return next(new ldap.InvalidCredentialsError());
    res.end();
    return next();
  });

  server.search(baseDn, (req, res, next) => {
    const filter = req.filter.toString();
    filtersSeen.push(filter);

    for (const u of users) {
      // ldapjs gives us a real filter matcher, so escaping either worked or
      // it did not — no string comparison in the test can fake this.
      if (req.filter.matches(u.attributes)) {
        res.send({ dn: u.dn, attributes: u.attributes });
      }
    }
    res.end();
    return next();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        port,
        url: `ldap://127.0.0.1:${port}`,
        baseDn,
        serviceDn,
        servicePassword,
        filtersSeen,
        bindsSeen,
        stop: () => new Promise((r) => server.close(r)),
      });
    });
  });
}
