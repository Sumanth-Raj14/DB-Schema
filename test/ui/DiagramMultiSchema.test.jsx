import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import LiveDiagram from '../../src/components/LiveDiagram.jsx'

vi.mock('../../src/utils/api', () => ({ api: { listVirtualFks: vi.fn().mockResolvedValue({ success: true, vfks: [] }) } }))

afterEach(() => { cleanup(); localStorage.clear() })

const tbl = (schema, name, refs = []) => ({
  schema, name, kind: 'table',
  columns: [{ name: 'id', type: 'int', isPk: true }, ...refs.map((r) => ({ name: `${r[1]}_id`, type: 'int', isFk: true }))],
  primaryKey: ['id'], uniques: [], indexes: [],
  foreignKeys: refs.map(([refSchema, refTable]) => ({ columns: [`${refTable}_id`], refSchema, refTable, refColumns: ['id'] })),
})
// Two tables are both called "orders": nothing may mistake one for the other.
const model = {
  database: 'shop', engine: 'postgresql', schemas: [
    { name: 'audit', tables: [tbl('audit', 'orders', [['sales', 'orders']])], views: [] },
    { name: 'public', tables: [tbl('public', 'customers')], views: [] },
    { name: 'sales', tables: [tbl('sales', 'orders', [['public', 'customers']]), tbl('sales', 'lines', [['sales', 'orders']])], views: [] },
  ],
}
// The diagram remembers its schema per connection, so each test gets its own.
const draw = (connectionId) => render(<LiveDiagram model={model} toast={() => {}} connectionId={connectionId} />)
const showAll = () => fireEvent.change(screen.getByDisplayValue('public'), { target: { value: '*' } })
const count = (root, cls) => root.querySelectorAll(`[class*="${cls}"]`).length

describe('ERD across several schemas', () => {
  it('offers all schemas at once, counts the crossing links and styles only those', () => {
    const { container } = draw(91)
    expect(screen.queryByText(/Links across schemas/)).toBeNull()
    showAll()
    expect(screen.getByText('Links across schemas: 2')).toBeInTheDocument()
    expect(count(container, '_edgeCross')).toBe(2)
    // sales.lines to sales.orders stays inside its schema.
    expect(container.querySelectorAll('svg g[class*="_edge_"]').length).toBe(3)
  })

  it('says which schema depends on which', () => {
    draw(93)
    expect(screen.queryByText('Schema dependencies')).toBeNull()
    showAll()
    expect(screen.getByText('Schema dependencies')).toBeInTheDocument()
    expect(screen.getByText('audit depends on sales (1)')).toBeInTheDocument()
    expect(screen.getByText('sales depends on public (1)')).toBeInTheDocument()
    expect(screen.queryByText(/public depends on/)).toBeNull()
  })

  it('selecting a table does not select its namesake in another schema', () => {
    const { container } = draw(92)
    showAll()
    const card = screen.getAllByText('orders')[0].closest('[class*="_node_"]')
    fireEvent.pointerDown(card, { button: 0 })
    expect(count(container, '_nodeSelected')).toBe(1)
  })
})

describe('ERD of one schema with links that leave it', () => {
  const titles = (root) => [...root.querySelectorAll('svg g[class*="_edge_"] title')].map((t) => t.textContent).sort()
  const stubs = (root) => [...root.querySelectorAll('[class*="_nodeStub"]')].map((n) => n.textContent).sort()

  it('draws a stub for each outside table and the link to it, both ways', () => {
    const { container } = draw(94)
    // public: sales.orders refers to public.customers.
    expect(stubs(container)).toEqual(['sales.orders'])
    expect(titles(container)).toEqual(['sales.orders.customers_id → public.customers.id'])
    expect(count(container, '_edgeCross')).toBe(1)
    fireEvent.change(screen.getByDisplayValue('public'), { target: { value: 'sales' } })
    expect(stubs(container)).toEqual(['audit.orders', 'public.customers'])
    expect(titles(container)).toEqual([
      'audit.orders.orders_id → sales.orders.id',
      'lines.orders_id → orders.id', // inside the schema on show
      'sales.orders.customers_id → public.customers.id',
    ])
    expect(count(container, '_edgeCross')).toBe(2)
    // Every schema on show: nothing is outside, so nothing is a stub.
    fireEvent.change(screen.getByDisplayValue('sales'), { target: { value: '*' } })
    expect(stubs(container)).toEqual([])
  })

  it('never takes a table of this schema for the outside one of the same name', () => {
    // MySQL: a key into another database, which the model does not list.
    const other = { database: 'shop', engine: 'mysql', schemas: [{ name: 'shop', views: [],
      tables: [tbl('shop', 'customers'), tbl('shop', 'orders', [['crm', 'customers']])] }] }
    const { container } = render(<LiveDiagram model={other} toast={() => {}} connectionId={95} />)
    expect(stubs(container)).toEqual(['crm.customers'])
    expect(titles(container)).toEqual(['shop.orders.customers_id → crm.customers.id'])
  })
})
