/**
 * connEnv.js — resolve ${ENV_VAR} placeholders in connection fields at connect
 * time, so secrets/hosts can come from the server environment instead of being
 * stored verbatim. Pure (env passed in) → unit-tested.
 */

const FIELDS = ['host', 'database', 'username', 'password', 'filepath'];

function subst(value, env) {
  return value.replace(/\$\{(\w+)\}/g, (match, key) => (env[key] != null ? env[key] : match));
}

/** @returns {Object} a copy of conn with ${VAR} placeholders resolved. */
export function resolveConnEnv(conn, env = process.env) {
  if (!conn) return conn;
  const out = { ...conn };
  for (const f of FIELDS) {
    if (typeof out[f] === 'string' && out[f].includes('${')) out[f] = subst(out[f], env);
  }
  if (typeof out.port === 'string' && out.port.includes('${')) {
    const resolved = subst(out.port, env);
    out.port = Number(resolved) || resolved;
  }
  return out;
}
