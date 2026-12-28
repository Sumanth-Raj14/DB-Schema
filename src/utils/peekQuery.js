/**
 * peekQuery.js — the query that shows the first rows of a table, in the
 * language of its database. Keyed on the catalogue's `kind`.
 */
import { quoteIdent } from './objectDrag.js';

const ROWS = 100;
const cypherId = (n) => `\`${String(n).replace(/`/g, '``')}\``;

/** For databases that are not asked in SQL. */
const OTHER = {
  influxdb: (t) => `SELECT * FROM ${t.schema ? `${quoteIdent(t.schema)}.` : ''}${quoteIdent(t.name)} ORDER BY time DESC LIMIT ${ROWS}`,
  prometheus: (t) => (/^[a-z_:][\w:]*$/i.test(t.name) ? t.name : `{__name__=${JSON.stringify(t.name)}}`),
  opentsdb: (t) => `start=1d-ago&m=none:${t.name}`,
  graphite: (t) => t.name,
  mongodb: (t) => `{"find": ${JSON.stringify(t.name)}, "limit": ${ROWS}}`,
  redis: (t) => (t.name === '(root)' ? 'SCAN *' : `SCAN ${t.name}:*`),
  elasticsearch: (t) => t.name,
  neo4j: (t) => `MATCH (n:${cypherId(t.name)}) RETURN n LIMIT ${ROWS}`,
};

export function peekQuery(kind, t, defaultSchema) {
  if (OTHER[kind]) return OTHER[kind](t);
  // Quoted always: a table called `order`, or one with a capital, needs it.
  const bare = !t.schema || [defaultSchema, 'public', 'main'].includes(t.schema);
  const from = `${bare ? '' : `${quoteIdent(t.schema, kind)}.`}${quoteIdent(t.name, kind)}`;
  if (kind === 'mssql') return `SELECT TOP ${ROWS} * FROM ${from};`;
  if (kind === 'oracle') return `SELECT * FROM ${from} FETCH FIRST ${ROWS} ROWS ONLY`;
  // QuestDB: a negative limit is the newest rows.
  return `SELECT * FROM ${from} LIMIT ${kind === 'questdb' ? -ROWS : ROWS};`;
}
