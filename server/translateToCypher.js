/**
 * The plain form of a query (translatePlain.js) as Cypher for Neo4j 5.
 *
 * A table is a label, a row is a node, and NULL is a property that is not
 * there. Conditions need no care: Cypher has SQL's true, false and NULL. What
 * needs some is written with CASE: the sum of nothing is 0 here, and a few
 * functions fail on NULL. No name is used twice in one query.
 */
import { No, aggregates, isDay, isNumber, lit, output, parts, same, some } from './translatePlain.js';

const no = (what) => { throw new No(what); };
const WORDS = new Set('all and any as asc ascending by call case contains create delete desc descending detach distinct else end ends exists false foreach in is limit load match merge none not null on optional or order remove return set single skip starts then true union unwind use when where with xor yield'.split(' '));
/** A backtick can also be written \u0060, which ends the name just as well: no backslash gets in. */
export const name = (n) => (/^[A-Za-z_]\w*$/.test(n) && !WORDS.has(n.toLowerCase()) ? n : `\`${String(n).replaceAll('\\', '\\u005c').replaceAll('`', '``')}\``);
const quote = (v) => `'${String(v).replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

/* ── brackets, only where they are needed ────────────────────────────────── */

const RANK = new Map([['OR', 1], ['AND', 2], ['NOT', 3], ...['=', '<>', '<', '<=', '>', '>=', '=~', 'IN', 'IS', 'STARTS', 'ENDS', 'CONTAINS'].map((w) => [w, 4]), ['+', 5], ['-', 5], ['*', 6], ['/', 6], ['%', 6], ['^', 7]]);
const [AND, NOT, SIDE, ONE] = [2, 3, 5, 8];
/** `text`, in brackets when something in it binds less than `least`. */
function tight(text, least = ONE) {
  let deep = 0;
  for (const [m] of text.matchAll(/'(?:\\[\s\S]|[^'\\])*'|`[^`]*`|[([{]|[)\]}]|[^\s()[\]{}'`]+/g)) {
    if (/^[([{]$|^CASE$/.test(m)) deep++;
    else if (/^[)\]}]$|^END$/.test(m)) deep--;
    else if (!deep && RANK.get(m) < least) return `(${text})`;
  }
  return least === ONE && text.startsWith('CASE') ? `(${text})` : text;
}

/* ── values ──────────────────────────────────────────────────────────────── */

const FLIP = { '=': '<>', '<>': '=', '<': '>=', '>=': '<', '>': '<=', '<=': '>' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const PART = { year: 'year', month: 'month', day: 'day', hour: 'hour', minute: 'minute', quarter: 'quarter', week: 'week', doy: 'ordinalDay', isodow: 'dayOfWeek', isoyear: 'weekYear' };
const SECONDS = { day: 86400, hour: 3600, minute: 60, second: 1 };
/** Where the parts of a date stand in its text, 2026-03-01T08:30:00. */
const PLACE = { YYYY: [0, 4], YY: [2, 2], MM: [5, 2], DD: [8, 2], HH24: [11, 2], MI: [14, 2], SS: [17, 2] };
const PLAIN = '0000-00-00T00:00:00';

/** A date or a time of the query, as DATE or as LOCAL DATETIME. */
function stamp(v, type) {
  if (!/^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d(\.\d+)?)?)?(Z|[+-]\d\d(:?\d\d)?)?$/.test(v)) no(`the date '${v}'`);
  const zone = /[T ].*(Z|[+-]\d\d(:?\d\d)?)$/.test(v), iso = v.replace(' ', 'T');
  const t = zone ? new Date(iso).toISOString().replace('.000Z', '').replace('Z', '') : iso;
  return type === 'date' ? `date('${t.slice(0, 10)}')` : `localdatetime('${t.length === 10 ? `${t}T00:00:00` : t}')`;
}
/** Any plain value, also a list or an object. */
function constant(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return `[${v.map(constant).join(', ')}]`;
  if (typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${name(k)}: ${constant(x)}`).join(', ')}}`;
  return typeof v === 'string' ? quote(v) : String(v).replace('e+', 'e');
}
const pad = (x, n) => `right('${'0'.repeat(n - 1)}' + toString(${x}), ${n})`;
const months = (list, x, cut = (w) => w) => `[${list.map((w) => quote(cut(w))).join(', ')}][${x} - 1]`;

/** PostgreSQL finds a pattern anywhere in the text, Cypher compares it with all of the text. */
function regex(p, any) {
  let java = p.replace(/\[:(\w)(\w+):\]/g, (_, a, b) => `\\p{${a.toUpperCase()}${b}}`).replace(/\\y/g, '\\b');
  let bare = java.replace(/\\.|\[[^\]]*\]/g, 'x'); while (/\([^()]*\)/.test(bare)) bare = bare.replace(/\([^()]*\)/g, 'x');
  if (bare.includes('|')) java = `.*(?:${java}).*`;
  else java = `${bare.startsWith('^') ? '' : '.*'}${java.slice(bare.startsWith('^') ? 1 : 0, bare.endsWith('$') ? -1 : undefined)}${bare.endsWith('$') ? '' : '.*'}`;
  const flags = `${any ? 'i' : ''}${any && /[^ -~]/.test(p) ? 'u' : ''}${/\./.test(java) ? 's' : ''}`;
  return quote(`${flags ? `(?${flags})` : ''}${java}`);
}

/** One query as a list of clauses. */
class Block {
  /** `names`: what the columns have to be called; none for a query whose only column needs no name. */
  constructor(ctx, q, outer, names) {
    Object.assign(this, { ctx, q, outer, names, clauses: [], at: new Map(), done: new Map(), scope: [], nodes: new Set(), needs: new Set(), sure: new Set(), open: new Set(), about: new Map(), row: undefined, direct: false });
    names?.forEach((n) => ctx.used.add(n));
    const out = names && output(q);
    this.called = new Map(out?.map((s, i) => [same(s.e), names[i]]).reverse());
  }

  /** A name that nothing else in the query has; for a column of the result the one it ends with. */
  free(want, e) {
    const last = e && this.called.get(same(e));
    if (last && !this.scope.includes(last)) return last;
    const base = String(want ?? '').replace(/\W+/g, '_') || 'x'; let n = base;
    for (let i = 2; this.ctx.used.has(n); i++) n = `${base}${/\d$/.test(base) ? '_' : ''}${i}`;
    this.ctx.used.add(n); return n;
  }
  put(head, where = []) { this.clauses.push({ head, where }); }
  /** A condition on the rows so far. */
  where(texts) {
    if (!texts.length) return;
    const last = this.clauses.at(-1);
    if (last && /^(MATCH|WITH) /.test(last.head)) last.where.push(...texts); else this.put(this.scope.length ? 'WITH *' : `WITH 1 AS ${this.free('one')}`, texts);
  }
  lines() { return this.clauses.flatMap(({ head, where }) => [...(Array.isArray(head) ? head : [head]), ...(where.length ? [`WHERE ${where.map((w) => tight(w, AND)).join(' AND ')}`] : [])]); }
  /** The clauses in { }, on one line when they are short. */
  static braces(before, lines) {
    const flat = `${before} { ${lines.join(' ')} }`;
    return flat.length < 100 ? [flat] : [`${before} {`, ...lines.map((l) => `  ${l}`), '}'];
  }

