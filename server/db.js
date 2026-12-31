import Database from 'better-sqlite3';
import { ensureHistoryTable } from './vcs.js';
import { ensureJobTables } from './scheduler.js';
import { ensureDumpTable } from './dumpStore.js';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// DB_PATH env override lets tests (and alternate deployments) use a different file.
const DB_PATH = process.env.DB_PATH || join(__dirname, '..', 'data', 'connections.db');

let db;

export function getDb() {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    // No CHECK on `type` — the set of supported engines is defined in drivers.js
    // (ENGINES) and validated at the API layer, so adding engines doesn't require a
    // schema migration.
    db.exec(`
      CREATE TABLE IF NOT EXISTS connections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        host TEXT DEFAULT '',
        port INTEGER DEFAULT 0,
        database TEXT DEFAULT '',
        username TEXT DEFAULT '',
        password TEXT DEFAULT '',
        filepath TEXT DEFAULT '',
        subsystem TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      )
    `);
    try { db.exec(`ALTER TABLE connections ADD COLUMN subsystem TEXT DEFAULT ''`); } catch { /* column may already exist */ }
    // Additive columns for the connection-system overhaul (SSL/TLS + timeout).
    // Each guarded independently so partially-migrated installs self-heal.
    try { db.exec(`ALTER TABLE connections ADD COLUMN ssl INTEGER DEFAULT 0`); } catch { /* exists */ }
    try { db.exec(`ALTER TABLE connections ADD COLUMN ssl_reject_unauthorized INTEGER DEFAULT 0`); } catch { /* exists */ }
    try { db.exec(`ALTER TABLE connections ADD COLUMN timeout INTEGER DEFAULT 0`); } catch { /* exists */ }
    // SSH tunnel fields (optional; secrets encrypted on write like passwords).
    try { db.exec(`ALTER TABLE connections ADD COLUMN ssh_enabled INTEGER DEFAULT 0`); } catch { /* exists */ }
    try { db.exec(`ALTER TABLE connections ADD COLUMN ssh_host TEXT DEFAULT ''`); } catch { /* exists */ }
    try { db.exec(`ALTER TABLE connections ADD COLUMN ssh_port INTEGER DEFAULT 22`); } catch { /* exists */ }
    try { db.exec(`ALTER TABLE connections ADD COLUMN ssh_user TEXT DEFAULT ''`); } catch { /* exists */ }
    try { db.exec(`ALTER TABLE connections ADD COLUMN ssh_password TEXT DEFAULT ''`); } catch { /* exists */ }
    try { db.exec(`ALTER TABLE connections ADD COLUMN ssh_private_key TEXT DEFAULT ''`); } catch { /* exists */ }
    // Opt-in connection pooling (drivers.js reuses a cached pool + auto-reconnect).
    try { db.exec(`ALTER TABLE connections ADD COLUMN pooled INTEGER DEFAULT 0`); } catch { /* exists */ }
    // Workspace/project grouping — a free-text folder label so connections can be
    // organized like DBeaver projects. Empty string = ungrouped.
    try { db.exec(`ALTER TABLE connections ADD COLUMN workspace TEXT DEFAULT ''`); } catch { /* exists */ }
    // Environment marking (''|'dev'|'staging'|'production'). Purely advisory, but
    // the UI colours a production connection and demands an extra confirmation
    // before anything schema-changing or destructive runs against it.
    try { db.exec(`ALTER TABLE connections ADD COLUMN environment TEXT DEFAULT ''`); } catch { /* exists */ }
    // Full ODBC connection string. ODBC has no host/port convention — each
    // driver defines its own keywords — so the generic engine takes the whole
    // string (or a DSN name in `database`).
    try { db.exec(`ALTER TABLE connections ADD COLUMN connection_string TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN proxy_type TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN proxy_host TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN proxy_port INTEGER DEFAULT 0`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN proxy_user TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN proxy_password TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN jdbc_url TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN jdbc_jars TEXT DEFAULT ''`); } catch { /* exists */ }
  // Per-connection session settings: statements run on each new session,
  // keep-alive in seconds, and vendor driver properties as a JSON object.
  try { db.exec(`ALTER TABLE connections ADD COLUMN init_sql TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN keep_alive INTEGER DEFAULT 0`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN driver_props TEXT DEFAULT ''`); } catch { /* exists */ }
  // The command-line console writes past every read-only protection, so each connection allows it for itself.
  try { db.exec(`ALTER TABLE connections ADD COLUMN console_allowed INTEGER DEFAULT 0`); } catch { /* exists */ }
  // TLS: a mode (libpq's six) plus certificate paths. The old ssl /
  // ssl_reject_unauthorized columns stay, because sslConfig.js maps them onto a
  // mode so saved connections keep the behaviour they had.
  try { db.exec(`ALTER TABLE connections ADD COLUMN ssl_mode TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN ssl_ca TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN ssl_cert TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN ssl_key TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN ssl_key_password TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN ssl_server_name TEXT DEFAULT ''`); } catch { /* exists */ }
  // AWS IAM auth: a mode flag plus the credentials used to mint the RDS token.
  // The secret key is encrypted like every other secret.
  try { db.exec(`ALTER TABLE connections ADD COLUMN auth_mode TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN aws_region TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN aws_access_key_id TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN aws_secret_access_key TEXT DEFAULT ''`); } catch { /* exists */ }
  try { db.exec(`ALTER TABLE connections ADD COLUMN jdbc_driver TEXT DEFAULT ''`); } catch { /* exists */ }

    // Migrate existing installs: the original table had a CHECK constraint limiting
    // `type` to 4 engines. Rebuild it without the CHECK so new engines can be stored.
    const ddl = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='connections'`).get();
    if (ddl && /CHECK\s*\(\s*type\s+IN/i.test(ddl.sql || '')) {
      db.exec('BEGIN');
      try {
        db.exec(`
          CREATE TABLE connections_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            type TEXT NOT NULL,
            host TEXT DEFAULT '', port INTEGER DEFAULT 0, database TEXT DEFAULT '',
            username TEXT DEFAULT '', password TEXT DEFAULT '', filepath TEXT DEFAULT '',
            subsystem TEXT DEFAULT '',
            created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
          )`);
        db.exec(`INSERT INTO connections_new SELECT id,name,type,host,port,database,username,password,filepath,subsystem,created_at,updated_at FROM connections`);
        db.exec('DROP TABLE connections');
        db.exec('ALTER TABLE connections_new RENAME TO connections');
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }

    // Server-side schema version store (first slice of the backend model). A schema
    // is identified by name; each saved version is an immutable JSON snapshot.
    db.exec(`
      CREATE TABLE IF NOT EXISTS schemas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        working_doc TEXT,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      )
    `);
    // Mutable live working state (distinct from immutable versions). Guarded for installs
    // created before this column existed.
    try { db.exec(`ALTER TABLE schemas ADD COLUMN working_doc TEXT`); } catch { /* exists */ }
    // Counts the saves of working_doc, so one based on an older copy can be refused. A copy
    // saved before the column existed is revision 1: 0 means "has never seen a saved copy".
    // working_writer is the browser tab that made the last save.
    try { db.exec(`ALTER TABLE schemas ADD COLUMN working_writer TEXT`); } catch { /* exists */ }
    try {
      db.exec(`ALTER TABLE schemas ADD COLUMN working_rev INTEGER NOT NULL DEFAULT 0`);
      db.exec(`UPDATE schemas SET working_rev=1 WHERE working_doc IS NOT NULL`);
    } catch { /* exists */ }
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        schema_id INTEGER NOT NULL REFERENCES schemas(id) ON DELETE CASCADE,
        message TEXT DEFAULT '',
        author TEXT DEFAULT '',
        doc TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_schema_versions_schema ON schema_versions(schema_id, id DESC)`);

    // Users & sessions (auth — enforced only when REQUIRE_AUTH=1).
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'editor',
        created_at TEXT DEFAULT (datetime('now'))
      )
    `);
    // Who a single sign-on account is at its provider (issuer and subject). Empty for the others.
    try { db.exec('ALTER TABLE users ADD COLUMN external_id TEXT'); } catch { /* exists */ }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_external_id ON users(external_id)');
    db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
      )
    `);
    // Sessions from before tokens were stored as digests can never match again.
    db.exec("DELETE FROM sessions WHERE token NOT LIKE 'sha256:%'");

    // Append-only audit trail of mutating API actions (who did what, when).
    db.exec(`
      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor TEXT NOT NULL DEFAULT 'anonymous',
        action TEXT NOT NULL,
        status INTEGER,
        reason TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now'))
      )
    `);
    try { db.exec(`ALTER TABLE audit_log ADD COLUMN reason TEXT DEFAULT ''`); } catch { /* exists */ }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_audit_log_id ON audit_log(id DESC)`);

    // Query history for the SQL editor: one row per executed query (SQL, target
    // database, wall-clock ms, result row count, success flag, timestamp).
    db.exec(`
      CREATE TABLE IF NOT EXISTS query_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connection_id INTEGER,
        sql TEXT NOT NULL,
        database TEXT DEFAULT '',
        ms INTEGER,
        row_count INTEGER,
        success INTEGER,
        ran_at TEXT DEFAULT (datetime('now'))
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_query_history_conn ON query_history(connection_id, id DESC)`);

    // Saved SQL scripts — named, reusable queries for the SQL editor (DataGrip's
    // "SQL scripts" / DBeaver's saved SQL). connection_id is a soft hint (which
    // connection the script was authored against); NULL means "any".
    db.exec(`
      CREATE TABLE IF NOT EXISTS saved_scripts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        sql TEXT NOT NULL DEFAULT '',
        connection_id INTEGER,
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now'))
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_saved_scripts_name ON saved_scripts(name)`);

    // Projects shared by everyone on this server, and what each holds (forms,
    // reports, scripts, queries). `version` lets a save notice someone else's.
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS project_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id INTEGER NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        payload TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT DEFAULT (datetime('now')),
        UNIQUE (project_id, kind, name)
      );
    `);

    // Virtual / logical foreign keys — user-declared relationships that the live
    // database doesn't enforce (or hasn't declared). Rendered on the ERD and used
    // for FK navigation exactly like real FKs. Scoped to a connection + database.
    db.exec(`
      CREATE TABLE IF NOT EXISTS virtual_fks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connection_id INTEGER NOT NULL,
        database TEXT DEFAULT '',
        from_table TEXT NOT NULL,
        from_column TEXT NOT NULL,
        to_table TEXT NOT NULL,
        to_column TEXT NOT NULL,
        created_at TEXT DEFAULT (datetime('now'))
      )
    `);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_virtual_fks_scope ON virtual_fks(connection_id, database)`);

    // Local history for saved scripts: every save keeps the previous text.
    ensureHistoryTable(db);
    // Scheduled jobs and their run history.
    ensureJobTables(db);
    ensureDumpTable(db);
  }
  return db;
}
