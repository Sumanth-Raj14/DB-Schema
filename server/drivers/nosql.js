/**
 * nosql.js — Redis, Elasticsearch, Cassandra and Neo4j as live connections.
 *
 * These four already existed as EXPORT formats: the workbench could write a
 * `.redis` or `.cypher` file and never talk to the server. Connecting to them
 * means answering the question each one dodges — "what is a table here?" —
 * because the whole UI (tree, ERD, grid) is built on tables and columns.
 *
 *   Redis          → one "table" per key pattern, columns key/type/ttl/value
 *   Elasticsearch  → one table per index, columns from the mapping
 *   Cassandra      → keyspaces are schemas, tables are tables (it has real ones)
 *   Neo4j          → one table per node label, columns from sampled properties
 *
 * Each mapping is a deliberate lie in the same way the Mongo one is: useful,
 * documented, and never pretending to be a relational schema underneath.
 *
 * Drivers are lazily imported so an install without them still starts. When one
 * is missing the error names the package to install rather than failing with a
 * module-resolution stack trace.
 */

const OPTIONAL = {
  redis: 'redis',
  elasticsearch: '@elastic/elasticsearch',
  cassandra: 'cassandra-driver',
  neo4j: 'neo4j-driver',
};

import { writesAllowed } from '../writeGate.js';

async function load(engine) {
  const pkg = OPTIONAL[engine];
  try {
    return await import(pkg);
  } catch {
    const err = new Error(
      `The ${engine} driver is not installed. Run: npm install ${pkg}`);
    err.code = 'DRIVER_MISSING';
    throw err;
  }
}

const fail = (err) => ({
  success: false,
  error: err.message,
  ...(err.code ? { diagnostics: { code: err.code } } : {}),
});

/* ── Redis ─────────────────────────────────────────────────────────────────
   Redis has no schema at all. The useful abstraction is the key NAMESPACE:
   `user:1`, `user:2` become a "user" table. SCAN is used rather than KEYS,
   because KEYS blocks the server and this is a tool people will point at
   production. */

function redisUrl(conn) {
  const auth = conn.password ? `${encodeURIComponent(conn.username || 'default')}:${encodeURIComponent(conn.password)}@` : '';
  const scheme = conn.ssl ? 'rediss' : 'redis';
  const db = conn.database ? `/${conn.database}` : '';
  return `${scheme}://${auth}${conn.host || '127.0.0.1'}:${conn.port || 6379}${db}`;
}

async function withRedis(conn, fn) {
  const { createClient } = await load('redis');
  const timeout = Number(conn.timeout) || 8000;

  const client = createClient({
    url: redisUrl(conn),
    socket: {
      connectTimeout: timeout,
      // The default is to retry forever. A wrong host then hangs the request
      // with no error and no end — measured: it never returned. One retry is
      // enough to ride out a blip; beyond that the user needs to be told.
      reconnectStrategy: (attempts) => (attempts > 1 ? new Error('Redis is not reachable.') : 200),
    },
  });
  client.on('error', () => { /* surfaced by the awaits below */ });

  try {
    await client.connect();
  } catch (err) {
    throw new Error(
      `Could not reach Redis at ${conn.host || '127.0.0.1'}:${conn.port || 6379} — ${err.message}`);
  }

  try {
    return await fn(client);
  } finally {
    await client.quit().catch(() => {});
  }
}

export async function testRedis(conn) {
  try {
    return await withRedis(conn, async (c) => {
      const info = await c.info('server');
      const version = /redis_version:([^\r\n]+)/.exec(info)?.[1] || 'unknown';
      return { success: true, version, info: `Redis ${version}` };
    });
  } catch (err) { return fail(err); }
}

