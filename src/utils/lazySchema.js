/**
 * lazySchema.js — the client half of loading a big schema in pieces.
 *
 * Re-exports the pure helpers from `server/lazyModel.js` rather than
 * reimplementing them. The merging rules and the completeness guard have to be
 * IDENTICAL on both sides: a client that thought a model was complete when the
 * server did not would put the guard on the wrong side of the network and let
 * a schema comparison run against half a database.
 *
 * The module it re-exports is pure — no node built-ins — so it bundles.
 */
export {
  LEVELS,
  LAZY_THRESHOLD,
  emptyModel,
  isComplete,
  schemaName,
  pendingSchemas,
  prioritySchemas,
  mergeDetail,
  keepLoaded,
  danglingReferences,
  requireComplete,
  describeModel,
  shouldBeLazy,
} from '../../server/lazyModel.js';
