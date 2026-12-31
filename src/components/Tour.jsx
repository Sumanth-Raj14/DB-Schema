import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react';
import { X, ChevronLeft, ChevronRight, Check } from 'lucide-react';
import styles from './Tour.module.css';
import { dialog } from '../utils/dialog';

// Dependency-free guided product tour: dim scrim + spotlight cut-out around a
// target element, with an adjacent tooltip card. No target => centered card.
// Positioning is imperative (refs) so a scroll/resize reposition costs no
// React re-render — only step changes re-render the card's content.
const GAP = 12;     // space between card and spotlight
const PAD = 6;      // spotlight padding around the target rect
const MARGIN = 12;  // min gap from any viewport edge
const SCRIM = 'rgba(0, 0, 0, 0.55)';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));

export default function Tour({ steps, onFinish, onSkip }) {
  const list = Array.isArray(steps) ? steps : [];
  const [i, setI] = useState(0);
  const overlayRef = useRef(null);
  const spotRef = useRef(null);
  const cardRef = useRef(null);

  const step = list[i];
  const last = i >= list.length - 1;

  // Read the current target and lay out the spotlight + card imperatively.
  const position = useCallback(() => {
    const overlay = overlayRef.current, spot = spotRef.current, cardEl = cardRef.current;
    if (!overlay || !spot || !cardEl) return;
    const sel = steps?.[i]?.target;
    const el = sel ? document.querySelector(sel) : null;
    const vw = window.innerWidth, vh = window.innerHeight;

    // No target (or not in DOM): dim scrim + centered card, no spotlight.
    if (!el) {
      overlay.style.background = SCRIM;
      spot.style.display = 'none';
      cardEl.style.transform = 'translate(-50%, -50%)';
      cardEl.style.top = '50%';
      cardEl.style.left = '50%';
      return;
    }

    let r = el.getBoundingClientRect();
    if (r.top < 0 || r.left < 0 || r.bottom > vh || r.right > vw) {
      el.scrollIntoView({ block: 'center', inline: 'center' });
      r = el.getBoundingClientRect();
    }

    // Spotlight's huge box-shadow supplies the dimming, so the overlay is clear.
    overlay.style.background = 'transparent';
    spot.style.display = 'block';
    spot.style.top = `${r.top - PAD}px`;
    spot.style.left = `${r.left - PAD}px`;
    spot.style.width = `${r.width + PAD * 2}px`;
    spot.style.height = `${r.height + PAD * 2}px`;

    const cw = cardEl.offsetWidth, ch = cardEl.offsetHeight;
    let place = steps[i].placement || 'auto';
    if (place === 'auto') {
      // pick the side with the most free room around the target
      const room = { top: r.top, bottom: vh - r.bottom, left: r.left, right: vw - r.right };
      place = Object.keys(room).reduce((a, b) => (room[b] > room[a] ? b : a));
    }
    const cx = r.left + r.width / 2 - cw / 2;   // horizontally centered on target
    const cy = r.top + r.height / 2 - ch / 2;   // vertically centered on target
    let top, left;
    if (place === 'bottom') { top = r.bottom + GAP; left = cx; }
    else if (place === 'top') { top = r.top - GAP - ch; left = cx; }
    else if (place === 'right') { left = r.right + GAP; top = cy; }
    else { left = r.left - GAP - cw; top = cy; } // 'left'

    // clamp so the card is always fully on-screen
    cardEl.style.transform = 'none';
    cardEl.style.top = `${clamp(top, MARGIN, vh - ch - MARGIN)}px`;
    cardEl.style.left = `${clamp(left, MARGIN, vw - cw - MARGIN)}px`;
  }, [steps, i]);

  useLayoutEffect(() => { position(); }, [position]);

  // Keep the spotlight glued to the target through resize + any scroll.
  useEffect(() => {
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true); // capture: nested scrollers too
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [position]);

  const setCard = useCallback((node) => { cardRef.current = node; return dialog.ref(node); }, []);
  const next = useCallback(() => {
    if (i >= list.length - 1) onFinish?.(); else setI((v) => v + 1);
  }, [i, list.length, onFinish]);
  const back = useCallback(() => {
    // Back is disabled on the first step, which would drop focus out of the tour.
    if (i <= 1) cardRef.current?.focus();
    setI((v) => Math.max(0, v - 1));
  }, [i]);
  const skip = useCallback(() => onSkip?.(), [onSkip]);

  useEffect(() => {
    const onKey = (e) => {
      // Enter on a button presses it; acting here as well skipped a step on Next and undid Back.
      if (e.key === 'ArrowRight' || (e.key === 'Enter' && !e.target.closest?.('button'))) next();
      else if (e.key === 'ArrowLeft') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [next, back]);

  if (!list.length || !step) return null;

  const onBackdrop = (e) => { if (e.target === e.currentTarget) skip(); };

  return (
    <div ref={overlayRef} className={styles.overlay} onMouseDown={onBackdrop}>
      <div ref={spotRef} className={styles.spotlight} />
      <div
        {...dialog}
        ref={setCard}
        className={styles.card}
        aria-label={step.title}
      >
        <div className={styles.head}>
          <h3 className={styles.title}>{step.title}</h3>
          <button data-dialog-close className={styles.close} onClick={skip} aria-label="Skip tour">
            <X size={16} />
          </button>
        </div>
        <p className={styles.body}>{step.body}</p>
        <div className={styles.dots}>
          {list.map((_, d) => (
            <span key={d} className={d === i ? `${styles.dot} ${styles.dotOn}` : styles.dot} />
          ))}
        </div>
        <div className={styles.foot}>
          <span className={styles.count}>{i + 1} / {list.length}</span>
          <span className={styles.spacer} />
          <button className="btn" onClick={skip}>Skip</button>
          <button className="btn" onClick={back} disabled={i === 0}>
            <ChevronLeft size={14} /> Back
          </button>
          <button className="btn btn-primary" onClick={next}>
            {last ? (<><Check size={14} /> Done</>) : (<>Next <ChevronRight size={14} /></>)}
          </button>
        </div>
      </div>
    </div>
  );
}
