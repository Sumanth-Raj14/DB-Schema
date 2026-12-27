import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import RecordForm from '../../src/components/RecordForm.jsx'

afterEach(() => { cleanup(); localStorage.clear() })

const columns = [
  { name: 'id', type: 'integer', isPk: true, nullable: false },
  { name: 'full_name', type: 'varchar', maxLength: 60, nullable: false },
  { name: 'is_active', type: 'boolean', nullable: true },
  { name: 'hired_on', type: 'date', nullable: true },
]
const rows = [
  { id: 1, full_name: 'Ada', is_active: 1, hired_on: '2020-01-02 00:00:00' },
  { id: 2, full_name: 'Lin', is_active: 0, hired_on: '2021-06-01 00:00:00' },
]

function setup(props = {}) {
  const onSave = vi.fn().mockResolvedValue(true)
  const onInsert = vi.fn().mockResolvedValue(true)
  const onIndex = vi.fn()
  const utils = render(
    <RecordForm
      columns={columns} rows={rows} index={0}
      onIndex={onIndex} onSave={onSave} onInsert={onInsert} onDelete={() => {}}
      canEdit scope="test-scope" busy={false} toast={() => {}}
      {...props}
    />,
  )
  return { onSave, onInsert, onIndex, ...utils }
}

describe('RecordForm', () => {
  it('renders one record with a control matched to each column type', () => {
    setup()
    expect(screen.getByText('1 of 2')).toBeInTheDocument()
    // A date column must reach the user as a date picker, not free text — and a
    // stored "2020-01-02 00:00:00" has to be trimmed to what the control accepts.
    const date = document.querySelector('input[type="date"]')
    expect(date.value).toBe('2020-01-02')
    expect(document.querySelector('input[type="checkbox"]').checked).toBe(true)
    expect(screen.getByDisplayValue('Ada')).toBeInTheDocument()
  })

  it('a primary key is shown but not editable — it identifies the row being updated', () => {
    setup()
    expect(screen.getByText('PK')).toBeInTheDocument()
    expect(screen.getByDisplayValue('1').disabled).toBe(true)
    expect(screen.getByDisplayValue('Ada').disabled).toBe(false)
  })

  it('saves only the fields that were actually touched', async () => {
    const { onSave } = setup()
    fireEvent.change(screen.getByDisplayValue('Ada'), { target: { value: 'Ada L' } })
    fireEvent.click(screen.getByRole('button', { name: /save/i }))
    await vi.waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(onSave).toHaveBeenCalledWith({ full_name: 'Ada L' })
  })

  it('Save appears only once something has changed', () => {
    setup()
    expect(screen.queryByRole('button', { name: /^save$/i })).toBeNull()
    fireEvent.change(screen.getByDisplayValue('Ada'), { target: { value: 'Ada L' } })
    expect(screen.getByRole('button', { name: /save/i })).toBeInTheDocument()
  })

  it('a table with no primary key says so and disables every control', () => {
    setup({ canEdit: false })
    expect(screen.getByText(/no primary key/i)).toBeInTheDocument()
    expect(screen.getByDisplayValue('Ada').disabled).toBe(true)
  })

  it('hiding a field in the designer removes it from the form', () => {
    setup()
    expect(screen.getByDisplayValue('Ada')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /design/i }))
    fireEvent.click(screen.getByLabelText('Label for full_name').closest('div').querySelector('input[type="checkbox"]'))
    expect(screen.queryByDisplayValue('Ada')).toBeNull()
    // The designer still lists it, so it can be brought back.
    expect(screen.getByLabelText('Label for full_name')).toBeInTheDocument()
  })

  it('a new record starts blank and inserts rather than updates', async () => {
    const { onInsert, onSave } = setup()
    fireEvent.click(screen.getByRole('button', { name: /new/i }))
    expect(screen.getByText(/· new/)).toBeInTheDocument()
    const name = screen.getByLabelText('Full name', { exact: false })
    fireEvent.change(name, { target: { value: 'Grace' } })
    fireEvent.click(screen.getByRole('button', { name: /insert/i }))
    await vi.waitFor(() => expect(onInsert).toHaveBeenCalled())
    expect(onInsert).toHaveBeenCalledWith({ full_name: 'Grace' })
    expect(onSave).not.toHaveBeenCalled()
  })
})
