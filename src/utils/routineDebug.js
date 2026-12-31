// Engines that are PostgreSQL itself (or run its PL/pgSQL), so their server can have the
// pldbgapi debugger. Wire-compatible engines such as CockroachDB or Redshift cannot.
// The server and the schema tree read this same list.
const DEBUGGABLE = new Set([
  'postgresql', 'aurora-postgresql', 'alloydb', 'cloudsql', 'supabase', 'neon', 'xata',
  'timescaledb', 'enterprisedb', 'fujitsu-postgres',
]);

export const canDebugRoutines = (type) => DEBUGGABLE.has(type);