/** Group keys by their namespace prefix, sampling values for a type. */
export async function introspectRedis(conn) {
  try {
    return await withRedis(conn, async (c) => {
      const groups = new Map();
      let scanned = 0;
      // Bounded: a production Redis can hold millions of keys, and the tree
      // only needs enough to show the shape.
      const LIMIT = 5000;
      // node-redis v5 yields an ARRAY of keys per batch, not one key at a time
      // (v4 did the latter). Treating a batch as a single key made every key in
      // the database collapse into one namespace named after the first one.
      for await (const batch of c.scanIterator({ COUNT: 250 })) {
        for (const key of (Array.isArray(batch) ? batch : [batch])) {
          scanned++;
          const name = String(key);
          const prefix = name.includes(':') ? name.slice(0, name.indexOf(':')) : '(root)';
          if (!groups.has(prefix)) groups.set(prefix, { count: 0, sample: name });
          groups.get(prefix).count++;
        }
        if (scanned >= LIMIT) break;
      }

      const tables = [];
      for (const [prefix, g] of groups) {
        let type = 'string';
        try { type = await c.type(g.sample); } catch { /* key expired between scan and type */ }
        tables.push({
          name: prefix,
          schema: String(conn.database ?? 0),
          type: 'TABLE',
          rowCount: g.count,
          comment: `${g.count} key${g.count === 1 ? '' : 's'} matching ${prefix}:* — Redis ${type}`,
          columns: [
            { name: 'key', type: 'string', rawType: 'key', nullable: false, isPk: true, ordinal: 0 },
            { name: 'type', type: 'string', rawType: 'type', nullable: false, ordinal: 1 },
            { name: 'ttl', type: 'integer', rawType: 'seconds', nullable: true, ordinal: 2 },
            { name: 'value', type: type, rawType: type, nullable: true, ordinal: 3 },
          ],
          primaryKey: ['key'], foreignKeys: [], indices: [], uniques: [], checks: [],
        });
      }

      return {
        success: true,
        engine: 'redis',
        database: String(conn.database ?? 0),
        schemas: [String(conn.database ?? 0)],
        defaultSchema: String(conn.database ?? 0),
        tables: tables.sort((a, b) => b.rowCount - a.rowCount),
        routines: [], sequences: [], enums: [],
        truncated: scanned >= LIMIT,
      };
    });
  } catch (err) { return fail(err); }
}

/**
 * Redis "queries" are commands. `GET foo`, `HGETALL bar`, `SCAN user:*`.
 * Write commands need readOnly:false, same rule as everywhere else.
 */
const REDIS_READS = new Set(['GET', 'MGET', 'HGET', 'HGETALL', 'HKEYS', 'HVALS', 'LRANGE',
  'SMEMBERS', 'ZRANGE', 'TYPE', 'TTL', 'EXISTS', 'SCAN', 'KEYS', 'INFO', 'DBSIZE', 'STRLEN', 'LLEN', 'SCARD']);

export async function execRedis(conn, text, readOnly = true) {
  try {
    const parts = String(text || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) throw new Error('Enter a Redis command, for example: SCAN user:*');
    const cmd = parts[0].toUpperCase();
    if (!REDIS_READS.has(cmd) && readOnly) {
      const e = new Error(`${cmd} can modify data, and this connection is open read-only.`);
      e.code = 'READ_ONLY';
      throw e;
    }

    return await withRedis(conn, async (c) => {
      // SCAN with a pattern is the common case and the raw command is awkward.
      if (cmd === 'SCAN' && parts[1]) {
        const rows = [];
        for await (const batch of c.scanIterator({ MATCH: parts[1], COUNT: 250 })) {
          for (const key of (Array.isArray(batch) ? batch : [batch])) rows.push({ key: String(key) });
          if (rows.length >= 1000) break;
        }
        return { success: true, rows, fields: ['key'], rowCount: rows.length };
      }
      const out = await c.sendCommand(parts);
      const rows = Array.isArray(out)
        ? out.map((v, i) => ({ '#': i, value: stringify(v) }))
        : [{ result: stringify(out) }];
      return { success: true, rows, fields: Object.keys(rows[0] || {}), rowCount: rows.length };
    });
  } catch (err) { return fail(err); }
}

