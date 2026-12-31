import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, cleanup, fireEvent, screen } from '@testing-library/react'
import LiveDiagram from '../../src/components/LiveDiagram.jsx'

vi.mock('../../src/utils/api', () => ({ api: { listVirtualFks: vi.fn().mockResolvedValue({ success: true, vfks: [] }) } }))

afterEach(() => { cleanup(); localStorage.clear() })

const tbl = (name, fk) => ({
  schema: 'sales', name, kind: 'table', columns: [{ name: 'id', type: 'int', isPk: true }],
  primaryKey: ['id'], indexes: [], uniques: [],
  foreignKeys: fk ? [{ columns: ['id'], refSchema: 'sales', refTable: fk, refColumns: ['id'] }] : [],
})
const model = {
  database: 'shop', engine: 'postgresql',
  schemas: [{ name: 'sales', system: false, views: [], tables: [tbl('orders'), tbl('customers'), tbl('notes', 'customers')] }],
}

const draw = (compareOverlay) => render(<LiveDiagram model={model} toast={() => {}} connectionId={1} compareOverlay={compareOverlay} />)
const card = (container, name) => [...container.querySelectorAll('[title^="Double-click to edit"]')]
  .find((el) => el.querySelector('[class*="nodeTitle"], [class*="compactName"]').textContent === name)
const faded = (el) => /nodeDim/.test(el.className)

describe('schema differences on the diagram', () => {
  it('fades what did not change, and the lines between it', () => {
    const { container } = draw({ tints: { orders: 'orange' }, summary: '1 changed', schema: 'sales' })
    expect(faded(card(container, 'orders'))).toBe(false)
    expect(faded(card(container, 'customers'))).toBe(true)
    expect(faded(card(container, 'notes'))).toBe(true)
    expect(container.querySelector('g[class*="edgeDim"]')).not.toBeNull()
  })

  it('a table looked for by name is not faded', () => {
    const { container } = draw({ tints: { orders: 'orange' }, summary: '1 changed' })
    fireEvent.change(screen.getByPlaceholderText(/find table or column/i), { target: { value: 'customers' } })
    expect(faded(card(container, 'customers'))).toBe(false)
  })

  it('fades nothing when no table on screen changed', () => {
    const { container } = draw({ tints: { elsewhere: 'red' }, summary: '1 only there' })
    expect(faded(card(container, 'orders'))).toBe(false)
    expect(faded(card(container, 'customers'))).toBe(false)
  })

  it('fades nothing with no comparison', () => {
    const { container } = draw(null)
    expect(faded(card(container, 'customers'))).toBe(false)
  })
})