  /** Has the current row this variable, or a row in a list of them? */
  ref(v) { return !this.row ? name(v) : this.alone ? this.row : `${this.row}.${name(v)}`; }
  /** The same, for a row that stands in a list. */
  inRow(row, make) { const kept = this.row; this.row = row; try { return make(); } finally { this.row = kept; } }
  column(e) {
    const at = this.at.get(e.of);
    if (at) return at.cols ? this.ref(at.cols.get(e.name) ?? no(`the column ${e.name}`)) : `${this.ref(at.node)}.${name(e.name)}`;
    if (!this.outer) return no(`the column ${e.name}, which is neither grouped nor inside an aggregate`);
    const text = this.outer.val(e); this.needs.add(/^(?:`(?:[^`]|``)*`|\w+)/.exec(text)[0]);
    return text;
  }

  maybeNull(e) {
    if (e.is === 'lit') return e.v === null;
    if (['null', 'exists', 'same', 'truth'].includes(e.is)) return false;
    if (e.is === 'col') {
      if (!this.about.has(e.of)) return this.outer ? this.outer.maybeNull(e) : true;
      return !(this.sure.has(same(e)) || (this.about.get(e.of).filled?.has(e.name) && !this.open.has(e.of)));
    }
    if (e.is === 'agg') return e.name !== 'count' && (!this.q.group.length || !!e.filter || !e.a || this.maybeNull(e.a) || /^(stddev|variance)$/.test(e.name));
    if (e.is === 'win') return !/^(count|row_number|ntile)$|rank|cume/.test(e.fn.name);
    if (e.is === 'fn' && /^(coalesce|greatest|least)$/.test(e.name)) return e.args.every((a) => this.maybeNull(a));
    if (e.is === 'fn' && /^(now|current_date|random|concat|array|json_build_object)$/.test(e.name)) return false;
    if (e.is === 'fn' && !/^(nullif|element|concat_ws|to_date|split_part)$/.test(e.name)) return e.args.some((a) => this.maybeNull(a));
    if (e.is === 'bin' || e.is === 'cmp') return this.maybeNull(e.a) || this.maybeNull(e.b);
    if (e.is === 'shift') return this.maybeNull(e.a) || e.parts.some(([n]) => typeof n === 'object' && this.maybeNull(n));
    if (['part', 'trunc', 'like', 'regex'].includes(e.is)) return this.maybeNull(e.a);
    if (e.is === 'cast') return e.a.type === 'text' || this.maybeNull(e.a);
    if (e.is === 'case') return [...e.whens.map(([, v]) => v), e.else].some((v) => this.maybeNull(v));
    return true;
  }
  /** `make(x)` unless one of these is NULL: for what fails on NULL. */
  unlessNull(list, make) {
    const xs = list.map((e) => this.val(e)), risky = xs.filter((x, i) => this.maybeNull(list[i]));
    return risky.length ? `CASE WHEN ${risky.map((x) => `${tight(x, SIDE)} IS NOT NULL`).join(' AND ')} THEN ${make(...xs)} END` : make(...xs);
  }
  /** What holds in a condition says of its columns that they are not NULL. */
  mark(list) {
    for (const x of list) {
      const e = x.is === 'not' && x.a.is !== 'and' && x.a.is !== 'or' ? x.a : x;
      if (e.is === 'null' && x === e) continue;
      for (const y of [e.a, e.b, e]) if (y?.is === 'col' && ['cmp', 'like', 'regex', 'in', 'null', 'col'].includes(e.is)) this.sure.add(same(y));
    }
  }

  val(e) {
    const known = this.done.get(same(e));
    if (known !== undefined) return this.ref(known);
    switch (e.is) {
      case 'col': return this.column(e);
      case 'lit': return isDay(e.type) && typeof e.v === 'string' ? stamp(e.v, e.type) : e.type === 'number' && Number.isInteger(e.v) ? `${constant(e.v)}${Math.abs(e.v) < 1e21 ? '.0' : ''}` : constant(e.v);
      case 'and': return e.list.map((x) => tight(this.val(x), AND)).join(' AND ');
      case 'or': return e.list.map((x) => this.val(x)).join(' OR ');
      case 'not': return this.opposite(e.a);
      case 'cmp': { const [a, b] = this.pair(e.a, e.b, e.op); return `${tight(a, SIDE)} ${e.op} ${tight(b, SIDE)}`; }
      case 'null': return `${tight(this.val(e.a), SIDE)} IS NULL`;
      case 'same': return this.alike(e.a, e.b);
      case 'truth': { const x = this.val(e.v ? e.a : { is: 'not', a: e.a }); return this.maybeNull(e.a) ? `coalesce(${x}, false)` : x; }
      case 'like': return this.like(e);
      case 'regex': return `${tight(this.str(e.a), SIDE)} =~ ${regex(e.pattern, e.any)}`;
      case 'in': {
        const other = e.query?.select?.[0].e.type;
        if (isDay(e.a.type) && isDay(other) && e.a.type !== other) no('IN with a date on one side and a date with a time on the other');
        if (!e.list) return `${tight(this.val(e.a), SIDE)} IN ${e.query ? this.collected(e.query) : tight(this.val(e.array), SIDE)}`;
        const pairs = e.list.map((x) => this.pair(e.a, x)), [[left]] = pairs;
        return pairs.every(([a]) => a === left) ? `${tight(left, SIDE)} IN [${pairs.map(([, b]) => b).join(', ')}]` : `(${pairs.map(([a, b]) => `${tight(a, SIDE)} = ${tight(b, SIDE)}`).join(' OR ')})`;
      }
      case 'exists': return this.inside('EXISTS', e.query);
      case 'case': return `CASE ${e.whens.map(([c, v]) => `WHEN ${this.val(c)} THEN ${this.val(v)}`).join(' ')}${e.else.v === null ? '' : ` ELSE ${this.val(e.else)}`} END`;
      case 'bin': return this.math(e);
      case 'cast': return this.cast(e);
      case 'part': return this.part(e);
      case 'trunc': return this.unlessNull([e.a], () => `localdatetime.truncate('${e.unit}', ${this.day(e.a, SECONDS[e.unit] < 86400 ? 'timestamp' : undefined)})`);
      case 'shift': return this.shift(e);
      case 'json': return e.a.type === 'json' || e.a.name === 'json_build_object' ? e.path.reduce((x, k) => (/^\d+$/.test(k) ? `${x}[${k}]` : `${x}.${name(k)}`), this.val(e.a)) : no('a value inside JSON, which Cypher cannot read without the APOC library');
      case 'scalar': return this.counting(e.query) ?? `${this.collected(e.query)}[0]`;
      case 'fn': return this.fn(e);
      case 'agg': return this.direct ? this.agg(e) : no('an aggregate in this place');
      case 'win': return no('a window function in this place');
      case 'interval': return no('an interval by itself');
      default: return no(e.is);
    }
  }
  opposite(e) {
    if (e.is === 'not') return this.val(e.a);
    if (e.is === 'null') return `${tight(this.val(e.a), SIDE)} IS NOT NULL`;
    if (e.is === 'cmp') return this.val({ ...e, op: FLIP[e.op] });
    return `NOT ${tight(this.val(e), NOT)}`;
  }
  /** a = b where NULL is equal to NULL. */
  alike(a, b) {
    if (a.v === null && a.is === 'lit') return `${tight(this.val(b), SIDE)} IS NULL`;
    if (b.v === null && b.is === 'lit') return `${tight(this.val(a), SIDE)} IS NULL`;
    const eq = this.val({ is: 'cmp', op: '=', a, b }), open = [a, b].filter((x) => this.maybeNull(x));
    return !open.length ? eq : `coalesce(${eq}, ${open.length < 2 ? 'false' : open.map((x) => `${tight(this.val(x), SIDE)} IS NULL`).join(' AND ')})`;
  }
  like(e) {
    const found = []; let text = '';
    for (let i = 0; i < e.pattern.length; i++) {
      const c = e.pattern[i];
      if (c === e.escape && i + 1 < e.pattern.length) text += e.pattern[++i];
      else if (c === '%' || c === '_') { if (text) found.push([text]); text = ''; if (c === '_' || found.at(-1) !== '%') found.push(c); } else text += c;
    }
    if (text) found.push([text]);
    const x = tight(e.any ? `toLower(${this.str(e.a)})` : this.str(e.a), SIDE), q = (s) => quote(e.any ? s.toLowerCase() : s);
    const words = found.filter((f) => Array.isArray(f)), shape = found.map((f) => (Array.isArray(f) ? 'w' : f)).join('');
    const op = { '': '=', w: '=', 'w%': 'STARTS WITH', '%w': 'ENDS WITH', '%w%': 'CONTAINS', '%': 'CONTAINS' }[shape];
    if (op) return `${x} ${op} ${q(words[0]?.[0] ?? '')}`;
    return `${tight(this.str(e.a), SIDE)} =~ ${quote(`(?${e.any ? 'iu' : ''}s)${found.map((f) => (f === '%' ? '.*' : f === '_' ? '.' : f[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('')}`)}`;
  }

  /** Something that works for one type only, with a column whose type is not known. */
  taken(e, what = 'a number') { if (e?.is === 'col' && !e.type) this.ctx.say(`The type of ${e.name} is not known. It was taken for ${what}.`); }

  /* ── dates ─────────────────────────────────────────────────────────────── */

  /** Two values as the same type: a DATE and a LOCAL DATETIME are never equal, and neither is before the other. */
  pair(a, b, op) {
    if (!isDay(a.type) && !isDay(b.type)) {
      if (a.is === 'col' && !a.type && (b.v === 0 || b.v === 1) && !/id$/i.test(a.name)) this.ctx.say.hint(`The type of ${a.name} is not known. If it is true or false, write true and false instead of 1 and 0.`);
      return [this.val(a), this.val(b)];
    }
    const types = [a.type, b.type], unknown = [a, b].find((x) => !x.type);
    const type = types.includes('timestamp') || types.every((t) => t !== 'date') ? 'timestamp' : 'date';
    if (type === 'date' && unknown && !/^(>=|<)$/.test(op)) this.ctx.say('A date is compared with a value whose type is not known. If it also has a time, only its day is compared.');
    return [this.day(a, type), this.day(b, type)];
  }
  day(e, want = e.type === 'date' ? 'date' : 'timestamp') {
    this.ctx.say.hint('Dates have to be stored as DATE or LOCAL DATETIME. Cypher finds nothing when they are text or ZONED DATETIME.');
    if (e.is === 'lit') return e.v === null ? 'null' : stamp(String(e.v), want);
    if (e.type === want || e.type === 'none') return this.val(e);
    if (want === 'date') return e.is === 'trunc' ? this.val({ is: 'cast', to: 'date', a: e }) : `date(${e.type === 'text' ? `left(${this.val(e)}, 10)` : this.val(e)})`;
    if (e.type === 'date') return this.unlessNull([e], (x) => `localdatetime({date: ${x}})`);
    return e.type === 'text' ? `localdatetime(replace(${this.val(e)}, ' ', 'T'))` : this.val(e);
  }
  shift(e) {
    const small = e.parts.some(([, u]) => SECONDS[u] < 86400 || u === 'millisecond');
    const fixed = e.parts.filter(([n]) => typeof n === 'number'), minus = fixed.every(([n]) => n < 0);
    let out = tight(this.day(e.a, small || e.type === 'timestamp' ? 'timestamp' : e.a.type === 'date' ? 'date' : undefined), SIDE);
    if (fixed.length) out += ` ${minus ? '-' : '+'} duration({${fixed.map(([n, u]) => `${u}s: ${minus ? -n : n}`).join(', ')}})`;
    for (const [n, u] of e.parts) if (typeof n === 'object') out += ` + ${tight(this.val(n), 6)} * duration({${u}s: 1})`;
    return out;
  }
  part(e) {
    if (e.a.type === 'interval') {
      const [to, from] = e.a.args?.length === 2 ? e.a.args.map((a) => this.day(a)) : no(`${e.part.toUpperCase()} of this time`);
      const whole = `duration.inSeconds(${from}, ${to})`, age = e.a.name === 'age' && { year: 'years', month: 'monthsOfYear' }[e.part];
      if (age) return `duration.between(${from}, ${to}).${age}`;
      if (e.a.name === 'time_between') { const x = { epoch: `${whole}.milliseconds / 1000.0`, day: `duration.inDays(${from}, ${to}).days`, hour: `${whole}.hours % 24`, minute: `${whole}.minutesOfHour` }[e.part]; if (x) return x; }
      no(`${e.part.toUpperCase()} of the time between two dates`);
    }
    const d = tight(this.day(e.a, /^(hour|minute|second|epoch)$/.test(e.part) ? 'timestamp' : undefined));
    if (PART[e.part]) return `${d}.${PART[e.part]}`;
    if (e.part === 'second') return `${d}.second + ${d}.microsecond / 1000000.0`;
    if (e.part === 'dow') return `${d}.dayOfWeek % 7`;
    if (e.part === 'epoch') return `duration.inSeconds(localdatetime('1970-01-01T00:00:00'), ${d}).milliseconds / 1000.0`;
    return no(`EXTRACT of ${e.part}`);
  }
  /** TO_CHAR of a date: pieces of its own text where these stand in it, and the rest one by one. */
  format([of, f]) {
    if (typeof f?.v !== 'string') no('TO_CHAR with a format that is not a plain text');
    if (isNumber(of.type) || (!of.type && /^(FM)?[09.]+$/.test(f.v))) return this.digits(of, f.v);
    if (of.type && !isDay(of.type)) no('TO_CHAR of something other than a date');
    if (!of.type && !/[YMDHQ]/.test(f.v)) no('TO_CHAR of a value whose type is not known');
    const clock = /HH|MI|SS|MS|[AP]M/.test(f.v), d = tight(this.day(of, clock ? 'timestamp' : undefined)), out = [];
    const add = (piece) => {
      const last = out.at(-1), before = out.at(-2);
      if (Array.isArray(piece) && last?.lit && Array.isArray(before) && before[0] + before[1] + last.lit.length === piece[0] && PLAIN.slice(before[0] + before[1], piece[0]) === last.lit) { out.pop(); before[1] = piece[0] + piece[1] - before[0]; } else if (piece.lit && last?.lit) last.lit += piece.lit; else out.push(piece);
    };
    for (const [m, quoted] of f.v.matchAll(/"([^"]*)"|YYYY|IYYY|YY|IW|MM|DDD|DD|HH24|HH12|HH|MI|SS|MS|FMMonth|FMDay|FMMM|FMDD|FMHH24|Mon|MON|Month|Day|Dy|DY|AM|PM|Q|ID|D|[^A-Za-z"]+|./g)) {
      if (quoted !== undefined || /^[^A-Za-z"]+$/.test(m)) { add({ lit: quoted ?? m }); continue; }
      if (PLACE[m]) { add([...PLACE[m]]); continue; }
      const short = (w) => w.slice(0, 3), big = (w) => short(w).toUpperCase();
      add({ x: { Mon: () => months(MONTHS, `${d}.month`, short), MON: () => months(MONTHS, `${d}.month`, big), FMMonth: () => months(MONTHS, `${d}.month`), Month: () => months(MONTHS, `${d}.month`, (w) => w.padEnd(9)),
        FMDay: () => months(DAYS, `${d}.dayOfWeek`), Day: () => months(DAYS, `${d}.dayOfWeek`, (w) => w.padEnd(9)), Dy: () => months(DAYS, `${d}.dayOfWeek`, short), DY: () => months(DAYS, `${d}.dayOfWeek`, big),
        Q: () => `toString(${d}.quarter)`, FMMM: () => `toString(${d}.month)`, FMDD: () => `toString(${d}.day)`, FMHH24: () => `toString(${d}.hour)`, ID: () => `toString(${d}.dayOfWeek)`, D: () => `toString(${d}.dayOfWeek % 7 + 1)`,
        IYYY: () => `toString(${d}.weekYear)`, IW: () => pad(`${d}.week`, 2), DDD: () => pad(`${d}.ordinalDay`, 3), MS: () => pad(`${d}.millisecond`, 3), HH12: () => pad(`(${d}.hour + 11) % 12 + 1`, 2), HH: () => pad(`(${d}.hour + 11) % 12 + 1`, 2),
        AM: () => `CASE WHEN ${d}.hour < 12 THEN 'AM' ELSE 'PM' END`, PM: () => `CASE WHEN ${d}.hour < 12 THEN 'AM' ELSE 'PM' END` }[m]?.() ?? no(`TO_CHAR with ${m}`) });
    }
    const s = `toString(${d})`;
    return out.map((p) => (p.lit !== undefined ? quote(p.lit) : p.x ?? (p[0] === 0 ? (p[1] === 10 && of.type === 'date' ? s : `left(${s}, ${p[1]})`) : `substring(${s}, ${p[0]}, ${p[1]})`))).join(' + ');
  }
  /** TO_CHAR(x, 'FM990.00'): the digits of a whole number of hundredths, with a point put in. */
  digits(e, f) {
    const [, whole, , rest = ''] = /^FM([09]+)(\.(0+))?$/.exec(f) ?? no(`TO_CHAR with ${f}`);
    const d = rest.length, wide = whole.replace(/^9*/, '').length + d, c = this.free('c'), x = this.val(e);
    const list = `[${c} IN [toString(toInteger(round(abs(${x})${d ? ` * ${10 ** d}` : ''}, 0, 'HALF_UP')))] | substring('${'0'.repeat(wide)}', size(${c})) + ${c}][0]`;
    const all = d ? `[${c} IN [${list}] | left(${c}, size(${c}) - ${d}) + '.' + right(${c}, ${d})][0]` : list;
    return `CASE WHEN ${tight(x, SIDE)} < 0 THEN '-' ELSE '' END + ${all}`;
  }
  /** Text of a fixed form, such as 15.02.2026, as a date. */
  fromText([a, f]) {
    if (typeof f?.v !== 'string') no('TO_DATE without a plain format');
    const at = {}; let i = 0;
    for (const [m] of f.v.matchAll(/YYYY|MM|DD|HH24|MI|SS|[^A-Za-z]|[A-Za-z]+/g)) { if (/[A-Za-z]/.test(m)) at[m in PLACE ? m : no(`TO_DATE with ${m}`)] = i; i += m === 'HH24' ? 2 : m.length; }
    if (at.YYYY === undefined) no('TO_DATE without a year');
    const x = this.text(a), piece = (k) => (at[k] === undefined ? undefined : `substring(${x}, ${at[k]}, ${PLACE[k][1]})`);
    const time = at.HH24 !== undefined, iso = /^YYYY-MM-DD([ T]HH24:MI(:SS)?)?$/.test(f.v);
    if (iso) return time ? `localdatetime(replace(${x}, ' ', 'T'))` : `date(${x})`;
    const day = `${piece('YYYY')} + '-' + ${piece('MM') ?? "'01'"} + '-' + ${piece('DD') ?? "'01'"}`;
    return time ? `localdatetime(${day} + 'T' + ${piece('HH24')} + ':' + ${piece('MI') ?? "'00'"} + ':' + ${piece('SS') ?? "'00'"})` : `date(${day})`;
  }

  /* ── numbers, text and functions ───────────────────────────────────────── */

  math(e) {
    if (e.op === '-' && e.a.is === 'lit' && e.a.v === 0) return `-${tight(this.val(e.b))}`;
    const [open, other] = (e.a.type ? [e.b, e.a] : [e.a, e.b]).map((x) => (/^(min|max)$/.test(x.name) && x.is === 'agg' ? x.a : x));
    if (open.is === 'col' && !open.type && other.type !== 'number') {
      if (e.op === '/') this.ctx.say(`The type of ${open.name} is not known. Where Neo4j has a whole number in it, the division drops the fraction: 40 / 7 is 5.`);
      else if ((other.is === 'lit' && e.op === '+') || (e.op === '-' && (other.is === 'lit' || !other.type))) this.taken(open);
    }
    // Two whole numbers drop the fraction, here as in SQL; a DECIMAL may be stored as a whole number.
    const real = e.op === '/' && [e.a, e.b].some((x) => x.type === 'number'), as = (x) => this.val(real && x.is === 'lit' ? { ...x, type: 'number' } : x);
    const rank = RANK.get(e.op);
    return `${tight(as(e.a), rank)} ${e.op} ${tight(as(e.b), rank + 1)}`;
  }
  /** Text for a function that takes nothing else: what is not known to be something else is one. */
  str(e) { return e.type ? this.text(e) : this.val(e); }
  text(e) {
    const x = this.val(e);
    if (e.type === 'text' || e.type === 'none') return x;
    if (e.type === 'timestamp') return `replace(toString(${x}), 'T', ' ')`;
    if (e.type === 'number') this.ctx.say.hint('Neo4j writes numbers as text without zeros at the end, 120.5 and not 120.50, and large ones as 1.2E7.');
    return e.is === 'lit' && isNumber(e.type) ? quote(e.v) : `toString(${x})`;
  }
  cast(e) {
    const from = e.a.type, x = () => this.val(e.a);
    if (e.to === 'text') return this.text(e.a);
    if (e.to === 'int') this.taken(e.a);
    if (e.to === 'int') return from === 'int' ? x() : from === 'text' || from === 'bool' ? `toInteger(${x()})` : `toInteger(${this.rounded(x(), 0)})`;
    if (e.to === 'number') { const n = from === 'number' ? x() : `toFloat(${x()})`; return e.scale !== undefined ? this.rounded(n, e.scale) : n; }
    if (e.to === 'bool') return isNumber(from) ? `${tight(x(), SIDE)} <> 0` : `toBoolean(${x()})`;
    if (e.to === 'date' && e.a.is === 'trunc' && e.a.unit !== 'day') return this.unlessNull([e.a.a], () => `date.truncate('${e.a.unit}', ${this.day(e.a.a)})`);
    return this.day(e.to === 'date' && e.a.is === 'trunc' ? e.a.a : e.a, e.to);
  }
  /** SQL rounds a half away from zero, -2.5 to -3. */
  rounded(x, n, way = 'HALF_UP') { return `round(${x}, ${n}, '${way}')`; }
  /** The texts of a list, one after the other. */
  joined(list, sep, open) {
    const [s, x] = [this.free('s'), this.free('v')], put = `${quote(sep)} + ${x}`;
    const all = `reduce(${s} = '', ${x} IN ${list} | ${s} + ${open ? `coalesce(${sep ? put : x}, '')` : sep ? put : x})`;
    return sep ? `substring(${all}, ${sep.length})` : all;
  }
  fn(e) {
    const a = e.args, x = (i = 0) => this.val(a[i]), t = () => this.str(a[0]), big = e.name.toUpperCase();
    const plainNumber = (i) => (Number.isInteger(a[i].v) ? a[i].v : no(`${big} with a number that is not a plain one`));
    const letters = (make) => { const [s, i, of] = [this.free('s'), this.free('i'), t()]; return this.unlessNull([a[0]], () => `reduce(${s} = '', ${i} IN range(0, size(${of}) - 1) | ${s} + ${make(of, i)})`); };
    switch (e.name) {
      case 'coalesce':
        if (this.direct && a.length === 2 && a[0].is === 'agg' && a[0].name === 'sum' && a[1].v === 0) return this.agg(a[0], false, true);
        return `coalesce(${a.map((y) => (isDay(e.type) ? this.day(y, e.type) : this.val(y))).join(', ')})`;
      case 'join': return a.map((y) => tight(this.text(y), SIDE)).join(' + ');
      case 'concat': return a.map((y) => (this.maybeNull(y) ? `coalesce(${this.text(y)}, '')` : tight(this.text(y), SIDE))).join(' + ');
      case 'concat_ws': return this.joined(`[${a.slice(1).map((y) => this.text(y)).join(', ')}]`, a[0].v ?? no('CONCAT_WS with a separator that is not a plain text'), a.some((y) => this.maybeNull(y)));
      case 'upper': return `toUpper(${t()})`;
      case 'lower': return `toLower(${t()})`;
      case 'length': return `size(${t()})`;
      case 'trim': return a[1] ? `btrim(${t()}, ${x(1)})` : `trim(${t()})`;
      case 'ltrim': case 'rtrim': return `${e.name}(${t()}${a[1] ? `, ${x(1)}` : ''})`;
      case 'substr': {
        const from = a[1].v, len = a[2]?.v;
        if (!Number.isInteger(from) || (a[2] && !Number.isInteger(len))) return this.unlessNull(a.slice(1), () => `substring(${t()}, ${this.val({ is: 'bin', op: '-', a: a[1], b: lit(1) })}${a[2] ? `, ${x(2)}` : ''})`);
        // What is before the first letter counts, and is nothing.
        return `substring(${t()}, ${Math.max(from, 1) - 1}${a[2] ? `, ${Math.max(from < 1 ? len + from - 1 : len, 0)}` : ''})`;
      }
      case 'left': { if (!(a[1].v < 0)) return `left(${t()}, ${x(1)})`; const n = -plainNumber(1); return `left(${t()}, CASE WHEN size(${t()}) > ${n} THEN size(${t()}) - ${n} ELSE 0 END)`; }
      case 'right': return a[1].v < 0 ? `substring(${t()}, ${-plainNumber(1)})` : `right(${t()}, ${x(1)})`;
      case 'replace': return `replace(${t()}, ${x(1)}, ${x(2)})`;
      case 'split_part': {
        const n = plainNumber(2), piece = `split(${t()}, ${x(1)})[${n > 0 ? n - 1 : n}]`;
        return Math.abs(n) === 1 ? piece : this.unlessNull([a[0]], () => `coalesce(${piece}, '')`);
      }
      case 'position': return `CASE WHEN NOT ${tight(t(), SIDE)} CONTAINS ${tight(x(1), SIDE)} THEN 0 ELSE size(split(${t()}, ${x(1)})[0]) + 1 END`;
      case 'lpad': case 'rpad': {
        const n = plainNumber(1), fill = a[2]?.v ?? ' ';
        if (typeof fill !== 'string' || !fill || (e.name === 'lpad' && fill.length !== 1)) no(`${big} with this filling`);
        const more = quote(fill.repeat(n).slice(0, n));
        return e.name === 'rpad' ? `left(${tight(t(), SIDE)} + ${more}, ${n})` : `left(substring(${more}, size(${t()})) + ${tight(t(), SIDE)}, ${n})`;
      }
      case 'repeat': return this.unlessNull(a, () => { const [s, i] = [this.free('s'), this.free('i')]; return `reduce(${s} = '', ${i} IN range(1, ${x(1)}) | ${s} + ${tight(t(), SIDE)})`; });
      case 'reverse': return `reverse(${t()})`;
      case 'initcap': return letters((of, i) => `CASE WHEN ${i} = 0 OR NOT substring(${of}, ${i} - 1, 1) =~ '[A-Za-z0-9]' THEN toUpper(substring(${of}, ${i}, 1)) ELSE toLower(substring(${of}, ${i}, 1)) END`);
      case 'abs': case 'ceil': case 'floor': case 'sqrt': case 'exp': case 'sign': return `${e.name}(${x()})`;
      case 'ln': return `log(${x()})`;
      case 'log10': return `log10(${x()})`;
      case 'power': return `${tight(x())} ^ ${tight(x(1))}`;
      case 'random': return 'rand()';
      case 'round': return this.rounded(x(), a[1] ? x(1) : 0);
      case 'trunc': return this.rounded(x(), a[1] ? x(1) : 0, 'DOWN');
      case 'greatest': case 'least': {
        const op = e.name === 'greatest' ? '>' : '<', xs = a.map((y) => (isDay(e.type) ? this.day(y, e.type) : this.val(y)));
        // NULLs do not count, unless there is nothing else.
        if (a.length === 2) return `CASE WHEN ${tight(xs[0], SIDE)} ${op} ${tight(xs[1], SIDE)}${this.maybeNull(a[1]) ? ` OR ${tight(xs[1], SIDE)} IS NULL` : ''} THEN ${xs[0]} ELSE ${xs[1]} END`;
        const [best, v] = [this.free('best'), this.free('v')];
        return `reduce(${best} = null, ${v} IN [${xs.join(', ')}] | CASE WHEN ${best} IS NULL OR ${v} ${op} ${best} THEN ${v} ELSE ${best} END)`;
      }
      case 'nullif': return `nullIf(${this.pair(a[0], a[1], '=').join(', ')})`;
      case 'now': return 'localdatetime()';
      case 'current_date': return 'date()';
      case 'to_char': return this.format(a);
      case 'make_date': return this.unlessNull(a, (y, m, d) => `date({year: ${y}, month: ${m}, day: ${d}})`);
      case 'to_date': return this.fromText(a);
      case 'to_timestamp': return a[1] || a[0].type === 'text' ? (a[1] ? this.fromText(a) : this.day(a[0], 'timestamp')) : `localdatetime('1970-01-01T00:00:00') + ${tight(x(), 6)} * duration({seconds: 1})`;
      case 'days_between': return `duration.inDays(${this.day(a[1])}, ${this.day(a[0])}).days`;
      case 'time_between': case 'age': return no('the time between two dates as an interval');
      case 'date_bin': {
        const [, n, unit] = /^(\d+) (\w+)s$/.exec(a[0].v), size = n * (SECONDS[unit] ?? no('DATE_BIN with this step')), from = stamp(a[2].v, 'timestamp');
        return `${from} + toInteger(floor(duration.inSeconds(${from}, ${this.day(a[1], 'timestamp')}).seconds / ${size}.0)) * duration({seconds: ${size}})`;
      }
      case 'array': return `[${a.map((y) => this.val(y)).join(', ')}]`;
      case 'json_build_object': {
        if (a.length % 2 || a.some((y, i) => i % 2 === 0 && typeof y.v !== 'string')) no('JSON_BUILD_OBJECT with a name that is not a plain text');
        return `{${a.filter((_, i) => i % 2 === 0).map((k, i) => `${name(k.v)}: ${this.val(a[2 * i + 1])}`).join(', ')}}`;
      }
      case 'element': this.taken(a[0], 'a list'); return `${tight(x())}[${a[1].v > 0 ? a[1].v - 1 : a[1].v === undefined ? this.val({ is: 'bin', op: '-', a: a[1], b: lit(1) }) : no('position 0 of an array')}]`;
      case 'cardinality': return `size(${x()})`;
      case 'string_to_array': return `split(${t()}, ${x(1)})`;
      case 'array_to_string': return this.joined(x(), a[1].v ?? no('ARRAY_TO_STRING with a separator that is not a plain text'), a[0].name !== 'string_to_array');
      default: return no(/^regexp/.test(e.name) ? `${big}, which Cypher has only in the APOC library` : `the function ${big}`);
    }
  }

  /* ── queries inside this one ───────────────────────────────────────────── */

  /** `EXISTS { … }`, `COUNT { … }`: of a plain query only its rows count, not its columns. */
  inside(word, q) {
    const p = new Block(this.ctx, q, this);
    if (q.union || q.grouped || q.distinct || q.limit !== undefined || q.offset) { p.names = this.named(q, p); p.build(); } else p.rows();
    return this.closed(word, p);
  }
  closed(word, p) { p.needs.forEach((n) => { if (!this.scope.some((v) => name(v) === n)) this.needs.add(n); }); return `${word} { ${p.lines().join(' ')} }`; }
  collected(q) {
    const out = output(q); if (out?.length !== 1) no('a subquery with SELECT * as one value');
    const p = new Block(this.ctx, q, this, q.union || q.distinct || q.grouped ? this.named(q) : undefined); p.build();
    return this.closed('COLLECT', p);
  }
  /** Names for the columns of a query inside this one. */
  named(q, src) { return output(q)?.map((s) => this.free(s.as, src?.id && { is: 'col', of: src.id, name: s.as })); }
  /** (SELECT COUNT(*) …) has a form of its own. */
  counting(q) {
    const e = q.select?.length === 1 && !q.group.length && !q.having && !q.distinct && q.limit === undefined && !q.offset && q.select[0].e;
    return e?.is === 'agg' && e.name === 'count' && !e.distinct && !e.filter ? this.inside('COUNT', { ...q, grouped: false, where: e.a ? { is: 'and', list: [...parts(q.where), { is: 'not', a: { is: 'null', a: e.a } }] } : q.where }) : undefined;
  }
  /** An aggregate of an inner query in RETURN would group the rows out here: it is worked out before. */
  lift(list) {
    const find = (e) => {
      if (Array.isArray(e)) { e.forEach(find); return; }
      if (!e || typeof e !== 'object' || e.select || e.union || this.done.has(same(e))) return;
      if (e.is === 'scalar' && e.query.grouped && !this.counting(e.query)) {
        const names = [this.free(e.query.select[0].as, e)], p = new Block(this.ctx, e.query, this, names); p.build();
        this.call(p, e.query.group.length || e.query.having || e.query.limit !== undefined || e.query.offset); this.done.set(same(e), names[0]); this.scope.push(names[0]);
        return;
      }
      for (const k in e) if (typeof e[k] === 'object') find(e[k]);
    };
    find(list);
  }
  call(p, optional) {
    this.put(Block.braces(`${optional ? 'OPTIONAL ' : ''}CALL (${[...p.needs].join(', ')})`, p.lines()));
    p.needs.forEach((n) => { if (!this.scope.some((v) => name(v) === n)) this.needs.add(n); });
    this.ctx.say.hint(`${optional ? 'OPTIONAL CALL needs Neo4j 5.24' : 'CALL (…) { } needs Neo4j 5.23'} or newer.`);
  }

  /* ── FROM and JOIN ─────────────────────────────────────────────────────── */

  /** The clauses that make the rows: FROM, JOIN and WHERE. */
  rows() {
    const { q } = this; let { from, joins } = q;
    const mine = new Set([from, ...joins.map((j) => j.src)].map((s) => s.id));
    this.wait = parts(q.where).map((e) => { const ids = new Set(); JSON.stringify(e, (k, v) => { if (v?.is === 'col' && mine.has(v.of)) ids.add(v.of); return v; }); return { e, ids: [...ids] }; });
    const at = joins.findLastIndex((j) => j.how === 'right');
    if (at >= 0) {
      const before = [from, ...joins.slice(0, at).map((j) => j.src)], { src, on } = joins[at];
      this.base(src); this.ready();
      if (before.length === 1) joins = [{ how: 'left', src: from, on }, ...joins.slice(1)];
      else {
        if (before.some((s) => !s.table) || joins.slice(0, at).some((j) => j.how !== 'inner')) no('RIGHT JOIN after this join');
        const nodes = before.map((s) => this.bind(s));
        this.put(`OPTIONAL MATCH ${nodes.join(', ')}`, [...joins.slice(0, at).flatMap((j) => parts(j.on)), ...parts(on)].map((c) => this.val(c)));
        before.forEach((s) => this.open.add(s.id)); joins = joins.slice(at + 1); this.ready();
      }
    } else if (joins[0]?.how === 'full') { this.full(from, joins[0]); joins = joins.slice(1); this.ready(); } else { this.base(from); this.ready(); }
    for (const j of joins) { this.join(j); this.ready(); }
  }
  /** What WHERE says, as soon as all it names is there. */
  ready() {
    const now = this.wait.filter((w) => w.ids.every((id) => this.at.has(id)));
    this.wait = this.wait.filter((w) => !now.includes(w));
    this.where(now.map((w) => this.val(w.e))); this.mark(now.map((w) => w.e));
  }
  /** A table as `(m:machines)`. */
  bind(src) {
    const short = src.as !== src.table ? src.as : /[a-z]/i.exec(src.table)?.[0].toLowerCase() ?? 'n';
    const v = this.free(this.ctx.used.has(short) && !this.ctx.used.has(src.table) ? src.table : short);
    this.at.set(src.id, { node: v }); this.about.set(src.id, src); this.scope.push(v); this.nodes.add(v);
    return `(${name(v)}:${name(src.table)})`;
  }
  base(src) {
    if (src.table) this.put(`MATCH ${this.bind(src)}`);
    else if (src.rows) this.made(src);
    else {
      const names = this.named(src.query, src), p = new Block(this.ctx, src.query, this.outer, names); p.build('WITH');
      this.clauses.push(...p.clauses); p.needs.forEach((n) => this.needs.add(n));
      this.take(src, p);
    }
  }
  /** The columns of a query inside FROM, from here on. */
  take(src, p) {
    if (p.names) { this.at.set(src.id, { cols: new Map(output(src.query).map((s, i) => [s.as, p.names[i]])) }); this.scope.push(...p.names); } else { this.at.set(src.id, { node: p.scope[0] }); this.scope.push(p.scope[0]); this.nodes.add(p.scope[0]); }
    this.about.set(src.id, { ...src, filled: p.filled });
  }
  /** Rows that come from no table. */
  made(src) {
    const { values, series, list, nth } = src.rows, cols = [...src.cols.keys()], one = cols.length === 1;
    this.about.set(src.id, src);
    if (!cols.length) { this.at.set(src.id, { cols: new Map() }); return; }
    const names = (values && !one) || nth ? undefined : [this.free(cols[0], { is: 'col', of: src.id, name: cols[0] })];
    if (values) {
      if (some(values, (e) => e.is === 'scalar' && aggregates(e.query.select?.map((s) => s.e) ?? []).length)) no('VALUES with a total in it');
      const v = names?.[0] ?? this.free(src.as);
      const text = `UNWIND [${values.map((l) => (one ? this.val(l[0]) : `{${l.map((e, i) => `${name(cols[i])}: ${this.val(e)}`).join(', ')}}`)).join(', ')}] AS ${name(v)}`;
      this.at.set(src.id, one ? { cols: new Map([[cols[0], v]]) } : { node: v }); this.scope.push(v); if (!one) this.nodes.add(v);
      this.put(text); return;
    }
    if (nth) {
      const v = cols.map((c) => this.free(c, { is: 'col', of: src.id, name: c })), x = this.val(list);
      this.put(`UNWIND range(1, size(${x})) AS ${name(v[1])}`); this.put(`WITH *, ${tight(x)}[${name(v[1])} - 1] AS ${name(v[0])}`);
      this.at.set(src.id, { cols: new Map(cols.map((c, i) => [c, v[i]])) }); this.scope.push(...v); return;
    }
    this.put(`UNWIND ${series ? this.series(series) : this.val(list)} AS ${name(names[0])}`);
    this.at.set(src.id, { cols: new Map([[cols[0], names[0]]]) }); this.scope.push(names[0]);
  }
  series([from, to, step]) {
    if (step.is === 'lit') return `range(${this.val(from)}, ${this.val(to)}${step.v === 1 ? '' : `, ${step.v}`})`;
    const [[n, unit]] = step.parts, a = this.day(from, 'timestamp'), b = this.day(to, 'timestamp'), i = this.free('i');
    if (!(Number.isInteger(n) && n > 0)) no('GENERATE_SERIES with this step');
    const long = /month|year/.test(unit) ? (unit === 'year' ? 12 : 1) * n : undefined;
    if (long && !(from.is === 'lit' && Number(from.v.slice(8, 10)) < 29)) no('GENERATE_SERIES by month from a day that not every month has');
    const size = long ?? n * SECONDS[unit], steps = `${long ? `duration.inMonths(${a}, ${b}).months` : `duration.inSeconds(${a}, ${b}).seconds`}${size === 1 ? '' : ` / ${size}`}`;
    return `[${i} IN range(0, ${steps}) | ${a} + duration({${unit}s: ${n === 1 ? i : `${i} * ${n}`}})]`;
  }
  join({ how, src, on }) {
    if (how === 'full') no('FULL JOIN after another join');
    const conds = parts(on).filter((c) => c.v !== true), left = how === 'left';
    if (src.table && conds.some((c) => c.is === 'cmp' && c.op === '=' && c.a.is === 'col' && c.b.is === 'col')) this.ctx.say.hint('The labels are joined by their values. If your graph has a relationship between them, a pattern such as (a)-[:TYPE]->(b) is shorter and faster.');
    if (src.table && !left) { this.put(`MATCH ${this.bind(src)}`); this.where(conds.map((c) => this.val(c))); this.mark(conds); return; }
    if (src.table) { const node = this.bind(src); this.put(`OPTIONAL MATCH ${node}`, conds.map((c) => this.val(c))); this.open.add(src.id); return; }
    if (src.rows && !left) { this.made(src); this.where(conds.map((c) => this.val(c))); this.mark(conds); return; }
    // A query of its own, for each row so far.
    const names = src.rows ? undefined : this.named(src.query, src);
    const p = src.rows ? new Block(this.ctx, { from: src, joins: [], select: [], group: [] }, this) : new Block(this.ctx, src.query, this, names);
    if (src.rows) p.made(src); else p.build(left && conds.length ? 'WITH' : 'RETURN');
    if (left && conds.length && !src.rows) p.take(src, p);
    if (left) p.where(conds.map((c) => p.val(c)));
    if (src.rows || (left && conds.length)) p.put(`RETURN ${[...new Set(p.scope)].map(name).join(', ')}`);
    this.call(p, left);
    if (src.rows) { this.at.set(src.id, p.at.get(src.id)); this.scope.push(...p.scope); p.nodes.forEach((n) => this.nodes.add(n)); this.about.set(src.id, src); } else this.take(src, p);
    if (left) this.open.add(src.id); else { this.where(conds.map((c) => this.val(c))); this.mark(conds); }
  }
  /** The left join, and below it what only the right side has. */
  full(from, { src, on }) {
    if (!from.table || !src.table) no('FULL JOIN of something other than two tables');
    const [a, b] = [this.bind(from), this.bind(src)], [x, y] = this.scope.map(name), cond = parts(on).map((c) => tight(this.val(c), AND)).join(' AND ');
    this.put(Block.braces('CALL ()', [`MATCH ${a}`, `OPTIONAL MATCH ${b} WHERE ${cond}`, `RETURN ${x}, ${y}`, 'UNION ALL', `MATCH ${b} WHERE NOT EXISTS { MATCH ${a} WHERE ${cond} }`, `RETURN null AS ${x}, ${y}`]));
    this.ctx.say.hint('CALL (…) { } needs Neo4j 5.23 or newer.');
    this.open.add(from.id).add(src.id);
  }

  /* ── GROUP BY ──────────────────────────────────────────────────────────── */

  agg(e, empty = !this.q.group.length, zero = false) {
    if (/^(sum|avg)$/.test(e.name)) this.taken(e.a);
    const when = e.filter && this.val(e.filter), listed = e.name === 'array_agg' && this.maybeNull(e.a);
    let x = e.a && (e.name === 'string_agg' ? this.text(e.a) : this.val(e.a));
    if (listed) x = `[${x}]`;   // collect() leaves NULLs out, but not a list with one
    if (when) x = `CASE WHEN ${when} THEN ${x ?? 1} END`;
    const of = `${e.distinct ? 'DISTINCT ' : ''}${x ?? '*'}`;
    const none = empty || when || (e.a && this.maybeNull(e.a) && !listed);
    const some = (text, least = 0) => ((none || least) && !zero ? `CASE WHEN count(${of}) > ${least} THEN ${text} END` : text);
    switch (e.name) {
      case 'count': case 'avg': case 'min': case 'max': return `${e.name}(${of})`;
      case 'bool_or': return `max(${of})`;
      case 'bool_and': case 'any_value': return `min(${of})`;
      case 'sum': return some(`sum(${of})`);
      case 'stddev': return some(`stDev(${of})`, 1);
      case 'variance': return some(`stDev(${of}) ^ 2`, 1);
      case 'stddev_pop': return some(`stDevP(${of})`);
      case 'var_pop': return some(`stDevP(${of}) ^ 2`);
      case 'string_agg': if (e.distinct && !e.order?.length) this.ctx.say.hint('Without an ORDER BY the order of the joined values is not fixed. PostgreSQL happens to sort them after DISTINCT, Neo4j does not.');
        return some(this.joined(`collect(${of})`, e.sep));
      case 'array_agg': { const v = this.free('v'); return some(listed ? `[${v} IN collect(${of}) | ${v}[0]]` : `collect(${of})`); }
      case 'percentile_cont': case 'percentile_disc':
        if (typeof e.at !== 'number' || (e.desc && e.name === 'percentile_disc')) no(`this ${e.name.toUpperCase()}`);
        return `${e.name === 'percentile_cont' ? 'percentileCont' : 'percentileDisc'}(${of}, ${e.desc ? 1 - e.at : e.at})`;
      default: return no(e.name.replace(/_/g, ' ').toUpperCase());
    }
  }
  /** `ORDER BY` with the NULLs where PostgreSQL has them, which is also where Cypher has them. */
  by(order, text = (o) => this.val(o.e)) {
    return order.map((o) => {
      const x = text(o);
      if (o.e.type === 'text') this.ctx.say.hint('Neo4j sorts capital letters before small ones.');
      return `${o.nullsFirst !== o.desc && this.maybeNull(o.e) ? `${tight(x, SIDE)} IS ${o.nullsFirst ? 'NOT ' : ''}NULL, ` : ''}${x}${o.desc ? ' DESC' : ''}`;
    }).join(', ');
  }
  /** Can the groups be written in RETURN itself? There, whatever is no aggregate is a key. */
  short() {
    const { q } = this, keys = new Set(q.group.map(same)), pure = (e) => { let own = false; const look = (x) => { if (Array.isArray(x)) { x.forEach(look); return; } if (!x || typeof x !== 'object' || x.is === 'agg') return; if (x.is === 'col' || x.query) own = true; for (const k in x) if (typeof x[k] === 'object') look(x[k]); }; look(e); return !own && some(e, (x) => x.is === 'agg'); };
    return !q.having && !q.select.some((s) => s.star || some(s.e, (x) => x.is === 'win' || x.name === 'mode')) && q.order.every((o) => o.at !== undefined)
      && q.select.every((s) => keys.has(same(s.e)) || pure(s.e)) && [...keys].every((k) => q.select.some((s) => same(s.e) === k));
  }
  group() {
    const { q } = this, all = [q.select.map((s) => s.e), q.having, q.order.map((o) => o.e)], list = aggregates(all.filter(Boolean));
    this.lift([q.group, list.map((e) => [e.a, e.filter])]);
    const orders = [...new Map(list.filter((e) => e.order?.length).map((e) => [same(e.order), e.order])).values()];
    if (orders.length > 1) no('aggregates with a different ORDER BY in one query');
    if (orders.length) this.put(`WITH * ORDER BY ${this.by(orders[0])}`);
    if (this.short()) { this.direct = true; this.unique = !list.length; return; }
    const keys = new Map(q.group.map((g) => [same(g), g]));
    // GROUP BY id also allows the other columns of that table, which are the same in all of its rows.
    const bare = (e, deep) => {
      if (Array.isArray(e)) { e.forEach((x) => bare(x, deep)); return; }
      if (!e || typeof e !== 'object' || keys.has(same(e)) || (e.is === 'agg' && !deep)) return;
      if (e.is === 'col' && this.at.has(e.of)) { if (!q.group.some((g) => g.is === 'col' && g.of === e.of && g.name.toLowerCase() === 'id')) this.ctx.say(`${e.name} is not in GROUP BY. It is a key of the groups here, so there can be more of them.`); keys.set(same(e), e); return; }
      for (const k in e) if (typeof e[k] === 'object') bare(e[k], deep || k === 'query');
    };
    bare(all);
    const items = [...[...keys.values()].map((e) => [e, this.val(e), e.name ?? e.part ?? e.unit ?? 'key']), ...list.map((e) => [e, e.name === 'mode' ? `collect(${this.val(e.a)})` : this.agg(e), e.a?.name ? `${e.name}_${e.a.name}` : e.name])];
    this.scope = [];
    const named = items.map(([e, text, want]) => { const n = this.free(want, e); this.scope.push(n); return [e, text, n]; });
    this.put(`WITH ${list.length ? '' : 'DISTINCT '}${named.map(([, text, n]) => (text === name(n) ? text : `${text} AS ${name(n)}`)).join(', ')}`);
    this.at.clear();
    named.forEach(([e, , n]) => this.done.set(same(e), n));
    for (const e of list.filter((x) => x.name === 'mode')) {
      const [m, v, c] = ['mode', 'v', 'n'].map((n) => this.free(n));
      this.put(`WITH *, COLLECT { UNWIND ${name(this.done.get(same(e)))} AS ${v} WITH ${v}, count(*) AS ${c} ORDER BY ${c} DESC, ${v} LIMIT 1 RETURN ${v} }[0] AS ${m}`);
      this.done.set(same(e), m); this.scope.push(m);
    }
    if (q.having) this.where([this.val(q.having)]);
  }

  /* ── window functions ──────────────────────────────────────────────────── */

  windows() {
    const { q } = this, sets = new Map();
    const find = (e) => { if (Array.isArray(e)) { e.forEach(find); return; } if (!e || typeof e !== 'object' || e.select || e.union) return; if (e.is === 'win') { const k = `${same(e.by)}|${same(e.order)}`; if (!sets.has(k)) sets.set(k, new Map()); sets.get(k).set(same(e), e); return; } for (const k in e) if (typeof e[k] === 'object') find(e[k]); };
    find([q.select.map((s) => s.e), q.order.map((o) => o.e)]);
    for (const set of sets.values()) this.window([...set.values()]);
  }
  /** The rows of each part as a list, in order: the place in the list is the row number, and the row before is one place back. */
  window(set) {
    const [{ by, order }] = set;
    this.lift(set.map((e) => [e.by, e.order, e.fn]));
    const kept = [...new Set(this.scope)];
    const whole = (e) => e.fn.is === 'agg' && (e.frame ? e.frame.from === 'unbounded' && e.frame.to === 'unbounded' : !order.length), placed = set.some((e) => !whole(e));
    if (order.length) this.put(`WITH * ORDER BY ${this.by(order)}`);
    this.alone = kept.length === 1 && this.nodes.has(kept[0]);
    const rows = this.free('rows'), result = (e) => this.free(e.fn.a?.name ? `${e.fn.name}_${e.fn.a.name}` : e.fn.name, e);
    const keys = by.map((b) => `${this.val(b)} AS ${name(this.free(b.name ?? 'part', b))}`), totals = set.filter(whole).map((e) => [e, result(e), this.agg(e.fn, false)]);
    this.put(`WITH ${[...keys, `collect(${this.alone ? name(kept[0]) : `{${kept.map((v) => `${name(v)}: ${name(v)}`).join(', ')}}`}) AS ${rows}`, ...totals.map(([, n, text]) => `${text} AS ${name(n)}`)].join(', ')}`);
    const again = (row) => kept.map((v) => `${this.alone ? row : `${row}.${name(v)}`} AS ${name(v)}`), more = [];
    if (!placed) {
      const row = this.alone ? name(kept[0]) : this.free('row'); this.put(`UNWIND ${rows} AS ${row}`);
      if (!this.alone) this.put(`WITH ${[...again(row), ...totals.map(([, n]) => name(n))].join(', ')}`);
    } else {
      const i = this.free('i'); this.put(`UNWIND range(0, size(${rows}) - 1) AS ${i}`);
      for (const e of set.filter((x) => !whole(x))) more.push([e, result(e), this.over(e, rows, i)]);
      this.put(`WITH ${[...again(`${rows}[${i}]`), ...totals.map(([, n]) => name(n)), ...more.map(([, n, text]) => (text === name(n) ? text : `${text} AS ${name(n)}`))].join(', ')}`);
    }
    this.scope = kept;
    for (const [e, n] of [...totals, ...more]) { this.done.set(same(e), n); this.scope.push(n); }
  }
  over(e, rows, i) {
    const f = e.fn, r = this.free('r'), n = f.args?.[1]?.v, big = `${f.name.toUpperCase()} OVER`;
    const value = (row) => this.inRow(row, () => this.val(f.args[0]));
    const peer = e.order.map((o) => { const [a, b] = [r, `${rows}[${i}]`].map((row) => tight(this.inRow(row, () => this.val(o.e)), SIDE)); return this.maybeNull(o.e) ? `coalesce(${a} = ${b}, ${a} IS NULL AND ${b} IS NULL)` : `${a} = ${b}`; }).join(' AND ') || 'true';
    const earlier = `size([${r} IN ${rows}[..${i}] WHERE NOT ${tight(peer, NOT)}])`, end = `${i} + size([${r} IN ${rows}[${i}..] WHERE ${peer}])`;
    const below = (list, text) => {
      const v = this.free(f.name); this.put(Block.braces(`CALL (${rows}, ${i})`, [`UNWIND ${rows}${list} AS ${r}`, `RETURN ${text} AS ${v}`]));
      this.ctx.say.hint('CALL (…) { } needs Neo4j 5.23 or newer.'); return v;
    };
    const { from, to } = e.frame ?? {};
    switch (f.name) {
      case 'row_number': return `${i} + 1`;
      case 'rank': return `${earlier} + 1`;
      case 'dense_rank': return e.order.length ? below(`[..${i} + 1]`, `count(DISTINCT [${this.inRow(r, () => e.order.map((o) => this.val(o.e)).join(', '))}])`) : '1';
      case 'percent_rank': return `CASE WHEN size(${rows}) > 1 THEN toFloat(${earlier}) / (size(${rows}) - 1) ELSE 0.0 END`;
      case 'cume_dist': return `toFloat(${end}) / size(${rows})`;
      case 'ntile': {
        // The first groups are one larger when the rows do not divide evenly.
        const k = f.args[0].v ?? no('NTILE of something other than a number'), [size, more] = [`size(${rows}) / ${k}`, `size(${rows}) % ${k}`];
        return `CASE WHEN ${i} < ${more} * (${size} + 1) THEN ${i} / (${size} + 1) ELSE (${i} - ${more}) / (${size}) END + 1`;
      }
      case 'lag': case 'lead': {
        if (!(n >= 0)) no(`${big} with a distance that is not a plain number`);
        const other = f.args[2].v === null ? '' : ` ELSE ${this.inRow(`${rows}[${i}]`, () => this.val(f.args[2]))}`;
        if (f.name === 'lead') return other ? `CASE WHEN ${i} + ${n} < size(${rows}) THEN ${value(`${rows}[${i} + ${n}]`)}${other} END` : value(`${rows}[${i} + ${n}]`);
        return `CASE WHEN ${i} >= ${n} THEN ${value(`${rows}[${i} - ${n}]`)}${other} END`;   // a place below 0 counts from the end
      }
      case 'first_value': return !e.frame || from === 'unbounded' ? value(`${rows}[0]`) : no(`${big} this window frame`);
      case 'last_value': return value(to === 'unbounded' || !e.order.length ? `${rows}[-1]` : e.frame?.rows && to === 0 ? `${rows}[${i}]` : !e.frame || to === 0 ? `${rows}[${end} - 1]` : no(`${big} this window frame`));
      default: {
        if (f.is !== 'agg' || f.order) no(big);
        if (e.frame && !e.frame.rows && !(from === 'unbounded' && to === 0)) no(`${big} a RANGE of this kind`);
        const place = (k) => (k < 0 ? `CASE WHEN ${i} < ${-k} THEN 0 ELSE ${i} - ${-k} END` : k ? `${i} + ${k}` : i);
        const list = `[${!e.frame || from === 'unbounded' ? '' : place(from)}..${!e.frame?.rows ? end : to === 'unbounded' ? '' : place(to + 1)}]`;
        return below(list, this.inRow(r, () => this.agg(f, to < 0 || from > 0)));
      }
    }
  }

  /* ── the whole query ───────────────────────────────────────────────────── */

  build(last = 'RETURN') {
    const { q } = this;
    if (q.union) { this.union(last); return; }
    this.rows();
    if (q.grouped) this.group();
    this.lift([q.select.map((s) => s.e), q.order.map((o) => o.e)]);
    this.windows();
    const items = q.select.some((s) => s.star) ? output(q) : q.select;
    if (items && !items.length) no('SELECT without columns');
    if (!items) { this.nodesOf(last); return; }
    if (q.distinct && q.order.some((o) => o.at === undefined)) no('DISTINCT with an ORDER BY that is not in the list');
    const bare = !this.names;
    // With an open *, the places in the list are counted without it.
    const place = (o) => (items === q.select ? o.at : items.findIndex((s) => same(s.e) === same(o.e)));
    const texts = items.map((s) => this.val(s.e)), order = this.by(q.order, (o) => { const at = place(o); return at >= 0 && !bare ? name(this.names[at]) : this.val(o.e); });
    this.filled = new Set(items.filter((s) => !this.maybeNull(s.e)).map((s) => s.as));
    this.project(last, texts.map((x, i) => (bare || x === name(this.names[i]) ? x : `${x} AS ${name(this.names[i])}`)), q, order);
    if (last === 'WITH') Object.assign(this, { scope: [...this.names], at: new Map(), done: new Map() });
  }
  project(last, items, { limit, offset, distinct }, order) {
    const list = items.join(', '), long = last === 'RETURN' && list.length > 100;
    this.put([`${last} ${distinct || this.unique ? 'DISTINCT ' : ''}${long ? items.join(',\n  ') : list}`, order && `ORDER BY ${order}`, offset && `SKIP ${offset}`, limit !== undefined && `LIMIT ${limit}`].filter(Boolean).join(' '));
  }
  /** SELECT * of a table whose columns are not known: the nodes themselves. */
  nodesOf(last) {
    const { q } = this, srcs = [q.from, ...q.joins.map((j) => j.src)].filter((s) => q.select.some((x) => x.star && (!x.of || x.of === s.id)));
    const vars = srcs.map((s) => this.at.get(s.id)?.node ?? no('SELECT * of tables whose columns are not known together with others')), extra = q.select.filter((s) => !s.star);
    if (last === 'WITH') {
      if (vars.length > 1) no('SELECT * from several tables whose columns are not known, inside another query');
      const v = this.free(vars[0]); this.project(last, [`${extra.length ? `${name(vars[0])} {.*, ${extra.map((s) => `${name(s.as)}: ${this.val(s.e)}`).join(', ')}}` : name(vars[0])} AS ${name(v)}`], q, this.by(q.order));
      Object.assign(this, { scope: [v], at: new Map(), done: new Map(), names: undefined }); return;
    }
    this.ctx.say.hint('The columns are not known, so whole nodes are returned, each in one column. Name the columns to get one for each.');
    this.project(last, [...vars.map(name), ...extra.map((s) => `${this.val(s.e)} AS ${name(s.as)}`)], q, this.by(q.order));
  }

  union(last) {
    const { q } = this, out = output(q);
    if (!out || !output(q.right)) no(`${q.union === 'all' || q.union === 'distinct' ? 'UNION' : q.union.toUpperCase()} of SELECT * without knowing the columns`);
    const sides = q.union === 'intersect' || q.union === 'except', word = q.union === 'all' ? 'UNION ALL' : 'UNION';
    const plainOne = !sides && !this.nested && last === 'RETURN' && !q.order.length && q.limit === undefined && !q.offset;
    const { names } = this, needs = new Set();
    const lines = (x, side) => {
      // UNION and UNION ALL cannot stand next to each other: another kind is a query of its own.
      if (x.union === q.union && !sides && !x.order.length && x.limit === undefined && !x.offset) return [...lines(x.left), word, ...lines(x.right)];
      const p = new Block({ ...this.ctx, used: new Set(this.ctx.used) }, x, this.outer, names); p.nested = !side; p.build(); p.needs.forEach((n) => needs.add(n));
      if (!side) return p.lines();
      if (!x.union && !x.distinct && !x.grouped && !x.order.length && x.limit === undefined && !x.offset) { p.clauses.at(-1).head += `, ${side} AS ${this.side}`; return p.lines(); }
      return [...Block.braces(`CALL (${[...p.needs].join(', ')})`, p.lines()), `RETURN ${names.map(name).join(', ')}, ${side} AS ${this.side}`];
    };
    if (sides) this.side = this.free('side');
    const all = sides ? [...lines(q.left, 1), 'UNION ALL', ...lines(q.right, 2)] : [...lines(q.left), word, ...lines(q.right)];
    if (plainOne) { this.put(all); needs.forEach((n) => this.needs.add(n)); return; }
    this.call({ lines: () => all, needs });
    if (sides) {
      const both = this.free('sides');
      this.put(`WITH ${names.map(name).join(', ')}, collect(DISTINCT ${this.side}) AS ${both}`, [q.union === 'intersect' ? `size(${both}) = 2` : `${both} = [1]`]);
    }
    this.project(last, names.map(name), q, this.by(q.order, (o) => name(names[o.at])));
    if (last === 'WITH') this.scope = [...names];
  }
}

/** @returns {{ text: string, fields?: string[] }} the query as the app's Neo4j editor takes it */
export function toCypher(q, say) {
  const names = []; for (const s of output(q) ?? []) { let n = s.as; for (let i = 2; names.includes(n); i++) n = `${s.as}_${i}`; if (n !== s.as) say.hint(`Two columns are called ${s.as}. The second one is ${n} here.`); names.push(n); }
  const p = new Block({ say, used: new Set() }, q, null, names.length ? names : undefined);
  p.build();
  return { text: p.lines().join('\n'), fields: names.length ? names : undefined };
}
