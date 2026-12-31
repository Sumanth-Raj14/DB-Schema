/**
 * Translation to and from engines without SQL. PostgreSQL is the middle: a
 * query in another language is read into PostgreSQL's SQL, and the existing
 * translator takes it from there; the other way it is written from the plain
 * form of the PostgreSQL query. What has no place on the way is refused by name.
 */
import { No, plain } from './translatePlain.js';
import { translate } from './translate.js';
import { toMongo } from './translateToMongo.js';
import { fromMongo } from './translateFromMongo.js';
import { toCypher } from './translateToCypher.js';
import { fromCypher } from './translateFromCypher.js';
import { toElastic } from './translateToElastic.js';
import { fromElastic } from './translateFromElastic.js';
import { toInflux } from './translateToInflux.js';
import { fromInflux } from './translateFromInflux.js';
import { toCql } from './translateToCql.js';
import { fromCql } from './translateFromCql.js';
import { toProm } from './translateToProm.js';
import { fromProm } from './translateFromProm.js';
import { fromGraphite, toGraphite } from './translateGraphite.js';
import { fromTsdb, toTsdb } from './translateTsdb.js';
import { fromRedis, toRedis } from './translateRedis.js';
import { influxLanguage } from './drivers/timeseries.js';

/** SQL → the language, for every form in src/utils/translateDialects.js. */
export const WRITE = { mongodb: toMongo, cypher: toCypher, elasticsearch: toElastic, influxql: toInflux, cql: toCql, promql: toProm, graphite: toGraphite, opentsdb: toTsdb, redis: toRedis };
/** The language → PostgreSQL. */
export const READ = { mongodb: fromMongo, cypher: fromCypher, elasticsearch: fromElastic, influxql: fromInflux, cql: fromCql, promql: fromProm, graphite: fromGraphite, opentsdb: fromTsdb, redis: fromRedis };

const LABEL = { mongodb: 'MongoDB', cypher: 'Cypher', elasticsearch: 'Elasticsearch', influxql: 'InfluxQL', cql: 'CQL', promql: 'PromQL', graphite: 'Graphite', opentsdb: 'OpenTSDB', redis: 'Redis' };

// Redis holds keys and their values, these hold points by time: no Redis command has a counterpart in them.
const BY_TIME = new Set(['influxql', 'promql', 'graphite', 'opentsdb']);

// Pairs of which no measurement gave one right answer: refused, with why. A
// metric database is asked for a series by its name, and nothing says what
// holds that name on the other side.
const METRIC = new Set(['promql', 'graphite', 'opentsdb']);
function noPair(from, to, source, target) {
  if (from === 'redis' && BY_TIME.has(to)) return `Redis looks a value up by its key, and ${target} has only points by time, so no query does the same`;
  if (to === 'redis' && METRIC.has(from)) return `Redis looks a value up by its key, and ${source} reads points by time, so no Redis command does the same`;
  if (to === 'cql' && METRIC.has(from)) return `Cassandra reads the rows of a table by their key, and a query of ${source} names a metric: no table is known to hold it. Translate to PostgreSQL to see the query as SQL`;
  if (from === 'graphite' && to === 'opentsdb') return 'a Graphite path does not say which of its parts are tags, so the metric and the tags that OpenTSDB needs are not known';
  if ((from === 'graphite' || from === 'opentsdb') && ['elasticsearch', 'cypher', 'influxql'].includes(to)) return `${source} asks for a series by the name of its metric, and nothing says under which names ${target === 'Cypher' ? 'a graph' : target === 'InfluxQL' ? 'InfluxDB' : target} holds it. Translate to PostgreSQL to see the query as SQL, and point it at your own data`;
  return null;
}

