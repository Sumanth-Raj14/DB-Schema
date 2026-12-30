/**
 * serverInfo.js — what each engine can tell about itself: the tabs of the
 * Server info window.
 *
 * One entry per engine kind, one line per tab. Every query is a fixed text;
 * nothing a person typed is ever put into one. `ask` runs it:
 *
 *   SQL, CQL, Cypher  ask(text)      → { rows, fields }, or it throws
 *   the others        ask(…)         → the server's own answer, see OPEN
 *
 * A tab is one text, a list of texts of which the first that works counts (the
 * newest version first), or a function.
 *
 * The first tab opens by itself, so it is one that every sign-in may read.
 * Queries on users name their columns: the same tables hold password hashes.
 */

const HIDDEN = '********';
const SECRET_NAME = /passw|passphrase|secret|token|credential|private_?key|access_?key|api_?key/i;
// About a password, not one: password_encryption, validate_password.length, ssl_passphrase_command_supports_reload.
const ABOUT = /(?:path|file|dir|directory|encryption|policy|plugin|lifetime|length|count|interval|method|type|check\w*|history|hashing|algorithm|errors|reload|enabled|validation|expired|required)$/i;
const SAYS_NOTHING = /^(?:|on|off|y|n|yes|no|true|false|none|null|default)$/i;