/**
 * Per-type Redis operations for the key editor, on top of redisTypeOps.js.
 *
 *   keys     SCAN a pattern; each key with its TYPE and TTL (bounded)
 *   read     one key's whole value, parsed by its type's reply shape
 *   edit     one edit; the type is read from the server, never trusted from
 *            the client, unless the key does not exist yet (then body.type)
 *   ttl      EXPIRE n / PERSIST
 *   slowlog  SLOWLOG GET, parsed and sorted slowest-first
 *
 * edit/ttl are writes and are refused unless readOnly is false.
 */
export async function redisTypeOp(conn, body = {}, readOnly = true) {
  const t = await import('../redisTypeOps.js');
  const { op, key } = body;
  const writes = op === 'edit' || op === 'ttl';
  try {
    if (writes && (readOnly || !writesAllowed())) {
      const e = new Error(`"${op}" changes data, and this server is read-only.`);
      e.code = 'READ_ONLY';
      throw e;
    }
    return await withRedis(conn, async (c) => {
      const send = (cmd) => c.sendCommand(cmd.map(String));
      switch (op) {
        case 'keys': {
          const limit = Math.min(1000, Math.max(1, Number(body.limit) || 200));
          const keys = [];
          for await (const batch of c.scanIterator({ MATCH: body.pattern || '*', COUNT: 250 })) {
            for (const k of (Array.isArray(batch) ? batch : [batch])) keys.push(String(k));
            if (keys.length >= limit) break;
          }
          const rows = [];
          for (const k of keys.slice(0, limit)) {
            rows.push({ key: k, type: String(await send(['TYPE', k])), ttl: Number(await send(['TTL', k])) });
          }
          return { success: true, keys: rows.sort((a, b) => a.key.localeCompare(b.key)), truncated: keys.length >= limit };
        }
        case 'read': {
          if (!key) throw new Error('A key is required.');
          const type = String(await send(['TYPE', key]));
          if (type === 'none') return { success: false, code: 'NO_SUCH_KEY', error: `Key "${key}" does not exist.` };
          const value = t.parseValue(type, await send(t.readCommand(type, key)));
          return { success: true, key, type, ttl: Number(await send(['TTL', key])), value };
        }
        case 'edit': {
          if (!key) throw new Error('A key is required.');
          let type = String(await send(['TYPE', key]));
          if (type === 'none') type = body.type;           // a brand-new key
          if (!type || type === 'none') throw new Error('New keys need a type.');
          // Sequential, not Promise.all: a list delete is LSET-marker then LREM,
          // and running them concurrently can remove before the marker is set.
          for (const cmd of t.editCommands(type, key, body.edit || {})) await send(cmd);
          return { success: true, key, type, value: t.parseValue(type, await send(t.readCommand(type, key))) };
        }
        case 'ttl': {
          if (!key) throw new Error('A key is required.');
          await send(t.ttlCommand(key, body.seconds));
          return { success: true, key, ttl: Number(await send(['TTL', key])) };
        }
        case 'slowlog':
          return { success: true, entries: t.parseSlowlog(await send(['SLOWLOG', 'GET', String(body.count || 128)])) };
        default:
          throw new Error(`Unknown Redis operation "${op}".`);
      }
    });
  } catch (err) { return fail(err); }
}

const stringify = (v) => {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return v.toString('utf8');
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
};

/* ── Elasticsearch ─────────────────────────────────────────────────────────
   An index is a table and its mapping is the column list, which is an honest
   fit: unlike Redis, Elasticsearch really does have a declared schema. */

async function esClient(conn) {
  const { Client } = await load('elasticsearch');
  const proto = conn.ssl ? 'https' : 'http';
  return new Client({
    node: `${proto}://${conn.host || 'localhost'}:${conn.port || 9200}`,
    ...(conn.username ? { auth: { username: conn.username, password: conn.password || '' } } : {}),
    tls: conn.ssl ? { rejectUnauthorized: false } : undefined,
  });
}

