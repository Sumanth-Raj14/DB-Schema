/**
 * Turns a query written for one database into the same query for another.
 *
 * polyglot does the syntax: quoting, LIMIT and TOP, types, joins. What it leaves
 * alone is most of what people write, though: date arithmetic, date formats, and
 * functions whose name exists on both sides and means something else. So:
 *
 *   1. SOURCE   what the first database says becomes XQ_ calls, one spelling
 *               for one meaning (XQ_ADD, XQ_DIFF, XQ_FMT …)
 *   2. polyglot translates the rest
 *   3. TARGET   the second database's words for each XQ_ call
 *
 * One table per database, not one per pair. What still has no equivalent is
 * reported in `notes`, never passed off as done. scripts/verify-translate.mjs
 * runs the results on real databases and compares the rows.
 */
import { transpile } from '@polyglot-sql/sdk';
import { FUNCTIONS, RESERVED } from './translateFunctions.js';
import { SEEN } from './translateSeen.js';
import { call, CALL, fill, generate, isText, kind, name, num, one, parse, rewrite, shape, str, value, word } from './translateTree.js';
import { conj, givesRows, readable, wholeQueries } from './translateQueries.js';
import { tables, withoutHome } from './translateTables.js';
import { LISTS, OBJECTS, WORDS, wordRules } from './translateWords.js';

const GUARD = { complexityGuard: { maxInputBytes: 200_000 } };
/** '\\%' and '\\_' keep their backslash in MySQL; the parser drops it. */
const keepEscapes = (sql) => sql.replace(/'(?:[^'\\]|\\[^]|'')*'|"(?:[^"\\]|\\[^]|"")*"|`[^`]*`|--[^\n]*|#[^\n]*|\/\*[^]*?\*\//g, (t) => (/^['"]/.test(t) ? t.replace(/\\([^])/g, (m, c) => (c === '_' || c === '%' ? `\\\\${c}` : m)) : t));

/* ── date formats ────────────────────────────────────────────────────────── */

//  meaning   MySQL  strftime  to_char    .NET     Java      width
const PARTS = [
  ['YYYY', '%Y', '%Y', 'YYYY', 'yyyy', 'yyyy', 4], ['YY', '%y', '%y', 'YY', 'yy', 'yy', 2],
  ['MONTH', '%M', '%B', 'FMMonth', 'MMMM', 'MMMM'], ['MON', '%b', '%b', 'Mon', 'MMM', 'MMM', 3],
  ['MM', '%m', '%m', 'MM', 'MM', 'MM', 2], ['M', '%c', '%-m', 'FMMM', 'M', 'M'],
  ['DDD', '%j', '%j', 'DDD', null, 'DDD', 3], ['DD', '%d', '%d', 'DD', 'dd', 'dd', 2], ['D', '%e', '%-d', 'FMDD', 'd', 'd'],
  ['DAY', '%W', '%A', 'FMDay', 'dddd', 'EEEE'], ['DY', '%a', '%a', 'Dy', 'ddd', 'E', 3],
  ['HH24', '%H', '%H', 'HH24', 'HH', 'HH', 2], ['HH12', '%h', '%I', 'HH12', 'hh', 'hh', 2],
  ['MI', '%i', '%M', 'MI', 'mm', 'mm', 2], ['SS', '%s', '%S', 'SS', 'ss', 'ss', 2],
  ['US', '%f', '%f', 'US', 'ffffff', 'SSSSSS', 6], ['Q', null, null, 'Q', null, null], ['IYYY', '%x', '%G', 'IYYY', null, null, 4], ['IW', '%v', '%V', 'IW', null, null, 2], ['WMON', null, '%W', null, null, null, 2], ['WSUN', '%U', '%U', null, null, null, 2], ['MS', null, '%g', 'MS', 'fff', 'SSS', 3], ['AM', '%p', '%p', 'AM', 'tt', 'a', 2],
];
const STYLE = { mysql: 1, trino: 1, clickhouse: 1, sqlite: 2, duckdb: 2, bigquery: 2, postgresql: 3, redshift: 3, oracle: 3, snowflake: 3, tsql: 4, databricks: 5 };
/** What SQLite's strftime does not know. */
const NOT_SQLITE = new Set(['Q', 'YY', 'MONTH', 'MON', 'M', 'D', 'DAY', 'DY', 'US', 'MS']);
const ALSO = { mysql: { '%T': '%H:%i:%s', '%S': '%s', '%I': '%h' }, sqlite: { '%F': '%Y-%m-%d', '%T': '%H:%M:%S', '%R': '%H:%M' }, duckdb: { '%F': '%Y-%m-%d', '%T': '%H:%M:%S' } };

