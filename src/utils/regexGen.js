/**
 * regexGen.js — generate a string that MATCHES a pattern.
 *
 * The generator could fake names and numbers, but the values people actually
 * need are the formatted ones: a UK postcode, an order reference `ORD-\d{6}`, a
 * SKU `[A-Z]{3}-\d{4}`, a phone number. Every one of those is a regex the user
 * already has — from a CHECK constraint, a validation rule, their head — and
 * there was no way to say "give me strings shaped like this".
 *
 * This is a small regex ENGINE run backwards: parse the pattern into a tree,
 * then walk the tree emitting a random string the real engine would accept.
 * The supported subset is the part people write in a data pattern:
 *
 *   literals, .                 a b c   .
 *   classes                     [a-z] [^0-9] \d \w \s \D \W \S
 *   quantifiers                 * + ? {n} {n,} {n,m}
 *   groups and alternation      (ab|cd) (?:x)
 *   anchors                     ^ $   (treated as no-ops — they add no chars)
 *   escapes                     \. \d \n \t \\ etc.
 *
 * NOT supported, and refused rather than mis-generated: back-references,
 * look-around, and named groups. A generator that quietly ignored a
 * look-ahead would produce strings the real regex rejects, which is worse than
 * saying it cannot.
 *
 * `rng` is injectable so a seeded run is reproducible and the tests are not
 * flaky. It defaults to Math.random.
 */

/* ── the parser ────────────────────────────────────────────────────────── */

class Parser {
  constructor(src) { this.src = String(src); this.i = 0; }

  peek() { return this.src[this.i]; }

  next() { return this.src[this.i++]; }

  eof() { return this.i >= this.src.length; }

  /** A pattern is a series of alternatives separated by |. */
  parse() {
    const node = this.parseAlternation();
    if (!this.eof()) throw new Error(`Unexpected "${this.peek()}" at position ${this.i}.`);
    return node;
  }

  parseAlternation() {
    const options = [this.parseSequence()];
    while (this.peek() === '|') { this.next(); options.push(this.parseSequence()); }
    return options.length === 1 ? options[0] : { type: 'alt', options };
  }

  parseSequence() {
    const parts = [];
    while (!this.eof() && this.peek() !== '|' && this.peek() !== ')') {
      parts.push(this.parseQuantified());
    }
    return { type: 'seq', parts };
  }

  parseQuantified() {
    const atom = this.parseAtom();
    const q = this.peek();
    if (q === '*') { this.next(); return this.quant(atom, 0, Infinity); }
    if (q === '+') { this.next(); return this.quant(atom, 1, Infinity); }
    if (q === '?') { this.next(); return this.quant(atom, 0, 1); }
    if (q === '{') return this.parseBrace(atom);
    return atom;
  }

  quant(atom, min, max) {
    // A lazy quantifier (*?) generates the same set of strings as a greedy one;
    // only the real engine's MATCHING differs. So the ? is consumed and ignored.
    if (this.peek() === '?') this.next();
    return { type: 'repeat', atom, min, max };
  }

  parseBrace(atom) {
    // Look ahead: a `{` that is not a valid quantifier is a literal brace.
    const m = /^\{(\d+)(,(\d*))?\}/.exec(this.src.slice(this.i));
    if (!m) return atom;
    this.i += m[0].length;
    const min = Number(m[1]);
    const max = m[2] === undefined ? min : (m[3] === '' ? Infinity : Number(m[3]));
    if (max < min) throw new Error(`Quantifier {${min},${max}} is backwards.`);
    return this.quant(atom, min, max);
  }

  parseAtom() {
    const c = this.peek();
    if (c === '(') return this.parseGroup();
    if (c === '[') return this.parseClass();
    if (c === '\\') return this.parseEscape();
    if (c === '^' || c === '$') { this.next(); return { type: 'anchor' }; }
    if (c === '.') { this.next(); return { type: 'any' }; }
    if (c === '*' || c === '+' || c === '?') {
      throw new Error(`Nothing for "${c}" to repeat at position ${this.i}.`);
    }
    this.next();
    return { type: 'lit', value: c };
  }

  parseGroup() {
    this.next();                      // (
    if (this.src.startsWith('?:', this.i)) this.i += 2;
    else if (this.peek() === '?') {
      // (?=...) (?!...) (?<name>...) — look-around and named groups.
      throw new Error('Look-around and named groups are not supported for generation.');
    }
    const inner = this.parseAlternation();
    if (this.next() !== ')') throw new Error('Unclosed group.');
    return inner;
  }

  parseClass() {
    this.next();                      // [
    let negate = false;
    if (this.peek() === '^') { this.next(); negate = true; }
    const ranges = [];
    // NB: JavaScript, unlike POSIX, does NOT treat a leading ] as a literal —
    // `[]` is an empty class that matches nothing. This engine follows JS,
    // because generated values are validated against the real JS regex.
    while (!this.eof() && this.peek() !== ']') {
      if (this.peek() === '\\') {
        const esc = this.parseEscape();
        if (esc.type === 'class') { ranges.push({ classRef: esc }); continue; }
        ranges.push({ from: esc.value, to: esc.value });
        continue;
      }
      const from = this.next();
      if (this.peek() === '-' && this.src[this.i + 1] !== ']' && !this.eof()) {
        this.next();                  // -
        const to = this.next();
        ranges.push({ from, to });
      } else {
        ranges.push({ from, to: from });
      }
    }
    if (this.next() !== ']') throw new Error('Unclosed character class.');
    return { type: 'class', negate, ranges };
  }

