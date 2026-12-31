import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import SchemaTree from '../../src/components/SchemaTree.jsx'
import { buildRelationalSchema } from '../../src/utils/relationalModel.js'

afterEach(() => { cleanup(); localStorage.clear() })

const tbl = (schema, name, cols = ['id']) => ({
  schema, name, type: 'TABLE', columns: cols.map((c) => ({ name: c, type: 'integer' })), primaryKey: [], foreignKeys: [], indices: [],
})
// Alphabetically the exact match comes last: in a later schema, after longer names.
const model = buildRelationalSchema({
  tables: [tbl('archive', 'backordered'), tbl('archive', 'log', ['order']), tbl('sales', 'aorder'), tbl('sales', 'order'), tbl('sales', 'order_items')],
}, { engine: 'postgres' })

const filter = (text) => {
  render(<SchemaTree model={model} connectionName="shop" connectionId={1} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
}
// The names as they read from the top of the tree down.
const order = (...names) => {
  const shown = [...document.querySelectorAll('span')].map((s) => s.textContent).filter((t) => names.includes(t))
  return shown.filter((t, i) => shown.indexOf(t) === i)
}

describe('filtering the object tree', () => {
  it('brings the exact match to the top, then prefixes, then the rest', () => {
    filter('order')
    expect(order('order_items', 'aorder', 'backordered', 'sales', 'archive', 'order').filter((n) => n !== 'order'))
      .toEqual(['sales', 'order_items', 'aorder', 'archive', 'backordered'])
    const names = [...document.querySelectorAll('span')].map((s) => s.textContent)
    expect(names.indexOf('order')).toBeLessThan(names.indexOf('order_items'))
  })

  it('leaves the order alone for a pattern', () => {
    filter('*order*')
    expect(order('aorder', 'order_items', 'backordered', 'sales', 'archive'))
      .toEqual(['archive', 'backordered', 'sales', 'aorder', 'order_items'])
  })
})
