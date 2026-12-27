import { useState } from 'react'
import styles from './JoinsVisual.module.css'

const USERS = [
  { id: 1, name: 'Ann' },
  { id: 2, name: 'Ben' },
  { id: 3, name: 'Cy' },
]

// order 103 is an orphan: user_id 4 has no matching user
const ORDERS = [
  { id: 100, user_id: 1 },
  { id: 101, user_id: 1 },
  { id: 102, user_id: 2 },
  { id: 103, user_id: 4 },
]

const TYPES = ['INNER', 'LEFT', 'RIGHT', 'FULL']

const CAPTIONS = {
  INNER: 'only matching pairs — Cy (no orders) and order 103 (no user) drop out',
  LEFT: 'every user, plus their orders where they exist — Cy stays, with NULLs',
  RIGHT: 'every order, plus its user where one exists — orphan order 103 stays',
  FULL: 'everything from both tables — Cy and order 103 both stay, with NULLs',
}

function computeJoin(type) {
  const rows = []
  const keptUsers = new Set()
  const keptOrders = new Set()
  for (const u of USERS) {
    for (const o of ORDERS) {
      if (u.id === o.user_id) {
        rows.push({ name: u.name, orderId: o.id })
        keptUsers.add(u.id)
        keptOrders.add(o.id)
      }
    }
  }
  if (type === 'LEFT' || type === 'FULL') {
    for (const u of USERS) {
      if (!keptUsers.has(u.id)) {
        rows.push({ name: u.name, orderId: null })
        keptUsers.add(u.id)
      }
    }
  }
  if (type === 'RIGHT' || type === 'FULL') {
    for (const o of ORDERS) {
      if (!keptOrders.has(o.id)) {
        rows.push({ name: null, orderId: o.id })
        keptOrders.add(o.id)
      }
    }
  }
  return { rows, keptUsers, keptOrders }
}

const JOINS = Object.fromEntries(TYPES.map((t) => [t, computeJoin(t)]))

function NullCell() {
  return <span className={styles.nullCell}>NULL</span>
}

export default function JoinsVisual() {
  const [type, setType] = useState('INNER')
  const { rows, keptUsers, keptOrders } = JOINS[type]

  return (
    <div className={styles.root}>
      <div className={styles.pills}>
        {TYPES.map((t) => (
          <button
            key={t}
            type="button"
            className={t === type ? `${styles.pill} ${styles.pillActive}` : styles.pill}
            onClick={() => setType(t)}
          >
            {t}
          </button>
        ))}
      </div>

      <p className={styles.caption}>
        <strong>{type}</strong>: {CAPTIONS[type]}
      </p>

      <div className={styles.joinLine}>ON users.id = orders.user_id</div>

      <div className={styles.sources}>
        <div>
          <div className={styles.tableLabel}>users</div>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>id</th>
                <th>name</th>
              </tr>
            </thead>
            <tbody>
              {USERS.map((u) => (
                <tr key={u.id} className={keptUsers.has(u.id) ? styles.rowKeep : styles.rowDrop}>
                  <td>{u.id}</td>
                  <td>{u.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <div className={styles.tableLabel}>orders</div>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>id</th>
                <th>user_id</th>
              </tr>
            </thead>
            <tbody>
              {ORDERS.map((o) => (
                <tr key={o.id} className={keptOrders.has(o.id) ? styles.rowKeep : styles.rowDrop}>
                  <td>{o.id}</td>
                  <td className={o.user_id === 4 ? styles.orphan : undefined}>
                    {o.user_id}
                    {o.user_id === 4 ? ' *' : ''}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className={styles.orphanNote}>* user 4 doesn&apos;t exist</div>
        </div>
      </div>

      <div>
        <div className={styles.tableLabel}>
          result — {type} join ({rows.length} rows)
        </div>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>name</th>
              <th>order_id</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>{r.name ?? <NullCell />}</td>
                <td>{r.orderId ?? <NullCell />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