  parseEscape() {
    this.next();                      // backslash
    const c = this.next();
    if (c === undefined) throw new Error('Pattern ends with a backslash.');
    if (/[1-9]/.test(c)) throw new Error('Back-references are not supported for generation.');
    const shorthand = { d: 'digit', D: 'notDigit', w: 'word', W: 'notWord', s: 'space', S: 'notSpace' }[c];
    if (shorthand) return { type: 'class', shorthand };
    const control = { n: '\n', t: '\t', r: '\r', f: '\f', v: '\v', 0: '\0' }[c];
    return { type: 'lit', value: control !== undefined ? control : c };
  }
}

/* ── the character repertoire ──────────────────────────────────────────── */

// The printable ASCII a `.` or a negated class draws from. Kept to the visible
// range so generated data is legible rather than full of control codes.
const PRINTABLE = [];
for (let c = 0x20; c <= 0x7e; c++) PRINTABLE.push(String.fromCharCode(c));

const SHORTHAND = {
  digit: charsFrom('0', '9'),
  word: [...charsFrom('a', 'z'), ...charsFrom('A', 'Z'), ...charsFrom('0', '9'), '_'],
  space: [' ', '\t'],
};
SHORTHAND.notDigit = PRINTABLE.filter((c) => !SHORTHAND.digit.includes(c));
SHORTHAND.notWord = PRINTABLE.filter((c) => !SHORTHAND.word.includes(c));
SHORTHAND.notSpace = PRINTABLE.filter((c) => c !== ' ' && c !== '\t');

function charsFrom(a, b) {
  const out = [];
  for (let c = a.charCodeAt(0); c <= b.charCodeAt(0); c++) out.push(String.fromCharCode(c));
  return out;
}

/** Every character a class node can emit. */
function classChars(node) {
  if (node.shorthand) return SHORTHAND[node.shorthand];
  const set = new Set();
  for (const r of node.ranges) {
    if (r.classRef) { for (const c of classChars(r.classRef)) set.add(c); continue; }
    for (let c = r.from.charCodeAt(0); c <= r.to.charCodeAt(0); c++) set.add(String.fromCharCode(c));
  }
  if (node.negate) return PRINTABLE.filter((c) => !set.has(c));
  return [...set];
}

/* ── the generator ─────────────────────────────────────────────────────── */

// An unbounded quantifier (* or +) has to stop somewhere. This is how many
// repetitions "as many as you like" becomes — small, because fake data wants
// to be plausible, not enormous.
const UNBOUNDED = 8;

function emit(node, rng, out) {
  switch (node.type) {
    case 'seq': for (const p of node.parts) emit(p, rng, out); break;
    case 'alt': emit(node.options[Math.floor(rng() * node.options.length)], rng, out); break;
    case 'lit': out.push(node.value); break;
    case 'anchor': break;                       // ^ and $ add no characters
    case 'any': out.push(PRINTABLE[Math.floor(rng() * PRINTABLE.length)]); break;
    case 'class': {
      const chars = classChars(node);
      if (!chars.length) throw new Error('A character class matches nothing, so no value can be generated.');
      out.push(chars[Math.floor(rng() * chars.length)]);
      break;
    }
    case 'repeat': {
      const max = node.max === Infinity ? node.min + UNBOUNDED : node.max;
      const n = node.min + Math.floor(rng() * (max - node.min + 1));
      for (let k = 0; k < n; k++) emit(node.atom, rng, out);
      break;
    }
    default: throw new Error(`Cannot generate for node "${node.type}".`);
  }
}

/**
 * Parse a pattern once; reuse it to generate many values.
 * @returns {{generate: (rng?) => string}}
 */
export function compilePattern(pattern) {
  // A leading/trailing slash and flags, as people paste them, are stripped.
  let src = String(pattern ?? '');
  const wrapped = /^\/(.*)\/([a-z]*)$/s.exec(src);
  if (wrapped) src = wrapped[1];

  const tree = new Parser(src).parse();
  // Verify against the REAL engine: if what we generate does not match the
  // user's own regex, the whole feature is a lie. Checked once at compile.
  let real = null;
  try { real = new RegExp(`^(?:${src})$`); } catch { real = null; }

  return {
    tree,
    generate(rng = Math.random) {
      const out = [];
      emit(tree, rng, out);
      const value = out.join('');
      // A generated value that the source regex rejects is a bug, not a value.
      // Anchors and our subset should make this impossible, but it is cheap
      // insurance against a gap in the emitter.
      if (real && !real.test(value)) {
        throw new Error(`Generated "${value}" does not match /${src}/ — this pattern uses a feature the generator gets wrong.`);
      }
      return value;
    },
  };
}

/** One-shot: generate a single value for a pattern. */
export function fromRegex(pattern, rng = Math.random) {
  return compilePattern(pattern).generate(rng);
}

/**
 * Is this pattern something the generator can handle?
 * @returns {{ok, error}}
 */
export function canGenerate(pattern) {
  try { compilePattern(pattern).generate(() => 0); return { ok: true, error: '' }; }
  catch (e) { return { ok: false, error: e.message }; }
}
