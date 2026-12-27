import { useState } from 'react'
import styles from './TransactionsVisual.module.css'

const INITIAL = { a: 100, b: 50 }

export default function TransactionsVisual() {
  const [committed, setCommitted] = useState(INITIAL)
  const [pending, setPending] = useState(null) // null = no open transaction
  const [phase, setPhase] = useState('idle') // idle | begun | debited | credited | committed
  const [log, setLog] = useState([])
  const [msg, setMsg] = useState('Press BEGIN to start transferring $30 from A to B.')

  const open = pending !== null
  const total = committed.a + committed.b
  const ok = total === 150

  const push = (entry) => setLog((l) => [...l, entry].slice(-8))

  const begin = () => {
    setPending({ ...committed })
    setPhase('begun')
    setMsg('Transaction open — changes stay pending until COMMIT.')
    push('BEGIN')
  }

  const debit = () => {
    setPending((p) => ({ ...p, a: p.a - 30 }))
    setPhase('debited')
    push(`A: ${pending.a} → ${pending.a - 30} (pending)`)
  }

  const credit = () => {
    setPending((p) => ({ ...p, b: p.b + 30 }))
    setPhase('credited')
    push(`B: ${pending.b} → ${pending.b + 30} (pending)`)
  }

  const commit = () => {
    setCommitted(pending)
    setPending(null)
    setPhase('committed')
    setMsg('Money moved, not created — the committed total is still $150.')
    push('COMMIT — both changes became permanent together')
  }

  const rollback = () => {
    setPending(null)
    setPhase('idle')
    setMsg('Rolled back — as if the transaction never happened.')
    push('ROLLBACK — pending changes discarded')
  }

  const crash = () => {
    setPending(null)
    setPhase('idle')
    setMsg("That's atomicity: the half-done transfer never becomes visible.")
    push('CRASH before COMMIT — recovery discards the incomplete transaction')
  }

  const reset = () => {
    setCommitted(INITIAL)
    setPhase('idle')
    setMsg('Press BEGIN to start transferring $30 from A to B.')
    push('RESET — balances restored to A=$100, B=$50')
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.cards}>
        {[
          ['Account A', committed.a, open ? pending.a : null],
          ['Account B', committed.b, open ? pending.b : null],
        ].map(([name, bal, pend]) => (
          <div key={name} className={styles.card}>
            <div className={styles.label}>{name}</div>
            <div className={styles.balance}>${bal}</div>
            <div className={styles.pendingLine}>
              {pend !== null ? `$${pend} pending` : ' '}
            </div>
          </div>
        ))}
      </div>

      <div className={styles.buttons}>
        <button type="button" className={styles.pill} disabled={phase !== 'idle'} onClick={begin}>
          BEGIN
        </button>
        <button type="button" className={styles.pill} disabled={phase !== 'begun'} onClick={debit}>
          Debit A $30
        </button>
        <button type="button" className={styles.pill} disabled={phase !== 'debited'} onClick={credit}>
          Credit B $30
        </button>
        <button
          type="button"
          className={`${styles.pill} ${styles.commit}`}
          disabled={phase !== 'credited'}
          onClick={commit}
        >
          COMMIT
        </button>
        <button type="button" className={styles.pill} disabled={!open} onClick={rollback}>
          ROLLBACK
        </button>
        <button
          type="button"
          className={`${styles.pill} ${styles.crash}`}
          disabled={!open}
          onClick={crash}
        >
          💥 Crash
        </button>
        {phase === 'committed' && (
          <button type="button" className={styles.pill} onClick={reset}>
            Reset
          </button>
        )}
      </div>

      <div className={ok ? styles.totalOk : styles.totalBad}>
        Total (committed): ${total} {ok ? '✓' : '✗ invariant broken!'}
      </div>
      <div className={styles.msg}>{msg}</div>

      <div>
        <div className={styles.label}>Step log</div>
        <ol className={styles.log}>
          {log.length === 0 ? (
            <li className={styles.logEmpty}>no activity yet</li>
          ) : (
            log.map((entry, i) => <li key={i}>{entry}</li>)
          )}
        </ol>
      </div>
    </div>
  )
}
