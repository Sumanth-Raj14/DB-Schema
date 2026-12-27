import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'

// Gate B5: a virtual link has to reach the data editor and the query builder,
// not only the ERD. These MOUNT both components — the failure this guards is a
// library that is tested, imported and still never runs.

const toast = vi.fn()
vi.mock('../../src/contexts/SchemaContext', () => ({
  useSchema: () => ({ toast, setActiveTab: vi.fn(), activeConnection: { id: 7, name: 'shop', type: 'postgresql' } }),
}))

vi.mock('../../src/utils/api', () => ({
  api: {
    fetchRows: vi.fn(),
    listVirtualFks: vi.fn(),
    listDatabases: vi.fn(),
    introspectSchema: vi.fn(),
  },
}))
import { api } from '../../src/utils/api'
import DataModal from '../../src/components/DataModal.jsx'
import RelationalQueryBuilder from '../../src/components/RelationalQueryBuilder.jsx'

// orders.shipper_code points at shippers.code only because the user said so —
// the database declares no foreign key at all here.
const col = (name, i, extra = {}) => ({ name, type: 'text', nullable: true, isPk: false, ordinal: i, ...extra })
const orders = {
  name: 'orders', schema: 'public', type: 'table', foreignKeys: [], primaryKey: ['id'],
  columns: [col('id', 0, { isPk: true }), col('shipper_code', 1)],
}
const shippers = { name: 'shippers', schema: 'public', type: 'table', foreignKeys: [], primaryKey: ['code'], columns: [col('code', 0)] }
const vfk = { id: 3, from_table: 'orders', from_column: 'shipper_code', to_table: 'shippers', to_column: 'code' }

beforeEach(() => {
  localStorage.clear()
  toast.mockClear()
  api.fetchRows.mockReset()
  api.listVirtualFks.mockReset()
  api.listDatabases.mockReset()
  api.introspectSchema.mockReset()
  api.fetchRows.mockResolvedValue({
    success: true,
    rows: [{ id: 1, shipper_code: 'DHL' }],
    fields: ['id', 'shipper_code'],
    total: 1,
  })
  api.listVirtualFks.mockResolvedValue({ success: true, vfks: [vfk] })
  api.listDatabases.mockResolvedValue({ databases: [] })
  api.introspectSchema.mockResolvedValue({ success: true, database: 'shop', tables: [orders, shippers] })
})
afterEach(cleanup)

const fkArrow = () => screen.queryAllByRole('button').find((b) => /^Open shippers where code = /.test(b.title || ''))

describe('the data editor follows a virtual link', () => {
  it('shows an FK arrow on a column the database declares no foreign key for, marked virtual', async () => {
    render(<DataModal table={orders} engine="postgresql" connectionId={7} database="shop" onOpenTable={() => {}} onClose={() => {}} toast={toast} />)
    await screen.findByText('DHL')

    const arrow = await waitFor(() => {
      const b = fkArrow()
      expect(b).toBeTruthy()
      return b
    })
    expect(arrow.dataset.virtual).toBe('true')
    expect(arrow.title).toMatch(/not enforced by the database/)
  })

  it('clicking it navigates exactly as a real foreign key does', async () => {
    const onOpenTable = vi.fn()
    render(<DataModal table={orders} engine="postgresql" connectionId={7} database="shop" onOpenTable={onOpenTable} onClose={() => {}} toast={toast} />)
    await screen.findByText('DHL')
    const arrow = await waitFor(() => { const b = fkArrow(); expect(b).toBeTruthy(); return b })
    arrow.click()
    expect(onOpenTable).toHaveBeenCalledWith('shippers', expect.objectContaining({ col: 'code', value: 'DHL' }))
  })

  it('no arrow when there is no link — the column is not secretly clickable', async () => {
    api.listVirtualFks.mockResolvedValue({ success: true, vfks: [] })
    render(<DataModal table={orders} engine="postgresql" connectionId={7} database="shop" onOpenTable={() => {}} onClose={() => {}} toast={toast} />)
    await screen.findByText('DHL')
    // Give the (resolved) vfk request a turn to land before asserting absence.
    await waitFor(() => expect(api.listVirtualFks).toHaveBeenCalled())
    expect(fkArrow()).toBeUndefined()
  })
})

describe('the query builder offers a virtual link as a join', () => {
  it('suggests the virtual join once both tables are added, visibly distinguished', async () => {
    render(<RelationalQueryBuilder />)
    // Add both tables from the left pane.
    const add = await screen.findByTitle('Add public.orders to the query')
    add.click()
    screen.getByTitle('Add public.shippers to the query').click()

    const pill = await screen.findByRole('button', { name: /orders\.shipper_code/ })
    expect(pill.textContent).toMatch(/\(virtual\)/)
    expect(pill.dataset.virtual).toBe('true')
    // The title carries the ON clause the join will produce, quoted for the engine.
    expect(pill.title).toMatch(/ON "orders"\."shipper_code" = "shippers"\."code"/)
    expect(pill.title).toMatch(/not enforced by the database/)
  })

  it('accepting it puts a real join into the generated SQL', async () => {
    render(<RelationalQueryBuilder />)
    const add = await screen.findByTitle('Add public.orders to the query')
    add.click()
    screen.getByTitle('Add public.shippers to the query').click()
    const pill = await screen.findByRole('button', { name: /orders\.shipper_code/ })
    pill.click()
    await waitFor(() => expect(screen.getByText(/JOIN/)).toBeInTheDocument())
    expect(screen.getByText(/JOIN/).textContent).toMatch(/"t1"\."shipper_code" = "t2"\."code"/)
  })
})
