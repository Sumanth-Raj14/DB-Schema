/**
 * connectionPortability.js — export and import connection settings.
 *
 * Setting up a workbench on a second machine, or handing a team the same twelve
 * connections, meant retyping every one. Every competitor has an export.
 *
 * The whole design turns on one decision: **secrets are not exported unless
 * asked for.** A connections file is the kind of thing that gets emailed,
 * dropped in a shared folder and committed by accident, and a file that
 * silently contains decrypted passwords turns a convenience into a breach. So:
 *
 *   - by default every secret is stripped and NAMED in `secretsOmitted`, so the
 *     importing side can say "these four need their passwords" rather than
 *     failing at connect time with an authentication error;
 *   - including them is opt-in, and the file then carries a loud marker so
 *     whoever opens it can see what they are holding.
 *
 * Certificate and key FILES are referenced by path, not inlined — the paths
 * usually will not exist on the other machine, and that is reported on import
 * rather than discovered on first connect.
 */

export const EXPORT_VERSION = 1;

/** Columns that are secret. Everything here is stripped unless asked for. */
export const SECRET_FIELDS = [
  'password', 'ssh_password', 'ssh_private_key', 'connection_string',
  'proxy_password', 'ssl_key_password', 'aws_secret_access_key',
];

/** Columns that are local machine state and mean nothing elsewhere. */
const LOCAL_FIELDS = ['id', 'created_at', 'updated_at'];

/** Columns holding a path into this machine's filesystem. */
const PATH_FIELDS = ['filepath', 'ssl_ca', 'ssl_cert', 'ssl_key', 'jdbc_jars'];

/**
 * Build the export document.
 *
 * @param {Array} connections  rows as stored (secrets still encrypted)
 * @param {{includeSecrets, decrypt}} opts
 *   `decrypt` is injected: this module never reaches for the key itself, so a
 *   caller that forgets to pass it cannot accidentally emit ciphertext that
 *   looks like a password.
 */
export function buildExport(connections, { includeSecrets = false, decrypt = null } = {}) {
  if (includeSecrets && typeof decrypt !== 'function') {
    throw new Error('Exporting secrets needs a decrypt function.');
  }

  const secretsOmitted = [];
  const items = (connections || []).map((row) => {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      if (LOCAL_FIELDS.includes(k)) continue;
      if (SECRET_FIELDS.includes(k)) {
        if (!v) continue;                       // nothing stored, nothing to say
        if (includeSecrets) { out[k] = decrypt(v); continue; }
        // Named rather than silently dropped: the importing side can then ask
        // for exactly what is missing instead of failing at connect time.
        if (!secretsOmitted.includes(k)) secretsOmitted.push(k);
        continue;
      }
      if (v !== null && v !== '' && v !== 0) out[k] = v;
    }
    return out;
  });

  return {
    format: 'bbf-workbench-connections',
    version: EXPORT_VERSION,
    exportedAt: null,          // stamped by the caller; this module stays pure
    containsSecrets: !!includeSecrets,
    ...(includeSecrets
      ? { warning: 'THIS FILE CONTAINS PASSWORDS AND PRIVATE KEYS IN PLAIN TEXT. Treat it as a credential.' }
      : { secretsOmitted, note: secretsOmitted.length ? 'Passwords and keys were not exported; they must be re-entered.' : '' }),
    connections: items,
  };
}

/**
 * Validate an import document before touching the database.
 * @returns {{ok, error, connections, containsSecrets}}
 */
export function parseImport(text) {
  let doc;
  if (typeof text === 'string') {
    try { doc = JSON.parse(text); } catch (e) { return fail(`That is not a JSON file: ${e.message}`); }
  } else {
    doc = text;
  }
  if (!doc || typeof doc !== 'object') return fail('That file does not contain a connection export.');
  if (doc.format !== 'bbf-workbench-connections') {
    return fail('That file is not a connection export from this app.');
  }
  // A newer file may use fields this build does not know. Refusing is better
  // than importing half a connection that then fails to connect for a reason
  // nobody can see.
  if (Number(doc.version) > EXPORT_VERSION) {
    return fail(`That file was written by a newer version (format ${doc.version}, this build reads ${EXPORT_VERSION}).`);
  }
  if (!Array.isArray(doc.connections)) return fail('That export contains no connections.');

  const bad = doc.connections.findIndex((c) => !c?.name || !c?.type);
  if (bad !== -1) return fail(`Connection #${bad + 1} in that file has no name or no type.`);

  return {
    ok: true, error: '',
    connections: doc.connections,
    containsSecrets: !!doc.containsSecrets,
  };
}

const fail = (error) => ({ ok: false, error, connections: [], containsSecrets: false });

/**
 * Work out what will happen before it happens.
 *
 * An import that silently overwrites a connection someone is using is the
 * failure people do not forgive, so the plan is computed and shown first.
 *
 * @param {Array} incoming
 * @param {Array} existing      current rows (needs `name`)
 * @param {{onConflict}} opts   'skip' | 'rename' | 'overwrite'
 */
export function planImport(incoming, existing, { onConflict = 'rename' } = {}) {
  const taken = new Set((existing || []).map((c) => String(c.name).toLowerCase()));
  const plan = [];

  for (const c of incoming || []) {
    const name = String(c.name);
    if (!taken.has(name.toLowerCase())) {
      taken.add(name.toLowerCase());
      plan.push({ action: 'create', name, connection: c });
      continue;
    }
    if (onConflict === 'skip') { plan.push({ action: 'skip', name, reason: 'a connection with this name already exists' }); continue; }
    if (onConflict === 'overwrite') { plan.push({ action: 'overwrite', name, connection: c }); continue; }

    // rename: find the first free suffix. Counting existing copies is not
    // enough — "x (2)" may itself already be taken.
    let n = 2;
    let candidate = `${name} (${n})`;
    while (taken.has(candidate.toLowerCase())) { n += 1; candidate = `${name} (${n})`; }
    taken.add(candidate.toLowerCase());
    plan.push({ action: 'create', name: candidate, connection: { ...c, name: candidate }, renamedFrom: name });
  }
  return plan;
}

/**
 * Which imported connections reference a file that is not on this machine.
 *
 * Reported up front: a SQLite path or a CA certificate from someone else's
 * laptop is the single most common reason an imported connection does not work,
 * and the error at connect time names neither the file nor the import.
 */
export function missingPaths(connections, exists) {
  const out = [];
  for (const c of connections || []) {
    for (const f of PATH_FIELDS) {
      const p = c[f];
      if (!p) continue;
      // jdbc_jars is a list; each entry is its own file.
      const parts = f === 'jdbc_jars' ? String(p).split(/[;,]/).map((x) => x.trim()).filter(Boolean) : [p];
      for (const one of parts) {
        if (!exists(one)) out.push({ connection: c.name, field: f, path: one });
      }
    }
  }
  return out;
}

/** A short sentence describing what an import will do. */
export function describePlan(plan) {
  const n = (a) => plan.filter((p) => p.action === a).length;
  const bits = [];
  if (n('create')) bits.push(`${n('create')} to add`);
  if (n('overwrite')) bits.push(`${n('overwrite')} to overwrite`);
  if (n('skip')) bits.push(`${n('skip')} skipped`);
  const renamed = plan.filter((p) => p.renamedFrom).length;
  if (renamed) bits.push(`${renamed} renamed to avoid a clash`);
  return bits.length ? bits.join(', ') : 'nothing to import';
}
