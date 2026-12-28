/**
 * Google BigQuery, through Google's own client (@google-cloud/bigquery).
 *
 * Connection fields:
 *   database   the project id (Host is read when this is blank)
 *   password   a service-account key: the JSON itself, or the path of the file.
 *              Blank uses the server's Application Default Credentials.
 *   subsystem  the location of the data, such as EU. Blank: BigQuery works it out.
 *
 * Tested against a local stand-in for the REST API (test/warehouses.test.mjs),
 * never against Google itself.
 */
import { mapCatalog } from '../introspectPg.js';

async function connect(conn) {
  // Loaded here, so that a missing package is this connection's error and not the server's.
  const { BigQuery } = await import('@google-cloud/bigquery');
  const secret = (conn.password ?? '').trim();
  let key = {};
  if (secret.startsWith('{')) {
    let credentials;
    // JSON.parse quotes the text it could not read, and this text is a secret.
    try { credentials = JSON.parse(secret); } catch { throw new Error('The service-account key is not valid JSON.'); }
    // The other kinds of key name files and addresses for the server to read.
    if (!['service_account', 'authorized_user'].includes(credentials.type)) {
      throw new Error('The key must be a service-account key: JSON with "type": "service_account".');
    }
    key = { credentials };
  } else if (secret) key = { keyFilename: secret };
  return new BigQuery({
    projectId: conn.database || (conn.host === 'localhost' ? '' : conn.host) || undefined,
    location: conn.subsystem || undefined,
    ...key,
  });
}

const failed = (err, started) => ({ success: false, error: err.message, ...(started ? { ms: Date.now() - started } : {}) });

const isPlain = (v) => Object.getPrototypeOf(v) === Object.prototype;

/** The library's value objects as what the other drivers return: exact integers, and text for dates and decimals. */
function plain(v) {
  if (v === null || typeof v !== 'object' || Buffer.isBuffer(v)) return v;
  if (Array.isArray(v)) return v.map(plain);
  if (isPlain(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  if (v.type === 'BigQueryInt') return Number.isSafeInteger(Number(v.value)) ? Number(v.value) : v.value;
  return 'value' in v ? plain(v.value) : v.toFixed();   // a date, time, geography or range; else a Big
}

const guessType = (v) => {
  if (typeof v === 'number') return Number.isInteger(v) ? 'INT64' : 'FLOAT64';
  if (typeof v === 'boolean') return 'BOOL';
  return Buffer.isBuffer(v) ? 'BYTES' : 'STRING';
};

/** A value as the library wants it for a parameter of this type. */
function toParam(v, type) {
  if (/^(ARRAY|STRUCT|RANGE)$/.test(type)) {
    throw new Error(`A value cannot be sent to a column of type ${type} from here. Write it in the SQL editor.`);
  }
  if (v === null || v === undefined) return null;
  const text = Buffer.isBuffer(v) ? v.toString('base64') : v instanceof Date ? v.toISOString()
    : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // It reads .value of these types, and sends nothing for a bare string.
  return /DATE|TIME|GEOGRAPHY/.test(type) ? { value: text } : text;
}

export async function testBigQuery(conn) {
  try {
    const bq = await connect(conn);
    await bq.query({ query: 'SELECT 1 AS ok' });
    return { success: true };
  } catch (err) {
    return failed(err);
  }
}

export async function execBigQuery(conn, sql, readOnly = true, params = []) {
  const started = Date.now();
  try {
    const bq = await connect(conn);
    let types;
    // A dry run is free, and says what only BigQuery knows: which kind of
    // statement this is, and the type of each `?`. BigQuery does not compare an
    // INT64 column with text, and text is what the grid sends.
    if (readOnly || params.length) {
      const [job] = await bq.createJob({
        configuration: { dryRun: true, query: { query: sql, useLegacySql: false, ...(params.length ? { parameterMode: 'POSITIONAL' } : {}) } },
      });
      const plan = job.metadata.statistics?.query ?? {};
      if (readOnly && plan.statementType !== 'SELECT') {
        return { success: false, code: 'READ_ONLY', error: `BigQuery reads this as ${plan.statementType || 'something other than a SELECT'}, and this server is read-only.` };
      }
      const asked = plan.undeclaredQueryParameters ?? [];
      types = params.map((v, i) => (asked.length === params.length && asked[i].parameterType?.type) || guessType(v));
    }
    const [rows, , answer] = await bq.query({
      query: sql, wrapIntegers: true,
      ...(params.length ? { params: params.map((v, i) => toParam(v, types[i])), types } : {}),
    });
    const data = rows.map(plain);
    return {
      success: true,
      rows: data,
      fields: (answer?.schema?.fields ?? []).map((f) => f.name),
      rowCount: answer?.numDmlAffectedRows == null ? data.length : Number(answer.numDmlAffectedRows),
      ms: Date.now() - started,
    };
  } catch (err) {
    return failed(err, started);
  }
}

/** The projects this key can see: what a server calls its databases. */
export async function listBigQueryProjects(conn) {
  try {
    const bq = await connect(conn);
    const databases = [];
    let pageToken = '';
    do {
      // The library has no call for this. A full address, because it puts the project in front of any other.
      const uri = `${bq.baseUrl}/projects?maxResults=1000${pageToken && `&pageToken=${encodeURIComponent(pageToken)}`}`;
      const page = await new Promise((resolve, reject) => { bq.request({ uri }, (err, body) => (err ? reject(err) : resolve(body))); });
      databases.push(...(page.projects ?? []).map((p) => p.id));
      pageToken = page.nextPageToken || '';
    } while (pageToken);
    return { success: true, databases: databases.sort() };
  } catch (err) {
    return failed(err);
  }
}

const id = (name) => `\`${name.replace(/[\\`]/g, '\\$&')}\``;

