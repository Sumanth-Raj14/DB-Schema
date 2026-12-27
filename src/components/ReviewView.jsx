import { useState, useMemo } from 'react';
import { RotateCcw, GraduationCap, HelpCircle, Check, X, CheckCircle2 } from 'lucide-react';
import styles from './ReviewView.module.css';

/**
 * ReviewView — resurfaces what the learner got wrong so they can re-practice.
 * Props:
 *   missedLessons   {[{id,title,track}]}
 *   missedQuestions {[{track, question:{id,q,options,answer,explain}}]}
 *   onPractice(id)  navigate to a lesson to redo it.
 * Self-test only: re-answering questions here is not persisted.
 */
export default function ReviewView({ missedLessons = [], missedQuestions = [], onPractice }) {
  // answers keyed by a stable per-question key so radio groups never collide.
  const keyFor = (m, i) => `${m.track}:${m.question.id}:${i}`;
  const [answers, setAnswers] = useState({});
  const [checked, setChecked] = useState(false);

  const score = useMemo(() => {
    if (!checked) return null;
    let correct = 0;
    missedQuestions.forEach((m, i) => { if (answers[keyFor(m, i)] === m.question.answer) correct += 1; });
    return { correct, total: missedQuestions.length };
  }, [checked, answers, missedQuestions]);

  const nothingToReview = missedLessons.length === 0 && missedQuestions.length === 0;

  const reset = () => { setAnswers({}); setChecked(false); };

  if (nothingToReview) {
    return (
      <div className={styles.wrap}>
        <div className={styles.empty}>
          <CheckCircle2 size={26} />
          <div className={styles.emptyTitle}>Nothing to review — you&rsquo;re all caught up!</div>
          <div className={styles.emptySub}>Lessons you miss and quiz questions you get wrong will show up here to practice.</div>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.header}>
        <RotateCcw size={16} className={styles.headIcon} />
        <h1 className={styles.title}>Review</h1>
        <span className={styles.counts}>
          {missedLessons.length} lesson{missedLessons.length === 1 ? '' : 's'} · {missedQuestions.length} question{missedQuestions.length === 1 ? '' : 's'} to review
        </span>
      </div>

      {missedLessons.length > 0 && (
        <section className={styles.section}>
          <div className={styles.sectionLabel}><GraduationCap size={13} /> Lessons to revisit</div>
          {missedLessons.map((l) => (
            <div key={l.id} className={styles.lessonRow}>
              <span className={styles.trackChip}>{l.track || 'Beginner'}</span>
              <span className={styles.lessonTitle}>{l.title}</span>
              <button className="btn btn-primary" onClick={() => onPractice?.(l.id)}>Practice</button>
            </div>
          ))}
        </section>
      )}

      {missedQuestions.length > 0 && (
        <section className={styles.section}>
          <div className={styles.sectionLabel}><HelpCircle size={13} /> Questions you missed</div>
          {missedQuestions.map((m, i) => {
            const chosen = answers[keyFor(m, i)];
            return (
              <div key={`${m.track}:${m.question.id}`} className={styles.qCard}>
                <div className={styles.qText}>
                  <span className={styles.qTrack}>{m.track}</span> {m.question.q}
                </div>
                <div className={styles.options}>
                  {m.question.options.map((opt, oi) => {
                    const isChosen = chosen === oi;
                    const isAnswer = m.question.answer === oi;
                    const cls = [
                      styles.option,
                      checked && isAnswer ? styles.optionCorrect : '',
                      checked && isChosen && !isAnswer ? styles.optionWrong : '',
                    ].filter(Boolean).join(' ');
                    return (
                      <label key={oi} className={cls}>
                        <input
                          type="radio"
                          name={`${m.track}:${m.question.id}`}
                          checked={isChosen || false}
                          disabled={checked}
                          onChange={() => setAnswers((a) => ({ ...a, [keyFor(m, i)]: oi }))}
                        />
                        <span>{opt}</span>
                        {checked && isAnswer && <Check size={13} className={styles.markOk} />}
                        {checked && isChosen && !isAnswer && <X size={13} className={styles.markBad} />}
                      </label>
                    );
                  })}
                </div>
                {checked && m.question.explain && (
                  <div className={styles.explain}>{m.question.explain}</div>
                )}
              </div>
            );
          })}

          <div className={styles.actions}>
            {!checked ? (
              <button className="btn btn-primary" onClick={() => setChecked(true)}>Check answers</button>
            ) : (
              <>
                <span className={`${styles.result} ${score.correct === score.total ? styles.resultPass : ''}`}>
                  {score.correct} / {score.total} correct
                </span>
                <button className="btn" onClick={reset}><RotateCcw size={14} /> Try again</button>
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
