import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { tableOp: vi.fn() } }))
import { api } from '../../src/utils/api'
import TableOpsModal from '../../src/components/TableOpsModal.jsx'

beforeEach(() => api.tableOp.mockReset())
afterEach(cleanup)

const conn = { id: 3, name: 'shop' }
function open(op, props = {}) {
  const onDone = vi.fn()
  render(<TableOpsModal request={{ schema: 'public', table: 'orders', op }} connection={conn} database="shopdb"
    onClose={() => {}} onDone={onDone} toast={() => {}} {...props} />)
  return { onDone }
}
const action = (name) => screen.getByRole('button', { name })

describe('TableOpsModal', () => {
  it('drop is disabled until the table name is typed back exactly, then sends confirm', async () => {
    api.tableOp.mockResolvedValue({ success: true, op: 'drop', statements: [{ sql: 'DROP TABLE "public"."orders"', ok: true }] })
    const { onDone } = open('drop')
    expect(action('Drop')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Confirm table name'), { target: { value: 'order' } })
    expect(action('Drop')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Confirm table name'), { target: { value: 'orders' } })
    fireEvent.click(action('Drop'))
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(api.tableOp).toHaveBeenCalledWith({
      connectionId: 3, database: 'shopdb', schema: 'public', table: 'orders', op: 'drop', cascade: false, confirm: 'orders',
    })
    expect(screen.getByText(/DROP TABLE "public"\."orders"/)).toBeInTheDocument()
  })

  it('duplicate proposes a name, is not gated on a confirm, and says when indexes were lost', async () => {
    api.tableOp.mockResolvedValue({ success: true, op: 'duplicate', structureComplete: false, statements: [{ sql: 'CREATE TABLE …', ok: true }] })
    open('duplicate')
    expect(screen.getByLabelText('New table name')).toHaveValue('orders_copy')
    expect(screen.queryByLabelText('Confirm table name')).toBeNull()
    fireEvent.click(action('Duplicate'))
    await screen.findByText(/not every index or constraint/)
    expect(api.tableOp).toHaveBeenCalledWith(expect.objectContaining({ op: 'duplicate', newName: 'orders_copy', withData: true }))
    expect(api.tableOp.mock.calls[0][0]).not.toHaveProperty('confirm')
  })

  it('rename cannot be sent with the same or an empty name', () => {
    open('rename')
    expect(action('Rename')).toBeDisabled()   // starts as the current name
    fireEvent.change(screen.getByLabelText('New table name'), { target: { value: '   ' } })
    expect(action('Rename')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('New table name'), { target: { value: 'purchase_orders' } })
    expect(action('Rename')).toBeEnabled()
  })

  it('truncate sends cascade and restartIdentity as chosen', async () => {
    api.tableOp.mockResolvedValue({ success: true, statements: [] })
    open('truncate')
    fireEvent.click(screen.getByLabelText(/Restart identity/))
    fireEvent.change(screen.getByLabelText('Confirm table name'), { target: { value: 'orders' } })
    fireEvent.click(action('Truncate'))
    await vi.waitFor(() => expect(api.tableOp).toHaveBeenCalled())
    expect(api.tableOp.mock.calls[0][0]).toMatchObject({ op: 'truncate', cascade: false, restartIdentity: true, confirm: 'orders' })
  })

  it('a read-only server is reported, not shown as success', async () => {
    api.tableOp.mockResolvedValue({ success: false, code: 'READ_ONLY', error: 'This changes the database. Start the server with ALLOW_DB_WRITES=1 to allow it.' })
    const { onDone } = open('rename')
    fireEvent.change(screen.getByLabelText('New table name'), { target: { value: 'x' } })
    fireEvent.click(action('Rename'))
    await screen.findByText(/ALLOW_DB_WRITES=1/)
    expect(onDone).not.toHaveBeenCalled()
  })
})
