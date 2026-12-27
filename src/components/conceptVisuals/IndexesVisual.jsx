import { useEffect, useRef, useState } from 'react'
import styles from './IndexesVisual.module.css'

// 16 sorted values so binary search is honest.
const VALUES = [18, 21, 24, 29, 33, 37, 41, 45, 50, 54, 58, 61, 67, 72, 78, 85]
const TARGETS = [45, 61, 72, 85]
const STEP_MS = 180

// Full scan probes indices 0..target in order.
function scanSteps(target) {
  return VALUES.slice(0, VALUES.indexOf(target) + 1).map((_, i) => i)
}

// Binary search probes only the midpoints.
function binarySteps(target) {
  const steps = []
  let lo = 0
  let hi = VALUES.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    steps.push(mid)
    if (VALUES[mid] === target) break
    if (VALUES[mid] < target) lo = mid + 1
    else hi = mid - 1
  }
  return steps
}

// '' = untouched, checked = probed & moved on, found = probed & matched.
function cellClass(seq, cellIdx, tick) {
  const pos = seq.indexOf(cellIdx)
  if (pos === -1 || pos >= tick) return styles.cell
  const state = pos === seq.length - 1 ? styles.found : styles.checked
  return `${styles.cell} ${state}`
}

export default function IndexesVisual() {
  const [target, setTarget] = useState(null)
  const [tick, setTick] = useState(0)
  const timerRef = useRef(null)

  const scan = target == null ? [] : scanSteps(target)
  const bin = target == null ? [] : binarySteps(target)
  const done = target != null && tick >= Math.max(scan.length, bin.length)

  function run(value) {
    clearInterval(timerRef.current) // safe on rapid re-clicks
    setTarget(value)
    setTick(0)
    timerRef.current = setInterval(() => setTick((t) => t + 1), STEP_MS)
  }

  useEffect(() => {
    if (done) clearInterval(timerRef.current)
  }, [done])

  useEffect(() => {
    const ref = timerRef
    return () => clearInterval(ref.current)
  }, [])

  const scanCount = Math.min(tick, scan.length)
  const binCount = Math.min(tick, bin.length)

  return (
    <div className={styles.wrap}>
      <div className={styles.picker}>
        <span className={styles.label}>Find a value</span>
        {TARGETS.map((v) => (
          <button
            key={v}
            type="button"
            className={target === v ? `${styles.pill} ${styles.pillActive}` : styles.pill}
            onClick={() => run(v)}
          >
            Find {v}
          </button>
        ))}
      </div>

      <div className={styles.cols}>
        {[
          { title: 'Full scan (no index)', seq: scan, count: scanCount },
          { title: 'Index (binary search)', seq: bin, count: binCount },
        ].map(({ title, seq, count }) => (
          <div key={title}>
            <div className={styles.label}>{title}</div>
            <div className={styles.grid}>
              {VALUES.map((v, i) => (
                <div key={i} className={cellClass(seq, i, tick)}>
                  {v}
                </div>
              ))}
            </div>
            <div className={styles.counter}>
              {target == null ? '—' : `${count} comparison${count === 1 ? '' : 's'}`}
            </div>
          </div>
        ))}
      </div>

      <p className={styles.takeaway}>
        {done
          ? `The index found it in ${bin.length} step${bin.length === 1 ? '' : 's'} instead of ${scan.length} — and the gap grows with table size (log n vs n).`
          : target == null
            ? 'Pick a value — the full scan checks every row in order; the index halves the search space each step.'
            : 'Racing…'}
      </p>
    </div>
  )
}
