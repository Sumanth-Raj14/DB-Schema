// Pure scorer for multiple-choice quizzes. Dependency-free (mirrors checkResult.js).
//
// quiz    = { track, title, questions:[{ id, q, options, answer, explain }] }
//           `answer` is the correct option's index, or its literal value.
// answers = { [questionId]: selectedOptionIndex }.  A missing answer scores wrong.
//
// Returns { correct, total, percent, passed, threshold,
//           results:[{ id, chosen, correct, isCorrect }] }
//   chosen/correct are option indices (chosen is null when unanswered;
//   correct is -1 when `answer` doesn't match any option — surfaces bad data
//   rather than silently marking everything wrong).

const PASS_PCT = 70;

function correctIndex(q) {
  if (typeof q.answer === 'number') return q.answer;
  return (q.options || []).indexOf(q.answer);
}

export function scoreQuiz(quiz, answers = {}) {
  const questions = quiz?.questions || [];
  const results = questions.map((q) => {
    const correct = correctIndex(q);
    const chosen = answers[q.id];
    const has = chosen !== null && chosen !== undefined;
    return { id: q.id, chosen: has ? chosen : null, correct, isCorrect: has && chosen === correct };
  });
  const total = questions.length;
  const correct = results.filter((r) => r.isCorrect).length;
  const percent = total ? Math.round((correct / total) * 100) : 0;
  const threshold = Number.isFinite(quiz?.pass) ? quiz.pass : PASS_PCT;
  return { correct, total, percent, passed: percent >= threshold, threshold, results };
}

export default scoreQuiz;
