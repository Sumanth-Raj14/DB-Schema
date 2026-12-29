/**
 * CREATE TABLE and its neighbours, on the tree of the first database: column
 * types, defaults and keys the others do not have, and the schema every table
 * is in when nobody says so.
 */
import { call, isText, kind, name, num, one, parse, rewrite, str, value } from './translateTree.js';

const HOME = { postgresql: 'public', tsql: 'dbo', duckdb: 'main', sqlite: 'main' };
/** dbo.machines is machines: naming the schema everything is in anyway only gets in the way elsewhere. */
export const withoutHome = (ast, { from, to, say, label }) => JSON.parse(JSON.stringify(ast), (key, n) => {
  if (!HOME[from] || !n?.name?.name || n.schema?.name?.toLowerCase() !== HOME[from]) return n;
  if (n.catalog && to !== 'mysql') say(`${n.catalog.name}.${n.schema.name}.${n.name.name}: the name of the database was left out, ${label(to)} is connected to one.`);
  return { ...n, schema: to === 'mysql' ? n.catalog ?? null : null, catalog: null };
});

const type = (text, dialect = 'postgresql') => one(`CAST(1 AS ${text})`, dialect).cast.to;
const custom = (text) => ({ data_type: 'custom', name: text });
const bare = (x) => (x?.paren ? bare(x.paren.this) : x);

/** Types only one of them has: what the others call it. */
const TYPES = {
  tsql: {
    MONEY: () => type('DECIMAL(19, 4)'), SMALLMONEY: () => type('DECIMAL(10, 4)'), NTEXT: () => type('TEXT'), XML: () => type('TEXT'), HIERARCHYID: () => type('VARCHAR(255)'), SQL_VARIANT: () => type('TEXT'),
    UNIQUEIDENTIFIER: (to) => (to === 'mysql' ? type('CHAR(36)') : to === 'sqlite' ? type('TEXT') : to === 'oracle' ? custom('RAW(16)') : type('UUID')),
    SMALLDATETIME: () => custom('DATETIME'), IMAGE: () => type('BYTEA'), ROWVERSION: () => type('BYTEA'), TIMESTAMP: () => type('BYTEA'),
  },
  postgresql: { MONEY: () => type('DECIMAL(19, 2)'), CITEXT: () => type('TEXT'), INET: () => type('VARCHAR(43)'), CIDR: () => type('VARCHAR(43)'), MACADDR: () => type('VARCHAR(17)'), TSVECTOR: () => type('TEXT'), XML: () => type('TEXT') },
  mysql: { YEAR: () => type('SMALLINT') },
  sqlite: {}, duckdb: { INT128: () => type('DECIMAL(38, 0)'), UINT128: () => type('DECIMAL(38, 0)'), UINT64: () => type('DECIMAL(20, 0)'), UINT32: () => type('BIGINT'), UINT16: () => type('INT'), UINT8: () => type('SMALLINT'), HUGEINT: () => type('DECIMAL(38, 0)'), UBIGINT: () => type('DECIMAL(20, 0)'), UINTEGER: () => type('BIGINT'), USMALLINT: () => type('INT'), UTINYINT: () => type('SMALLINT') }, oracle: { CLOB: () => type('TEXT'), NCLOB: () => type('TEXT'), BLOB: () => type('BYTEA') },
};
const WIDER = { tiny_int: 'SMALLINT', small_int: 'INT', int: 'BIGINT', integer: 'BIGINT', big_int: 'DECIMAL(20, 0)' };

