/**
 * verify-portability.mjs — connection export/import and history search, live.
 *
 * These are app-database features, so the thing worth proving is not SQL
 * behaviour but that the round trip works through the real HTTP layer:
 *
 *   - an export really is free of secrets (checked against the raw bytes, not
 *     against the object the code built)
 *   - importing it back produces working connections rather than half-filled
 *     rows, and does not silently overwrite what is already there
 *   - a LIKE search for a literal `%` does not match every row
 *
 * Boots the real Express app against a temp app database. No external server
 * is involved, and the user's own connections file is never opened.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let failures = 0;
const ok = (l) => console.log('  PASS  ' + l);
const bad = (l, d) => { console.log('  FAIL  ' + l + (d ? ' - ' + d : '')); failures++; };

const dir = mkdtempSync(join(tmpdir(), 'port-'));
process.env.DB_PATH = join(dir, 'app.sqlite');
const API_PORT = 5789;
process.env.PORT = String(API_PORT);
process.env.HOST = '127.0.0.1';

const api = (p) => `http://127.0.0.1:${API_PORT}/api${p}`;
const getJson = (p) => fetch(api(p)).then((r) => r.json());
const post = (p, body) => fetch(api(p), {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}).then((r) => r.json());

async function main() {
  const { getDb } = await import('../server/db.js');
  const db = getDb();

  await import('../server/index.js');
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(api('/health'))).ok) break; } catch { /* not up */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  ok(`the API is up on ${API_PORT}`);

  // ── two connections, one with every kind of secret ───────────────────────
  await post('/connections', {
    name: 'prod', type: 'postgresql', host: 'db.internal', port: 5432,
    database: 'app', username: 'reader', password: 'hunter2-the-password',
    sslMode: 'require', sshEnabled: true, sshHost: 'bastion', sshUser: 'me',
    sshPassword: 'ssh-secret-value', initSql: 'SET search_path TO app',
  });
  // The file is actually created: an absent one is correctly reported as
  // missing, and that is checked separately below.
  writeFileSync(join(dir, 'x.db'), '');
  await post('/connections', { name: 'local', type: 'sqlite', filepath: join(dir, 'x.db') });
  const before = (await getJson('/connections')).connections;
  before.length === 2 ? ok('two connections created') : bad('setup', String(before.length));

  // ── export WITHOUT secrets ───────────────────────────────────────────────
  const res = await fetch(api('/connections/export'));
  const text = await res.text();
  res.ok ? ok('the export responded') : bad('export status', String(res.status));
  (res.headers.get('content-disposition') || '').includes('connections.json')
    ? ok('it downloads as connections.json') : bad('disposition', res.headers.get('content-disposition'));

  // Checked against the RAW BYTES, not the parsed object: this is the claim
  // that matters, and a leak could be anywhere in the document.
  !text.includes('hunter2-the-password') && !text.includes('ssh-secret-value')
    ? ok('no password or key appears anywhere in the exported bytes')
    : bad('SECRET LEAKED INTO THE EXPORT', 'a credential is in the file');

  const doc = JSON.parse(text);
  doc.containsSecrets === false ? ok('the document declares that it holds no secrets') : bad('containsSecrets');
  (doc.secretsOmitted || []).includes('password') && (doc.secretsOmitted || []).includes('ssh_password')
    ? ok(`it names what was left out: ${doc.secretsOmitted.join(', ')}`)
    : bad('secretsOmitted', JSON.stringify(doc.secretsOmitted));
  // Non-secret settings must survive, or the export is not worth having.
  const prod = doc.connections.find((c) => c.name === 'prod');
  prod?.ssl_mode === 'require' && prod?.init_sql === 'SET search_path TO app' && prod?.ssh_host === 'bastion'
    ? ok('the real settings did survive — TLS mode, init SQL and the bastion host')
    : bad('settings lost', JSON.stringify(prod));

  // ── export WITH secrets, opted in ────────────────────────────────────────
  const withSecrets = await fetch(api('/connections/export?secrets=1')).then((r) => r.text());
  withSecrets.includes('hunter2-the-password')
    ? ok('with ?secrets=1 the password is included, decrypted')
    : bad('opt-in export', 'the password was not included even when asked for');
  JSON.parse(withSecrets).warning
    ? ok('and the file carries a plain-text warning about what it holds')
    : bad('no warning on a secret-bearing export');

  // ── preview says what will happen ────────────────────────────────────────
  const preview = await post('/connections/import/preview', { document: doc });
  preview.success ? ok(`preview: ${preview.summary}`) : bad('preview', preview.error);
  preview.plan.every((p) => p.renamedFrom)
    ? ok('every name clashes with what is already here, so all are planned as renames')
    : bad('plan', JSON.stringify(preview.plan));
  preview.missingFiles?.length === 0
    ? ok('no missing files reported, because these paths do exist here')
    : bad('false positive on missing files', JSON.stringify(preview.missingFiles));

  // The same document with a path from someone else's machine: this is the
  // commonest reason an imported connection does not work, and the connect-time
  // error names neither the file nor the import.
  const foreign = JSON.parse(JSON.stringify(doc));
  foreign.connections.find((c) => c.name === 'local').filepath = '/their/laptop/data.db';
  const warned = await post('/connections/import/preview', { document: foreign });
  warned.missingFiles?.some((m) => m.path === '/their/laptop/data.db')
    ? ok('a path from another machine IS reported, before anything is imported')
    : bad('missing path not detected', JSON.stringify(warned.missingFiles));

  // ── import ───────────────────────────────────────────────────────────────
  const imported = await post('/connections/import', { document: doc });
  imported.success && imported.created === 2 ? ok(`imported: ${imported.summary}`) : bad('import', JSON.stringify(imported));

  const after = (await getJson('/connections')).connections;
  after.length === 4 ? ok('four connections now exist — nothing was overwritten') : bad('count', String(after.length));
  after.some((c) => c.name === 'prod (2)') ? ok('the clash became "prod (2)"') : bad('rename', after.map((c) => c.name).join(','));

  const copy = db.prepare('SELECT * FROM connections WHERE name = ?').get('prod (2)');
  copy.ssl_mode === 'require' && copy.init_sql === 'SET search_path TO app'
    ? ok('the imported copy carries the settings, not just the name')
    : bad('imported settings', JSON.stringify({ ssl: copy.ssl_mode, init: copy.init_sql }));
  // The secret was not in the file, so it must be blank rather than garbage.
  !copy.password ? ok('and its password is blank, as the export said it would be') : bad('phantom password');

  // ── a bad file is refused ────────────────────────────────────────────────
  const junk = await post('/connections/import', { document: '{"format":"something-else"}' });
  !junk.success && /not a connection export/.test(junk.error)
    ? ok('a file from another tool is refused') : bad('junk import', JSON.stringify(junk));

  // ── history search ───────────────────────────────────────────────────────
  const ids = after.map((c) => c.id);
  await post('/history', { connectionId: ids[0], sql: 'SELECT * FROM orders WHERE total > 100', ms: 12, rowCount: 3, success: true });
  await post('/history', { connectionId: ids[1], sql: 'SELECT 1 -- on the other connection', ms: 1, rowCount: 1, success: true });
  await post('/history', { connectionId: ids[0], sql: 'SELECT discount FROM sale WHERE pct = 100%', ms: 2, rowCount: 0, success: false });

  const all = await getJson('/history/search');
  all.total === 3 ? ok('search with no filter finds every row, across connections') : bad('search all', String(all.total));
  all.history.every((h) => h.connection_name)
    ? ok('and each row names its connection, which a cross-connection list needs')
    : bad('no connection name on the rows');

  const orders = await getJson('/history/search?q=orders');
  orders.total === 1 ? ok('a text search matches the one statement') : bad('search q', String(orders.total));

  // The bug this guards: % is the LIKE wildcard, so an unescaped search for a
  // literal percent matches every row in the table.
  const pct = await getJson('/history/search?q=' + encodeURIComponent('100%'));
  pct.total === 1
    ? ok('searching for a literal "100%" matches ONE row, not all three')
    : bad('LIKE WILDCARD NOT ESCAPED', `matched ${pct.total} rows`);

  const failed = await getJson('/history/search?success=0');
  failed.total === 1 ? ok('filtering by failure works') : bad('success filter', String(failed.total));

  const oneConn = await getJson(`/history/search?connectionId=${ids[1]}`);
  oneConn.total === 1 ? ok('and the connection is a filter rather than a requirement') : bad('connection filter', String(oneConn.total));

  const paged = await getJson('/history/search?limit=2');
  paged.history.length === 2 && paged.total === 3
    ? ok('paging reports the page and the true total separately')
    : bad('paging', `${paged.history.length}/${paged.total}`);
}

main()
  .catch((e) => { failures++; console.log('\nFATAL: ' + (e?.message || 'the test server did not start')); })
  .finally(async () => {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* windows locks */ }
    console.log(failures
      ? `\n${failures} FAILURE(S)`
      : '\nPortability verified: exports carry no secrets, imports never overwrite silently, and search escapes its wildcards.');
    process.exit(failures ? 1 : 0);
  });