/** A format as a list of meanings and { text } between them, or null. */
function readFormat(text, db) {
  const col = STYLE[db];
  if (!col || typeof text !== 'string') return null;
  for (const [k, v] of Object.entries(ALSO[db] ?? {})) text = text.replaceAll(k, v);
  const out = [];
  const token = col < 3 ? /%%|%-?./y
    : col === 3 ? /FMMonth|FMDay|FMDD|FMMM|Month|IYYY|YYYY|IW|HH24|HH12|FF3|FF6|DDD|Day|Mon|HH|YY|MM|DD|Dy|MI|SS|US|MS|AM|PM|Q|"[^"]*"/iy
      : /(?<c>[A-Za-z])\k<c>*|'[^']*'|\\./y;
  for (let i = 0; i < text.length;) {
    token.lastIndex = i;
    const t = token.exec(text)?.[0];
    if (!t) { if (/[A-Za-z]/.test(text[i]) && col >= 3) return null; out.push({ text: text[i] }); i++; continue; }
    i += t.length;
    if (t === '%%') { out.push({ text: '%' }); continue; }
    if (/^["'\\]/.test(t)) { out.push({ text: t[0] === '\\' ? t[1] : t.slice(1, -1) }); continue; }
    let want = t;
    if (col === 3) {
      if (/^(month|mon|day|dy|fmmonth|fmday)$/i.test(t)) want = { month: 'FMMonth', day: 'FMDay' }[t.toLowerCase()] ?? t;
      else want = { HH: 'HH12', PM: 'AM', FF3: 'MS', FF6: 'US' }[t.toUpperCase()] ?? t.toUpperCase();
    }
    if (db === 'sqlite' && t === '%f') { out.push('SS', { text: '.' }, 'MS'); continue; }
    const part = PARTS.find((p) => p[col] === want);
    if (!part) return null;
    out.push(part[0]);
  }
  return out;
}
function writeFormat(parts, db) {
  const col = STYLE[db];
  let out = '';
  for (const p of parts) {
    if (p.text !== undefined) {
      out += col < 3 ? p.text.replaceAll('%', '%%') : !/[A-Za-z"'\\]/.test(p.text) ? p.text : col === 3 ? `"${p.text}"` : col === 4 ? p.text.replace(/./g, '\\$&') : `'${p.text}'`;
      continue;
    }
    let t = PARTS.find((x) => x[0] === p)[col];
    if (!t || (db === 'sqlite' && NOT_SQLITE.has(p)) || (db === 'postgresql' && /^W(MON|SUN)$/.test(p))) return null;
    if (db === 'oracle') t = { MS: 'FF3', US: 'FF6', FMMonth: 'FMMonthFM', FMDay: 'FMDayFM', FMDD: 'FMDDFM', FMMM: 'FMMMFM' }[t] ?? t;
    if (db === 'snowflake') t = { MS: 'FF3', US: 'FF6', FMMonth: 'MMMM', FMDay: null, FMDD: null, FMMM: null }[t] === undefined ? t : { MS: 'FF3', US: 'FF6', FMMonth: 'MMMM' }[t];
    if (!t) return null;
    out += t;
  }
  return col === 4 && out.length === 1 ? `%${out}` : out;
}
/** Formats travel as {YYYY}-{MM}; text in them keeps its place. */
const pack = (parts) => parts.map((p) => (p.text === undefined ? `{${p}}` : p.text)).join('');
const unpack = (s) => [...s.matchAll(/\{([A-Z0-9]+)\}|([^{]+)/g)].map((m) => (m[1] ? m[1] : { text: m[2] }));
const has = (parts, ...any) => parts.some((p) => any.includes(p));

/* ── what each database says ─────────────────────────────────────────────── */

const UNIT = {};
for (const [u, words] of Object.entries({
  YEAR: 'YY YYYY YEARS Y', QUARTER: 'QQ Q QUARTERS', MONTH: 'MM M MON MONS MONTHS', WEEK: 'WK WW WEEKS W ISO_WEEK WEEKISO ISOWK ISOWW', DAY: 'DD D DAYS',
  HOUR: 'HH HOURS H', MINUTE: 'MI N MIN MINS MINUTES', SECOND: 'SS S SEC SECS SECONDS', DOW: 'WEEKDAY DW DAYOFWEEK DAY_OF_WEEK', DOY: 'DAYOFYEAR DY DAY_OF_YEAR', EPOCH: 'EPOCH_SECOND',
})) for (const w of [u, ...words.split(' ')]) UNIT[w] = u;
const unit = (n) => UNIT[typeof n === 'string' ? n.toUpperCase() : word(n)];
const SECONDS = { DAY: 86400, HOUR: 3600, MINUTE: 60, SECOND: 1 };

const DATES = new Set(['CURRENT_DATE', 'CURDATE', 'TO_DATE', 'MAKE_DATE', 'DATEFROMPARTS', 'XQ_DATE', 'XQ_LAST_DAY', 'XQ_MKDATE']);
const TIMES = new Set(['NOW', 'SYSDATE', 'GETDATE', 'SYSDATETIME', 'SYSTIMESTAMP', 'CURRENT_TIMESTAMP', 'LOCALTIMESTAMP', 'TO_TIMESTAMP', 'XQ_ADD', 'XQ_TRUNC', 'XQ_PARSE', 'XQ_FROMEPOCH', 'XQ_MKTIME', 'XQ_BUCKET', 'DATE_BIN', 'TIME_BUCKET', 'DATE_BUCKET']);
const WHOLE = new Set(['GROUPING', 'LENGTH', 'CHAR_LENGTH', 'LEN', 'ROW_NUMBER', 'RANK', 'XQ_PART', 'XQ_DIFF', 'XQ_ELAPSED', 'XQ_POS', 'XQ_INT', 'XQ_IDIV', 'XQ_ASCII', 'XQ_REGPOS', 'XQ_JSONLEN', 'XQ_OCTETS']);
/** Column name → type, for the query being translated; empty when the tables are not known. */
let columns = new Map();
/** The names that are columns of a table, not names given in the query. */
let real = new Set();
const family = (type) => { const t = String(type).toLowerCase(); return /^date\b/.test(t) && !/time/.test(t) ? 'date' : /timestamp|datetime/.test(t) ? 'timestamp' : /bool|^bit(\(1\))?$|^tinyint\(1\)/.test(t) ? 'bool' : /^tag$|char|text|clob|string|uuid|enum/.test(t) ? 'text' : /int(eger)?\d*\b|serial/.test(t) && !/interval|point/.test(t) ? 'int' : /numeric|decimal|real|double|float|money|number/.test(t) ? 'number' : undefined; };
/** What the names given in a query stand for: SELECT COUNT(*) AS n makes n a whole number. */
function learn(ast) {
  const found = new Map();
  const add = (as, type) => { const at = as?.toLowerCase(); if (at && type && !real.has(at)) found.set(at, found.has(at) && found.get(at) !== type ? undefined : type); };
  const first = (q) => (q?.union ? first(q.union.left) : q?.select);
  rewrite(ast, (k, b) => {
    if (k === 'alias') add(b.alias?.name, typeOf(b.this));
    if (k === 'subquery') b.column_aliases?.forEach((c, i) => add(c.name, typeOf(first(b.this)?.expressions[i])));
    if (k === 'select' || k === 'insert') for (const c of b.with?.ctes ?? []) c.columns?.forEach((x, i) => add(x.name, typeOf(first(c.this)?.expressions[i])));
  });
  for (const [at, type] of found) columns.set(at, type);
}
/** PostgreSQL's ('…'::json)->'a' is taken for a lambda; a second cast makes it plain. */
function read(sql, dialect) {
  try { return parse(sql, dialect); } catch (e) { if (!/lambda parameter/.test(e?.message)) throw e; return parse(sql.replace(/\)(\s*->>?)/g, ')::jsonb$1'), dialect); }
}
/** `columns` as { name: type }: a name that means two things in two tables says nothing. */
function known(list) {
  const out = new Map();
  for (const [col, type] of Array.isArray(list) ? list : Object.entries(list ?? {})) { const at = String(col).toLowerCase(), f = family(type); out.set(at, out.has(at) && out.get(at) !== f ? undefined : f); }
  return out;
}
const YES_NO = new Set(['eq', 'neq', 'gt', 'lt', 'gte', 'lte', 'like', 'i_like', 'in', 'between', 'is_null', 'not', 'and', 'or', 'regexp_like', 'exists']);

/** As much of an expression's type as can be seen. */
function typeOf(n) {
  const k = kind(n);
  if (k === 'column') return columns.get(n.column.name.name.toLowerCase());
  if (YES_NO.has(k) || k === 'boolean') return 'bool';
  if (k === 'logical_and' || k === 'logical_or' || k === 'null_safe_eq' || k === 'null_safe_neq' || k === 'is_true' || k === 'is_false') return 'bool';
  if (k === 'subquery') return n.subquery.this?.select?.expressions.length === 1 ? typeOf(n.subquery.this.select.expressions[0]) : undefined;
  if (k === 'case') return typeOf(n.case.whens[0]?.[1]) ?? typeOf(n.case.else_);
  if (k === 'grouping') return 'int';
  if ((k === 'sum' || k === 'min' || k === 'max') && n[k].this) return typeOf(n[k].this);
  if (k === 'coalesce') return typeOf(n.coalesce.expressions[0]);
  if (k === 'avg') return 'number';
  if (k === 'paren' || k === 'alias' || k === 'neg') return typeOf(n[k].this);
  if (name(n) === 'XQ_LIT') return value(n.function.args[1]).toLowerCase();
  if (k === 'literal') return { string: 'text', number: /[.e]/i.test(n.literal.value) ? 'number' : 'int' }[n.literal.literal_type] ?? n.literal.literal_type;
  if (k === 'cast' || k === 'try_cast') {
    // A DATE of Oracle has a time in it.
    const t = n[k].to, own = t.oracle_type?.oracle_data_type; const s = own ? ` ${own === 'date' ? 'timestamp' : own}` : `${t.data_type} ${t.name ?? ''}`.toLowerCase();
    return /^date /.test(s) ? 'date' : /timestamp|datetime/.test(s) ? 'timestamp' : /char|text|string/.test(s) ? 'text' : /int|signed/.test(s) ? 'int' : /decimal|numeric|float|double|real/.test(s) ? 'number' : undefined;
  }
  if (['count', 'length', 'row_number', 'rank', 'dense_rank', 'str_position', 'year', 'month', 'day', 'hour', 'minute', 'second'].includes(k)) return 'int';
  if (['upper', 'lower', 'trim', 'substring', 'replace', 'concat', 'string_agg', 'group_concat', 'list_agg', 'l_trim', 'r_trim'].includes(k)) return 'text';
  if (['add', 'sub', 'mul'].includes(k)) { const a = typeOf(n[k].left), b = typeOf(n[k].right); return a === 'int' && b === 'int' ? 'int' : [a, b].includes('number') ? 'number' : undefined; }
  if (k === 'current_date') return 'date';
  if (k === 'current_timestamp') return 'timestamp';
  const f = name(n);
  if (/^XQ_(COALESCE|ARGMAX|MODE|ANYVAL)$/.test(f) || (f === 'XQ_PCTL' && value(n.function.args[2]) === 'DISC')) return typeOf(n.function.args[0]);
  if (f === 'XQ_NONE') return 'none';
  if (/^XQ_(REGEX|ILIKE|ISNUM)$/.test(f)) return 'bool';
  if (/^XQ_(SECS|PCTL|SD|VAR|CORR)$/.test(f)) return 'number';
  return DATES.has(f) ? 'date' : TIMES.has(f) ? 'timestamp' : WHOLE.has(f) ? 'int' : /^(CONCAT|LEFT|RIGHT|SUBSTR|SUBSTRING|UPPER|LOWER|REPLACE|TRIM|TO_CHAR|FORMAT|DATE_FORMAT|XQ_FMT|XQ_CATS?|LPAD|RPAD|CONCAT_WS|XQ_JOIN|XQ_SPLIT|XQ_NUM|XQ_REGEXTRACT|XQ_STUFF|XQ_TRANS|XQ_INITCAP|XQ_CHR|XQ_REPEAT|XQ_TRIMC|XQ_HEXT|XQ_HEXN|XQ_CS|XQ_TEXT)$/.test(f) ? 'text' : undefined;
}
const isDay = (n) => ['date', 'timestamp'].includes(typeOf(n));

/** `7 days`, `1 mon 2 hours`, INTERVAL 1 DAY … as [[amount, unit]], or null. */
function interval(n) {
  if (n?.paren) return interval(n.paren.this);
  if (n?.mul) {
    const [iv, by] = interval(n.mul.left) ? [n.mul.left, n.mul.right] : [n.mul.right, n.mul.left];
    return interval(iv)?.map(([v, u]) => [value(v) === 1 ? by : typeof value(by) === 'number' ? num(value(v) * value(by)) : times(by, value(v)), u]) ?? null;
  }
  if (n?.cast?.to?.data_type === 'interval') {
    const x = n.cast.this.paren?.this ?? n.cast.this, tail = x.concat && isText(x.concat.right) && unit(value(x.concat.right).trim());
    return isText(x) ? interval({ interval: { this: x } }) : tail ? [[x.concat.left, tail]] : null;
  }
  if (/^MAKE_INTERVAL$/.test(name(n))) {
    const parts = n.function.args.map((x, i) => (x.named_argument ? [x.named_argument.value, unit(x.named_argument.name.name)] : [x, ['YEAR', 'MONTH', 'WEEK', 'DAY', 'HOUR', 'MINUTE', 'SECOND'][i]])).filter(([v]) => value(v) !== 0);
    return parts.length && parts.every(([, u]) => u) ? parts : null;
  }
  const iv = n?.interval;
  if (!iv) return null;
  const text = iv.this && isText(iv.this) ? iv.this.literal.value.trim() : null;
  const u = iv.unit && unit(iv.unit.unit ?? '');
  if (iv.unit) return u ? [[text !== null && Number.isFinite(Number(text)) ? num(Number(text)) : iv.this, u]] : null;
  if (!text) return null;
  const found = [...text.matchAll(/([+-]?\d+)\s*([a-z]+)\s*/gi)];
  return found.map((m) => m[0]).join('') === text && found.every((m) => unit(m[2])) ? found.map((m) => [num(Number(m[1])), unit(m[2])]) : null;
}
const minus = (n) => (typeof value(n) === 'number' ? num(-value(n)) : fill('-$1', 'postgresql', [n]));
const times = (n, by) => (typeof value(n) === 'number' ? num(value(n) * by) : fill(`$1 * ${by}`, 'postgresql', [n]));

/** The rules of one translation. `X` is an XQ_ call, or nothing when the target has no words for it. */
function sourceRules(from, to, say) {
  const words = TARGET[to];
  const X = (op, ...args) => {
    const made = call(`XQ_${op}`, ...args), given = made.function.args;
    if (typeof words?.[op] === 'function' && words[op](given.map(value), given.length, given.map(typeOf))) return made;
    if (TARGET[to]) say(`${label(to)} has no direct equivalent here (${op.toLowerCase().replaceAll('_', ' ')}). Check this part.`);
    return undefined;
  };
  const lit = (text, type) => (TARGET[to] ? call('XQ_LIT', text, type) : { literal: { literal_type: type.toLowerCase(), value: text } });
  /** A quoted date used as a date: other databases want to be told. */
  const when = (n) => {
    // In SQL Server a number is a date too: days since 1900.
    if (from === 'tsql' && Number.isInteger(value(n)) && !isText(n)) return lit(new Date(Date.UTC(1900, 0, 1 + value(n))).toISOString().slice(0, 10), 'TIMESTAMP');
    const text = isText(n) ? iso(n.literal.value) : '';
    return /^\d{4}-\d\d-\d\d/.test(text) ? lit(text, 'TIMESTAMP') : n;
  };
  /** '20260131' is a date to SQL Server and MySQL. */
  const iso = (text) => (['tsql', 'mysql'].includes(from) ? text.replace(/^(\d{4})(\d\d)(\d\d)(?= |$)/, '$1-$2-$3') : text);
  const isoBeside = (n, other) => {
    if (!isText(n) || iso(n.literal.value) === n.literal.value) return n;
    if (isDay(other)) return str(iso(n.literal.value));
    if (!typeOf(other) && from === 'tsql') say(`'${n.literal.value}' may be a date here. Write it as '${iso(n.literal.value)}' for ${label(to)}.`);
    return n;
  };
  const test = (c) => (['postgresql', 'tsql', 'oracle'].includes(to) && ['int', 'number'].includes(typeOf(c)) ? fill('$1 <> 0', 'postgresql', [c]) : c);
  /** GREATEST(1, NULL) is NULL in some databases and 1 in others. */
  const extreme = (args, n) => {
    if (IGNORES_NULL.has(from) === IGNORES_NULL.has(to)) return undefined;
    const open = args.filter((x) => value(x) === undefined);
    if (!open.length) return undefined;
    if (IGNORES_NULL.has(to)) return cond(`CASE WHEN ${open.map((_, i) => `$${i + 2} IS NOT NULL`).join(' AND ')} THEN $1 END`, n, ...open);
    if (args.length === 2) return coalesce(n, ...args);
    say(`${label(to)} gives NULL for ${name(n)} when one of the values is NULL; ${label(from)} skips it.`);
    return undefined;
  };
  const replaced = (x, p, w, all, how) => {
    if (!TARGET[to]?.REGREP) { if (!KNOWN.includes(to) && !all) say('Only the first match was replaced; here every match is.'); return undefined; }
    if (isText(w)) w = str(to === 'mysql' ? w.literal.value.replace(/\\(\d)/g, '$$$1') : from === 'mysql' ? w.literal.value.replace(/\$(\d)/g, '\\$1') : w.literal.value);
    return X('REGREP', x, p, w, all ? 'all' : 'first', how);
  };
  const date = (x) => (typeOf(x) === 'date' ? x : X('DATE', when(x)));
  const coalesce = (...args) => (TARGET[to] ? call('XQ_COALESCE', ...args) : fill(`COALESCE(${each(args.length, ', ')})`, 'postgresql', args));
  /** Values joined into one string, in an order. */
  const join = (x, sep, order, distinct) => {
    sep ??= str(from === 'oracle' ? '' : ',');
    if (distinct && to === 'sqlite' && value(sep) !== ',') say.hint('SQLite joins distinct values with a comma only; it is replaced here. A value with a comma in it changes too.');
    // These two sort the values to find the distinct ones, and their users count on it.
    if (distinct && !order?.length && ['postgresql', 'mysql'].includes(from)) return X('JOIN', x, sep, x, '', 'DISTINCT ');
    if (!order?.length) return distinct ? X('JOIN', x, sep, call('XQ_NONE'), '', 'DISTINCT ') : X('JOIN', x, sep);
    if (order.length > 1) say('Only the first of the columns that order the joined text was kept.');
    return X('JOIN', x, sep, order[0].this, order[0].desc ? ' DESC' : '', ...(distinct ? ['DISTINCT '] : []));
  };
  /** Text is compared without regard to case in MySQL and SQL Server, and by LIKE in SQLite. */
  const anyCase = (d, what) => d === 'mysql' || d === 'tsql' || (d === 'sqlite' && what === 'LIKE');
  const caseMatters = (x, list) => {
    if (anyCase(from) === anyCase(to) || isText(x) || isDay(x) || !list.some((y) => isText(y) && /[a-z]/i.test(value(y)))) return;
    const [loose, strict] = anyCase(from) ? [from, to] : [to, from];
    say.hint(`${label(loose)} ignores upper and lower case when it compares text; ${label(strict)} does not. Where the case differs in the data, compare LOWER(…) on both sides.`);
  };
  const truth = (c) => fill('CASE WHEN $1 THEN 1 WHEN NOT $1 THEN 0 END', 'postgresql', [c]);
  const add = (x, n, u) => {
    if (!u || !n) return undefined;
    if (u === 'QUARTER') [n, u] = [times(n, 3), 'MONTH'];
    if (u === 'WEEK') [n, u] = [times(n, 7), 'DAY'];
    if (from === 'sqlite' && (u === 'MONTH' || u === 'YEAR')) say('SQLite rolls past the end of a short month (31 January + 1 month is 3 March); other databases stop at its last day.');
    const out = X('ADD', when(x), n, u);
    return out && typeOf(x) === 'date' && from !== 'postgresql' && !SECONDS[u] ? X('DATE', out) : out && typeOf(x) === 'date' && u === 'DAY' && from !== 'postgresql' ? X('DATE', out) : out;
  };
  const addAll = (x, list, sign) => (list?.some(([, u]) => u === 'YEAR') && list.some(([, u]) => u === 'MONTH') ? [[num(list.reduce((n, [v, u]) => n + (u === 'YEAR' ? 12 * value(v) : u === 'MONTH' ? value(v) : 0), 0)), 'MONTH'], ...list.filter(([, u]) => !/^(YEAR|MONTH)$/.test(u))] : list)?.reduce((acc, [n, u]) => acc && add(acc, sign < 0 ? minus(n) : n, u), x);
  const diff = (u, a, b) => {
    if (u === 'WEEK') {
      // Weeks begin on Sunday in SQL Server and BigQuery, on Monday elsewhere.
      const [p, q, d] = [part('DOW', a), part('DOW', b), diff('DAY', a, b)], day = ['tsql', 'bigquery', 'redshift'].includes(from) ? '$1' : '(($1 + 6) % 7)';
      return p && q && d && X('IDIV', fill(`$1 + ${day.replace('$1', '$2')} - ${day.replace('$1', '$3')}`, 'postgresql', [d, p, q]), num(7));
    }
    if (u === 'QUARTER') { const [y, p, q] = [diff('YEAR', a, b), part('QUARTER', a), part('QUARTER', b)]; return y && p && q && fill('$1 * 4 + $2 - $3', 'postgresql', [y, q, p]); }
    return u && X('DIFF', u, when(a), when(b));
  };
  const elapsed = (u, a, b) => u && X('ELAPSED', u, when(a), when(b));
  const part = (u, x) => (u === 'EPOCH' && to === 'mysql' && (x?.current_timestamp || /^(CURRENT_TIMESTAMP|NOW)$/.test(name(x))) ? call('UNIX_TIMESTAMP') : u && X('PART', u, when(x)));
  const trunc = (u, x) => (u === 'DAY' && from !== 'postgresql' && from !== 'duckdb' ? date(x) : u && X('TRUNC', u, when(x)));
  const format = (x, f, packed) => {
    const parts = packed ? unpack(packed) : readFormat(value(f), from);
    if (parts && !packed && /\b(Month|Day)\b/.test(value(f)) && STYLE[from] === 3) say(`${label(from)} pads month and day names with spaces; the translation does not.`);
    const ok = (list) => (to === 'sqlite' ? !has(list, 'US', 'MS', 'Q') : writeFormat(list, TARGET[to] ? to : from));
    if (parts && ok(parts)) return X('FMT', when(x), pack(parts));
    const lone = { Q: () => part('QUARTER', x), DDD: () => part('DOY', x), IW: () => part('WEEK', x), IYYY: () => tail.isoYear(x), WMON: () => tail.week(x, 'MON'), WSUN: () => tail.week(x) };
    if (parts && words?.CAT && words.TEXT && parts.every((p) => p.text !== undefined || lone[p] || ok([p]))) {
      const pieces = []; let run = [];
      const flush = () => { if (run.length) pieces.push(run.every((p) => p.text !== undefined) ? str(run.map((p) => p.text).join('')) : X('FMT', when(x), pack(run))); run = []; };
      for (const p of parts) { if (p.text !== undefined || ok([p])) { run.push(p); continue; } flush(); const v = lone[p](), wide = { DDD: 3, IW: 2, WMON: 2, WSUN: 2 }[p]; if (!v) return undefined; pieces.push(wide ? call('LPAD', X('TEXT', v), wide, '0') : X('TEXT', v)); }
      flush();
      return pieces.length > 1 ? X('CAT', ...pieces) : pieces[0];
    }
    say(`The date format ${JSON.stringify(value(f) ?? '…')} has no equivalent in ${label(to)}.`);
    return undefined;
  };
  const read = (x, f) => {
    const parts = readFormat(value(f), from);
    if (!parts) return undefined;
    const timed = has(parts, 'HH24', 'HH12', 'MI', 'SS');
    // The usual spelling needs no format anywhere.
    if (/^\{YYYY\}-\{MM\}-\{DD\}( \{HH24\}:\{MI\}(:\{SS\})?)?$/.test(pack(parts))) {
      if (isText(x)) return lit(x.literal.value, timed ? 'TIMESTAMP' : 'DATE');
      return fill(`CAST($1 AS ${timed ? 'TIMESTAMP' : 'DATE'})`, 'postgresql', [x]);
    }
    const place = {}; let at = 1, fixed = true;
    for (const p of parts) { const w = p.text !== undefined ? p.text.length : { YYYY: 4, MM: 2, DD: 2, HH24: 2, MI: 2, SS: 2 }[p]; if (!w) fixed = false; if (p.text === undefined) place[p] = [at, w]; at += w ?? 0; }
    if (isText(x)) {
      const m = new RegExp(`^${parts.map((p) => (p.text !== undefined ? p.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : { YYYY: '(?<Y>\\d{4})', MM: '(?<M>\\d{1,2})', M: '(?<M>\\d{1,2})', DD: '(?<D>\\d{1,2})', D: '(?<D>\\d{1,2})', HH24: '(?<h>\\d{1,2})', MI: '(?<m>\\d{1,2})', SS: '(?<s>\\d{1,2})' }[p] ?? '(?!)')).join('')}$`).exec(value(x))?.groups;
      if (m?.Y) { const two = (v, d = '01') => (v ?? d).padStart(2, '0'); return lit(`${m.Y}-${two(m.M)}-${two(m.D)}${timed ? ` ${two(m.h, '00')}:${two(m.m, '00')}:${two(m.s, '00')}` : ''}`, timed ? 'TIMESTAMP' : 'DATE'); }
    }
    if (fixed && place.YYYY && (!words?.PARSE || !place.DD || !place.MM)) {
      const cut = (p, d) => (place[p] ? call('SUBSTRING', x, ...place[p]) : str(d));
      const text = X('CAT', cut('YYYY'), str('-'), cut('MM', '01'), str('-'), cut('DD', '01'), ...(timed ? [str(' '), cut('HH24', '00'), str(':'), cut('MI', '00'), str(':'), cut('SS', '00')] : []));
      if (text) return to === 'sqlite' ? text : fill(`CAST($1 AS ${timed ? 'TIMESTAMP' : 'DATE'})`, 'postgresql', [text]);
    }
    return X('PARSE', x, pack(parts), timed ? 'TIMESTAMP' : 'DATE');
  };
  const position = (needle, hay, start) => (start ? undefined : X('POS', needle, hay));
  const cat = (args) => X('CAT', ...args);
  const cats = (args) => X('CATS', ...args);
  const cond = (text, ...args) => fill(text, 'postgresql', args);
  const now = () => call('CURRENT_TIMESTAMP');
  const today = () => X('DATE', { function: { ...CALL, name: 'CURRENT_TIMESTAMP', no_parens: true } });
  const dated = { DATEADD: ([u, n, x]) => x && add(x, n, unit(u)), DATEDIFF: ([u, a, b]) => b && diff(unit(u), a, b) };

  /** SQLite's date('…', '+1 day', 'start of month') */
  const modifiers = (x, mods, dayOnly) => {
    let out = word(x) === 'NOW' ? { function: { ...CALL, name: 'CURRENT_TIMESTAMP', no_parens: true } } : x;
    for (const m of mods) {
      const text = String(value(m) ?? '').trim().toLowerCase();
      const by = /^([+-]?\d+) *(year|month|day|hour|minute|second)s?$/.exec(text);
      const start = /^start of (year|month|day)$/.exec(text);
      // 31 January + 1 month is 3 March to SQLite: the days that do not fit go on into the next month.
      const over = by && dayOnly && /month|year/.test(by[2]) && kind(out) === 'column' && TARGET[to]?.TRUNC && part('DAY', out);
      if (over) out = add(X('ADD', X('TRUNC', 'MONTH', when(out)), num(Number(by[1])), unit(by[2])), fill('$1 - 1', 'postgresql', [over]), 'DAY');
      else if (by) out = add(out, num(Number(by[1])), unit(by[2]));
      else if (start) out = X('TRUNC', unit(start[1]), when(out));
      else if (/^weekday [0-6]$/.test(text)) { const d = part('DOW', out); out = d && add(date(out), fill(`(${Number(text.at(-1)) + 7} - $1) % 7`, 'postgresql', [d]), 'DAY'); }
      else if (/^(utc|localtime|auto)$/.test(text)) say(`The time zone step '${text}' was left out.`);
      else return undefined;
      if (!out) return undefined;
    }
    return out;
  };

  const flagged = ([x, p, w, f]) => replaced(x, p, w, /g/.test(value(f) ?? ''), /i/.test(value(f) ?? '') ? 'i' : 'c');
  const FN = {
    postgresql: {
      REGEXP_REPLACE: flagged,
      TO_CHAR: ([x, f]) => (isText(f) && /[YMDHS]/i.test(f.literal.value) && !/[90]/.test(f.literal.value) ? format(x, f) : undefined),
      TO_DATE: ([x, f]) => f && read(x, f), TO_TIMESTAMP: ([x, f]) => f && read(x, f),
      DATE_PART: ([u, x]) => part(unit(u), x), STRPOS: ([h, n]) => position(n, h), SPLIT_PART: ([s, d, n]) => X('SPLIT', s, d, n),
      CONCAT: cats, DATE: ([x]) => date(x), DATE_TRUNC: ([u, x]) => trunc(unit(u), x),
      DIV: ([a, b]) => X('IDIV', a, b),
    },
    mysql: {
      REGEXP_REPLACE: ([x, p, w, at, nth, f]) => ((value(at) ?? 1) === 1 && [0, 1].includes(value(nth) ?? 0) ? replaced(x, p, w, !value(nth), /c/.test(value(f) ?? '') ? 'c' : 'i') : undefined),
      DATE_FORMAT: ([x, f]) => format(x, f), STR_TO_DATE: ([x, f]) => read(x, f), DATE: ([x]) => date(x),
      DATE_ADD: ([x, n]) => addAll(x, interval(n) ?? [[n, 'DAY']], 1), DATE_SUB: ([x, n]) => addAll(x, interval(n) ?? [[n, 'DAY']], -1),
      TIMESTAMPADD: dated.DATEADD, DATEDIFF: ([a, b]) => diff('DAY', b, a), TIMESTAMPDIFF: ([u, a, b]) => elapsed(unit(u), a, b),
      SUBSTRING_INDEX: ([s, d, n]) => (value(n) === 1 ? X('SPLIT', s, d, n) : undefined), CONCAT: cat, CURDATE: today, UTC_TIMESTAMP: () => X('UTC'),
      DAYNAME: ([x]) => X('FMT', when(x), '{DAY}'), MONTHNAME: ([x]) => X('FMT', when(x), '{MONTH}'),
      WEEKDAY: ([x]) => { const d = part('DOW', x); return d && fill('($1 + 6) % 7', 'postgresql', [d]); },
      ISNULL: ([x]) => cond('$1 IS NULL', x), LCASE: ([x]) => call('LOWER', x), UCASE: ([x]) => call('UPPER', x), UNIX_TIMESTAMP: ([x]) => part('EPOCH', x ?? now()),
    },
    tsql: {
      ...dated, DATEDIFF_BIG: dated.DATEDIFF, ISNULL: ([a, b]) => coalesce(a, b), DATE_PART: ([u, x]) => datePart(unit(u), x, word(u)), DATEPART: ([u, x]) => datePart(unit(u), x, word(u)),
      CHARINDEX: ([n, h, s]) => position(n, h, s), FORMAT: ([x, f]) => (typeOf(x) === 'int' || /[0#]/.test(value(f)) || String(value(f)).length === 1 ? undefined : format(x, f)), CONCAT: cats,
      EOMONTH: ([x, n]) => X('LAST_DAY', n ? add(x, n, 'MONTH') : when(x)), DATENAME: ([u, x]) => ({ DOW: X('FMT', when(x), '{DAY}'), MONTH: X('FMT', when(x), '{MONTH}') })[unit(u)],
      GETUTCDATE: () => X('UTC'), SYSUTCDATETIME: () => X('UTC'),
      GETDATE: () => ({ function: { ...CALL, name: 'CURRENT_TIMESTAMP', no_parens: true } }),
      CONVERT: ([t, x, s]) => {
        const type = t?.data_type;
        if (!type) return undefined;
        if (!/char/.test(type.data_type) || !s) { const made = { cast: { ...one('CAST(1 AS INT)', 'tsql').cast, this: x, to: type } }; return rules('cast', made.cast, made) ?? made; }
        const f = { 126: 'Y-M-DTh:m:s', 127: 'Y-M-DTh:m:s',  20: 'Y-M-D h:m:s', 120: 'Y-M-D h:m:s', 121: 'Y-M-D h:m:s.f', 21: 'Y-M-D h:m:s.f', 23: 'Y-M-D', 101: 'M/D/Y', 102: 'Y.M.D', 103: 'D/M/Y', 104: 'D.M.Y', 105: 'D-M-Y', 108: 'h:m:s', 110: 'M-D-Y', 111: 'Y/M/D', 112: 'YMD' }[value(s)];
        if (!f) { say(`CONVERT style ${value(s)} was not translated.`); return undefined; }
        const map = { Y: 'YYYY', M: 'MM', D: 'DD', h: 'HH24', m: 'MI', s: 'SS', f: 'MS' };
        const parts = [];
        // varchar(7) of a date keeps its first seven characters.
        let room = type.length ?? 30;
        for (const ch of f) { if (!room) break; const p = map[ch] ?? { text: ch }; room -= p.text ? 1 : PARTS.find((q) => q[0] === p)[6]; if (room < 0) return undefined; parts.push(p); }
        return writeFormat(parts, TARGET[to] ? to : from) ? X('FMT', when(x), pack(parts)) : undefined;
      },
    },
    sqlite: {
      DATE: ([x, ...m]) => { const v = modifiers(x ?? str('now'), m, true); return v && date(v); },
      DATETIME: ([x, ...m]) => modifiers(x ?? str('now'), m),
      STRFTIME: ([f, x, ...m]) => { const v = modifiers(x ?? str('now'), m); const u = { '%s': 'EPOCH', '%w': 'DOW' }[value(f)]; return v && (u ? part(u, v) : format(v, f)); },
      TOTAL: ([x]) => coalesce(fill('SUM($1)', 'postgresql', [x]), num(0)), CONCAT: cats, UNIXEPOCH: ([x, ...m]) => part('EPOCH', modifiers(x ?? str('now'), m)),
    },
    duckdb: {
      REGEXP_REPLACE: flagged, STRFTIME: ([x, f]) => (isText(x) ? format(f, x) : format(x, f)), STRPTIME: ([x, f]) => read(x, f), DATE_DIFF: dated.DATEDIFF, DATEDIFF: dated.DATEDIFF,
      DATE_SUB: ([u, a, b]) => b && elapsed(unit(u), a, b), DATESUB: ([u, a, b]) => b && elapsed(unit(u), a, b), DATE_PART: ([u, x]) => part(unit(u), x), DATE_TRUNC: ([u, x]) => trunc(unit(u), x),
      STRPOS: ([h, n]) => position(n, h), SPLIT_PART: ([s, d, n]) => X('SPLIT', s, d, n), CONCAT: cats,
    },
    oracle: {
      REGEXP_REPLACE: ([x, p, w, at, nth, f]) => ((value(at) ?? 1) === 1 && [0, 1].includes(value(nth) ?? 0) ? replaced(x, p, w ?? str(''), !value(nth), /i/.test(value(f) ?? '') ? 'i' : 'c') : undefined), TO_CHAR: ([x, f]) => (isText(f) && /[YMDHS]/i.test(f.literal.value) && !/[90]/.test(f.literal.value) ? format(x, f) : undefined), TO_DATE: ([x, f]) => f && read(x, f), TO_TIMESTAMP: ([x, f]) => f && read(x, f),
      DECODE: ([x, ...rest]) => {
        const pairs = Math.floor(rest.length / 2);
        const whens = Array.from({ length: pairs }, (_, i) => `WHEN ${kind(rest[2 * i]) === 'null' ? '$1 IS NULL' : `$1 = $${2 * i + 2}`} THEN $${2 * i + 3}`).join(' ');
        return cond(`CASE ${whens}${rest.length % 2 ? ` ELSE $${rest.length + 1}` : ''} END`, x, ...rest);
      },
      TRUNC: ([x, f]) => {
        if (x?.months_between) return elapsed('MONTH', x.months_between.expression, x.months_between.this);
        if (!f && x?.div?.left.months_between && Number.isInteger(value(x.div.right))) { const m = elapsed('MONTH', x.div.left.months_between.expression, x.div.left.months_between.this); return m && X('IDIV', m, x.div.right); }
        const u = f && { DD: 'DAY', DDD: 'DAY', J: 'DAY', MM: 'MONTH', MON: 'MONTH', MONTH: 'MONTH', YYYY: 'YEAR', YEAR: 'YEAR', YY: 'YEAR', Q: 'QUARTER', IW: 'WEEK', HH: 'HOUR', HH24: 'HOUR', MI: 'MINUTE' }[word(f)];
        if (u) return trunc(u, x);
        if (!f && isDay(x)) return date(x);
        if (!f && kind(x) === 'column') say(`TRUNC(${x.column.name.name}) was read as rounding a number. If the column is a date, use the date without its time instead.`);
        return undefined;
      },
      FLOOR: ([x]) => (x?.months_between ? elapsed('MONTH', x.months_between.expression, x.months_between.this) : undefined),
      SYSDATE: () => ({ function: { ...CALL, name: 'CURRENT_TIMESTAMP', no_parens: true } }), SYSTIMESTAMP: () => ({ function: { ...CALL, name: 'CURRENT_TIMESTAMP', no_parens: true } }), CONCAT: cats,
    },
  };
  FN.snowflake = { ...FN.postgresql, ...dated, TIMESTAMPDIFF: dated.DATEDIFF, TIMESTAMPADD: dated.DATEADD, CONCAT: cat };
  FN.redshift = { ...FN.postgresql, ...dated, CONCAT: cat, NVL: ([a, b]) => coalesce(a, b) };
  FN.trino = { DATE_FORMAT: FN.mysql.DATE_FORMAT, DATE_PARSE: FN.mysql.STR_TO_DATE, DATE_ADD: dated.DATEADD, DATE_DIFF: ([u, a, b]) => b && elapsed(unit(u), a, b), STRPOS: FN.postgresql.STRPOS, SPLIT_PART: FN.postgresql.SPLIT_PART, DATE: FN.mysql.DATE };
  FN.bigquery = {
    FORMAT_DATETIME: ([f, x]) => format(x, f), FORMAT_TIMESTAMP: ([f, x]) => format(x, f), FORMAT_DATE: ([f, x]) => format(x, f), PARSE_DATE: ([f, x]) => read(x, f), PARSE_DATETIME: ([f, x]) => read(x, f), PARSE_TIMESTAMP: ([f, x]) => read(x, f),
    ...Object.fromEntries(['DATE', 'DATETIME', 'TIMESTAMP'].flatMap((t) => [[`${t}_ADD`, FN.mysql.DATE_ADD], [`${t}_SUB`, FN.mysql.DATE_SUB], [`${t}_TRUNC`, ([x, u]) => trunc(unit(u), x)], [`${t}_DIFF`, ([a, b, u]) => (t === 'TIMESTAMP' ? elapsed : diff)(unit(u), b, a)]])),
    DATE: ([x]) => date(x), STRPOS: FN.postgresql.STRPOS, CONCAT: cat, REGEXP_CONTAINS: ([x, p]) => X('REGEX', x, p, 'c'),
  };
  FN.databricks = {
    DATE_FORMAT: FN.mysql.DATE_FORMAT, DATEADD: dated.DATEADD, DATE_ADD: ([x, n]) => add(x, n, 'DAY'), DATE_SUB: ([x, n]) => add(x, minus(n), 'DAY'), DATEDIFF: ([a, b, c]) => (c ? elapsed(unit(a), b, c) : diff('DAY', b, a)), DATE_DIFF: ([a, b, c]) => (c ? elapsed(unit(a), b, c) : diff('DAY', b, a)),
    TO_DATE: ([x, f]) => (f ? read(x, f) : date(x)), TO_TIMESTAMP: ([x, f]) => f && read(x, f), DATE_TRUNC: ([u, x]) => trunc(unit(u), x), SPLIT_PART: FN.postgresql.SPLIT_PART, CONCAT: cat, UNIX_TIMESTAMP: ([x]) => part('EPOCH', x ?? now()), DATE: ([x]) => date(x),
  };
  FN.clickhouse = {
    FORMATDATETIME: FN.mysql.DATE_FORMAT, DATEDIFF: dated.DATEDIFF, DATE_DIFF: dated.DATEDIFF, AGE: ([u, a, b]) => b && elapsed(unit(u), a, b), TODATE: ([x]) => date(x), TOMONDAY: ([x]) => trunc('WEEK', x), POSITION: ([h, n]) => position(n, h), CONCAT: cat, DATE_TRUNC: ([u, x]) => trunc(unit(u), x),
    ...Object.fromEntries(['Year', 'Quarter', 'Month', 'Day', 'Hour', 'Minute'].map((u) => [`TOSTARTOF${u.toUpperCase()}`, ([x]) => trunc(u.toUpperCase(), x)])), ...Object.fromEntries(['Year', 'Quarter', 'Month', 'Hour', 'Minute', 'Second'].map((u) => [`TO${u.toUpperCase()}`, ([x]) => part(u.toUpperCase(), x)])),
    TODAYOFMONTH: ([x]) => part('DAY', x), TODAYOFWEEK: ([x]) => { const d = part('DOW', x); return d && fill('($1 + 6) % 7 + 1', 'postgresql', [d]); }, TOUNIXTIMESTAMP: ([x]) => part('EPOCH', x), INTDIV: ([a, b]) => X('IDIV', a, b), MATCH: ([x, p]) => X('REGEX', x, p, 'c'), TODATETIME: ([x]) => when(x),
  };
  const fns = FN[from] ?? {};
  const rounds = (d) => !['tsql', 'sqlite', 'databricks', 'clickhouse', 'trino'].includes(d) || d === 'trino';
  // What each calls Sunday: 1 here, 0 in PostgreSQL, 7 where the week starts on Monday.
  function datePart(u, x, said) { if (from === 'tsql' && /^(WEEK|WK|WW)$/.test(said ?? '')) { const w = tail.week(x, 'TSQL'); return w && fill('$1 + 1', 'postgresql', [w]); } const d = part(u, x), as = { tsql: '$1 + 1', mysql: '$1 + 1', bigquery: '$1 + 1', databricks: '$1 + 1', trino: '($1 + 6) % 7 + 1' }[from]; return d && u === 'DOW' && as ? fill(as, 'postgresql', [d]) : d; }

  /** '5' + 1, and strftime(…) + 0: text that some databases take as a number. */
  const numbers = (b) => {
    const side = (x, other) => {
      if (typeOf(x) !== 'text' || !['int', 'number'].includes(typeOf(other)) || from === 'tsql') return x;
      if (isText(x) && value(x).trim() && Number.isFinite(Number(value(x)))) return num(Number(value(x)));
      return ['mysql', 'sqlite'].includes(from) && !isText(x) ? { cast: { ...one('CAST(a AS INT)', 'postgresql').cast, this: x, to: one(`CAST(a AS ${name(x) === 'XQ_FMT' ? 'INT' : 'DECIMAL(38, 10)'})`, 'postgresql').cast.to } } : x;
    };
    const [left, right] = [side(b.left, b.right), side(b.right, b.left)];
    return left === b.left && right === b.right ? b : { ...b, left, right };
  };
  const regex = (x, p, how) => X('REGEX', x, p, how) ?? call('REGEXP_LIKE', x, p);
  const tail = wordRules({ from, to, say, typeOf, words, when, add, part, diff, elapsed, trunc, date, cat, cats, coalesce, lit, format, interval, unit, regex, like: (b) => rules('like', b, { like: b }) ?? { like: b } });
  const rules = (k, b, n) => {
    switch (k) {
      case 'function': {
        const fn = b.name.toUpperCase();
        if (/^(GREATEST|LEAST)$/.test(fn) || (from === 'sqlite' && /^(MAX|MIN)$/.test(fn) && b.args.length > 1)) return extreme(b.args, n);
        if (fn === 'CONCAT_WS' && to === 'redshift') say('CONCAT_WS leaves out a NULL; here the whole text becomes NULL.');
        // MySQL, Oracle and SQLite take a number where text is wanted.
        if (/^(LPAD|RPAD|LEFT|RIGHT|REVERSE)$/.test(fn) && (['int', 'number'].includes(typeOf(b.args[0])) || (/PAD$/.test(fn) && !typeOf(b.args[0]) && ['mysql', 'oracle'].includes(from) && ['postgresql', 'duckdb'].includes(to))) && TARGET[to]?.TEXT) return call(fn, call('XQ_TEXT', b.args[0]), ...b.args.slice(1));
        return Object.hasOwn(fns, fn) ? fns[fn](b.args) : undefined;
      }
      case 'add': case 'sub': {
        const sign = k === 'sub' ? -1 : 1, plain = numbers(b);
        if (k === 'sub' && typeOf(b.left) === 'date' && b.right.interval && from === to) return undefined;
        if (interval(b.right)) return addAll(b.left, interval(b.right), sign);
        if (k === 'add' && interval(b.left)) return addAll(b.right, interval(b.left), 1);
        if (k === 'sub' && name(b.left) === 'JULIANDAY' && name(b.right) === 'JULIANDAY') {
          const [p, q] = [b.left, b.right].map((x) => modifiers(x.function.args[0] ?? str('now'), x.function.args.slice(1)));
          if (typeOf(p) === 'date' || typeOf(q) === 'date') {
            if (typeOf(p) !== typeOf(q)) say.hint('Read as a number of whole days between two dates.');
            return diff('DAY', q, p);
          }
          const s = X('SECS', when(p), when(q));
          return s && fill('$1 / 86400.0', 'postgresql', [s]);
        }
        if (typeOf(b.left) === 'date' || (from === 'oracle' && isDay(b.left))) {
          if (['int', 'number'].includes(typeOf(b.right)) && (from === 'postgresql' || from === 'oracle' || from === 'duckdb')) return add(b.left, sign < 0 ? minus(b.right) : b.right, 'DAY');
          if (k === 'sub' && from === 'oracle') { const s = X('SECS', when(b.left), when(b.right)); return s && fill('$1 / 86400.0', 'postgresql', [s]); }
          if (k === 'sub' && from !== 'mysql') { if (typeOf(b.right) !== 'date') say('A date minus a column was read as the days between two dates.'); return diff('DAY', b.right, b.left); }
        }
        if (k === 'add' && from === 'tsql') {
          const all = []; (function flat(x) { if (kind(x) === 'add') { flat(x.add.left); flat(x.add.right); } else if (/^XQ_CAT$/.test(name(x))) all.push(...x.function.args); else all.push(x); })(n);
          if (all.some((x) => typeOf(x) === 'text')) return cat(all);
        }
        return plain === b ? undefined : { [k]: plain };
      }
      case 'mul': { const plain = numbers(b); return plain === b ? undefined : { mul: plain }; }
      case 'concat': {
        const all = []; (function flat(x) { if (kind(x) === 'concat') { flat(x.concat.left); flat(x.concat.right); } else if (/^XQ_CATS?$/.test(name(x))) all.push(...x.function.args); else all.push(x); })(n);
        return from === 'oracle' ? cats(all) : cat(all);
      }
      case 'extract': {
        const u = unit(typeof b.field === 'string' ? b.field : word(b.field) || Object.values(b.field ?? {})[0] || '');
        const inner = kind(b.this) === 'paren' ? b.this.paren.this : b.this;
        const secs = u === 'EPOCH' && (kind(inner) === 'sub' ? X('SECS', when(inner.sub.left), when(inner.sub.right)) : part(u, b.this));
        // Not a whole number here, so dividing it must not become whole-number division there.
        if (secs) return from === 'postgresql' && ['tsql', 'sqlite', 'trino', 'redshift'].includes(to) ? fill('($1 * 1.0)', 'postgresql', [secs]) : secs;
        return part(u, b.this);
      }
      case 'year': case 'month': case 'day': case 'hour': case 'minute': case 'second': case 'quarter': return part(k.toUpperCase(), b.this);
      case 'day_of_week': return datePart('DOW', b.this);
      case 'day_of_year': return part('DOY', b.this);
      case 'last_day': return X('LAST_DAY', when(b.this));
      case 'timestamp_trunc': case 'date_trunc': return trunc(unit(typeof b.unit === 'string' ? b.unit : word(b.unit)), b.this);
      case 'add_months':
        if (from === 'oracle' && typeOf(b.this) === 'date' && name(b.this) !== 'XQ_TRUNC' && words?.LAST_DAY) {
          // 29 February + 1 month is 31 March to Oracle: the end of a month stays the end.
          const there = add(b.this, b.expression, 'MONTH'), ends = X('LAST_DAY', there), end = X('LAST_DAY', b.this);
          if (there && ends && end) return cond('CASE WHEN $1 = $2 THEN $3 ELSE $4 END', b.this, end, ends, there);
        }
        if (from === 'oracle' && name(b.this) !== 'XQ_TRUNC') say('ADD_MONTHS keeps the end of the month (29 February + 1 month is 31 March); the translation gives 29 March.');
        return add(b.this, b.expression, 'MONTH');
      case 'str_position': return b.position ? undefined : position(b.substr, b.this);
      case 'if_func': return cond(`CASE WHEN $1 THEN $2${b.false_value ? ' ELSE $3' : ''} END`, test(b.condition), b.true_value, b.false_value);
      case 'case': return b.operand ? undefined : { case: { ...b, whens: b.whens.map(([c, v]) => [test(c), v]) } };
      case 'months_left': {
        // What Oracle counts: whole months, and the days left over as 31sts.
        const [a, z] = [when(b.this), when(b.expression)], u = (x) => ['YEAR', 'MONTH', 'DAY'].map((y) => part(y, x)), [y1, m1, d1] = u(a), [y2, m2, d2] = u(z), ends = words?.LAST_DAY && [a, z].map((x) => part('DAY', X('LAST_DAY', x)));
        if (!d1 || !d2) return undefined;
        say.hint('MONTHS_BETWEEN also counts the time of the day; here it counts whole days.');
        return cond(`($1 - $2) * 12 + $3 - $4 + CASE WHEN $5 = $6${ends ? ' OR ($5 = $7 AND $6 = $8)' : ''} THEN 0 ELSE ($5 - $6) / 31.0 END`, y1, y2, m1, m2, d1, d2, ...(ends || []));
      }
      case 'gt': case 'lt': case 'gte': case 'lte': case 'between': {
        // The time between two moments beside INTERVAL '24 hours': counted in seconds where there is no such type.
        const sides = k === 'between' ? [b.this, b.low, b.high] : [b.left, b.right], span = (x) => { const all = interval(x); return all?.every(([n, u]) => SECONDS[u] && typeof value(n) === 'number') ? num(all.reduce((s, [n, u]) => s + value(n) * SECONDS[u], 0)) : undefined; };
        const gap = (x) => (x?.paren ? gap(x.paren.this) : x?.sub && !interval(x.sub.right) && typeOf(x.sub.left) !== 'date' ? x.sub : undefined);
        if (!['postgresql', 'duckdb', 'redshift'].includes(to) && sides.some(gap) && sides.every((x) => gap(x) || span(x))) {
          const [p, q, r] = sides.map((x) => { const g = gap(x); return g ? X('SECS', when(g.left), when(g.right)) : span(x); });
          if (p && q) return { [k]: k === 'between' ? { ...b, this: p, low: q, high: r } : { ...b, left: p, right: q } };
        }
        if (k === 'between') return { between: { ...b, low: isoBeside(b.low, b.this), high: isoBeside(b.high, b.this) } };
        return { [k]: { ...b, left: isoBeside(b.left, b.right), right: isoBeside(b.right, b.left) } };
      }
      case 'glob': return isText(b.right) ? X('REGEX', b.left, asRegex(value(b.right), '*', '?'), 'c') : undefined;
      case 'subquery': return asSelects(b, to);
      // FROM generate_series(…) AS d: d is the table and its column.
      case 'alias': return from === 'postgresql' && name(b.this) === 'GENERATE_SERIES' && !b.column_aliases?.length && to === 'duckdb' ? { alias: { ...b, column_aliases: [b.alias] } } : undefined;
      case 'nvl': return coalesce(b.this, b.expression);
      case 'nvl2': return cond('CASE WHEN $1 IS NOT NULL THEN $2 ELSE $3 END', b.this, b.true_value, b.false_value);
      case 'int_div': return X('IDIV', b.this, b.expression);
      case 'div': {
        // 7 / 2 is 3 in some databases and 3.5 in others.
        const whole = (d) => ['postgresql', 'tsql', 'sqlite', 'redshift', 'trino'].includes(d);
        if (from === 'sqlite' && typeOf(b.left) === 'number' && kind(b.left) === 'column' && Number.isInteger(value(b.right))) say.hint('SQLite keeps 40.00 as the whole number 40 and then drops the fraction when it divides; the other database keeps it.');
        if (from === 'snowflake' && whole(to)) return { div: { ...b, left: fill('$1 * 1.0', 'postgresql', [b.left]) } };
        if (!whole(from) || whole(to)) return undefined;
        const [p, q] = [typeOf(b.left), typeOf(b.right)];
        if (p === 'int' && q === 'int') return X('IDIV', b.left, b.right);
        if (p !== 'number' && q !== 'number' && p !== 'text') say(`${label(from)} drops the fraction when it divides whole numbers, ${label(to)} keeps it. If both sides are whole numbers, round the result down.`);
        return undefined;
      }
      case 'cast': case 'try_cast': {
        const t = typeOf(n);
        if (/^(custom|decimal|numeric|number)$/.test(b.to.data_type) && /^(numeric|decimal|number|)$/i.test(b.to.name ?? '') && b.to.data_type !== 'custom' && !b.to.precision && ['postgresql', 'sqlite', 'oracle'].includes(from) && ['mysql', 'tsql', 'duckdb', 'trino'].includes(to)) return { [k]: { ...b, to: one('CAST(1 AS DECIMAL(38, 10))', 'postgresql').cast.to } };
        if (isDay(n) && isText(b.this) && iso(value(b.this)) !== value(b.this)) return t === 'date' ? lit(iso(value(b.this)).slice(0, 10), 'DATE') : { [k]: { ...b, this: str(iso(value(b.this))) } };
        // '12abc' is 12 where a number is wanted.
        if (t === 'int' && isText(b.this) && ['mysql', 'sqlite'].includes(from) && !/^\s*[+-]?\d+\s*$/.test(value(b.this))) return num(Math.round(parseFloat(value(b.this))) || 0);
        if (k === 'try_cast' && KNOWN.includes(to) && !['tsql', 'duckdb'].includes(to)) say(`TRY_CAST gives nothing for a value that does not fit; CAST in ${label(to)} ${['sqlite', 'mysql'].includes(to) ? 'gives 0' : 'stops with an error'}.`);
        if (['sqlite', 'oracle'].includes(from) && /^(float|real)$/.test(b.to.data_type) && to !== 'sqlite') return { [k]: { ...b, to: one('CAST(1 AS DOUBLE PRECISION)', 'postgresql').cast.to } };
        if (to === 'sqlite' && b.to.data_type === 'decimal' && (b.to.precision || b.to.scale) && !b.format) return b.to.scale ? fill('ROUND($1, $2)', 'postgresql', [b.this, num(b.to.scale)]) : fill('CAST(ROUND($1) AS INT)', 'postgresql', [b.this]);
        if (t === 'date') return isText(b.this) ? (/^\d{4}-\d\d-\d\d$/.test(b.this.literal.value) ? lit(b.this.literal.value, 'DATE') : undefined) : date(b.this);
        if (t === 'int' && !['int', 'text', 'timestamp'].includes(typeOf(b.this)) && !b.format) {
          if (/SIGNED/i.test(b.to.name ?? '') || (rounds(from) && !rounds(to))) return X('INT', b.this, ...(/^big_?int$/i.test(b.to.data_type) ? ['BIG'] : []));
          if (k === 'cast' && !rounds(from) && rounds(to)) {
            if (typeOf(b.this) === 'number') { const cut = X('CUT', b.this); return cut && { cast: { ...b, this: cut } }; }
            if (typeOf(b.this) !== 'bool') say(`${label(from)} cuts the decimals off when it turns a number into an integer, ${label(to)} rounds it.`);
          }
        }
        // Not a type SQLite knows: it would make 2026 out of 2026-03-01 08:20.
        if (to === 'sqlite' && t === 'timestamp' && !isText(b.this)) return X('ADD', when(b.this), num(0), 'DAY');
        return undefined;
      }
      case 'mod_func': return to === 'sqlite' && typeOf(b.this) === 'int' && Number.isInteger(value(b.expression)) ? cond('$1 % $2', b.this, b.expression) : undefined;
      case 'mod':
        // % of SQLite works on whole numbers only.
        return to === 'sqlite' && [b.left, b.right].some((x) => typeOf(x) !== 'int' && !Number.isInteger(value(x))) ? X('MOD', b.left, b.right) : undefined;
      case 'literal': if (b.literal_type === 'national_string' && to !== 'tsql') return str(b.value); return ['date', 'timestamp'].includes(b.literal_type) ? lit(b.value, b.literal_type.toUpperCase()) : undefined;
      case 'coalesce': return coalesce(...b.expressions);
      case 'string_agg': case 'group_concat': case 'list_agg': return b.filter ? undefined : join(b.this, b.separator, b.order_by, b.distinct);
      case 'within_group': {
        if (name(b.this) !== 'XQ_JOIN') return undefined;
        const [x, sep, , , distinct] = b.this.function.args;
        return join(x, sep, b.order_by, !!distinct);
      }
      case 'eq': case 'neq': {
        b = { ...b, left: isoBeside(b.left, b.right), right: isoBeside(b.right, b.left) };
        caseMatters(b.left, [b.right]); caseMatters(b.right, [b.left]);
        const [col, bit] = kind(b.left) === 'column' ? [b.left, b.right] : [b.right, b.left];
        if (to !== 'postgresql' || from === 'postgresql' || kind(col) !== 'column' || ![0, 1].includes(value(bit))) return { [k]: b };
        const type = typeOf(col);
        if (type === 'bool') return { [k]: { ...b, left: col, right: X('BOOL', value(bit)) } };
        if (!type && !/id$/i.test(col.column.name.name)) say(`If ${col.column.name.name} is a yes/no column, PostgreSQL wants ${value(bit) ? 'true' : 'false'} instead of ${value(bit)}.`);
        return { [k]: b };
      }
      case 'in': caseMatters(b.this, b.expressions ?? []); return undefined;
      case 'like': {
        let { right, escape } = b;
        const text = isText(right) ? value(right) : undefined;
        // [abc] stands for one of those characters in SQL Server, and only there.
        if (from === 'tsql' && /\[[^\]]+\]/.test(text)) {
          if (!escape) return X('REGEX', b.left, asRegex(text, '%', '_'), 'i');
          say(`LIKE with [ ] was not translated for ${label(to)}.`);
        }
        if (to === 'tsql' && text?.includes('[') && !escape) right = str(text.replaceAll('[', '[[]'));
        // A backslash in the pattern: a way to say "really this character" in half of them.
        const [here, there] = [from, to].map((d) => BACKSLASH.has(d));
        if (text?.includes('\\') && !escape && here !== there) { if (here) escape = str('\\'); else right = str(value(right).replaceAll('\\', '\\\\')); }
        // Compared as text, a date has to be text. One kept as text here may be a real date there.
        const left = !['sqlite', 'mysql'].includes(to) && (isDay(b.left) || (from === 'sqlite' && kind(b.left) === 'column' && /^\d{4}-\d\d/.test(text ?? ''))) ? X('TEXT', b.left) : b.left;
        const same = right === b.right && escape === b.escape && left === b.left ? undefined : { like: { ...b, left, right, escape } };
        if (!/[a-z]/i.test(text ?? 'a')) return same;
        if (anyCase(from, 'LIKE') && !anyCase(to, 'LIKE')) return TARGET[to]?.ILIKE ? X('ILIKE', b.left, right, ...(escape ? [escape] : [])) : same;
        if (!anyCase(from, 'LIKE') && anyCase(to, 'LIKE')) say.hint(`LIKE ignores upper and lower case in ${label(to)}; in ${label(from)} it does not.`);
        return same;
      }
      case 'regexp_like': case 'regexp_i_like': {
        if (b.flags) return undefined;
        return regex(b.this, b.pattern ?? b.expression, k === 'regexp_i_like' || anyCase(from) ? 'i' : 'c');
      }
      case 'sum': case 'avg': {
        const x = b.this;
        if (['tsql', 'oracle', 'postgresql'].includes(to) && typeOf(x) === 'bool') return { [k]: { ...b, this: to === 'oracle' && kind(x) === 'column' ? x : kind(x) === 'column' ? (k === 'avg' ? fill('$1 * 1.0', 'postgresql', [X('INT', x)]) : X('INT', x)) : truth(x) } };
        if (to === 'duckdb' && k === 'avg' && typeOf(x) === 'bool') return { avg: { ...b, this: X('INT', x) } };
        if (k !== 'avg' || typeOf(x) === 'number') return undefined;
        if (to === 'tsql') return { avg: { ...b, this: fill('$1 * 1.0', 'postgresql', [x]) } };
        if (from === 'tsql') { if (typeOf(x) === 'int') return X('CUT', n); say(`SQL Server gives the average of whole numbers as a whole number; ${label(to)} keeps the decimals.`); }
        return undefined;
      }
      case 'update': case 'delete': return joined(k, b, from, say, to);
      case 'select': return selectRules(b, from, to, say);
      case 'create_table': return TARGET[to]?.AUTO ? autoColumns(b, from) : undefined;
      case 'on_conflict': {
        // PostgreSQL and SQLite name the key; MySQL uses whichever key collides.
        if (TARGET[to]?.UPSERT !== 'VALUES' || b.duplicate) return undefined;
        const sets = b.action?.tuple?.expressions;
        if (!sets) return undefined;
        const renamed = rewrite(sets, (kk, bb) => (kk === 'column' && bb.table?.name?.toUpperCase() === 'EXCLUDED' ? call('VALUES', { column: { ...bb, table: null } }) : undefined));
        const only = b.where_ && rewrite(b.where_, (kk, bb) => (kk === 'column' && bb.table?.name?.toUpperCase() === 'EXCLUDED' ? call('VALUES', { column: { ...bb, table: null } }) : undefined));
        if (only && renamed.length > 1) say('The condition of ON CONFLICT is checked again for every column. A column it uses must be set last.');
        return { on_conflict: { ...DUPLICATE(), expressions: only ? renamed.map((x) => ({ eq: { ...x.eq, right: fill('CASE WHEN $1 THEN $2 ELSE $3 END', 'postgresql', [only, x.eq.right, x.eq.left.identifier ? { column: { ...one('a', 'postgresql').column, name: x.eq.left.identifier } } : x.eq.left]) } })) : renamed } };
      }
      default: return undefined;
    }
  };
  return (k, b, n) => tail(k, b) ?? rules(k, b, n);
}
const IGNORES_NULL = new Set(['postgresql', 'redshift', 'tsql', 'duckdb', 'databricks']);
/** Where a backslash in a LIKE pattern means something without saying ESCAPE. */
const BACKSLASH = new Set(['postgresql', 'redshift', 'mysql', 'bigquery', 'databricks', 'clickhouse']);

/** A LIKE or GLOB pattern as a regular expression. */
function asRegex(pattern, any, single) {
  const out = [...pattern.matchAll(/\[[^\]]+\]|[^]/g)].map(([x]) => (x === any ? '.*' : x === single ? '.' : x.length > 1 ? x : x.replace(/[.*+?^${}()|[\]\\]/, '\\$&'))).join('');
  return `^${out}$`.replace(/^\^\.\*/, '').replace(/\.\*\$$/, '');
}
/** (VALUES (1, 'a'), (2, 'b')) AS v(id, name), for databases that cannot name its columns. */
function asSelects(b, to) {
  const rows = b.this?.values?.expressions;
  if (!rows || !b.column_aliases?.length || !['mysql', 'sqlite', 'oracle'].includes(to)) return undefined;
  const as = one('1 AS a', 'postgresql').alias;
  return { subquery: { ...b, column_aliases: [], this: union(rows.map((row) => row.expressions.map((x, i) => (b.column_aliases[i] ? { alias: { ...as, this: x, alias: b.column_aliases[i] } } : x)))) } };
}
const union = (rows) => rows.map((expressions) => ({ select: { ...parse('SELECT 1', 'postgresql')[0].select, expressions } })).reduce((left, right) => ({ union: { ...parse('SELECT 1 UNION ALL SELECT 2', 'postgresql')[0].union, left, right } }));

const HAS_QUALIFY = new Set(['duckdb', 'snowflake', 'bigquery', 'databricks', 'redshift', 'clickhouse']);

function selectRules(b, from, to, say) {
  let out = b;
  if (b.with?.recursive && ['sqlite', 'mysql'].includes(from) && ['postgresql', 'tsql', 'duckdb', 'oracle'].includes(to) && /"XQ_(ADD|DATE)"/.test(JSON.stringify(b.with.ctes))) say(`Both halves of a recursive query must give the same type in ${label(to)}. If it complains, cast the first value to the type of the second.`);
  // VALUES on its own is a query in SQLite, PostgreSQL and DuckDB.
  const only1 = b.from?.expressions?.length === 1 && b.from.expressions[0], list = only1 && (only1.values ?? only1.subquery?.this?.values);
  if ((only1?.values ?? only1?.subquery)?.alias?.name === '_values' && list && b.expressions.length === 1 && b.expressions[0].star) return union(list.expressions.map((x) => x.expressions));
  // GROUP BY 1, GROUP BY name-given-above and HAVING name-given-above.
  const said = new Map(b.expressions.filter((e) => e.alias && !real.has(e.alias.alias.name.toLowerCase())).map((e) => [e.alias.alias.name.toLowerCase(), e.alias.this]));
  const meant = (n) => (kind(n) === 'column' && !n.column.table ? said.get(n.column.name.name.toLowerCase()) : undefined);
  if (b.group_by && ['tsql', 'oracle'].includes(to)) {
    out = { ...out, group_by: { ...b.group_by, expressions: b.group_by.expressions?.map((g) => { const at = value(g), e = Number.isInteger(at) && b.expressions[at - 1]; return e ? e.alias?.this ?? e : meant(g) ?? g; }) } };
  }
  if (b.having && ['postgresql', 'tsql', 'oracle'].includes(to)) out = { ...out, having: rewrite(b.having, (k, v, n) => meant(n)) };
  // MySQL: GROUP BY a WITH ROLLUP; the others: GROUP BY ROLLUP (a)
  const groups = out.group_by?.expressions ?? [];
  if (to !== from && kind(groups.at(-1)) === 'rollup' && !groups.at(-1).rollup.expressions?.length) out = { ...out, group_by: { ...out.group_by, expressions: [call('ROLLUP', ...groups.slice(0, -1))] } };
  // DUAL is Oracle's (and MySQL's) way of saying "no table".
  const only = b.from?.expressions?.length === 1 && b.from.expressions[0].table;
  if (only && !only.schema && only.name.name.toUpperCase() === 'DUAL' && !b.joins?.length) out = { ...out, from: null };
  if (b.qualify && !HAS_QUALIFY.has(to)) {
    // The same test, one level up, on named window results.
    const names = b.expressions.map((e) => e.alias?.alias ?? e.column?.name);
    const listed = new Set(names.map((n) => n?.name?.toLowerCase()));
    const sorted = (b.order_by?.expressions ?? []).every((o) => (o.this.column && listed.has(o.this.column.name.name.toLowerCase())) || typeof value(o.this) === 'number');
    if (names.every(Boolean) && sorted) {
      const column = (id) => ({ column: { ...one('a', 'postgresql').column, name: typeof id === 'string' ? { ...one('a', 'postgresql').column.name, name: id } : id } });
      const extra = [];
      const test = rewrite(b.qualify.this, (k, v, n) => { if (k !== 'window_function') return undefined; const as = `w_${extra.length + 1}`; const a = one('1 AS a', 'postgresql').alias; extra.push({ alias: { ...a, this: n, alias: { ...a.alias, name: as } } }); return column(as); });
      const shell = parse('SELECT a FROM (SELECT 1) AS q WHERE a = 1', 'postgresql')[0].select;
      const inner = { select: { ...out, qualify: null, order_by: null, limit: null, offset: null, expressions: [...b.expressions, ...extra] } };
      const sub = shell.from.expressions[0].subquery;
      const order = b.order_by && { ...b.order_by, expressions: b.order_by.expressions.map((o) => (o.this.column ? { ...o, this: column(o.this.column.name) } : o)) };
      out = { ...shell, expressions: names.map(column), from: { ...shell.from, expressions: [{ subquery: { ...sub, this: inner } }] }, where_clause: { ...shell.where_clause, this: test }, order_by: order ?? null, limit: b.limit, offset: b.offset, with: b.with };
      inner.select.with = null;
    }
  }
  return out === b ? undefined : { select: out };
}

/** Where a numbering column starts and how far it steps. */
function counter(c, b) {
  const own = c.constraints?.find((x) => x.GeneratedAsIdentity)?.GeneratedAsIdentity, option = (b.mysql_table_options ?? []).find(([key]) => /^AUTO_INCREMENT$/i.test(key))?.[1];
  const nr = (x) => (Number.isInteger(Number(value(x) ?? x)) ? Number(value(x) ?? x) : 1);
  const [start, step] = [nr(c.auto_increment_start ?? own?.start ?? option ?? 1), nr(c.auto_increment_increment ?? own?.increment ?? 1)];
  return start === 1 && step === 1 ? [] : [start, step];
}
/** Numbering columns travel as DEFAULT XQ_AUTO(), which every parser accepts. */
function autoColumns(b, from) {
  const inKey = new Set((b.constraints ?? []).flatMap((c) => c.PrimaryKey?.columns ?? []).map((c) => c.name));
  const columns = b.columns.map((c) => {
    // TINYINT(1): the number is how wide to print it, not a size.
    if (from === 'mysql' && /int/.test(c.data_type?.data_type) && c.data_type.length) c = { ...c, data_type: { ...c.data_type, length: null } };
    const type = `${c.data_type?.data_type} ${c.data_type?.name ?? ''}`.toLowerCase();
    const serial = /^custom (small|big)?serial/.exec(type);
    const lite = from === 'sqlite' && type.startsWith('int') && c.data_type.integer_spelling && (c.primary_key || inKey.has(c.name.name));
    if (!serial && !lite && !c.auto_increment && !c.constraints?.some((x) => x.GeneratedAsIdentity)) return c;
    return {
      ...c, auto_increment: false, auto_increment_start: null, auto_increment_increment: null, default: call('XQ_AUTO', ...counter(c, b)),
      data_type: serial ? { data_type: serial[1] === 'big' ? 'big_int' : 'int' } : /decimal|number|numeric/.test(type) ? { data_type: 'big_int' } : c.data_type,
      constraints: (c.constraints ?? []).filter((x) => !x.GeneratedAsIdentity),
      constraint_order: [...(c.constraint_order ?? []).filter((x) => !['AutoIncrement', 'GeneratedAsIdentity'].includes(x)), 'Default'],
    };
  });
  return { create_table: { ...b, columns, ...(from === 'mysql' ? { mysql_table_options: [], properties: (b.properties ?? []).filter(() => false) } : {}) } };
}
/** … and become the target's own kind of numbering here. */
function numbering(b, t, out, say) {
  if (!b.columns.some((c) => name(c.default) === 'XQ_AUTO')) return undefined;
  let { constraints } = b, more = {};
  const columns = b.columns.map((c) => {
    if (name(c.default) !== 'XQ_AUTO') return c;
    const [start = 1, step = 1] = c.default.function.args.map(value), moved = start !== 1 || step !== 1;
    if (t === 'duckdb') {
      const seq = `${b.name.name.name}_${c.name.name}_seq`;
      out.push(`CREATE SEQUENCE IF NOT EXISTS ${seq}${moved ? ` START WITH ${start} INCREMENT BY ${step}` : ''}`);
      return { ...c, default: fill(`NEXTVAL('${seq}')`, 'duckdb', []) };
    }
    const own = parse(`CREATE TABLE t (a INTEGER ${{ mysql: 'AUTO_INCREMENT', tsql: `IDENTITY(${start}, ${step})`, sqlite: 'PRIMARY KEY AUTOINCREMENT' }[t] ?? `GENERATED BY DEFAULT AS IDENTITY${moved ? ` (START WITH ${start} INCREMENT BY ${step})` : ''}`})`, t)[0].create_table.columns[0];
    if (t === 'mysql' && start !== 1) more = { mysql_table_options: [['AUTO_INCREMENT', String(start)]] };
    if ((t === 'mysql' && step !== 1) || (t === 'sqlite' && moved)) say(`${c.name.name} counts from ${start} in steps of ${step}. ${label(t)} counts ${t === 'sqlite' ? 'from 1 ' : ''}in steps of 1.`);
    const order = (c.constraint_order ?? []).filter((x) => x !== 'Default');
    if (/decimal|number|numeric/i.test(`${c.data_type?.data_type} ${c.data_type?.name}`)) c = { ...c, data_type: { data_type: 'big_int' } };
    const made = { ...c, default: null, auto_increment: own.auto_increment, auto_increment_start: own.auto_increment_start, auto_increment_increment: own.auto_increment_increment, constraints: [...(own.constraints ?? []), ...(c.constraints ?? [])], constraint_order: [...own.constraint_order, ...order.filter((x) => !own.constraint_order.includes(x))] };
    if (t !== 'sqlite') return made;
    // SQLite only numbers a column written INTEGER PRIMARY KEY.
    constraints = (constraints ?? []).filter((x) => !(x.PrimaryKey?.columns.length === 1 && x.PrimaryKey.columns[0].name === c.name.name));
    return { ...made, primary_key: true, data_type: own.data_type };
  });
  return { create_table: { ...b, columns, constraints, ...more } };
}
const lowerName = (x) => x?.name?.toLowerCase();
const tableOf = (x) => x?.table ?? (x?.name?.name ? x : undefined);

/** UPDATE and DELETE over several tables, said in the one way they all share:
 *  UPDATE t SET … FROM others WHERE …, and DELETE FROM t WHERE EXISTS (…). */
function joined(k, b, from, say, to) {
  const target = b.tables?.length === 1 ? b.tables[0] : b.table;
  const sources = [...(b.from_clause?.expressions ?? []), ...(b.using ?? []).map((t) => ({ table: t }))];
  const joins = [...(b.table_joins ?? []), ...(b.from_joins ?? []), ...(b.joins ?? [])];
  if (!sources.length && !joins.length) return undefined;
  const byRow = () => {
    // The rows are found by a SELECT with the same joins, and changed by their own number.
    const row = { postgresql: 'ctid', sqlite: 'rowid', duckdb: 'rowid' }[to], called1 = (x) => lowerName(tableOf(x)?.alias) ?? lowerName(tableOf(x)?.name) ?? lowerName(x?.subquery?.alias);
    if (!row || b.tables?.length > 1) return undefined;
    const me = lowerName(target.alias) ?? lowerName(b.alias) ?? lowerName(target.name), mine = { table: { ...b.table, alias: b.table.alias ?? b.alias ?? null } };
    const items = sources.some((x) => called1(x) === me) ? sources : [mine, ...sources], self = items.find((x) => called1(x) === me);
    if (!self?.table) return undefined;
    const real = { ...self.table, alias: null }, at = one2(`SELECT ${me}.${row} AS at_`).expressions[0], shell = one2('SELECT 1 FROM t WHERE 1 = 1');
    const find = (expressions) => ({ select: { ...shell, expressions, from: { ...shell.from, expressions: items }, joins, where_clause: b.where_clause ? { ...shell.where_clause, this: b.where_clause.this } : null } });
    const made = parse(k === 'delete' ? `DELETE FROM t WHERE ${row} IN (SELECT 1)` : `UPDATE t SET a = 1 FROM (SELECT 1) AS changed WHERE t.${row} = changed.at_`, 'postgresql')[0][k];
    if (k === 'delete') return { delete: { ...made, with: b.with, table: real, where_clause: { ...made.where_clause, this: { in: { ...made.where_clause.this.in, query: find([at.alias.this]) } } } } };
    const sets = b.set?.length ? b.set : (b.assignments ?? []).map((x) => [x.left.column.name, x.right]), nr = (i) => ({ ...at.alias.alias, name: `set${i + 1}_` });
    return { update: { ...made, with: b.with, table: real, set: sets.map(([c], i) => [c, { column: { ...one('changed.a', 'postgresql').column, name: nr(i) } }]),
      from_clause: { ...made.from_clause, expressions: [{ subquery: { ...made.from_clause.expressions[0].subquery, this: find([at, ...sets.map(([, v], i) => ({ alias: { ...at.alias, this: v, alias: nr(i) } }))]) } }] },
      where_clause: rewrite(made.where_clause, (kk, c) => (kk === 'column' && c.table?.name === 't' ? { column: { ...c, table: real.name } } : undefined)) } };
  };
  if (joins.some((j) => j.kind !== 'Inner' && j.kind !== 'Cross') || b.tables?.length > 1) {
    const other = byRow();
    if (other) return other; say(`This ${k} joins tables in a way that was left as it is. Check it.`); return undefined; }
  const all = [...(k === 'delete' || b.table_joins?.length ? [{ table: { ...b.table, alias: b.table.alias ?? b.alias ?? null } }] : []), ...sources, ...joins.map((j) => j.this)];
  const called = (x) => { const t = tableOf(x); return lowerName(t?.alias) ?? lowerName(t?.name) ?? lowerName(x?.subquery?.alias); };
  const wanted = lowerName(target.alias) ?? lowerName(b.alias) ?? lowerName(target.name);
  const self = all.find((x) => called(x) === wanted) ?? { table: b.table };
  const others = all.filter((x) => x !== self);
  const real = { ...self.table, alias: null };
  if (others.some((x) => lowerName(tableOf(x)?.name) === lowerName(real.name))) {
    const other = byRow();
    if (other) return other; say(`This ${k} joins the table to itself and was left as it is. Check it.`); return undefined; }
  const own = (n) => rewrite(n, (kk, c) => (kk === 'column' && c.table && lowerName(c.table) === wanted ? { column: { ...c, table: real.name } } : undefined));
  const where = own([...joins.map((j) => j.on), b.where_clause?.this].filter((x) => x && !x.boolean?.value && value(x) !== 1).reduce(conj, null));
  if (k === 'update') {
    const sets = b.set?.length ? b.set : (b.assignments ?? []).map((x) => [x.left.column.name, x.right]);
    const shell = parse('UPDATE t SET a = 1 FROM s WHERE 1 = 1', 'postgresql')[0].update;
    return { update: { ...shell, with: b.with, table: real, set: sets.map(([c, v]) => [c, own(v)]), from_clause: { ...shell.from_clause, expressions: others }, where_clause: where ? { ...shell.where_clause, this: where } : null } };
  }
  const shell = parse('DELETE FROM t WHERE EXISTS (SELECT 1 FROM s WHERE 1 = 1)', 'postgresql')[0].delete;
  return { delete: { ...shell, with: b.with, table: real, where_clause: rewrite(shell.where_clause, (kk, q) => (kk === 'select' ? { select: { ...q, from: { ...q.from, expressions: others }, where_clause: where ? { ...q.where_clause, this: where } : null } } : undefined)) } };
}

/** Oracle's a.id = b.id(+) is a left join to b. */
function outerJoins(n, say) {
  return rewrite(n, (k, b) => {
    if (k !== 'select' || !b.where_clause) return undefined;
    const marked = (x) => { const found = new Set(); rewrite(x, (kk, c) => { if (kk === 'column' && c.join_mark) found.add(lowerName(c.table)); }); return [...found]; };
    if (!marked(b.where_clause).length) return undefined;
    const parts = []; (function split(x) { if (kind(x) === 'and') { split(x.and.left); split(x.and.right); } else parts.push(x); })(b.where_clause.this);
    const called = (x) => lowerName(x.table?.alias ?? x.subquery?.alias) ?? lowerName(x.table?.name);
    const tables = b.from.expressions;
    const right = [...new Set(parts.flatMap(marked))];
    const clean = (x) => rewrite(x, (kk, c) => (kk === 'column' && c.join_mark ? { column: { ...c, join_mark: false } } : undefined));
    const cond = new Map(right.map((t) => [t, parts.filter((p) => marked(p).includes(t)).map(clean).reduce(conj, null)]));
    const needs = (t) => { const used = new Set(); rewrite(cond.get(t), (kk, c) => { if (kk === 'column' && c.table) used.add(lowerName(c.table)); }); used.delete(t); return [...used]; };
    const placed = tables.map(called).filter((t) => !right.includes(t));
    if (!placed.length || b.joins?.length) { say('The (+) joins were not translated. Write them as LEFT JOIN.'); return undefined; }
    const shell = one2('SELECT 1 FROM a CROSS JOIN b LEFT JOIN c ON 1 = 1').joins;
    const joins = placed.slice(1).map((t) => ({ ...shell[0], this: tables.find((x) => called(x) === t) }));
    for (let left = [...right]; left.length;) {
      const next = left.find((t) => needs(t).every((x) => placed.includes(x)));
      if (!next) { say('The (+) joins were not translated. Write them as LEFT JOIN.'); return undefined; }
      joins.push({ ...shell[1], this: tables.find((x) => called(x) === next), on: cond.get(next) });
      placed.push(next); left = left.filter((t) => t !== next);
    }
    const rest = parts.filter((p) => !marked(p).length).reduce(conj, null);
    return { select: { ...b, from: { ...b.from, expressions: [tables.find((x) => called(x) === placed[0])] }, joins, where_clause: rest ? { ...b.where_clause, this: rest } : null } };
  });
}
const DUPLICATE = () => parse('INSERT INTO t (a) VALUES (1) ON DUPLICATE KEY UPDATE a = 1', 'mysql')[0].insert.on_conflict.on_conflict;

/* ── each target's words ─────────────────────────────────────────────────── */

const quoted = (s) => `'${s.replaceAll("'", "''")}'`;
const each = (n, join, f = (i) => `$${i}`) => Array.from({ length: n }, (_, i) => f(i + 1)).join(join);
const lower = (u) => u.toLowerCase();
const signed = (n, u) => `${n < 0 ? '-' : '+'} INTERVAL '${Math.abs(n)} ${lower(u)}${Math.abs(n) === 1 ? '' : 's'}'`;
const months = (y, m) => `(${y('$3')} - ${y('$2')}) * 12 + ${m('$3')} - ${m('$2')}`;
const fmt = (db, make) => (v) => { const f = writeFormat(unpack(v[1]), db); return f && make(quoted(f)); };

/* Each entry: XQ_ arguments as `v` (values of the literals among them) and `n`
 * (how many) → SQL in the target's words, $1 being the first argument.
 *   ADD(x, amount, unit)   DIFF(unit, a, b): boundaries crossed from a to b
 *   ELAPSED(unit, a, b): whole units from a to b   SECS(a, b): seconds, a - b */
/** SQLite's strftime has no names of days and months, so those are spelled out. */
function sqliteFormat(parts) {
  const pick = (f, words) => `CASE STRFTIME('${f}', $1) ${words.split(' ').map((w, i) => `WHEN '${f === '%w' ? i : String(i + 1).padStart(2, '0')}' THEN '${w}'`).join(' ')} END`;
  const DAYS = 'Sunday Monday Tuesday Wednesday Thursday Friday Saturday', MONTHS = 'January February March April May June July August September October November December';
  const made = { DAY: pick('%w', DAYS), DY: pick('%w', DAYS.replace(/\b(\w{3})\w*/g, '$1')), MONTH: pick('%m', MONTHS), MON: pick('%m', MONTHS.replace(/\b(\w{3})\w*/g, '$1')), YY: "SUBSTR(STRFTIME('%Y', $1), 3)", M: "CAST(STRFTIME('%m', $1) AS INTEGER)", D: "CAST(STRFTIME('%d', $1) AS INTEGER)" };
  const out = []; let run = [];
  const flush = () => { if (run.length) out.push(`STRFTIME(${quoted(writeFormat(run, 'sqlite'))}, $1)`); run = []; };
  for (const p of parts) if (made[p]) { flush(); out.push(made[p]); } else run.push(p);
  flush();
  return out.join(' || ');
}
const PG = {
  FMT: fmt('postgresql', (f) => `TO_CHAR($1, ${f})`),
  PARSE: (v) => `TO_${v[2]}($1, ${quoted(writeFormat(unpack(v[1]), 'postgresql'))})`,
  ADD: (v) => (typeof v[1] === 'number' ? `$1 ${signed(v[1], v[2])}` : `$1 + $2 * INTERVAL '1 ${lower(v[2])}'`),
  DIFF: (v, n, t) => ({
    DAY: `${t[2] === 'date' ? '$3' : 'CAST($3 AS DATE)'} - ${t[1] === 'date' ? '$2' : 'CAST($2 AS DATE)'}`, YEAR: 'EXTRACT(YEAR FROM $3) - EXTRACT(YEAR FROM $2)',
    MONTH: months((x) => `EXTRACT(YEAR FROM ${x})`, (x) => `EXTRACT(MONTH FROM ${x})`),
  })[v[0]] ?? (SECONDS[v[0]] && `CAST(EXTRACT(EPOCH FROM DATE_TRUNC('${lower(v[0])}', CAST($3 AS TIMESTAMP)) - DATE_TRUNC('${lower(v[0])}', CAST($2 AS TIMESTAMP))) / ${SECONDS[v[0]]} AS BIGINT)`),
  ELAPSED: (v) => (SECONDS[v[0]] ? `TRUNC(EXTRACT(EPOCH FROM CAST($3 AS TIMESTAMP) - CAST($2 AS TIMESTAMP)) / ${SECONDS[v[0]]})`
    : { YEAR: 'EXTRACT(YEAR FROM AGE($3, $2))', MONTH: 'EXTRACT(YEAR FROM AGE($3, $2)) * 12 + EXTRACT(MONTH FROM AGE($3, $2))' }[v[0]]),
  SECS: () => 'EXTRACT(EPOCH FROM CAST($1 AS TIMESTAMP) - CAST($2 AS TIMESTAMP))',
  PART: (v) => `EXTRACT(${v[0]} FROM $2)`, TRUNC: (v, n, t) => `DATE_TRUNC('${lower(v[0])}', ${t[1] === 'date' ? 'CAST($2 AS TIMESTAMP)' : '$2'})`, DATE: () => 'CAST($1 AS DATE)',
  LAST_DAY: () => "CAST(DATE_TRUNC('month', $1) + INTERVAL '1 month' - INTERVAL '1 day' AS DATE)",
  POS: () => 'POSITION($1 IN $2)', SPLIT: () => 'SPLIT_PART($1, $2, $3)', CAT: (v, n) => each(n, ' || '), CATS: (v, n) => `CONCAT(${each(n, ', ')})`,
  INT: () => 'CAST($1 AS INTEGER)', IDIV: () => 'DIV($1, $2)', AUTO: () => 'NULL',
  BOOL: (v) => (v[0] ? 'TRUE' : 'FALSE'), ILIKE: () => '$1 ILIKE $2', REGEX: (v) => `$1 ${v[2] === 'i' ? '~*' : '~'} $2`, TEXT: () => 'CAST($1 AS TEXT)', REGREP: (v) => `REGEXP_REPLACE($1, $2, $3, '${v[3] === 'all' ? 'g' : ''}${v[4]}')`, CUT: () => 'TRUNC($1)', UTC: () => "(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')",
  LIT: (v) => `CAST($1 AS ${v[1]})`, COALESCE: (v, n) => `COALESCE(${each(n, ', ')})`,
  JOIN: (v, n, t) => `STRING_AGG(${v[4] ?? ''}${t[0] === 'text' ? '$1' : 'CAST($1 AS TEXT)'}, $2${n > 2 && t[2] !== 'none' ? ` ORDER BY ${v[4] && t[0] !== 'text' ? 'CAST($3 AS TEXT)' : '$3'}${v[3]}` : ''})`,
};
const TARGET = {
  postgresql: PG,
  mysql: {
    UPSERT: 'VALUES',
    FMT: fmt('mysql', (f) => `DATE_FORMAT($1, ${f})`), PARSE: (v) => `STR_TO_DATE($1, ${quoted(writeFormat(unpack(v[1]), 'mysql'))})`,
    ADD: (v) => (v[1] < 0 ? `DATE_SUB($1, INTERVAL ${-v[1]} ${v[2]})` : `DATE_ADD($1, INTERVAL $2 ${v[2]})`),
    DIFF: (v) => ({ DAY: 'DATEDIFF($3, $2)', YEAR: 'YEAR($3) - YEAR($2)', MONTH: "PERIOD_DIFF(DATE_FORMAT($3, '%Y%m'), DATE_FORMAT($2, '%Y%m'))", SECOND: 'TIMESTAMPDIFF(SECOND, $2, $3)',
      HOUR: "TIMESTAMPDIFF(HOUR, DATE_FORMAT($2, '%Y-%m-%d %H:00:00'), DATE_FORMAT($3, '%Y-%m-%d %H:00:00'))", MINUTE: "TIMESTAMPDIFF(MINUTE, DATE_FORMAT($2, '%Y-%m-%d %H:%i:00'), DATE_FORMAT($3, '%Y-%m-%d %H:%i:00'))" })[v[0]],
    ELAPSED: (v) => `TIMESTAMPDIFF(${v[0]}, $2, $3)`, SECS: () => 'TIMESTAMPDIFF(SECOND, $2, $1)',
    PART: (v) => ({ DOW: 'DAYOFWEEK($2) - 1', DOY: 'DAYOFYEAR($2)', EPOCH: "TIMESTAMPDIFF(SECOND, '1970-01-01', $2)", WEEK: 'WEEK($2, 3)' })[v[0]] ?? `EXTRACT(${v[0]} FROM $2)`,
    TRUNC: (v) => ({ DAY: 'CAST(DATE($2) AS DATETIME)', WEEK: 'CAST(DATE_SUB(DATE($2), INTERVAL WEEKDAY($2) DAY) AS DATETIME)', QUARTER: "CAST(CONCAT(YEAR($2), '-', QUARTER($2) * 3 - 2, '-01') AS DATETIME)" })[v[0]]
      ?? `CAST(DATE_FORMAT($2, '${{ YEAR: '%Y-01-01', MONTH: '%Y-%m-01', HOUR: '%Y-%m-%d %H:00:00', MINUTE: '%Y-%m-%d %H:%i:00', SECOND: '%Y-%m-%d %H:%i:%s' }[v[0]]}') AS DATETIME)`,
    DATE: () => 'DATE($1)', LAST_DAY: () => 'LAST_DAY($1)', POS: () => 'LOCATE($1, $2)',
    SPLIT: (v) => (v[2] === 1 ? 'SUBSTRING_INDEX($1, $2, 1)' : "CASE WHEN (CHAR_LENGTH($1) - CHAR_LENGTH(REPLACE($1, $2, ''))) / CHAR_LENGTH($2) >= $3 - 1 THEN SUBSTRING_INDEX(SUBSTRING_INDEX($1, $2, $3), $2, -1) ELSE '' END"),
    CAT: (v, n) => `CONCAT(${each(n, ', ')})`, CATS: (v, n) => `CONCAT(${each(n, ', ', (i) => (v[i - 1] === undefined ? `COALESCE($${i}, '')` : `$${i}`))})`,
    INT: () => 'CAST($1 AS SIGNED)', IDIV: () => 'TRUNCATE($1 / $2, 0)', AUTO: PG.AUTO, COALESCE: PG.COALESCE, LIT: (v) => `CAST($1 AS ${v[1] === 'DATE' ? 'DATE' : 'DATETIME'})`,
    REGEX: (v) => `REGEXP_LIKE($1, $2, '${v[2]}')`, TEXT: () => 'CAST($1 AS CHAR)', REGREP: (v) => `REGEXP_REPLACE($1, $2, $3, 1, ${v[3] === 'all' ? 0 : 1}, '${v[4]}')`, CUT: () => 'TRUNCATE($1, 0)', UTC: () => '(UTC_TIMESTAMP())',
    JOIN: (v, n, t) => `GROUP_CONCAT(${v[4] ?? ''}$1${n > 2 && t[2] !== 'none' ? ` ORDER BY $3${v[3]}` : ''} SEPARATOR $2)`,
  },
  tsql: {
    FMT: fmt('tsql', (f) => `FORMAT($1, ${f})`), ADD: (v, n, t) => `DATEADD(${v[2]}, $2, ${t[0] === 'date' && SECONDS[v[2]] < 86400 ? 'CAST($1 AS DATETIME2)' : '$1'})`, DIFF: (v) => `DATEDIFF(${v[0]}, $2, $3)`,
    ELAPSED: (v) => (SECONDS[v[0]] ? `DATEDIFF(SECOND, $2, $3) / ${SECONDS[v[0]]}` : v[0] === 'MONTH' ? 'DATEDIFF(MONTH, $2, $3) - CASE WHEN DATEADD(MONTH, DATEDIFF(MONTH, $2, $3), $2) > $3 THEN 1 ELSE 0 END'
      : v[0] === 'YEAR' ? 'DATEDIFF(YEAR, $2, $3) - CASE WHEN DATEADD(YEAR, DATEDIFF(YEAR, $2, $3), $2) > $3 THEN 1 ELSE 0 END' : undefined),
    SECS: () => 'DATEDIFF(SECOND, $2, $1)', PART: (v) => ({ DOW: '(DATEPART(WEEKDAY, $2) + @@DATEFIRST - 1) % 7', DOY: 'DATEPART(DAYOFYEAR, $2)', EPOCH: "DATEDIFF_BIG(SECOND, '1970-01-01', $2)", WEEK: 'DATEPART(ISO_WEEK, $2)' })[v[0]] ?? `DATEPART(${v[0]}, $2)`,
    TRUNC: (v) => ({ DAY: 'CAST($2 AS DATE)', WEEK: 'DATEADD(DAY, -(DATEDIFF(DAY, 0, $2) % 7), CAST($2 AS DATE))', MONTH: 'DATEFROMPARTS(YEAR($2), MONTH($2), 1)', YEAR: 'DATEFROMPARTS(YEAR($2), 1, 1)', SECOND: undefined })[v[0]] ?? (v[0] === 'SECOND' ? undefined : `DATEADD(${v[0]}, DATEDIFF(${v[0]}, 0, $2), 0)`),
    DATE: () => 'CAST($1 AS DATE)', LAST_DAY: () => 'EOMONTH($1)', POS: () => 'CHARINDEX($1, $2)',
    SPLIT: (v) => (v[2] === 1 ? 'LEFT($1, CHARINDEX($2, $1 + $2) - 1)' : typeof v[2] === 'number' ? `COALESCE(JSON_VALUE('["' + REPLACE(STRING_ESCAPE($1, 'json'), $2, '","') + '"]', '$[${v[2] - 1}]'), '')` : undefined),
    // + adds numbers, so whatever is not plainly text is made text.
    CAT: (v, n, t) => each(n, ' + ', (i) => (t[i - 1] === 'text' ? `$${i}` : `CAST($${i} AS NVARCHAR(MAX))`)), CATS: (v, n) => `CONCAT(${each(n, ', ')})`,
    INT: (v, n, t) => (t[0] === 'bool' ? 'CAST($1 AS INT)' : 'CAST(ROUND($1, 0) AS INTEGER)'), IDIV: () => 'CAST($1 / $2 AS BIGINT)', AUTO: PG.AUTO, COALESCE: PG.COALESCE, LIT: (v) => `CAST($1 AS ${v[1] === 'DATE' ? 'DATE' : 'DATETIME2'})`,
    TEXT: () => 'CAST($1 AS NVARCHAR(MAX))', CUT: () => 'ROUND($1, 0, 1)', UTC: () => 'SYSUTCDATETIME()', FN: { LPAD: 'CASE WHEN LEN($1) >= $2 THEN LEFT($1, $2) WHEN $1 IS NOT NULL THEN RIGHT(CONCAT(REPLICATE($3, $2), $1), $2) END', RPAD: 'CASE WHEN $1 IS NOT NULL THEN LEFT(CONCAT($1, REPLICATE($3, $2)), $2) END' },
    JOIN: (v, n, t) => (v[4] ? `(SELECT STRING_AGG(v_, $2) WITHIN GROUP (ORDER BY ${t[0] === 'text' || t[0] === undefined ? 'v_' : 'CAST(v_ AS FLOAT)'}${v[3]}) FROM (SELECT DISTINCT value AS v_ FROM OPENJSON('["' + STRING_AGG(STRING_ESCAPE(CAST($1 AS NVARCHAR(MAX)), 'json'), '","') + '"]')) AS d_)` : `STRING_AGG($1, $2)${n > 2 ? ` WITHIN GROUP (ORDER BY $3${v[3]})` : ''}`),
  },
  sqlite: {
    FMT: (v) => sqliteFormat(unpack(v[1])),
    ADD: (v) => { const end = SECONDS[v[2]] ? '' : ", 'floor'"; return typeof v[1] === 'number' ? `DATETIME($1, '${v[1] < 0 ? '' : '+'}${v[1]} ${lower(v[2])}s'${end})` : `DATETIME($1, $2 || ' ${lower(v[2])}s'${end})`; },
    DIFF: (v, n, t) => ({ DAY: `CAST(JULIANDAY(${t[2] === 'date' ? '$3' : 'DATE($3)'}) - JULIANDAY(${t[1] === 'date' ? '$2' : 'DATE($2)'}) AS INTEGER)`, YEAR: "STRFTIME('%Y', $3) - STRFTIME('%Y', $2)", MONTH: months((x) => `STRFTIME('%Y', ${x})`, (x) => `STRFTIME('%m', ${x})`), SECOND: "STRFTIME('%s', $3) - STRFTIME('%s', $2)",
      HOUR: "(STRFTIME('%s', STRFTIME('%Y-%m-%d %H:00:00', $3)) - STRFTIME('%s', STRFTIME('%Y-%m-%d %H:00:00', $2))) / 3600", MINUTE: "(STRFTIME('%s', STRFTIME('%Y-%m-%d %H:%M:00', $3)) - STRFTIME('%s', STRFTIME('%Y-%m-%d %H:%M:00', $2))) / 60" })[v[0]],
    ELAPSED: (v) => (SECONDS[v[0]] ? `(STRFTIME('%s', $3) - STRFTIME('%s', $2)) / ${SECONDS[v[0]]}` : v[0] === 'MONTH' ? `${months((x) => `STRFTIME('%Y', ${x})`, (x) => `STRFTIME('%m', ${x})`)} - (STRFTIME('%d %H:%M:%S', $3) < STRFTIME('%d %H:%M:%S', $2))`
      : v[0] === 'YEAR' ? "STRFTIME('%Y', $3) - STRFTIME('%Y', $2) - (STRFTIME('%m-%d %H:%M:%S', $3) < STRFTIME('%m-%d %H:%M:%S', $2))" : undefined),
    SECS: () => "STRFTIME('%s', $1) - STRFTIME('%s', $2)",
    PART: (v) => { const f = { YEAR: '%Y', MONTH: '%m', DAY: '%d', HOUR: '%H', MINUTE: '%M', SECOND: '%S', DOW: '%w', DOY: '%j', EPOCH: '%s', WEEK: '%V' }[v[0]]; return f ? `CAST(STRFTIME('${f}', $2) AS INTEGER)` : v[0] === 'QUARTER' ? "(CAST(STRFTIME('%m', $2) AS INTEGER) + 2) / 3" : undefined; },
    TRUNC: (v) => ({ DAY: 'DATE($2)', WEEK: "DATE($2, 'weekday 0', '-6 days')", QUARTER: "DATE($2, 'start of month', '-' || ((STRFTIME('%m', $2) - 1) % 3) || ' months')", MONTH: "DATE($2, 'start of month')", YEAR: "DATE($2, 'start of year')", HOUR: "STRFTIME('%Y-%m-%d %H:00:00', $2)", MINUTE: "STRFTIME('%Y-%m-%d %H:%M:00', $2)", SECOND: "STRFTIME('%Y-%m-%d %H:%M:%S', $2)" })[v[0]],
    DATE: (v, n, t) => (t[0] === 'date' ? '$1' : 'DATE($1)'), LAST_DAY: () => "DATE($1, 'start of month', '+1 month', '-1 day')", POS: () => 'INSTR($2, $1)',
    SPLIT: (v) => (typeof v[2] === 'number' ? `COALESCE(JSON_EXTRACT('[' || REPLACE(JSON_QUOTE($1), $2, '","') || ']', '$[${v[2] - 1}]'), '')` : undefined),
    CAT: (v, n) => each(n, ' || '), CATS: (v, n) => each(n, ' || ', (i) => (v[i - 1] === undefined ? `COALESCE($${i}, '')` : `$${i}`)),
    INT: () => 'CAST(ROUND($1) AS INTEGER)', IDIV: () => 'CAST($1 / $2 AS INTEGER)', AUTO: PG.AUTO, COALESCE: PG.COALESCE, LIT: () => '$1', TEXT: () => 'CAST($1 AS TEXT)', CUT: () => 'CAST($1 AS INTEGER)', UTC: () => 'CURRENT_TIMESTAMP',
    FN: { LEFT: 'SUBSTR($1, 1, $2)', RIGHT: 'SUBSTR($1, -$2)', REVERSE: "(WITH RECURSIVE places(at_) AS (SELECT 1 UNION ALL SELECT at_ + 1 FROM places WHERE at_ < LENGTH($1)) SELECT GROUP_CONCAT(SUBSTR($1, at_, 1), '' ORDER BY at_ DESC) FROM places)", REPEAT: "REPLACE(HEX(ZEROBLOB($2)), '00', $1)", LPAD: "CASE WHEN LENGTH($1) >= $2 THEN SUBSTR($1, 1, $2) ELSE SUBSTR(REPLACE(HEX(ZEROBLOB($2)), '00', $3), 1, $2 - LENGTH($1)) || $1 END", RPAD: "SUBSTR($1 || REPLACE(HEX(ZEROBLOB($2)), '00', $3), 1, $2)" },
    JOIN: (v, n, t) => (v[4] ? ((all) => (v[1] === ',' ? all : `REPLACE(${all}, ',', $2)`))(`GROUP_CONCAT(DISTINCT $1${n > 2 && t[2] !== 'none' ? ` ORDER BY $3${v[3]}` : ''})`) : `GROUP_CONCAT($1, $2${n > 2 && t[2] !== 'none' ? ` ORDER BY $3${v[3]}` : ''})`),
  },
  duckdb: {
    ...PG, FMT: fmt('duckdb', (f) => `STRFTIME($1, ${f})`), PARSE: (v) => `STRPTIME($1, ${quoted(writeFormat(unpack(v[1]), 'duckdb'))})`,
    ADD: (v) => (typeof v[1] === 'number' ? `$1 ${v[1] < 0 ? '-' : '+'} INTERVAL '${Math.abs(v[1])}' ${v[2]}` : `$1 + $2 * INTERVAL '1' ${v[2]}`),
    DIFF: (v) => `DATE_DIFF('${lower(v[0])}', CAST($2 AS TIMESTAMP), CAST($3 AS TIMESTAMP))`, ELAPSED: (v) => `DATE_SUB('${lower(v[0])}', CAST($2 AS TIMESTAMP), CAST($3 AS TIMESTAMP))`, SECS: () => "DATE_DIFF('second', CAST($2 AS TIMESTAMP), CAST($1 AS TIMESTAMP))",
    LAST_DAY: () => 'LAST_DAY($1)', IDIV: () => 'CAST(TRUNC($1 / $2) AS BIGINT)', REGEX: (v) => `REGEXP_MATCHES($1, $2${v[2] === 'i' ? ", 'i'" : ''})`, ILIKE: (v) => `$1 ILIKE $2${v[2] ? " ESCAPE '\\'" : ''}`,
  },
  oracle: {
    FMT: fmt('oracle', (f) => `TO_CHAR($1, ${f})`), PARSE: (v) => `TO_DATE($1, ${quoted(writeFormat(unpack(v[1]), 'oracle'))})`,
    ADD: (v) => (v[2] === 'MONTH' ? 'ADD_MONTHS($1, $2)' : v[2] === 'YEAR' ? 'ADD_MONTHS($1, $2 * 12)' : `$1 + NUMTODSINTERVAL($2, '${v[2]}')`),
    DIFF: (v) => ({ DAY: 'TRUNC($3) - TRUNC($2)', MONTH: "MONTHS_BETWEEN(TRUNC($3, 'MM'), TRUNC($2, 'MM'))", YEAR: 'EXTRACT(YEAR FROM $3) - EXTRACT(YEAR FROM $2)', HOUR: "ROUND((TRUNC($3, 'HH24') - TRUNC($2, 'HH24')) * 24)", MINUTE: "ROUND((TRUNC($3, 'MI') - TRUNC($2, 'MI')) * 1440)", SECOND: 'ROUND((CAST($3 AS DATE) - CAST($2 AS DATE)) * 86400)' })[v[0]],
    ELAPSED: (v) => (SECONDS[v[0]] ? `TRUNC(ROUND((CAST($3 AS DATE) - CAST($2 AS DATE)) * 86400) / ${SECONDS[v[0]]})` : { MONTH: 'TRUNC(MONTHS_BETWEEN($3, $2))', YEAR: 'TRUNC(MONTHS_BETWEEN($3, $2) / 12)' }[v[0]]),
    SECS: () => 'ROUND((CAST($1 AS DATE) - CAST($2 AS DATE)) * 86400)',
    PART: (v) => (/^(YEAR|MONTH|DAY)$/.test(v[0]) ? `EXTRACT(${v[0]} FROM $2)` : { HOUR: "TO_NUMBER(TO_CHAR($2, 'HH24'))", MINUTE: "TO_NUMBER(TO_CHAR($2, 'MI'))", SECOND: "TO_NUMBER(TO_CHAR($2, 'SS'))", QUARTER: "TO_NUMBER(TO_CHAR($2, 'Q'))", DOY: "TO_NUMBER(TO_CHAR($2, 'DDD'))", WEEK: "TO_NUMBER(TO_CHAR($2, 'IW'))", DOW: "MOD(TRUNC($2) - DATE '1970-01-04', 7)", EPOCH: "ROUND((CAST($2 AS DATE) - DATE '1970-01-01') * 86400)" }[v[0]]),
    TRUNC: (v) => ({ DAY: 'TRUNC($2)', SECOND: 'CAST($2 AS DATE)' })[v[0]] ?? `TRUNC($2, '${{ WEEK: 'IW', MONTH: 'MM', QUARTER: 'Q', YEAR: 'YYYY', HOUR: 'HH24', MINUTE: 'MI' }[v[0]]}')`,
    DATE: () => 'TRUNC($1)', LAST_DAY: () => 'TRUNC(LAST_DAY($1))', POS: () => 'INSTR($2, $1)', CAT: (v, n) => each(n, ' || '), CATS: (v, n) => each(n, ' || '), INT: () => 'CAST($1 AS INTEGER)', IDIV: () => 'TRUNC($1 / $2)',
    FN: { LEFT: 'SUBSTR($1, 1, $2)', RIGHT: 'SUBSTR($1, -$2)', REPEAT: 'RPAD($1, LENGTH($1) * $2, $1)' }, ILIKE: (v) => `LOWER($1) LIKE LOWER($2)${v[2] ? " ESCAPE '\\'" : ''}`, TEXT: () => 'TO_CHAR($1)', REGREP: (v) => `REGEXP_REPLACE($1, $2, $3, 1, ${v[3] === 'all' ? 0 : 1}, '${v[4]}')`, REGEX: (v) => `REGEXP_LIKE($1, $2, '${v[2]}')`, CUT: PG.CUT, UTC: () => 'SYS_EXTRACT_UTC(SYSTIMESTAMP)',
    AUTO: PG.AUTO, COALESCE: PG.COALESCE, LIT: (v) => (v[1] === 'DATE' ? "TO_DATE($1, 'YYYY-MM-DD')" : `TO_TIMESTAMP($1, 'YYYY-MM-DD${v[0].length > 10 ? ' HH24:MI:SS' : ''}')`),
    JOIN: (v, n, t) => `LISTAGG(${v[4] ?? ''}$1, $2) WITHIN GROUP (ORDER BY ${n > 2 && t[2] !== 'none' ? `$3${v[3]}` : 'NULL'})`,
  },
};

/* None of these can be started here. Translating to them and back gives the
 * same rows (scripts/verify-translate.mjs), which catches a lot but cannot
 * catch a mistake made in both directions: translatable() calls them untested. */
const bySeconds = (cut, secs) => (v) => SECONDS[v[0]] && cut(`${secs} / ${SECONDS[v[0]]}`);
const nullless = (v, n, join, wrap = (x) => x) => each(n, join, (i) => (v[i - 1] === undefined ? `COALESCE(${wrap(`$${i}`)}, '')` : `$${i}`));
const asText = (type) => (v, n, t, join) => each(n, join, (i) => (t[i - 1] === 'text' ? `$${i}` : `CAST($${i} AS ${type})`));
const within = (v, n, t) => `LISTAGG(${v[4] ?? ''}$1, $2)${n > 2 && t[2] !== 'none' ? ` WITHIN GROUP (ORDER BY $3${v[3]})` : ''}`;
const caseless = (make) => (v) => make(v[2] === 'i' ? (v[1] === undefined ? "CONCAT('(?i)', $2)" : quoted(`(?i)${v[1]}`)) : '$2');
Object.assign(TARGET, {
  snowflake: {
    BUCKET: (v) => (v[2] ? undefined : `TIME_SLICE($1, ${v[1]}, 'SECOND')`),
    FMT: fmt('snowflake', (f) => `TO_CHAR($1, ${f})`), PARSE: (v) => `TO_${v[2]}($1, ${quoted(writeFormat(unpack(v[1]), 'snowflake'))})`, ADD: (v) => `DATEADD(${v[2]}, $2, $1)`, DIFF: (v) => `DATEDIFF(${v[0]}, $2, $3)`,
    ELAPSED: (v) => bySeconds((x) => `TRUNC(${x})`, 'DATEDIFF(SECOND, $2, $3)')(v) ?? { MONTH: 'TRUNC(MONTHS_BETWEEN($3, $2))', YEAR: 'TRUNC(MONTHS_BETWEEN($3, $2) / 12)' }[v[0]], SECS: () => 'DATEDIFF(SECOND, $2, $1)',
    PART: (v) => ({ DOW: 'DAYOFWEEK($2)', DOY: 'DAYOFYEAR($2)', EPOCH: 'DATE_PART(EPOCH_SECOND, $2)' })[v[0]] ?? `EXTRACT(${v[0]} FROM $2)`, TRUNC: (v) => `DATE_TRUNC('${v[0]}', $2)`, DATE: PG.DATE, LAST_DAY: () => 'LAST_DAY($1)', POS: () => 'CHARINDEX($1, $2)', SPLIT: PG.SPLIT,
    CAT: PG.CAT, CATS: (v, n) => nullless(v, n, ' || '), INT: PG.INT, IDIV: () => 'CAST(($1 - MOD($1, $2)) / $2 AS INTEGER)', COALESCE: PG.COALESCE, LIT: PG.LIT, JOIN: within, ILIKE: PG.ILIKE, REGEX: (v) => `REGEXP_INSTR($1, $2, 1, 1, 0, '${v[2]}') > 0`, CUT: PG.CUT, UTC: () => 'SYSDATE()',
  },
  redshift: {
    BUCKET: (v) => { const n = v[2] ? `FLOOR((EXTRACT(EPOCH FROM $1) - ${v[2]}) / ${v[1]}) * ${v[1]} + ${v[2]}` : `FLOOR(EXTRACT(EPOCH FROM $1) / ${v[1]}) * ${v[1]}`; return `TIMESTAMP '1970-01-01 00:00:00' + (${n}) * INTERVAL '1 SECOND'`; },
    ...PG, AUTO: undefined, ADD: (v) => `DATEADD(${v[2]}, $2, $1)`, DIFF: (v) => `DATEDIFF(${v[0]}, $2, $3)`, SECS: () => 'DATEDIFF(SECOND, $2, $1)', ELAPSED: (v) => bySeconds((x) => `TRUNC(${x})`, 'DATEDIFF(SECOND, $2, $3)')(v) ?? { MONTH: 'TRUNC(MONTHS_BETWEEN($3, $2))', YEAR: 'TRUNC(MONTHS_BETWEEN($3, $2) / 12)' }[v[0]],
    LAST_DAY: () => 'LAST_DAY($1)', CATS: (v, n) => nullless(v, n, ' || '), JOIN: within, IDIV: () => 'TRUNC($1 / $2)', UTC: () => 'GETDATE()',
  },
  bigquery: {
    BUCKET: (v) => (v[2] || 86400 % v[1] ? undefined : `DATETIME_BUCKET(CAST($1 AS DATETIME), INTERVAL ${v[1]} SECOND)`),
    FMT: fmt('bigquery', (f) => `FORMAT_DATETIME(${f}, CAST($1 AS DATETIME))`), PARSE: (v) => `PARSE_${v[2] === 'DATE' ? 'DATE' : 'DATETIME'}(${quoted(writeFormat(unpack(v[1]), 'bigquery'))}, $1)`, ADD: (v) => `DATETIME_ADD(CAST($1 AS DATETIME), INTERVAL $2 ${v[2]})`,
    DIFF: (v) => `DATETIME_DIFF(CAST($3 AS DATETIME), CAST($2 AS DATETIME), ${v[0]})`, ELAPSED: (v) => SECONDS[v[0]] && `DIV(DATETIME_DIFF(CAST($3 AS DATETIME), CAST($2 AS DATETIME), SECOND), ${SECONDS[v[0]]})`, SECS: () => 'DATETIME_DIFF(CAST($1 AS DATETIME), CAST($2 AS DATETIME), SECOND)',
    PART: (v) => ({ DOW: "CAST(FORMAT_DATETIME('%w', CAST($2 AS DATETIME)) AS INT64)", DOY: "CAST(FORMAT_DATETIME('%j', CAST($2 AS DATETIME)) AS INT64)", WEEK: 'EXTRACT(ISOWEEK FROM $2)', EPOCH: "DATETIME_DIFF(CAST($2 AS DATETIME), CAST('1970-01-01' AS DATETIME), SECOND)" })[v[0]] ?? `EXTRACT(${v[0]} FROM $2)`,
    TRUNC: (v) => `DATETIME_TRUNC(CAST($2 AS DATETIME), ${v[0] === 'WEEK' ? 'ISOWEEK' : v[0]})`, DATE: PG.DATE, LAST_DAY: () => 'LAST_DAY(CAST($1 AS DATE))', POS: () => 'STRPOS($2, $1)', SPLIT: (v) => (typeof v[2] === 'number' ? `COALESCE(SPLIT($1, $2)[SAFE_OFFSET(${v[2] - 1})], '')` : undefined),
    CAT: (v, n, t) => `CONCAT(${asText('STRING')(v, n, t, ', ')})`, CATS: (v, n) => `CONCAT(${nullless(v, n, ', ', (x) => `CAST(${x} AS STRING)`)})`, INT: () => 'CAST($1 AS INT64)', IDIV: PG.IDIV, COALESCE: PG.COALESCE, LIT: (v) => `CAST($1 AS ${v[1] === 'DATE' ? 'DATE' : 'DATETIME'})`,
    JOIN: (v, n, t) => `STRING_AGG(${v[4] ?? ''}${t[0] === 'text' ? '$1' : 'CAST($1 AS STRING)'}, $2${n > 2 && t[2] !== 'none' ? ` ORDER BY $3${v[3]}` : ''})`, ILIKE: () => 'LOWER($1) LIKE LOWER($2)', REGEX: caseless((p) => `REGEXP_CONTAINS($1, ${p})`), CUT: PG.CUT, UTC: () => 'CURRENT_DATETIME()',
  },
  databricks: {
    BUCKET: (v) => { const n = v[2] ? `FLOOR((UNIX_TIMESTAMP($1) - ${v[2]}) / ${v[1]}) * ${v[1]} + ${v[2]}` : `FLOOR(UNIX_TIMESTAMP($1) / ${v[1]}) * ${v[1]}`; return `TIMESTAMP_SECONDS(${n})`; },
    FMT: fmt('databricks', (f) => `DATE_FORMAT($1, ${f})`), PARSE: (v) => `TO_${v[2]}($1, ${quoted(writeFormat(unpack(v[1]), 'databricks'))})`, ADD: (v) => `DATEADD(${v[2]}, $2, $1)`,
    DIFF: (v) => ({ DAY: 'DATEDIFF($3, $2)', YEAR: 'YEAR($3) - YEAR($2)', MONTH: months((x) => `YEAR(${x})`, (x) => `MONTH(${x})`) })[v[0]] ?? (SECONDS[v[0]] && `CAST((UNIX_TIMESTAMP(DATE_TRUNC('${v[0]}', $3)) - UNIX_TIMESTAMP(DATE_TRUNC('${v[0]}', $2))) / ${SECONDS[v[0]]} AS BIGINT)`),
    ELAPSED: (v) => bySeconds((x) => `CAST(${x} AS BIGINT)`, '(UNIX_TIMESTAMP($3) - UNIX_TIMESTAMP($2))')(v) ?? { MONTH: 'CAST(MONTHS_BETWEEN($3, $2) AS INTEGER)', YEAR: 'CAST(MONTHS_BETWEEN($3, $2) / 12 AS INTEGER)' }[v[0]], SECS: () => 'UNIX_TIMESTAMP($1) - UNIX_TIMESTAMP($2)',
    PART: (v) => ({ DOW: 'DAYOFWEEK($2) - 1', DOY: 'DAYOFYEAR($2)', EPOCH: 'UNIX_TIMESTAMP($2)' })[v[0]] ?? `EXTRACT(${v[0]} FROM $2)`, TRUNC: (v) => `DATE_TRUNC('${v[0]}', $2)`, DATE: PG.DATE, LAST_DAY: () => 'LAST_DAY($1)', POS: () => 'LOCATE($1, $2)', SPLIT: PG.SPLIT,
    CAT: (v, n) => `CONCAT(${each(n, ', ')})`, CATS: (v, n) => `CONCAT(${nullless(v, n, ', ')})`, INT: () => 'CAST(ROUND($1) AS INTEGER)', IDIV: () => 'CAST($1 / $2 AS BIGINT)', COALESCE: PG.COALESCE, LIT: PG.LIT, JOIN: within, ILIKE: PG.ILIKE, REGEX: caseless((p) => `REGEXP_LIKE($1, ${p})`), CUT: () => 'CAST($1 AS BIGINT)', UTC: () => 'CURRENT_TIMESTAMP()',
  },
  trino: {
    BUCKET: (v) => { const n = v[2] ? `FLOOR((TO_UNIXTIME($1) - ${v[2]}) / ${v[1]}) * ${v[1]} + ${v[2]}` : `FLOOR(TO_UNIXTIME($1) / ${v[1]}) * ${v[1]}`; return `CAST(FROM_UNIXTIME(${n}, 'UTC') AS TIMESTAMP)`; },
    FMT: fmt('trino', (f) => `DATE_FORMAT($1, ${f})`), PARSE: (v) => (v[2] === 'DATE' ? `CAST(DATE_PARSE($1, ${quoted(writeFormat(unpack(v[1]), 'trino'))}) AS DATE)` : `DATE_PARSE($1, ${quoted(writeFormat(unpack(v[1]), 'trino'))})`), ADD: (v) => `DATE_ADD('${lower(v[2])}', $2, $1)`,
    DIFF: (v) => `DATE_DIFF('${lower(v[0])}', DATE_TRUNC('${lower(v[0])}', CAST($2 AS TIMESTAMP)), DATE_TRUNC('${lower(v[0])}', CAST($3 AS TIMESTAMP)))`, ELAPSED: (v) => `DATE_DIFF('${lower(v[0])}', CAST($2 AS TIMESTAMP), CAST($3 AS TIMESTAMP))`, SECS: () => "DATE_DIFF('second', CAST($2 AS TIMESTAMP), CAST($1 AS TIMESTAMP))",
    PART: (v) => ({ DOW: 'DAY_OF_WEEK($2) % 7', DOY: 'DAY_OF_YEAR($2)', EPOCH: 'TO_UNIXTIME($2)' })[v[0]] ?? `EXTRACT(${v[0]} FROM $2)`, TRUNC: PG.TRUNC, DATE: PG.DATE, LAST_DAY: () => 'LAST_DAY_OF_MONTH($1)', POS: () => 'STRPOS($2, $1)', SPLIT: () => "COALESCE(SPLIT_PART($1, $2, $3), '')",
    CAT: (v, n, t) => asText('VARCHAR')(v, n, t, ' || '), CATS: (v, n) => nullless(v, n, ' || ', (x) => `CAST(${x} AS VARCHAR)`), INT: PG.INT, IDIV: () => 'CAST(TRUNCATE($1 / $2) AS BIGINT)', COALESCE: PG.COALESCE, LIT: PG.LIT, JOIN: (v, n, t) => `ARRAY_JOIN(ARRAY_AGG(${v[4] ?? ''}$1${n > 2 && t[2] !== 'none' ? ` ORDER BY $3${v[3]}` : ''}), $2)`,
    ILIKE: () => 'LOWER($1) LIKE LOWER($2)', REGEX: caseless((p) => `REGEXP_LIKE($1, ${p})`), CUT: () => 'TRUNCATE($1)', UTC: PG.UTC,
  },
  clickhouse: {
    BUCKET: (v) => (v[2] ? undefined : `toStartOfInterval($1, INTERVAL ${v[1]} SECOND)`),
    FMT: fmt('clickhouse', (f) => `formatDateTime($1, ${f})`), ADD: (v) => `$1 + INTERVAL $2 ${v[2]}`, DIFF: (v) => `dateDiff('${lower(v[0])}', $2, $3)`, ELAPSED: (v) => `age('${lower(v[0])}', $2, $3)`, SECS: () => "dateDiff('second', $2, $1)",
    PART: (v) => ({ DOW: 'toDayOfWeek($2) % 7', DOY: 'toDayOfYear($2)', EPOCH: 'toUnixTimestamp($2)', WEEK: 'toISOWeek($2)' })[v[0]] ?? `EXTRACT(${v[0]} FROM $2)`, TRUNC: (v) => ({ YEAR: 'toStartOfYear($2)', QUARTER: 'toStartOfQuarter($2)', MONTH: 'toStartOfMonth($2)', WEEK: 'toMonday($2)', DAY: 'toStartOfDay($2)', HOUR: 'toStartOfHour($2)', MINUTE: 'toStartOfMinute($2)', SECOND: 'toStartOfSecond($2)' })[v[0]],
    DATE: () => 'toDate($1)', LAST_DAY: () => 'toLastDayOfMonth($1)', POS: () => 'position($2, $1)', SPLIT: () => 'splitByString($2, $1)[$3]', CAT: (v, n) => `concat(${each(n, ', ')})`, CATS: (v, n) => `concat(${nullless(v, n, ', ', (x) => `toString(${x})`)})`, INT: () => 'toInt64(round($1))', IDIV: () => 'intDiv($1, $2)', COALESCE: PG.COALESCE,
    LIT: (v) => (v[1] === 'DATE' ? 'toDate($1)' : "toDateTime($1)"), JOIN: (v, n, t) => (n > 2 && t[2] !== 'none' ? undefined : `arrayStringConcat(${v[4] ? 'groupUniqArray' : 'groupArray'}($1), $2)`), ILIKE: PG.ILIKE, REGEX: caseless((p) => `match($1, ${p})`), CUT: () => 'trunc($1)', UTC: () => "now('UTC')",
  },
});
for (const [d, all] of Object.entries(WORDS)) TARGET[d] = { ...TARGET[d], ...all };
const FAMILY = { mssql: 'tsql', fabric: 'tsql', mariadb: 'mysql', tidb: 'mysql', singlestore: 'mysql', doris: 'mysql', starrocks: 'mysql', cockroachdb: 'postgresql', materialize: 'postgresql', risingwave: 'postgresql', presto: 'trino', athena: 'trino', spark: 'databricks', hive: 'databricks' };
/** What stands in for a dialect when the parser refuses a query in it. */
const NEAREST = { vertica: 'postgresql', hana: 'generic' };
/** Whether functions and dates are translated too, or only the grammar. */
export const hasRules = (dialect) => !!TARGET[FAMILY[dialect] ?? dialect];
const LABELS = { postgresql: 'PostgreSQL', mysql: 'MySQL', tsql: 'SQL Server', sqlite: 'SQLite', duckdb: 'DuckDB', oracle: 'Oracle', snowflake: 'Snowflake', bigquery: 'BigQuery', databricks: 'Databricks', trino: 'Trino', clickhouse: 'ClickHouse', redshift: 'Redshift', vertica: 'Vertica', hana: 'SAP HANA' };
const label = (d) => LABELS[d] ?? d;

/* ── whole statements ────────────────────────────────────────────────────── */

/** ROWNUM <= n in a WHERE becomes a limit; anywhere else it is a row number. */
function rownum(n, say) {
  const isRow = (x) => x?.pseudocolumn?.kind === 'Rownum';
  const first = (x) => {
    const k = kind(x);
    if (k === 'lte' && isRow(x.lte.left)) return value(x.lte.right);
    if (k === 'lt' && isRow(x.lt.left)) return value(x.lt.right) - 1;
    if (k === 'eq' && isRow(x.eq.left) && value(x.eq.right) === 1) return 1;
    return undefined;
  };
  const limited = rewrite(n, (k, b) => {
    if (k !== 'select' || !b.where_clause) return undefined;
    let limit;
    const strip = (x) => {
      if (first(x) !== undefined) { limit = first(x); return null; }
      if (kind(x) !== 'and') return x;
      const l = strip(x.and.left), r = strip(x.and.right);
      return l && r ? { and: { ...x.and, left: l, right: r } } : l ?? r;
    };
    const rest = strip(b.where_clause.this);
    if (limit === undefined || b.limit) return undefined;
    const most = { ...one2('SELECT 1 LIMIT 1').limit, this: num(limit) };
    if (b.order_by) {
      // Oracle takes the first rows and then sorts them.
      const only = b.from?.expressions.length === 1 && !b.joins?.length && b.from.expressions[0], inner = only?.subquery?.this?.select;
      if (inner && !rest && !inner.limit) return { select: { ...b, where_clause: null, from: { ...b.from, expressions: [{ subquery: { ...only.subquery, this: { select: { ...inner, limit: most } } } }] } } };
      if (only?.table) {
        const shell = one2('SELECT * FROM (SELECT 1) AS q'), q = shell.from.expressions[0].subquery;
        return { select: { ...b, where_clause: null, from: { ...b.from, expressions: [{ subquery: { ...q, alias: only.table.alias ?? only.table.name, this: { select: { ...shell, from: b.from, where_clause: rest ? { ...b.where_clause, this: rest } : null, limit: most } } } }] } } };
      }
      say('Oracle takes the first rows and then sorts them; the translation sorts first. Put the ORDER BY inside a subquery in Oracle if that is what was meant.');
    }
    return { select: { ...b, where_clause: rest ? { ...b.where_clause, this: rest } : null, limit: most } };
  });
  return rewrite(limited, (k, b, whole) => (isRow(whole) ? one('ROW_NUMBER() OVER (ORDER BY (SELECT NULL))', 'postgresql') : undefined));
}
const one2 = (sql) => parse(sql, 'postgresql')[0].select;

/** COUNT(*) FILTER (WHERE x) → COUNT(CASE WHEN x THEN 1 END) */
const NO_FILTER = new Set(['mysql', 'tsql', 'oracle', 'snowflake', 'bigquery', 'redshift']);
/** SQL Server and Oracle have no yes/no values outside a condition, and take no column for one. */
const yesNoValues = (k, b) => {
  // Standing as a condition, a column of a type not known here is a yes/no too.
  const yes = (x) => fill(typeOf(x) === 'bool' ? '$1 = 1' : '$1 <> 0', 'postgresql', [x]);
  const truth = (x) => (typeOf(x) !== 'bool' || ['column', 'boolean', 'alias', 'paren', 'cast', 'try_cast', 'case', 'function', 'min', 'max'].includes(kind(x)) && !/^XQ_(REGEX|ILIKE|ISNUM)$/.test(name(x)) ? x : fill(`CASE WHEN $1 THEN 1 ${['is_null', 'exists'].includes(kind(x)) ? 'ELSE 0' : 'WHEN NOT $1 THEN 0'} END`, 'postgresql', [x]));
  const test = (x) => (!x ? x : kind(x) === 'column' ? yes(x) : kind(x) === 'boolean' ? fill(x.boolean.value ? '1 = 1' : '1 = 0', 'postgresql', []) : ['and', 'or'].includes(kind(x)) ? { [kind(x)]: { ...x[kind(x)], left: test(x[kind(x)].left), right: test(x[kind(x)].right) } } : ['not', 'paren'].includes(kind(x)) ? { [kind(x)]: { ...x[kind(x)], this: test(x[kind(x)].this) } } : x);
  if (k === 'function' && (name({ function: b }) === 'XQ_LIST' && /^D?F/.test(value(b.args[1])) || (name({ function: b }) === 'XQ_OBJ' && b.args[2]))) return { function: { ...b, args: b.args.map((x, i) => (i === 2 ? test(x) : x)) } };
  if (k === 'function' && name({ function: b }) === 'XQ_COALESCE') return { function: { ...b, args: b.args.map(truth) } };
  if (k === 'coalesce') return { coalesce: { ...b, expressions: b.expressions.map(truth) } };
  // running = (speed > 100): a condition is no value there.
  if ((k === 'eq' || k === 'neq') && [b.left, b.right].every((x) => typeOf(x) === 'bool')) { const open = (x) => (kind(x) === 'paren' ? open(x.paren.this) : x); return { [k]: { ...b, left: truth(open(b.left)), right: truth(open(b.right)) } }; }
  if (k === 'window_function' && b.over?.order_by?.length) return { window_function: { ...b, over: { ...b.over, order_by: b.over.order_by.map((o) => ({ ...o, this: truth(o.this) })) } } };
  if (k === 'case' && !b.operand) return { case: { ...b, whens: b.whens.map(([c, v]) => [test(c), truth(v)]) } };
  if (b.where_clause) b = { ...b, where_clause: { ...b.where_clause, this: test(b.where_clause.this) } };
  if (k === 'update' || k === 'delete') return { [k]: b };
  if (k !== 'select') return undefined;
  if (b.joins?.some((j) => j.on)) b = { ...b, joins: b.joins.map((j) => ({ ...j, on: test(j.on) })) };
  return { select: { ...b, expressions: b.expressions.map((x) => (x.alias ? { alias: { ...x.alias, this: truth(x.alias.this) } } : truth(x))), order_by: b.order_by && { ...b.order_by, expressions: b.order_by.expressions.map((o) => ({ ...o, this: truth(o.this) })) } } };
};
const filtered = (k, b) => {
  if (!b.filter || b.distinct) return undefined;
  const arg = b.star ? num(1) : b.this ?? b.args?.[0];
  if (!arg) return undefined;
  const only = fill('CASE WHEN $1 THEN $2 END', 'postgresql', [b.filter, arg]);
  return { [k]: b.args ? { ...b, filter: null, args: [only, ...b.args.slice(1)] } : { ...b, filter: null, star: false, this: only } };
};

/** NULLS LAST, or the CASE that stands in for it, has nothing to do where a value is never empty. */
const neverEmpty = (must) => (k, b) => {
  // `required` columns are never empty in their table; past an outer join or a subquery that is not known.
  const plain = k === 'select' && b.from?.expressions.every((x) => x.table) && (b.joins ?? []).every((j) => j.this.table && !/Left|Right|Full|Outer/.test(j.kind));
  const full = (x) => ['literal', 'count', 'is_null', 'exists', 'row_number', 'rank', 'dense_rank'].includes(kind(x)) || /^COUNT_BIG$/i.test(name(x))
    || (kind(x) === 'column' && plain && must.has(x.column.name.name.toLowerCase()))
    || (kind(x) === 'coalesce' && !!x.coalesce.expressions.at(-1).literal) || (kind(x) === 'window_function' && full(x.window_function.this))
    || (kind(x) === 'paren' && full(x.paren.this)) || (kind(x) === 'case' && !!x.case.else_ && full(x.case.else_) && x.case.whens.every(([, v]) => full(v)));
  // SQL Server takes no column twice, and the second time never decides anything.
  const tidy = (list) => list.filter((o, i) => list.findIndex((x) => shape(x.this) === shape(o.this)) === i).filter((o) => { const c = o.this.case; return !(c?.whens.length === 1 && c.whens[0][0].is_null && full(c.whens[0][0].is_null.this) && value(c.whens[0][1]) === 1); })
    .map((o) => (full(o.this) && typeof o.nulls_first === 'boolean' ? { ...o, nulls_first: null } : o));
  if (k === 'select' && b.order_by) return { select: { ...b, order_by: { ...b.order_by, expressions: tidy(b.order_by.expressions) } } };
  if (k === 'window_function' && b.over?.order_by?.length) return { window_function: { ...b, over: { ...b.over, order_by: tidy(b.over.order_by) } } };
  return undefined;
};

/** MySQL has no NULLS LAST; the CASE that stands in for it may not sit over a grouped expression, but may use its name. */
function mysqlOrder(k, b) {
  if (k !== 'select' || !b.order_by) return undefined;
  const names = new Map(b.expressions.filter((e) => e.alias).map((e) => [shape(e.alias.this), e.alias.alias]));
  const swap = (n) => {
    if (Array.isArray(n)) return n.map(swap);
    if (!n || typeof n !== 'object') return n;
    const as = !n.column && !n.literal && names.get(shape(n));
    return as ? { column: { ...one('a', 'mysql').column, name: as } } : Object.fromEntries(Object.entries(n).map(([key, v]) => [key, swap(v)]));
  };
  // `SUM(value) AS value`: inside an expression the name means the column, not the total.
  const totals = new Map(b.expressions.filter((e) => e.alias && holdsColumn(e.alias.this, e.alias.alias.name) && kind(e.alias.this) !== 'column').map((e) => [lowerName(e.alias.alias), e.alias.this]));
  // Grouped by a formula that has the name of a column, that name is no longer the group for it.
  const groups = (b.group_by?.expressions ?? []).map((g) => shape((g.literal && b.expressions[value(g) - 1]?.alias?.this) || g)), grouped = (e) => (e && groups.includes(shape(e)) ? fill('MIN($1)', 'mysql', [e]) : e);
  const order = swap(b.order_by);
  return { select: { ...b, order_by: { ...order, expressions: order.expressions.map((o) => (kind(o.this) === 'case' ? { ...o, this: rewrite(o.this, (x, c) => (x === 'column' && !c.table && grouped(totals.get(lowerName(c.name)))) || undefined) } : o)) } } };
}
const holdsColumn = (e, column) => { let found = false; rewrite(e, (k, c) => { found ||= k === 'column' && lowerName(c.name) === column.toLowerCase(); return undefined; }); return found; };

/** SQL Server has no upsert; MERGE is its way to say one. */
function mergeFor(b, clash, say) {
  const text = (e) => generate([{ select: { ...one2('SELECT 1'), expressions: [e] } }], 'tsql')[0].slice(7);
  const id = (x) => text({ column: { ...one('a', 'tsql').column, name: x } });
  const keys = clash.conflict_keys?.tuple?.expressions.map((e) => (e.ordered?.this ?? e).column?.name) ?? [b.columns?.[0]];
  if (!b.columns?.length || keys.some((x) => !x) || b.table.alias) return undefined;
  if (clash.duplicate) say(`SQL Server has to be told which key may collide. ${keys[0].name} was assumed.`);
  const from = b.query ? `(${generate([b.query], 'tsql')[0]})` : `(VALUES ${b.values.map((row) => `(${row.map(text).join(', ')})`).join(', ')})`;
  const side = (alias) => ({ ...one('x.a', 'tsql').column.table, name: alias });
  const right = (e) => rewrite(e, (k, c) => {
    if (k === 'function' && c.name.toUpperCase() === 'VALUES') return { column: { ...c.args[0].column, table: side('s') } };
    if (k !== 'column' || c.table?.name === 's') return undefined;
    return { column: { ...c, table: side(c.table?.name.toUpperCase() === 'EXCLUDED' ? 's' : 't') } };
  });
  const sets = clash.duplicate ? (clash.expressions.length ? clash.expressions : undefined) : clash.action?.tuple?.expressions;
  const update = sets?.map((x) => `${id(x.eq.left.identifier ?? x.eq.left.column.name)} = ${text(right(x.eq.right))}`).join(', ');
  const cols = b.columns.map(id);
  const into = generate([{ select: { ...one2('SELECT 1 FROM t'), from: { ...one2('SELECT 1 FROM t').from, expressions: [{ table: b.table }] } } }], 'tsql')[0].replace(/^.*? FROM /s, '');
  return { command: { this: `MERGE INTO ${into} WITH (HOLDLOCK) AS t USING ${from} AS s (${cols.join(', ')}) ON ${keys.map((x) => `t.${id(x)} = s.${id(x)}`).join(' AND ')}${update ? ` WHEN MATCHED${clash.where_ ? ` AND ${text(rewrite(right(clash.where_), (k, c) => (k === 'column' && lowerName(c.table) === lowerName(b.table.name) ? { column: { ...c, table: side('t') } } : undefined)))}` : ''} THEN UPDATE SET ${update}` : ''} WHEN NOT MATCHED THEN INSERT (${cols.join(', ')}) VALUES (${cols.map((c) => `s.${c}`).join(', ')});` } };
}

/** `key` is an ordinary column in one database and part of the language in the next. */
const NEVER = /^(default|excluded|values|rownum|dual|user|session_user|sysdate|null|true|false|level|row|current\w*)$/i;
function quoteReserved(n, t) {
  const words = RESERVED[t];
  if (!words) return n;
  const go = (x) => {
    if (Array.isArray(x)) return x.map(go);
    if (!x || typeof x !== 'object') return x;
    const out = {};
    for (const k in x) out[k] = k === 'data_type' ? x[k] : go(x[k]);
    return out.quoted === false && typeof out.name === 'string' && words.has(out.name.toUpperCase()) && !NEVER.test(out.name) ? { ...out, quoted: true } : out;
  };
  return go(n);
}

function statementRules(k, b, f, t, out, say, all) {
  if (k === 'ceil' && t === 'tsql') return call('CEILING', b.this);
  if (k === 'create_table') {
    const keyed = new Set((b.constraints ?? []).flatMap((c) => c.PrimaryKey?.columns ?? c.Unique?.columns ?? []).map((c) => c.name));
    // SQL Server's BIT is a yes/no; PostgreSQL's is a string of bits.
    if (f === 'tsql') b = { ...b, columns: b.columns.map((c) => (/^bit$/i.test(c.data_type?.data_type === 'custom' ? c.data_type.name : c.data_type?.data_type) ? { ...c, data_type: { data_type: 'boolean' }, default: ['postgresql', 'duckdb'].includes(t) && [0, 1].includes(value(c.default)) ? one(value(c.default) ? 'TRUE' : 'FALSE', 'postgresql') : c.default } : c)) };
    // FLOAT and REAL are eight bytes wide in these, four in the others.
    if (['tsql', 'sqlite', 'oracle'].includes(f) && t !== 'sqlite') b = { ...b, columns: b.columns.map((c) => (/^(float|real)$/i.test(c.data_type?.data_type) ? { ...c, data_type: one('CAST(1 AS DOUBLE PRECISION)', 'postgresql').cast.to } : c)) };
    if (t === 'mysql' || t === 'tsql') b = { ...b, columns: b.columns.map((c) => (c.data_type?.data_type === 'var_binary' && !c.data_type.length ? { ...c, data_type: t === 'mysql' ? { data_type: 'custom', name: 'LONGBLOB' } : { data_type: 'custom', name: 'VARBINARY(MAX)' } } : c)) };
    if (t === 'mysql') b = { ...b, columns: b.columns.map((c) => {
      const now = c.default && /^CURRENT_TIMESTAMP$|^NOW$/i.test(name(c.default) ?? kind(c.default));
      if (c.default && /^(json|json_b|blob|var_binary|text)$|text/i.test(`${c.data_type?.data_type}`) && !c.default.paren && !(c.primary_key || c.unique)) return { ...c, default: { paren: { this: c.default, trailing_comments: [] } } };
      // DATETIME holds the time as written; TIMESTAMP turns it with the time zone and ends in 2038.
      return c.data_type?.data_type === 'timestamp' && !c.data_type.timezone && f !== 'mysql' ? { ...c, data_type: { data_type: 'custom', name: c.data_type.precision && !now ? `DATETIME(${c.data_type.precision})` : 'DATETIME' } } : c;
    }) };
    if (['mysql', 'tsql'].includes(t)) b = { ...b, columns: b.columns.map((c) => {
      if (/^(text|custom)?.*(text|\(max\))/i.test(`${c.data_type?.data_type}${c.data_type?.name ?? ''}`) && (c.primary_key || c.unique || keyed.has(c.name.name))) { say(`${c.name.name} is TEXT, which cannot be a key in ${label(t)}. It became VARCHAR(255); choose the length you need.`); return { ...c, data_type: one('CAST(1 AS VARCHAR(255))', 'mysql').cast.to }; }
      return c;
    }) };
    return numbering(b, t, out, say) ?? { create_table: b };
  }
  // CHAR(20) in a CAST of MySQL is not filled up with spaces.
  // Its counts and sums are BIGINT, and SUBSTRING and REPEAT want INTEGER.
  if (t === 'postgresql' && f !== 'postgresql' && (k === 'substring' || (k === 'function' && /^(LEFT|RIGHT|REPEAT|LPAD|RPAD)$/i.test(b.name)))) {
    const whole = (x) => (x && !/^(cast|literal|neg|length|case)$/.test(kind(x)) && /"(column|sum|count|window_function)"/.test(JSON.stringify(x)) ? fill('CAST($1 AS INT)', 'postgresql', [x]) : x);
    return k === 'substring' ? { substring: { ...b, start: whole(b.start), length: whole(b.length) } } : { function: { ...b, args: b.args.map((x, i) => (i === 1 ? whole(x) : x)) } };
  }
  // As text a yes is 'true' in PostgreSQL, and 1 in these three.
  if (k === 'cast' && ['sqlite', 'mysql', 'tsql'].includes(t) && !['sqlite', 'mysql', 'tsql'].includes(f) && /char|text/.test(b.to.data_type) && typeOf(b.this) === 'bool') return fill("CASE WHEN $1 THEN 'true' WHEN NOT $1 THEN 'false' END", 'postgresql', [b.this]);
  if (k === 'cast' && f === 'mysql' && b.to.data_type === 'char' && t !== 'mysql') return { cast: { ...b, to: { data_type: 'var_char', length: b.to.length } } };
  if (k === 'update' && t === 'tsql' && (b.table_joins?.length ? b.table_joins.some((j) => j.kind === 'Left' || j.kind === 'Right') : b.alias || b.table.alias)) {
    const alias = b.table.alias ?? b.alias, own = parse('UPDATE w SET a = 1 FROM t AS w', 'tsql')[0].update;
    return { update: { ...b, table: alias ? { ...own.table, name: alias } : b.table, alias: null, table_joins: [], from_joins: [...(b.table_joins ?? []), ...(b.from_joins ?? [])], from_clause: { ...own.from_clause, expressions: [{ table: { ...b.table, alias } }, ...(b.from_clause?.expressions ?? [])] } } };
  }
  if (k === 'update' && t === 'mysql' && lowerName(b.table_joins?.[0]?.this.table?.alias) === lowerName(b.table.name) && !b.table.alias) return { update: { ...b, table: b.table_joins[0].this.table, table_joins: b.table_joins.slice(1) } };
  if (k === 'update' && b.table_joins?.length && t !== 'mysql') return joined(k, b, f, say, t);
  // PostgreSQL only rounds NUMERIC to a number of decimals.
  if (k === 'function' && t === 'postgresql' && f !== 'postgresql' && /^(ROUND|TRUNC)$/i.test(b.name) && b.args.length === 2 && !/numeric|decimal/.test(b.args[0].cast?.to?.data_type)) return { function: { ...b, args: [fill('CAST($1 AS NUMERIC)', 'postgresql', [b.args[0]]), b.args[1]] } };
  if (k === 'select' && b.joins?.some((j) => j.kind === 'Left' && !j.on && !j.using?.length && j.this.subquery?.lateral)) b = { ...b, joins: b.joins.map((j) => (j.kind === 'Left' && !j.on && !j.using?.length ? { ...j, on: one('TRUE', 'postgresql') } : j)) };
  if (k === 'select' && t === 'mysql' && name(b.group_by?.expressions?.[0]) === 'ROLLUP' && b.group_by.expressions.length === 1) b = { ...b, group_by: parse(`SELECT 1 GROUP BY ${b.group_by.expressions[0].function.args.map((x) => generate([{ select: { ...one2('SELECT 1'), expressions: [x] } }], 'mysql')[0].slice(7)).join(', ')} WITH ROLLUP`, 'mysql')[0].select.group_by };
  if (k === 'select' && t === 'oracle' && !b.from) return { select: { ...b, from: parse('SELECT 1 FROM DUAL', 'oracle')[0].select.from } };
  if (k === 'select' && b.joins?.some((j) => j.kind === 'Inner' && !j.on && !j.using?.length && j.this.subquery?.lateral)) {
    return { select: { ...b, joins: b.joins.map((j) => (j.kind === 'Inner' && !j.on && !j.using?.length && j.this.subquery?.lateral ? { ...j, kind: 'Cross' } : j)) } };
  }
  if (k === 'select' && ['mysql', 'tsql', 'postgresql'].includes(t)) {
    let nr = 0;   // a subquery in FROM needs a name in these
    const named = (x) => (x?.subquery && !x.subquery.alias ? { subquery: { ...x.subquery, alias: { ...one('1 AS q', 'postgresql').alias.alias, name: `q${++nr}` }, alias_explicit_as: true, alias_keyword: 'AS' } } : x);
    const from = b.from && { ...b.from, expressions: b.from.expressions.map(named) }, joins = b.joins?.map((j) => ({ ...j, this: named(j.this) }));
    return { select: { ...b, from, joins } };
  }
  if (k !== 'insert') return k === 'select' ? { select: b } : undefined;
  let clash = b.on_conflict?.on_conflict;
  // … FROM t ON CONFLICT reads as a join condition in SQLite unless something stands between.
  if (clash && t === 'sqlite' && b.query?.select?.from && !b.query.select.where_clause && !b.query.select.group_by && !b.query.select.order_by) b = { ...b, query: { select: { ...b.query.select, where_clause: one2('SELECT 1 WHERE TRUE').where_clause } } };
  const mode = b.is_replace || b.conflict_action === 'REPLACE' ? 'REPLACE' : b.ignore || b.conflict_action === 'IGNORE' ? 'IGNORE' : undefined;
  if (mode && !clash) {
    b = { ...b, is_replace: false, ignore: false, conflict_action: null };
    if (t === 'mysql') return { insert: { ...b, is_replace: mode === 'REPLACE', ignore: mode === 'IGNORE' } };
    if (t === 'sqlite' || (t === 'duckdb' && (mode === 'IGNORE' || !b.columns?.length || !all.get(lowerName(b.table.name))?.some(([c]) => !b.columns.some((x) => lowerName(x) === c.toLowerCase()))))) return { insert: { ...b, conflict_action: mode } };
    if (t === 'postgresql' && mode === 'IGNORE') return { insert: { ...b, on_conflict: parse('INSERT INTO t (a) VALUES (1) ON CONFLICT DO NOTHING', 'postgresql')[0].insert.on_conflict } };
    const every = all.get(lowerName(b.table.name));
    if (!b.columns?.length && every?.length === (b.values?.[0]?.length ?? -1)) b = { ...b, columns: every.map(([c]) => ({ ...b.table.name, name: c })) };
    if (!b.columns?.length) { say(`${label(t)} has no direct equivalent of this INSERT. List the columns and translate again.`); return undefined; }
    const set = parse('INSERT INTO t (a) VALUES (1) ON DUPLICATE KEY UPDATE a = VALUES(a)', 'mysql')[0].insert.on_conflict.on_conflict;
    const each1 = (c) => rewrite(set.expressions[0], (kk, x) => (kk === 'column' ? { column: { ...x, name: c } } : kk === 'identifier' ? { identifier: c } : undefined));
    clash = { ...set, expressions: mode === 'IGNORE' ? [] : b.columns.slice(1).map(each1) };
    // The old row goes, so what is not named falls back to its default.
    const mine = new Set(b.columns.map(lowerName)), rest = mode === 'REPLACE' ? (all.get(lowerName(b.table.name)) ?? []).filter(([c]) => !mine.has(c.toLowerCase())) : [];
    clash.expressions.push(...rest.map(([c]) => (t === 'postgresql' ? each1({ ...b.columns[0], name: c }) : { eq: { ...each1({ ...b.columns[0], name: c }).eq, right: one('NULL', 'postgresql') } })));
  }
  if (!clash) return undefined;
  if (t === 'mysql' && clash.action?.identifier?.name === 'NOTHING') return { insert: { ...b, on_conflict: null, ignore: true } };
  if (t === 'tsql') return mergeFor(b, clash, say);
  if (!clash.duplicate && t === 'postgresql' && f !== 'postgresql' && clash.action?.tuple) {
    const own = b.table.alias ?? b.table.name;
    return { insert: { ...b, on_conflict: { on_conflict: { ...clash, action: { tuple: { ...clash.action.tuple, expressions: clash.action.tuple.expressions.map((x) => (x.eq ? { eq: { ...x.eq, right: rewrite(x.eq.right, (kk, bb) => (kk === 'column' && !bb.table ? { column: { ...bb, table: own } } : undefined)) } } : x)) } } } } } };
  }
  if (clash.duplicate && ['postgresql', 'sqlite', 'duckdb'].includes(t)) {
    // MySQL acts on whichever key collides. SQLite and DuckDB can do that too; PostgreSQL has to be told which.
    const shell = parse(`INSERT INTO t (a) VALUES (1) ON CONFLICT ${t === 'postgresql' ? '(a) ' : ''}DO UPDATE SET a = 1`, 'postgresql')[0].insert.on_conflict.on_conflict;
    if (t === 'postgresql') {
      const key = b.columns?.[0];
      if (!key) return undefined;
      say(`${label(f)} acts on any key that collides; PostgreSQL has to be told which. ${key.name} was assumed.`);
      shell.conflict_keys.tuple.expressions[0].ordered.this.column.name = key;
    }
    const sets = rewrite(clash.expressions, (kk, bb) => (kk === 'function' && bb.name.toUpperCase() === 'VALUES' ? { column: { ...bb.args[0].column, table: { ...bb.args[0].column.name, name: 'EXCLUDED' } } } : undefined));
    // On the right a bare name means the row that is already there.
    const own = b.table.alias ?? b.table.name;
    const named = sets.map((x) => ({ eq: { ...x.eq, right: rewrite(x.eq.right, (kk, bb) => (kk === 'column' && !bb.table ? { column: { ...bb, table: own } } : undefined)) } }));
    return { insert: { ...b, on_conflict: { on_conflict: { ...shell, action: { tuple: { ...shell.action.tuple, expressions: named } } } } } };
  }
  return t === 'sqlite' ? { insert: b } : undefined;
}

/* ── what is left over ───────────────────────────────────────────────────── */

// Words only some of them know. Only databases in this list are checked.
const KNOWN = ['postgresql', 'mysql', 'tsql', 'sqlite', 'duckdb', 'oracle'];
const CLAUSES = [
  ['operator @>, <@ or ? for JSON', /@>|<@|[\w)]\s*\?[|&]?\s*(''|ARRAY)/i, 'postgresql'],
  ['ON CONFLICT', /\bON CONFLICT\b/, 'postgresql sqlite duckdb'], ['ON DUPLICATE KEY UPDATE', /\bON DUPLICATE KEY\b/, 'mysql'],
  ['FILTER (WHERE …)', /\bFILTER ?\(/, 'postgresql sqlite duckdb'], ['ILIKE', /\bILIKE\b/, 'postgresql duckdb'], ['RETURNING', /\bRETURNING\b/, 'postgresql sqlite duckdb oracle'],
  ['DISTINCT ON', /\bDISTINCT ON\b/, 'postgresql duckdb'], ['QUALIFY', /\bQUALIFY\b/, 'duckdb'], ['ROWNUM', /\bROWNUM\b/, 'oracle'], ['MERGE', /\bMERGE\b/, 'postgresql tsql oracle'],
  ['LATERAL', /\bLATERAL\b/, 'postgresql mysql duckdb oracle'], ['APPLY', /\b(CROSS|OUTER) APPLY\b/, 'tsql oracle'], ['FULL JOIN', /\bFULL (OUTER )?JOIN\b/, 'postgresql tsql sqlite duckdb oracle'],
  ['REPLACE INTO', /\bREPLACE INTO\b/, 'mysql sqlite'], ['INSERT IGNORE', /\bINSERT IGNORE\b/, 'mysql'], ['INSERT OR …', /\bINSERT OR \w+/, 'sqlite duckdb'], ['INTERVAL', /\bINTERVAL\b/, 'postgresql mysql duckdb oracle'],
  ['regular expression', /\bREGEXP\b|\bRLIKE\b|(^|[^<>=!])~/, 'postgresql mysql duckdb'], ['CONNECT BY', /\bCONNECT BY\b/, 'oracle'], ['PIVOT', /\bPIVOT\b/, 'tsql oracle duckdb'], ['(+) join', /\(\+\)/, 'oracle'],
  ['UPDATE … FROM', /^\s*UPDATE\b(?!.*\(SELECT).*\bFROM\b/s, 'postgresql tsql sqlite duckdb'], ['TRY_CAST', /\bTRY_CAST\b/, 'tsql duckdb'], ['ROLLUP', /\b(ROLLUP|CUBE|GROUPING)\b/, 'postgresql mysql tsql duckdb oracle'], ['JOIN … USING', /\bJOIN\b.*\bUSING ?\(/s, 'postgresql mysql sqlite duckdb oracle'], ['PERCENTILE_CONT without OVER', /\bPERCENTILE_(CONT|DISC) ?\((?!.*\bOVER\b)/s, 'postgresql duckdb oracle'], ['RANGE( )', /\b(FROM|JOIN) RANGE ?\(/, 'duckdb'], ['* EXCEPT', /\* (EXCEPT|EXCLUDE|REPLACE) ?\(/, 'duckdb'],
  ['array', /\bARRAY\[|\bANY\(/, 'postgresql duckdb'], ['LIMIT', /\bLIMIT\b/, 'postgresql mysql sqlite duckdb'], ['AUTO_INCREMENT', /\bAUTO_INCREMENT\b/, 'mysql'], ['IDENTITY', /\bIDENTITY\b(?=\()/, 'tsql'], ['SERIAL', /\bSERIAL\b/, 'postgresql mysql'], ['table option', /\b(ENGINE|CHARSET)\b ?=/, 'mysql'],
];
const NOT_CALLS = new Set('AND OR NOT IN AS ON OVER VALUES USING BETWEEN LIKE WHEN THEN ELSE CASE END BY SELECT FROM WHERE HAVING UNION ALL ANY SOME EXCEPT INTERSECT EXISTS INTO SET WITH KEY PRIMARY UNIQUE FOREIGN CHECK REFERENCES DEFAULT INDEX TABLE JOIN LATERAL GROUP ORDER LIMIT TOP FILTER WITHIN SEPARATOR CHAR VARCHAR NCHAR NVARCHAR DECIMAL NUMERIC NUMBER FLOAT DOUBLE BINARY VARBINARY VARCHAR2 NVARCHAR2 BIT INT TINYINT SMALLINT BIGINT INTEGER TIME DATETIME DATETIME2 TIMESTAMP TIMESTAMPTZ DATE TEXT IDENTITY CONFLICT RECURSIVE MATERIALIZED PARTITION INTERVAL OFFSET FETCH IS CLUSTERED NONCLUSTERED GROUPING ROLLUP CUBE SETS DATETIMEOFFSET INCLUDE QUALIFY PIVOT MATCHED INSERT ROWS RANGE DISTINCT CONSTRAINT RETURNING COLUMN ADD APPLY'.split(' '));

/** Options that change what a statement needs from the database. */
const TELLING = /^(except|replace|rename|using|filter|qualify|distinct_on|sample|windows|connect|fetch|into|ignore|is_replace|conflict_action|returning|table_joins|from_joins|from_clause|ignore_nulls|exclude|frame|lateral)$/;
/** What a statement is built of: kinds of node, telling options, and what stands in FROM. */
export function shapes(ast) {
  const out = new Set();
  (function go(n, at) {
    if (Array.isArray(n)) { n.forEach((x) => go(x, at)); return; }
    if (!n || typeof n !== 'object') return;
    const [k, more] = Object.keys(n);
    const inner = n[k] && typeof n[k] === 'object' && !Array.isArray(n[k]) && more === undefined;
    if (inner && !/^(this|data_type)$/.test(k)) out.add(at === 'from' ? `from>${k}` : k);
    for (const [f, v] of Object.entries(inner ? n[k] : n)) {
      if (TELLING.test(f) && v && !(Array.isArray(v) && !v.length)) out.add(`.${f}`);
      go(v, !inner && at === 'from' && f === 'expressions' ? 'from' : f);
    }
  })(ast, '');
  return out;
}
/** The same in every database: comparing, counting, sorting, joining. */
export const PLAIN = /^((from>)?(table|subquery)|column|literal|alias|paren|star|null|boolean|identifier|and|or|not|n?eq|[gl]te?|add|sub|mul|div|mod|neg|in|between|like|exists|is_null|case|coalesce|null_if|cast|count|sum|avg|min|max|upper|lower|abs|substring|trim|replace|length|round|union|select|with|window_function|row_number|rank|dense_rank|lag|lead|ntile|first_value|last_value|insert|update|delete|create_table|function|Preceding|Following|Default|Check|PrimaryKey|Unique|ForeignKey|References|\.frame)$/;
const CALLED = { '.except': '* EXCEPT', '.replace': '* REPLACE', '.using': 'USING', 'from>values': 'VALUES as a table', 'from>alias': 'a function as a table', 'from>function': 'a function as a table', 'from>pivot': 'PIVOT', aggregate_function: 'this aggregate', i_like: 'ILIKE', if_func: 'IF' };

function leftovers(sql, db, from, say) {
  if (SEEN[db]) {
    const words = new Set([...shapes(parse(sql.replace(/^IF OBJECT_ID\(.*?\) IS NULL /, ''), db))].filter((x) => !PLAIN.test(x) && !SEEN[db].has(x)).map((x) => CALLED[x] ?? x.replace(/^(from>|\.)/, '').replace(/([a-z])([A-Z])|_/g, '$1 $2').trim().toUpperCase()));
    if (words.size) say(`Not tried on ${label(db)} before: ${[...words].join(', ')}. Check that part.`);
  }
  if (!KNOWN.includes(db)) return;
  const text = sql.replace(/'(?:''|[^'])*'/g, "''").replace(/"(?:""|[^"])*"|`[^`]*`|\[[A-Za-z_][^\]]*\]/g, 'q_');
  for (const [what, found, who] of CLAUSES) if (!who.split(' ').includes(db) && found.test(text)) say(`${label(db)} has no ${what}. Rewrite that part.`);
  const tables = new Set([...text.matchAll(/\b(?:INTO|TABLE|EXISTS|JOIN|WITH|REFERENCES|ON)\s+([\w.]+)\s*(?=\()/gi)].map((m) => m[1].toUpperCase()).filter((t) => !FUNCTIONS[db].has(t) && !FUNCTIONS[from]?.has(t)));
  for (const [, before, fn] of text.matchAll(/(\bAS\s+)?\b([A-Za-z_][\w.]*)\s*\(/g)) {
    const up = fn.toUpperCase();
    if (before || NOT_CALLS.has(up) || tables.has(up) || FUNCTIONS[db].has(up) || new RegExp(`\\b${fn.replace('.', '\\.')}\\s*(\\([^()]*\\))?\\s+AS\\s*\\(`, 'i').test(text)) continue;
    say(`${label(db)} has no built-in function ${up}.`);
  }
}

/* ── the translation ─────────────────────────────────────────────────────── */

/**
 * @param {string} sql
 * @param {string} from polyglot dialect the query is written in
 * @param {string} to   polyglot dialect wanted
 * @param {{columns?: Object<string,string>|[string,string][]}} [given] what the columns are, if known
 * @returns {{success: true, sql: string, notes: string[]} | {success: false, error: string, notes: string[]}}
 */
export function translate(sql, from, to, given = {}) {
  const notes = new Set(), hints = new Set();
  const say = (text) => { notes.add(text); };
  /** Said beside the translation: true of the two databases, not a reason to doubt this query. */
  say.hint = (text) => { hints.add(text); };
  try {
    [from, to] = [from, to].map((d) => (d === 'mssql' ? 'tsql' : d));
    const [f, t] = [from, to].map((d) => FAMILY[d] ?? d);
    if (from === to) return { success: true, sql, notes: [], hints: [] };
    const list = Array.isArray(given.columns) ? given.columns : Object.entries(given.columns ?? {});
    const byTable = new Map();
    for (const [c, type, owner] of list) if (owner) byTable.set(owner.toLowerCase(), [...(byTable.get(owner.toLowerCase()) ?? []), [c, type]]);
    const ctx = { from: f, to: t, say, tables: byTable, typeOf, interval, label: (d = t) => label(d), later: [] };
    let ast = read(readable(f === 'mysql' ? keepEscapes(sql) : sql, f, ctx), from);
    // Of two tables with the same column name, only the one in the query counts.
    const words1 = JSON.stringify(ast).toLowerCase(), here = list.filter(([, , owner]) => !owner || words1.includes(`"name":${JSON.stringify(owner.toLowerCase())}`));
    columns = known(here);
    const must = new Set(here.map(([c]) => c.toLowerCase()).filter((c) => here.every(([x, , , how]) => x.toLowerCase() !== c || how === 'required')));
    real = new Set(columns.keys()); ctx.must = must;
    ast = tables(withoutHome(ast, ctx), ctx);
    if (f === 'oracle') ast = outerJoins(rownum(ast, say), say);
    const quiet = Object.assign(() => {}, { hint() {} });
    learn(rewrite(ast, sourceRules(f, t, quiet)));
    ast = wholeQueries(ast, ctx);
    if (NO_FILTER.has(t)) ast = rewrite(ast, (k, b) => (['mysql', 'tsql'].includes(t) && (k === 'array_agg' || (k === 'aggregate_function' && (LISTS.test(b.name) || OBJECTS.test(b.name)))) ? undefined : filtered(k, b)));
    learn(rewrite(ast, sourceRules(f, t, quiet)));
    const rules = sourceRules(f, t, say);
    ast = rewrite(rewrite(ast, rules), (k, b) => (k === 'months_between' && t !== 'oracle' ? rules('months_left', b, { months_between: b }) : undefined));
    if (t === 'tsql' || t === 'oracle') ast = rewrite(ast, yesNoValues);
    const out = [];
    for (const text of generate(ast, from)) {
      const r = transpile(text, from, to, GUARD);
      if (!r.success) throw new Error(r.error);
      for (const s of r.sql) {
        let tree = parse(t === 'tsql' ? s.replace(/\bGENERATED ALWAYS AS (\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))(?: (STORED|VIRTUAL))?/g, (m, x, how) => `AS ${x}${how === 'STORED' ? ' PERSISTED' : ''}`) : s.replace(/\b(TEXT|BLOB|STRING|N?VARCHAR|VARBINARY|BYTEA)\s*\(MAX\)/gi, (m, w) => (/^(VARB|BY|BL)/i.test(w) ? (t === 'postgresql' ? 'BYTEA' : 'BLOB') : 'TEXT')), to);
        const words = TARGET[t] ?? {};
        const spell = (k, b) => {
          if (k === 'function' && words.FN?.[b.name.toUpperCase()]) return fill(words.FN[b.name.toUpperCase()], to, b.name.toUpperCase().endsWith('PAD') && b.args.length === 2 ? [...b.args, str(' ')] : b.args);
          const op = k === 'function' && /^XQ_(\w+)$/i.exec(b.name)?.[1];
          if (op === 'NONE') return undefined;
          if (!op || op === 'AUTO') return undefined;   // AUTO is a column's business: numbering()
          const as = words[op](b.args.map(value), b.args.length, b.args.map(typeOf));
          if (!as) throw new Error(`${label(t)} cannot say this: ${op.toLowerCase()} ${b.args.map(value).filter((x) => typeof x === 'string').join(' ')}`.trim());
          const wide = op === 'INT' && value(b.args[1]) === 'BIG' && !['oracle', 'sqlite', 'mysql', 'bigquery', 'snowflake'].includes(t);
          return fill(wide ? as.replace(/ AS INT(EGER)?\)$/, ' AS BIGINT)') : as, to, b.args);
        };
        // Read as T-SQL, a call that is a yes/no got `<> 0` behind it.
        tree = rewrite(tree, (k, b) => (k === 'neq' && value(b.right) === 0 && /^XQ_(ILIKE|REGEX|ISNUM)$/.test(name(b.left)) ? b.left : undefined));
        for (const change of ctx.later) tree = change(tree);
        tree = rewrite(tree, givesRows(t));
        if (t === 'tsql') tree = rewrite(tree, (k, b) => (k === 'window_function' && name(b.this) === 'XQ_PCTL' ? { window_function: { ...b, this: fill('PERCENTILE_CONT($2) WITHIN GROUP (ORDER BY $1)', to, b.this.function.args) } } : undefined));
        tree = rewrite(tree, spell);
        tree = rewrite(tree, (k, b) => statementRules(k, b, f, t, out, say, byTable));
        tree = rewrite(tree, neverEmpty(must));
        if (t === 'mysql') tree = rewrite(tree, mysqlOrder);
        tree = quoteReserved(tree, t);
        if (!['tsql', 'redshift'].includes(t)) tree = JSON.parse(JSON.stringify(tree), (k, v) => (v?.data_type === 'custom' && /^N?VARCHAR ?\(MAX\)$/i.test(v.name) ? { data_type: 'text' } : v));
        if (ctx.unlimited) tree = tree.map((x) => (x.select?.with ? { select: { ...x.select, option: 'OPTION (MAXRECURSION 0)' } } : x));
        out.push(...tree.map((x) => {
          if (x.command?.this) return x.command.this;
          if (t !== 'tsql') return generate([x], to)[0];
          if (x.create_table?.if_not_exists) return `IF OBJECT_ID(N'${x.create_table.name.name.name.replaceAll("'", "''")}', N'U') IS NULL ${generate([{ create_table: { ...x.create_table, if_not_exists: false } }], to)[0]}`;
          // The library writes LN, which SQL Server calls LOG.
          return generate([x], to)[0].replace(/'(?:''|[^'])*'|\bLN\(/g, (m) => (m === 'LN(' ? 'LOG(' : m)) + (x.merge ? ';' : '');
        }));
      }
    }
    if (f === 'tsql' && /\bHASHBYTES\s*\(/i.test(sql)) say.hint(`HASHBYTES gives bytes; ${label(t)} gives the same value as text in hexadecimal.`);
    for (const s of out) {
      if (/\b_row_number\b/.test(s) && !/_row_number/.test(sql) && /SELECT \* FROM \(SELECT \*/i.test(s)) say.hint('The result has one more column, _row_number, which picks the rows.');
      if (t === 'tsql' && new Set([...s.matchAll(/STRING_AGG\((?:[^()]|\((?:[^()]|\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))*\))*\) WITHIN GROUP \((ORDER BY (?:[^()]|\([^()]*\))*)\)/g)].map((m) => m[1])).size > 1) say('SQL Server takes one order for all joined texts of a SELECT. Here they have different ones: put each into a query of its own.');
      if (/\bAPPROX|_APPROX\b/i.test(s) && !/APPROX/i.test(sql)) say(`${label(t)} gives an approximate value here.`);
      if (f === 'bigquery' && /_unnested_generate_series/.test(s)) say('The list of values made by GENERATE_ARRAY was read as dates. Check that part.');
      leftovers(s, t, f, say);
    }
    return { success: true, sql: out.join(';\n').replaceAll(';;', ';'), notes: [...notes], hints: [...hints] };
  } catch (e) {
    // The parser refuses ordinary queries of these two for lack of column types.
    if (/^(Error: )?Unsupported/.test(e?.message) && (NEAREST[from] || NEAREST[to])) {
      const r = translate(sql, NEAREST[from] ?? from, NEAREST[to] ?? to, given);
      const said = [from, to].filter((d) => NEAREST[d]).map((d) => `${label(d)} was treated as ${NEAREST[d] === 'generic' ? 'general SQL' : label(NEAREST[d])} here. Check the types, the rounding and where empty values are sorted.`);
      return { ...r, notes: [...r.notes, ...said] };
    }
    return { success: false, error: /E_GUARD_/.test(e?.message) ? 'The query is too long or too deeply nested to translate.' : String(e?.message || e).slice(0, 300), notes: [...notes], hints: [...hints] };
  }
}
