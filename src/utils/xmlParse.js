/**
 * xmlParse.js — a small, correct XML reader.
 *
 * Import handled CSV and JSON. XML is the third format people actually receive
 * from other systems, and there was no path for it.
 *
 * Written rather than pulled in because the two obvious options both fail on
 * one side: `DOMParser` exists in the browser and not in Node, so nothing built
 * on it can be unit-tested; and a dependency for reading a flat record list is
 * more surface than the job needs. What is NOT hand-rolled here is the hard
 * part of correctness — entities and CDATA are handled explicitly, because
 * getting them wrong corrupts imported data silently:
 *
 *   &amp;    an ampersand in the data, not the start of an entity
 *   &#233;   a numeric reference — real text, common in exported data
 *   <![CDATA[ ... ]]>  markup-looking text that is NOT markup
 *
 * Not a general XML processor: no DTDs, no entity declarations, no namespace
 * resolution (prefixes are kept verbatim in the tag name). That is the right
 * scope for reading a table out of a data file, and the limits are declared
 * rather than discovered.
 */

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
};

/** Resolve entity references in text content or an attribute value. */
export function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      // An out-of-range or unparseable reference is left as written rather than
      // turned into a replacement character that silently corrupts the value.
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return whole;
      try { return String.fromCodePoint(code); } catch { return whole; }
    }
    const named = NAMED[body];
    // An unknown named entity (they can only come from a DTD, which is out of
    // scope) is left verbatim — dropping it would lose data.
    return named === undefined ? whole : named;
  });
}

/**
 * Parse XML into a tree of `{ name, attrs, children, text }`.
 *
 * @throws on malformed markup. Import must not proceed on a half-read file.
 */
export function parseXml(xml) {
  const src = String(xml ?? '');
  const root = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  let i = 0;

  const top = () => stack[stack.length - 1];

  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      addText(top(), src.slice(i));
      break;
    }
    if (lt > i) addText(top(), src.slice(i, lt));

    // CDATA: everything up to ]]> is literal text, markup or not.
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      if (end === -1) throw new Error('Unclosed CDATA section.');
      // Appended WITHOUT entity decoding — that is the point of CDATA.
      top().text += src.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    // Comments and processing instructions / declarations are skipped.
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end === -1) throw new Error('Unclosed comment.');
      i = end + 3;
      continue;
    }
    if (src.startsWith('<?', lt)) {
      const end = src.indexOf('?>', lt + 2);
      if (end === -1) throw new Error('Unclosed processing instruction.');
      i = end + 2;
      continue;
    }
    if (src.startsWith('<!', lt)) {
      // A DOCTYPE. Skip it, balancing any internal subset brackets.
      let depth = 0;
      let j = lt + 2;
      for (; j < src.length; j++) {
        if (src[j] === '[') depth++;
        else if (src[j] === ']') depth--;
        else if (src[j] === '>' && depth <= 0) break;
      }
      if (j >= src.length) throw new Error('Unclosed declaration.');
      i = j + 1;
      continue;
    }

    const gt = findTagEnd(src, lt);
    if (gt === -1) throw new Error('Unclosed tag.');
    const raw = src.slice(lt + 1, gt).trim();

    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim();
      if (stack.length === 1) throw new Error(`Unexpected closing tag </${name}>.`);
      const open = stack.pop();
      if (open.name !== name) throw new Error(`Closing tag </${name}> does not match <${open.name}>.`);
      i = gt + 1;
      continue;
    }

    const selfClosing = raw.endsWith('/');
    const body = selfClosing ? raw.slice(0, -1).trim() : raw;
    const spaceAt = body.search(/[\s]/);
    const name = spaceAt === -1 ? body : body.slice(0, spaceAt);
    if (!name) throw new Error('A tag has no name.');

    const node = {
      name,
      attrs: spaceAt === -1 ? {} : parseAttrs(body.slice(spaceAt)),
      children: [],
      text: '',
    };
    top().children.push(node);
    if (!selfClosing) stack.push(node);
    i = gt + 1;
  }

  if (stack.length > 1) throw new Error(`Unclosed tag <${stack[stack.length - 1].name}>.`);
  return root;
}

