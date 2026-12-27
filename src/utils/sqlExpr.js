/**
 * sqlExpr.js — validate free-form SQL expressions before they are pasted into
 * generated DDL.
 *
 * A CHECK constraint is genuinely arbitrary SQL, so unlike an identifier it
 * cannot be quoted safe. `CHECK (${col} ${expr})` with an unvalidated `expr`
 * lets the text close the parenthesis and keep going:
 *
 *     chk = "> 0); DROP TABLE users; --"
 *     ->  CHECK (qty > 0); DROP TABLE users; --)
 *
 * The user types that themselves, so it is not a privilege escalation — but the
 * expression can also arrive from an imported schema, an AI-generated model, or
 * a shared file, and the app both writes the script AND can apply it. A script
 * that silently grew a DROP is worth refusing.
 *
 * The check is structural: the expression must be a self-contained fragment.
 * It deliberately does not try to parse SQL — a parser here would be wrong for
 * some dialect and reject valid input, which is worse than the disease.
 */

/**
 * Walk the expression, tracking string/identifier quoting, and report the first
 * structural problem. Returns `{ ok, reason }`.
 */
export function validateCheckExpression(expr) {
  const s = String(expr ?? '');
  if (!s.trim()) return { ok: false, reason: 'The expression is empty.' };

  let depth = 0;
  let quote = null; // "'" | '"' | '`' | ']'  (']' closes a [bracketed] identifier)

  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const next = s[i + 1];

    if (quote) {
      // '' inside a '…' literal is an escaped quote, not the end of it.
      if (c === quote && next === quote && quote !== ']') { i++; continue; }
      if (c === quote) quote = null;
      continue;
    }

    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '[') { quote = ']'; continue; }

    if (c === '(') { depth++; continue; }
    if (c === ')') {
      depth--;
      // Going negative means this ")" closes the CHECK( the generator opened —
      // everything after it would land outside the constraint.
      if (depth < 0) return { ok: false, reason: 'Unbalanced ")" — it would close the CHECK early and let the rest run as separate SQL.' };
      continue;
    }

    if (c === ';') return { ok: false, reason: 'A ";" would end the statement and start a new one.' };
    if (c === '-' && next === '-') return { ok: false, reason: 'A "--" comment would hide the rest of the generated line.' };
    if (c === '/' && next === '*') return { ok: false, reason: 'A "/*" comment would swallow the rest of the script.' };
  }

  if (quote) return { ok: false, reason: `Unterminated ${quote === ']' ? 'identifier' : 'string'} — the rest of the script would be read as part of it.` };
  if (depth > 0) return { ok: false, reason: 'Unbalanced "(" — the constraint never closes.' };

  return { ok: true, reason: '' };
}

/**
 * The expression if it is safe to emit, or null.
 * Callers must treat null as "leave the CHECK out", never as "emit anyway".
 */
export function safeCheckExpression(expr) {
  return validateCheckExpression(expr).ok ? String(expr).trim() : null;
}

/**
 * A SQL comment naming why a CHECK was dropped, so the generated script says
 * what happened instead of quietly losing a constraint the user asked for.
 */
export function checkRejectionNote(column, expr) {
  const { reason } = validateCheckExpression(expr);
  // Echoing the raw expression would be quietly unsafe. This line is a "--"
  // comment, so the text after it cannot execute — but scripts here are split
  // on ";" before being applied (see applyMigration), and a naive split would
  // cut this comment in half and hand "DROP TABLE users" back as a statement.
  // So neutralise the two characters that matter in the echoed copy.
  const flat = String(expr ?? '')
    .replace(/\s+/g, ' ')
    .replace(/;/g, '␀')   // ␀ symbol: visible, inert, not a separator
    .replace(/--/g, '––') // en-dashes: reads the same, starts no comment
    .slice(0, 60);
  return `-- CHECK on ${column} omitted: ${reason} (was: ${flat})`;
}
