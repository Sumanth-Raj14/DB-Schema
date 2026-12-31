/**
 * sqliteRebuild.js — change a column's DEFAULT or a table's primary key on SQLite.
 *
 * SQLite has no ALTER for either, so this is its documented procedure: a new table,
 * the rows copied, the old one dropped, the new one renamed, indexes and triggers
 * made again. The new CREATE TABLE is the stored one with only its DEFAULT,
 * PRIMARY KEY and NOT NULL clauses touched, so CHECKs, collations, foreign keys and
 * table options stay as written. One transaction, every check before COMMIT.
 *
 * Takes an open better-sqlite3 handle; drivers.js opens it and keeps the write gate.
 */

const quote = (n) => `"${String(n).replaceAll('"', '""')}"`;
const literal = (s) => `'${String(s).replaceAll("'", "''")}'`;

// whitespace | comment | one token
const TOKEN = /(\s+)|(--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|([xX]'[^']*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[\p{L}\p{N}_$]+|[\s\S])/gu;

function lex(sql) {
  const out = [];
  for (const m of String(sql).matchAll(TOKEN)) {
    if (m[1]) continue;
    out.push({ t: m[2] ?? m[3], up: (m[3] ?? '').toUpperCase(), comment: !!m[2], s: m.index, e: m.index + m[0].length });
  }
  return out;
}
const code = (sql) => lex(sql).filter((x) => !x.comment);
const unquote = (t) => (/^["`']/.test(t) ? t.slice(1, -1).replaceAll(t[0] + t[0], t[0]) : t[0] === '[' ? t.slice(1, -1) : t);

/** The index of the bracket closing the one at `i`. */
function closing(tok, i) {
  for (let j = i, depth = 0; j < tok.length; j++) {
    if (tok[j].t === '(') depth++;
    else if (tok[j].t === ')' && --depth === 0) return j;
  }
  throw new Error('Unbalanced brackets.');
}

/** The typed text as one DEFAULT operand: an expression gets the brackets SQLite asks for. */
export function asDefault(value) {
  const text = String(value).trim();
  const all = lex(text);
  const refuse = () => { throw new Error(`"${text}" is not a single value or expression.`); };
  let depth = 0;
  for (const x of all) {
    // A lone quote character is a string that was never closed.
    if (x.comment || [';', "'", '"', '`'].includes(x.t) || (x.t === ',' && !depth)) refuse();
    if (x.t === '(') depth++;
    else if (x.t === ')' && --depth < 0) refuse();
  }
  if (depth || !all.length) refuse();
  const one = all.length === 1 || (all.length === 2 && /^[+-]$/.test(all[0].t))
    || (all[0].t === '(' && closing(all, 0) === all.length - 1);
  return one ? text : `(${text})`;
}

/** A default without the brackets around it, which is how PRAGMA table_info reports it. */
function bare(value) {
  if (value === null || value === undefined) return null;
  let s = String(value).trim();
  while (s.startsWith('(')) {
    const tok = code(s);
    if (closing(tok, 0) !== tok.length - 1) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

const TABLE_CONSTRAINT = new Set(['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN']);

/**
 * The stored CREATE TABLE under another name, with the asked clauses replaced.
 * `primaryKey` null leaves the key alone; [] removes it.
 */
export function rewriteTable(sql, newName, { defaults = {}, primaryKey = null, notNull = {} } = {}) {
  const tok = code(sql);
  const open = tok.findIndex((x) => x.t === '(');
  if (open < 2) throw new Error('This table definition cannot be read.');
  const close = closing(tok, open);
  const first = tok[open - 2]?.t === '.' ? open - 3 : open - 1;   // the name, with its schema
  const edits = [{ from: tok[first].s, to: tok[open - 1].e, text: quote(newName) }];
  // Pushed before the column edits: at the same position it then lands after them.
  if (primaryKey?.length) edits.push({ from: tok[close].s, to: tok[close].s, text: `, PRIMARY KEY (${primaryKey.map(quote).join(', ')})` });

  const lookup = (map) => new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  const dflt = lookup(defaults);
  const nn = lookup(notNull);

  const items = [];
  for (let i = open + 1, from = i, depth = 0; i <= close; i++) {
    if (tok[i].t === '(') depth++;
    else if (tok[i].t === ')' && i < close) depth--;
    if (i === close || (tok[i].t === ',' && !depth)) { items.push([from, i - 1]); from = i + 1; }
  }

  for (const [a, b] of items) {
    const isTable = TABLE_CONSTRAINT.has(tok[a].up);
    const name = unquote(tok[a].t).toLowerCase();
    const conflict = (j) => (j + 2 <= b && tok[j].up === 'ON' && tok[j + 1].up === 'CONFLICT' ? j + 3 : j);

    for (let i = isTable ? a : a + 1; i <= b; i++) {
      if (tok[i].t === '(') { i = closing(tok, i); continue; }
      const k = tok[i].up === 'CONSTRAINT' ? i + 2 : i;
      const word = tok[k]?.up;
      const prev = tok[k - 1]?.up;
      let kind = null;
      let end = k;
      if (word === 'PRIMARY') {
        kind = 'key';
        let j = k + 2;
        if (tok[j]?.up === 'ASC' || tok[j]?.up === 'DESC') j++;
        if (isTable) j = closing(tok, j) + 1;
        j = conflict(j);
        if (tok[j]?.up === 'AUTOINCREMENT') j++;
        end = j - 1;
      } else if (isTable) {
        continue;
      } else if (word === 'DEFAULT' && prev !== 'SET') {        // not ON DELETE SET DEFAULT
        kind = 'default';
        let j = k + 1;
        if (tok[j].t === '+' || tok[j].t === '-') j++;
        end = tok[j].t === '(' ? closing(tok, j) : j;
      } else if (word === 'NOT' && tok[k + 1]?.up === 'NULL') {
        kind = 'null';
        end = conflict(k + 2) - 1;
      } else if (word === 'NULL' && !['SET', 'NOT', 'DEFAULT'].includes(prev)) {
        kind = 'null';
        end = conflict(k + 1) - 1;
      }
      if (!kind) continue;
      const gone = kind === 'key' ? primaryKey !== null : kind === 'default' ? dflt.has(name) : nn.has(name);
      if (gone) {
        // A table constraint that is the whole entry takes its comma with it.
        const whole = isTable && i === a && end === b;
        edits.push({ from: tok[whole ? a - 1 : i].s, to: tok[end].e, text: '' });
      }
      i = end;
    }

    if (isTable) continue;
    let add = '';
    if (dflt.has(name) && String(dflt.get(name)).trim() !== '') add += ` DEFAULT ${asDefault(dflt.get(name))}`;
    if (nn.get(name)) add += ' NOT NULL';
    if (add) edits.push({ from: tok[b].e, to: tok[b].e, text: add });
  }

  // From the end backwards, so earlier positions stay true; a removal before an insertion.
  edits.sort((x, y) => y.from - x.from || (y.to - y.from) - (x.to - x.from));
  return edits.reduce((s, x) => s.slice(0, x.from) + x.text + s.slice(x.to), sql);
}

const keyOf = (columns) => columns.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);

/** The statements for one change, read from the file as it is now. Changes nothing. */
export function planRebuild(db, { table, defaults = {}, primaryKey = null, notNull = {} }) {
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const [master] = all("SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name = ? COLLATE NOCASE", String(table));
  if (master?.type !== 'table' || /^\s*CREATE\s+VIRTUAL/i.test(master.sql)) throw new Error(`"${table}" is not a table that can be rebuilt.`);
  const { name } = master;
  const columns = all(`PRAGMA table_xinfo(${quote(name)})`);
  const known = new Set(columns.map((c) => c.name));
  for (const c of [...Object.keys(defaults), ...Object.keys(notNull), ...(primaryKey || [])]) {
    if (!known.has(c)) throw new Error(`"${name}" has no column "${c}".`);
  }
  // SQLite would invent a number for an empty INTEGER PRIMARY KEY, so ask first.
  for (const c of primaryKey || []) {
    const [{ n }] = all(`SELECT COUNT(*) AS n FROM ${quote(name)} WHERE ${quote(c)} IS NULL`);
    if (n) throw new Error(`"${c}" has ${n} row(s) with no value, and a primary key column cannot be empty.`);
  }

  let temp = `${name}__rebuild`;
  while (all('SELECT 1 FROM sqlite_master WHERE name = ? COLLATE NOCASE', temp).length) temp += '_';
  const create = rewriteTable(master.sql, temp, { defaults, primaryKey, notNull });

  const tok = code(master.sql);
  const withoutRowid = tok.slice(closing(tok, tok.findIndex((x) => x.t === '(')) + 1).some((x) => x.up === 'WITHOUT');
  // An INTEGER PRIMARY KEY is the rowid itself; anywhere else the rowid is copied so rows keep it.
  const alias = primaryKey
    ? primaryKey.length === 1 && /^integer$/i.test(columns.find((c) => c.name === primaryKey[0]).type)
    : keyOf(columns).length === 1 && !all(`PRAGMA index_list(${quote(name)})`).some((i) => i.origin === 'pk');
  const rowid = !withoutRowid && !alias && ['rowid', '_rowid_', 'oid'].find((r) => !columns.some((c) => c.name.toLowerCase() === r));
  const list = [...(rowid ? [rowid] : []), ...columns.filter((c) => !c.hidden).map((c) => quote(c.name))].join(', ');

  const again = all("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = ? COLLATE NOCASE AND sql IS NOT NULL ORDER BY type, name", name)
    .map((r) => r.sql);
  // Numbers already handed out must not come back.
  let counter = [];
  if (/\bAUTOINCREMENT\b/i.test(create) && all("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence'").length) {
    const seq = all('SELECT seq FROM sqlite_sequence WHERE name = ?', name)[0]?.seq;
    if (Number.isInteger(seq)) {
      counter = [
        `INSERT INTO sqlite_sequence (name, seq) SELECT ${literal(name)}, ${seq} WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = ${literal(name)})`,
        `UPDATE sqlite_sequence SET seq = ${seq} WHERE name = ${literal(name)} AND seq < ${seq}`,
      ];
    }
  }

  const body = [
    create,
    `INSERT OR ABORT INTO ${quote(temp)} (${list}) SELECT ${list} FROM ${quote(name)}`,
    `DROP TABLE ${quote(name)}`,
    `ALTER TABLE ${quote(temp)} RENAME TO ${quote(name)}`,
    ...again,
    ...counter,
  ];
  return {
    name, temp, list, columns, withoutRowid, body,
    statements: ['PRAGMA foreign_keys = OFF', 'PRAGMA legacy_alter_table = ON', 'BEGIN IMMEDIATE', ...body, 'COMMIT'],
  };
}

/** What must still be true afterwards. */
function state(db, name) {
  const all = (sql) => db.prepare(sql).all();
  const same = (a) => String(a).toLowerCase() === name.toLowerCase();
  const tables = all("SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name).filter((t) => {
    try { return same(t) || all(`PRAGMA foreign_key_list(${quote(t)})`).some((f) => same(f.table)); } catch { return false; }
  });
  const orphans = {};
  for (const t of tables) {
    try { orphans[t] = all(`PRAGMA foreign_key_check(${quote(t)})`).length; } catch (err) { orphans[t] = err.message; }
  }
  const unique = all(`PRAGMA index_list(${quote(name)})`).filter((i) => i.unique)
    .map((i) => ({ origin: i.origin, on: all(`PRAGMA index_info(${quote(i.name)})`).map((c) => c.name).join('\n') }));
  return {
    orphans,
    unique,
    // The table and every table pointing at it: a cascade would show here.
    rows: JSON.stringify([...new Set([name, ...tables])].map((t) => [t.toLowerCase(), all(`SELECT COUNT(*) AS n FROM ${quote(t)}`)[0].n]).sort()),
    keys: JSON.stringify(all(`PRAGMA foreign_key_list(${quote(name)})`)),
    views: all("SELECT name FROM sqlite_master WHERE type = 'view'").map((r) => r.name).filter((v) => {
      try { db.prepare(`SELECT * FROM ${quote(v)}`); return true; } catch { return false; }
    }),
    objects: JSON.stringify(all("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND sql IS NOT NULL ORDER BY type, name")),
  };
}

function check(db, plan, { defaults = {}, primaryKey = null, notNull = {} }, before) {
  const fail = (what) => { throw new Error(`Nothing was changed: ${what}.`); };
  const now = state(db, plan.name);
  if (now.rows !== before.rows) fail('the row counts would not be the same');
  for (const [t, was] of Object.entries(before.orphans)) {
    if (now.orphans[t] !== was && !(now.orphans[t] < was)) fail(`foreign keys of "${t}" would no longer hold (${now.orphans[t]})`);
  }
  if (now.keys !== before.keys) fail('the foreign keys would not be the same');
  if (now.objects !== before.objects) fail('the indexes and triggers would not be the same');
  const lost = before.views.find((v) => !now.views.includes(v));
  if (lost) fail(`the view "${lost}" would stop working`);

  const columns = db.prepare(`PRAGMA table_xinfo(${quote(plan.name)})`).all();
  if (columns.length !== plan.columns.length) fail('the columns would not be the same');
  plan.columns.forEach((was, i) => {
    const is = columns[i];
    const wantDefault = !Object.hasOwn(defaults, was.name) ? bare(was.dflt_value)
      : String(defaults[was.name]).trim() === '' ? null : bare(asDefault(defaults[was.name]));
    // A WITHOUT ROWID key column is NOT NULL only for as long as it is in the key.
    const wantNull = Object.hasOwn(notNull, was.name) ? !!notNull[was.name] : plan.withoutRowid && was.pk && !is.pk ? !!is.notnull : !!was.notnull;
    if (is.name !== was.name || is.type !== was.type || is.hidden !== was.hidden || bare(is.dflt_value) !== wantDefault || !!is.notnull !== wantNull) {
      fail(`the column "${was.name}" would not come out as asked`);
    }
  });
  const key = keyOf(columns);
  if (JSON.stringify(key) !== JSON.stringify(primaryKey ?? keyOf(plan.columns))) fail('the primary key would not come out as asked');
  // Every UNIQUE constraint is still enforced, by its own index or by the key.
  const covered = new Set([...now.unique.map((u) => u.on), key.join('\n')]);
  if (before.unique.some((u) => u.origin === 'u' && !covered.has(u.on))) fail('a UNIQUE constraint would be lost');
}

/**
 * Run the change. `expected` is the statements the user was shown: a table altered
 * since then gives different ones, and nothing runs.
 */
export function runRebuild(db, change, expected) {
  // Outside a transaction, or SQLite ignores it and DROP TABLE cascades into other tables.
  db.exec('PRAGMA foreign_keys = OFF');
  if (db.prepare('PRAGMA foreign_keys').get().foreign_keys) throw new Error('Foreign keys could not be switched off, so nothing was run.');
  db.exec('PRAGMA legacy_alter_table = ON');   // the rename must not rewrite or re-check views
  db.exec('BEGIN IMMEDIATE');
  try {
    const plan = planRebuild(db, change);
    if (expected && expected.join('\n') !== plan.statements.join('\n')) {
      throw new Error('The table has changed since this SQL was shown. Review it again.');
    }
    const before = state(db, plan.name);
    const [create, copy, ...rest] = plan.body;
    db.prepare(create).run();
    db.prepare(copy).run();
    const [{ n }] = db.prepare(`SELECT COUNT(*) AS n FROM (SELECT ${plan.list} FROM ${quote(plan.name)} EXCEPT SELECT ${plan.list} FROM ${quote(plan.temp)})`).all();
    if (n) throw new Error(`Nothing was changed: ${n} row(s) would not be copied exactly.`);
    for (const sql of rest) db.prepare(sql).run();
    check(db, plan, change, before);
    db.exec('COMMIT');
    return plan.statements;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* SQLite had already rolled it back */ }
    throw err;
  } finally {
    db.exec('PRAGMA legacy_alter_table = OFF');
    db.exec('PRAGMA foreign_keys = ON');
  }
}
