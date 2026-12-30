import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

// SqlEditor talks to the server and to the schema context on mount; neither is
// what this test is about, so both are stubbed and the component itself is the
// real one. Mounting it is the point: the bug this project keeps re-making is a
// feature whose component never gets mounted by any test, so a render-time
// throw ships green.
vi.mock('../../src/utils/api', () => ({
  api: {
    listDatabases: vi.fn(async () => ({ success: true, databases: ['shop'] })),
    introspectSchema: vi.fn(async () => ({ success: true, tables: TABLES })),
    listHistory: vi.fn(async () => ({ success: true, history: [] })),
    listScripts: vi.fn(async () => ({ success: true, scripts: [] })),
  },
}))

const toast = vi.fn()
vi.mock('../../src/contexts/SchemaContext', () => ({
  useSchema: () => ({
    activeConnection: { id: 1, name: 'shop', type: 'postgresql', database: 'shop' },
    toast,
    theme: 'light',
    setActiveTab: vi.fn(), setQueryResults: vi.fn(),
  }),
}))

import SqlEditor from '../../src/components/SqlEditor.jsx'
import SchemaTree from '../../src/components/SchemaTree.jsx'
import { buildRelationalSchema } from '../../src/utils/relationalModel.js'
import { DRAG_MIME, NO_RELATIONSHIP } from '../../src/utils/objectDrag.js'

const TABLES = [
  {
    schema: 'public',
    name: 'orders',
    columns: [{ name: 'id', type: 'integer', isPk: true }, { name: 'total', type: 'numeric' }],
    foreignKeys: [],
  },
  {
    schema: 'public',
    name: 'order_items',
    columns: [{ name: 'id', type: 'integer', isPk: true }, { name: 'order_id', type: 'integer' }],
    foreignKeys: [{ name: 'fk_oi', columns: ['order_id'], refSchema: 'public', refTable: 'orders', refColumns: ['id'] }],
  },
]

/** The DataTransfer jsdom does not implement: one bag, shared by both events. */
function dataTransferStub() {
  const store = {}
  return {
    store,
    get types() { return Object.keys(store) },
    setData(type, value) { store[type] = String(value) },
    getData(type) { return store[type] || '' },
    effectAllowed: 'none',
    dropEffect: 'none',
  }
}

const editorText = () => document.querySelector('.cm-content')?.textContent ?? ''
const row = (name) => screen.getByText(name, { selector: 'span' }).closest('div')
const dropZone = () => document.querySelector('[data-testid="editor-drop"]')

beforeEach(() => { toast.mockClear() })
afterEach(() => { cleanup(); localStorage.clear() })

async function mountEditor() {
  render(<SqlEditor />)
  await screen.findByText('orders')
  return screen.getByText('orders')
}