// One SELECT for each dataset, joined with UNION ALL: the views of keys can only be read a dataset at a time.
const TABLES = (from) => `SELECT t.table_schema AS \`schema\`, t.table_name AS \`name\`, t.table_type AS \`type\`, v.view_definition AS \`definition\`, o.option_value AS \`comment\`
FROM ${from}.TABLES t
LEFT JOIN ${from}.VIEWS v ON v.table_name = t.table_name
LEFT JOIN ${from}.TABLE_OPTIONS o ON o.table_name = t.table_name AND o.option_name = 'description'`;
// A column without an ordinal position is one BigQuery adds, such as _PARTITIONTIME.
const COLUMNS = (from) => `SELECT c.table_schema AS \`schema\`, c.table_name AS \`table\`, c.column_name AS \`name\`, c.data_type, c.is_nullable, c.column_default, c.ordinal_position AS \`ordinal\`, p.description AS \`comment\`
FROM ${from}.COLUMNS c
LEFT JOIN ${from}.COLUMN_FIELD_PATHS p ON p.table_name = c.table_name AND p.field_path = c.column_name
WHERE c.ordinal_position IS NOT NULL`;
const KEYS = (from) => `SELECT t.constraint_type AS \`type\`, k.constraint_name AS \`constraint\`, k.table_schema AS \`schema\`, k.table_name AS \`table\`, k.column_name AS \`column\`, k.ordinal_position AS \`ordinal\`, k.position_in_unique_constraint AS \`position\`
FROM ${from}.KEY_COLUMN_USAGE k
JOIN ${from}.TABLE_CONSTRAINTS t ON t.constraint_name = k.constraint_name`;
// For a foreign key, this view names the table it points at.
const REFERENCES = (from) => `SELECT DISTINCT u.constraint_schema AS \`schema\`, u.constraint_name AS \`constraint\`, u.table_schema AS \`ref_schema\`, u.table_name AS \`ref_table\`
FROM ${from}.CONSTRAINT_COLUMN_USAGE u
JOIN ${from}.TABLE_CONSTRAINTS t ON t.constraint_name = u.constraint_name
WHERE t.constraint_type = 'FOREIGN KEY'`;

