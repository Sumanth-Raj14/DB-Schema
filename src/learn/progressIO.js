// Export / import / merge of a learner's Learn progress.
// Progress lives in three localStorage keys (completed lessons, quiz results,
// review queue); these pure helpers move it in and out as one portable file so
// a learner can back it up, move machines, or share what they've mastered.

const FILE_APP = 'plc-schema-learn';
const FILE_VERSION = 1;

const toArray = (v) => (v instanceof Set ? [...v] : Array.isArray(v) ? v.filter((x) => x != null) : []);

/** Build the portable export object from live state (Sets or arrays both accepted). */
export function buildExport({ progress, quizResults, review } = {}, at = null) {
  return {
    app: FILE_APP,
    version: FILE_VERSION,
    exportedAt: at,
    progress: toArray(progress).map(String),
    quizResults: quizResults && typeof quizResults === 'object' ? quizResults : {},
    review: toArray(review).map(String),
  };
}

/**
 * Validate a parsed file and normalize it to plain arrays/object.
 * Throws Error('Not a valid progress file') on anything that isn't ours.
 */
export function parseImport(data) {
  if (!data || typeof data !== 'object' || data.app !== FILE_APP) {
    throw new Error('Not a valid progress file');
  }
  const progress = toArray(data.progress).map(String);
  const review = toArray(data.review).map(String);
  const quizResults =
    data.quizResults && typeof data.quizResults === 'object' && !Array.isArray(data.quizResults)
      ? data.quizResults
      : {};
  return { progress, quizResults, review };
}

const pct = (r) => (r && typeof r.percent === 'number' ? r.percent : -1);

/**
 * Merge incoming progress into current without ever losing ground:
 * completed lessons and the review queue are unioned; per-track quiz results
 * keep whichever attempt scored higher. Returns Sets + a plain object.
 */
export function mergeProgress(current = {}, incoming = {}) {
  const progress = new Set([...toArray(current.progress), ...toArray(incoming.progress)].map(String));
  const review = new Set([...toArray(current.review), ...toArray(incoming.review)].map(String));

  const quizResults = { ...(current.quizResults || {}) };
  for (const [track, res] of Object.entries(incoming.quizResults || {})) {
    if (!(track in quizResults) || pct(res) > pct(quizResults[track])) quizResults[track] = res;
  }
  return { progress, quizResults, review };
}