export async function testElasticsearch(conn) {
  try {
    const client = await esClient(conn);
    const info = await client.info();
    return { success: true, version: info.version?.number, info: `Elasticsearch ${info.version?.number} (${info.cluster_name})` };
  } catch (err) { return fail(err); }
}

export async function introspectElasticsearch(conn) {
  try {
    const client = await esClient(conn);
    const mappings = await client.indices.getMapping();
    const stats = await client.indices.stats().catch(() => ({ indices: {} }));

    const tables = Object.entries(mappings)
      .filter(([name]) => !name.startsWith('.')) // system indices are noise
      .map(([name, body]) => {
        const props = body?.mappings?.properties || {};
        return {
          name,
          schema: 'indices',
          type: 'TABLE',
          rowCount: stats.indices?.[name]?.primaries?.docs?.count ?? null,
          columns: Object.entries(props).map(([field, def], i) => ({
            name: field,
            type: def.type || (def.properties ? 'object' : 'unknown'),
            rawType: def.type || 'object',
            nullable: true,
            ordinal: i,
          })),
          primaryKey: [], foreignKeys: [], indices: [], uniques: [], checks: [],
        };
      });

    return {
      success: true,
      engine: 'elasticsearch',
      database: 'cluster',
      schemas: ['indices'],
      defaultSchema: 'indices',
      tables,
      routines: [], sequences: [], enums: [],
    };
  } catch (err) { return fail(err); }
}

/** A query is an ES query DSL body, or a bare index name to sample it. */
export async function execElasticsearch(conn, text, readOnly = true) {
  try {
    const raw = String(text || '').trim();
    if (!raw) throw new Error('Enter an index name, or a JSON search body like {"index":"logs","query":{"match_all":{}}}');
    const client = await esClient(conn);

    let body;
    if (raw.startsWith('{')) {
      try { body = JSON.parse(raw); } catch (e) { throw new Error(`That is not valid JSON: ${e.message}`); }
    } else {
      body = { index: raw, query: { match_all: {} } };
    }
    if (!readOnly && body.index && body.delete) {
      throw new Error('Deletes are not supported here — use the Elasticsearch API directly.');
    }

    const res = await client.search({ size: 100, ...body });
    const rows = (res.hits?.hits || []).map((h) => ({ _id: h._id, _score: h._score, ...flatten(h._source) }));
    return { success: true, rows, fields: fieldsOf(rows), rowCount: res.hits?.total?.value ?? rows.length };
  } catch (err) { return fail(err); }
}

/** Nested documents flatten to dotted columns so the grid can show them. */
function flatten(obj, prefix = '', out = {}, depth = 0) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 4) flatten(v, key, out, depth + 1);
    else out[key] = Array.isArray(v) ? JSON.stringify(v) : v;
  }
  return out;
}

function fieldsOf(rows) {
  const seen = [];
  const have = new Set();
  for (const r of rows.slice(0, 200)) {
    for (const k of Object.keys(r || {})) if (!have.has(k)) { have.add(k); seen.push(k); }
  }
  return seen;
}

/* ── Cassandra ─────────────────────────────────────────────────────────────
   The only one of the four with genuine tables and columns, so the mapping is
   nearly one-to-one. Keyspaces are schemas. */

async function cassandraClient(conn) {
  const cassandra = await load('cassandra');
  const Client = cassandra.Client || cassandra.default?.Client;
  return new Client({
    contactPoints: String(conn.host || '127.0.0.1').split(',').map((h) => h.trim()),
    localDataCenter: conn.dataCenter || conn.database || 'datacenter1',
    ...(conn.username
      ? { credentials: { username: conn.username, password: conn.password || '' } }
      : {}),
  });
}

export async function testCassandra(conn) {
  let client;
  try {
    client = await cassandraClient(conn);
    await client.connect();
    const r = await client.execute('SELECT release_version FROM system.local');
    const version = r.rows?.[0]?.release_version || 'unknown';
    return { success: true, version, info: `Cassandra ${version}` };
  } catch (err) {
    return fail(err);
  } finally {
    try { await client?.shutdown(); } catch { /* already down */ }
  }
}

