import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import { EditorView } from '@codemirror/view'
import { startCompletion, currentCompletions } from '@codemirror/autocomplete'

// Gate B38: SQL completion offers a user-declared ("virtual") link as a join,
// the same way it offers a real foreign key — and says which it is.
//
// The failure this prevents: a schema whose relationships live in the ORM has
// no foreign keys at all, so after "JOIN " the editor could only list every
// table alphabetically and the user retyped the ON clause from memory, getting
// it wrong in the ways nothing checks — because the database will not check it
// either. Which is also why a virtual suggestion has to SAY it is virtual.
//
// SqlEditor is MOUNTED and the completion is driven through the real editor
// state: a source that is written but never registered would otherwise pass.

const TABLES = [
  {
    schema: 'public',
    name: 'orders',
    columns: [{ name: 'id', type: 'integer', isPk: true }, { name: 'shipper_code', type: 'text' }],
    foreignKeys: [],
  },
  {
    schema: 'public',
    name: 'shippers',
    columns: [{ name: 'code', type: 'text', isPk: true }, { name: 'name', type: 'text' }],
    foreignKeys: [],
  },
  {
    schema: 'public',
    name: 'order_items',
    columns: [{ name: 'id', type: 'integer', isPk: true }, { name: 'order_id', type: 'integer' }],
    // A real constraint, for the comparison the gate is about.
    foreignKeys: [{ name: 'fk_oi', columns: ['order_id'], refSchema: 'public', refTable: 'orders', refColumns: ['id'] }],
  },
  {
    schema: 'public',
    name: 'audit_log',
    columns: [{ name: 'id', type: 'integer', isPk: true }],
    foreignKeys: [],
  },
]

// orders.shipper_code points at shippers.code only because the user said so.
const VFK = { id: 3, from_table: 'orders', from_column: 'shipper_code', to_table: 'shippers', to_column: 'code' }

vi.mock('../../src/utils/api', () => ({
  api: {
    listDatabases: vi.fn(async () => ({ success: true, databases: ['shop'] })),
    introspectSchema: vi.fn(async () => ({ success: true, tables: TABLES })),
    listHistory: vi.fn(async () => ({ success: true, history: [] })),
    listScripts: vi.fn(async () => ({ success: true, scripts: [] })),
    listVirtualFks: vi.fn(async () => ({ success: true, vfks: [VFK] })),
  },
}))

// ONE context object for every render, not a fresh literal per call: the editor
// re-derives its schema loader from activeConnection's identity, so a new object
// each render puts it in a permanent fetch/render loop — which never settles,
// and a completion query that lands mid-reconfigure is aborted. The real
// provider hands out a stable value; a mock that does not is testing a loop.
vi.mock('../../src/contexts/SchemaContext', () => {
  const ctx = {
    activeConnection: { id: 1, name: 'shop', type: 'postgresql', database: 'shop' },
    toast: () => {},
    theme: 'light',
    setActiveTab: () => {},
  }
  return { useSchema: () => ctx }
})

import { api } from '../../src/utils/api'
import SqlEditor from '../../src/components/SqlEditor.jsx'

const view = () => EditorView.findFromDOM(document.querySelector('.cm-editor'))

async function mountEditor() {
  render(<SqlEditor />)
  // The explorer rendering a table means introspection has landed.
  await screen.findByText('orders')
  await waitFor(() => expect(api.listVirtualFks).toHaveBeenCalled())
}

/**
 * Type a statement and ask for completions at the caret, as Ctrl-Space does.
 *
 * The text change and the completion request are two separate acts on purpose:
 * the edit makes React re-render the editor's host, and a reconfigure that
 * lands mid-query aborts it — so the query is only started once the component
 * has settled.
 */
async function completionsFor(text) {
  const v = view()
  v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text }, selection: { anchor: text.length } })
  // Let the re-render the edit caused land before asking for completions.
  await new Promise((r) => setTimeout(r, 0))
  startCompletion(v)
  await waitFor(() => expect(currentCompletions(v.state).length).toBeGreaterThan(0))
  return currentCompletions(v.state)
}

const joinOptions = (list) => list.filter((o) => / · /.test(o.detail || ''))
const byLabel = (list, label) => joinOptions(list).find((o) => o.label === label)

afterEach(() => { cleanup(); localStorage.clear() })

describe('B38 — a virtual link is offered as a join, like a real foreign key', () => {
  it('offers the virtually-linked table after JOIN, marked virtual', async () => {
    await mountEditor()
    const list = await completionsFor('SELECT * FROM orders JOIN ')

    const virtual = byLabel(list, 'shippers')
    expect(virtual).toBeTruthy()
    // The user is being offered a relationship the DATABASE does not enforce.
    expect(virtual.detail).toMatch(/virtual link/)
    expect(virtual.detail).toContain('orders.shipper_code')
    // And it brings the ON clause with it — the point of completing here.
    expect(virtual.apply).toBe('shippers ON "orders"."shipper_code" = "shippers"."code"')
  })

  it('a real foreign key is offered the same way, and is NOT called virtual', async () => {
    await mountEditor()
    const list = await completionsFor('SELECT * FROM orders JOIN ')

    const real = byLabel(list, 'order_items')
    expect(real).toBeTruthy()
    expect(real.detail).toMatch(/foreign key/)
    expect(real.detail).not.toMatch(/virtual/)
    expect(real.apply).toBe('order_items ON "order_items"."order_id" = "orders"."id"')
  })

  it('an unrelated table gets no join suggestion — only the plain table list', async () => {
    await mountEditor()
    const list = await completionsFor('SELECT * FROM orders JOIN ')
    expect(byLabel(list, 'audit_log')).toBeUndefined()
    // It is still completable as a bare name; the editor did not lose that.
    expect(list.some((o) => o.label === 'audit_log')).toBe(true)
  })

  it('a table already in the FROM is not offered as a join onto itself', async () => {
    await mountEditor()
    const list = await completionsFor('SELECT * FROM orders JOIN shippers s JOIN ')
    expect(byLabel(list, 'shippers')).toBeUndefined()
  })

  it('away from a JOIN, table and keyword completion is untouched', async () => {
    await mountEditor()
    const list = await completionsFor('SELECT * FROM ord')
    expect(list.some((o) => o.label === 'orders')).toBe(true)
    expect(joinOptions(list)).toHaveLength(0)
  })

  it('a server with no /vfk route still mounts, and still completes real joins', async () => {
    api.listVirtualFks.mockRejectedValueOnce(new Error('404 /vfk'))
    await mountEditor()
    const list = await completionsFor('SELECT * FROM orders JOIN ')
    // No virtual links loaded, so only the enforced relationship is offered.
    expect(byLabel(list, 'order_items')).toBeTruthy()
    expect(byLabel(list, 'shippers')).toBeUndefined()
  })

  it('an api bundle without the method at all still mounts', async () => {
    const saved = api.listVirtualFks
    delete api.listVirtualFks
    try {
      render(<SqlEditor />)
      await screen.findByText('orders')
      const list = await completionsFor('SELECT * FROM orders JOIN ')
      expect(byLabel(list, 'order_items')).toBeTruthy()
    } finally {
      api.listVirtualFks = saved
    }
  })
})