/** A text with the passwords inside it hidden: password=…, "secret": "…", ://user:…@ */
const redactText = (s) => s
  .replace(/((?:passw(?:or)?d|pwd|passphrase|secret|token|private_?key|access_?key|api_?key)\w*["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&"'})\]]+)/gi, `$1${HIDDEN}`)
  .replace(/(:\/\/[^\s:/@]*:)[^\s/@]+@/g, `$1${HIDDEN}@`);

/**
 * The only way out for a row, so that no tab can show a password: settings hold
 * the passwords of keystores, of replication and of object storage. Pure.
 */
export function redactRow(row) {
  const keys = Object.keys(row);
  const name = row[keys.find((k) => /^(?:name|key)$/i.test(k))];
  const named = (n) => SECRET_NAME.test(n) && !ABOUT.test(n);
  return Object.fromEntries(keys.map((k) => {
    const v = row[k];
    if (v === null || v === undefined || v instanceof Date) return [k, v ?? null];
    const text = typeof v === 'object' ? JSON.stringify(v) : v;
    if (typeof text === 'boolean' || SAYS_NOTHING.test(String(text))) return [k, text];
    if (named(k) || (/value|^default$/i.test(k) && typeof name === 'string' && named(name))) return [k, HIDDEN];
    return [k, typeof text === 'string' ? redactText(text) : text];
  }));
}

/** One row, or one object, as a list of names and values. */
const pairs = (row, more = {}) => Object.entries(row ?? {}).filter(([, v]) => v !== null && v !== undefined).map(([name, value]) => ({ ...more, name, value }));

/** { a: { b: 1 } } as { 'a.b': 1 }. A list stays one value. */
function flat(o, at = '', out = {}) {
  for (const [k, v] of Object.entries(o ?? {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) flat(v, `${at}${k}.`, out);
    else out[at + k] = v;
  }
  return out;
}

/** The first text that works. When none does, what the first one said: it is the one for a current version. */
async function firstOf(ask, texts) {
  let said;
  for (const text of texts) {
    try { return await ask(text); } catch (err) { said ??= err; }
  }
  throw said;
}

/** A query that gives one row, shown as names and values. */
const facts = (...texts) => async (ask) => pairs((await firstOf(ask, texts)).rows[0]);

/** Lines of name="value" as Prometheus writes its numbers. */
const metricLines = (text) => String(text).split('\n').filter((l) => l && l[0] !== '#').map((l) => {
  const cut = l.lastIndexOf(' ');
  return { name: l.slice(0, cut), value: Number(l.slice(cut + 1)) };
});

const PRAGMA = (names) => names.map((n) => `SELECT '${n}' AS name, CAST(${n} AS TEXT) AS value FROM pragma_${n}`).join(' UNION ALL ');

const SHOW_AS_PAIRS = (text) => async (ask) => (await ask(text)).rows.map((r) => ({ name: r.Variable_name, value: r.Value }));

export const VIEWS = {
  sqlite: {
    overview: `SELECT 'sqlite_version' AS name, sqlite_version() AS value
      UNION ALL SELECT 'file', file FROM pragma_database_list WHERE name = 'main'
      UNION ALL SELECT 'size_bytes', CAST(page_size * page_count AS TEXT) FROM pragma_page_size, pragma_page_count
      UNION ALL SELECT type || 's', CAST(count(*) AS TEXT) FROM sqlite_schema GROUP BY type`,
    // These are stored in the file. The others (foreign_keys, cache_size, …) belong to each connection.
    settings: PRAGMA(['page_size', 'page_count', 'freelist_count', 'encoding', 'journal_mode', 'auto_vacuum', 'user_version', 'application_id', 'schema_version']),
    databases: 'SELECT seq, name, file FROM pragma_database_list',
    extensions: `SELECT 'module' AS kind, name FROM pragma_module_list
      UNION ALL SELECT 'collation', name FROM pragma_collation_list
      UNION ALL SELECT 'compile option', compile_options FROM pragma_compile_options ORDER BY 1, 2`,
    functions: `SELECT name, CASE type WHEN 's' THEN 'scalar' WHEN 'a' THEN 'aggregate' ELSE 'aggregate or window' END AS type,
      CASE WHEN narg = -1 THEN 'any' WHEN narg < -1 THEN (-2 - narg) || ' or more' ELSE CAST(narg AS TEXT) END AS arguments FROM pragma_function_list GROUP BY name, type, narg ORDER BY name, narg`,
  },

  postgres: {
    overview: facts(
      `SELECT version() AS version, current_database() AS "database", current_user AS "user", pg_postmaster_start_time() AS started,
        pg_is_in_recovery() AS is_replica, current_setting('max_connections') AS max_connections, current_setting('server_encoding') AS encoding,
        current_setting('TimeZone') AS time_zone, pg_database_size(current_database()) AS database_bytes`,
      'SELECT version() AS version'),
    roles: 'SELECT rolname AS role, rolsuper AS superuser, rolcreatedb AS create_db, rolcanlogin AS can_login, rolconnlimit AS conn_limit FROM pg_roles ORDER BY rolname',
    databases: [`SELECT datname AS name, pg_catalog.pg_get_userbyid(datdba) AS owner, pg_encoding_to_char(encoding) AS encoding, datcollate AS collation,
      datconnlimit AS conn_limit, CASE WHEN has_database_privilege(oid, 'CONNECT') THEN pg_database_size(oid) END AS size_bytes
      FROM pg_database ORDER BY datname`, 'SELECT datname AS name FROM pg_database ORDER BY datname'],
    extensions: 'SELECT extname AS extension, extversion AS version FROM pg_extension ORDER BY extname',
    tablespaces: 'SELECT spcname AS tablespace, pg_catalog.pg_get_userbyid(spcowner) AS owner FROM pg_tablespace ORDER BY spcname',
    locks: `SELECT l.pid, l.locktype AS lock_type, l.mode, l.granted, c.relname AS relation
      FROM pg_locks l LEFT JOIN pg_class c ON c.oid = l.relation
      ORDER BY l.granted, l.pid LIMIT 500`,
    settings: ['SELECT name, setting AS value, unit, category FROM pg_settings ORDER BY category, name', 'SHOW ALL'],
  },

  mysql: {
    overview: async (ask) => {
      const wanted = ['version', 'version_comment', 'version_compile_os', 'hostname', 'port', 'datadir', 'character_set_server', 'collation_server', 'default_storage_engine', 'time_zone', 'max_connections', 'read_only', 'sql_mode'];
      const rows = await SHOW_AS_PAIRS(`SHOW VARIABLES WHERE Variable_name IN ('${wanted.join("', '")}')`)(ask);
      return rows.sort((a, b) => wanted.indexOf(a.name) - wanted.indexOf(b.name));
    },
    settings: SHOW_AS_PAIRS('SHOW GLOBAL VARIABLES'),
    status: SHOW_AS_PAIRS('SHOW GLOBAL STATUS'),
    databases: 'SELECT SCHEMA_NAME AS name, DEFAULT_CHARACTER_SET_NAME AS character_set, DEFAULT_COLLATION_NAME AS collation FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME',
    users: [
      'SELECT User AS user, Host AS host, plugin, account_locked, password_expired FROM mysql.user ORDER BY User, Host',
      'SELECT User AS user, Host AS host, plugin FROM mysql.user ORDER BY User, Host',   // MariaDB
      'SELECT DISTINCT GRANTEE AS user FROM information_schema.USER_PRIVILEGES ORDER BY 1',   // without rights on mysql.user: oneself
    ],
    extensions: 'SELECT PLUGIN_NAME AS name, PLUGIN_TYPE AS type, PLUGIN_VERSION AS version, PLUGIN_STATUS AS status FROM information_schema.PLUGINS ORDER BY PLUGIN_TYPE, PLUGIN_NAME',
    locks: [
      `SELECT ENGINE AS engine, ENGINE_TRANSACTION_ID AS transaction_id, OBJECT_SCHEMA AS \`database\`, OBJECT_NAME AS \`table\`, INDEX_NAME AS index_name,
        LOCK_TYPE AS lock_type, LOCK_MODE AS lock_mode, LOCK_STATUS AS lock_status FROM performance_schema.data_locks LIMIT 500`,
      'SELECT lock_trx_id AS transaction_id, lock_table AS `table`, lock_index AS index_name, lock_type, lock_mode FROM information_schema.INNODB_LOCKS LIMIT 500',   // MariaDB, MySQL 5.7
    ],
  },

  mssql: {
    overview: facts(`SELECT CAST(SERVERPROPERTY('ServerName') AS nvarchar(256)) AS server, CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128)) AS version,
      CAST(SERVERPROPERTY('ProductLevel') AS nvarchar(128)) AS level, CAST(SERVERPROPERTY('Edition') AS nvarchar(128)) AS edition,
      CAST(SERVERPROPERTY('Collation') AS nvarchar(128)) AS collation, CAST(SERVERPROPERTY('IsClustered') AS int) AS is_clustered,
      CAST(SERVERPROPERTY('IsFullTextInstalled') AS int) AS full_text_installed, DB_NAME() AS [database], SUSER_SNAME() AS [user], @@VERSION AS details`,
    'SELECT @@VERSION AS version'),
    settings: [
      `SELECT name, CAST(value AS nvarchar(256)) AS value, CAST(value_in_use AS nvarchar(256)) AS value_in_use, CAST(minimum AS nvarchar(256)) AS minimum,
        CAST(maximum AS nvarchar(256)) AS maximum, is_dynamic, description FROM sys.configurations ORDER BY name`,
      'SELECT name, CAST(value AS nvarchar(256)) AS value FROM sys.database_scoped_configurations ORDER BY name',   // Azure SQL Database
    ],
    databases: `SELECT name, state_desc AS state, recovery_model_desc AS recovery_model, compatibility_level, collation_name AS collation, is_read_only, create_date AS created
      FROM sys.databases ORDER BY name`,
    users: [
      `SELECT name, type_desc AS type, is_disabled, default_database_name AS default_database, create_date AS created
        FROM sys.server_principals WHERE name NOT LIKE '##%' ORDER BY CASE type WHEN 'R' THEN 1 ELSE 0 END, name`,
      'SELECT name, type_desc AS type, create_date AS created FROM sys.database_principals ORDER BY CASE type WHEN \'R\' THEN 1 ELSE 0 END, name',   // Azure SQL Database
    ],
    files: [
      'SELECT DB_NAME(database_id) AS [database], name, type_desc AS type, CAST(size AS bigint) * 8192 AS size_bytes, state_desc AS state, physical_name AS [file] FROM sys.master_files ORDER BY 1, type',
      'SELECT name, type_desc AS type, CAST(size AS bigint) * 8192 AS size_bytes, state_desc AS state, physical_name AS [file] FROM sys.database_files ORDER BY type',
    ],
    locks: `SELECT TOP 500 request_session_id AS session_id, DB_NAME(resource_database_id) AS [database], resource_type, request_mode AS mode, request_status AS status
      FROM sys.dm_tran_locks ORDER BY request_status DESC, request_session_id`,
  },

  // Column names from Oracle's 19c reference. Never run against an Oracle server.
  oracle: {
    overview: ['SELECT PRODUCT, VERSION, STATUS FROM PRODUCT_COMPONENT_VERSION', 'SELECT BANNER FROM V$VERSION'],
    settings: 'SELECT NAME, VALUE, ISDEFAULT, ISSES_MODIFIABLE, ISSYS_MODIFIABLE, DESCRIPTION FROM V$PARAMETER ORDER BY NAME',
    users: ['SELECT USERNAME, USER_ID, CREATED, ORACLE_MAINTAINED FROM ALL_USERS ORDER BY USERNAME', 'SELECT USERNAME, USER_ID, CREATED FROM ALL_USERS ORDER BY USERNAME'],
    tablespaces: ['SELECT TABLESPACE_NAME, STATUS, CONTENTS, BLOCK_SIZE, BIGFILE, ENCRYPTED FROM DBA_TABLESPACES ORDER BY TABLESPACE_NAME',
      'SELECT TABLESPACE_NAME, STATUS, CONTENTS, BLOCK_SIZE, BIGFILE, ENCRYPTED FROM USER_TABLESPACES ORDER BY TABLESPACE_NAME'],
    locks: 'SELECT SID, TYPE, ID1, ID2, LMODE, REQUEST, CTIME, BLOCK FROM V$LOCK WHERE ROWNUM <= 500',
  },

  duckdb: {
    overview: facts(`SELECT version() AS version, current_database() AS "database", current_schema() AS "schema", current_setting('threads') AS threads,
      current_setting('memory_limit') AS memory_limit, current_setting('TimeZone') AS time_zone`, 'SELECT version() AS version'),
    settings: 'SELECT name, value, scope, description FROM duckdb_settings() ORDER BY name',
    databases: 'SELECT database_name AS name, path AS file, type, readonly, internal FROM duckdb_databases() ORDER BY internal, name',
    extensions: 'SELECT extension_name AS name, loaded, installed, extension_version AS version, description FROM duckdb_extensions() ORDER BY loaded DESC, name',
    memory: 'SELECT tag, memory_usage_bytes, temporary_storage_bytes FROM duckdb_memory() ORDER BY memory_usage_bytes DESC',
    functions: 'SELECT DISTINCT function_name AS name, function_type AS type, schema_name AS "schema" FROM duckdb_functions() ORDER BY 1',
  },

  questdb: {
    overview: facts('SELECT build() AS build, current_database() AS "database", current_user() AS "user"', 'SELECT build() AS build'),
    settings: ['SELECT property_path AS name, value, value_source, reloadable FROM (SHOW PARAMETERS) ORDER BY name'],
    storage: 'SELECT tableName AS "table", walEnabled AS wal, partitionBy AS partition_by, partitionCount AS partitions, rowCount AS rows, diskSize AS size_bytes FROM table_storage() ORDER BY tableName',
    memory: 'SELECT memory_tag AS tag, bytes FROM memory_metrics() ORDER BY bytes DESC',
    functions: 'SELECT name, signature, runtime_constant, type FROM functions() ORDER BY name',
  },

  // Names from Snowflake's documentation. Only ever run against a stand-in.
  snowflake: {
    overview: facts(`SELECT CURRENT_VERSION() AS "version", CURRENT_ACCOUNT() AS "account", CURRENT_REGION() AS "region", CURRENT_USER() AS "user",
      CURRENT_ROLE() AS "role", CURRENT_WAREHOUSE() AS "warehouse", CURRENT_DATABASE() AS "database"`),
    settings: 'SHOW PARAMETERS',
    databases: 'SHOW DATABASES',
    warehouses: 'SHOW WAREHOUSES',
    users: 'SHOW USERS',
    roles: 'SHOW ROLES',
  },

  // Names from Google's documentation. Only ever run against a stand-in.
  bigquery: {
    overview: async (ask, conn) => {
      const { rows: [who] } = await ask('SELECT @@project_id AS project, SESSION_USER() AS user');
      return pairs({ ...who, location: bigqueryRegion(conn) });
    },
    databases: (ask, conn) => ask(`SELECT schema_name AS name, location, creation_time AS created, last_modified_time AS modified FROM \`region-${bigqueryRegion(conn)}\`.INFORMATION_SCHEMA.SCHEMATA ORDER BY schema_name`),
    settings: (ask, conn) => ask(`SELECT option_name AS name, option_value AS value, option_set_level AS set_at, option_description AS description FROM \`region-${bigqueryRegion(conn)}\`.INFORMATION_SCHEMA.EFFECTIVE_PROJECT_OPTIONS ORDER BY option_name`),
  },

  // Names from Databricks' documentation. Only ever run against a stand-in.
  databricks: {
    overview: facts('SELECT current_version().dbsql_version AS version, version() AS spark, current_user() AS user, current_catalog() AS catalog', 'SELECT version() AS version'),
    settings: 'SET -v',
    databases: 'SHOW CATALOGS',
    users: 'SHOW USERS',
    groups: 'SHOW GROUPS',
  },

  cassandra: {
    overview: facts('SELECT cluster_name, release_version, cql_version, native_protocol_version, data_center, rack, partitioner, host_id, schema_version FROM system.local'),
    nodes: async (ask) => {
      const here = await ask('SELECT broadcast_address, data_center, rack, release_version, host_id, schema_version FROM system.local');
      const peers = await ask('SELECT peer, data_center, rack, release_version, host_id, schema_version FROM system.peers');
      return [...here.rows.map(({ broadcast_address: address, ...r }) => ({ address, ...r })), ...peers.rows.map(({ peer: address, ...r }) => ({ address, ...r }))];
    },
    keyspaces: 'SELECT keyspace_name, durable_writes, replication FROM system_schema.keyspaces',
    users: async (ask) => (await ask('LIST ROLES')).rows.map(({ role, super: superuser, login }) => ({ role, superuser, can_login: login })),
    settings: cassandra4('SELECT name, value FROM system_views.settings'),
    clients: cassandra4('SELECT address, port, username, driver_name, driver_version, request_count, ssl_enabled FROM system_views.clients'),
  },

  neo4j: {
    overview: async (ask) => {
      const { rows } = await ask('CALL dbms.components() YIELD name, versions, edition RETURN name, versions[0] AS version, edition');
      return rows.flatMap((r) => pairs({ product: r.name, version: r.version, edition: r.edition }));
    },
    databases: 'SHOW DATABASES YIELD name, type, access, address, role, currentStatus, default RETURN *',
    users: ['SHOW USERS YIELD user, roles, passwordChangeRequired, suspended RETURN *', 'SHOW USERS YIELD user, passwordChangeRequired RETURN *'],
    settings: ['SHOW SETTINGS YIELD name, value, isDynamic, description RETURN *', 'CALL dbms.listConfig() YIELD name, value, dynamic, description RETURN *'],
    indexes: 'SHOW INDEXES YIELD name, type, state, entityType, labelsOrTypes, properties RETURN *',
    functions: 'SHOW PROCEDURES YIELD name, mode, description RETURN *',
  },

  // ask(command) → the server's answer on the admin database.
  mongodb: {
    overview: async (ask) => {
      const { version, gitVersion, allocator, bits, maxBsonObjectSize, storageEngines } = await ask({ buildInfo: 1 });
      const { setName, isWritablePrimary, maxWireVersion } = await ask({ hello: 1 });
      const host = await ask({ hostInfo: 1 }).catch(() => ({}));   // needs a role of its own
      return pairs({ version, gitVersion, allocator, bits, storageEngines, maxBsonObjectSize, replicaSet: setName, isWritablePrimary, maxWireVersion,
        host: host.system?.hostname, os: host.os?.name, osVersion: host.os?.version, cores: host.system?.numCores, memoryMB: host.system?.memSizeMB });
    },
    databases: async (ask) => (await ask({ listDatabases: 1 })).databases.map(({ name, sizeOnDisk, empty }) => ({ name, size_bytes: sizeOnDisk, empty })),
    users: async (ask) => (await ask({ usersInfo: { forAllDBs: true } })).users.map((u) => ({ user: u.user, database: u.db, roles: (u.roles ?? []).map((r) => `${r.role}@${r.db}`).join(', ') })),
    settings: async (ask) => { const { ok: _ok, ...all } = await ask({ getParameter: '*' }); return pairs(flat(all)); },
    status: async (ask) => { const { ok: _ok, ...all } = await ask({ serverStatus: 1 }); return pairs(flat(all)); },
  },

  // ask(…words) → the reply to one command. CONFIG GET and ACL LIST are not asked: they show passwords.
  redis: {
    overview: async (ask) => redisInfo(await ask('INFO', 'server')).map(({ name, value }) => ({ name, value })),
    status: async (ask) => redisInfo(await ask('INFO')),
    databases: async (ask) => redisInfo(await ask('INFO', 'keyspace')).map(({ name, value }) => ({ name, ...words(value, ',') })),
    clients: async (ask) => String(await ask('CLIENT', 'LIST')).split('\n').filter(Boolean).map((l) => {
      const { id, user, addr, name, db, age, idle, cmd } = words(l, ' ');
      return { id, user, address: addr, name, database: db, age_seconds: age, idle_seconds: idle, last_command: cmd };
    }),
    users: async (ask) => (await ask('ACL', 'USERS').catch((err) => {
      throw /unknown command/i.test(err.message) ? new Error('This server has no users, only one password. Redis has users from version 6.') : err;
    })).map((user) => ({ user })),
    extensions: async (ask) => (await ask('MODULE', 'LIST')).map((m) => {
      const at = (k) => m[m.findIndex((x, i) => i % 2 === 0 && x === k) + 1];
      return { name: at('name'), version: at('ver') };
    }),
  },

  // ask(path) → JSON.
  elasticsearch: {
    overview: async (ask) => {
      const { name, cluster_name: cluster, version } = await ask('/');
      const { status, number_of_nodes: nodes, active_shards: shards, unassigned_shards: unassigned } = await ask('/_cluster/health').catch(() => ({}));
      return pairs({ cluster, node: name, product: version.distribution ?? 'elasticsearch', version: version.number, lucene: version.lucene_version, built: version.build_date, health: status, nodes, active_shards: shards, unassigned_shards: unassigned });
    },
    nodes: (ask) => ask('/_cat/nodes?format=json&h=name,ip,version,node.role,master,cpu,load_1m,heap.percent,ram.percent,disk.used_percent,uptime'),
    indices: (ask) => ask('/_cat/indices?format=json&s=index&expand_wildcards=all&h=index,health,status,pri,rep,docs.count,store.size,creation.date.string'),
    settings: async (ask) => {
      const by = await ask('/_cluster/settings?include_defaults=true&flat_settings=true');
      return ['persistent', 'transient', 'defaults'].flatMap((from) => pairs(by[from]).map((r) => ({ ...r, from })));
    },
    users: async (ask) => {
      const { version } = await ask('/');
      const all = await ask(version.distribution === 'opensearch' ? '/_plugins/_security/api/internalusers' : '/_security/user').catch((err) => {
        throw /no handler found|must be explicitly enabled|security is (?:not enabled|disabled)/i.test(err.message) ? new Error('This server has no users: its security is switched off.') : err;
      });
      return Object.entries(all).map(([user, u]) => ({ user, full_name: u.full_name, roles: (u.roles ?? u.backend_roles ?? []).join(', '), enabled: u.enabled ?? null }));
    },
    extensions: (ask) => ask('/_cat/plugins?format=json&h=name,component,version'),
  },

  // ask = { major, ql(text) → series, sql(text) → rows, json(path), text(path) }
  influxdb: {
    overview: async (ask) => {
      if (ask.major === 1) return influxSections(await ask.ql('SHOW DIAGNOSTICS'), (n) => !n.startsWith('config'));
      if (ask.major === 3) return pairs(await ask.json('/ping'));
      return pairs(await ask.json('/health'));
    },
    databases: async (ask) => {
      if (ask.major === 2) return (await ask.json('/api/v2/buckets?limit=100')).buckets.map((b) => ({ name: b.name, type: b.type, retention_seconds: b.retentionRules?.[0]?.everySeconds ?? 0, created: b.createdAt, description: b.description }));
      const names = (await ask.ql('SHOW DATABASES'))[0]?.values.map((v) => v[0]) ?? [];
      if (ask.major === 3) return names.map((name) => ({ name }));
      const out = [];
      for (const name of names) {
        const [s] = await ask.ql(`SHOW RETENTION POLICIES ON "${name.replace(/[\\"]/g, '\\$&')}"`);
        for (const v of s?.values ?? []) out.push({ name, ...Object.fromEntries(s.columns.map((c, i) => [c === 'name' ? 'retention_policy' : c, v[i]])) });
      }
      return out;
    },
    users: async (ask) => {
      if (ask.major === 3) throw new Error('InfluxDB 3 has no users. It has tokens, and those are not shown here.');
      if (ask.major === 2) return (await ask.json('/api/v2/users?limit=100')).users.map((u) => ({ user: u.name, status: u.status }));
      const [s] = await ask.ql('SHOW USERS');
      return (s?.values ?? []).map(([user, admin]) => ({ user, admin }));
    },
    settings: async (ask) => {
      if (ask.major === 1) return influxSections(await ask.ql('SHOW DIAGNOSTICS'), (n) => n.startsWith('config'));
      if (ask.major === 3) return ask.sql('SELECT name, value, description FROM information_schema.df_settings ORDER BY name');
      return pairs((await ask.json('/api/v2/config')).config);
    },
    status: async (ask) => (ask.major === 1
      ? influxSections(await ask.ql('SHOW STATS'))
      : metricLines(await ask.text('/metrics'))),
  },

  // ask(path) → the data of the API's answer.
  prometheus: {
    overview: async (ask) => [...pairs(await ask('status/buildinfo')), ...pairs(await ask('status/runtimeinfo').catch(() => ({})))],   // VictoriaMetrics has no second one
    settings: async (ask) => ask('status/flags').then(pairs, async (err) => {
      const flags = await ask.text('/flags').catch(() => { throw err; });   // VictoriaMetrics: -name="value"
      return [...flags.matchAll(/^-([^=\s]+)="?(.*?)"?$/gm)].map(([, name, value]) => ({ name, value }));
    }),
    targets: async (ask) => (await ask('targets')).activeTargets.map((t) => ({ job: t.labels?.job, instance: t.labels?.instance, health: t.health, last_scrape: t.lastScrape, last_error: t.lastError, address: t.scrapeUrl })),
    storage: async (ask) => Object.entries(await ask('status/tsdb')).flatMap(([about, v]) => (Array.isArray(v) ? v.map((x) => ({ about, name: x.name, value: x.value })) : v && typeof v === 'object' ? pairs(v, { about }) : [{ about, name: about, value: v }])),
  },

  // ask(path) → JSON.
  opentsdb: {
    overview: async (ask) => pairs(await ask('/api/version')),
    settings: async (ask) => pairs(await ask('/api/config')),
    status: async (ask) => (await ask('/api/stats')).map((s) => ({ name: s.metric, value: s.value, tags: Object.entries(s.tags ?? {}).map(([k, v]) => `${k}=${v}`).join(', ') })),
    functions: async (ask) => (await ask('/api/aggregators')).map((name) => ({ name })),
  },

  graphite: {
    overview: async (ask) => {
      const version = await ask('/version').catch(() => null);
      return pairs({ version: version?.version ?? version, metrics: (await ask('/metrics/index.json')).length });
    },
    functions: async (ask) => Object.entries(await ask('/functions')).map(([name, f]) => ({ name, group: f.group, description: String(f.description ?? '').trim().split('\n')[0] })),
  },

  // ask(view) → { rows, fields } from the driver's own metadata, which every JDBC driver has.
  jdbc: Object.fromEntries(['overview', 'databases', 'types', 'functions'].map((v) => [v, (ask) => ask(v)])),
  odbc: Object.fromEntries(['overview', 'databases'].map((v) => [v, (ask) => ask(v)])),
};

function bigqueryRegion(conn) {
  const at = (conn.subsystem || 'us').toLowerCase();
  if (!/^[a-z0-9-]+$/.test(at)) throw new Error(`"${conn.subsystem}" is not a BigQuery location.`);
  return at;
}

function cassandra4(text) {
  return (ask) => ask(text).catch((err) => {
    throw /system_views/.test(err.message) ? new Error('This server does not show this to a client. Cassandra does from version 4.') : err;
  });
}

/** "# Server\r\nredis_version:8.0" as rows. */
export function redisInfo(text) {
  const out = [];
  let section = '';
  for (const line of String(text).split(/\r?\n/)) {
    if (line.startsWith('#')) section = line.slice(1).trim();
    else if (line.includes(':')) out.push({ section, name: line.slice(0, line.indexOf(':')), value: line.slice(line.indexOf(':') + 1) });
  }
  return out;
}

/** "a=1,b=2" as an object. */
const words = (text, by) => Object.fromEntries(String(text).split(by).filter((w) => w.includes('=')).map((w) => [w.slice(0, w.indexOf('=')), w.slice(w.indexOf('=') + 1).trim()]));

/** InfluxQL's series, each a section with its own columns, as rows of section, name and value. */
const influxSections = (series, keep = () => true) => series.filter((s) => keep(s.name)).flatMap((s) => (s.values ?? []).flatMap((v) => s.columns.map((c, i) => ({
  section: [s.name, ...Object.values(s.tags ?? {})].filter(Boolean).join(' '), name: c, value: v[i],
}))));

/** The tabs of an engine, in order. */
export const viewsOf = (kind) => Object.keys(VIEWS[kind] ?? {});

/** Run one tab. `ask` comes from drivers.js, which knows how to reach each engine. */
export async function readView(kind, view, ask, conn) {
  const def = VIEWS[kind][view];
  const got = typeof def === 'function' ? await def(ask, conn) : await firstOf(ask, [def].flat());
  const rows = (Array.isArray(got) ? got : got.rows).map(redactRow);
  const fields = (!Array.isArray(got) && got.fields?.length) ? got.fields : [...new Set(rows.flatMap(Object.keys))];
  return { success: true, rows, fields, rowCount: rows.length };
}
