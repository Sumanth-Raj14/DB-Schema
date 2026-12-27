import { useState, useMemo, useCallback } from 'react';
import { Check, X, Award } from 'lucide-react';
import { scoreQuiz } from '../learn/quizScore';
import styles from './QuizView.module.css';

// Interactive multiple-choice quiz. All values render as React children → XSS-safe.
//   quiz        = { track, title, questions:[{ id, q, options, answer, explain }] }
//   savedResult = optional prior { percent, passed, ... } for a "last score" badge
//   onComplete(track, result) fires after scoring so the parent can persist it.
export default function QuizView({ quiz, savedResult, onComplete }) {
  const questions = useMemo(() => quiz?.questions || [], [quiz]); // stable ref for hook deps
  const [answers, setAnswers] = useState({});   // { [qId]: optionIndex }
  const [result, setResult] = useState(null);   // scoreQuiz(...) output, or null before submit

  const answeredCount = useMemo(
    () => questions.filter((q) => answers[q.id] !== undefined).length,
    [questions, answers],
  );
  const allAnswered = answeredCount === questions.length && questions.length > 0;

  // Per-question result lookup, only meaningful after submit.
  const byId = useMemo(() => {
    if (!result) return {};
    return Object.fromEntries(result.results.map((r) => [r.id, r]));
  }, [result]);

  const choose = useCallback((qId, idx) => {
    if (result) return; // locked after submit
    setAnswers((prev) => ({ ...prev, [qId]: idx }));
  }, [result]);

  const submit = useCallback(() => {
    const res = scoreQuiz(quiz, answers);
    setResult(res);
    onComplete?.(quiz.track, res);
  }, [quiz, answers, onComplete]);

  const retake = useCallback(() => {
    setAnswers({});
    setResult(null);
  }, []);

  if (!questions.length) {
    return (
      <div className={styles.wrap}>
        <div className={styles.inner}>
          <div className={styles.empty}>No questions in this quiz yet.</div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.inner}>
        <div className={styles.head}>
          {quiz.track && <div className={styles.track}>{quiz.track}</div>}
          <h1 className={styles.title}>{quiz.title}</h1>
          {savedResult && !result && (
            <div className={`${styles.savedBadge} ${savedResult.passed ? styles.pass : styles.fail}`}>
              <Award size={13} />
              Last score: {savedResult.percent}% · {savedResult.passed ? 'Passed' : 'Failed'}
            </div>
          )}
        </div>

        {/* Score summary (after submit) */}
        {result && (
          <div className={`${styles.scoreBar} ${result.passed ? styles.pass : styles.fail}`}>
            <Award size={18} />
            <span className={styles.scoreText}>
              {result.correct} / {result.total} · {result.percent}% · {result.passed ? 'Passed' : 'Failed'}
            </span>
            <button className="btn btn-primary" style={{ marginLeft: 'auto' }} onClick={retake}>
              Retake
            </button>
          </div>
        )}

        {questions.map((q, qi) => {
          const r = byId[q.id];
          return (
            <fieldset key={q.id} className={styles.q}>
              <legend className={styles.qText}>
                <span className={styles.qNum}>{qi + 1}.</span> {q.q}
              </legend>

              <div className={styles.options}>
                {q.options.map((opt, oi) => {
                  const selected = answers[q.id] === oi;
                  // Post-submit colouring: correct option → green; the wrong pick → red.
                  let stateClass = '';
                  let icon = null;
                  if (r) {
                    if (oi === r.correct) { stateClass = styles.optCorrect; icon = <Check size={15} />; }
                    else if (oi === r.chosen) { stateClass = styles.optWrong; icon = <X size={15} />; }
                  }
                  return (
                    <label key={oi} className={`${styles.opt} ${selected ? styles.optSelected : ''} ${stateClass}`}>
                      <input
                        type="radio"
                        className={styles.radio}
                        name={`q-${q.id}`}
                        checked={selected}
                        disabled={!!result}
                        onChange={() => choose(q.id, oi)}
                      />
                      <span className={styles.optText}>{opt}</span>
                      {icon && <span className={styles.optIcon}>{icon}</span>}
                    </label>
                  );
                })}
              </div>

              {/* Explanation revealed after submit */}
              {r && q.explain && (
                <div className={styles.explain}>
                  {!r.isCorrect && (
                    <strong className={r.chosen === null ? styles.dimStrong : styles.failStrong}>
                      {r.chosen === null ? 'Unanswered. ' : 'Incorrect. '}
                    </strong>
                  )}
                  {q.explain}
                </div>
              )}
            </fieldset>
          );
        })}

        {!result && (
          <div className={styles.actions}>
            <button className="btn btn-primary" onClick={submit} disabled={!allAnswered}>
              Submit
            </button>
            <span className={styles.progress}>{answeredCount} / {questions.length} answered</span>
          </div>
        )}
      </div>
    </div>
  );
}
