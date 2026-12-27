/**
 * bind.js — parameter placeholders, per engine.
 *
 * Lives on its own rather than in routes/data.js because upsertSql.js needs it
 * too, and importing it from there made the two modules import each other. An
 * ESM cycle between them happens to work today (the function is only called at
 * request time, long after both modules have finished evaluating) but it is the
 * kind of thing that breaks silently when one of them grows a top-level use.
 */

/**
 * A fresh parameter list and a `bind(value)` that appends to it and returns the
 * placeholder that engine expects.
 *
 * The placeholder is positional on every engine, so the ORDER of bind() calls
 * has to match the order the values appear in the statement.
 */
export function makeBinder(kind) {
  const params = [];
  const bind = (value) => {
    const i = params.length;
    params.push(value);
    switch (kind) {
      case 'postgres': return `$${i + 1}`;
      case 'mssql':    return `@p${i}`;
      default:         return '?'; // mysql, sqlite, oracle
    }
  };
  return { params, bind };
}
