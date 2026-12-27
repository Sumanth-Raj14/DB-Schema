import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  GraduationCap, ListChecks, BookOpen, FileText, CheckCircle2, XCircle,
  Play, Loader, Lightbulb, Eye, ChevronRight, ChevronDown, AlertTriangle, Table, Sparkles, ShieldCheck, Trophy, Blocks, RotateCcw, Database, Compass,
} from 'lucide-react';
import { api } from '../utils/api';
import AiExplainModal from './AiExplainModal';
import QuizView from './QuizView';
import AchievementsPanel from './AchievementsPanel';
import WalkthroughView from './WalkthroughView';
import ReviewView from './ReviewView';
import PracticeView from './PracticeView';
import UserGuide from './UserGuide';
import { conceptVisuals } from './conceptVisuals';
import { quizzes } from '../learn/quizzes';
import styles from './LearnPanel.module.css';

// Namespace imports: the learn modules + cheat sheet are authored alongside this
// panel, so accept either a named or a default export for each.
import { lessons as coreLessons } from '../learn/lessons';
import { foundationLessons } from '../learn/lessonsFoundations';
import { advancedLessons } from '../learn/lessonsAdvanced';
import { concepts as coreConcepts } from '../learn/concepts';
import { deepConcepts } from '../learn/conceptsDeep';
import { compareResults } from '../learn/checkResult';
import { walkthroughs } from '../learn/walkthroughs';
import { getMissedLessons, getMissedQuestions } from '../learn/reviewQueue';
import { buildExport, parseImport, mergeProgress } from '../learn/progressIO';
import SqlCheatSheet from './SqlCheatSheet';

// The full curriculum: the original course plus the zero-to-pro tracks. Order
// here is only the source order; TRACK_ORDER below decides what the learner sees.
const lessons = [...coreLessons, ...foundationLessons, ...advancedLessons];
// The original explainers plus the deep ones (summary, worked examples, the
// misconception people arrive with, and what other tools call the same thing).
const concepts = [...coreConcepts, ...deepConcepts];

const LS_KEY = 'bbf_learn_progress';
const QUIZ_LS_KEY = 'bbf_quiz_results';
const REVIEW_LS_KEY = 'bbf_learn_review'; // lesson ids the learner has gotten wrong

// Difficulty tracks, rendered in this order. Anything missing/unknown → Beginner.
// 'Hands-on' holds the writable sandbox lessons (lesson.sandbox === true).
// Teaching order, absolute beginner first. Foundations comes before the original
// Beginner track because it assumes literally no prior knowledge.
const TRACK_ORDER = [
  'Foundations', 'Beginner', 'Querying', 'Intermediate',
  'Aggregation', 'Relationships', 'Advanced', 'Design', 'Operations', 'Hands-on',
];
const trackOf = (l) => (TRACK_ORDER.includes(l.track) ? l.track : 'Beginner');
// A write lesson is graded by effect wherever it sits, so the track is free to be
// topical ('Design', 'Operations') rather than lumping every write into Hands-on.

// Cap the expected-vs-your diff tables so a big result set can't flood the pane.
const MAX_DIFF_ROWS = 50;

/* ── field readers (tolerate small naming differences in the data files) ── */
const lessonId = (l) => l.id || l.slug || l.title;
const conceptId = (c) => c.id || c.slug || c.title;
const walkId = (w) => w.id || w.slug || w.title;
const titleOf = (o) => o.title || o.name || o.id;
const explanationOf = (l) => l.concept || l.explanation || l.description || '';
const taskOf = (l) => l.task || l.prompt || l.question || '';
const hintsOf = (l) => l.hints || (l.hint ? [l.hint] : []);

function loadProgress() {
  try { return new Set(JSON.parse(localStorage.getItem(LS_KEY) || '[]')); }
  catch { return new Set(); }
}
function saveProgress(set) {
  try { localStorage.setItem(LS_KEY, JSON.stringify([...set])); } catch { /* ignore */ }
}

// Quiz results keyed by track: { [track]: { percent, passed, ... } }.
function loadQuizResults() {
  try { return JSON.parse(localStorage.getItem(QUIZ_LS_KEY) || '{}') || {}; }
  catch { return {}; }
}

// Review set: lesson ids the learner has answered incorrectly (cleared on a later pass).
function loadReview() {
  try { return new Set(JSON.parse(localStorage.getItem(REVIEW_LS_KEY) || '[]')); }
  catch { return new Set(); }
}
function saveReview(set) {
  try { localStorage.setItem(REVIEW_LS_KEY, JSON.stringify([...set])); } catch { /* ignore */ }
}

