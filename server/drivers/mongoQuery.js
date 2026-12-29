/**
 * mongoQuery.js — run queries against MongoDB.
 *
 * MongoDB was metadata-only: the schema tree and ERD worked, but the SQL editor
 * and data grid returned "SQL execution is not supported for MongoDB". Since
 * Mongo has no SQL, the question is what to accept instead. Two things, both
 * unambiguous and neither of which evaluates user input as code:
 *
 *   1. A command document:  {"find": "customers", "filter": {...}, "limit": 20}
 *   2. Shell-ish shorthand: db.customers.find({...}).limit(20)
 *
 * The shorthand is parsed by locating delimiters, never by eval — a query box
 * that evals its input is a remote code execution hole, and the whole point of
 * the read-only session guard elsewhere in this driver is that a query must not
 * be able to do more than query.
 */

/** Ops that only read. Anything outside this set needs readOnly === false. */
const READ_OPS = new Set(['find', 'aggregate', 'count', 'countDocuments', 'distinct', 'listCollections', 'indexes']);
const WRITE_OPS = new Set(['insertOne', 'insertMany', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany', 'replaceOne']);

/**
 * BSON does not survive JSON.stringify: ObjectId, Long, Decimal128, Binary and
 * Date all become {} or an unhelpful wrapper, and the grid would render
 * "[object Object]" for every id in the table.
 */
export function toPlain(v, depth = 0) {
  if (v === null || v === undefined) return null;
  if (depth > 12) return String(v);
  const t = typeof v;
  if (t === 'string' || t === 'number' || t === 'boolean') return v;
  if (t === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map((x) => toPlain(x, depth + 1));

  // Duck-type the BSON classes rather than importing them: the driver is lazily
  // loaded and this module must stay usable without it.
  const name = v.constructor?.name;
  if (name === 'ObjectId' || name === 'Decimal128' || name === 'Long' || name === 'Timestamp') return v.toString();
  if (name === 'UUID' || (name === 'Binary' && v.sub_type === 4)) return v.toString('hex').replace(/^(.{8})-?(.{4})-?(.{4})-?(.{4})-?/, '$1-$2-$3-$4-');
  if (name === 'Binary') return `<binary ${v.length?.() ?? ''} bytes>`;
  if (name === 'MinKey') return '<MinKey>';
  if (name === 'MaxKey') return '<MaxKey>';
  if (v instanceof RegExp) return v.toString();

  if (t === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = toPlain(val, depth + 1);
    return out;
  }
  return String(v);
}

/**
 * What people paste from the MongoDB shell, as JSON: keys without quotes, 'single'
 * quotes, /patterns/i, trailing commas, comments, ISODate("…"), ObjectId("…") and
 * the numbers with a type. Read word by word, never run.
 */
export function shellToJson(text) {
  const WORD = { true: 'true', false: 'false', null: 'null', undefined: 'null' };
  const TYPED = { ISODate: '$date', Date: '$date', ObjectId: '$oid', NumberLong: '$numberLong', NumberInt: '$numberInt', NumberDecimal: '$numberDecimal', Long: '$numberLong', Int32: '$numberInt', Double: '$numberDouble', Decimal128: '$numberDecimal', UUID: '$uuid' };
  const date = (v) => { const t = new Date(/^\d{4}-\d\d-\d\d[T ][\d:.]+$/.test(v) ? `${v.replace(' ', 'T')}Z` : v); return Number.isNaN(+t) ? v : t.toISOString(); };
  let out = '';
  const re = /\s+|\/\/[^\n]*|\/\*[^]*?\*\/|"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'|(?:new\s+)?(\w+)\s*\(\s*(?:"([^"\\]*)"|'([^'\\]*)'|(-?[\d.]+))\s*\)|\/((?:[^/\\\n]|\\.)+)\/([imsxu]*)|[A-Za-z_$][\w$.]*|-?[\d.]+(?:[eE][+-]?\d+)?|,(?=\s*[}\]])|[^]/y;
  for (let m; re.lastIndex < text.length && (m = re.exec(text));) {
    const [t, type, a, b, n, pattern, flags] = m;
    if (/^\s|^\/[/*]/.test(t)) out += /^\s/.test(t) ? ' ' : '';
    else if (type) { if (!TYPED[type]) throw new Error(`${type}(…) is not something a query can hold here`); const v = a ?? b ?? n; out += JSON.stringify({ [TYPED[type]]: TYPED[type] === '$date' ? date(v) : v }); }
    else if (t[0] === "'") out += JSON.stringify(t.slice(1, -1).replace(/\\(['"])/g, '$1').replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\\\/g, '\\'));
    // A pattern is a value of its own, except behind $regex, where it is the text of one.
    else if (pattern) out += /"\$regex"\s*:\s*$/.test(out) ? `${JSON.stringify(pattern)}${flags ? `,"$options":${JSON.stringify(flags)}` : ''}` : JSON.stringify({ $regex: pattern, ...(flags ? { $options: flags } : {}) });
    else if (/^[A-Za-z_$]/.test(t)) out += /^\s*:/.test(text.slice(re.lastIndex)) ? JSON.stringify(t) : WORD[t] ?? t;
    else if (t !== ',' || !/^\s*[}\]]/.test(text.slice(re.lastIndex))) out += t;
  }
  return out;
}

/**
 * Parse `db.<collection>.<op>(<json>)` plus optional `.limit(n)`, `.sort({...})`,
 * `.skip(n)` and `.project({...})` chained after it.
 *
 * Delimiter-scanning, not evaluation. Returns null when the text is not in this
 * form, so the caller can fall back to parsing it as a command document.
 */
export function parseShorthand(text) {
  // db.getCollection("a") and db["a"] are other ways to write db.a
  const s = String(text || '').trim().replace(/;\s*$/, '').replace(/^db\s*(?:\.\s*getCollection\s*\(\s*(["'])([\w.$-]+)\1\s*\)|\[\s*(["'])([\w.$-]+)\3\s*\])/, (m, q, a, r, b) => `db.${a ?? b}`);
  if (!s.startsWith('db.')) return null;

  // db.aggregate([{"$documents": …}]) reads no collection.
  const bare = /^db\.aggregate\s*\(/.test(s);
  // A collection may have dots in its name: what is called is behind the last one.
  const dot = bare ? 2 : s.lastIndexOf('.', s.indexOf('('));
  if (dot < 2) return null;
  const collection = s.slice(3, dot);
  if (!bare && (!collection || /[^\w.$-]/.test(collection))) return null;

  const open = s.indexOf('(', dot);
  if (open < 0) return null;
  const op = s.slice(dot + 1, open).trim();
  if (!op) return null;

  // Match the closing paren of this call, skipping any inside strings.
  const closeOf = (from) => {
    let depth = 0, inStr = null;
    for (let i = from; i < s.length; i++) {
      const c = s[i];
      if (inStr) {
        if (c === '\\') { i++; continue; }
        if (c === inStr) inStr = null;
        continue;
      }
      if (c === '"' || c === "'") { inStr = c; continue; }
      if (c === '(') depth++;
      else if (c === ')') { depth--; if (depth === 0) return i; }
    }
    return -1;
  };

  const close = closeOf(open);
  if (close < 0) return null;

  const argText = s.slice(open + 1, close).trim();
  const args = [];
  if (argText) {
    // find({filter}, {projection}) — split the two top-level arguments.
    let depth = 0, inStr = null, start = 0;
    for (let i = 0; i < argText.length; i++) {
      const c = argText[i];
      if (inStr) { if (c === '\\') i++; else if (c === inStr) inStr = null; continue; }
      if (c === '"' || c === "'") { inStr = c; continue; }
      if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') depth--;
      else if (c === ',' && depth === 0) { args.push(argText.slice(start, i).trim()); start = i + 1; }
    }
    args.push(argText.slice(start).trim());
  }

  const cmd = { op, ...(bare ? {} : { collection }) };
  const json = (txt, label) => {
    if (!txt) return undefined;
    try { return JSON.parse(txt); } catch { /* as in the shell, then */ }
    try { return JSON.parse(shellToJson(txt)); } catch (e) {
      throw new Error(`${label} is not valid JSON: ${e.message}`);
    }
  };
  if (op === 'aggregate') cmd.pipeline = json(args[0], 'The pipeline') || [];
  else if (op === 'distinct') { cmd.key = json(args[0], 'The field'); cmd.filter = json(args[1], 'The filter'); }
  else if (op === 'insertOne') cmd.document = json(args[0], 'The document');
  else if (op === 'insertMany') cmd.documents = json(args[0], 'The documents');
  else if (WRITE_OPS.has(op)) {
    cmd.filter = json(args[0], 'The filter');
    if (/^update/.test(op)) cmd.update = json(args[1], 'The update'); else if (op === 'replaceOne') cmd.replacement = json(args[1], 'The replacement');
    const options = args[/^delete/.test(op) ? 1 : 2]; if (options) cmd.options = json(options, 'The options');
  } else {
    cmd.filter = json(args[0], 'The filter') || {}; cmd.projection = json(args[1], 'The projection');
    if (op === 'findOne') { cmd.op = 'find'; cmd.limit = 1; }
  }

  // Trailing modifiers.
  const rest = s.slice(close + 1);
  const modRe = /\s*\.\s*(\w+)\s*\(((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^()"']|\([^()]*\))*)\)/y;
  let m, read = 0;
  while ((m = modRe.exec(rest)) !== null) {
    const [, mod, arg] = m;
    read = modRe.lastIndex;
    if (/^(toArray|pretty|allowDiskUse|hasNext|next)$/.test(mod)) continue;   // how the shell shows it, not what it asks
    if (/^(count|itcount)$/.test(mod) && op === 'find') { cmd.op = 'countDocuments'; continue; }
    if (mod === 'explain' && /^(find|aggregate)$/.test(op)) { cmd.explain = json(arg.trim(), 'The verbosity') ?? 'queryPlanner'; continue; }
    if (!/^(limit|skip|sort|project|projection)$/.test(mod) || op !== 'find') throw new Error(`.${mod}() after ${op}() is not supported here.`);
    const val = arg.trim();
    if (mod === 'limit') cmd.limit = Number(val);
    else if (mod === 'skip') cmd.skip = Number(val);
    else if (mod === 'sort') cmd.sort = json(val, 'The sort');
    else cmd.projection = json(val, 'The projection');
  }
  if (/\S/.test(rest.slice(read))) throw new Error(`Not understood after ${op}(): ${rest.slice(read).trim().slice(0, 40)}`);
  return cmd;
}

/** Normalise either input form into one command object. */
export function parseMongoQuery(text) {
  const shorthand = parseShorthand(text);
  if (shorthand) return shorthand;

  let doc;
  const typed = String(text || '').trim();
  try { doc = JSON.parse(typed); } catch (e) { try { doc = typed.startsWith('{') ? JSON.parse(shellToJson(typed)) : undefined; } catch { /* said below */ } if (doc === undefined)
    throw new Error(
      'MongoDB has no SQL. Write either a command document like '
      + '{"find": "customers", "limit": 20} or shell-style db.customers.find({}).limit(20). '
      + `That was neither: ${e.message}`);
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('Expected a command object, for example {"find": "customers", "limit": 20}.');
  }

  // {find: "customers", ...} — the op is the first key naming a collection.
  for (const key of [...READ_OPS, ...WRITE_OPS]) {
    if (typeof doc[key] === 'string') {
      const { [key]: collection, ...rest } = doc;
      return { op: key, collection, ...rest };
    }
  }
  if (doc.op && doc.collection) return doc;
  throw new Error(
    `No known operation in that command. Use one of: ${[...READ_OPS, ...WRITE_OPS].join(', ')}. `
    + 'For example {"find": "customers", "filter": {"paid": true}}.');
}

/** What a write cannot do without: left out, it would stand for "every document" or for an empty one. */
const NEEDS = { insertOne: ['document'], insertMany: ['documents'], updateOne: ['filter', 'update'], updateMany: ['filter', 'update'], replaceOne: ['filter', 'replacement'], deleteOne: ['filter'], deleteMany: ['filter'] };

/**
 * Execute a parsed command.
 * @param {object} db      a connected mongodb Db
 * @param {object} cmd     from parseMongoQuery
 * @param {boolean} readOnly
 */
export async function runMongoCommand(db, cmd, readOnly = true) {
  const { op, collection } = cmd;
  if (!collection && op !== 'listCollections' && op !== 'aggregate') throw new Error('No collection named in that command.');

  if (WRITE_OPS.has(op) && readOnly) {
    const err = new Error(
      `${op} would modify data, and this connection is open read-only. `
      + 'Enable writes for this connection to run it.');
    err.code = 'READ_ONLY';
    throw err;
  }
  if (!READ_OPS.has(op) && !WRITE_OPS.has(op)) {
    throw new Error(`Unsupported operation "${op}". Supported: ${[...READ_OPS, ...WRITE_OPS].join(', ')}.`);
  }

  for (const part of NEEDS[op] ?? []) if (!cmd[part] || typeof cmd[part] !== 'object') throw new Error(`${op} needs a ${part}.${part === 'filter' ? ' {} stands for every document.' : ''}`);

  if (op === 'listCollections') {
    const rows = await db.listCollections().toArray();
    return { rows: rows.map((r) => toPlain(r)), affected: 0 };
  }

  const coll = collection ? db.collection(collection) : db;
  const LIMIT_CAP = 100000; // held in memory, so there is an end to it

  switch (op) {
    case 'find': {
      let cur = coll.find(cmd.filter || {});
      if (cmd.projection) cur = cur.project(cmd.projection);
      if (cmd.sort) cur = cur.sort(cmd.sort);
      if (cmd.skip) cur = cur.skip(Number(cmd.skip));
      const limit = Number(cmd.limit) || 100;
      if (limit > LIMIT_CAP) throw new Error(`At most ${LIMIT_CAP.toLocaleString('en')} documents can be read at once. Use a smaller limit.`);
      cur = cur.limit(limit);
      if (cmd.explain) return { rows: [toPlain(await cur.explain(cmd.explain))], affected: 0 };
      const rows = await cur.toArray();
      return { rows: rows.map((r) => toPlain(r)), affected: 0 };
    }
    case 'aggregate': {
      // $out and $merge write a collection, so an "aggregate" is only a read
      // until one of them appears. (The /api/data/mongo builder already refuses
      // them; this is the raw console path, which did not.)
      const stages = Array.isArray(cmd.pipeline) ? cmd.pipeline : [];
      const writeStage = stages.find((st) => st && (st.$out !== undefined || st.$merge !== undefined));
      if (writeStage && readOnly) {
        const e = new Error(`${writeStage.$out !== undefined ? '$out' : '$merge'} writes a collection, and this server is read-only.`);
        e.code = 'READ_ONLY';
        throw e;
      }
      if (cmd.explain) return { rows: [toPlain(await coll.aggregate(stages).explain(cmd.explain))], affected: 0 };
      const rows = [];
      for await (const r of coll.aggregate(stages)) {
        if (rows.length === LIMIT_CAP) throw new Error(`This pipeline returns more than ${LIMIT_CAP.toLocaleString('en')} rows. Add a $limit stage.`);
        rows.push(toPlain(r));
      }
      return { rows, affected: 0 };
    }
    case 'count':
    case 'countDocuments': {
      const n = await coll.countDocuments(cmd.filter || {});
      return { rows: [{ count: n }], affected: 0 };
    }
    case 'distinct': {
      const vals = await coll.distinct(cmd.key, cmd.filter || {});
      return { rows: vals.map((v) => ({ [cmd.key]: toPlain(v) })), affected: 0 };
    }
    case 'indexes': {
      const ix = await coll.indexes();
      return { rows: ix.map((r) => toPlain(r)), affected: 0 };
    }
    case 'insertOne': {
      const r = await coll.insertOne(cmd.document);
      return { rows: [{ insertedId: toPlain(r.insertedId) }], affected: 1 };
    }
    case 'insertMany': {
      const r = await coll.insertMany(cmd.documents);
      return { rows: [{ insertedCount: r.insertedCount }], affected: r.insertedCount };
    }
    case 'updateOne':
    case 'updateMany': {
      const r = await coll[op](cmd.filter, cmd.update, cmd.options);
      return { rows: [{ matched: r.matchedCount, modified: r.modifiedCount }], affected: r.modifiedCount };
    }
    case 'replaceOne': {
      const r = await coll.replaceOne(cmd.filter, cmd.replacement, cmd.options);
      return { rows: [{ matched: r.matchedCount, modified: r.modifiedCount }], affected: r.modifiedCount };
    }
    case 'deleteOne':
    case 'deleteMany': {
      const r = await coll[op](cmd.filter, cmd.options);
      return { rows: [{ deleted: r.deletedCount }], affected: r.deletedCount };
    }
    default:
      throw new Error(`Unsupported operation "${op}".`);
  }
}

/** Column names for the grid, unioned across rows since documents differ. */
export function fieldsOf(rows) {
  const seen = [];
  const have = new Set();
  for (const r of rows.slice(0, 200)) {
    for (const k of Object.keys(r || {})) {
      if (!have.has(k)) { have.add(k); seen.push(k); }
    }
  }
  return seen;
}
