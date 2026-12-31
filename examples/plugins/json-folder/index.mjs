// An example engine plug-in: a folder of .json files, each a list of objects, read as tables.
// The connection's "File Path" is the folder. Node's own modules only, so it runs from anywhere.
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

const names = async (folder) => (await readdir(folder)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));

async function load(folder, table) {
  // Only a name the folder lists, so a query cannot reach a file elsewhere.
  if (!(await names(folder)).includes(table)) throw new Error(`No such table: ${table}`);
  const data = JSON.parse(await readFile(join(folder, `${table}.json`), 'utf8'));
  if (!Array.isArray(data)) throw new Error(`${table}.json is not a list of objects.`);
  return data;
}

const columnsOf = (data) => [...new Set(data.flatMap((row) => Object.keys(row)))];

export async function test({ filepath }) {
  if (!filepath || !(await stat(filepath)).isDirectory()) throw new Error('Give the path of a folder of .json files.');
}

export async function tables({ filepath }) {
  const out = [];
  for (const name of await names(filepath)) {
    const data = await load(filepath, name);
    out.push({ name, columns: columnsOf(data).map((c) => ({ name: c, type: typeof data.find((row) => row[c] != null)?.[c] })) });
  }
  return out;
}

// What the app's data grid sends, and no more: one table, all columns or a count, paged.
const QUERY = /^\s*select\s+(\*|count\(\*\)\s+as\s+total)\s+from\s+(?:"main"\.)?(?:"([^"]+)"|(\w+))(?:\s+limit\s+(\d+|\?))?(?:\s+offset\s+(\d+|\?))?\s*;?\s*$/i;

export async function query({ filepath }, sql, { params = [] } = {}) {
  const m = QUERY.exec(sql);
  if (!m) throw new Error('This example reads SELECT * or SELECT COUNT(*) AS total from one table, with LIMIT and OFFSET.');
  const [, what, quoted, bare, limit, offset] = m;
  const data = await load(filepath, quoted ?? bare);
  if (what !== '*') return { fields: ['total'], rows: [{ total: data.length }] };
  const bound = [...params];
  const number = (text, unset) => (text === undefined ? unset : Number(text === '?' ? bound.shift() : text));
  const take = number(limit, data.length);
  const skip = number(offset, 0);
  return { fields: columnsOf(data), rows: data.slice(skip, skip + take) };
}