export async function introspectCassandra(conn) {
  let client;
  try {
    client = await cassandraClient(conn);
    await client.connect();

    const SYSTEM = /^system(_|$)/;
    const ks = await client.execute('SELECT keyspace_name FROM system_schema.keyspaces');
    const keyspaces = ks.rows.map((r) => r.keyspace_name).filter((k) => !SYSTEM.test(k));

    const cols = await client.execute(
      'SELECT keyspace_name, table_name, column_name, type, kind, position FROM system_schema.columns');

    const byTable = new Map();
    for (const row of cols.rows) {
      if (!keyspaces.includes(row.keyspace_name)) continue;
      const key = `${row.keyspace_name}.${row.table_name}`;
      if (!byTable.has(key)) {
        byTable.set(key, { name: row.table_name, schema: row.keyspace_name, columns: [], primaryKey: [] });
      }
      const t = byTable.get(key);
      t.columns.push({
        name: row.column_name,
        type: row.type,
        rawType: row.type,
        nullable: row.kind === 'regular',
        isPk: row.kind === 'partition_key' || row.kind === 'clustering',
        ordinal: t.columns.length,
      });
      // Partition key first, then clustering columns — the order Cassandra
      // itself uses, and the order that makes the key readable.
      if (row.kind === 'partition_key' || row.kind === 'clustering') {
        t.primaryKey.push({ name: row.column_name, kind: row.kind, position: row.position });
      }
    }

    const tables = [...byTable.values()].map((t) => ({
      ...t,
      type: 'TABLE',
      primaryKey: t.primaryKey
        .sort((a, b) => (a.kind === b.kind ? a.position - b.position : a.kind === 'partition_key' ? -1 : 1))
        .map((p) => p.name),
      foreignKeys: [], indices: [], uniques: [], checks: [], rowCount: null,
    }));

    return {
      success: true,
      engine: 'cassandra',
      database: conn.database || keyspaces[0] || '',
      schemas: keyspaces,
      defaultSchema: keyspaces[0] || '',
      tables,
      routines: [], sequences: [], enums: [],
    };
  } catch (err) {
    return fail(err);
  } finally {
    try { await client?.shutdown(); } catch { /* already down */ }
  }
}

export async function execCassandra(conn, cql, readOnly = true) {
  let client;
  try {
    if (readOnly && !/^\s*(select|describe)\b/i.test(String(cql))) {
      const e = new Error('That statement can modify data, and this connection is open read-only.');
      e.code = 'READ_ONLY';
      throw e;
    }
    client = await cassandraClient(conn);
    await client.connect();
    const r = await client.execute(String(cql), [], { prepare: true });
    const rows = (r.rows || []).map((row) => ({ ...row }));
    return {
      success: true,
      rows,
      fields: r.columns?.map((c) => c.name) || fieldsOf(rows),
      rowCount: rows.length,
    };
  } catch (err) {
    return fail(err);
  } finally {
    try { await client?.shutdown(); } catch { /* already down */ }
  }
}

/* ── Neo4j ─────────────────────────────────────────────────────────────────
   A node LABEL is the closest thing to a table, and relationship types are the
   closest thing to foreign keys — so unlike the others, Neo4j can actually
   populate the ERD with edges. */

async function neoModule() {
  const mod = await load('neo4j');
  return mod.default || mod;
}

async function neoDriver(conn) {
  const neo4j = await neoModule();
  const scheme = conn.ssl ? 'neo4j+s' : 'neo4j';
  return neo4j.driver(
    `${scheme}://${conn.host || 'localhost'}:${conn.port || 7687}`,
    neo4j.auth.basic(conn.username || 'neo4j', conn.password || ''),
  );
}

