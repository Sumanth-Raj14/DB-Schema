/**
 * cloudExplorer.js — discover managed databases in a cloud account.
 *
 * The gap this fills is small but real: to connect to an RDS instance today you
 * must leave the workbench, find the endpoint in a console, copy it, and come
 * back. DBeaver's cloud explorer removes that round trip, and so does this —
 * list what the account can see, then create a connection from it in one click.
 *
 * Three deliberate limits, because getting this wrong is expensive:
 *
 *  1. **Read-only.** Nothing here creates, modifies, stops or deletes a cloud
 *     resource. A database tool that can terminate an RDS instance is a
 *     liability, and no amount of confirmation dialog makes that a good idea.
 *  2. **The provider SDK does the credentials.** No access keys are read,
 *     stored or logged here — the SDK's own chain (environment, profile,
 *     instance role) resolves them, which is also what makes it work on an
 *     EC2 instance with no keys at all.
 *  3. **SDKs are optional.** Absent means "this provider is unavailable", not
 *     a crash.
 */

const SDKS = {
  aws: {
    rds: '@aws-sdk/client-rds',
    redshift: '@aws-sdk/client-redshift',
  },
  gcp: { sql: '@google-cloud/sql' },
  azure: {
    postgres: '@azure/arm-postgresql-flexible',
    mysql: '@azure/arm-mysql-flexible',
    sql: '@azure/arm-sql',
    identity: '@azure/identity',
  },
};

export const PROVIDERS = ['aws', 'gcp', 'azure'];

async function load(pkg, provider) {
  try {
    return await import(pkg);
  } catch {
    const err = new Error(`${provider.toUpperCase()} discovery needs "${pkg}". Run: npm install ${pkg}`);
    err.code = 'SDK_MISSING';
    throw err;
  }
}

/**
 * Normalise a provider's instance description into one shape.
 *
 * Every provider names these differently, and the UI should not have to know:
 * AWS says `Endpoint.Address`, GCP says `ipAddresses[].ipAddress`, Azure says
 * `fullyQualifiedDomainName`.
 */
export function normalizeInstance(raw, provider) {
  return {
    provider,
    id: raw.id,
    name: raw.name,
    engine: raw.engine || 'unknown',
    engineVersion: raw.engineVersion || '',
    host: raw.host || '',
    port: raw.port || 0,
    status: raw.status || 'unknown',
    region: raw.region || '',
    // The connection type this maps to in the workbench, so "Connect" needs no
    // further translation.
    connectionType: engineToConnectionType(raw.engine),
    // A stopped instance has an endpoint that will not answer; saying so is
    // kinder than a connection timeout.
    connectable: /available|runnable|ready|online/i.test(String(raw.status || '')) && !!raw.host,
  };
}

/** Map a cloud engine name to one of this workbench's connection types. */
export function engineToConnectionType(engine) {
  const e = String(engine || '').toLowerCase();
  if (/aurora-postgres|aurora_postgres/.test(e)) return 'aurora-postgresql';
  if (/aurora-mysql|aurora_mysql|aurora/.test(e)) return 'aurora-mysql';
  if (/postgres/.test(e)) return 'postgresql';
  if (/mariadb/.test(e)) return 'mariadb';
  if (/mysql/.test(e)) return 'mysql';
  if (/sqlserver|mssql/.test(e)) return 'mssql';
  if (/oracle/.test(e)) return 'oracle';
  if (/redshift/.test(e)) return 'redshift';
  return '';
}

/* ── AWS ───────────────────────────────────────────────────────────────── */

export async function listAws(opts = {}, loader = load) {
  const region = opts.region || process.env.AWS_REGION || 'us-east-1';
  const out = [];

  const rds = await loader(SDKS.aws.rds, 'aws');
  const RDSClient = rds.RDSClient || rds.default?.RDSClient;
  const DescribeDBInstancesCommand = rds.DescribeDBInstancesCommand || rds.default?.DescribeDBInstancesCommand;
  // Credentials come from the SDK's own chain — env, shared profile, or the
  // instance role. Nothing is read or stored by this module.
  const client = new RDSClient({ region });

  let marker;
  do {
    const page = await client.send(new DescribeDBInstancesCommand({ Marker: marker }));
    for (const db of page.DBInstances || []) {
      out.push(normalizeInstance({
        id: db.DBInstanceArn || db.DbiResourceId || db.DBInstanceIdentifier,
        name: db.DBInstanceIdentifier,
        engine: db.Engine,
        engineVersion: db.EngineVersion,
        host: db.Endpoint?.Address || '',
        port: db.Endpoint?.Port || 0,
        status: db.DBInstanceStatus,
        region,
      }, 'aws'));
    }
    marker = page.Marker;
  } while (marker);

  return out;
}

/* ── GCP ───────────────────────────────────────────────────────────────── */

