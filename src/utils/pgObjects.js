/**
 * pgObjects.js — readable identities for PostgreSQL routines.
 *
 * PostgreSQL overloads functions: `public.f(integer)` and `public.f(text)` are
 * two different objects sharing a name. A confirmation that says "drop function
 * f" is therefore ambiguous, and the object it names is one the user cannot get
 * back. The formatter here is what makes that dialog honest — it prints the
 * arguments, so two overloads never read as the same thing.
 *
 * Pure: a description in, a string out. No connection, no DOM.
 *
 * Note it does NOT build the DROP statement. The statement needs PostgreSQL's
 * *identity* arguments (types only, OUT parameters removed), which the server
 * already computes with pg_get_function_identity_arguments() — re-deriving them
 * from the readable form here would be guesswork on exactly the path where a
 * wrong guess drops the wrong overload.
 */
import { splitTopLevel } from './sqlInspect.js';

/**
 * The argument list as one readable line.
 *
 * Accepts the catalogue's own string (`pg_get_function_arguments`) or an array
 * of already-split argument texts. The string case splits on TOP-LEVEL commas
 * only: `a numeric(10,2), b text` has three commas and two arguments, and a
 * plain `split(',')` would print a signature that matches no real function.
 */
export function formatFunctionArgs(args) {
  const parts = Array.isArray(args)
    ? args.map((a) => String(a ?? ''))
    : splitTopLevel(String(args ?? ''));
  return parts.map((a) => a.replace(/\s+/g, ' ').trim()).filter(Boolean).join(', ');
}

/**
 * `public.f(a integer, b text) returns void` — the line a DROP confirmation
 * shows.
 *
 * @param {object} spec
 * @param {string} [spec.schema]  qualifies the name when given; `name` may also
 *   arrive already qualified.
 * @param {string} spec.name
 * @param {string|string[]} [spec.args]
 * @param {string} [spec.returns]
 * @param {string} [spec.kind]  'function' | 'procedure' | 'aggregate' | 'window'
 */
export function formatFunctionSignature({ schema, name, args, returns, kind } = {}) {
  const base = String(name ?? '').trim();
  // Throwing beats rendering `(integer) returns void`: a confirmation missing
  // the object's name is worse than a visible failure, because the user would
  // approve a drop without knowing what is being dropped.
  if (!base) throw new Error('A function signature needs a name.');
  const qualified = schema ? `${String(schema).trim()}.${base}` : base;
  const head = `${qualified}(${formatFunctionArgs(args)})`;
  // A PROCEDURE returns nothing, and pg_get_function_result() is NULL for one.
  // Printing "returns null" would be a lie about the object being dropped.
  if (String(kind ?? '').toLowerCase() === 'procedure') return head;
  const ret = String(returns ?? '').replace(/\s+/g, ' ').trim();
  return ret ? `${head} returns ${ret}` : head;
}
