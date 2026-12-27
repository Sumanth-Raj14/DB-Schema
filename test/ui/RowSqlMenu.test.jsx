import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import RowSqlMenu from '../../src/components/RowSqlMenu.jsx'
import { ddlKind } from '../../src/utils/objectDdl.js'

afterEach(cleanup)

const row = { id: 7, name: "O'Brien", note: null }
const pgOptions = { kind: 'postgres', schema: 'public', table: 'customers', keyColumns: ['id'], columns: ['id', 'name', 'note'] }

function setup(props = {}) {
  const writeClipboard = vi.fn().mockResolvedValue()
  const toast = vi.fn()
  render(<RowSqlMenu rows={[row]} sqlOptions={pgOptions} toast={toast} writeClipboard={writeClipboard} {...props} />)
  const pick = (name) => {
    fireEvent.click(screen.getByRole('button', { name: 'Copy as SQL' }))
    fireEvent.click(screen.getByRole('menuitem', { name }))
  }
  return { writeClipboard, toast, pick }
}

describe('RowSqlMenu', () => {
  it('copies an INSERT with the quote doubled and NULL left as NULL', async () => {
    const { writeClipboard, pick } = setup()
    pick('INSERT')
    await vi.waitFor(() => expect(writeClipboard).toHaveBeenCalled())
    const sql = writeClipboard.mock.calls[0][0]
    expect(sql).toMatch(/^INSERT INTO "public"\."customers" \("id", "name", "note"\)/)
    expect(sql).toContain("'O''Brien'")
    expect(sql).toMatch(/NULL\);?$/)
    expect(sql).not.toContain("'null'")
  })

  it('an UPDATE is keyed on the primary key, never the whole table', async () => {
    const { writeClipboard, pick } = setup()
    pick('UPDATE')
    await vi.waitFor(() => expect(writeClipboard).toHaveBeenCalled())
    const sql = writeClipboard.mock.calls[0][0]
    expect(sql).toMatch(/WHERE "id" = 7;$/)
    expect(sql).not.toMatch(/SET[^W]*"id" =/)   // the key is not SET
  })

  it('without a key, UPDATE / DELETE / MERGE are disabled and say why', () => {
    setup({ sqlOptions: { ...pgOptions, keyColumns: [] } })
    fireEvent.click(screen.getByRole('button', { name: 'Copy as SQL' }))
    for (const name of ['UPDATE', 'DELETE', 'MERGE / upsert']) {
      const item = screen.getByRole('menuitem', { name })
      expect(item).toBeDisabled()
      expect(item.title).toMatch(/primary key/)
    }
    expect(screen.getByRole('menuitem', { name: 'INSERT' })).toBeEnabled()
  })

  it('a selection copies one statement per row', async () => {
    const rows = [{ id: 1, name: 'a', note: null }, { id: 2, name: 'b', note: 'x' }, { id: 3, name: 'c', note: null }]
    const { writeClipboard, pick, toast } = setup({ rows })
    pick('DELETE')
    await vi.waitFor(() => expect(writeClipboard).toHaveBeenCalled())
    const lines = writeClipboard.mock.calls[0][0].split('\n').filter(Boolean)
    expect(lines).toHaveLength(3)
    expect(lines[2]).toBe('DELETE FROM "public"."customers" WHERE "id" = 3;')
    expect(toast).toHaveBeenCalledWith('3 rows copied as DELETE', 'success')
  })

  it('the MERGE uses the engine\'s own upsert form', async () => {
    const { writeClipboard, pick } = setup({ sqlOptions: { ...pgOptions, kind: 'mysql', schema: null } })
    pick('MERGE / upsert')
    await vi.waitFor(() => expect(writeClipboard).toHaveBeenCalled())
    expect(writeClipboard.mock.calls[0][0]).toMatch(/ON DUPLICATE KEY UPDATE/)
  })

  it('a refusal from rowSql is shown, and nothing is copied', async () => {
    // Every column is part of the key: there is nothing to SET.
    const { writeClipboard, toast, pick } = setup({ rows: [{ id: 1 }], sqlOptions: { ...pgOptions, columns: ['id'] } })
    pick('UPDATE')
    await vi.waitFor(() => expect(toast).toHaveBeenCalled())
    expect(toast.mock.calls[0][1]).toBe('error')
    expect(writeClipboard).not.toHaveBeenCalled()
  })

  it('the engine family comes from the connection type — a CockroachDB row is PostgreSQL SQL', () => {
    // Regression: ddlKind used to return "cockroachdb" and rowSql fell back to
    // generic quoting.
    expect(ddlKind('cockroachdb')).toBe('postgres')
  })
})
