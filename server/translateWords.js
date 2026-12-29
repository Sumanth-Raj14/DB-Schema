/**
 * The long tail of functions: what each database calls them, and how the others
 * say the same. `wordRules` reads them off the first database as XQ_ calls (or
 * plain CASE expressions), WORDS has the words of the second. See translate.js.
 */
import { call, fill, isText, kind, name, num, one, str, value } from './translateTree.js';

const quoted = (s) => `'${String(s).replaceAll("'", "''")}'`;
const list = (n, make) => Array.from({ length: n }, (_, i) => make(i + 1, i));
const anyCase = (d) => d === 'mysql' || d === 'tsql';
const LETTER = /[a-z]/i;

/* ── regular expressions, where there are none ───────────────────────────── */

/**
 * SQLite and SQL Server have patterns (GLOB, LIKE) but no regular expressions.
 * Many everyday expressions fit in a pattern: gives them as alternatives of
 * [{ set | any, some }], or null when one does not fit.
 */
function readRegex(pattern) {
  const CLASS = { d: '0-9', w: 'A-Za-z0-9_', s: ' \t\n\r' };
  const caseless = pattern.startsWith('(?i)');
  let i = caseless ? 4 : 0, groups = 0;
  const both1 = (t) => (caseless && LETTER.test(t.set ?? '') ? { ...t, one: false, set: [...new Set([...(t.set.match(/[a-z]-[a-z]|[^]/gi) ?? [])].flatMap((x) => [x.toLowerCase(), x.toUpperCase()]))].join('') } : t);
  const alternatives = () => {
    let all = sequence();
    while (pattern[i] === '|') { i++; all = [...all, ...sequence()]; }
    return all;
  };
  const sequence = () => {
    let out = [[]];
    while (i < pattern.length && pattern[i] !== '|' && pattern[i] !== ')') {
      const c = pattern[i++];
      let items;
      if (c === '^' || c === '$') items = [[{ edge: c }]];
      else if (c === '(') {
        const group = pattern.startsWith('?:', i) ? 0 : ++groups;
        if (!group) i += 2; else if (pattern[i] === '?') throw new Error('lookaround');
        items = alternatives();
        if (group) items = items.map((one1) => one1.map((x) => ({ ...x, in: [...(x.in ?? []), group] })));
        if (pattern[i++] !== ')') throw new Error('unbalanced');
      } else if (c === '[') {
        const close = pattern.indexOf(']', i + (pattern[i] === '^' ? 2 : 1));
        if (close < 0) throw new Error('unbalanced');
        let set = pattern.slice(i, close); i = close + 1;
        if (set.includes('[:')) throw new Error('named class');
        const not = set[0] === '^'; if (not) set = set.slice(1);
        items = [[{ set: set.replace(/\\([dws])/g, (m, k) => CLASS[k]).replace(/\\(.)/g, '$1'), not }]];
      } else if (c === '\\') {
        const k = pattern[i++];
        if (/[dws]/i.test(k)) items = [[{ set: CLASS[k.toLowerCase()], not: k !== k.toLowerCase() }]];
        else if (/[a-z0-9]/i.test(k)) throw new Error('escape');
        else items = [[{ set: k, one: true }]];
      } else if (c === '.') items = [[{ any: true }]];
      else if ('*+?{'.includes(c)) throw new Error('quantifier');
      else items = [[{ set: c, one: true }]];

      items = items.map((all) => all.map(both1));
      const q = /^(?:([*+?])|\{(\d+)(?:(,)(\d*))?\})\??/.exec(pattern.slice(i));
      if (q) {
        i += q[0].length;
        const [low, high] = q[1] ? { '*': [0, Infinity], '+': [1, Infinity], '?': [0, 1] }[q[1]] : [Number(q[2]), q[3] ? (q[4] ? Number(q[4]) : Infinity) : Number(q[2])];
        if (high === Infinity) {
          if (items.length > 1 || items[0].length > 1) throw new Error('repeated group');
          items = [[...Array(low).fill(items[0][0]), { ...items[0][0], some: true }]];
        } else items = list(high - low + 1, (n) => Array(low + n - 1).fill(0)).flatMap((times) => times.reduce((acc) => acc.flatMap((a) => items.map((b) => [...a, ...b])), [[]]));
      }
      out = out.flatMap((a) => items.map((b) => [...a, ...b]));
      if (out.length > 24) throw new Error('too many');
    }
    return out;
  };
  try { const all = alternatives(); return i === pattern.length ? all : null; } catch { return null; }
}

/** A condition on $1 with the target's own patterns, or undefined. */
function matcher(pattern, caseless, lite) {
  const all = readRegex(pattern);
  if (!all) return undefined;
  const any = lite ? '*' : '%', single = lite ? '?' : '_';
  const say = (t) => (t.any ? single : t.one ? (/[*?[\]%_]/.test(t.set) && t.set !== ']' ? `[${t.set}]` : t.set) : `[${t.not ? '^' : ''}${t.set}]`);
  const test = (text, x = '$1', not = '') => {
    const low = caseless && LETTER.test(text);
    if (lite) { const is = `${low ? `LOWER(${x})` : x} GLOB ${quoted(low ? text.toLowerCase() : text)}`; return not ? `NOT (${is})` : is; }
    return `${x} ${not}LIKE ${quoted(text)}${!caseless && LETTER.test(text) ? ' COLLATE Latin1_General_BIN2' : ''}`;
  };
  const out = [];
  for (const parts of all) {
    const open = parts[0]?.edge !== '^', loose = parts.at(-1)?.edge !== '$';
    let body = parts.filter((t) => !t.edge);
    if (parts.some((t, i) => t.edge && !(t.edge === '^' ? i === 0 : i === parts.length - 1))) return undefined;
    // At an open end "some of these" asks for nothing.
    while (loose && body.at(-1)?.some) body.pop();
    while (open && body[0]?.some) body = body.slice(1);
    const at = body.findIndex((t) => t.some && !t.any);
    if (at < 0) { out.push(test(`${open ? any : ''}${body.map((t) => (t.some ? any : say(t))).join('')}${loose ? any : ''}`)); continue; }
    // ^AB[0-9]+$: the rest of the text holds nothing else.
    if (open || at !== body.length - 1 || body.slice(0, at).some((t) => t.some)) return undefined;
    const last = body[at], rest = at ? `SUBSTR${lite ? '' : 'ING'}($1, ${at + 1}${lite ? '' : ', 8000'})` : '$1';
    const other = test(`${any}${say({ ...last, one: false, not: !last.not })}${any}`, rest, 'NOT ');
    out.push(at ? `(${test(`${body.slice(0, at).map(say).join('')}${any}`)} AND ${other})` : other);
  }
  return out.length > 1 ? `(${out.join(' OR ')})` : out[0];
}
/** `[0-9]+` and the like: one set of characters, once or as many as there are. */
function oneSet(pattern) {
  const all = readRegex(pattern);
  if (all?.length !== 1 || all[0].some((t) => t.edge || t.any)) return null;
  const [a, b, more] = all[0];
  if (!a || more || (b && !(b.some && b.set === a.set && !b.not === !a.not)) || (!b && a.some)) return null;
  return { set: a.set, not: !!a.not, run: !!b };
}
/**
 * Where a match begins and ends, for the expressions that are single characters
 * and then, at most, one run of them: { body, start, run, from, to, end }.
 */
function pieces(pattern, group) {
  const all = readRegex(pattern);
  if (all?.length !== 1) return null;
  let parts = all[0];
  const start = parts[0]?.edge === '^', end = parts.at(-1)?.edge === '$';
  parts = parts.filter((t) => !t.edge);
  if (all[0].length - parts.length !== Number(start) + Number(end)) return null;
  const at = parts.findIndex((t) => t.some), run = at < 0 ? undefined : parts[at];
  if (at >= 0 && at !== parts.length - 1) return null;
  const body = at < 0 ? parts : parts.slice(0, -1);
  const [a, z] = group ? [parts.findIndex((t) => t.in?.includes(group)), parts.findLastIndex((t) => t.in?.includes(group))] : [0, parts.length - 1];
  return a < 0 || !body.length ? null : { body, start, end, run, from: a, to: z };
}
const single = (t, lite) => (t.any ? (lite ? '?' : '_') : t.one && !/[*?[\]%_^]/.test(t.set) ? t.set : `[${t.not ? '^' : ''}${t.set}]`);
const glob = (p) => `${p.body.map((t) => single(t, true)).join('')}${p.end && (!p.run || p.run.any) && !p.run ? '' : '*'}`;
/** A character that is not in the set, to stop a search at the end of the text. */
const outside = (t) => ['~', '|', 'x', '0', ' '].find((c) => new RegExp(`[${t.not ? '^' : ''}${t.set.replace(/[\\\]]/g, '\\$&')}]`).test(c) === false);

/** Every character of $1 in turn: at_ is its place, `make` gives what becomes of it. */
const PLACES = 'WITH RECURSIVE places(at_) AS (SELECT 1 UNION ALL SELECT at_ + 1 FROM places WHERE at_ < LENGTH($1))';
const walkLite = (make) => `(${PLACES} SELECT GROUP_CONCAT(${make}, '' ORDER BY at_) FROM places)`;
const walkMysql = (make) => `(${PLACES.replace('LENGTH', 'CHAR_LENGTH')} SELECT GROUP_CONCAT(${make} ORDER BY at_ SEPARATOR '') FROM places)`;
const walkTsql = (make) => `(SELECT STRING_AGG(ch_, '') WITHIN GROUP (ORDER BY at_) FROM (SELECT TOP (CASE WHEN LEN($1) > 0 THEN LEN($1) ELSE 1 END) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS at_ FROM sys.all_columns) AS places CROSS APPLY (SELECT ${make} AS ch_) AS chars)`;
const inLite = (s, x, not = s.not) => `${x} GLOB ${quoted(`[${not ? '^' : ''}${s.set}]`)}`;
const inTsql = (s, x, not = s.not) => `${x} ${not ? 'NOT ' : ''}LIKE ${quoted(`[${s.set}]`)}${LETTER.test(s.set) ? ' COLLATE Latin1_General_BIN2' : ''}`;

/* ── numbers as text ─────────────────────────────────────────────────────── */

