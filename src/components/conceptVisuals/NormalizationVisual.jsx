import { useState } from 'react'
import styles from './NormalizationVisual.module.css'

const dup = (v) => ({ v, hl: 'dup' })
const upd = (v) => ({ v, hl: 'new' })

const STAGES = [
  {
    title: 'The messy table',
    caption:
      'Ann’s name and email are stored twice, and “Mouse, Keyboard” stuffs two products into one cell. Duplicated data is highlighted red.',
    tables: [
      {
        name: 'orders',
        cols: ['order_id', 'customer_name', 'customer_email', 'products'],
        rows: [
          ['100', dup('Ann'), dup('ann@x.com'), 'Mouse, Keyboard'],
          ['101', dup('Ann'), dup('ann@x.com'), 'Monitor'],
          ['102', 'Ben', 'ben@x.com', 'Mouse'],
        ],
      },
    ],
  },
  {
    title: '1NF — one value per cell',
    caption:
      'Every cell now holds one atomic value — one product per row. But Ann’s details are still repeated on every row.',
    tables: [
      {
        name: 'orders',
        cols: ['order_id', 'customer_name', 'customer_email', 'product'],
        rows: [
          ['100', dup('Ann'), dup('ann@x.com'), 'Mouse'],
          ['100', dup('Ann'), dup('ann@x.com'), 'Keyboard'],
          ['101', dup('Ann'), dup('ann@x.com'), 'Monitor'],
          ['102', 'Ben', 'ben@x.com', 'Mouse'],
        ],
      },
    ],
  },
  {
    title: '2NF/3NF — no repeated facts',
    caption:
      'Each fact lives in exactly one place: Ann’s email is stored once. Update it there and no contradiction is possible.',
    tables: [
      {
        name: 'customers',
        cols: ['id', 'name', 'email'],
        rows: [
          ['1', 'Ann', 'ann@x.com'],
          ['2', 'Ben', 'ben@x.com'],
        ],
      },
      {
        name: 'orders',
        cols: ['id', 'customer_id'],
        rows: [
          ['100', '1'],
          ['101', '1'],
          ['102', '2'],
        ],
      },
      {
        name: 'order_items',
        cols: ['order_id', 'product'],
        rows: [
          ['100', 'Mouse'],
          ['100', 'Keyboard'],
          ['101', 'Monitor'],
          ['102', 'Mouse'],
        ],
      },
    ],
  },
  {
    title: 'The payoff',
    caption:
      'One UPDATE fixed Ann’s email for every order. In the messy table you’d have to find and change every copy — and might miss one.',
    tables: [
      {
        name: 'customers',
        cols: ['id', 'name', 'email'],
        rows: [
          ['1', 'Ann', upd('ann@new.com')],
          ['2', 'Ben', 'ben@x.com'],
        ],
      },
      {
        name: 'orders',
        cols: ['id', 'customer_id'],
        rows: [
          ['100', '1'],
          ['101', '1'],
          ['102', '2'],
        ],
      },
      {
        name: 'order_items',
        cols: ['order_id', 'product'],
        rows: [
          ['100', 'Mouse'],
          ['100', 'Keyboard'],
          ['101', 'Monitor'],
          ['102', 'Mouse'],
        ],
      },
    ],
  },
]

const HL_CLASS = { dup: 'dup', new: 'updated' }

export default function NormalizationVisual() {
  const [step, setStep] = useState(0)
  const stage = STAGES[step]

  return (
    <div className={styles.wrap}>
      <div className={styles.header}>
        <span className={styles.label}>
          Normalization &middot; step {step + 1} of {STAGES.length}
        </span>
        <span className={styles.stageTitle}>{stage.title}</span>
      </div>

      <div className={styles.stage}>
        {stage.tables.map((t) => (
          <div key={t.name} className={styles.tableCard}>
            <div className={styles.tableName}>{t.name}</div>
            <table className={styles.table}>
              <thead>
                <tr>
                  {t.cols.map((c) => (
                    <th key={c}>{c}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {t.rows.map((row, ri) => (
                  <tr key={ri}>
                    {row.map((cell, ci) => {
                      const c = typeof cell === 'string' ? { v: cell } : cell
                      return (
                        <td key={ci} className={c.hl ? styles[HL_CLASS[c.hl]] : undefined}>
                          {c.v}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>

      <p className={styles.caption}>{stage.caption}</p>

      <div className={styles.controls}>
        <button
          type="button"
          className={styles.pill}
          onClick={() => setStep(step - 1)}
          disabled={step === 0}
        >
          &lsaquo; Prev
        </button>
        <div className={styles.dots}>
          {STAGES.map((s, i) => (
            <button
              key={s.title}
              type="button"
              className={i === step ? `${styles.dot} ${styles.dotActive}` : styles.dot}
              onClick={() => setStep(i)}
              aria-label={`Step ${i + 1}: ${s.title}`}
              aria-current={i === step ? 'step' : undefined}
            />
          ))}
        </div>
        <button
          type="button"
          className={styles.pill}
          onClick={() => setStep(step + 1)}
          disabled={step === STAGES.length - 1}
        >
          Next &rsaquo;
        </button>
      </div>
    </div>
  )
}
