import { useState } from 'react'
import styles from './KeysVisual.module.css'

const USERS = [
  { id: 1, name: 'Ann' },
  { id: 2, name: 'Ben' },
  { id: 3, name: 'Cy' },
]
const ORDERS = [
  { id: 100, user_id: 1 },
  { id: 101, user_id: 1 },
  { id: 102, user_id: 2 },
]

// Fixed geometry: connector Y positions are pure arithmetic, no DOM measuring.
const TITLE_H = 26
const HEAD_H = 24
const ROW_H = 30
const GAP_W = 56
const SVG_H = TITLE_H + HEAD_H + ROW_H * 3
const rowY = (i) => TITLE_H + HEAD_H + i * ROW_H + ROW_H / 2

const MSG_INSERT =
  'FOREIGN KEY constraint failed — user 99 does not exist in users, so orders.user_id = 99 has nothing to point at.'
const MSG_DELETE =
  'DELETE blocked — orders 100 & 101 still reference Ann (user_id = 1). Delete those orders first, or declare the FK with ON DELETE CASCADE so her orders are removed automatically.'

export default function KeysVisual() {
  const [sel, setSel] = useState(null) // { t: 'u' | 'o', id }
  const [notice, setNotice] = useState(null)

  const pick = (s) => {
    setSel(s)
    setNotice(null)
  }

  const hotU = new Set()
  const hotO = new Set()
  if (sel?.t === 'u') {
    hotU.add(sel.id)
    for (const o of ORDERS) if (o.user_id === sel.id) hotO.add(o.id)
  } else if (sel?.t === 'o') {
    hotO.add(sel.id)
    hotU.add(ORDERS.find((o) => o.id === sel.id).user_id)
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.label}>Primary key ↔ foreign key</div>
      <p className={styles.hint}>
        Click a row to trace the link — every orders.user_id must point at an existing users.id.
      </p>

      <div className={styles.tables}>
        <div className={styles.table}>
          <div className={styles.title}>users</div>
          <div className={styles.head}>
            <span>
              id<span className={styles.pk}>PK</span>
            </span>
            <span>name</span>
          </div>
          {USERS.map((u) => (
            <button
              key={u.id}
              type="button"
              className={hotU.has(u.id) ? `${styles.row} ${styles.rowHot}` : styles.row}
              onClick={() => pick({ t: 'u', id: u.id })}
              onMouseEnter={() => setSel({ t: 'u', id: u.id })}
            >
              <span className={styles.keyCell}>{u.id}</span>
              <span>{u.name}</span>
            </button>
          ))}
        </div>

        <div className={styles.gap}>
          <svg width={GAP_W} height={SVG_H} className={styles.wires} aria-hidden="true">
            {ORDERS.map((o, i) => {
              const uIdx = USERS.findIndex((u) => u.id === o.user_id)
              const y1 = rowY(uIdx)
              const y2 = rowY(i)
              const on = sel != null && (sel.t === 'u' ? o.user_id === sel.id : o.id === sel.id)
              return (
                <g key={o.id}>
                  <path
                    d={`M 0 ${y1} C ${GAP_W / 2} ${y1}, ${GAP_W / 2} ${y2}, ${GAP_W} ${y2}`}
                    className={on ? styles.wireOn : styles.wire}
                  />
                  {on && (
                    <>
                      <circle cx="2" cy={y1} r="2.5" className={styles.dot} />
                      <circle cx={GAP_W - 2} cy={y2} r="2.5" className={styles.dot} />
                    </>
                  )}
                </g>
              )
            })}
          </svg>
        </div>

        <div className={styles.table}>
          <div className={styles.title}>orders</div>
          <div className={styles.head}>
            <span>
              id<span className={styles.pk}>PK</span>
            </span>
            <span>
              user_id<span className={styles.fk}>FK</span>
            </span>
          </div>
          {ORDERS.map((o) => (
            <button
              key={o.id}
              type="button"
              className={hotO.has(o.id) ? `${styles.row} ${styles.rowHot}` : styles.row}
              onClick={() => pick({ t: 'o', id: o.id })}
              onMouseEnter={() => setSel({ t: 'o', id: o.id })}
            >
              <span className={styles.keyCell}>{o.id}</span>
              <span className={styles.keyCell}>{o.user_id}</span>
            </button>
          ))}
        </div>
      </div>

      <div className={styles.breakit}>
        <div className={styles.label}>Try to break it</div>
        <div className={styles.pills}>
          <button type="button" className={styles.pill} onClick={() => setNotice(MSG_INSERT)}>
            INSERT order for user 99
          </button>
          <button
            type="button"
            className={styles.pill}
            onClick={() => {
              setSel({ t: 'u', id: 1 })
              setNotice(MSG_DELETE)
            }}
          >
            DELETE Ann (has orders)
          </button>
        </div>
        {notice && <div className={styles.notice}>✗ {notice}</div>}
      </div>
    </div>
  )
}
