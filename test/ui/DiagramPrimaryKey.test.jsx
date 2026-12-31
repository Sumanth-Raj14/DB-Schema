import React from 'react'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { api } from '../../src/utils/api'
import EditTableModal from '../../src/components/EditTableModal.jsx'

// The primary key of an existing table, changed from the diagram's table window.

const table = (over = {}) => ({
  schema: 'sales', name: 'users', primaryKey: [], indexes: [], foreignKeys: [],
  columns: [{ name: 'id', type: 'integer', nullable: true, isPk: false }], ...over,
})
const keyed = table({
  primaryKey: ['id'], indexes: [{ name: 'users_pkey', columns: ['id'], primary: true }],
  columns: [{ name: 'id', type: 'integer', nullable: false, isPk: true }],
})
const open = (t, dialect, onClose = () => {}) =>
  render(<EditTableModal table={t} dialect={dialect} connectionId={7} onClose={onClose} toast={() => {}} />)
const sql = () => document.querySelector('pre').textContent

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('Primary key of an existing table, from the diagram', () => {
  it('ticking it writes the ALTER statements', () => {
    open(table(), 'postgresql')
    fireEvent.click(screen.getByRole('button', { name: 'Set as primary key' }))
    expect(sql()).toContain('ALTER TABLE "sales"."users" ALTER COLUMN "id" SET NOT NULL;')
    expect(sql()).toContain('ALTER TABLE "sales"."users" ADD PRIMARY KEY ("id");')
  })

  it('unticking it drops the constraint by its own name', () => {
    open(keyed, 'postgresql')
    fireEvent.click(screen.getByRole('button', { name: /Primary key — click to unset/ }))
    expect(sql()).toContain('ALTER TABLE "sales"."users" DROP CONSTRAINT "users_pkey";')
  })

  it('on SQLite shows the rebuild the server wrote, and runs exactly that', async () => {
    const statements = ['CREATE TABLE "new" ("id" integer NOT NULL PRIMARY KEY)', 'DROP TABLE "users"']
    const rebuild = vi.spyOn(api, 'sqliteRebuild').mockResolvedValue({ success: true, statements })
    const alter = vi.spyOn(api, 'applyMigration')
    vi.spyOn(api, 'getConnections').mockResolvedValue({ connections: [{ id: 7, name: 'scratch' }] })
    const onClose = vi.fn()
    open(table({ schema: 'main' }), 'sqlite', onClose)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Set as primary key' })) })
    const change = { connectionId: 7, table: 'users', defaults: {}, primaryKey: ['id'], notNull: { id: true } }
    expect(rebuild).toHaveBeenLastCalledWith(change)
    expect(sql()).toBe(statements.map((s) => `${s};`).join('\n'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Apply' })) })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Confirm apply' })) })
    expect(rebuild).toHaveBeenLastCalledWith({ ...change, apply: true, expected: statements })
    expect(alter).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it('on SQLite a key change is not mixed with other changes', async () => {
    const rebuild = vi.spyOn(api, 'sqliteRebuild')
    open(table({ schema: 'main' }), 'sqlite')
    fireEvent.click(screen.getByRole('button', { name: /Add column/ }))
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Set as primary key' })[0]) })
    expect(sql()).toMatch(/^-- On SQLite/)
    expect(rebuild).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Apply' })?.disabled).toBe(true)
  })

  it('offers no key toggle where the engine cannot change a key', () => {
    open(table(), 'duckdb')
    expect(screen.queryByRole('button', { name: /primary key/i })).toBeNull()
  })
})
