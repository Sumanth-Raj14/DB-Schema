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

/** SQL → the language, for every form in src/utils/translateDialects.js. */
export const WRITE = { mongodb: toMongo, cypher: toCypher, elasticsearch: toElastic, influxql: toInflux, cql: toCql, promql: toProm, graphite: toGraphite, opentsdb: toTsdb, redis: toRedis };
/** The language → PostgreSQL. */
export const READ = { mongodb: fromMongo, cypher: fromCypher, elasticsearch: fromElastic, influxql: fromInflux, cql: fromCql, promql: fromProm, graphite: fromGraphite, opentsdb: fromTsdb, redis: fromRedis };

const LABEL = { mongodb: 'MongoDB', cypher: 'Cypher', elasticsearch: 'Elasticsearch', influxql: 'InfluxQL', cql: 'CQL', promql: 'PromQL', graphite: 'Graphite', opentsdb: 'OpenTSDB', redis: 'Redis' };

// Redis holds keys and their values, these hold points by time: no Redis command has a counterpart in them.
const BY_TIME = new Set(['influxql', 'promql', 'graphite', 'opentsdb']);

/**
 * @param {string} text
 * @param {{dialect?: string, language?: string}} from what dialectOf() says of the engine
 * @param {{dialect?: string, language?: string, type?: string}} to
 * @param {{columns?: [string,string,string?][]}} [given]
 */
export function translateAny(text, from, to, given = {}) {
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
    if (from.language === 'redis' && BY_TIME.has(to.language)) throw new No(`Redis looks a value up by its key, and ${target} has only points by time, so no query does the same`);
    const sql = from.dialect ? (from.dialect === 'postgresql' ? text : keep(translate(text, from.dialect, 'postgresql', given))) : READ[from.language](text, given, say, from.type);
    if (to.dialect) return answer({ success: true, sql: to.dialect === 'postgresql' ? sql : keep(translate(sql, 'postgresql', to.dialect, given), source) });
    const { text: out, fields } = WRITE[to.language](plain(sql, given, say), say, to.type);
    return answer({ success: true, sql: out, fields });
  } catch (e) {
    return answer({ success: false, error: /call stack/.test(e?.message) ? 'The query is too long or too deeply nested to translate.' : e instanceof No ? `Not translated from ${source} to ${target}: ${e.message}.` : e instanceof TypeError ? `Not translated from ${source} to ${target}: this query could not be read (${e.message}).` : String(e?.message || e).slice(0, 300) });
  }
}