/** Append decoded text to a node. */
function addText(node, chunk) {
  if (chunk) node.text += decodeEntities(chunk);
}

/**
 * Find the `>` that ends a tag, skipping any inside a quoted attribute value.
 * A naive indexOf('>') breaks on `<row note="a > b">`.
 */
function findTagEnd(src, from) {
  let quote = null;
  for (let i = from + 1; i < src.length; i++) {
    const ch = src[i];
    if (quote) { if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '>') return i;
  }
  return -1;
}

/** Parse an attribute list into a plain object. */
function parseAttrs(text) {
  const attrs = {};
  const re = /([^\s=/]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(text))) {
    attrs[m[1]] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return attrs;
}

/* ── turning a document into rows ──────────────────────────────────────── */

/**
 * Find the element that repeats — the one that represents a record.
 *
 * Real exports nest differently (`<rows><row/></rows>`, `<data><item/></data>`,
 * or records straight under the root), so guessing from a fixed name would work
 * on one file and fail on the next. The deepest element with the most same-named
 * siblings is the record.
 */
export function findRecordElement(root) {
  let best = null;
  const visit = (node, depth) => {
    const byName = new Map();
    for (const c of node.children) byName.set(c.name, (byName.get(c.name) || 0) + 1);
    for (const [name, count] of byName) {
      if (count < 2) continue;
      // More records wins; at equal counts the deeper element wins, because a
      // deeper repeat is the more specific one.
      if (!best || count > best.count || (count === best.count && depth > best.depth)) {
        best = { parent: node, name, count, depth };
      }
    }
    for (const c of node.children) visit(c, depth + 1);
  };
  visit(root, 0);

  if (best) return best.parent.children.filter((c) => c.name === best.name);

  // A single record is still a record: fall back to the only child of the root.
  // But an EMPTY container is not a record — `<rows></rows>` used to come back
  // as one row with a blank `value` column, which reads as "the import found
  // something" when it found nothing.
  const first = root.children[0];
  if (!first) return [];
  if (first.children.length) return [first];
  const hasContent = Object.keys(first.attrs).length > 0 || first.text.trim() !== '';
  return hasContent ? [first] : [];
}

/**
 * Flatten record elements into rows.
 *
 * A field can arrive either as a child element (`<row><id>1</id></row>`) or as
 * an attribute (`<row id="1"/>`). Both are common, so both become columns; a
 * child element wins over an attribute of the same name, because the element is
 * the more explicit statement of the value.
 */
export function recordsToRows(records) {
  const rows = [];
  const columns = [];
  const seen = new Set();
  const addCol = (c) => { if (!seen.has(c)) { seen.add(c); columns.push(c); } };

  for (const rec of records) {
    const row = {};
    for (const [k, v] of Object.entries(rec.attrs)) { row[k] = v; addCol(k); }
    for (const child of rec.children) {
      // A nested structure has no flat representation; its concatenated text is
      // the honest answer, and the alternative (silently dropping it) is worse.
      row[child.name] = child.children.length ? collectText(child) : child.text.trim();
      addCol(child.name);
    }
    // A record with no children at all is just its own text.
    if (!rec.children.length && !Object.keys(rec.attrs).length) {
      row.value = rec.text.trim();
      addCol('value');
    }
    rows.push(row);
  }
  return { columns, rows };
}

/** All text under a node, in document order. */
function collectText(node) {
  let out = node.text;
  for (const c of node.children) out += collectText(c);
  return out.trim();
}

/** XML text → { columns, rows }, the shape the import pipeline already takes. */
export function xmlToRows(xml) {
  const root = parseXml(xml);
  const records = findRecordElement(root);
  if (!records.length) return { columns: [], rows: [] };
  return recordsToRows(records);
}
