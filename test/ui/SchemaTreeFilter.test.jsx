import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import SchemaTree from '../../src/components/SchemaTree.jsx'
import { buildRelationalSchema } from '../../src/utils/relationalModel.js'

afterEach(() => { cleanup(); localStorage.clear() })

const col = (name, extra = {}) => ({ name, type: 'integer', nullable: true, ...extra })
const tbl = (schema, name, cols = [col('id', { isPk: true })], type = 'TABLE') =>
  ({ schema, name, type, columns: cols, primaryKey: ['id'], foreignKeys: [], indices: [] })

// Built through the app's own model builder, so the node shapes are the real ones.
const model = buildRelationalSchema({
  tables: [
    tbl('public', 'orders'),
    tbl('public', 'order_items'),
    tbl('public', 'backordered_items'),
    tbl('public', 'customers', [col('id', { isPk: true }), col('email', { type: 'text' })]),
    tbl('public', 'orders_audit'),
    tbl('public', 'active_customers', [col('id')], 'VIEW'),
    tbl('sales', 'invoices'),
  ],
}, { engine: 'postgres' })

const visible = (name) => !!screen.queryByText(name, { selector: 'span' })

function setup(props = {}) {
  const onShowInDiagram = vi.fn()
  const onTableOp = vi.fn()
  render(<SchemaTree model={model} connectionName="shop" connectionId={7}
    onShowInDiagram={onShowInDiagram} onTableOp={onTableOp} onViewData={() => {}} toast={() => {}} {...props} />)
  const filter = (text) => fireEvent.change(screen.getByLabelText('Filter objects'), { target: { value: text } })
  return { onShowInDiagram, onTableOp, filter }
}

describe('SchemaTree object filter', () => {
  it('a glob matches from the start of a name', () => {
    const { filter } = setup()
    filter('order*')
    expect(visible('orders')).toBe(true)
    expect(visible('order_items')).toBe(true)
    // backordered_items CONTAINS "order" but does not START with it.
    expect(visible('backordered_items')).toBe(false)
    expect(visible('customers')).toBe(false)
  })

  it('type:view keeps views and drops tables', () => {
    const { filter } = setup()
    filter('type:view')
    expect(visible('active_customers')).toBe(true)
    expect(visible('orders')).toBe(false)
  })

  it('a negated term excludes, and terms are ANDed', () => {
    const { filter } = setup()
    filter('orders !audit')
    expect(visible('orders')).toBe(true)
    expect(visible('orders_audit')).toBe(false)
  })

  it('schema: narrows to one schema', () => {
    const { filter } = setup()
    filter('schema:sales')
    expect(visible('invoices')).toBe(true)
    expect(visible('orders')).toBe(false)
  })

  it('a regex term works, and a half-typed one does not throw', () => {
    const { filter } = setup()
    filter('/^inv/')
    expect(visible('invoices')).toBe(true)
    expect(visible('orders')).toBe(false)
    expect(() => filter('/[unclosed')).not.toThrow()
  })

  it('a plain word still finds a COLUMN — the old substring search is not lost', () => {
    const { filter } = setup()
    filter('email')
    expect(visible('email')).toBe(true)
    expect(visible('customers')).toBe(true)   // kept as the column's parent
    expect(visible('orders')).toBe(false)
  })
})

describe('SchemaTree bookmarks', () => {
  it('bookmarking a table pins it above the tree, and the chip opens it', () => {
    const { onShowInDiagram } = setup()
    fireEvent.contextMenu(screen.getByText('orders', { selector: 'span' }))
    fireEvent.click(screen.getByRole('button', { name: /^Bookmark$/ }))

    const strip = screen.getByLabelText('Bookmarks')
    const chip = [...strip.querySelectorAll('button')].find((b) => b.textContent.includes('orders'))
    expect(chip).toBeTruthy()
    fireEvent.click(chip)
    expect(onShowInDiagram).toHaveBeenCalledWith({ label: 'orders', data: { schema: 'public' } })
    // Persisted, keyed by connection.
    expect(JSON.parse(localStorage.getItem('bbf_object_bookmarks'))[0]).toMatchObject({ connectionId: 7, name: 'orders', schema: 'public' })
  })

  it('a bookmark for an object that no longer exists is not shown', () => {
    localStorage.setItem('bbf_object_bookmarks', JSON.stringify([
      { id: '7::public::gone_table', connectionId: 7, schema: 'public', name: 'gone_table', type: 'table' },
    ]))
    setup()
    expect(screen.queryByLabelText('Bookmarks')).toBeNull()
  })

  it('bookmarks of another connection are not shown', () => {
    localStorage.setItem('bbf_object_bookmarks', JSON.stringify([
      { id: '99::public::orders', connectionId: 99, schema: 'public', name: 'orders', type: 'table' },
    ]))
    setup()
    expect(screen.queryByLabelText('Bookmarks')).toBeNull()
  })
})

describe('SchemaTree table operations', () => {
  it('a table offers truncate / duplicate / rename / drop, each routed to onTableOp', () => {
    const { onTableOp } = setup()
    for (const [label, op] of [['Truncate…', 'truncate'], ['Duplicate…', 'duplicate'], ['Rename…', 'rename'], ['Drop…', 'drop']]) {
      fireEvent.contextMenu(screen.getByText('orders', { selector: 'span' }))
      fireEvent.click(screen.getByRole('button', { name: label }))
      expect(onTableOp).toHaveBeenLastCalledWith(expect.objectContaining({ label: 'orders', type: 'table' }), op)
    }
  })

  it('a view offers no table operations', () => {
    const { filter } = setup()
    filter('type:view')
    fireEvent.contextMenu(screen.getByText('active_customers', { selector: 'span' }))
    expect(screen.queryByRole('button', { name: 'Drop…' })).toBeNull()
    expect(screen.getByRole('button', { name: /^Bookmark$/ })).toBeInTheDocument()
  })
})

