/**
 * calcExpr.js — evaluate a calculated-field expression over a row.
 *
 * A report wants columns the query did not return: `qty * unit_price`,
 * `upper(country)`, `coalesce(nickname, name)`, `total > 1000 ? 'big' : 'small'`.
 * Every reporting tool has these, and there was no way to add one here.
 *
 * The one thing this must NOT be is `eval` or `new Function`. Those run in the
 * browser with the report author's authority, and a report is exactly the kind
 * of artifact that gets shared — a "calculated field" that could read
 * localStorage or make a fetch is a cross-user attack dressed as a spreadsheet
 * formula. So this is a real little expression engine: tokenise, parse to an
 * AST, evaluate the AST against the row and nothing else. It cannot reach any
 * global, call any method, or touch anything but the columns and the fixed
 * function list below.
 *
 * Supported:
 *   numbers, 'strings', true/false/null
 *   column names            price   "order total"   (quote if it has spaces)
 *   :params                 :threshold              (supplied at run time)
 *   arithmetic              + - * / %   unary -
 *   comparison              = != <> < <= > >=
 *   logic                   and or not
 *   concatenation           ||
 *   ternary                 cond ? a : b
 *   functions               round abs floor ceil coalesce upper lower trim
 *                           length concat substr if
 */

/* ── tokeniser ─────────────────────────────────────────────────────────── */

const PUNCT = ['<=', '>=', '!=', '<>', '||', '=', '<', '>', '+', '-', '*', '/', '%', '(', ')', ',', '?', ':'];

function tokenize(src) {
  const s = String(src ?? '');
  const tokens = [];
  let i = 0;
  const isIdentStart = (c) => /[A-Za-z_]/.test(c);
  const isIdent = (c) => /[A-Za-z0-9_.]/.test(c);

  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i += 1; continue; }

    // A quoted string, or a quoted column name ("..." is a column here, like SQL).
    if (c === "'" || c === '"') {
      const quote = c;
      let j = i + 1;
      let val = '';
      while (j < s.length) {
        if (s[j] === quote && s[j + 1] === quote) { val += quote; j += 2; continue; }
        if (s[j] === quote) break;
        val += s[j]; j += 1;
      }
      if (j >= s.length) throw new Error('Unterminated string.');
      tokens.push(quote === "'" ? { t: 'str', v: val } : { t: 'col', v: val });
      i = j + 1;
      continue;
    }

    if (c === ':' && isIdentStart(s[i + 1] || '')) {
      let j = i + 1;
      while (j < s.length && isIdent(s[j])) j += 1;
      tokens.push({ t: 'param', v: s.slice(i + 1, j) });
      i = j;
      continue;
    }

    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(s[i + 1] || ''))) {
      let j = i;
      while (j < s.length && /[0-9.]/.test(s[j])) j += 1;
      tokens.push({ t: 'num', v: Number(s.slice(i, j)) });
      i = j;
      continue;
    }

    if (isIdentStart(c)) {
      let j = i;
      while (j < s.length && isIdent(s[j])) j += 1;
      const word = s.slice(i, j);
      const lower = word.toLowerCase();
      if (['and', 'or', 'not'].includes(lower)) tokens.push({ t: 'op', v: lower });
      else if (lower === 'true') tokens.push({ t: 'lit', v: true });
      else if (lower === 'false') tokens.push({ t: 'lit', v: false });
      else if (lower === 'null') tokens.push({ t: 'lit', v: null });
      else tokens.push({ t: 'name', v: word });      // column or function
      i = j;
      continue;
    }

    const punct = PUNCT.find((p) => s.startsWith(p, i));
    if (!punct) throw new Error(`Unexpected character "${c}".`);
    tokens.push({ t: 'op', v: punct === '<>' ? '!=' : punct });
    i += punct.length;
  }
  return tokens;
}

/* ── parser (precedence climbing) ──────────────────────────────────────── */