/** The types and defaults of one column. */
function column(c, ctx) {
  const { from, to, say, label } = ctx; let data = c.data_type ?? {}; const named = String(data.name ?? '').toUpperCase(), word = named.replace(/\s*(\(| COLLATE ).*/, '');
  let out = { ...c };
  // The order text is sorted in has a name of its own in every database.
  const sorted = /\s+COLLATE\s+(\S+)$/i.exec(named)?.[1] ?? c.constraints?.find((x) => x.Collate)?.Collate.name;
  if (sorted) {
    const plain = String(data.name ?? '').replace(/\s+COLLATE\s+\S+$/i, '');
    if (data.data_type === 'custom') { data = one(`CAST(1 AS ${plain})`, from).cast.to; out.data_type = data; }
    out.constraints = (c.constraints ?? []).filter((x) => !x.Collate); out.constraint_order = (c.constraint_order ?? []).filter((x) => x !== 'Collate');
    if (/NOCASE|_CI/i.test(sorted) && !['mysql', 'tsql'].includes(to)) say(`${c.name.name} was compared without regard to upper and lower case (${sorted}). In ${label(to)} it is not.`);
  }
  if (out.constraints?.some((x) => x.Comment) || c.comment) {
    say.hint(`The comment on ${c.name.name} was left out.`);
    out = { ...out, comment: null, constraints: out.constraints.filter((x) => !x.Comment), constraint_order: out.constraint_order.filter((x) => x !== 'Comment') };
  }
  if (c.character_set) out.character_set = null;
  const worked = out.constraints?.find((x) => x.ComputedColumn)?.ComputedColumn;
  if (worked) {
    // DuckDB works it out when it is read, PostgreSQL before 18 when it is written.
    const stored = to === 'duckdb' ? false : to === 'postgresql' ? true : worked.persisted;
    out.constraints = out.constraints.map((x) => (x.ComputedColumn ? { ComputedColumn: { ...worked, persisted: stored, persistence_kind: stored ? 'STORED' : 'VIRTUAL' } } : x));
    if (!data.data_type || (data.data_type === 'custom' && !data.name)) { say(`${c.name.name} has no type of its own in ${label(from)}. DECIMAL(19, 4) was taken; change it if it is something else.`); out.data_type = type('DECIMAL(19, 4)'); return out; }
  }
  if (out.constraints?.some((x) => x.References?.has_foreign_key_keywords)) out.constraints = out.constraints.map((x) => (x.References ? { References: { ...x.References, has_foreign_key_keywords: false } } : x));
  if (c.on_update) { say(`${c.name.name} sets itself at every change (ON UPDATE). ${label(to)} needs a trigger for that.`); out.on_update = null; out.constraint_order = out.constraint_order.filter((x) => x !== 'OnUpdate'); }
  // TINYINT goes to 255 in SQL Server and to 127 in the others.
  if ((from === 'tsql') !== (to === 'tsql') && data.data_type === 'tiny_int' && !(from === 'mysql' && data.length === 1)) out.data_type = type('SMALLINT');
  const same = TYPES[from]?.[data.data_type === 'custom' ? word : String(data.data_type ?? '').replaceAll('_', '').toUpperCase()];
  if (same && !(from === 'tsql' && data.data_type === 'timestamp' && !word)) out.data_type = same(to);
  if (data.data_type === 'custom' && /^(VARBINARY|BINARY)/.test(word)) out.data_type = type('BYTEA');
  if (c.unsigned) {
    out.unsigned = false;
    if (!c.auto_increment && !['sqlite', 'mysql'].includes(to) && WIDER[data.data_type]) out.data_type = type(WIDER[data.data_type]);
  }
  if (/^TINYINT$|^tiny_?int$/i.test(data.data_type) && data.length === 1 && from === 'mysql') out.data_type = { data_type: 'boolean' };
  if (/^(enum|set)$/i.test(data.data_type) && to !== 'mysql') {
    const values = data.values ?? [];
    if (/^set$/i.test(data.data_type)) out.data_type = type('VARCHAR(255)');
    else if (values.length) {
      out.data_type = type(`VARCHAR(${Math.max(...values.map((v) => v.length), 1)})`);
      const test = one(`a IN (${values.map((v) => `'${v.replaceAll("'", "''")}'`).join(', ')})`, 'postgresql').in;
      out.constraints = [...(c.constraints ?? []), { Check: { in: { ...test, this: { column: { ...test.this.column, name: c.name } } } } }];
      out.constraint_order = [...(c.constraint_order ?? []), 'Check'];
    }
  }
  if (data.data_type === 'array' && !['postgresql', 'duckdb'].includes(to)) { say(`${c.name.name} is a list, which ${label(to)} does not have as a type. It became JSON text.`); out.data_type = to === 'mysql' ? { data_type: 'json' } : type('TEXT'); }
  const yes = out.data_type.data_type === 'boolean' || /^bit$/i.test(out.data_type.data_type) || word === 'BIT';
  if (yes && from === 'tsql') out.data_type = { data_type: 'boolean' };
  if (c.default) {
    let d = bare(c.default);
    // '{}'::jsonb, 'new'::text
    if (d.cast && isText(d.cast.this) && from === 'postgresql' && to !== 'postgresql' && to !== 'duckdb') d = d.cast.this;
    if (yes && [0, 1].includes(value(d)) && ['postgresql', 'duckdb'].includes(to)) d = one(value(d) ? 'TRUE' : 'FALSE', 'postgresql');
    if (yes && d.boolean && ['tsql', 'sqlite', 'mysql'].includes(to)) d = num(d.boolean.value ? 1 : 0);
    if (isText(d) && /^(custom )?(date|timestamp|smalldatetime)/i.test(`${out.data_type.data_type} ${out.data_type.name ?? ''}`)) d = str(value(d).replace(/^(\d{4})(\d\d)(\d\d)(?= |$)/, '$1-$2-$3'));
    if (isText(d) && /int|decimal|float|double/.test(out.data_type.data_type) && value(d).trim() && Number.isFinite(Number(value(d)))) d = num(Number(value(d)));
    const fn = name(d) ?? kind(d).toUpperCase();
    if (/^(NEWID|NEWSEQUENTIALID|GEN_RANDOM_UUID|UUID_GENERATE_V4|UUID|RANDOM_UUID)$/.test(fn)) d = { postgresql: () => call('GEN_RANDOM_UUID'), duckdb: () => call('UUID'), tsql: () => call('NEWID'), mysql: () => ({ paren: { this: call('UUID'), trailing_comments: [] } }), sqlite: () => ({ paren: { this: one('LOWER(HEX(RANDOMBLOB(16)))', 'sqlite'), trailing_comments: [] } }) }[to]?.() ?? d;
    if (/^(GETDATE|SYSDATETIME|NOW|SYSUTCDATETIME|GETUTCDATE|LOCALTIMESTAMP|CURRENT_TIMESTAMP|SYSDATE|SYSTIMESTAMP)$/.test(fn)) d = one('CURRENT_TIMESTAMP', 'postgresql');
    out.default = d;
  }
  return out;
}

/** One CREATE TABLE as the statements it takes. */
function table(b, ctx) {
  const { from, to, say, label } = ctx, after = [];
  const columns = b.columns.map((c) => column(c, ctx));
  const constraints = (b.constraints ?? []).flatMap((c) => {
    if (c.Index) {
      const plain = c.Index.columns ?? [];
      if (/UNIQUE/i.test(c.Index.kind ?? '')) return [{ Unique: { ...parse('CREATE TABLE t (a INT, CONSTRAINT u UNIQUE (a))', 'postgresql')[0].create_table.constraints[0].Unique, name: c.Index.name, columns: plain } }];
      if (/FULLTEXT|SPATIAL/i.test(c.Index.kind ?? '')) { say(`The ${c.Index.kind.toLowerCase()} index was left out: ${label(to)} makes those in a way of its own.`); return []; }
      const index = parse('CREATE INDEX i ON t (a)', 'postgresql')[0].create_index, first = index.columns[0];
      after.push({ create_index: { ...index, name: c.Index.name ?? { ...b.name.name, name: `idx_${b.name.name.name}_${plain.map((x) => x.name).join('_')}` }, table: b.name, columns: plain.map((x) => ({ ...first, column: x })) } });
      return [];
    }
    const at = kind(c), own = c[at];
    return own?.modifiers && at !== 'ForeignKey' ? [{ [at]: { ...own, key_parts: [], modifiers: Object.fromEntries(Object.entries(own.modifiers).map(([k, v]) => [k, Array.isArray(v) ? [] : typeof v === 'boolean' ? false : null])) } }] : [c];
  });
  return [{ create_table: { ...b, columns, constraints, on_property: null, ...(from === 'mysql' ? { mysql_table_options: [] } : {}) } }, ...after];
}

/** All statements, one CREATE TABLE sometimes becoming several. */
export const tables = (ast, ctx) => (ctx.from === ctx.to ? ast : ast.flatMap((s) => {
  // … AS new ON DUPLICATE KEY UPDATE a = new.a is the newer way to write VALUES(a).
  if (s.insert?.source_alias) {
    const { source_alias: as, ...rest } = s.insert;
    return [{ insert: rewrite(rest, (k, c) => (k === 'column' && c.table?.name.toLowerCase() === as.name.toLowerCase() ? call('VALUES', { column: { ...c, table: null } }) : undefined)) }];
  }
  // SET (a, b) = (SELECT x, y …): one subquery per column.
  if (s.update?.assignments?.some((x) => x.left.tuple && x.right.subquery?.this.select)) {
    return [{ update: { ...s.update, assignments: s.update.assignments.flatMap((x) => (x.left.tuple && x.right.subquery?.this.select ? x.left.tuple.expressions.map((left, i) => ({ ...x, left, right: { subquery: { ...x.right.subquery, this: { select: { ...x.right.subquery.this.select, expressions: [x.right.subquery.this.select.expressions[i]] } } } } })) : [x])) } }];
  }
  if (s.create_table?.columns?.length) return table(s.create_table, ctx);
  if (!s.insert?.by_name) return [s];
  const names = s.insert.query?.select?.expressions.map((e) => e.alias?.alias ?? e.column?.name);
  if (!names?.every(Boolean)) { ctx.say('INSERT … BY NAME needs a name for every column. Write the list of columns out.'); return [s]; }
  return [{ insert: { ...s.insert, by_name: false, columns: names } }];
}));
