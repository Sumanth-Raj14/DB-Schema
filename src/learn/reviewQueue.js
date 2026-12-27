// Pure helpers for the Learn "Review" feature — resurface what the learner got
// wrong so they can re-practice it. No side effects, no deps.

const idOf = (l) => l.id || l.slug || l.title;
const toSet = (ids) => (ids instanceof Set ? ids : new Set(Array.isArray(ids) ? ids : []));

/** Lessons whose id is in the review set (Set or array), in lessons[] order. */
export function getMissedLessons(lessons, reviewIds) {
  const set = toSet(reviewIds);
  return (Array.isArray(lessons) ? lessons : []).filter((l) => l && set.has(idOf(l)));
}

/**
 * Quiz questions the learner answered wrong, resolved to full question objects.
 * quizResults: { [track]: { perQuestion:[{id, correct}], ... } }.
 * → [{ track, question:{id,q,options,answer,explain} }] (empty on missing/odd data).
 */
export function getMissedQuestions(quizzes, quizResults) {
  const out = [];
  if (!Array.isArray(quizzes) || !quizResults || typeof quizResults !== 'object') return out;
  const quizByTrack = new Map(quizzes.map((qz) => [qz.track, qz]));
  for (const [track, res] of Object.entries(quizResults)) {
    const quiz = quizByTrack.get(track);
    const perQ = res && Array.isArray(res.perQuestion) ? res.perQuestion : null;
    if (!quiz || !perQ) continue;
    const byId = new Map((quiz.questions || []).map((q) => [q.id, q]));
    for (const pq of perQ) {
      if (pq && pq.correct === false) {
        const question = byId.get(pq.id);
        if (question) out.push({ track, question });
      }
    }
  }
  return out;
}
