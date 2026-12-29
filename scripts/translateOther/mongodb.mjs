/** MongoDB for scripts/verify-translate-other.mjs. */
import * as exam from './mongodbExam.mjs';
import { queries as own } from './mongodbQueries.mjs';

export const queries = [...own, ...exam.queries];
export const cases = exam.cases;

/** Two databases: one with NULLs, one where a NULL is a field that is not there. */
export async function start({ TABLES, objects, stops }) {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const { MongoClient } = await import('mongodb');
  const server = await MongoMemoryServer.create(); stops.push(() => server.stop());
  const client = await new MongoClient(server.getUri()).connect(); stops.push(() => client.close());
  for (const db of ['nulls', 'missing']) for (const t in TABLES) await client.db(db).collection(t).insertMany(objects(t, db === 'nulls'));
  return ['nulls', 'missing'].map((database) => ({ type: 'mongodb', host: '127.0.0.1', port: Number(new URL(server.getUri()).port), database }));
}
/** A document as a row: what is inside a document is a column of its own in SQL. */
export function flat(doc) {
  const out = {};
  const put = (o) => { for (const [k, v] of Object.entries(o)) if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) put(v); else if (!(k === '_id' && /^[0-9a-f]{24}$/.test(v)) && !(k in out)) out[k] = v; };
  put(doc); return out;
}
/** Does the order of the rows count? A $sort in front of a $group orders what is grouped. */
export const sorted = (text) => Math.max(...['$sort', '.sort(', '"sort"'].map((s) => text.lastIndexOf(s))) > text.lastIndexOf('$group');