const FUNCTIONS = {
  round: (x, n = 0) => roundTo(num(x), num(n)),
  abs: (x) => Math.abs(num(x)),
  floor: (x) => Math.floor(num(x)),
  ceil: (x) => Math.ceil(num(x)),
  coalesce: (...a) => a.find((v) => v !== null && v !== undefined) ?? null,
  upper: (x) => str(x).toUpperCase(),
  lower: (x) => str(x).toLowerCase(),
  trim: (x) => str(x).trim(),
  length: (x) => str(x).length,
  concat: (...a) => a.map(str).join(''),
  substr: (x, start, len) => (len === undefined ? str(x).slice(num(start) - 1) : str(x).slice(num(start) - 1, num(start) - 1 + num(len))),
  if: (cond, a, b) => (truthy(cond) ? a : b),
};

class ExprParser {
  constructor(tokens) { this.toks = tokens; this.i = 0; }

  peek() { return this.toks[this.i]; }

  // True only for an actual OPERATOR token with this value. Without the type
  // check, a string '-' or a column named "?" would be misread as the operator
  // — a real bug: concat(x, '-', y) parsed the '-' as unary minus.
  isOp(v) { const tk = this.toks[this.i]; return !!tk && tk.t === 'op' && tk.v === v; }

  eat(v) {
    const tk = this.toks[this.i];
    if (v && (!tk || tk.v !== v)) throw new Error(`Expected "${v}".`);
    this.i += 1;
    return tk;
  }

  parse() {
    if (!this.toks.length) throw new Error('Empty expression.');
    const node = this.ternary();
    if (this.i < this.toks.length) throw new Error(`Unexpected "${this.peek().v}".`);
    return node;
  }

  ternary() {
    const cond = this.binary(0);
    if (this.isOp('?')) {
      this.eat('?');
      const yes = this.ternary();
      this.eat(':');
      const no = this.ternary();
      return { k: 'if', cond, yes, no };
    }
    return cond;
  }

  // Precedence table, lowest first.
  static LEVELS = [['or'], ['and'], ['=', '!='], ['<', '<=', '>', '>='], ['||'], ['+', '-'], ['*', '/', '%']];

  binary(level) {
    if (level >= ExprParser.LEVELS.length) return this.unary();
    let left = this.binary(level + 1);
    while (this.peek() && this.peek().t === 'op' && ExprParser.LEVELS[level].includes(this.peek().v)) {
      const op = this.eat().v;
      const right = this.binary(level + 1);
      left = { k: 'bin', op, left, right };
    }
    return left;
  }

  unary() {
    if (this.isOp('-')) { this.eat('-'); return { k: 'neg', arg: this.unary() }; }
    if (this.isOp('not')) { this.eat('not'); return { k: 'not', arg: this.unary() }; }
    return this.atom();
  }

  atom() {
    const tk = this.peek();
    if (!tk) throw new Error('Unexpected end of expression.');
    if (tk.t === 'op' && tk.v === '(') { this.eat('('); const e = this.ternary(); this.eat(')'); return e; }
    if (tk.t === 'num') { this.eat(); return { k: 'lit', v: tk.v }; }
    if (tk.t === 'str') { this.eat(); return { k: 'lit', v: tk.v }; }
    if (tk.t === 'lit') { this.eat(); return { k: 'lit', v: tk.v }; }
    if (tk.t === 'col') { this.eat(); return { k: 'col', v: tk.v }; }
    if (tk.t === 'param') { this.eat(); return { k: 'param', v: tk.v }; }
    if (tk.t === 'name') {
      this.eat();
      if (this.isOp('(')) {
        // A function call.
        const fn = tk.v.toLowerCase();
        if (!FUNCTIONS[fn]) throw new Error(`Unknown function "${tk.v}".`);
        this.eat('(');
        const args = [];
        if (!this.isOp(')')) {
          args.push(this.ternary());
          while (this.isOp(',')) { this.eat(','); args.push(this.ternary()); }
        }
        this.eat(')');
        return { k: 'call', fn, args };
      }
      return { k: 'col', v: tk.v };       // a bare word is a column
    }
    throw new Error(`Unexpected "${tk.v}".`);
  }
}

/* ── evaluation ────────────────────────────────────────────────────────── */