/** [decimals, thousands, least digits, width it is padded to] of a number format, or null. */
function numberFormat(text, style) {
  if (typeof text !== 'string') return null;
  if (style === 'net') {
    const std = /^([NFD])(\d*)$/i.exec(text);
    if (std) { const n = Number(std[2] || (std[1].toUpperCase() === 'D' ? 1 : 2)); return std[1].toUpperCase() === 'D' ? [0, false, n] : [n, std[1].toUpperCase() === 'N', 1]; }
    const own = /^([#0,]*)(?:\.(0+))?$/.exec(text);
    return own && own[1].includes('0') ? [own[2]?.length ?? 0, own[1].includes(','), own[1].replace(/[^0]/g, '').length] : null;
  }
  const m = /^(FM)?([90,G]+)(?:[.D]([90]*))?$/i.exec(text);
  if (!m || (m[1] && /9/.test(m[3] ?? ''))) return null;
  const whole = m[2].replace(/[,G]/gi, '');
  return [m[3]?.length ?? 0, /[,G]/i.test(m[2]), whole.includes('0') ? whole.length - whole.indexOf('0') : 0, m[1] ? 0 : text.length + 1];
}
const toCharFormat = (v) => {
  const places = Math.max(15, v[3] || 1);
  let whole = '';
  for (let i = 1; i <= places; i++) whole = (i <= (v[3] || 1) ? '0' : '9') + whole, whole = v[2] && i % 3 === 0 && i < places ? `,${whole}` : whole;
  return quoted(`FM${whole}${v[1] ? `.${'0'.repeat(v[1])}` : ''}`);
};

/* ── what the first database says ────────────────────────────────────────── */

/** Rules for one translation; `t` is what sourceRules in translate.js works with. */
export function wordRules(t) {
  const { from, to, say, typeOf, when, add, part, diff, elapsed, trunc, date, cat, cats, coalesce, lit, format, interval, unit } = t;
  const has = (op) => !!t.words?.[op];
  /** What a text in the query itself turns into can be seen here. */
  const tried = (s, as) => {
    if (as === 'DATE') { const d = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s.trim()), at = d && new Date(`${d[0]}T00:00:00Z`); return at && !Number.isNaN(+at) && at.toISOString().startsWith(d[0]) ? lit(d[0], 'DATE') : d ? { null: null } : undefined; }
    if (as === 'INT') return /^\s*[+-]?\d+\s*$/.test(s) ? num(Number(s)) : { null: null };
    return undefined;
  };
  const Y = (op, ...args) => (op === 'TRY' && isText(args[0]) && tried(value(args[0]), args[1])) || (has(op) ? call(`XQ_${op}`, ...args) : undefined);
  const cond = (text, ...args) => fill(text, 'postgresql', args);
  const lower = (x) => (isText(x) ? str(value(x).toLowerCase()) : call('LOWER', x));
  const text = (x) => (typeOf(x) === 'text' ? x : Y('TEXT', x) ?? x);
  const literal = (x) => isText(x) && LETTER.test(value(x));
  /** Looking for text: MySQL and SQL Server find 'a' in 'A'. */
  const search = (needle, hay) => {
    if (!literal(needle) || anyCase(from) === anyCase(to)) return [needle, hay];
    return anyCase(from) ? [lower(needle), lower(hay)] : [Y('CS', needle) ?? needle, hay];
  };
  const position = (needle, hay, start) => {
    const [n, h] = search(needle, hay);
    if (start === undefined || value(start) === 1) return Y('POS', n, h);
    const at = Y('POS', n, call('SUBSTRING', h, start));
    return at && cond('CASE WHEN $1 > 0 THEN $1 + $2 - 1 WHEN $1 = 0 THEN 0 END', at, start);
  };
  const like = (x, needle, before, after) => {
    if (!isText(needle) || /[%_[\\]/.test(value(needle))) return undefined;
    return t.like({ ...one("a LIKE 'b'", 'postgresql').like, left: x, right: str(`${before}${value(needle)}${after}`) });
  };
  const begins = (x, p) => like(x, p, '', '%') ?? cond('SUBSTRING($1, 1, LENGTH($2)) = $2', x, p);
  const ends = (x, p) => like(x, p, '%', '') ?? cond('RIGHT($1, LENGTH($2)) = $2', x, p);
  const holds = (x, p) => like(x, p, '%', '%') ?? (position(p, x) && cond('$1 > 0', position(p, x)));
  /** How many separators are in it. SQL Server does not count spaces at the end, hence the point. */
  const parts = (s, d) => { const whole = to === 'tsql' ? cat([s, str('.')]) : s; return cond(`(LENGTH($1) - LENGTH(REPLACE($1, $2, $3)))${isText(d) && value(d).length === 1 ? '' : ' / LENGTH($2)'}`, whole, d, str('')); };
  const split = (s, d, n) => Y('SPLIT', s, d, n);
  const pick = (x, options, otherwise) => cond(`CASE $1 ${options.map((_, i) => `WHEN $${2 * i + 2} THEN $${2 * i + 3}`).join(' ')}${otherwise ? ` ELSE $${2 * options.length + 2}` : ''} END`, x, ...options.flat(), ...(otherwise ? [otherwise] : []));
  const number = (x, [dec, group, digits, width]) => {
    const out = Y('NUM', x, dec, group ? 1 : 0, digits);
    if (digits === 0 && out) say('A number under 1 gets a zero before the point here.');
    return out && width ? pad(out, width, 'LPAD') : out;
  };
  /** LPAD and RPAD cut a text that is too long; printf does not. */
  const pad = (x, width, how) => cond(`CASE WHEN LENGTH($1) >= $2 THEN $1 ELSE ${how}($1, $2, $3) END`, x, num(width), str(' '));
  const printed = ([f, ...args], join, braces) => {
    if (!isText(f)) return undefined;
    const out = [];
    let at = 0, ok = true;
    const push = (s) => { if (s) out.push(str(s)); };
    const token = braces ? /\{\{|\}\}|\{(\d*)(?::(,)?(0?)(\d*)(?:\.(\d+))?([dfs]?))?\}/g : /%%|%(-)?(?:(\d+)\$)?([0,+ ]*)(\d*)(?:\.(\d+))?([a-zA-Z])/g;
    let last = 0;
    for (const m of value(f).matchAll(token)) {
      push(value(f).slice(last, m.index)); last = m.index + m[0].length;
      if (/^(%%|\{\{|\}\})$/.test(m[0])) { push(m[0][0]); continue; }
      const [left, flags, width, dec, type] = braces ? [false, `${m[2] ?? ''}${m[3] ?? ''}`, Number(m[4] || 0), m[5], m[6] || (m[2] || m[5] ? (m[5] ? 'f' : 'd') : 's')] : [m[1], m[3], Number(m[4] || 0), m[5], m[6]];
      let x = args[braces ? (m[1] ? Number(m[1]) : at++) : m[2] ? Number(m[2]) - 1 : at++];
      if (!x || !/^[sdiuf]$/.test(type) || (type === 's' && dec)) { ok = false; break; }
      if (type !== 's') {
        if (from === 'sqlite') x = coalesce(x, num(0));
        x = number(x, [type === 'f' ? Number(dec ?? 6) : 0, flags.includes(','), flags.includes('0') ? width - (type === 'f' ? Number(dec ?? 6) + 1 : 0) : 1]);
        if (!x) return undefined;
        if (width && !flags.includes('0')) x = pad(x, width, left ? 'RPAD' : 'LPAD');
      } else if (width) x = pad(text(x), width, left ? 'RPAD' : 'LPAD');
      out.push(x);
    }
    push(value(f).slice(last));
    return ok ? (out.length === 1 ? out[0] : join(out)) : undefined;
  };
  /** '$.a.b[0]', '{a,b,0}' and 'a' as one path. */
  const path = (p, arrows) => {
    const s = value(p);
    if (typeof s === 'number') return `$[${s}]`;
    if (typeof s !== 'string') return undefined;
    if (s[0] === '$') return /^\$((\.[A-Za-z_]\w*)|(\."[^"]+")|(\[\d+\]))*$/.test(s) ? s : undefined;
    const steps = s[0] === '{' ? s.slice(1, -1).split(',') : [s];
    return !arrows && s[0] !== '{' ? undefined : `$${steps.map((x) => (/^\d+$/.test(x) ? `[${x}]` : /^[A-Za-z_]\w*$/.test(x) ? `.${x}` : `."${x}"`)).join('')}`;
  };
  const json = (x, p, as, arrows) => {
    let at = path(p, arrows);
    while (['paren', 'cast'].includes(kind(x)) && (x.paren || /^json(_?b)?$/.test(x.cast.to.data_type) || /^jsonb?$/i.test(x.cast.to.name ?? ''))) x = (x.paren ?? x.cast).this;
    if (at && name(x) === 'XQ_JSON') { at = value(x.function.args[1]) + at.slice(1); [x] = x.function.args; }
    return at && Y('JSON', x, at, as);
  };
  const spread = (samp, x) => (x && has('SD') ? samp : undefined);
  const deviation = (op, how, b) => (b.distinct || b.filter ? undefined : spread(Y(op, b.this ?? b.args[0], how), b.this ?? b.args[0]));
  const week = (x, first) => { const y = part('DOY', x), w = part('DOW', x); return y && w && Y('IDIV', first === 'MON' ? cond('$1 + 6 - ($2 + 6) % 7', y, w) : first === 'TSQL' ? cond('$1 + 5 - $2', y, w) : cond('$1 + 6 - $2', y, w), num(7)); };
  const isoYear = (x) => { const w = part('DOW', x); const thursday = w && add(date(x), cond('3 - ($1 + 6) % 7', w), 'DAY'); return thursday && part('YEAR', thursday); };
  const clock = (s) => {
    s = Y('INT', s) ?? s;
    const two = (e) => call('LPAD', Y('TEXT', e) ?? e, 2, '0');
    if (!has('IDIV')) return undefined;
    const hours = Y('IDIV', s, num(3600)), written = Y('TEXT', hours) ?? hours;
    return cat([cond('CASE WHEN $1 < 10 THEN $2 ELSE $3 END', hours, cat([str('0'), written]), written), str(':'), two(Y('IDIV', cond('$1 % 3600', s), num(60))), str(':'), two(cond('$1 % 60', s))]);
  };
  /** TIME_FORMAT of what clock() made: hours, minutes and seconds are its first, third and fifth part. */
  const clockAs = (x, f) => {
    if (name(x) !== 'XQ_CAT' || x.function.args.length !== 5 || !/^(%[Hkis]|[^%])+$/.test(f ?? '')) return undefined;
    const made = [...f.matchAll(/%([Hkis])|[^%]+/g)].map(([s, u]) => (u ? x.function.args[{ H: 0, k: 0, i: 2, s: 4 }[u]] : str(s)));
    return made.length > 1 ? cat(made) : made[0];
  };
  const seconds = (x) => { const m = isText(x) && /^(-?)(\d+):(\d\d)(?::(\d\d))?$/.exec(value(x)); return m ? (m[1] ? -1 : 1) * (Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4] ?? 0)) : undefined; };
  const attempt = (x, type) => {
    const f = type.data_type === 'custom' ? type.name.toLowerCase() : type.data_type;
    const as = /int/.test(f) ? 'INT' : /dec|num|float|real|double|money/.test(f) ? 'NUMERIC' : /^date$/.test(f) ? 'DATE' : /datetime|timestamp/.test(f) ? 'TIMESTAMP' : undefined;
    const made = as && Y('TRY', text(x), as);
    return made && as === 'NUMERIC' && /dec|num/.test(f) ? { cast: { ...one('CAST(1 AS INT)', 'postgresql').cast, this: made, to: type } } : made;
  };
  const asList = (x) => (kind(x) === 'paren' ? asList(x.paren.this) : x?.array_func?.expressions ?? (kind(x) === 'cast' && x.cast.to?.data_type === 'array' && /^\{[^{}"]*\}$/.test(value(x.cast.this) ?? '') ? value(x.cast.this).slice(1, -1).split(',').map((v) => (/int|num|dec|float|double|real/.test(x.cast.to.element_type?.data_type) ? num(Number(v)) : str(v))) : /^(LIST_VALUE|ARRAY)$/.test(name(x)) ? x.function.args : undefined));
  const within = (x, items, not) => ({ in: { ...one('a IN (1)', 'postgresql').in, this: x, expressions: items, not: !!not } });
  const SPLITS = /^(STRING_TO_ARRAY|STRING_SPLIT|STR_SPLIT|SPLIT)$/;
  const nth = (list1, i) => {
    if (kind(list1) === 'paren') return nth(list1.paren.this, i);
    if (SPLITS.test(name(list1)) && ['postgresql', 'duckdb', 'databricks', 'trino'].includes(from)) return split(list1.function.args[0], list1.function.args[1], i);
    if (name(list1) === 'XQ_REGEXTRACT') return typeof value(i) === 'number' ? Y('REGEXTRACT', list1.function.args[0], list1.function.args[1], i) : undefined;
    const items = asList(list1);
    if (items) return typeof value(i) === 'number' ? items[value(i) - 1] ?? { null: null } : pick(i, items.map((x, j) => [num(j + 1), x]));
    return undefined;
  };
  const extracted = (x, p, g, flags) => {
    if (!isText(p)) return undefined;
    const pattern = (/i/.test(flags ?? '') || anyCase(from)) && !anyCase(to) && LETTER.test(value(p)) ? str(`(?i)${value(p)}`) : p;
    return Y('REGEXTRACT', x, pattern, g);
  };
  const ROUND2 = /^(sqlite)$/;

  const ANY = {
    CHARINDEX: ([n, h, s]) => (s ? position(n, h, s) : undefined), INSTR: ([h, n, s, nth1]) => (s && !nth1 ? position(n, h, s) : undefined), LOCATE: ([n, h, s]) => (s ? position(n, h, s) : undefined),
    SUBSTRING_INDEX: ([s, d, n]) => {
      const nr = value(n);
      if (typeof nr !== 'number' || !nr) return undefined;
      if (nr === -1 && name(s) === 'XQ_HEAD' && value(s.function.args[1]) === value(d)) { const [x, , m] = s.function.args, last = Y('TAIL', x, d), some = split(x, d, m); return last && some && cond('CASE WHEN $1 >= $2 THEN $3 ELSE $4 END', parts(x, d), num(value(m) - 1), some, last); }
      return nr === 1 ? split(s, d, 1) : nr === -1 ? Y('TAIL', s, d) : nr > 0 ? Y('HEAD', s, d, n) : undefined;
    },
    ISDATE: ([x]) => { const d = Y('TRY', text(x), 'DATE'); return d && cond('CASE WHEN $1 IS NOT NULL THEN 1 ELSE 0 END', d); },
    SPACE: ([n]) => Y('REPEAT', ' ', n), REPLICATE: ([x, n]) => Y('REPEAT', x, n), MID: ([x, a, n]) => call('SUBSTRING', x, a, n),
    ASCII: ([x]) => Y('ASCII', x), UNICODE: ([x]) => Y('ASCII', x), ORD: ([x]) => Y('ASCII', x), CHR: ([n]) => Y('CHR', n), NCHAR: ([n]) => Y('CHR', n),
    BTRIM: ([x, c]) => (c ? Y('TRIMC', x, c, 'B') : call('TRIM', x)), LTRIM: ([x, c]) => c && Y('TRIMC', x, c, 'L'), RTRIM: ([x, c]) => c && Y('TRIMC', x, c, 'R'),
    OCTET_LENGTH: ([x]) => Y('OCTETS', x), LENGTHB: ([x]) => Y('OCTETS', x), DATALENGTH: ([x]) => (typeOf(x) === 'text' ? Y('OCTETS', x) : undefined),
    TRANSLATE: ([x, a, b]) => (!isText(a) || !isText(b) ? undefined : from === 'tsql' && LETTER.test(value(a)) ? Y('TRANS', x, value(a).toLowerCase() + value(a).toUpperCase(), value(b) + value(b)) : Y('TRANS', x, a, b)),
    INSERT: ([x, a, n, w]) => w && Y('STUFF', x, a, n, w), STUFF: ([x, a, n, w]) => (w && kind(x) !== 'subquery' ? Y('STUFF', text(x), a, n, w) : undefined),
    WIDTH_BUCKET: ([x, a, b, n]) => n && cond('CASE WHEN $1 < $2 THEN 0 WHEN $1 >= $3 THEN $4 + 1 ELSE FLOOR(($1 - $2) * $4 * 1.0 / ($3 - $2)) + 1 END', x, a, b, n),
    QUOTE_LITERAL: ([x]) => cat([str("'"), call('REPLACE', x, "'", "''"), str("'")]), QUOTENAME: ([x, q]) => (q ? undefined : cat([str('['), call('REPLACE', x, ']', ']]'), str(']')])),
    PREFIX: ([x, p]) => begins(x, p), STARTS_WITH: ([x, p]) => begins(x, p), STARTSWITH: ([x, p]) => begins(x, p), SUFFIX: ([x, p]) => ends(x, p), ENDS_WITH: ([x, p]) => ends(x, p), ENDSWITH: ([x, p]) => ends(x, p), CONTAINS: ([x, p]) => holds(x, p),
    FIELD: ([x, ...all]) => pick(x, all.map((y, i) => [y, num(i + 1)]), num(0)), ELT: ([n, ...all]) => pick(n, all.map((y, i) => [num(i + 1), y])), CHOOSE: ([n, ...all]) => pick(n, all.map((y, i) => [num(i + 1), y])),
    STRCMP: ([a, b]) => cond('CASE WHEN $1 = $2 THEN 0 WHEN $1 < $2 THEN -1 WHEN $1 > $2 THEN 1 END', a, b),
    FIND_IN_SET: ([x, set]) => {
      if (isText(set)) return cond('CASE WHEN $1 IS NOT NULL THEN $2 END', x, pick(x, value(set).split(',').map((y, i) => [str(y), num(i + 1)]), num(0)));
      const whole = cat([str(','), set, str(',')]), at = position(cat([str(','), x, str(',')]), whole);
      return at && cond('CASE WHEN $1 > 0 THEN $2 + 1 WHEN $1 = 0 THEN 0 END', at, parts(call('SUBSTRING', cat([str(','), set]), 1, cond('$1 - 1', at)), str(',')));
    },
    REGEXP_SUBSTR: ([x, p, at, occ, f, g]) => ((value(at) ?? 1) === 1 && (value(occ) ?? 1) === 1 ? extracted(x, p, value(g) ?? 0, value(f)) : undefined),
    REGEXP_INSTR: ([x, p, ...rest]) => (rest.length ? undefined : Y('REGPOS', x, p)),
    HEX: ([x]) => (typeOf(x) === 'text' ? Y('HEXT', x) : Y('HEXN', x)), TO_HEX: ([x]) => { const h = Y('HEXN', x); return h && call('LOWER', h); }, CONV: ([x, a, b]) => (value(a) === 10 && value(b) === 16 ? Y('HEXN', x) : undefined),
    STDEV: (a, b) => deviation('SD', 'SAMP', b), STDEVP: (a, b) => deviation('SD', 'POP', b), VAR: (a, b) => deviation('VAR', 'SAMP', b), VARP: (a, b) => deviation('VAR', 'POP', b), STD: (a, b) => deviation('SD', 'POP', b),
    MAKE_DATE: ([y, m, d]) => d && Y('MKDATE', y, m, d), DATEFROMPARTS: ([y, m, d]) => Y('MKDATE', y, m, d), DATE_FROM_PARTS: ([y, m, d]) => Y('MKDATE', y, m, d),
    MAKE_TIMESTAMP: (a) => (a.length === 6 ? Y('MKTIME', ...a) : undefined), DATETIMEFROMPARTS: (a) => Y('MKTIME', ...a.slice(0, 6)), DATETIME2FROMPARTS: (a) => Y('MKTIME', ...a.slice(0, 6)),
    FROM_UNIXTIME: ([x, f]) => { const made = Y('FROMEPOCH', x); if (made) say('The time is given in UTC here.'); return made && f ? format(made, f) : made; },
    ADDDATE: ([x, n]) => add2(x, n, 1), SUBDATE: ([x, n]) => add2(x, n, -1),
    ADDTIME: ([x, n]) => (seconds(n) === undefined ? undefined : add(x, num(seconds(n)), 'SECOND')), SUBTIME: ([x, n]) => (seconds(n) === undefined ? undefined : add(x, num(-seconds(n)), 'SECOND')),
    TIMEDIFF: ([a, b]) => { const s = Y('SECS', when(a), when(b)); return s && clock(s); }, SEC_TO_TIME: ([s]) => clock(s),
    TIME_TO_SEC: ([x]) => { const s = seconds(x), [h, m, c] = ['HOUR', 'MINUTE', 'SECOND'].map((u) => s === undefined && part(u, x)); return s !== undefined ? num(s) : h && cond('$1 * 3600 + $2 * 60 + $3', h, m, c); },
    TIME: ([x, ...more]) => (x && !more.length ? Y('TIME', when(x)) : undefined), TIME_FORMAT: ([x, f]) => clockAs(x, value(f)) ?? format(x, f),
    TO_DAYS: ([x]) => { const d = diff('DAY', lit('1970-01-01', 'DATE'), x); return d && cond('$1 + 719528', d); }, MAKEDATE: ([y, n]) => { const d = Y('MKDATE', y, num(1), num(1)); return d && add(d, cond('$1 - 1', n), 'DAY'); },
    WEEK: ([x, mode]) => ({ mysql: { 0: () => week(x), 1: () => undefined, 3: () => part('WEEK', x), 5: () => week(x, 'MON') }[value(mode) ?? 0] }[from] ?? (() => part('WEEK', x)))?.(),
    YEARWEEK: ([x, mode]) => { const y = [1, 3].includes(value(mode)) || from === 'duckdb' ? isoYear(x) : undefined; return y && cond('$1 * 100 + $2', y, part('WEEK', x)); },
    DAYNAME: ([x]) => format(x, undefined, '{DAY}'), MONTHNAME: ([x]) => format(x, undefined, '{MONTH}'), ISODOW: ([x]) => { const d = part('DOW', x); return d && cond('($1 + 6) % 7 + 1', d); }, WEEKOFYEAR: ([x]) => part('WEEK', x),
    ISNUMERIC: ([x]) => { const n = Y('ISNUM', text(x)); return n && cond('CASE WHEN $1 THEN 1 ELSE 0 END', n); },
    SQUARE: ([x]) => cond('$1 * $1', x),
    ROUND: ([x, n, cut]) => (cut && value(cut) ? Y('CUT', x, n) : cut ? call('ROUND', x, n) : ROUND2.test(from) && !n && to === 'tsql' ? call('ROUND', x, 0) : undefined),
    TRUNCATE: ([x, n]) => Y('CUT', x, n ?? num(0)),
    JSON_UNQUOTE: ([x]) => (name(x) === 'XQ_JSON' ? Y('JSON', x.function.args[0], x.function.args[1], 'text') : undefined), JSON_EXTRACT_STRING: ([x, p]) => json(x, p, 'text', true), JSON_EXTRACT_PATH_TEXT: ([x, p, more]) => (more ? undefined : json(x, p, 'text', true)),
    JSON_LENGTH: ([x, p]) => (p ? undefined : Y('JSONLEN', x)), JSON_ARRAY_LENGTH: ([x, p]) => (p ? undefined : Y('JSONLEN', x)), JSONB_ARRAY_LENGTH: ([x]) => Y('JSONLEN', x), JSON_BUILD_OBJECT: (a) => Y('JSONOBJ', ...a), JSONB_BUILD_OBJECT: (a) => Y('JSONOBJ', ...a),
    ARRAY_LENGTH: ([x]) => count(x), LEN: ([x]) => count(x), LIST_CONTAINS: ([l, x]) => asList(l) && within(x, asList(l)), ARRAY_CONTAINS: ([l, x]) => asList(l) && within(x, asList(l)),
    CORR: ([x, y]) => Y('CORR', x, y), LNNVL: ([c]) => cond('($1) IS NOT TRUE', c),
    REGEXP_MATCH: ([x, p, f]) => (isText(p) ? extracted(x, p, /(^|[^\\])\((?!\?)/.test(value(p)) ? 1 : 0, value(f)) : undefined),
  };
  const count = (x) => (SPLITS.test(name(x)) ? cond('$1 + 1', parts(...x.function.args)) : asList(x) && to !== 'postgresql' && to !== 'duckdb' ? num(asList(x).length) : undefined);
  /**
   * The start of the 5 minutes, 2 hours, … a time is in. `origin` is where one of them starts;
   * XQ_BUCKET(time, seconds, seconds between 1970 and the first start after it).
   */
  const bucket = (x, step, origin) => {
    const all = isText(step) ? interval({ interval: { this: step } }) : interval(step), [n, u] = all?.length === 1 ? all[0] : [];
    const count1 = value(n), start = typeof origin === 'string' ? origin : (origin?.cast?.this ?? (name(origin) === 'XQ_LIT' ? origin.function.args[0] : origin))?.literal?.value;
    if (!Number.isInteger(count1) || count1 < 1 || !/^\d{4}-\d\d-\d\d([ T][\d:.]+)?$/.test(start ?? '')) return undefined;
    const size = { SECOND: 1, MINUTE: 60, HOUR: 3600, DAY: 86400, WEEK: 604800 }[u], from1970 = Date.parse(`${start.replace(' ', 'T')}${/[ T]/.test(start) ? '' : 'T00:00:00'}Z`) / 1000;
    if (!size) return count1 === 1 ? trunc(u, x) : undefined;
    const s = count1 * size, phase = ((from1970 % s) + s) % s;
    return !phase && count1 === 1 && u !== 'WEEK' ? trunc(u, x) : u === 'WEEK' && count1 === 1 && phase === 345600 ? trunc(u, x) : Y('BUCKET', when(x), s, phase);
  };
  const MONDAY = '2000-01-03';
  Object.assign(ANY, {
    DATE_BIN: ([n, x, o]) => bucket(x, n, o), TIME_BUCKET: ([n, x, o]) => bucket(x, n, o ?? MONDAY),
    DATE_BUCKET: ([u, n, x, o]) => (unit(u) && typeof value(n) === 'number' ? bucket(x, str(`${value(n)} ${unit(u)}`), o ?? '1900-01-01') : undefined),
    TOSTARTOFINTERVAL: ([x, n]) => bucket(x, n, MONDAY), TOSTARTOFFIVEMINUTES: ([x]) => bucket(x, str('5 minutes'), MONDAY), TOSTARTOFFIVEMINUTE: ([x]) => bucket(x, str('5 minutes'), MONDAY),
    TOSTARTOFTENMINUTES: ([x]) => bucket(x, str('10 minutes'), MONDAY), TOSTARTOFFIFTEENMINUTES: ([x]) => bucket(x, str('15 minutes'), MONDAY),
  });
  const add2 = (x, n, sign) => { const all = interval(n) ?? [[n, 'DAY']]; return all.reduce((acc, [amount, u]) => acc && add(acc, sign < 0 ? (typeof value(amount) === 'number' ? num(-value(amount)) : cond('-$1', amount)) : amount, u), x); };

  const OWN = {
    postgresql: {
      TO_CHAR: ([x, f]) => { const n = numberFormat(value(f)); return n && !['date', 'timestamp'].includes(typeOf(x)) ? number(x, n) : undefined; },
      FORMAT: (a) => printed(a, cats), TO_TIMESTAMP: ([x, f]) => (f ? undefined : Y('FROMEPOCH', x)),
      TRUNC: ([x, n]) => Y('CUT', x, n ?? num(0)), REGEXP_EXTRACT: undefined,
    },
    mysql: { FORMAT: ([x, n]) => (typeof value(n) === 'number' ? number(x, [value(n), true, 1]) : undefined), CHAR: ([n]) => Y('CHR', n) },
    tsql: {
      FORMAT: ([x, f]) => { const n = numberFormat(value(f), 'net'); return n && !['date', 'timestamp'].includes(typeOf(x)) ? number(x, n) : undefined; },
      STR: ([x, len, dec]) => number(x, [value(dec) ?? 0, false, 1, value(len) ?? 10]),
      PATINDEX: ([p, x]) => (isText(p) ? Y('REGPOS', x, asRegex(value(p)), 'i') : undefined),
      TRY_CONVERT: ([type, x, s]) => { if (!type?.data_type || s) return undefined; const made = { try_cast: { ...one('TRY_CAST(1 AS INT)', 'tsql').try_cast, this: x, to: type.data_type } }; return look('try_cast', made.try_cast) ?? made; },
    },
    sqlite: { PRINTF: (a) => printed(a, cats), FORMAT: (a) => printed(a, cats), CHAR: ([n, more]) => (more ? undefined : Y('CHR', n)) },
    duckdb: {
      PRINTF: (a) => printed(a, cat), FORMAT: (a) => printed(a, cat, true), TRUNC: ([x, n]) => Y('CUT', x, n ?? num(0)),
      REGEXP_EXTRACT: ([x, p, g]) => { const got = extracted(x, p, value(g) ?? 0); return got && cond('COALESCE($1, $2)', got, str('')); }, REGEXP_MATCHES: ([x, p, f]) => t.regex(x, p, /i/.test(value(f) ?? '') ? 'i' : 'c'),
      LIST_EXTRACT: ([l, i]) => nth(l, i),
    },
    oracle: {
      TO_CHAR: ([x, f]) => { if (!f) return Y('TEXT', x); const n = numberFormat(value(f)); return n && !['date', 'timestamp'].includes(typeOf(x)) ? number(x, n) : undefined; },
      TRUNC: ([x, n]) => (typeof value(n) === 'number' || (!n && ['int', 'number'].includes(typeOf(x))) ? Y('CUT', x, n ?? num(0)) : undefined), CONVERT: undefined,
    },
  };
  OWN.redshift = OWN.snowflake = OWN.postgresql;
  /** '%[0-9]%' of PATINDEX as a regular expression. */
  function asRegex(p) {
    const body = [...p.replace(/^%|%$/g, '').matchAll(/\[[^\]]+\]|[^]/g)].map(([x]) => (x === '%' ? '.*' : x === '_' ? '.' : x.length > 1 ? x : x.replace(/[.*+?^${}()|[\]\\]/, '\\$&'))).join('');
    return `${p[0] === '%' ? '' : '^'}${body}${p.at(-1) === '%' ? '' : '$'}`;
  }
  const own = OWN[from] ?? {};

  /** Values gathered in a list. Where there are no lists, the text of a JSON one stands in: LIST(value, 'DF ad', filter, sort keys). */
  const listed = (b, x) => {
    if (b.limit) return undefined;
    if (to === 'tsql' && /JSON/.test(name(x) ?? '')) { say('SQL Server cannot gather JSON objects in a list like this. Write SELECT … FOR JSON PATH instead.'); return undefined; }
    const keys = b.order_by?.length ? b.order_by : b.distinct && from !== 'sqlite' ? [{ this: x }] : [];
    // f or l: where the empty values stand, when that is not where the other database has them.
    const last = (d, desc) => (d === 'duckdb' ? true : ['postgresql', 'oracle'].includes(d) ? !desc : !!desc);
    const how = keys.map((o) => { const l = typeof o.nulls_first === 'boolean' ? !o.nulls_first : last(from, o.desc); return `${o.desc ? 'd' : 'a'}${l === last(to, o.desc) ? '' : l ? 'l' : 'f'}`; });
    if (to === 'mysql' && (b.filter || b.distinct || keys.length)) say.hint('MySQL cuts a list like this off at 1024 characters and then reports an error. Set group_concat_max_len higher for long ones.');
    const made = Y('LIST', x, `${b.distinct ? 'D' : ''}${b.filter ? 'F' : ''} ${how.join(' ')}`, ...(b.filter ? [b.filter] : []), ...keys.map((o) => o.this));
    return made && from === 'sqlite' ? cond("COALESCE($1, '[]')", made) : made;
  };
  /** The word for one node, undefined when the ordinary rules should see it. */
  const look = (k, b) => {
    switch (k) {
      case 'function': {
        const fn = b.name.toUpperCase();
        if ((LISTS.test(fn) && b.args.length === 1) || (OBJECTS.test(fn) && b.args.length === 2)) return look('aggregate_function', b);
        if (/^(LEFT|RIGHT)$/.test(fn) && typeof value(b.args[1]) === 'number' && value(b.args[1]) < 0) {
          const off = -value(b.args[1]);
          return fn === 'RIGHT' ? call('SUBSTRING', b.args[0], off + 1) : cond('CASE WHEN LENGTH($1) > $2 THEN SUBSTRING($1, 1, LENGTH($1) - $2) WHEN $1 IS NOT NULL THEN $3 END', b.args[0], num(off), str(''));
        }
        if (fn === 'REPLACE') return b.args.length === 3 ? look('replace', { this: b.args[0], old: b.args[1], new: b.args[2] }) : undefined;
        const f = Object.hasOwn(own, fn) ? own[fn] : ANY[fn];
        return Object.hasOwn(own, fn) || Object.hasOwn(ANY, fn) ? f?.(b.args, b) || undefined : undefined;
      }
      // MySQL's names for them; JSON_ARRAYAGG(x) there takes no more than x.
      case 'j_s_o_n_array_agg': return from === 'mysql' ? listed({ ...b, order_by: null }, b.this) : undefined;
      case 'j_s_o_n_object_agg': { const p = b.expressions[0]?.j_s_o_n_key_value, key = p?.this.var ? one(p.this.var.this, 'postgresql') : p?.this; return from === 'mysql' && p && b.expressions.length === 1 ? Y('OBJ', key, p.expression) : undefined; }
      case 'array_agg':
        if (['sqlite', 'mysql', 'tsql'].includes(to)) return listed(b, b.this);
        // PostgreSQL sorts to find the different ones, and so shows them sorted.
        return b.distinct && !b.order_by?.length && from === 'postgresql' && to === 'duckdb' ? { array_agg: { ...b, order_by: one('ARRAY_AGG(a ORDER BY a)', 'postgresql').array_agg.order_by.map((o) => ({ ...o, this: b.this })) } } : undefined;
      case 'initcap': return Y('INITCAP', b.this);
      case 'overlay': return b.length && Y('STUFF', b.this, b.from, b.length, b.replacement);
      case 'char_func': return b.args.length === 1 ? Y('CHR', b.args[0]) : undefined;
      case 'ceil': return b.decimals ? undefined : Y('CEIL', b.this);
      case 'str_position': return position(b.substr, b.this, b.position ?? undefined);
      case 'starts_with': return begins(b.this, b.expression);
      case 'contains': return holds(b.this, b.expression);
      case 'substring': {
        if (isText(b.start) && !b.length) return extracted(b.this, b.start, /(^|[^\\])\((?!\?)/.test(value(b.start)) ? 1 : 0);
        const at = value(b.start);
        // SQLite and Oracle count back from the end.
        if (!(at < 0) || !['sqlite', 'oracle', 'mysql'].includes(from) || ['sqlite', 'oracle', 'mysql'].includes(to)) return undefined;
        const tail = cond('CASE WHEN LENGTH($1) <= $2 THEN $1 ELSE RIGHT($1, $2) END', b.this, num(-at));
        return b.length ? call('SUBSTRING', tail, 1, b.length) : tail;
      }
      case 'length': return ['int', 'number'].includes(typeOf(b.this)) && ['postgresql', 'duckdb'].includes(to) && has('TEXT') ? { length: { ...b, this: Y('TEXT', b.this) } } : undefined;
      case 'replace': case 'replace_func': {
        // REPLACE ignores case in SQL Server only.
        const [x, a, w] = [b.this, b.old ?? b.from ?? b.expression, b.new ?? b.to ?? b.replacement];
        if (!x || !literal(a) || !w || name(x) === 'XQ_CS' || (from === 'tsql') === (to === 'tsql')) return undefined;
        if (to === 'tsql') return has('CS') ? call('REPLACE', Y('CS', x), a, w) : undefined;
        return t.words?.REGREP && to !== 'sqlite' ? call('XQ_REGREP', x, value(a).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), w, 'all', 'i') : undefined;
      }
      case 'similar_to': {
        if (!isText(b.pattern) || b.escape) return undefined;
        return t.regex(b.this, str(`^(?:${value(b.pattern).replace(/%/g, '.*').replace(/_/g, '.')})$`), 'c');
      }
      case 'at_time_zone': return name(b.this) === 'XQ_FROMEPOCH' && /^(utc|gmt|etc\/utc)$/i.test(value(b.zone) ?? '') ? b.this : undefined;
      case 'any': {
        const items = asList(b.subquery);
        return items && ['Eq', 'Neq'].includes(b.op ?? 'Eq') && (b.op ?? 'Eq') === 'Eq' ? within(b.this, items) : undefined;
      }
      case 'subscript': return typeOf(b.this) === 'text' && kind(b.this) !== 'function' && typeof value(b.index) === 'number' && value(b.index) > 0 && from === 'duckdb' ? call('SUBSTRING', b.this, b.index, 1) : nth(b.this, b.index);
      case 'array_slice': {
        const [a, z] = [value(b.start) ?? 1, value(b.end)];
        return from === 'duckdb' && typeOf(b.this) === 'text' && a > 0 && (b.end ? z > 0 : true) ? call('SUBSTRING', b.this, num(a), ...(b.end ? [num(z - a + 1)] : [])) : undefined;
      }
      case 'cardinality': return count(b.this);
      case 'json_extract': case 'json_extract_scalar': return json(b.this, b.path, k === 'json_extract' && !(from === 'sqlite' && !b.arrow_syntax) ? 'json' : 'text', b.arrow_syntax || b.hash_arrow_syntax);
      case 'json_value': return json(b.this, b.path, 'text');
      case 'json_array_length': return b.path ? undefined : Y('JSONLEN', b.this);
      case 'stddev': case 'stddev_samp': case 'stddev_pop': return deviation('SD', k === 'stddev_pop' || (k === 'stddev' && from === 'mysql') ? 'POP' : 'SAMP', b);
      case 'variance': case 'var_samp': case 'var_pop': return deviation('VAR', k === 'var_pop' || (k === 'variance' && from === 'mysql') ? 'POP' : 'SAMP', b);
      case 'aggregate_function': {
        const [x, y] = b.args, fn = b.name.toUpperCase();
        if (LISTS.test(fn) && b.args.length === 1 && !(fn === 'LIST' && !['sqlite', 'mysql', 'tsql'].includes(to))) return listed(b, x);
        if (OBJECTS.test(fn) && b.args.length === 2 && !b.distinct && !b.order_by?.length) return Y('OBJ', x, y, ...(b.filter ? [b.filter] : []));
        if (b.filter || b.distinct) return undefined;
        if (/^(ARG_?MAX|MAX_?BY|ARG_?MIN|MIN_?BY)$/.test(fn) && b.args.length === 2) return Y('ARGMAX', x, y, /MAX/.test(fn) ? 'DESC' : 'ASC', 'both');
        if (fn === 'CORR') return Y('CORR', x, y);
        const q = /^(QUANTILE|QUANTILE_CONT|QUANTILE_DISC)$/.exec(fn);
        return q && typeof value(y) === 'number' ? Y('PCTL', x, y, fn === 'QUANTILE_CONT' ? 'CONT' : 'DISC', 'ASC') : undefined;
      }
      // LOG(x) is to the base 10 here; where it is to the base e, it is read as LN.
      case 'log': return b.base ? undefined : Y('LOGTEN', b.this);
      case 'median': return b.filter || b.distinct ? undefined : Y('PCTL', b.this, 0.5, 'CONT', 'ASC');
      case 'mode': return b.this && kind(b.this) && kind(b.this) !== 'null' && !b.filter ? Y('MODE', b.this) : undefined;
      case 'any_value': return b.filter ? undefined : Y('ANYVAL', b.this);
      case 'within_group': {
        const fn = b.this.aggregate_function?.name.toUpperCase(), key = b.order_by?.[0];
        if (b.this.mode && key) return Y('MODE', key.this);
        const p = value(b.this.aggregate_function?.args[0]);
        if (!/^PERCENTILE_(CONT|DISC)$/.test(fn ?? '') || typeof p !== 'number' || !key) return undefined;
        return Y('PCTL', key.this, p, fn.slice(11), key.desc ? 'DESC' : 'ASC');
      }
      case 'window_function': {
        const inner = b.this;
        // MAX(a) KEEP (DENSE_RANK LAST ORDER BY b)
        if (b.keep && (inner.max || inner.min) && b.keep.order_by?.length === 1 && !b.over?.partition_by?.length) {
          const key = b.keep.order_by[0], first = !!b.keep.first;
          return Y('ARGMAX', (inner.max ?? inner.min).this, key.this, first === !!key.desc ? 'DESC' : 'ASC', '');
        }
        if (name(inner) === 'RATIO_TO_REPORT') { const sum = { window_function: { ...b, this: fill('SUM($1)', 'postgresql', inner.function.args) } }; return cond('$1 * 1.0 / NULLIF($2, 0)', inner.function.args[0], sum); }
        return undefined;
      }
      case 'count': return b.distinct && b.this?.tuple && ['sqlite', 'tsql', 'oracle', 'redshift'].includes(to) ? { count: { ...b, this: cat(b.this.tuple.expressions.flatMap((x, i) => (i ? [str('|'), x] : [x]))) } } : undefined;
      case 'count_if': return b.filter ? undefined : fill('COUNT(CASE WHEN $1 THEN 1 END)', 'postgresql', [b.this]);
      case 'is': return ['date', 'text', 'int', 'number', undefined].includes(typeOf(b.right)) && !b.right?.null && !b.right?.boolean ? { null_safe_eq: { ...one('a IS NOT DISTINCT FROM 1', 'postgresql').null_safe_eq, left: b.left, right: b.right } } : undefined;
      case 'collation': return /^nocase$/i.test(b.collation) && to !== 'sqlite' ? lower(b.this) : undefined;
      case 'xor': return cond('($1) <> ($2)', b.this, b.expression);
      case 'week_of_year': return part('WEEK', b.this);
      case 'day_of_month': return part('DAY', b.this);
      case 'epoch': return part('EPOCH', b.this);
      case 'typeof': return undefined;
      case 'next_day': {
        const day = 'SUN MON TUE WED THU FRI SAT'.split(' ').indexOf(String(value(b.expression) ?? '').slice(0, 3).toUpperCase()), d = part('DOW', b.this);
        return day < 0 || !d ? undefined : add(b.this, cond(`(${day + 6} - $1) % 7 + 1`, d), 'DAY');
      }
      case 'to_number': return b.format ? undefined : fill('CAST($1 AS DECIMAL(38, 10))', 'postgresql', [b.this]);
      case 'months_between': return undefined;
      case 'extract': {
        const u = String(typeof b.field === 'string' ? b.field : value(b.field) ?? Object.values(b.field ?? {})[0] ?? '').toUpperCase();
        const inner = kind(b.this) === 'paren' ? b.this.paren.this : b.this;
        if (u === 'ISODOW') { const d = part('DOW', b.this); return d && cond('($1 + 6) % 7 + 1', d); }
        if (u === 'ISOYEAR') return isoYear(b.this);
        if (u === 'YEAR_MONTH') { const y = part('YEAR', b.this); return y && cond('$1 * 100 + $2', y, part('MONTH', b.this)); }
        // The parts of an interval: how many whole ones, less what the next one up holds.
        const over = { DAY: 0, HOUR: 24, MINUTE: 60, SECOND: 60 }[u];
        const [z, a] = kind(inner) === 'sub' && ['date', 'timestamp'].includes(typeOf(inner.sub.left) ?? (typeOf(inner.sub.right) === 'timestamp' ? 'timestamp' : '')) ? [inner.sub.left, inner.sub.right] : [];
        if (a && over !== undefined && !interval(a)) { const n1 = elapsed(u, a, z); return n1 && (over ? cond(`$1 % ${over}`, n1) : n1); }
        if (name(inner) === 'AGE' && inner.function.args.length === 2) {
          const [late, early] = inner.function.args;
          return u === 'YEAR' ? elapsed('YEAR', early, late) : u === 'MONTH' ? elapsed('MONTH', early, late) && cond('$1 % 12', elapsed('MONTH', early, late)) : undefined;
        }
        return undefined;
      }
      case 'try_cast': return to === 'duckdb' || to === 'tsql' ? undefined : attempt(b.this, b.to);
      case 'div': return to === 'sqlite' && from !== 'sqlite' && typeOf(b.left) === 'number' && !/[.]/.test(String(b.left?.literal?.value ?? '')) ? { div: { ...b, left: cond('$1 * 1.0', b.left) } } : undefined;
      default: return undefined;
    }
  };
  return Object.assign(look, { week, isoYear });
}

/* ── what the second database says ───────────────────────────────────────── */

/** What gathers values in a list, and names with values in an object. */
export const LISTS = /^(JSONB?_AGG|JSON_GROUP_ARRAY|JSON_ARRAYAGG|LIST)$/i, OBJECTS = /^(JSONB?_OBJECT_AGG|JSON_GROUP_OBJECT|JSON_OBJECTAGG)$/i;
/** LIST's second argument, read: the filter and the sort keys with where they stand. */
const listAs = (v, sort) => {
  const [flags, ...keys] = v[1].split(' ').filter((x, i) => !i || x), first = flags.includes('F') ? 4 : 3;
  return { d: flags.includes('D') ? 'DISTINCT ' : '', only: flags.includes('F') ? '$3' : '', order: keys.map((k, i) => sort(`$${first + i}`, k[0] === 'd' ? ' DESC' : '', k[1])).join(', ') };
};
const nullsSaid = (x, desc, at) => `${x}${desc}${at ? ` NULLS ${at === 'l' ? 'LAST' : 'FIRST'}` : ''}`;
const nativeList = (fn) => (v) => { const { d, only, order } = listAs(v, nullsSaid); return `${fn}(${d}$1${order && ` ORDER BY ${order}`})${only && ` FILTER (WHERE ${only})`}`; };
const nativeObject = (fn) => (v, n) => `${fn}($1, $2)${n > 2 ? ' FILTER (WHERE $3)' : ''}`;
/** A value as JSON. */
const jsonText = { mysql: (x, type) => (type === 'text' ? `COALESCE(JSON_QUOTE(${x}), 'null')` : `JSON_EXTRACT(JSON_ARRAY(${x}), '$[0]')`),
  tsql: (x, type) => `COALESCE(${/^(int|number)$/.test(type) ? `CAST(${x} AS NVARCHAR(MAX))` : `'"' + STRING_ESCAPE(CAST(${x} AS NVARCHAR(MAX)), 'json') + '"'`}, 'null')` };
const each = (n, join = ', ', f = (i) => `$${i}`) => list(n, (i) => f(i)).join(join);
/** TRANSLATE as one REPLACE around another, when no step undoes the one before. */
const replaces = (start) => (v) => {
  const from = [...String(v[1])], to = [...String(v[2])];
  if (from.some((c, i) => to.slice(0, i).includes(c) && from.indexOf(c) === i)) return undefined;
  return from.reduce((acc, c, i) => (from.indexOf(c) === i ? `REPLACE(${acc}, ${quoted(c)}, ${quoted(to[i] ?? '')})` : acc), start);
};
const BIN = 'COLLATE Latin1_General_BIN2';
const NUMBER = "'^ *[+-]?([0-9]+[.]?[0-9]*|[.][0-9]+)([eE][+-]?[0-9]+)? *$'", INTEGER = "'^ *[+-]?[0-9]+ *$'", DAY = "'^[0-9]{4}-[0-9]{2}-[0-9]{2}'";
/** 30 February has the right shape too, and PostgreSQL stops at it. */
const REAL_DAY = "'^([0-9]{4}-((0[13578]|1[02])-(0[1-9]|[12][0-9]|3[01])|(0[469]|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|1[0-9]|2[0-8]))|([0-9]{2}(0[48]|[2468][048]|[13579][26])|([02468][048]|[13579][26])00)-02-29)$'";
const tries = (test, types) => (v) => `CASE WHEN ${test({ INT: INTEGER, NUMERIC: NUMBER, DATE: DAY, TIMESTAMP: DAY }[v[1]])} THEN CAST($1 AS ${types[v[1]] ?? v[1]}) END`;
/** The place in a sorted list, counted from 0, of the value a percentile asks for. */
const percentile = (item, count, whole, up) => (v) => {
  if (v[2] === 'DISC') return item(v[1] === 0 ? '0' : `${up(`${v[1]} * ${count}`)} - 1`);
  const at = `${v[1]} * (${count} - 1)`, lo = item(whole(at)), hi = item(up(at));
  return `${lo} + (${hi} - ${lo}) * (${at} - ${whole(at)})`;
};
const spreadOf = (avg, sqrt, n = 'COUNT($1)') => ({
  VAR: (v) => (v[1] === 'POP' ? avg : `${avg} * ${n} / NULLIF(${n} - 1, 0)`),
  SD: (v) => sqrt(v[1] === 'POP' ? avg : `${avg} * ${n} / NULLIF(${n} - 1, 0)`),
});
const both = (x, y) => `CASE WHEN ${y} IS NOT NULL THEN ${x} END`;
const alike = (sd) => { const [x, y] = [both('$1', '$2'), both('$2', '$1')]; return () => `(AVG(1.0 * $1 * $2) - AVG(1.0 * ${x}) * AVG(1.0 * ${y})) / NULLIF(${sd(x)} * ${sd(y)}, 0)`; };
const typed = (text, t, whole, dec) => (t === 'int' ? `CAST(${text} AS ${whole})` : t === 'number' ? `CAST(${text} AS ${dec})` : text);
const steps = (path) => [...path.slice(1).matchAll(/\.([A-Za-z_]\w*)|\."([^"]+)"|\[(\d+)\]/g)].map((m) => m[1] ?? m[2] ?? m[3]);
const picture = (v) => { const z = '0'.repeat(v[3] || 1); return `${v[2] ? `#,##${z.length > 1 ? z : '0'}` : z}${v[1] ? `.${'0'.repeat(v[1])}` : ''}`; };
const initial = (sub, isWord) => `CASE WHEN at_ = 1 OR NOT (${isWord(sub('at_ - 1'))}) THEN UPPER(${sub('at_')}) ELSE LOWER(${sub('at_')}) END`;
/** All matches of one set of characters, replaced one by one or run by run. */
const swapped = (walk, char, test, where1, put1) => (v) => {
  if (v[3] === 'first') { const p = typeof v[1] === 'string' && pieces(v[1], 0), at = p && !p.run && where1([undefined, v[1], v[4] === 'i' ? 'i' : undefined]); return at && put1(at, p.body.length); }
  const s = v[3] === 'all' && typeof v[1] === 'string' && typeof v[2] === 'string' && oneSet(v[1]);
  if (!s) return undefined;
  const last = s.run ? ` WHEN ${test(s, char('at_'))} AND at_ > 1 AND ${test(s, char('at_ - 1'))} THEN ''` : '';
  return walk(`CASE${last} WHEN ${test(s, char('at_'))} THEN $3 ELSE ${char('at_')} END`);
};
/** What EXTRACT gives is no integer in PostgreSQL. */
const wholeArg = (v, i) => (v[i - 1] === undefined ? `CAST($${i} AS INTEGER)` : `$${i}`);
const nullSafe = (x) => `CASE WHEN $1 IS NOT NULL THEN ${x} END`;

const PG = {
  LOGTEN: () => 'LOG10($1)',
  BUCKET: (v, n, t) => `DATE_BIN('${every(v).join(' ').toLowerCase()}${every(v)[0] > 1 ? 's' : ''}', ${moment(t)}, TIMESTAMP '${startAt('2000-01-01', v)}')`,
  REPEAT: () => 'REPEAT($1, $2)', ASCII: () => 'ASCII($1)', CHR: () => 'CHR($1)', TRIMC: (v) => `${v[2]}TRIM($1, $2)`, OCTETS: () => 'OCTET_LENGTH($1)', TRANS: () => 'TRANSLATE($1, $2, $3)', STUFF: () => 'OVERLAY($1 PLACING $4 FROM $2 FOR $3)',
  REGPOS: (v) => `REGEXP_INSTR($1, $2${v[2] ? ", 1, 1, 0, 'i'" : ''})`, REGEXTRACT: (v) => (v[2] ? `REGEXP_SUBSTR($1, $2, 1, 1, '', ${v[2]})` : 'REGEXP_SUBSTR($1, $2)'), HEXT: () => "UPPER(ENCODE(CONVERT_TO($1, 'UTF8'), 'hex'))", HEXN: () => 'UPPER(TO_HEX($1))',
  SD: (v) => `STDDEV_${v[1]}($1)`, VAR: (v) => `VAR_${v[1]}($1)`, CORR: () => 'CORR($1, $2)', MKDATE: (v) => `MAKE_DATE(${list(3, (i) => wholeArg(v, i)).join(', ')})`, MKTIME: (v) => `MAKE_TIMESTAMP(${list(6, (i) => (i < 6 ? wholeArg(v, i) : '$6')).join(', ')})`, HEAD: () => 'ARRAY_TO_STRING((STRING_TO_ARRAY($1, $2))[1:$3], $2)', TAIL: () => 'SPLIT_PART($1, $2, -1)', FROMEPOCH: () => "(TO_TIMESTAMP($1) AT TIME ZONE 'UTC')", TIME: () => 'CAST($1 AS TIME)',
  ISNUM: () => `$1 ~ ${NUMBER}`, CUT: (v, n) => (n > 1 && v[1] !== 0 ? 'TRUNC(CAST($1 AS NUMERIC), $2)' : 'TRUNC($1)'), JSON: (v) => `(CAST($1 AS JSONB) #>${v[2] === 'text' ? '>' : ''} ${quoted(`{${steps(v[1]).join(',')}}`)})`, JSONLEN: () => 'JSONB_ARRAY_LENGTH(CAST($1 AS JSONB))', JSONOBJ: (v, n) => `JSON_BUILD_OBJECT(${each(n)})`,
  NUM: (v) => `TO_CHAR($1, ${toCharFormat(v)})`, INITCAP: () => 'INITCAP($1)', CEIL: () => 'CEIL($1)', TRY: (v) => (v[1] === 'DATE' ? `CASE WHEN $1 ~ ${REAL_DAY} THEN CAST($1 AS DATE) END` : tries((p) => `$1 ~ ${p}`, { INT: 'INTEGER' })(v)),
  LIST: nativeList('JSON_AGG'), OBJ: nativeObject('JSON_OBJECT_AGG'),
  ARGMAX: (v) => `(ARRAY_AGG($1 ORDER BY $2 ${v[2]}) FILTER (WHERE ${v[3] ? '$1 IS NOT NULL AND ' : ''}$2 IS NOT NULL))[1]`, PCTL: (v) => `PERCENTILE_${v[2]}($2) WITHIN GROUP (ORDER BY $1${v[3] === 'DESC' ? ' DESC' : ''})`, MODE: () => 'MODE() WITHIN GROUP (ORDER BY $1)', ANYVAL: () => 'MIN($1)',
};
/** A time bucket of v[1] seconds as [5, 'MINUTE'], and the first start of one after `base`. */
/** A step in its largest unit that also fits where it starts. */
const every = (v, late = 0) => [['DAY', 86400], ['HOUR', 3600], ['MINUTE', 60], ['SECOND', 1]].filter(([, s]) => v[1] % s === 0 && late % s === 0).map(([u, s]) => [v[1] / s, u])[0];
const startAt = (base, v) => { const b = Date.parse(`${base}T00:00:00Z`) / 1000; return new Date((b + ((((v[2] - b) % v[1]) + v[1]) % v[1])) * 1000).toISOString().slice(0, 19).replace('T', ' ').replace(' 00:00:00', ''); };
const moment = (t) => (t[0] === 'date' ? 'CAST($1 AS TIMESTAMP)' : '$1');
const extractLite = (v) => {
  const run = typeof v[1] === 'string' && /^(\(?)\[?[^\]]*\]?\+(\)?)\$$/.test(v[1]) && oneSet(v[1].slice(0, -1));
  if (run?.run) return `NULLIF((${PLACES} SELECT SUBSTR($1, COALESCE(MAX(at_), 0) + 1) FROM places WHERE ${inLite(run, 'SUBSTR($1, at_, 1)', !run.not)}), '')`;
  const p = typeof v[1] === 'string' && pieces(v[1], v[2]);
  if (!p || (p.end && p.run && !p.run.any)) return undefined;
  const k = p.body.length;
  const length = !(p.run && p.to === k) ? String(p.to - p.from + 1) : p.run.any ? 'LENGTH($1)' : `COALESCE((SELECT MIN(z.at_) FROM places AS z WHERE z.at_ >= places.at_ + ${k} AND ${inLite(p.run, 'SUBSTR($1, z.at_, 1)', !p.run.not)}), LENGTH($1) + 1) - at_ - ${p.from}`;
  return `(${PLACES} SELECT SUBSTR($1, at_ + ${p.from}, ${length}) FROM places WHERE ${p.start ? 'at_ = 1 AND ' : ''}SUBSTR($1, at_) GLOB ${quoted(glob(p))} ORDER BY at_ LIMIT 1)`;
};
const extractTsql = (v) => {
  const p = typeof v[1] === 'string' && pieces(v[1], v[2]);
  if (!p || (p.end && p.run && !p.run.any)) return undefined;
  const k = p.body.length, text = p.body.map((t) => single(t)).join('');
  const at = `PATINDEX(${quoted(`${p.start ? '' : '%'}${text}${p.end && !p.run ? '' : '%'}`)}, $1${LETTER.test(text) ? ` ${BIN}` : ''})`;
  const rest = `SUBSTRING($1, ${at} + ${k}, 8000)`;
  const length = !(p.run && p.to === k) ? String(p.to - p.from + 1) : p.run.any ? '8000' : `PATINDEX(${quoted(`%[${p.run.not ? '' : '^'}${p.run.set}]%`)}, ${rest} + ${quoted(outside(p.run))}${LETTER.test(p.run.set) ? ` ${BIN}` : ''}) - 1 + ${k - p.from}`;
  return `CASE WHEN ${at} > 0 THEN SUBSTRING($1, ${at} + ${p.from}, ${length}) END`;
};
const charsIn = (v) => typeof v[1] === 'string' && !/[\]^]/.test(v[1]);
/** The characters as they stand in [ ]: a dash comes last there. */
const inBrackets = (s) => s.replaceAll('-', '') + (s.includes('-') ? '-' : '');
const TLIST = "'[' + STRING_AGG(CAST($1 AS NVARCHAR(MAX)), ',') WITHIN GROUP (ORDER BY $1) + ']'";
const down = (make) => (v, n, t) => make(v[3] === 'DESC' ? [v[0], 1 - v[1], v[2]] : v, n, t);
const MLIST = "GROUP_CONCAT($1 ORDER BY $1 SEPARATOR ',')";

export const WORDS = {
  postgresql: PG,
  duckdb: {
    PAIR: () => `JSON_EXTRACT_STRING($1, '$."' || $2 || '"')`, MOD: () => '$1 % $2',
    ...PG, BUCKET: (v, n, t) => PG.BUCKET(v, n, t).replace(/DATE_BIN\('(.*?)',/, "TIME_BUCKET(INTERVAL '$1',"), HEAD: () => 'ARRAY_TO_STRING((STRING_SPLIT($1, $2))[1:$3], $2)', TRIMC: (v) => `${v[2] === 'B' ? '' : v[2]}TRIM($1, $2)`, OCTETS: () => 'STRLEN($1)', STUFF: () => 'LEFT($1, $2 - 1) || $4 || SUBSTRING($1, $2 + $3)', REGPOS: (v) => `CASE WHEN REGEXP_MATCHES($1, ${v[2] ? quoted(`(?i)${v[1]}`) : '$2'}) THEN STRPOS($1, REGEXP_EXTRACT($1, ${v[2] ? quoted(`(?i)${v[1]}`) : '$2'})) WHEN $1 IS NOT NULL THEN 0 END`,
    REGEXTRACT: (v) => `CASE WHEN REGEXP_MATCHES($1, $2) THEN REGEXP_EXTRACT($1, $2${v[2] ? ', $3' : ''}) END`, HEXT: () => 'HEX($1)', HEXN: () => 'HEX($1)', FROMEPOCH: () => 'MAKE_TIMESTAMP(CAST(CAST($1 AS DOUBLE) * 1000000 AS BIGINT))', ISNUM: () => 'TRY_CAST($1 AS DOUBLE) IS NOT NULL', CUT: (v, n) => (n > 1 && v[1] ? `TRUNC($1 * ${10 ** v[1]}) / ${10 ** v[1]}` : 'TRUNC($1)'),
    JSON: (v) => `JSON_EXTRACT${v[2] === 'text' ? '_STRING' : ''}($1, $2)`, JSONLEN: () => 'JSON_ARRAY_LENGTH($1)', JSONOBJ: (v, n) => `JSON_OBJECT(${each(n)})`, NUM: (v) => `FORMAT('{:${v[2] ? ',' : ''}${v[3] > 1 ? `0${v[3] + (v[1] ? v[1] + 1 : 0)}` : ''}.${v[1]}f}', CAST(ROUND($1, ${v[1]}) AS DOUBLE))`,
    LIST: (v) => `TO_JSON(${nativeList('LIST')(v)})`, OBJ: (v, n) => (n > 2 ? 'TO_JSON(MAP(LIST($1) FILTER (WHERE $3), LIST($2) FILTER (WHERE $3)))' : 'JSON_GROUP_OBJECT($1, $2)'),
    INITCAP: () => `(SELECT STRING_AGG(${initial((i) => `SUBSTRING($1, ${i}, 1)`, (c) => `REGEXP_MATCHES(${c}, '[[:alnum:]]')`)}, '' ORDER BY at_) FROM (SELECT UNNEST(RANGE(1, LENGTH($1) + 1)) AS at_) AS places)`,
    ARGMAX: (v) => `ARG_M${v[2] === 'DESC' ? 'AX' : 'IN'}($1, $2)`, MODE: () => 'MODE($1)', ANYVAL: () => 'ANY_VALUE($1)', TRY: (v) => `TRY_CAST($1 AS ${{ INT: 'INTEGER', NUMERIC: 'DOUBLE' }[v[1]] ?? v[1]})`, PCTL: (v, n, t) => `QUANTILE_${v[2]}(${v[2] === 'CONT' && !['date', 'timestamp'].includes(t[0]) ? 'CAST($1 AS DOUBLE)' : '$1'}, ${v[3] === 'DESC' ? 1 - v[1] : v[1]})`,
  },
  mysql: {
    LOGTEN: () => 'LOG10($1)',
    BUCKET: (v) => { const [k, u] = every(v), o = `TIMESTAMP '${startAt('1970-01-01', v).padEnd(19, ' 00:00:00')}'`; return `TIMESTAMPADD(${u}, FLOOR(TIMESTAMPDIFF(${u}, ${o}, $1) / ${k}) * ${k}, ${o})`; },
    LIST: (v, n, t) => {
      const { d, only, order } = listAs(v, (x, desc, at) => `${at ? `${x} IS ${at === 'l' ? '' : 'NOT '}NULL, ` : ''}${x}${desc}`), one = jsonText.mysql('$1', t[0]);
      return d || only || order ? `CAST(CONCAT('[', GROUP_CONCAT(${d}${only ? `CASE WHEN ${only} THEN ${one} END` : one}${order && ` ORDER BY ${order}`} SEPARATOR ','), ']') AS JSON)` : 'JSON_ARRAYAGG($1)';
    },
    OBJ: (v, n, t) => `CAST(CONCAT('{', GROUP_CONCAT(${n > 2 ? 'CASE WHEN $3 THEN ' : ''}CONCAT(JSON_QUOTE(${t[0] === 'text' ? '$1' : 'CAST($1 AS CHAR)'}), ':', ${jsonText.mysql('$2', t[1])})${n > 2 ? ' END' : ''} SEPARATOR ','), '}') AS JSON)`, PAIR: () => `JSON_UNQUOTE(JSON_EXTRACT($1, CONCAT('$."', $2, '"')))`,
    HEAD: () => 'SUBSTRING_INDEX($1, $2, $3)', TAIL: () => 'SUBSTRING_INDEX($1, $2, -1)', REPEAT: PG.REPEAT, ASCII: () => 'ORD($1)', CHR: () => nullSafe('CHAR($1 USING utf8mb4)'), OCTETS: PG.OCTETS, TRANS: replaces('$1'), STUFF: () => 'INSERT($1, $2, $3, $4)', REGPOS: (v) => `REGEXP_INSTR($1, $2, 1, 1, 0, '${v[2] ?? 'c'}')`,
    TRIMC: (v) => (v[1]?.length === 1 ? `TRIM(${{ L: 'LEADING', R: 'TRAILING', B: 'BOTH' }[v[2]]} $2 FROM $1)` : charsIn(v) ? `REGEXP_REPLACE($1, ${quoted({ L: `^[${inBrackets(v[1])}]+`, R: `[${inBrackets(v[1])}]+$`, B: `^[${inBrackets(v[1])}]+|[${inBrackets(v[1])}]+$` }[v[2]])}, '', 1, 0, 'c')` : undefined),
    REGEXTRACT: (v) => (v[2] ? (typeof v[1] === 'string' ? `REGEXP_REPLACE(REGEXP_SUBSTR($1, $2, 1, 1, 'c'), ${quoted(`^(?:${v[1]})$`)}, '$${v[2]}', 1, 1, 'c')` : undefined) : "REGEXP_SUBSTR($1, $2, 1, 1, 'c')"), HEXT: () => 'HEX($1)', HEXN: () => 'HEX($1)', SD: PG.SD, VAR: PG.VAR, CORR: alike((x) => `STDDEV_POP(${x})`),
    MKDATE: () => "STR_TO_DATE(CONCAT($1, '-', $2, '-', $3), '%Y-%c-%e')", MKTIME: () => "STR_TO_DATE(CONCAT($1, '-', $2, '-', $3, ' ', $4, ':', $5, ':', $6), '%Y-%c-%e %k:%i:%s')", FROMEPOCH: () => "DATE_ADD(CAST('1970-01-01 00:00:00' AS DATETIME), INTERVAL $1 SECOND)", TIME: () => 'TIME($1)', ISNUM: () => `REGEXP_LIKE($1, ${NUMBER})`, CUT: (v, n) => (n > 1 ? 'TRUNCATE($1, $2)' : 'TRUNCATE($1, 0)'),
    JSON: (v) => (v[2] === 'text' ? "JSON_UNQUOTE(NULLIF(JSON_EXTRACT($1, $2), CAST('null' AS JSON)))" : 'JSON_EXTRACT($1, $2)'), JSONLEN: () => 'JSON_LENGTH($1)', JSONOBJ: (v, n) => `JSON_OBJECT(${each(n)})`,
    NUM: (v) => { const f = (x) => (v[2] ? `FORMAT(${x}, $2)` : `REPLACE(FORMAT(${x}, $2), ',', '')`), w = v[3] + (v[1] ? v[1] + 1 : 0); return v[3] > 1 ? `CONCAT(CASE WHEN $1 < 0 THEN '-' ELSE '' END, LPAD(${f('ABS($1)')}, GREATEST(${w}, CHAR_LENGTH(${f('ABS($1)')})), '0'))` : f('$1'); },
    INITCAP: () => walkMysql(initial((i) => `SUBSTRING($1, ${i}, 1)`, (c) => `REGEXP_LIKE(${c}, '[[:alnum:]]')`)), CEIL: PG.CEIL, TRY: tries((p) => `REGEXP_LIKE($1, ${p})`, { INT: 'SIGNED', NUMERIC: 'DOUBLE', TIMESTAMP: 'DATETIME' }),
    ARGMAX: (v, n, t) => typed(`SUBSTRING_INDEX(GROUP_CONCAT(${both('$1', '$2')} ORDER BY $2 ${v[2]} SEPARATOR '|~|'), '|~|', 1)`, t[0], 'SIGNED', 'DOUBLE'),
    PCTL: down(percentile((i) => `SUBSTRING_INDEX(SUBSTRING_INDEX(${MLIST}, ',', ${i} + 1), ',', -1)`, 'COUNT($1)', (x) => `FLOOR(${x})`, (x) => `CEIL(${x})`)), ANYVAL: () => 'MIN($1)', CS: () => '$1 COLLATE utf8mb4_bin',
  },
  tsql: {
    LOGTEN: () => 'LOG10($1)',
    // Seconds since 1900 are too many for DATEDIFF.
    BUCKET: (v) => { const [k, u] = every(v, v[2]), o = startAt(u === 'SECOND' ? '2000-01-01' : '1900-01-01', v); return `DATEADD(${u}, DATEDIFF(${u}, '${o}', $1) / ${k} * ${k}, CAST('${o}' AS DATETIME2))`; },
    LIST: (v, n, t) => {
      const { d, only, order } = listAs(v, (x, desc, at) => `${at ? `CASE WHEN ${x} IS NULL THEN ${at === 'l' ? '1 ELSE 0' : '0 ELSE 1'} END, ` : ''}${x}${desc}`);
      if (d) throw new Error('SQL Server cannot gather different values in a list (DISTINCT). Select them with DISTINCT in a subquery first.');
      return !t[0] ? undefined : `'[' + STRING_AGG(${only ? `CASE WHEN ${only} THEN ${jsonText.tsql('$1', t[0])} END` : jsonText.tsql('$1', t[0])}, ',')${order && ` WITHIN GROUP (ORDER BY ${order})`} + ']'`;
    },
    OBJ: (v, n, t) => (t[1] ? `'{' + STRING_AGG(${n > 2 ? 'CASE WHEN $3 THEN ' : ''}'"' + STRING_ESCAPE(CAST($1 AS NVARCHAR(MAX)), 'json') + '":' + ${jsonText.tsql('$2', t[1])}${n > 2 ? ' END' : ''}, ',') + '}'` : undefined),
    HEAD: () => `(SELECT STRING_AGG(value, $2) WITHIN GROUP (ORDER BY CAST([key] AS INT)) FROM OPENJSON('["' + REPLACE(STRING_ESCAPE($1, 'json'), $2, '","') + '"]') WHERE CAST([key] AS INT) < $3)`, TAIL: () => 'RIGHT($1, CHARINDEX(REVERSE($2), REVERSE($1) + REVERSE($2)) - 1)',
    MODE: () => `(SELECT TOP 1 value FROM OPENJSON('["' + STRING_AGG(STRING_ESCAPE(CAST($1 AS NVARCHAR(MAX)), 'json'), '","') + '"]') GROUP BY value ORDER BY COUNT(*) DESC, 1)`, JSONOBJ: (v, n) => (v.every((x, i) => i % 2 || typeof x === 'string') ? `(SELECT ${list(n / 2, (i) => `$${2 * i} AS [${v[2 * i - 2]}]`).join(', ')} FOR JSON PATH, WITHOUT_ARRAY_WRAPPER, INCLUDE_NULL_VALUES)` : undefined),
    REPEAT: () => 'REPLICATE($1, $2)', ASCII: () => 'UNICODE($1)', CHR: () => 'NCHAR($1)', OCTETS: () => 'DATALENGTH(CAST($1 AS VARCHAR(MAX)))', TRANS: replaces(`$1 ${BIN}`), STUFF: () => 'STUFF($1, $2, $3, $4)',
    TRIMC: (v) => { const c = charsIn(v) && ['~', '|', 'x'].find((x) => !v[1].includes(x)), test = quoted(`%[^${inBrackets(String(v[1]))}]%`); const bin = LETTER.test(v[1]) ? ` ${BIN}` : ''; return v[2] === 'B' ? `TRIM($2 FROM $1${bin})` : !c ? undefined : v[2] === 'L' ? `SUBSTRING($1, PATINDEX(${test}, $1 + '${c}'${bin}), 8000)` : `LEFT($1, LEN($1 + '${c}') - PATINDEX(${test}, REVERSE($1) + '${c}'${bin}))`; },
    REGEX: (v) => (typeof v[1] === 'string' ? matcher(v[1], v[2] === 'i', false) : undefined), REGPOS: (v) => { const p = typeof v[1] === 'string' && pieces(v[1], 0); return p && !(p.end && p.run) ? `PATINDEX(${quoted(`${p.start ? '' : '%'}${p.body.map((t) => single(t)).join('')}${p.end ? '' : '%'}`)}, $1${v[2] !== 'i' && LETTER.test(v[1]) ? ` ${BIN}` : ''})` : undefined; },
    REGEXTRACT: extractTsql, REGREP: swapped(walkTsql, (i) => `SUBSTRING($1, ${i}, 1)`, (s, x) => inTsql(s, x), (v) => WORDS.tsql.REGPOS(v), (at, n) => `CASE WHEN ${at} > 0 THEN STUFF($1, ${at}, ${n}, $3) ELSE $1 END`), HEXT: () => 'CONVERT(VARCHAR(MAX), CAST(CAST($1 AS VARCHAR(MAX)) AS VARBINARY(MAX)), 2)', HEXN: () => "FORMAT(CAST($1 AS BIGINT), 'X')",
    SD: (v) => `STDEV${v[1] === 'POP' ? 'P' : ''}($1)`, VAR: (v) => `VAR${v[1] === 'POP' ? 'P' : ''}($1)`, CORR: alike((x) => `STDEVP(${x})`), MKDATE: () => 'DATEFROMPARTS($1, $2, $3)', MKTIME: () => 'DATETIME2FROMPARTS($1, $2, $3, $4, $5, $6, 0, 0)', FROMEPOCH: () => "DATEADD(SECOND, $1, CAST('1970-01-01' AS DATETIME2))", TIME: () => 'CAST($1 AS TIME(0))',
    CUT: (v, n) => (n > 1 ? 'ROUND($1, $2, 1)' : 'ROUND($1, 0, 1)'), JSON: (v) => (v[2] === 'text' ? 'JSON_VALUE($1, $2)' : 'COALESCE(JSON_QUERY($1, $2), JSON_VALUE($1, $2))'), JSONLEN: () => '(SELECT COUNT(*) FROM OPENJSON($1))', NUM: (v) => `FORMAT($1, '${picture(v)}')`,
    INITCAP: () => walkTsql(initial((i) => `SUBSTRING($1, ${i}, 1)`, (c) => `${c} LIKE '[A-Za-z0-9]'`)), CEIL: () => 'CEILING($1)',
    ARGMAX: (v, n, t) => typed(`(SELECT TOP 1 best FROM OPENJSON('[' + STRING_AGG('["' + STRING_ESCAPE(CAST($1 AS NVARCHAR(MAX)), 'json') + '","' + CAST($2 AS NVARCHAR(MAX)) + '"]', ',') + ']') WITH (best NVARCHAR(MAX) '$[0]', of_ ${{ int: 'FLOAT', number: 'FLOAT', date: 'DATETIME2', timestamp: 'DATETIME2' }[t[1]] ?? 'NVARCHAR(MAX)'} '$[1]') AS pairs ORDER BY ${t[1] ? '' : `TRY_CAST(of_ AS FLOAT) ${v[2]}, `}of_ ${v[2]})`, t[0], 'BIGINT', 'FLOAT'),
    PCTL: (v, n, t) => `(SELECT TOP 1 PERCENTILE_${v[2]}($2) WITHIN GROUP (ORDER BY ${t[0] === 'text' ? 'value' : 'CAST(value AS FLOAT)'}${v[3] === 'DESC' ? ' DESC' : ''}) OVER () FROM OPENJSON('["' + STRING_AGG(${t[0] === 'text' ? "STRING_ESCAPE($1, 'json')" : 'CAST($1 AS NVARCHAR(MAX))'}, '","') + '"]'))`, ANYVAL: () => 'MIN($1)', CS: () => `$1 ${BIN}`,
  },
  sqlite: {
    LOGTEN: () => 'LOG10($1)',
    BUCKET: (v) => (v[2] ? `DATETIME((STRFTIME('%s', $1) - ${v[2]}) / ${v[1]} * ${v[1]} + ${v[2]}, 'unixepoch')` : `DATETIME(STRFTIME('%s', $1) / ${v[1]} * ${v[1]}, 'unixepoch')`),
    MOD: () => 'MOD($1, $2)', LIST: (v) => { const { d, only, order } = listAs(v, nullsSaid); return d || only || order ? `JSON('[' || GROUP_CONCAT(${d}JSON_QUOTE($1)${d ? '' : ", ','"}${order && ` ORDER BY ${order}`})${only && ` FILTER (WHERE ${only})`} || ']')` : 'JSON_GROUP_ARRAY($1)'; }, OBJ: nativeObject('JSON_GROUP_OBJECT'),
    HEAD: () => `(SELECT GROUP_CONCAT(value, $2 ORDER BY key) FROM JSON_EACH('[' || REPLACE(JSON_QUOTE($1), $2, '","') || ']') WHERE key < $3)`, TAIL: () => `JSON_EXTRACT('[' || REPLACE(JSON_QUOTE($1), $2, '","') || ']', '$[#-1]')`,
    MODE: () => '(SELECT value FROM JSON_EACH(JSON_GROUP_ARRAY($1)) WHERE value IS NOT NULL GROUP BY value ORDER BY COUNT(*) DESC, 1 LIMIT 1)', REPEAT: (v) => (typeof v[1] === 'number' ? "REPLACE(HEX(ZEROBLOB($2)), '00', $1)" : "CASE WHEN $2 IS NOT NULL THEN REPLACE(HEX(ZEROBLOB($2)), '00', $1) END"), ASCII: () => 'UNICODE($1)', CHR: () => nullSafe('CHAR($1)'), TRIMC: (v) => `${v[2] === 'B' ? '' : v[2]}TRIM($1, $2)`, OCTETS: () => 'LENGTH(CAST($1 AS BLOB))', TRANS: replaces('$1'), STUFF: () => 'SUBSTR($1, 1, $2 - 1) || $4 || SUBSTR($1, $2 + $3)',
    REGEX: (v) => (typeof v[1] === 'string' ? matcher(v[1], v[2] === 'i', true) : undefined), REGPOS: (v) => { const p = typeof v[1] === 'string' && pieces(v[1], 0); return p && !(p.end && p.run) ? nullSafe(`(${PLACES} SELECT COALESCE(MIN(at_), 0) FROM places WHERE ${p.start ? 'at_ = 1 AND ' : ''}${v[2] === 'i' ? `LOWER(SUBSTR($1, at_)) GLOB ${quoted(glob(p).toLowerCase())}` : `SUBSTR($1, at_) GLOB ${quoted(glob(p))}`})`) : undefined; },
    REGEXTRACT: extractLite, REGREP: swapped(walkLite, (i) => `SUBSTR($1, ${i}, 1)`, (s, x) => inLite(s, x), (v) => WORDS.sqlite.REGPOS(v), (at, n) => `CASE WHEN ${at} > 0 THEN SUBSTR($1, 1, ${at} - 1) || $3 || SUBSTR($1, ${at} + ${n}) ELSE $1 END`), HEXT: () => nullSafe('HEX($1)'), HEXN: () => nullSafe("PRINTF('%X', $1)"),
    ...spreadOf('(AVG(1.0 * $1 * $1) - AVG($1) * AVG($1))', (x) => `SQRT(${x})`), CORR: alike((x) => `SQRT(AVG(1.0 * ${x} * ${x}) - AVG(${x}) * AVG(${x}))`),
    MKDATE: () => "PRINTF('%04d-%02d-%02d', $1, $2, $3)", MKTIME: () => "PRINTF('%04d-%02d-%02d %02d:%02d:%02d', $1, $2, $3, $4, $5, $6)", FROMEPOCH: () => "DATETIME($1, 'unixepoch')", TIME: () => 'TIME($1)', ISNUM: () => "($1 GLOB '*[0-9]*' AND LTRIM($1, '+-0123456789.') = '' AND NOT ($1 GLOB '*.*.*') AND NOT (SUBSTR($1, 2) GLOB '*[+-]*'))",
    CUT: (v, n) => (n > 1 && v[1] ? (typeof v[1] === 'number' && v[1] > 0 ? `CAST(ROUND($1 * ${10 ** v[1]}, 6) AS INTEGER) / ${10 ** v[1]}.0` : undefined) : 'CAST($1 AS INTEGER)'),
    JSON: (v) => (v[2] === 'text' ? "CASE JSON_TYPE($1, $2) WHEN 'true' THEN 'true' WHEN 'false' THEN 'false' ELSE CAST(JSON_EXTRACT($1, $2) AS TEXT) END" : '$1 -> $2'), JSONLEN: () => 'JSON_ARRAY_LENGTH($1)', JSONOBJ: (v, n) => `JSON_OBJECT(${each(n)})`,
    NUM: (v) => nullSafe(`PRINTF('%${v[2] ? ',' : ''}${v[3] > 1 ? `0${v[3] + (v[1] ? v[1] + 1 : 0)}` : ''}.${v[1]}f', $1)`), INITCAP: () => walkLite(initial((i) => `SUBSTR($1, ${i}, 1)`, (c) => `${c} GLOB '[A-Za-z0-9]'`)), CEIL: PG.CEIL,
    TRY: (v) => ({ INT: "CASE WHEN TRIM($1) GLOB '*[0-9]' AND TRIM($1) GLOB '[0-9+-]*' AND NOT (SUBSTR(TRIM($1), 2) GLOB '*[^0-9]*') THEN CAST($1 AS INTEGER) END", NUMERIC: "CASE WHEN $1 GLOB '*[0-9]*' AND LTRIM(TRIM($1), '+-0123456789.') = '' AND NOT ($1 GLOB '*.*.*') AND NOT (SUBSTR(TRIM($1), 2) GLOB '*[+-]*') THEN CAST($1 AS REAL) END", DATE: 'CASE WHEN DATE($1) = $1 THEN $1 END', TIMESTAMP: 'DATETIME($1)' })[v[1]],
    ARGMAX: (v) => `JSON_EXTRACT('[' || GROUP_CONCAT(JSON_QUOTE($1), ',' ORDER BY $2 ${v[2]}) FILTER (WHERE ${v[3] ? '$1 IS NOT NULL AND ' : ''}$2 IS NOT NULL) || ']', '$[0]')`,
    PCTL: down(percentile((i) => `JSON_EXTRACT('[' || GROUP_CONCAT(JSON_QUOTE($1), ',' ORDER BY $1) FILTER (WHERE $1 IS NOT NULL) || ']', '$[' || (${i}) || ']')`, 'COUNT($1)', (x) => `CAST(${x} AS INTEGER)`, (x) => `CAST(CEIL(${x}) AS INTEGER)`)), ANYVAL: () => 'MIN($1)',
  },
  oracle: {
    LOGTEN: () => 'LOG(10, $1)',
    BUCKET: (v) => { const o = `TO_DATE('${startAt('2000-01-01', v).padEnd(19, ' 00:00:00')}', 'YYYY-MM-DD HH24:MI:SS')`; return `${o} + FLOOR(ROUND((CAST($1 AS DATE) - ${o}) * 86400) / ${v[1]}) * ${v[1]} / 86400`; },
    ASCII: PG.ASCII, CHR: PG.CHR, TRIMC: (v) => ({ L: 'LTRIM($1, $2)', R: 'RTRIM($1, $2)', B: 'LTRIM(RTRIM($1, $2), $2)' })[v[2]], OCTETS: () => 'LENGTHB($1)', TRANS: (v) => (v[2] ? 'TRANSLATE($1, $2, $3)' : undefined), STUFF: () => 'SUBSTR($1, 1, $2 - 1) || $4 || SUBSTR($1, $2 + $3)', REGPOS: (v) => `REGEXP_INSTR($1, $2${v[2] ? ", 1, 1, 0, 'i'" : ''})`, REGEXTRACT: (v) => `REGEXP_SUBSTR($1, $2${v[2] ? `, 1, 1, 'c', ${v[2]}` : ''})`,
    SD: PG.SD, VAR: PG.VAR, CORR: PG.CORR, MKDATE: () => "TO_DATE($1 || '-' || $2 || '-' || $3, 'YYYY-MM-DD')", FROMEPOCH: () => "DATE '1970-01-01' + $1 / 86400", CUT: (v, n) => (n > 1 && v[1] !== 0 ? 'TRUNC($1, $2)' : 'TRUNC($1)'), JSON: (v) => (v[2] === 'text' ? 'JSON_VALUE($1, $2)' : 'JSON_QUERY($1, $2)'),
    NUM: (v) => `TO_CHAR($1, ${toCharFormat(v)})`, INITCAP: PG.INITCAP, CEIL: PG.CEIL, TRY: tries((p) => `REGEXP_LIKE($1, ${p})`, { INT: 'INTEGER', NUMERIC: 'NUMBER' }), ARGMAX: (v) => `MAX($1) KEEP (DENSE_RANK FIRST ORDER BY $2 ${v[2]} NULLS LAST)`, PCTL: PG.PCTL, MODE: () => 'STATS_MODE($1)', ANYVAL: () => 'MIN($1)', HEXN: () => "TRIM(TO_CHAR($1, 'XXXXXXXXXXXX'))",
  },
};
