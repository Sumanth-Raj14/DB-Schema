import { Router } from 'express';
import { getDb } from '../db.js';
import { testConnection, ENGINES } from '../drivers.js';
import { encryptSecret, decryptSecret, decryptConnSecrets } from '../crypto.js';
import { maskOdbcSecret, unmaskOdbcSecret, hasOdbcSecret } from '../drivers/odbc.js';
import { existsSync } from 'node:fs';
import { validateInitSql, parseDriverProps } from '../sessionSettings.js';
import { resolveConnEnv } from '../connEnv.js';
import { changeSqliteKey, sqliteFileKind } from '../sqliteCipher.js';
import { checkSsl } from '../sslConfig.js';
import { buildExport, parseImport, planImport, missingPaths, describePlan } from '../connectionPortability.js';
import { ddlKind } from '../../src/utils/objectDdl.js';
import { authEnabled, canAdmin } from '../auth.js';
import { recordAudit } from '../audit.js';
import { closePools } from '../pool.js';
import { browseFiles } from '../listFolder.js';
import liveTools from './liveTools.js';

const router = Router();
// Watching and the console live under a connection, so the rule for changing one covers them.
router.use(liveTools);
// For the File Path box of a file database.
router.get('/browse-files', browseFiles);

/**
 * Refuse bad session settings at SAVE time.
 *
 * The alternative is discovering it later, when every query on the connection
 * fails with an error that names the query rather than the setting that broke
 * it. Returns an error string, or '' when the settings are fine.
 */
function checkSessionSettings({ initSql, driverProps, type, ssl }) {
  const check = validateInitSql(initSql);
  if (!check.ok) return check.error;
  // TLS settings are checked here too: a verify mode with no CA, or a client
  // certificate without its key, fails deep inside the driver with a message
  // that names neither.
  const tls = checkSsl(ssl, { exists: (f) => existsSync(f) });
  if (!tls.ok) return tls.error;
  try {
    const { rejected } = parseDriverProps(driverProps, ddlKind(type));
    if (rejected.length) {
      return `Driver property "${rejected[0].key}" was refused: ${rejected[0].reason}.`;
    }
  } catch (e) {
    return e.message;
  }
  return '';
}

function isValidType(type) {
  return Object.prototype.hasOwnProperty.call(ENGINES, type);
}