function evalNode(node, row, params) {
  switch (node.k) {
    case 'lit': return node.v;
    case 'col': return columnValue(row, node.v);
    case 'param': {
      if (!(node.v in (params || {}))) throw new Error(`Parameter :${node.v} was not supplied.`);
      return params[node.v];
    }
    case 'neg': return -num(evalNode(node.arg, row, params));
    case 'not': return !truthy(evalNode(node.arg, row, params));
    case 'if': return truthy(evalNode(node.cond, row, params))
      ? evalNode(node.yes, row, params) : evalNode(node.no, row, params);
    case 'call': return FUNCTIONS[node.fn](...node.args.map((a) => evalNode(a, row, params)));
    case 'bin': return evalBin(node.op, evalNode(node.left, row, params), evalNode(node.right, row, params));
    default: throw new Error(`Cannot evaluate "${node.k}".`);
  }
}

function evalBin(op, a, b) {
  switch (op) {
    case '+': return num(a) + num(b);
    case '-': return num(a) - num(b);
    case '*': return num(a) * num(b);
    case '/': { const d = num(b); return d === 0 ? null : num(a) / d; }
    case '%': { const d = num(b); return d === 0 ? null : num(a) % d; }
    case '||': return str(a) + str(b);
    case '=': return looseEq(a, b);
    case '!=': return !looseEq(a, b);
    case '<': return cmp(a, b) < 0;
    case '<=': return cmp(a, b) <= 0;
    case '>': return cmp(a, b) > 0;
    case '>=': return cmp(a, b) >= 0;
    case 'and': return truthy(a) && truthy(b);
    case 'or': return truthy(a) || truthy(b);
    default: throw new Error(`Unknown operator "${op}".`);
  }
}

/* ── helpers ───────────────────────────────────────────────────────────── */

function columnValue(row, name) {
  if (row == null) return null;
  // OWN properties only. `name in row` walks the prototype chain, so a column
  // called `constructor` or `toString` would return a function off
  // Object.prototype — an information leak and a foothold. A row has only its
  // own columns; anything else is simply null.
  if (Object.prototype.hasOwnProperty.call(row, name)) return row[name];
  const key = Object.keys(row).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? null : row[key];
}

// A number for arithmetic. A blank or non-numeric value is 0 rather than NaN,
// because a report total should not turn into "NaN" because one cell was empty.
function num(v) {
  if (v === true) return 1;
  if (v === false) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}
const toNum = num;
function str(v) { return v === null || v === undefined ? '' : String(v); }
function truthy(v) { return !(v === false || v === null || v === undefined || v === 0 || v === ''); }
function roundTo(n, places) { const f = 10 ** places; return Math.round(n * f) / f; }
function looseEq(a, b) {
  if (a === null || b === null || a === undefined || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a === 'number' || typeof b === 'number') return toNum(a) === toNum(b);
  return str(a) === str(b);
}
function cmp(a, b) {
  if (typeof a === 'number' || typeof b === 'number') { const d = toNum(a) - toNum(b); return d < 0 ? -1 : d > 0 ? 1 : 0; }
  return str(a).localeCompare(str(b));
}

/* ── public API ────────────────────────────────────────────────────────── */

/**
 * Compile an expression once; evaluate it against many rows.
 * @throws on a syntax error, so a broken formula is caught before the report runs.
 */
export function compileExpr(source) {
  const ast = new ExprParser(tokenize(source)).parse();
  return {
    ast,
    evaluate(row, params = {}) { return evalNode(ast, row, params); },
    // Which :params the expression uses, so the report can prompt for them.
    params: collectParams(ast),
    columns: collectColumns(ast),
  };
}

/** One-shot evaluation. */
export function evalExpr(source, row, params = {}) {
  return compileExpr(source).evaluate(row, params);
}

/** Validate without evaluating. @returns {{ok, error, params, columns}} */
export function checkExpr(source) {
  try {
    const c = compileExpr(source);
    return { ok: true, error: '', params: c.params, columns: c.columns };
  } catch (e) {
    return { ok: false, error: e.message, params: [], columns: [] };
  }
}

function collectParams(ast, out = new Set()) {
  walk(ast, (n) => { if (n.k === 'param') out.add(n.v); });
  return [...out];
}
function collectColumns(ast, out = new Set()) {
  walk(ast, (n) => { if (n.k === 'col') out.add(n.v); });
  return [...out];
}
function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  for (const key of ['arg', 'left', 'right', 'cond', 'yes', 'no']) if (node[key]) walk(node[key], fn);
  if (node.args) node.args.forEach((a) => walk(a, fn));
}