describe('B25 — dragging schema objects into the SQL editor', () => {
  it('mounts, and the explorer rows are draggable', async () => {
    await mountEditor()
    expect(row('orders').getAttribute('draggable')).toBe('true')
  })

  it('a drag over the editor shows that the drop will be accepted', async () => {
    await mountEditor()
    const dt = dataTransferStub()
    dt.setData(DRAG_MIME, '[]')
    expect(screen.queryByText('Drop to insert SQL')).toBeNull()
    fireEvent.dragOver(dropZone(), { dataTransfer: dt })
    expect(screen.getByText('Drop to insert SQL')).toBeTruthy()
  })

  it('a plain text drag is left to CodeMirror, not hijacked', async () => {
    await mountEditor()
    const dt = dataTransferStub()
    dt.setData('text/plain', 'some words being moved inside the document')
    fireEvent.dragOver(dropZone(), { dataTransfer: dt })
    expect(screen.queryByText('Drop to insert SQL')).toBeNull()
    fireEvent.drop(dropZone(), { dataTransfer: dt })
    // Still the empty document's placeholder: nothing was inserted, and in the
    // real app CodeMirror's own text-move is left to happen.
    expect(editorText()).not.toContain('SELECT')
    expect(editorText()).not.toContain('"')
  })

  it('dropping one table inserts a SELECT naming its columns', async () => {
    await mountEditor()
    const dt = dataTransferStub()
    fireEvent.dragStart(row('orders'), { dataTransfer: dt })
    fireEvent.drop(dropZone(), { dataTransfer: dt })

    await waitFor(() => expect(editorText()).toContain('SELECT'))
    const text = editorText()
    expect(text).toContain('"public"."orders"."total"')
    expect(text).toContain('FROM "public"."orders"')
    // Not SELECT * — naming the columns is the whole reason to drag the table.
    expect(text).not.toContain('SELECT *')
  })

  it('dropping two related tables joins them on the foreign key', async () => {
    await mountEditor()
    // Ctrl-click builds the multi-selection without expanding the rows.
    fireEvent.click(row('orders'), { ctrlKey: true })
    fireEvent.click(row('order_items'), { ctrlKey: true })
    expect(screen.getByText('2 selected')).toBeTruthy()

    const dt = dataTransferStub()
    fireEvent.dragStart(row('orders'), { dataTransfer: dt })
    expect(JSON.parse(dt.getData(DRAG_MIME))).toHaveLength(2)

    fireEvent.drop(dropZone(), { dataTransfer: dt })
    await waitFor(() => expect(editorText()).toContain('JOIN'))
    const text = editorText()
    expect(text).toContain('JOIN "public"."order_items" ON "public"."order_items"."order_id" = "public"."orders"."id"')
    // The failure this gate is about: a silent cross join over two large tables.
    expect(text).not.toContain(NO_RELATIONSHIP)
    expect(/FROM [^\n]*,/.test(text)).toBe(false)
  })

  it('unrelated objects still produce a join, marked for the user to finish', async () => {
    await mountEditor()
    const dt = dataTransferStub()
    // Two tables with no relationship between them, as another panel might send.
    dt.setData(DRAG_MIME, JSON.stringify([
      { type: 'table', schema: 'public', name: 'orders' },
      { type: 'table', schema: 'public', name: 'audit_log' },
    ]))
    fireEvent.drop(dropZone(), { dataTransfer: dt })
    await waitFor(() => expect(editorText()).toContain('JOIN'))
    expect(editorText()).toContain(NO_RELATIONSHIP)
  })

  it('a drop carrying only plain text is read as one object name', async () => {
    await mountEditor()
    const dt = dataTransferStub()
    // The host reported our type but delivered nothing under it — what some
    // Electron/browser combinations do across a window boundary.
    dt.setData(DRAG_MIME, '')
    dt.setData('text/plain', 'customers')
    fireEvent.drop(dropZone(), { dataTransfer: dt })
    await waitFor(() => expect(editorText()).toContain('customers'))
    expect(editorText()).toContain('FROM "customers"')
  })

  it('the selection can be added without dragging at all', async () => {
    await mountEditor()
    fireEvent.click(row('orders'), { ctrlKey: true })
    fireEvent.click(screen.getByRole('button', { name: 'Add SELECT' }))
    await waitFor(() => expect(editorText()).toContain('FROM "public"."orders"'))

    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }))
    expect(screen.queryByText('1 selected')).toBeNull()
  })

  it('dropping into a script already being written inserts names, not a statement', async () => {
    await mountEditor()
    const first = dataTransferStub()
    fireEvent.dragStart(row('orders'), { dataTransfer: first })
    fireEvent.drop(dropZone(), { dataTransfer: first })
    await waitFor(() => expect(editorText()).toContain('SELECT'))

    const second = dataTransferStub()
    fireEvent.dragStart(row('order_items'), { dataTransfer: second })
    fireEvent.drop(dropZone(), { dataTransfer: second })
    await waitFor(() => expect(editorText()).toContain('"public"."order_items"'))
    // One statement, with the second object inserted as a name inside it.
    expect(editorText().match(/SELECT/g)).toHaveLength(1)
  })
})

describe('B25 — the database explorer tree is a drag source too', () => {
  const model = buildRelationalSchema({ tables: [
    { schema: 'public', name: 'orders', type: 'TABLE', columns: [{ name: 'id', type: 'integer', isPk: true }], primaryKey: ['id'], foreignKeys: [], indices: [] },
    { schema: 'public', name: 'order_items', type: 'TABLE', columns: [{ name: 'order_id', type: 'integer' }], primaryKey: [], indices: [],
      foreignKeys: [{ name: 'fk_oi', columns: ['order_id'], refSchema: 'public', refTable: 'orders', refColumns: ['id'] }] },
  ] }, { engine: 'postgresql' })

  const mountTree = () => render(
    <SchemaTree model={model} connectionName="shop" connectionId={7} onShowInDiagram={vi.fn()} toast={toast} />,
  )

  it('a table row carries the same payload the editor accepts', async () => {
    mountTree()
    const dt = dataTransferStub()
    fireEvent.dragStart(row('orders'), { dataTransfer: dt })
    const payload = JSON.parse(dt.getData(DRAG_MIME))
    expect(payload).toEqual([expect.objectContaining({ type: 'table', schema: 'public', name: 'orders' })])
    // text/plain for anything that has never heard of this app.
    expect(dt.getData('text/plain')).toBe('"public"."orders"')
  })

  it('several rows can be selected and copied without dragging', async () => {
    mountTree()
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    fireEvent.click(row('orders'), { ctrlKey: true })
    fireEvent.click(row('order_items'), { ctrlKey: true })
    expect(screen.getByText('2 selected')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Copy SELECT/ }))
    await waitFor(() => expect(writeText).toHaveBeenCalled())
    expect(writeText.mock.calls[0][0]).toContain('JOIN "public"."order_items" ON')
  })
})
