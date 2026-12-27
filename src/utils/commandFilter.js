// Pure fuzzy matching for the command palette / "search everywhere".
// Subsequence match (chars of query appear in order) with a light relevance score:
// exact-substring and word-boundary hits rank higher.

export function fuzzyScore(text, query) {
  if (!query) return 1;
  const t = String(text).toLowerCase();
  const q = String(query).toLowerCase().trim();
  if (!q) return 1;
  const idx = t.indexOf(q);
  if (idx === 0) return 100;                 // prefix
  if (idx > 0) return t[idx - 1] === ' ' ? 80 : 60; // word-boundary / substring
  // subsequence fallback
  let qi = 0;
  for (let i = 0; i < t.length && qi < q.length; i++) if (t[i] === q[qi]) qi++;
  return qi === q.length ? 30 - (t.length - q.length) * 0.01 : 0;
}

// Filter + rank a command list by a query. Each command needs `label` (and optional `hint`).
export function filterCommands(commands, query) {
  if (!query || !query.trim()) return commands;
  return commands
    .map((c) => ({ c, s: Math.max(fuzzyScore(c.label, query), fuzzyScore(c.hint || '', query) * 0.6) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
}
