import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { executeQuery: vi.fn(), bulkInsert: vi.fn() } }))
import { api } from '../../src/utils/api'
import SchemaSeedPanel from '../../src/components/SchemaSeedPanel.jsx'
import { buildRelationalSchema } from '../../src/utils/relationalModel.js'

const model = buildRelationalSchema({
  tables: [
    // Deliberately listed child-first: the panel must still insert the parent first.
    {
      schema: 'public', name: 'orders', type: 'TABLE',
      columns: [
        { name: 'id', type: 'integer', isPk: true, nullable: false },
        { name: 'customer_id', type: 'integer', nullable: false, isFk: true },
        { name: 'total', type: 'numeric', nullable: true },
      ],
      primaryKey: ['id'],
      foreignKeys: [{ columns: ['customer_id'], refTable: 'customers', refColumns: ['id'] }],
      indices: [],
    },
    {
      schema: 'public', name: 'customers', type: 'TABLE',
      columns: [
        { name: 'id', type: 'integer', isPk: true, nullable: false },
        { name: 'email', type: 'text', nullable: false },
      ],
      primaryKey: ['id'], foreignKeys: [], indices: [],
    },
  ],
}, { engine: 'postgres' })

beforeEach(() => {
  api.executeQuery.mockReset()
  api.bulkInsert.mockReset()
  // customers already holds ids up to 5; orders is empty.
  api.executeQuery.mockImplementation(async (_id, sql) => {
    if (/MAX\("id"\) AS m FROM "public"\."customers"/.test(sql)) return { success: true, rows: [{ m: 5 }] }
    if (/MAX\("id"\) AS m FROM "public"\."orders"/.test(sql)) return { success: true, rows: [{ m: null }] }
    return { success: true, rows: [{ setval: 1 }] }
  })
  api.bulkInsert.mockImplementation(async (_id, p) => ({ success: true, inserted: p.rows.length }))
})
afterEach(cleanup)

function open(connection = { id: 4, name: 'shop', type: 'postgresql' }) {
  const onDone = vi.fn()
  render(<SchemaSeedPanel connection={connection} database="shopdb" model={model} onClose={() => {}} onDone={onDone} toast={() => {}} />)
  return { onDone }
}
const inserted = (table) => api.bulkInsert.mock.calls.map((c) => c[1]).find((p) => p.table === table)

describe('SchemaSeedPanel', () => {
  it('previews the parents-first insert order before writing anything', () => {
    open()
    expect(screen.getByLabelText('Insert order').textContent).toMatch(/customers → orders/)
    expect(api.bulkInsert).not.toHaveBeenCalled()
  })

  it('inserts parents first, and every child foreign key is an id that was actually inserted', async () => {
    const { onDone } = open()
    fireEvent.change(screen.getByLabelText('Rows per table'), { target: { value: '4' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate and insert' }))
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())

    expect(api.bulkInsert.mock.calls.map((c) => c[1].table)).toEqual(['customers', 'orders'])
    const cust = inserted('customers')
    const idAt = cust.columns.indexOf('id')
    const customerIds = cust.rows.map((r) => r[idAt])
    // Existing rows go up to 5, so the seeded keys continue at 6 rather than colliding.
    expect(customerIds).toEqual([6, 7, 8, 9])

    const ord = inserted('orders')
    const fkAt = ord.columns.indexOf('customer_id')
    expect(ord.rows).toHaveLength(4)
    for (const r of ord.rows) expect(customerIds).toContain(r[fkAt])
  })

  it('reads the current maximum with the engine\'s own quoting', async () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Generate and insert' }))
    await vi.waitFor(() => expect(api.bulkInsert).toHaveBeenCalledTimes(2))
    expect(api.executeQuery).toHaveBeenCalledWith(4, 'SELECT MAX("id") AS m FROM "public"."customers"', { database: 'shopdb' })
  })

  it('on PostgreSQL, moves each sequence past the seeded ids — as a write', async () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Generate and insert' }))
    await screen.findByText(/sequence\(s\) moved past the new ids/)
    const setvals = api.executeQuery.mock.calls.filter((c) => /setval/.test(c[1]))
    expect(setvals).toHaveLength(2)
    expect(setvals[0][1]).toContain(`pg_get_serial_sequence('"public"."customers"', 'id')`)
    expect(setvals[0][2]).toEqual({ database: 'shopdb', allowWrite: true })
  })

  it('SQLite needs no sequence fix', async () => {
    open({ id: 4, name: 'file', type: 'sqlite' })
    fireEvent.click(screen.getByRole('button', { name: 'Generate and insert' }))
    await vi.waitFor(() => expect(api.bulkInsert).toHaveBeenCalledTimes(2))
    await screen.findByText(/^Inserted \d+ rows\.$/)
    expect(api.executeQuery.mock.calls.some((c) => /setval/.test(c[1]))).toBe(false)
  })

  it('stops at the first failing table: a child is never inserted after its parent failed', async () => {
    api.bulkInsert.mockImplementation(async (_id, p) => (p.table === 'customers'
      ? { success: false, error: 'permission denied for table customers' }
      : { success: true, inserted: p.rows.length }))
    const { onDone } = open()
    fireEvent.click(screen.getByRole('button', { name: 'Generate and insert' }))
    await screen.findByText(/permission denied for table customers/)
    expect(api.bulkInsert.mock.calls.map((c) => c[1].table)).toEqual(['customers'])
    expect(onDone).not.toHaveBeenCalled()
  })

  it('sends a large table a thousand rows at a time, and says how many went in before a failure', async () => {
    let call = 0
    api.bulkInsert.mockImplementation(async (_id, p) => (++call === 5
      ? { success: false, error: 'disk full' }
      : { success: true, inserted: p.rows.length }))
    open()
    fireEvent.change(screen.getByLabelText('Rows per table'), { target: { value: '2500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Generate and insert' }))
    await screen.findByText(/disk full/)
    expect(api.bulkInsert.mock.calls.map((c) => [c[1].table, c[1].rows.length]))
      .toEqual([['customers', 1000], ['customers', 1000], ['customers', 500], ['orders', 1000], ['orders', 1000]])
    expect(screen.getByLabelText('Progress').textContent).toMatch(/orders — 1000 rows — disk full/)
  })

  it('unselected tables are neither planned nor inserted', async () => {
    open()
    fireEvent.click(screen.getByLabelText('Seed orders'))
    expect(screen.getByLabelText('Insert order').textContent).not.toMatch(/orders/)
    fireEvent.click(screen.getByRole('button', { name: 'Generate and insert' }))
    await vi.waitFor(() => expect(api.bulkInsert).toHaveBeenCalledTimes(1))
    expect(inserted('customers')).toBeTruthy()
  })

  it('a non-SQL connection is told plainly rather than offered a broken form', () => {
    open({ id: 9, name: 'docs', type: 'mongodb' })
    expect(screen.getByText(/for SQL databases/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Generate and insert' })).toBeNull()
  })
})
