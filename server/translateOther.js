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

/** SQL → the language. BUILT in src/utils/translateDialects.js names the same ones. */
export const WRITE = { mongodb: toMongo };
/** The language → PostgreSQL. */
export const READ = { mongodb: fromMongo };

const LABEL = { mongodb: 'MongoDB' };

/**
 * @param {string} text
 * @param {{dialect?: string, language?: string}} from what dialectOf() says of the engine
 * @param {{dialect?: string, language?: string}} to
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
    const told = (list) => (source ? list.map((n) => n.replaceAll('PostgreSQL', source)) : list.map((n) => (/upper and lower case/.test(n) ? n.replaceAll('PostgreSQL', target) : n)).filter((n) => !/PostgreSQL/.test(n)));
    told(r.notes).forEach(say); told(r.hints ?? []).forEach(say.hint);
    if (!r.success) throw new Error(r.error);
    return r.sql;
  };
  const [source, target] = [from, to].map((x) => LABEL[x.language] ?? 'SQL');
  try {
    const sql = from.dialect ? (from.dialect === 'postgresql' ? text : keep(translate(text, from.dialect, 'postgresql', given))) : READ[from.language](text, given, say);
    if (to.dialect) return answer({ success: true, sql: to.dialect === 'postgresql' ? sql : keep(translate(sql, 'postgresql', to.dialect, given), source) });
    const { text: out, fields } = WRITE[to.language](plain(sql, given, say), say);
    return answer({ success: true, sql: out, fields });
  } catch (e) {
    return answer({ success: false, error: e instanceof No ? `Not translated from ${source} to ${target}: ${e.message}.` : String(e?.message || e).slice(0, 300) });
  }
}
