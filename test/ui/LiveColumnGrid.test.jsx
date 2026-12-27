import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import LiveColumnGrid from '../../src/components/LiveColumnGrid.jsx'

afterEach(cleanup)

const col = (name, type, extra = {}) => ({
  name, type, nullable: true, default: '', isPk: false, originalName: name, dropped: false, ...extra,
})

const tables = [
  {
    id: 'main.dept',
    label: 'dept',
    schema: 'main',
    isNew: false,
    isView: false,
    original: { foreignKeys: [] },
    draft: { name: 'dept', columns: [col('id', 'INTEGER', { isPk: true }), col('name', 'TEXT')] },
  },
  {
    id: 'main.audit',
    label: 'audit',
    schema: 'main',
    isNew: false,
    isView: false,
    original: { foreignKeys: [{ columns: ['dept_id'], refTable: 'dept', refColumns: ['id'] }] },
    draft: { name: 'audit', columns: [col('dept_id', 'INTEGER'), col('name', 'REAL')] },
  },
  {
    id: 'main.v_emp',
    label: 'v_emp',
    schema: 'main',
    isNew: false,
    isView: true,
    original: { foreignKeys: [] },
    draft: { name: 'v_emp', columns: [col('id', 'INTEGER')] },
  },
]

const fkLabel = (table, columnName) => {
  const fk = (table?.foreignKeys || []).find((f) => f.columns.includes(columnName))
  return fk ? `${fk.refTable}(${fk.refColumns.join(', ')})` : null
}

function setup(props = {}) {
  const onSetCol = vi.fn()
  const onDropCol = vi.fn()
  const onOpenTable = vi.fn()
  const utils = render(
    <LiveColumnGrid
      tables={tables} onSetCol={onSetCol} onDropCol={onDropCol} onOpenTable={onOpenTable}
      pending={{}} typeOptions={['INTEGER', 'TEXT']} fkLabel={fkLabel}
      {...props}
    />,
  )
  return { onSetCol, onDropCol, onOpenTable, ...utils }
}

const dataRows = () => [...document.querySelectorAll('tbody tr')]
  .filter((r) => !r.textContent.includes('No columns match'))

describe('LiveColumnGrid', () => {
  it('flattens every column of every table into one grid', () => {
    setup()
    expect(dataRows()).toHaveLength(5)
    expect(screen.getByDisplayValue('dept_id')).toBeInTheDocument()
    // Foreign keys are resolved per row, from the table that owns them.
    expect(screen.getByText('dept(id)')).toBeInTheDocument()
  })

  it('search matches table, column and type', () => {
    setup()
    const box = screen.getByLabelText('Search columns')
    fireEvent.change(box, { target: { value: 'audit' } })
    expect(dataRows()).toHaveLength(2)
    fireEvent.change(box, { target: { value: 'real' } })
    expect(dataRows()).toHaveLength(1)
    fireEvent.change(box, { target: { value: 'nothing-here' } })
    expect(screen.getByText('No columns match.')).toBeInTheDocument()
  })

  it('flags one column name carrying different types in different tables', () => {
    setup()
    // "name" is TEXT in dept and REAL in audit — the database equivalent of the
    // PLC lane's register-overlap warning.
    const chip = screen.getByRole('button', { name: /1 type conflict/i })
    fireEvent.click(chip)
    const shown = dataRows()
    expect(shown).toHaveLength(2)
    expect(shown.every((r) => r.querySelector('input').value === 'name')).toBe(true)
    fireEvent.click(chip)
    expect(dataRows()).toHaveLength(5)
  })

  it('says nothing when no column name disagrees with itself', () => {
    const clean = tables.map((t) => ({
      ...t,
      draft: { ...t.draft, columns: t.draft.columns.map((c) => (c.name === 'name' ? { ...c, type: 'TEXT' } : c)) },
    }))
    setup({ tables: clean })
    expect(screen.queryByRole('button', { name: /type conflict/i })).toBeNull()
  })

  it('edits are reported against the table that owns the column', () => {
    const { onSetCol } = setup()
    fireEvent.change(screen.getByDisplayValue('REAL'), { target: { value: 'NUMERIC' } })
    expect(onSetCol).toHaveBeenCalledWith('main.audit', 1, 'type', 'NUMERIC')
  })

  it('a view is listed but never editable', () => {
    setup()
    const viewRow = dataRows().find((r) => r.textContent.includes('v_emp'))
    expect([...viewRow.querySelectorAll('input')].every((i) => i.disabled)).toBe(true)
    // …and offers no drop action, since dropping a view column is not a thing.
    expect(viewRow.querySelectorAll('button')).toHaveLength(1) // the table link only
  })

  it('the table cell opens that table in the per-table editor', () => {
    const { onOpenTable } = setup()
    fireEvent.click(screen.getAllByTitle(/Open audit/)[0])
    expect(onOpenTable).toHaveBeenCalledWith('main.audit')
  })

  it('counts what is on screen, keeping views out of the table count', () => {
    setup()
    const bar = document.querySelector('[class*="status"]').textContent
    expect(bar).toMatch(/Shown:\s*5 of 5 columns/)
    expect(bar).toMatch(/Tables:\s*2/)
    expect(bar).toMatch(/Views:\s*1/)
    expect(bar).toMatch(/PK:\s*1/)
    expect(bar).toMatch(/FK:\s*1/)
  })

  it('pending edits are surfaced per table and in the bar', () => {
    setup({ pending: { 'main.audit': 2 } })
    expect(document.querySelector('[class*="status"]').textContent).toMatch(/Pending:\s*2/)
    // The marker sits on the table cell, which repeats for each of that
    // table's columns — both audit rows carry it.
    expect(screen.getAllByTitle('2 pending change(s)')).toHaveLength(2)
  })
})