function fieldNames(res) {
  if (Array.isArray(res?.fields) && res.fields.length) {
    return res.fields.map((f) => (typeof f === 'string' ? f : f?.name || String(f)));
  }
  if (Array.isArray(res?.rows) && res.rows.length) return Object.keys(res.rows[0]);
  return [];
}

function cellText(v) {
  if (v == null) return null;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function paragraphs(text) {
  return String(text || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
}

// Grading shape is flexible: a bare boolean or { ok|pass|correct|match, reason }.
function readGrade(g) {
  if (g === true || g === false) return { ok: g, reason: '' };
  const ok = !!(g && (g.ok ?? g.pass ?? g.correct ?? g.match ?? g.equal));
  const reason = (g && (g.reason || g.message || g.detail)) || '';
  return { ok, reason };
}

/* Shared read-only result table (values rendered as React children → XSS-safe).
   `cap` optionally limits rendered rows; `emptyText` shows when there are none. */
function ResultGrid({ fields, rows, cap, emptyText }) {
  if (!rows.length) return <div className={styles.emptyState}>{emptyText}</div>;
  const shown = cap ? rows.slice(0, cap) : rows;
  return (
    <div className={styles.resultScroll}>
      <table className={styles.resultTable}>
        <thead>
          <tr>
            <th className={styles.rowNumHead}>#</th>
            {fields.map((f) => <th key={f}>{f}</th>)}
          </tr>
        </thead>
        <tbody>
          {shown.map((row, i) => (
            <tr key={i}>
              <td className={styles.rowNum}>{i + 1}</td>
              {fields.map((f) => {
                const txt = cellText(row[f]);
                return (
                  <td key={f} title={txt == null ? 'NULL' : txt}>
                    {txt == null ? <span className={styles.nullCell}>NULL</span> : txt}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ─────────────────────────── component ─────────────────────────── */

export default function LearnPanel({ toast }) {
  const [sel, setSel] = useState(() =>
    lessons[0] ? { kind: 'lesson', id: lessonId(lessons[0]) } : { kind: 'cheat', id: 'cheat' });
  const [done, setDone] = useState(loadProgress);
  const [quizResults, setQuizResults] = useState(loadQuizResults);
  const [review, setReview] = useState(loadReview);

  const [sqlText, setSqlText] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);     // { rows, fields } — user's rows
  const [expected, setExpected] = useState(null); // { rows, fields } — solution's rows (for the diff)
  const [error, setError] = useState(null);
  const [grade, setGrade] = useState(null);        // { ok, reason }
  const [hintIdx, setHintIdx] = useState(-1);
  const [showSolution, setShowSolution] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => new Set()); // track names collapsed in the rail

  const lesson = sel.kind === 'lesson' ? lessons.find((l) => lessonId(l) === sel.id) : null;
  const concept = sel.kind === 'concept' ? concepts.find((c) => conceptId(c) === sel.id) : null;

  const nextLesson = useMemo(() => {
    if (!lesson) return null;
    const idx = lessons.findIndex((l) => lessonId(l) === sel.id);
    return idx >= 0 && idx + 1 < lessons.length ? lessons[idx + 1] : null;
  }, [lesson, sel.id]);

  const completed = useMemo(() => lessons.filter((l) => done.has(lessonId(l))).length, [done]);

  // Lessons grouped by difficulty track, in TRACK_ORDER, source order preserved within each.
  const trackGroups = useMemo(() => {
    const map = new Map(TRACK_ORDER.map((t) => [t, []]));
    for (const l of lessons) map.get(trackOf(l)).push(l);
    return TRACK_ORDER.filter((t) => map.get(t).length).map((t) => ({ track: t, items: map.get(t) }));
  }, []);

  // Quiz per track (only tracks that actually have a quiz get a rail entry).
  const quizByTrack = useMemo(() => {
    const m = new Map();
    for (const qz of quizzes) m.set(qz.track, qz);
    return m;
  }, []);
  const activeQuiz = sel.kind === 'quiz' ? (quizByTrack.get(sel.id) || null) : null;

  const saveQuizResult = useCallback((track, result) => {
    setQuizResults((prev) => {
      const next = { ...prev, [track]: result };
      try { localStorage.setItem(QUIZ_LS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const toggleTrack = useCallback((t) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t); else next.add(t);
      return next;
    });
  }, []);

  // Incorrect + we have the user's rows → show the expected-vs-your diff instead of the plain result.
  const showDiff = !!(grade && !grade.ok && result);

  // Fresh editor + output whenever the selected lesson changes.
  useEffect(() => {
    setSqlText(lesson?.starterSql || '');
    setResult(null);
    setExpected(null);
    setError(null);
    setGrade(null);
    setHintIdx(-1);
    setShowSolution(false);
    setAiOpen(false);
  }, [sel.kind, sel.id, lesson]);

  const markComplete = useCallback((id) => {
    setDone((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      saveProgress(next);
      return next;
    });
  }, []);

  // Track wrong answers for the Review queue: add on an incorrect run, clear on a pass.
  const addReview = useCallback((id) => {
    setReview((prev) => { if (prev.has(id)) return prev; const next = new Set(prev); next.add(id); saveReview(next); return next; });
  }, []);
  const clearReview = useCallback((id) => {
    setReview((prev) => { if (!prev.has(id)) return prev; const next = new Set(prev); next.delete(id); saveReview(next); return next; });
  }, []);

  // Export the learner's progress as a downloadable JSON file.
  const exportProgress = useCallback(() => {
    const data = buildExport({ progress: done, quizResults, review }, new Date().toISOString());
    try {
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sql-learn-progress.json';
      a.click();
      URL.revokeObjectURL(url);
      toast?.('Progress exported', 'success');
    } catch {
      toast?.('Could not export progress', 'error');
    }
  }, [done, quizResults, review, toast]);

  // Import a progress file and merge it in (never loses existing progress).
  const importProgressText = useCallback((text) => {
    let incoming;
    try {
      incoming = parseImport(JSON.parse(text));
    } catch {
      toast?.('Not a valid progress file', 'error');
      return;
    }
    const merged = mergeProgress({ progress: done, quizResults, review }, incoming);
    setDone(merged.progress); saveProgress(merged.progress);
    setReview(merged.review); saveReview(merged.review);
    setQuizResults(merged.quizResults);
    try { localStorage.setItem(QUIZ_LS_KEY, JSON.stringify(merged.quizResults)); } catch { /* ignore */ }
    toast?.(`Progress imported — ${merged.progress.size} lessons complete`, 'success');
  }, [done, quizResults, review, toast]);

  const missedLessons = useMemo(() => getMissedLessons(lessons, review), [review]);
  const missedQuestions = useMemo(() => getMissedQuestions(quizzes, quizResults), [quizResults]);
  const reviewCount = missedLessons.length + missedQuestions.length;

  const runLesson = useCallback(async () => {
    if (!lesson) return;
    const q = sqlText.trim();
    if (!q) { toast?.('Write a query first', 'error'); return; }

    setRunning(true);
    setError(null);
    setGrade(null);
    setResult(null);
    setExpected(null);
    try {
      // Hands-on lessons: grade by *effect*. sandboxGrade runs the user's write
      // and the reference write on separate private throwaway copies, then reads
      // each back with verifySql — the diff below compares those two states.
      if (lesson.sandbox) {
        const res = await api.sandboxGrade({
          userSql: q,
          solutionSql: lesson.solutionSql,
          verifySql: lesson.verifySql,
          orderMatters: !!lesson.orderMatters,
        });

        if (res.error) {
          setError(res.error);
          toast?.('Query error', 'error');
          return;
        }

        const userRows = res.userRows || [];
        const expectedRows = res.expectedRows || [];
        setResult({ rows: userRows, fields: fieldNames({ fields: res.userFields, rows: userRows }) });
        setExpected({ rows: expectedRows, fields: fieldNames({ fields: res.expectedFields, rows: expectedRows }) });

        if (res.correct) {
          setGrade({ ok: true });
          markComplete(lessonId(lesson));
          clearReview(lessonId(lesson));
          toast?.('Correct — lesson complete!', 'success');
        } else {
          setGrade({ ok: false, reason: res.reason || 'The resulting data differs from the expected output.' });
          addReview(lessonId(lesson));
        }
        return;
      }

      const [userRes, solRes] = await Promise.all([
        api.learnQuery(q),
        api.learnQuery(lesson.solutionSql),
      ]);

      if (!userRes.success) {
        setError(userRes.error || 'Your query returned an error.');
        toast?.('Query error', 'error');
        return;
      }

      const userRows = userRes.rows || [];
      setResult({ rows: userRows, fields: fieldNames(userRes) });

      if (!solRes.success) {
        setError('Could not grade this lesson — the reference solution failed to run.');
        return;
      }

      // Keep the expected rows so an incorrect run can show them side-by-side
      // (the solution SQL itself stays hidden behind "Show solution").
      setExpected({ rows: solRes.rows || [], fields: fieldNames(solRes) });

      const { ok, reason } = readGrade(
        compareResults(userRows, solRes.rows || [], { orderMatters: !!lesson.orderMatters }));

      if (ok) {
        setGrade({ ok: true });
        markComplete(lessonId(lesson));
        clearReview(lessonId(lesson));
        toast?.('Correct — lesson complete!', 'success');
      } else {
        setGrade({ ok: false, reason: reason || 'Your results differ from the expected output.' });
        addReview(lessonId(lesson));
      }
    } catch (err) {
      setError(err.message);
      toast?.(`Error: ${err.message}`, 'error');
    } finally {
      setRunning(false);
    }
  }, [lesson, sqlText, toast, markComplete, addReview, clearReview]);

  const onKeyDown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); runLesson(); }
  };

  const hints = lesson ? hintsOf(lesson) : [];
  const isSandbox = !!lesson?.sandbox; // writable Hands-on lesson → grade by effect

  /* ─────────────────────────── render ─────────────────────────── */
  return (
    <div className={styles.wrap}>
      {/* ── Left rail ── */}
      <div className={styles.rail}>
        <div className={styles.railHeader}>
          <GraduationCap size={14} /> Learn SQL
        </div>

        <div className={styles.progress}>
          <div className={styles.progressText}>{completed}/{lessons.length} complete</div>
          <div className={styles.progressTrack}>
            <div
              className={styles.progressFill}
              style={{ width: lessons.length ? `${(completed / lessons.length) * 100}%` : '0%' }}
            />
          </div>
        </div>

        <div className={styles.railScroll}>
          {lessons.length > 0 && (
            <>
              <div className={styles.sectionLabel}><ListChecks size={12} /> Lessons</div>
              {trackGroups.map(({ track, items }) => {
                const open = !collapsed.has(track);
                const doneInTrack = items.filter((l) => done.has(lessonId(l))).length;
                return (
                  <div key={track}>
                    <button
                      className={styles.trackHeader}
                      onClick={() => toggleTrack(track)}
                      aria-expanded={open}
                    >
                      {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span className={styles.trackName}>{track}</span>
                      <span className={styles.trackCount}>{doneInTrack}/{items.length}</span>
                    </button>
                    {open && (
                      <>
                        {items.map((l) => {
                          const id = lessonId(l);
                          const active = sel.kind === 'lesson' && sel.id === id;
                          const isDone = done.has(id);
                          return (
                            <button
                              key={id}
                              className={`${styles.railItem} ${active ? styles.railItemActive : ''}`}
                              onClick={() => setSel({ kind: 'lesson', id })}
                            >
                              {isDone
                                ? <CheckCircle2 size={14} className={styles.tickDone} />
                                : <span className={styles.tickEmpty} />}
                              <span className={styles.railItemText}>{titleOf(l)}</span>
                            </button>
                          );
                        })}
                        {quizByTrack.has(track) && (
                          <button
                            className={`${styles.railItem} ${sel.kind === 'quiz' && sel.id === track ? styles.railItemActive : ''}`}
                            onClick={() => setSel({ kind: 'quiz', id: track })}
                          >
                            {quizResults[track]?.passed
                              ? <CheckCircle2 size={14} className={styles.tickDone} />
                              : <span className={styles.tickEmpty} />}
                            <span className={styles.railItemText}>Quiz</span>
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </>
          )}

          {concepts.length > 0 && (
            <>
              <div className={styles.sectionLabel}><BookOpen size={12} /> Concepts</div>
              {concepts.map((c) => {
                const id = conceptId(c);
                const active = sel.kind === 'concept' && sel.id === id;
                return (
                  <button
                    key={id}
                    className={`${styles.railItem} ${active ? styles.railItemActive : ''}`}
                    onClick={() => setSel({ kind: 'concept', id })}
                  >
                    <span className={styles.tickEmpty} />
                    <span className={styles.railItemText}>{titleOf(c)}</span>
                  </button>
                );
              })}
            </>
          )}

          {walkthroughs.length > 0 && (
            <>
              <div className={styles.sectionLabel}><Blocks size={12} /> Guided builds</div>
              {walkthroughs.map((w) => {
                const id = walkId(w);
                const active = sel.kind === 'walkthrough' && sel.id === id;
                return (
                  <button
                    key={id}
                    className={`${styles.railItem} ${active ? styles.railItemActive : ''}`}
                    onClick={() => setSel({ kind: 'walkthrough', id })}
                  >
                    {done.has(id)
                      ? <CheckCircle2 size={14} className={styles.tickDone} />
                      : <span className={styles.tickEmpty} />}
                    <span className={styles.railItemText}>{titleOf(w)}</span>
                  </button>
                );
              })}
            </>
          )}

          <div className={styles.sectionLabel}><Database size={12} /> Your data</div>
          <button
            className={`${styles.railItem} ${sel.kind === 'practice' ? styles.railItemActive : ''}`}
            onClick={() => setSel({ kind: 'practice', id: 'practice' })}
          >
            <span className={styles.tickEmpty} />
            <span className={styles.railItemText}>Practice on your data</span>
          </button>

          <div className={styles.sectionLabel}><FileText size={12} /> Reference</div>
          <button
            className={`${styles.railItem} ${sel.kind === 'cheat' ? styles.railItemActive : ''}`}
            onClick={() => setSel({ kind: 'cheat', id: 'cheat' })}
          >
            <span className={styles.tickEmpty} />
            <span className={styles.railItemText}>Cheat sheet</span>
          </button>
          <button
            className={`${styles.railItem} ${sel.kind === 'guide' ? styles.railItemActive : ''}`}
            onClick={() => setSel({ kind: 'guide', id: 'guide' })}
          >
            <span className={styles.tickEmpty} />
            <span className={styles.railItemText}>User guide</span>
          </button>

          <div className={styles.sectionLabel}><Trophy size={12} /> Rewards</div>
          <button
            className={`${styles.railItem} ${sel.kind === 'review' ? styles.railItemActive : ''}`}
            onClick={() => setSel({ kind: 'review', id: 'review' })}
          >
            <RotateCcw size={14} className={reviewCount ? styles.tickDone : ''} />
            <span className={styles.railItemText}>Review{reviewCount ? ` (${reviewCount})` : ''}</span>
          </button>
          <button
            className={`${styles.railItem} ${sel.kind === 'achievements' ? styles.railItemActive : ''}`}
            onClick={() => setSel({ kind: 'achievements', id: 'achievements' })}
          >
            <span className={styles.tickEmpty} />
            <span className={styles.railItemText}>Achievements</span>
          </button>
        </div>
      </div>

      {/* ── Main pane ── */}
      <div className={styles.main}>
        {sel.kind === 'cheat' && (
          <div className={styles.mainInner}><SqlCheatSheet /></div>
        )}

        {sel.kind === 'guide' && (
          <div className={styles.mainInner}><UserGuide /></div>
        )}

        {sel.kind === 'quiz' && activeQuiz && (
          <QuizView
            quiz={activeQuiz}
            savedResult={quizResults[sel.id]}
            onComplete={saveQuizResult}
          />
        )}
        {sel.kind === 'quiz' && !activeQuiz && (
          <div className={styles.mainInner}>
            <div className={styles.emptyState}>No quiz for this track yet.</div>
          </div>
        )}

        {sel.kind === 'achievements' && (
          <AchievementsPanel
            lessons={lessons}
            progress={done}
            quizResults={quizResults}
            onExport={exportProgress}
            onImportText={importProgressText}
          />
        )}

        {sel.kind === 'review' && (
          <ReviewView
            missedLessons={missedLessons}
            missedQuestions={missedQuestions}
            onPractice={(id) => setSel({ kind: 'lesson', id })}
          />
        )}

        {sel.kind === 'practice' && (
          <PracticeView toast={toast} />
        )}

        {sel.kind === 'walkthrough' && (() => {
          const wt = walkthroughs.find((w) => walkId(w) === sel.id);
          return wt
            ? <WalkthroughView walkthrough={wt} onComplete={(id) => { markComplete(id); toast?.('Walkthrough complete!', 'success'); }} />
            : <div className={styles.mainInner}><div className={styles.emptyState}>Walkthrough not found.</div></div>;
        })()}

        {sel.kind === 'concept' && concept && (
          <div className={styles.mainInner}>
            <h1 className={styles.title}>{titleOf(concept)}</h1>
            {(() => {
              const Visual = conceptVisuals[conceptId(concept)];
              return Visual ? (
                <section className={styles.conceptSection}>
                  <div className={styles.blockLabel}>Try it</div>
                  <Visual />
                </section>
              ) : null;
            })()}
            {concept.summary && (
              <p className={styles.conceptSummary}>{concept.summary}</p>
            )}
            {(concept.sections || []).map((s, i) => (
              <section key={i} className={styles.conceptSection}>
                {s.heading && <h2 className={styles.conceptHeading}>{s.heading}</h2>}
                {paragraphs(s.body).map((p, j) => <p key={j} className={styles.prose}>{p}</p>)}
                {/* A worked case where prose alone would not land. */}
                {s.example && <pre className={styles.conceptExample}>{s.example}</pre>}
              </section>
            ))}
            {concept.misconception && (
              <section className={styles.conceptSection}>
                <div className={styles.misconception}>
                  <AlertTriangle size={14} className={styles.misIcon} />
                  <span><strong>The common misunderstanding:</strong> {concept.misconception}</span>
                </div>
              </section>
            )}
            {concept.inTools && (
              <section className={styles.conceptSection}>
                <div className={styles.inTools}>
                  <Compass size={14} className={styles.misIcon} />
                  <span><strong>In other tools:</strong> {concept.inTools}</span>
                </div>
              </section>
            )}
          </div>
        )}

        {sel.kind === 'lesson' && lesson && (
          <div className={styles.mainInner}>
            <h1 className={styles.title}>{titleOf(lesson)}</h1>

            {explanationOf(lesson) && (
              <section className={styles.block}>
                <div className={styles.blockLabel}>Concept</div>
                {paragraphs(explanationOf(lesson)).map((p, i) => (
                  <p key={i} className={styles.prose}>{p}</p>
                ))}
              </section>
            )}

            {/* Why this matters, and how the same idea looks in other tools. The
                concept teaches the mechanics; these two say why to care. */}
            {(lesson.whyItMatters || lesson.alsoIn) && (
              <section className={styles.block}>
                {lesson.whyItMatters && (
                  <p className={styles.whyLine}>
                    <Lightbulb size={13} className={styles.whyIcon} />
                    <span><strong>Why this matters:</strong> {lesson.whyItMatters}</span>
                  </p>
                )}
                {lesson.alsoIn && (
                  <p className={styles.whyLine}>
                    <Compass size={13} className={styles.whyIcon} />
                    <span><strong>In other tools:</strong> {lesson.alsoIn}</span>
                  </p>
                )}
              </section>
            )}

            {taskOf(lesson) && (
              <section className={styles.taskBox}>
                <div className={styles.blockLabel}>Your task</div>
                {paragraphs(taskOf(lesson)).map((p, i) => (
                  <p key={i} className={styles.taskText}>{p}</p>
                ))}
              </section>
            )}

            {isSandbox && (
              <div className={styles.sandboxNote}>
                <ShieldCheck size={14} />
                <span>
                  <strong>Sandbox</strong> — your INSERT/UPDATE/CREATE run on a private
                  throwaway copy; real data is never touched.
                </span>
              </div>
            )}

            {/* SQL input */}
            <textarea
              className={styles.editor}
              value={sqlText}
              onChange={(e) => setSqlText(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Write your SQL here, then Run (Ctrl/⌘+Enter)…"
              spellCheck="false"
              autoCapitalize="off"
              autoCorrect="off"
            />

            <div className={styles.actions}>
              <button className="btn btn-primary" onClick={runLesson} disabled={running}>
                {running ? <Loader size={14} className={styles.spin} /> : <Play size={14} />}
                {running ? 'Running…' : 'Run'}
              </button>
              {hints.length > 0 && (
                <button
                  className="btn"
                  onClick={() => setHintIdx((i) => (i < 0 ? 0 : (i + 1) % hints.length))}
                >
                  <Lightbulb size={14} />
                  {hintIdx < 0 ? 'Show hint' : (hints.length > 1 ? 'Next hint' : 'Hint')}
                </button>
              )}
              <button className="btn" onClick={() => setShowSolution((s) => !s)}>
                <Eye size={14} /> {showSolution ? 'Hide solution' : 'Show solution'}
              </button>
              <button className="btn" onClick={() => setAiOpen(true)}>
                <Sparkles size={14} /> Explain (AI)
              </button>
            </div>

            {hintIdx >= 0 && hints[hintIdx] && (
              <div className={styles.hintBox}>
                <Lightbulb size={13} />
                <span>
                  {hints.length > 1 && <strong>Hint {hintIdx + 1}/{hints.length}: </strong>}
                  {hints[hintIdx]}
                </span>
              </div>
            )}

            {showSolution && (
              <div className={styles.solutionBox}>
                <div className={styles.blockLabel}>Solution</div>
                <pre className={styles.solutionSql}>{lesson.solutionSql}</pre>
              </div>
            )}

            {error && (
              <div className={styles.errorNotice}>
                <AlertTriangle size={14} />
                <span><strong>Database error:</strong> {error}</span>
              </div>
            )}

            {grade?.ok && (
              <div className={styles.gradeOk}>
                <CheckCircle2 size={15} />
                <span><strong>Correct!</strong> Your results match the expected output.</span>
                {nextLesson && (
                  <button
                    className="btn btn-primary"
                    style={{ marginLeft: 'auto' }}
                    onClick={() => setSel({ kind: 'lesson', id: lessonId(nextLesson) })}
                  >
                    Next lesson <ChevronRight size={14} />
                  </button>
                )}
              </div>
            )}

            {grade && !grade.ok && (
              <div className={styles.gradeBad}>
                <XCircle size={15} />
                <span>
                  <strong>Not quite.</strong> {grade.reason}
                  {' '}Compare your columns and rows against the task, then try again.
                </span>
              </div>
            )}

            {/* Correct (or ungraded) run: show the user's returned rows, as today. */}
            {result && !showDiff && (
              <section className={styles.resultBlock}>
                <div className={styles.blockLabel}>
                  <Table size={12} /> {isSandbox ? 'After your SQL' : 'Your result'} · {result.rows.length} row(s)
                </div>
                <ResultGrid
                  fields={result.fields}
                  rows={result.rows}
                  emptyText="Query ran successfully — no rows returned."
                />
              </section>
            )}

            {/* Incorrect run: expected rows vs. yours, side by side. Solution SQL stays hidden. */}
            {showDiff && (
              <section className={styles.resultBlock}>
                <div className={styles.blockLabel}>
                  <Table size={12} /> {isSandbox ? 'Data after your SQL vs. after the solution' : 'Expected vs. your result'}
                </div>
                <div className={styles.diffGrid}>
                  <div className={styles.diffCol}>
                    <div className={styles.diffColHead}>
                      <XCircle size={13} /> {isSandbox ? 'After your SQL' : 'Your result'} · {result.rows.length} row(s)
                    </div>
                    <ResultGrid
                      fields={result.fields}
                      rows={result.rows}
                      cap={MAX_DIFF_ROWS}
                      emptyText="No rows returned."
                    />
                    {result.rows.length > MAX_DIFF_ROWS && (
                      <div className={styles.diffNote}>
                        Showing first {MAX_DIFF_ROWS} of {result.rows.length} rows.
                      </div>
                    )}
                  </div>
                  <div className={`${styles.diffCol} ${styles.diffColExpected}`}>
                    <div className={styles.diffColHead}>
                      <CheckCircle2 size={13} /> {isSandbox ? 'Expected after solution' : 'Expected result'} · {expected ? expected.rows.length : 0} row(s)
                    </div>
                    {expected ? (
                      <ResultGrid
                        fields={expected.fields}
                        rows={expected.rows}
                        cap={MAX_DIFF_ROWS}
                        emptyText="No rows expected."
                      />
                    ) : (
                      <div className={styles.emptyState}>Expected output unavailable.</div>
                    )}
                    {expected && expected.rows.length > MAX_DIFF_ROWS && (
                      <div className={styles.diffNote}>
                        Showing first {MAX_DIFF_ROWS} of {expected.rows.length} rows.
                      </div>
                    )}
                  </div>
                </div>
              </section>
            )}

            {aiOpen && (
              <AiExplainModal
                sql={sqlText.trim()}
                engine="sqlite"
                onClose={() => setAiOpen(false)}
              />
            )}
          </div>
        )}

        {sel.kind === 'lesson' && !lesson && (
          <div className={styles.mainInner}>
            <div className={styles.emptyState}>
              <GraduationCap size={22} />
              <span>No lessons available yet.</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