async function withNeo(conn, fn, { readOnly = false } = {}) {
  const driver = await neoDriver(conn);
  // defaultAccessMode READ makes the SERVER refuse writes, so read-only no
  // longer rests on a keyword list that an administrative command could dodge.
  const neo4j = await neoModule();
  const session = driver.session({
    database: conn.database || undefined,
    ...(readOnly ? { defaultAccessMode: neo4j.session.READ } : {}),
  });
  try {
    return await fn(session);
  } finally {
    await session.close().catch(() => {});
    await driver.close().catch(() => {});
  }
}

export async function testNeo4j(conn) {
  try {
    return await withNeo(conn, async (s) => {
      const r = await s.run('CALL dbms.components() YIELD name, versions RETURN name, versions[0] AS version');
      const rec = r.records[0];
      const version = rec?.get('version') || 'unknown';
      return { success: true, version, info: `${rec?.get('name') || 'Neo4j'} ${version}` };
    });
  } catch (err) { return fail(err); }
}

export async function introspectNeo4j(conn) {
  try {
    return await withNeo(conn, async (s) => {
      const labels = (await s.run('CALL db.labels() YIELD label RETURN label')).records.map((r) => r.get('label'));

      const tables = [];
      for (const label of labels) {
        // Sample rather than scan: a property that appears on 1 node in 10
        // million is not a column anyone needs in the tree.
        const r = await s.run(
          `MATCH (n:\`${label}\`) WITH n LIMIT 100
           UNWIND keys(n) AS k RETURN DISTINCT k ORDER BY k`);
        const count = await s.run(`MATCH (n:\`${label}\`) RETURN count(n) AS c`);
        tables.push({
          name: label,
          schema: conn.database || 'neo4j',
          type: 'TABLE',
          rowCount: toNumber(count.records[0]?.get('c')),
          columns: r.records.map((rec, i) => ({
            name: rec.get('k'),
            type: 'property',
            rawType: 'property',
            nullable: true,
            ordinal: i,
          })),
          primaryKey: [], foreignKeys: [], indices: [], uniques: [], checks: [],
        });
      }

      // Relationship types become foreign keys, so the ERD draws real edges.
      const rels = await s.run(`
        MATCH (a)-[r]->(b)
        WITH labels(a)[0] AS from, type(r) AS rel, labels(b)[0] AS to
        RETURN DISTINCT from, rel, to LIMIT 200`);
      for (const rec of rels.records) {
        const from = rec.get('from');
        const to = rec.get('to');
        const rel = rec.get('rel');
        const t = tables.find((x) => x.name === from);
        if (t && to) t.foreignKeys.push({ name: rel, columns: [], refTable: to, refColumns: [] });
      }

      return {
        success: true,
        engine: 'neo4j',
        database: conn.database || 'neo4j',
        schemas: [conn.database || 'neo4j'],
        defaultSchema: conn.database || 'neo4j',
        tables,
        routines: [], sequences: [], enums: [],
      };
    });
  } catch (err) { return fail(err); }
}

export async function execNeo4j(conn, cypher, readOnly = true) {
  try {
    if (readOnly && /\b(create|merge|delete|detach|set|remove|drop)\b/i.test(String(cypher))) {
      const e = new Error('That Cypher can modify the graph, and this connection is open read-only.');
      e.code = 'READ_ONLY';
      throw e;
    }
    return await withNeo(conn, async (s) => {
      const r = await s.run(String(cypher));
      const fields = r.records[0]?.keys?.map(String) || [];
      const rows = r.records.map((rec) => {
        const row = {};
        for (const k of rec.keys) row[String(k)] = neoValue(rec.get(k));
        return row;
      });
      return { success: true, rows, fields, rowCount: rows.length };
    }, { readOnly });
  } catch (err) { return fail(err); }
}

/** Neo4j integers are {low, high} pairs; nodes and relationships are objects. */
function toNumber(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  if (typeof v.toNumber === 'function') return v.toNumber();
  if (typeof v.low === 'number') return v.low;
  return Number(v) || null;
}

function neoValue(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v.toNumber === 'function') return v.toNumber();
  if (Array.isArray(v)) return JSON.stringify(v.map(neoValue));
  if (v.properties) return JSON.stringify(v.properties); // a node or relationship
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}