router.get('/', (req, res) => {
  try {
    const db = getDb();
    // Never expose stored passwords to the client. Return a boolean flag instead
    // so the UI can show whether a password is set without leaking the secret.
    const rows = db.prepare('SELECT * FROM connections ORDER BY updated_at DESC').all();
    // Never expose stored secrets (db password or SSH credentials) to the client.
    const connections = rows.map(({ password, ssh_password, ssh_private_key, proxy_password, ssl_key_password, aws_secret_access_key, ...rest }) => {
      // An ODBC connection string can carry the password inline (PWD=secret) —
      // return it masked so the UI can still show and edit the rest of it.
      const cs = decryptSecret(rest.connection_string || '');
      return {
        ...rest,
        connection_string: maskOdbcSecret(cs),
        hasPassword: !!password,
        hasSshSecret: !!(ssh_password || ssh_private_key),
        hasProxySecret: !!proxy_password,
        hasSslKeySecret: !!ssl_key_password,
        hasAwsSecret: !!aws_secret_access_key,
        hasConnectionSecret: hasOdbcSecret(cs),
      };
    });
    res.json({ success: true, connections });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/', (req, res) => {
  try {
    const { name, type, host, port, database, username, password, filepath, subsystem, ssl, sslRejectUnauthorized, timeout,
            sshEnabled, sshHost, sshPort, sshUser, sshPassword, sshPrivateKey, pooled, workspace, environment, connectionString,
            proxyType, proxyHost, proxyPort, proxyUser, proxyPassword,
            jdbcUrl, jdbcJars, jdbcDriver,
            initSql, keepAlive, driverProps,
            sslMode, sslCa, sslCert, sslKey, sslKeyPassword, sslServerName,
            authMode, awsRegion, awsAccessKeyId, awsSecretAccessKey } = req.body;
    if (!name || !type) return res.status(400).json({ success: false, error: 'Name and type are required' });
    if (!isValidType(type)) return res.status(400).json({ success: false, error: `Unsupported database type: ${type}` });

    const settingsError = checkSessionSettings({
      initSql, driverProps, type,
      ssl: { ssl_mode: sslMode, ssl_ca: sslCa, ssl_cert: sslCert, ssl_key: sslKey },
    });
    if (settingsError) return res.status(400).json({ success: false, error: settingsError });

    const db = getDb();
    const result = db.prepare(`
      INSERT INTO connections (name, type, host, port, database, username, password, filepath, subsystem, ssl, ssl_reject_unauthorized, timeout,
        ssh_enabled, ssh_host, ssh_port, ssh_user, ssh_password, ssh_private_key, pooled, workspace, environment, connection_string, proxy_type, proxy_host, proxy_port, proxy_user, proxy_password, jdbc_url, jdbc_jars, jdbc_driver, init_sql, keep_alive, driver_props,
        ssl_mode, ssl_ca, ssl_cert, ssl_key, ssl_key_password, ssl_server_name,
        auth_mode, aws_region, aws_access_key_id, aws_secret_access_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(name, type, host || '', port || 0, database || '', username || '', encryptSecret(password || ''), filepath || '', subsystem || '',
           ssl ? 1 : 0, sslRejectUnauthorized ? 1 : 0, Number(timeout) || 0,
           sshEnabled ? 1 : 0, sshHost || '', Number(sshPort) || 22, sshUser || '', encryptSecret(sshPassword || ''), encryptSecret(sshPrivateKey || ''), pooled ? 1 : 0, workspace || '', environment || '', encryptSecret(connectionString || ''),
           String(proxyType || ''), String(proxyHost || ''), Number(proxyPort) || 0, String(proxyUser || ''), encryptSecret(proxyPassword || ''),
           String(jdbcUrl || ''), String(jdbcJars || ''), String(jdbcDriver || ''),
           String(initSql || ''), Number(keepAlive) || 0, String(driverProps || ''),
           String(sslMode || ''), String(sslCa || ''), String(sslCert || ''), String(sslKey || ''),
           encryptSecret(sslKeyPassword || ''), String(sslServerName || ''),
           String(authMode || ''), String(awsRegion || ''), String(awsAccessKeyId || ''), encryptSecret(awsSecretAccessKey || ''));

    res.json({ success: true, id: result.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.put('/:id', (req, res) => {
  try {
    const { name, type, host, port, database, username, password, filepath, subsystem, ssl, sslRejectUnauthorized, timeout,
            sshEnabled, sshHost, sshPort, sshUser, sshPassword, sshPrivateKey, pooled, workspace, environment, connectionString,
            proxyType, proxyHost, proxyPort, proxyUser, proxyPassword,
            jdbcUrl, jdbcJars, jdbcDriver,
            initSql, keepAlive, driverProps,
            sslMode, sslCa, sslCert, sslKey, sslKeyPassword, sslServerName,
            authMode, awsRegion, awsAccessKeyId, awsSecretAccessKey } = req.body;
    if (type && !isValidType(type)) return res.status(400).json({ success: false, error: `Unsupported database type: ${type}` });
    const settingsError = checkSessionSettings({
      initSql, driverProps, type,
      ssl: { ssl_mode: sslMode, ssl_ca: sslCa, ssl_cert: sslCert, ssl_key: sslKey },
    });
    if (settingsError) return res.status(400).json({ success: false, error: settingsError });
    const db = getDb();
    const existing = db.prepare('SELECT password, ssh_password, ssh_private_key, connection_string, proxy_password, ssl_key_password, aws_secret_access_key FROM connections WHERE id=?').get(req.params.id);
    if (!existing) return res.status(404).json({ success: false, error: 'Connection not found' });
    // Blank secret on update means "unchanged" — keep the existing encrypted value.
    const keep = (val, prev) => (val === undefined || val === '' ? prev : encryptSecret(val));
    // The client only ever saw the connection string masked, so a mask coming
    // back means "password unchanged" rather than "password is ********".
    const nextConnString = connectionString === undefined
      ? existing.connection_string
      : encryptSecret(unmaskOdbcSecret(connectionString, decryptSecret(existing.connection_string || '')));
    db.prepare(`
      UPDATE connections SET name=?, type=?, host=?, port=?, database=?, username=?, password=?, filepath=?, subsystem=?, ssl=?, ssl_reject_unauthorized=?, timeout=?,
        ssh_enabled=?, ssh_host=?, ssh_port=?, ssh_user=?, ssh_password=?, ssh_private_key=?, pooled=?, workspace=?, environment=?, connection_string=?,
        proxy_type=?, proxy_host=?, proxy_port=?, proxy_user=?, proxy_password=?,
        jdbc_url=?, jdbc_jars=?, jdbc_driver=?, init_sql=?, keep_alive=?, driver_props=?,
        ssl_mode=?, ssl_ca=?, ssl_cert=?, ssl_key=?, ssl_key_password=?, ssl_server_name=?,
        auth_mode=?, aws_region=?, aws_access_key_id=?, aws_secret_access_key=?, updated_at=datetime('now')
      WHERE id=?
    `).run(name, type, host || '', port || 0, database || '', username || '', keep(password, existing.password), filepath || '', subsystem || '',
           ssl ? 1 : 0, sslRejectUnauthorized ? 1 : 0, Number(timeout) || 0,
           sshEnabled ? 1 : 0, sshHost || '', Number(sshPort) || 22, sshUser || '', keep(sshPassword, existing.ssh_password), keep(sshPrivateKey, existing.ssh_private_key), pooled ? 1 : 0, workspace || '', environment || '', nextConnString,
           String(proxyType || ''), String(proxyHost || ''), Number(proxyPort) || 0, String(proxyUser || ''),
           keep(proxyPassword, existing.proxy_password),
           String(jdbcUrl || ''), String(jdbcJars || ''), String(jdbcDriver || ''),
           String(initSql || ''), Number(keepAlive) || 0, String(driverProps || ''),
           String(sslMode || ''), String(sslCa || ''), String(sslCert || ''), String(sslKey || ''),
           keep(sslKeyPassword, existing.ssl_key_password), String(sslServerName || ''),
           String(authMode || ''), String(awsRegion || ''), String(awsAccessKeyId || ''),
           keep(awsSecretAccessKey, existing.aws_secret_access_key),
           req.params.id);
    closePools(req.params.id); // they were opened with the old settings
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Duplicate server-side so the (encrypted) password is copied without ever
// exposing it to the client.
router.post('/:id/duplicate', (req, res) => {
  try {
    const db = getDb();
    const c = db.prepare('SELECT * FROM connections WHERE id=?').get(req.params.id);
    if (!c) return res.status(404).json({ success: false, error: 'Connection not found' });
    const result = db.prepare(`
      INSERT INTO connections (name, type, host, port, database, username, password, filepath, subsystem, ssl, ssl_reject_unauthorized, timeout,
        ssh_enabled, ssh_host, ssh_port, ssh_user, ssh_password, ssh_private_key, pooled, workspace, environment, connection_string, proxy_type, proxy_host, proxy_port, proxy_user, proxy_password, jdbc_url, jdbc_jars, jdbc_driver, init_sql, keep_alive, driver_props,
        ssl_mode, ssl_ca, ssl_cert, ssl_key, ssl_key_password, ssl_server_name,
        auth_mode, aws_region, aws_access_key_id, aws_secret_access_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(`${c.name} (copy)`, c.type, c.host, c.port, c.database, c.username, c.password, c.filepath, c.subsystem,
           c.ssl || 0, c.ssl_reject_unauthorized || 0, c.timeout || 0,
           c.ssh_enabled || 0, c.ssh_host || '', c.ssh_port || 22, c.ssh_user || '', c.ssh_password || '', c.ssh_private_key || '',
           // A copy that silently dropped these read as a broken duplicate.
           c.pooled || 0, c.workspace || '', c.environment || '', c.connection_string || '',
           c.proxy_type || '', c.proxy_host || '', c.proxy_port || 0, c.proxy_user || '', c.proxy_password || '',
           c.jdbc_url || '', c.jdbc_jars || '', c.jdbc_driver || '',
           c.init_sql || '', c.keep_alive || 0, c.driver_props || '',
           c.ssl_mode || '', c.ssl_ca || '', c.ssl_cert || '', c.ssl_key || '',
           c.ssl_key_password || '', c.ssl_server_name || '',
           c.auth_mode || '', c.aws_region || '', c.aws_access_key_id || '', c.aws_secret_access_key || '');
    res.json({ success: true, id: result.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * GET /export?secrets=1 — every connection as a portable JSON document.
 *
 * Secrets are excluded unless explicitly asked for, because this file gets
 * emailed and committed. Including them requires the query flag AND leaves a
 * loud marker in the document itself.
 */
router.get('/export', (req, res) => {
  try {
    const includeSecrets = String(req.query.secrets || '') === '1';
    res.on('close', () => recordAudit({
      actor: req.user?.username,
      action: `EXPORT saved connections${includeSecrets ? ' with passwords' : ''}`,
      status: res.statusCode,
    }));
    // With sign-in on, decrypted passwords go to administrators only.
    if (includeSecrets && authEnabled() && !canAdmin(req.user?.role)) {
      return res.status(403).json({ success: false, error: 'Only an administrator can export saved passwords.' });
    }
    const rows = getDb().prepare('SELECT * FROM connections ORDER BY name').all();
    const doc = buildExport(rows, { includeSecrets, decrypt: decryptSecret });
    doc.exportedAt = new Date().toISOString();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition',
      `attachment; filename="connections${includeSecrets ? '-with-secrets' : ''}.json"`);
    res.send(JSON.stringify(doc, null, 2));
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/**
 * POST /import/preview — say what an import would do, without doing it.
 *
 * Separated from the import itself because overwriting a connection someone is
 * using is not recoverable, and a plan they can read first is the difference
 * between a tool and a trap.
 */
router.post('/import/preview', (req, res) => {
  try {
    const { document, onConflict = 'rename' } = req.body || {};
    const parsed = parseImport(document);
    if (!parsed.ok) return res.status(400).json({ success: false, error: parsed.error });

    const existing = getDb().prepare('SELECT name FROM connections').all();
    const plan = planImport(parsed.connections, existing, { onConflict });
    res.json({
      success: true,
      plan: plan.map(({ connection, ...rest }) => ({ ...rest, type: connection?.type })),
      summary: describePlan(plan),
      containsSecrets: parsed.containsSecrets,
      missingFiles: missingPaths(parsed.connections, (f) => existsSync(f)),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** POST /import — apply it. */
router.post('/import', (req, res) => {
  try {
    const { document, onConflict = 'rename' } = req.body || {};
    const parsed = parseImport(document);
    if (!parsed.ok) return res.status(400).json({ success: false, error: parsed.error });

    const db = getDb();
    const existing = db.prepare('SELECT name FROM connections').all();
    const plan = planImport(parsed.connections, existing, { onConflict });

    // Every column the importer is allowed to set. An allow-list rather than a
    // spread: a crafted file must not be able to write a column this code did
    // not intend, and a future column must not silently start being importable.
    const COLUMNS = [
      'name', 'type', 'host', 'port', 'database', 'username', 'filepath', 'subsystem',
      'workspace', 'environment', 'ssl', 'ssl_reject_unauthorized', 'timeout', 'pooled',
      'ssh_enabled', 'ssh_host', 'ssh_port', 'ssh_user',
      'proxy_type', 'proxy_host', 'proxy_port', 'proxy_user',
      'jdbc_url', 'jdbc_jars', 'jdbc_driver',
      'init_sql', 'keep_alive', 'driver_props',
      'ssl_mode', 'ssl_ca', 'ssl_cert', 'ssl_key', 'ssl_server_name',
      'auth_mode', 'aws_region', 'aws_access_key_id',
    ];
    const ENCRYPTED = ['password', 'ssh_password', 'ssh_private_key', 'connection_string', 'proxy_password', 'ssl_key_password', 'aws_secret_access_key'];

    let created = 0;
    let overwritten = 0;
    const skipped = [];

    const apply = db.transaction(() => {
      for (const step of plan) {
        if (step.action === 'skip') { skipped.push(step.name); continue; }
        const c = step.connection;
        if (!isValidType(c.type)) { skipped.push(`${step.name} (unsupported type ${c.type})`); continue; }

        const cols = COLUMNS.filter((k) => c[k] !== undefined);
        const vals = cols.map((k) => c[k]);
        // An export leaves an empty sign-in mode out. Overwriting must not keep the old one.
        if (step.action === 'overwrite' && c.auth_mode === undefined) { cols.push('auth_mode'); vals.push(''); }
        // Secrets are only present when the file carried them; they are
        // re-encrypted on the way in, never stored as they arrived.
        for (const k of ENCRYPTED) {
          if (c[k] !== undefined && c[k] !== '') { cols.push(k); vals.push(encryptSecret(String(c[k]))); }
        }

        if (step.action === 'overwrite') {
          const sets = cols.map((k) => `${k}=?`).join(', ');
          db.prepare(`UPDATE connections SET ${sets}, updated_at=datetime('now') WHERE name=?`)
            .run(...vals, step.name);
          overwritten += 1;
        } else {
          const placeholders = cols.map(() => '?').join(', ');
          db.prepare(`INSERT INTO connections (${cols.join(', ')}) VALUES (${placeholders})`).run(...vals);
          created += 1;
        }
      }
    });
    apply();

    res.json({ success: true, created, overwritten, skipped, summary: describePlan(plan) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.delete('/:id', (req, res) => {
  try {
    const db = getDb();
    db.prepare('DELETE FROM connections WHERE id=?').run(req.params.id);
    closePools(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ── SQLCipher: is the file encrypted, and encrypt / change key / decrypt ──────
function sqliteConn(req, res) {
  const row = getDb().prepare('SELECT * FROM connections WHERE id=?').get(req.params.id);
  if (!row) { res.status(404).json({ success: false, error: 'Connection not found' }); return null; }
  if (row.type !== 'sqlite') { res.status(400).json({ success: false, error: 'Encryption is for SQLite files only.' }); return null; }
  return resolveConnEnv(decryptConnSecrets(row));
}

router.get('/:id/encryption', (req, res) => {
  try {
    const conn = sqliteConn(req, res);
    if (!conn) return;
    const kind = sqliteFileKind(conn.filepath);
    if (kind === 'missing') return res.json({ success: false, error: 'The database file does not exist or is empty.' });
    res.json({ success: true, encrypted: kind !== 'plain' });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/:id/encryption', async (req, res) => {
  try {
    if (process.env.ALLOW_DB_WRITES !== '1') {
      return res.status(403).json({ success: false, code: 'READ_ONLY', error: 'This rewrites the database file. Start the server with ALLOW_DB_WRITES=1 to allow it.' });
    }
    const conn = sqliteConn(req, res);
    if (!conn) return;
    const { newKey = '', confirm } = req.body || {};
    if (typeof newKey !== 'string') return res.status(400).json({ success: false, error: 'newKey must be text' });
    if (confirm !== conn.name) return res.status(400).json({ success: false, code: 'CONFIRM_REQUIRED', error: `Type "${conn.name}" to confirm.` });
    await changeSqliteKey(conn.filepath, conn.password, newKey);
    getDb().prepare("UPDATE connections SET password=?, updated_at=datetime('now') WHERE id=?").run(encryptSecret(newKey), conn.id);
    res.json({ success: true, encrypted: !!newKey });
  } catch (err) {
    res.json({ success: false, error: err.message });
  }
});

router.post('/test/:id', async (req, res) => {
  try {
    const db = getDb();
    const conn = db.prepare('SELECT * FROM connections WHERE id=?').get(req.params.id);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    decryptConnSecrets(conn);
    const result = await testConnection(conn);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/test', async (req, res) => {
  try {
    const { type } = req.body || {};
    if (!isValidType(type)) return res.status(400).json({ success: false, error: `Unsupported database type: ${type}` });
    const result = await testConnection(req.body);
    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