// An option is given as the text of a literal: "like \"this\"".
const optionText = (v) => { try { return JSON.parse(v); } catch { return v; } };

export async function introspectBigQuery(conn) {
  try {
    const bq = await connect(conn);
    const found = { tables: [], columns: [], keys: [], refs: [], counts: [] };
    const [datasets] = await bq.getDatasets();
    const unread = [];

    const read = async (location, names) => {
      const all = async (select) => (await bq.query({
        query: names.map((n) => select(`${id(n)}.INFORMATION_SCHEMA`)).join('\nUNION ALL\n'), location,
      }))[0];
      try {
        const [tables, columns, keys, refs] = await Promise.all([
          all(TABLES), all(COLUMNS),
          // A tree without keys is better than none.
          all(KEYS).catch(() => []), all(REFERENCES).catch(() => []),
        ]);
        for (const [set, rows] of Object.entries({ tables, columns, keys, refs })) found[set] = found[set].concat(rows);
      } catch (err) {
        // One dataset that cannot be read must not hide the others.
        if (names.length === 1) unread.push(err);
        else for (const n of names) await read(location, [n]);
      }
    };

    // A query runs where its data is, so each location has its own.
    for (const [location, there] of Map.groupBy(datasets, (d) => d.metadata.location)) {
      const names = there.map((d) => d.id);
      for (let i = 0; i < names.length; i += 50) await read(location, names.slice(i, i + 50));
      // This one needs a permission on the whole project. Without it there are no row counts.
      const [counts] = await bq.query({
        query: `SELECT table_schema AS \`schema\`, table_name AS \`name\`, total_rows FROM ${id(`region-${location.toLowerCase()}`)}.INFORMATION_SCHEMA.TABLE_STORAGE WHERE NOT deleted`, location,
      }).catch(() => [[]]);
      found.counts = found.counts.concat(counts);
    }
    if (datasets.length && unread.length === datasets.length) throw unread[0];

    const at = (r) => `${r.schema}.${r.table ?? r.name}`;
    const rowCount = new Map(found.counts.map((c) => [at(c), c.total_rows]));
    const pks = found.keys.filter((k) => k.type === 'PRIMARY KEY').sort((a, b) => a.ordinal - b.ordinal);
    const pkColumns = Map.groupBy(pks, at);
    const target = new Map(found.refs.map((r) => [`${r.schema}.${r.constraint}`, r]));
    const mapped = mapCatalog({
      tables: found.tables.map((t) => ({
        ...t,
        kind: { VIEW: 'view', 'MATERIALIZED VIEW': 'matview' }[t.type] ?? 'table',
        rowcount: rowCount.get(at(t)),
        comment: t.comment == null ? null : optionText(t.comment),
      })),
      columns: found.columns.map((c) => ({ ...c, column_default: c.column_default === 'NULL' ? null : c.column_default })),
      pks,
      fks: found.keys.filter((k) => k.type === 'FOREIGN KEY').flatMap((k) => {
        const to = target.get(`${k.schema}.${k.constraint}`);
        const column = to && pkColumns.get(`${to.ref_schema}.${to.ref_table}`)?.[k.position - 1]?.column;
        // No column: the table it points at is in a dataset this key cannot read.
        return column ? [{ ...k, ref_schema: to.ref_schema, ref_table: to.ref_table, ref_column: column }] : [];
      }),
    });
    const schemas = datasets.map((d) => d.id).sort();
    return { success: true, engine: 'bigquery', database: conn.database || datasets[0]?.metadata.datasetReference.projectId, ...mapped, schemas, defaultSchema: schemas[0], routines: [] };
  } catch (err) {
    return failed(err);
  }
}
