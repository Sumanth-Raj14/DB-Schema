import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import LiveDiagram from '../../src/components/LiveDiagram.jsx'

vi.mock('../../src/utils/api', () => ({ api: { listVirtualFks: vi.fn().mockResolvedValue({ success: true, vfks: [] }) } }))

afterEach(() => { cleanup(); localStorage.clear() })

const tbl = (schema, name) => ({
  schema, name, kind: 'table', columns: [{ name: 'id', type: 'int', isPk: true }],
  primaryKey: ['id'], foreignKeys: [], indices: [],
})
// A real multi-schema database: `public` exists but is empty, as in kipp_data_a.
const model = (schemas) => ({ database: 'kipp_data_a', engine: 'postgresql', schemas })
const EMPTY_PUBLIC = [
  { name: 'public', system: false, tables: [], views: [] },
  { name: 'sales', system: false, tables: [tbl('sales', 'orders'), tbl('sales', 'customers')], views: [] },
  { name: 'audit', system: false, tables: [tbl('audit', 'audit_log')], views: [] },
]

const draw = (schemas) => render(<LiveDiagram model={model(schemas)} toast={() => {}} connectionId={1} />)

describe('ERD on a database whose public schema is empty', () => {
  it('opens on a schema that has tables instead of an empty public', () => {
    draw(EMPTY_PUBLIC)
    // The old behaviour picked schemas[0] (public) and showed a dead end.
    expect(screen.queryByText(/No tables or views in/)).toBeNull()
    expect(screen.getByText('orders')).toBeInTheDocument()
  })

  it('an explicitly requested schema still wins, even when empty', () => {
    render(<LiveDiagram model={model(EMPTY_PUBLIC)} schemaName="public" toast={() => {}} connectionId={1} />)
    expect(screen.getByText(/No tables or views in/)).toBeInTheDocument()
  })

  it('from an empty schema the other schemas are offered, and switch the diagram', () => {
    render(<LiveDiagram model={model(EMPTY_PUBLIC)} schemaName="public" toast={() => {}} connectionId={1} />)
    // The toolbar (and its schema picker) is not rendered in this state, so
    // without these buttons the user cannot reach their tables at all.
    const sales = screen.getByRole('button', { name: 'sales (2)' })
    expect(screen.getByRole('button', { name: 'audit (1)' })).toBeInTheDocument()
    fireEvent.click(sales)
    expect(screen.getByText('orders')).toBeInTheDocument()
  })

  it('names the database, so it is clear which one is empty', () => {
    render(<LiveDiagram model={model(EMPTY_PUBLIC)} schemaName="public" toast={() => {}} connectionId={1} />)
    expect(screen.getByText('kipp_data_a')).toBeInTheDocument()
  })

  it('with a real database but nothing in it, it names that database', () => {
    draw([{ name: 'public', system: false, tables: [], views: [] }])
    expect(screen.getByText(/Nothing in any schema of/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /\(\d+\)/ })).toBeNull()
  })

  it('a connection with NO database set says so, and never prints the placeholder as a name', () => {
    // relationalModel uses the literal string 'database' when none is set;
    // showing it read as a database actually called "database".
    render(<LiveDiagram model={{ database: 'database', engine: 'postgresql', schemas: [{ name: 'public', system: false, tables: [], views: [] }] }} toast={() => {}} connectionId={1} />)
    expect(screen.getByText(/no database name set/i)).toBeInTheDocument()
    expect(screen.queryByText(/of database/)).toBeNull()
  })

  it('a normal database is unaffected — it still opens on the first schema', () => {
    draw([{ name: 'public', system: false, tables: [tbl('public', 'items')], views: [] }])
    expect(screen.getByText('items')).toBeInTheDocument()
    expect(screen.queryByText(/No tables or views in/)).toBeNull()
  })
})

describe('a schema comparison on the diagram', () => {
  it('colours the tables it names', () => {
    const tints = { orders: 'orange' }
    const { container } = render(<LiveDiagram model={model(EMPTY_PUBLIC)} schemaName="sales" toast={() => {}} connectionId={1} compareOverlay={{ tints, summary: '1 changed' }} />)
    const tinted = [...container.querySelectorAll('[style*="--tint-orange-text"]')].map((el) => el.textContent)
    expect(tinted.some((text) => text.includes('orders'))).toBe(true)
    expect(tinted.some((text) => text.includes('customers'))).toBe(false)
  })
})