// What InfluxDB 3's SQL answers otherwise than PostgreSQL does, without an error. Seen on 3.9.
const THREE_OTHERWISE = [
  [/\bto_char\s*\([^']*'[^'%]*'/i, "InfluxDB 3 writes to_char() with other patterns: 'YYYY-MM-DD' comes out as those letters. Write '%Y-%m-%d' instead."],
  [/(::\s*date|\bAS\s+date\s*\))\s*(=|<|>|!=|BETWEEN\b|IN\b)/i, "InfluxDB 3 finds no rows when a time cast to a date is compared. Compare the time with a range instead: time >= '2026-03-01' AND time < '2026-03-02'."],
  [/\bFILTER\s*\(\s*WHERE\b/i, 'With GROUP BY, InfluxDB 3 also takes the rows where the FILTER condition is NULL. Write it as FILTER (WHERE (…) IS TRUE).'],
];

/**
 * InfluxDB 3 takes SQL. Where the connected server is one, SQL is what is
 * written for it, and what is read of it unless the text is InfluxQL.
 * @returns the two sides as they are to be treated
 */
export function forServer(text, from, to, influx) {
  if (!(influx >= 3)) return [from, to];
  const sql = { dialect: 'postgresql', ran: true };
  return [from.language === 'influxql' && influxLanguage(text, 3) === 'sql' ? sql : from, to.language === 'influxql' ? sql : to];
}

/**
 * @param {string} text
 * @param {{dialect?: string, language?: string}} from what dialectOf() says of the engine
 * @param {{dialect?: string, language?: string, type?: string}} to
 * @param {{columns?: [string,string,string?][], influx?: number}} [given] `influx`: the major version of the connected InfluxDB, when there is one
 */
export function translateAny(text, from, to, given = {}) {
  const [a, b] = forServer(text, from, to, given.influx);
  // SQL knows nothing of tags: they are texts to it.
  const out = between(text, a, b, a === from ? given : { ...given, columns: given.columns?.map(([c, type, ...more]) => [c, type === 'tag' ? 'text' : type, ...more]) });
  // A known InfluxDB 1 or 2: what is only said of InfluxDB 3 is left out.
  if (given.influx < 3) out.hints = out.hints?.filter((h) => !h.includes('InfluxDB 3'));
  if (b !== to) {
    out.hints = [...(out.hints ?? []), 'The connected server is InfluxDB 3, which takes SQL, so this is SQL for it.'];
    if (out.success) out.notes = [...(out.notes ?? []), ...THREE_OTHERWISE.filter(([re]) => re.test(out.sql)).map(([, note]) => note)];
  }
  return out;
}

function between(text, from, to, given) {
  if (from.dialect && to.dialect) return translate(text, from.dialect, to.dialect, given);
  if (from.language && from.language === to.language) return { success: true, sql: text, notes: [], hints: [] };
  const notes = new Set(), hints = new Set();
  const say = Object.assign((x) => { notes.add(x); }, { hint: (x) => { hints.add(x); } });
  const answer = (more) => ({ ...more, notes: [...notes], hints: [...hints] });
  // PostgreSQL is only the step in the middle: what is said of it is not of
  // interest on the way in, and on the way out it is true of the source.
  const keep = (r, source) => {
    const told = (list) => (source ? list.map((n) => n.replaceAll('PostgreSQL', source)) : list.map((n) => (/upper and lower case|cuts the decimals/.test(n) ? n.replaceAll('PostgreSQL', target) : n)).filter((n) => !/PostgreSQL/.test(n)));
    told(r.notes).forEach(say); told(r.hints ?? []).forEach(say.hint);
    if (!r.success) throw new Error(r.error);
    return r.sql;
  };
  const [source, target] = [from, to].map((x) => LABEL[x.language] ?? 'SQL');
  try {
    const none = noPair(from.language, to.language, source, target);
    if (none) throw new No(none);
    const sql = from.dialect ? (from.dialect === 'postgresql' ? text : keep(translate(text, from.dialect, 'postgresql', given))) : READ[from.language](text, given, say, from.type);
    if (to.dialect) return answer({ success: true, sql: to.dialect === 'postgresql' ? sql : keep(translate(sql, 'postgresql', to.dialect, given), source) });
    const { text: out, fields } = WRITE[to.language](plain(sql, given, say), say, to.type);
    return answer({ success: true, sql: out, fields });
  } catch (e) {
    return answer({ success: false, error: /call stack/.test(e?.message) ? 'The query is too long or too deeply nested to translate.' : e instanceof No ? `Not translated from ${source} to ${target}: ${e.message}.` : e instanceof TypeError ? `Not translated from ${source} to ${target}: this query could not be read (${e.message}).` : String(e?.message || e).slice(0, 300) });
  }
}
