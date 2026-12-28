import { useMemo, useRef, useState } from 'react';
import { Award, Trophy, Lock, CheckCircle2, Printer, Download, Upload } from 'lucide-react';
import styles from './AchievementsPanel.module.css';

// Difficulty tracks, in display order. Mirrors LearnPanel's TRACK_ORDER.
const TRACKS = ['Beginner', 'Intermediate', 'Advanced', 'Hands-on'];
const trackOf = (l) => (TRACKS.includes(l.track) ? l.track : 'Beginner');
const lessonId = (l) => l.id || l.slug || l.title;

// Tier badges by total lessons complete. `need: null` means "all lessons".
const TIERS = [
  { id: 'novice', label: 'SQL Novice', need: 5 },
  { id: 'adept', label: 'SQL Adept', need: 20 },
  { id: 'master', label: 'SQL Master', need: null },
];

// Accept a Set, an array of ids, or an object (either {id: true} or {i: id}).
function normalizeProgress(progress) {
  if (!progress) return new Set();
  if (progress instanceof Set) return new Set(progress);
  if (Array.isArray(progress)) return new Set(progress.filter(Boolean));
  if (typeof progress === 'object') {
    const ids = new Set();
    for (const [k, v] of Object.entries(progress)) {
      if (typeof v === 'string') ids.add(v); // {index: id}
      else if (v) ids.add(k);                // {id: true}
    }
    return ids;
  }
  return new Set();
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Self-contained printable HTML. Only `total` (number) and the date are dynamic;
// both are escaped so a stray value can never inject markup.
function certificateHtml(total, dateStr) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>SQL Mastery Certificate</title>
<style>
  html,body{margin:0;height:100%;font-family:Georgia,'Times New Roman',serif;color:#1e293b;background:#fff}
  .cert{box-sizing:border-box;height:100%;min-height:600px;margin:0 auto;max-width:900px;
        padding:64px;text-align:center;border:3px double #6f7519}
  .eyebrow{text-transform:uppercase;letter-spacing:.32em;font-size:13px;color:#6f7519;margin-bottom:28px}
  h1{font-size:52px;margin:0 0 8px;letter-spacing:.04em}
  .rule{width:120px;height:2px;background:#6f7519;margin:20px auto 28px}
  p{font-size:17px;line-height:1.7;max-width:560px;margin:0 auto 36px;color:#334155}
  .date{font-size:15px;color:#334155;margin-bottom:6px}
  .mark{margin-top:40px;text-transform:uppercase;letter-spacing:.18em;font-size:11px;color:#64748b}
  @media print{@page{margin:0}}
</style></head><body>
<div class="cert">
  <div class="eyebrow">Certificate of Completion</div>
  <h1>SQL Mastery</h1>
  <div class="rule"></div>
  <p>This certifies the successful completion of the complete SQL curriculum &mdash;
     all ${esc(total)} lessons finished and every track quiz passed.</p>
  <div class="date">Awarded ${esc(dateStr)}</div>
  <div class="mark">Blackbox Factories &middot; Learn SQL</div>
</div>
</body></html>`;
}

function printCertificate(total) {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  iframe.srcdoc = certificateHtml(total, new Date().toLocaleDateString());
  iframe.onload = () => {
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } finally {
      setTimeout(() => iframe.remove(), 1000);
    }
  };
  document.body.appendChild(iframe);
}

export default function AchievementsPanel({ lessons = [], progress, quizResults = {}, onExport, onImportText }) {
  const [certOpen, setCertOpen] = useState(false);
  const fileRef = useRef(null);

  const pickFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-importing the same file
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => onImportText?.(String(reader.result || ''));
    reader.readAsText(file);
  };

  const done = useMemo(() => normalizeProgress(progress), [progress]);
  const total = lessons.length;

  // Per-track lesson lists (only tracks that actually have lessons).
  const trackGroups = useMemo(() => {
    const map = new Map();
    for (const l of lessons) {
      const t = trackOf(l);
      if (!map.has(t)) map.set(t, []);
      map.get(t).push(l);
    }
    return TRACKS.filter((t) => map.has(t)).map((t) => ({ track: t, items: map.get(t) }));
  }, [lessons]);

  const completed = useMemo(
    () => lessons.filter((l) => done.has(lessonId(l))).length,
    [lessons, done],
  );

  // Track-master badges: all lessons done + quiz passed (quiz pending if no result yet).
  const trackBadges = useMemo(() =>
    trackGroups.map(({ track, items }) => {
      const doneInTrack = items.filter((l) => done.has(lessonId(l))).length;
      const allDone = doneInTrack === items.length;
      const quiz = quizResults[track];
      const hasQuiz = quiz != null;
      const quizPassed = !!quiz?.passed;
      const earned = allDone && (hasQuiz ? quizPassed : true);
      const quizPending = earned && !hasQuiz;
      let criterion;
      if (!allDone) criterion = `Complete all ${items.length} ${track} lessons (${doneInTrack}/${items.length})`;
      else if (hasQuiz && !quizPassed) criterion = `Pass the ${track} quiz`;
      else criterion = null;
      return {
        id: `track-${track}`,
        name: `${track} Master`,
        earned,
        quizPending,
        criterion,
        doneInTrack,
        count: items.length,
      };
    }),
    [trackGroups, done, quizResults],
  );

  const tierBadges = useMemo(() =>
    TIERS.map((t) => {
      const need = t.need == null ? total : t.need;
      const earned = total > 0 && completed >= need;
      return {
        id: `tier-${t.id}`,
        name: t.label,
        earned,
        criterion: earned ? null : `Complete ${need} lessons (${completed}/${need})`,
      };
    }),
    [completed, total],
  );

  // Certificate: every lesson done AND every track quiz actually passed.
  const allLessonsDone = total > 0 && completed === total;
  const allQuizzesPassed =
    trackGroups.length > 0 && trackGroups.every(({ track }) => quizResults[track]?.passed);
  const certReady = allLessonsDone && allQuizzesPassed;

  return (
    <div className={styles.wrap}>
      <div className={styles.inner}>
        {/* ── Progress summary ── */}
        <section className={styles.summary}>
          <div className={styles.summaryHead}>
            <div className={styles.summaryCount}>
              <strong>{completed}</strong> / {total} lessons complete
            </div>
            <div className={styles.headActions}>
              {onExport && (
                <button className="btn" onClick={onExport} title="Download your progress as a file">
                  <Download size={14} /> Export
                </button>
              )}
              {onImportText && (
                <button className="btn" onClick={() => fileRef.current?.click()} title="Load progress from a file">
                  <Upload size={14} /> Import
                </button>
              )}
              <button
                className="btn btn-primary"
                onClick={() => setCertOpen(true)}
                disabled={!certReady}
                title={certReady
                  ? 'View your Certificate of Completion'
                  : 'Finish every lesson and pass every quiz to unlock'}
              >
                <Printer size={14} /> Certificate
              </button>
            </div>
          </div>
          {onImportText && (
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              onChange={pickFile}
              style={{ display: 'none' }}
            />
          )}

          <div className={styles.bar}>
            <div
              className={styles.barFill}
              style={{ width: total ? `${(completed / total) * 100}%` : '0%' }}
            />
          </div>

          <div className={styles.trackCounts}>
            {trackGroups.map(({ track, items }) => {
              const n = items.filter((l) => done.has(lessonId(l))).length;
              return (
                <div key={track} className={styles.trackCount}>
                  <span className={styles.trackCountName}>{track}</span>
                  <span className={styles.trackCountNum}>{n}/{items.length}</span>
                </div>
              );
            })}
          </div>
        </section>

        {/* ── Track-master badges ── */}
        <h2 className={styles.sectionTitle}>Track mastery</h2>
        <div className={styles.grid}>
          {trackBadges.map((b) => (
            <Badge key={b.id} icon={Award} {...b} />
          ))}
        </div>

        {/* ── Tier badges ── */}
        <h2 className={styles.sectionTitle}>Milestones</h2>
        <div className={styles.grid}>
          {tierBadges.map((b) => (
            <Badge key={b.id} icon={Trophy} {...b} />
          ))}
        </div>
      </div>

      {certOpen && (
        <div
          className={styles.overlay}
          role="dialog"
          aria-modal="true"
          aria-label="Certificate of Completion"
          onClick={() => setCertOpen(false)}
        >
          <div className={styles.certCard} onClick={(e) => e.stopPropagation()}>
            <div className={styles.certEyebrow}>Certificate of Completion</div>
            <div className={styles.certTitle}>SQL Mastery</div>
            <div className={styles.certRule} />
            <p className={styles.certBody}>
              This certifies the successful completion of the complete SQL curriculum
              — all {total} lessons finished and every track quiz passed.
            </p>
            <div className={styles.certDate}>Awarded {new Date().toLocaleDateString()}</div>
            <div className={styles.certMark}>Blackbox Factories · Learn SQL</div>

            <div className={styles.certActions}>
              <button className="btn" onClick={() => setCertOpen(false)}>Close</button>
              <button className="btn btn-primary" onClick={() => printCertificate(total)}>
                <Printer size={14} /> Print
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Badge({ icon, name, earned, quizPending, criterion }) {
  const Icon = icon; // uppercase so the JSX-only ref isn't flagged unused
  return (
    <div className={`${styles.badge} ${earned ? styles.badgeEarned : styles.badgeLocked}`}>
      <div className={styles.badgeIcon}>
        {earned ? <Icon size={22} /> : <Lock size={18} />}
      </div>
      <div className={styles.badgeText}>
        <div className={styles.badgeName}>{name}</div>
        {earned ? (
          <div className={styles.badgeStatus}>
            <CheckCircle2 size={12} />
            {quizPending ? 'Earned · quiz pending' : 'Earned'}
          </div>
        ) : (
          <div className={styles.badgeCriterion}>{criterion}</div>
        )}
      </div>
    </div>
  );
}
