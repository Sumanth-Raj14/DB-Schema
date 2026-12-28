/**
 * What the Databases tab has read, and where the reader was in it. Kept outside
 * the component, so changing tabs does not start over; gone with the page, and
 * with the sign-in. Keys start with `${connectionId}:`.
 */
export const schemas = new Map(); // `${id}:${database}` → introspection
export const places = new Map();  // chosen database, diagram frame, expanded rows

/** Forget one connection (closed, edited, deleted), or everything. */
export function forget(id) {
  for (const map of [schemas, places]) {
    for (const key of map.keys()) if (id == null || key.startsWith(`${id}:`)) map.delete(key);
  }
}
