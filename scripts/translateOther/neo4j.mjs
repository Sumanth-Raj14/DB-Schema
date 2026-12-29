/** Neo4j for scripts/verify-translate-other.mjs: PLC_NOSQL_NEO4J=neo4j://user:password@host:port, a throwaway server. */
export { queries } from './neo4jQueries.mjs';

/** A label for each table, a property for each value; a NULL is a property that is not there. */
export async function start({ TABLES, ROWS, stops }) {
  if (!process.env.PLC_NOSQL_NEO4J) throw new Error('PLC_NOSQL_NEO4J is not set: neo4j://user:password@host:port of a server whose data may go.');
  const neo4j = (await import('neo4j-driver')).default;
  const url = new URL(process.env.PLC_NOSQL_NEO4J.split(/\s+/)[0].replace(/^\w+:/, 'http:')), [username, password] = [url.username, url.password].map(decodeURIComponent);
  const driver = neo4j.driver(`neo4j://${url.host}`, neo4j.auth.basic(username, password)); stops.push(() => driver.close());
  const run = async (q, p) => (await driver.executeQuery(q, p)).records;
  const labels = Object.keys(TABLES).join('|');
  const [there] = await run(`MATCH (n:${labels}) RETURN count(n) AS n`);
  if (there.get('n').toNumber()) throw new Error(`${url.host} already has nodes labelled ${labels}. Nothing was changed.`);
  stops.push(() => run(`MATCH (n:${labels}) DETACH DELETE n`));
  const as = (v, type) => (v === null ? null : type === 'date' ? neo4j.types.Date.fromStandardDate(new Date(`${v}T00:00:00`)) : type === 'timestamp' ? neo4j.types.LocalDateTime.fromStandardDate(new Date(v.replace(' ', 'T'))) : type === 'int' ? neo4j.int(v) : v);
  for (const [t, cols] of Object.entries(TABLES)) await run(`UNWIND $rows AS r CREATE (n:${t}) SET n = r`, { rows: ROWS[t].map((r) => Object.fromEntries(Object.entries(cols).map(([c, type], i) => [c, as(r[i], type)]))) });
  await run('MATCH (f:faults), (m:machines) WHERE f.machine_id = m.id CREATE (f)-[:ON_MACHINE]->(m)');
  return [{ type: 'neo4j', host: url.hostname, port: Number(url.port), username, password }];
}
/** A row as SQL gives it: a node or a map is a column for each of its values, and m.name is the column name. */
export function flat(row) {
  const out = {}, put = (k, v) => { const c = /^\w+\.(\w+)$/.exec(k)?.[1] ?? k; out[c in out ? k : c] = v; };
  for (const [k, v] of Object.entries(row)) {
    const node = typeof v === 'string' && /^\{"/.test(v) ? JSON.parse(v) : {}, names = Object.keys(node);
    if (names.length) names.forEach((n) => put(`${k}.${n}`, node[n])); else put(k, v);
  }
  return out;
}
/** Said of every relationship, so it excuses nothing. */
export const always = /^The relationship /;
/** Does the order of the rows count? An ORDER BY after the last RETURN that stands in no brackets. */
export function sorted(text) {
  let deep = 0, last = false;
  for (const [m] of text.replace(/'[^']*'|"[^"]*"/g, "''").matchAll(/[()[\]{}]|ORDER\s+BY|\bRETURN\b/gi)) { if (/[([{]/.test(m)) deep++; else if (/[)\]}]/.test(m)) deep--; else if (!deep) last = /^o/i.test(m); }
  return last;
}