export async function listGcp(opts = {}) {
  const project = opts.project || process.env.GOOGLE_CLOUD_PROJECT || '';
  if (!project) {
    const err = new Error('A Google Cloud project id is required (GOOGLE_CLOUD_PROJECT).');
    err.code = 'NO_PROJECT';
    throw err;
  }
  const sql = await load(SDKS.gcp.sql, 'gcp');
  const SqlInstancesServiceClient = sql.SqlInstancesServiceClient || sql.v1?.SqlInstancesServiceClient;
  const client = new SqlInstancesServiceClient();
  const [res] = await client.list({ project });

  return (res?.items || []).map((db) => normalizeInstance({
    id: db.selfLink || db.name,
    name: db.name,
    engine: String(db.databaseVersion || '').replace(/_\d+.*$/, '').toLowerCase(),
    engineVersion: db.databaseVersion || '',
    host: (db.ipAddresses || []).find((a) => a.type === 'PRIMARY')?.ipAddress || '',
    port: /postgres/i.test(db.databaseVersion || '') ? 5432 : 3306,
    status: db.state,
    region: db.region,
  }, 'gcp'));
}

/* ── Azure ─────────────────────────────────────────────────────────────── */

export async function listAzure(opts = {}, loader = load) {
  const subscription = opts.subscription || process.env.AZURE_SUBSCRIPTION_ID || '';
  if (!subscription) {
    const err = new Error('An Azure subscription id is required (AZURE_SUBSCRIPTION_ID).');
    err.code = 'NO_SUBSCRIPTION';
    throw err;
  }
  const identity = await loader(SDKS.azure.identity, 'azure');
  const credential = new identity.DefaultAzureCredential();
  // PostgreSQL and MySQL flexible servers, and the logical servers of Azure SQL.
  // One kind that may not be listed (no permission, say) must not hide the others.
  const lists = await Promise.allSettled([
    [SDKS.azure.postgres, 'PostgreSQLManagementFlexibleServerClient', 'postgres', 5432],
    [SDKS.azure.mysql, 'MySQLManagementFlexibleServerClient', 'mysql', 3306],
    [SDKS.azure.sql, 'SqlManagementClient', 'sqlserver', 1433],
  ].map(async ([pkg, className, engine, port]) => {
    const sdk = await loader(pkg, 'azure');
    const Client = sdk[className] || sdk.default[className];
    const found = [];
    for await (const s of new Client(credential, subscription).servers.list()) {
      found.push(normalizeInstance({
        id: s.id,
        name: s.name,
        engine,
        engineVersion: s.version || '',
        host: s.fullyQualifiedDomainName || '',
        port,
        status: s.state || 'Ready',   // Azure SQL may not say
        region: s.location,
      }, 'azure'));
    }
    return found;
  }).map((list, i) => list.catch((err) => {
    err.message = `${['PostgreSQL', 'MySQL', 'Azure SQL'][i]} servers could not be listed: ${err.message}`;
    throw err;
  })));
  const failed = lists.filter((r) => r.status === 'rejected').map((r) => r.reason);
  if (failed.length === lists.length) throw failed[0];
  const found = lists.flatMap((r) => r.value ?? []);
  if (failed.length) found.warning = failed.map((e) => e.message).join(' ');
  return found;
}

/** Which providers can actually be used right now. */
export async function availableProviders() {
  const out = {};
  for (const p of PROVIDERS) {
    const missing = [];
    for (const pkg of Object.values(SDKS[p])) {
      try { await import(pkg); } catch { missing.push(pkg); }
    }
    out[p] = missing.length ? { available: false, install: missing.join(' ') } : { available: true };
  }
  return out;
}

/** List one provider, returning a result object rather than throwing. */
export async function listProvider(provider, opts = {}, loader = load) {
  try {
    switch (provider) {
      case 'aws': return { success: true, provider, instances: await listAws(opts, loader) };
      case 'gcp': return { success: true, provider, instances: await listGcp(opts) };
      case 'azure': {
        const instances = await listAzure(opts);
        return { success: true, provider, instances, ...(instances.warning && { warning: instances.warning }) };
      }
      default: return { success: false, provider, error: `Unknown provider "${provider}".` };
    }
  } catch (err) {
    return { success: false, provider, error: err.message, code: err.code };
  }
}

/**
 * Turn a discovered instance into a connection definition.
 *
 * No password: the cloud API does not hand out database credentials, and
 * pretending otherwise would produce a connection that fails confusingly. The
 * user supplies it once, and everything else is already filled in.
 */
export function toConnection(instance, extra = {}) {
  if (!instance?.host) {
    throw new Error(`${instance?.name || 'That instance'} has no endpoint yet — it may still be starting.`);
  }
  if (!instance.connectionType) {
    throw new Error(`No matching connection type for engine "${instance.engine}".`);
  }
  return {
    name: extra.name || `${instance.name} (${instance.provider})`,
    type: instance.connectionType,
    host: instance.host,
    port: instance.port || undefined,
    database: extra.database || '',
    username: extra.username || '',
    password: '',
    // Managed cloud databases require TLS by default, and defaulting it off
    // produces a failure whose message is about certificates, not settings.
    ssl: extra.ssl !== false,
    group: extra.group || instance.provider.toUpperCase(),
  };
}
