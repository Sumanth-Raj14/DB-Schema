import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { getConnections: vi.fn(async () => ({ connections: [] })), transferSchema: vi.fn() } }))
import { api } from '../../src/utils/api'
import SchemaTransferModal from '../../src/components/SchemaTransferModal.jsx'

const model = { schemas: [{ name: 'public', tables: [{ name: 'customers' }, { name: 'orders' }], views: [] }] }
const source = { id: 1, name: 'pg-prod', type: 'postgresql' }
const connections = [source, { id: 2, name: 'local-mysql', type: 'mysql' }]
const planResponse = {
  success: true, preview: true,
  summary: '2 to create, 1 column changes meaning',
  steps: [
    { table: 'customers', action: 'create', copyData: true },
    { table: 'orders', action: 'create', copyData: true },
  ],
  losses: [{ table: 'orders', columns: [{ column: 'placed_at', from: 'timestamptz', to: 'DATETIME', note: 'the time zone is dropped' }] }],
  warnings: [],
}

beforeEach(() => {
  api.transferSchema.mockReset()
  api.transferSchema.mockImplementation(async (b) => (b.preview ? planResponse : {
    success: true,
    results: [{ table: 'customers', created: true, copied: 3 }, { table: 'orders', created: true, copied: 5, capped: false }],
  }))
})
afterEach(cleanup)

const btn = (name) => screen.getByRole('button', { name })
function open() {
  render(<SchemaTransferModal source={source} sourceDatabase="shop" connections={connections} model={model} onClose={() => {}} toast={() => {}} />)
}

describe('SchemaTransferModal', () => {
  it('Transfer is unavailable until a preview has been seen', async () => {
    open()
    expect(btn('Transfer')).toBeDisabled()
    fireEvent.click(btn('Preview'))
    await screen.findByLabelText('Transfer plan')
    expect(api.transferSchema).toHaveBeenCalledWith({
      sourceConnectionId: 1, sourceDatabase: 'shop', targetConnectionId: 2, targetDatabase: undefined, targetSchema: null,
      tables: ['customers', 'orders'], onExisting: 'skip', includeData: true, preview: true,
    })
    expect(btn('Transfer')).toBeEnabled()
  })

  it('a conversion that changes meaning is shown before anything runs', async () => {
    open()
    fireEvent.click(btn('Preview'))
    const losses = await screen.findByLabelText('Conversions that change meaning')
    expect(losses.textContent).toMatch(/orders\.placed_at: timestamptz → DATETIME — the time zone is dropped/)
  })

  it('changing a setting after the preview makes it stale — the old plan cannot be run', async () => {
    open()
    fireEvent.click(btn('Preview'))
    await screen.findByLabelText('Transfer plan')
    fireEvent.click(screen.getByLabelText('Copy orders'))
    expect(screen.getByText(/settings changed since this preview/)).toBeInTheDocument()
    expect(btn('Transfer')).toBeDisabled()
  })

  it('replace / recreate require the target name to be typed back', async () => {
    open()
    fireEvent.change(screen.getByLabelText('If a table already exists'), { target: { value: 'recreate' } })
    fireEvent.click(btn('Preview'))
    await screen.findByLabelText('Transfer plan')
    expect(btn('Transfer')).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Confirm target connection name'), { target: { value: 'local-mysql' } })
    expect(btn('Transfer')).toBeEnabled()
    fireEvent.click(btn('Transfer'))
    await screen.findByLabelText('Transfer result')
    expect(api.transferSchema).toHaveBeenLastCalledWith(expect.objectContaining({ onExisting: 'recreate', preview: false }))
  })

  it('runs the exact previewed settings and reports each table', async () => {
    open()
    fireEvent.click(btn('Preview'))
    await screen.findByLabelText('Transfer plan')
    fireEvent.click(btn('Transfer'))
    const result = await screen.findByLabelText('Transfer result')
    expect(result.textContent).toMatch(/customers: created, 3 rows copied/)
    expect(result.textContent).toMatch(/orders: created, 5 rows copied/)
    const [previewBody, runBody] = api.transferSchema.mock.calls.map((c) => c[0])
    expect({ ...runBody, preview: true }).toEqual(previewBody)
  })

  it('a table that failed is named with the reason', async () => {
    api.transferSchema.mockImplementation(async (b) => (b.preview ? planResponse : {
      success: false, error: 'orders: Duplicate entry',
      results: [{ table: 'customers', created: true, copied: 3 }, { table: 'orders', created: true, copied: 0, error: 'Duplicate entry' }],
    }))
    open()
    fireEvent.click(btn('Preview'))
    await screen.findByLabelText('Transfer plan')
    fireEvent.click(btn('Transfer'))
    expect((await screen.findByLabelText('Transfer result')).textContent).toMatch(/orders: failed — Duplicate entry/)
    expect(screen.getByRole('alert').textContent).toMatch(/orders: Duplicate entry/)
  })

  it('with no other connection it says so instead of offering an empty picker', () => {
    render(<SchemaTransferModal source={source} connections={[source]} model={model} onClose={() => {}} toast={() => {}} />)
    expect(screen.getByText(/Add a second connection/)).toBeInTheDocument()
    expect(btn('Preview')).toBeDisabled()
  })
})
