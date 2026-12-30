import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, createEvent, waitFor } from '@testing-library/react'

// Gate B37: the ERD is a drop target for tables dragged out of the schema tree.
// The component is MOUNTED and a real drag/drop sequence is dispatched on it —
// the bug this repo keeps re-making is a feature whose component no test ever
// mounts, so a render-time throw ships green.

vi.mock('../../src/utils/api', () => ({
  api: { listVirtualFks: vi.fn(async () => ({ success: true, vfks: [] })) },
}))

import LiveDiagram from '../../src/components/LiveDiagram.jsx'
import { DRAG_MIME, serializeSelection } from '../../src/utils/objectDrag.js'
import { nodeId } from '../../src/utils/erdLayout.js'

const tbl = (schema, name) => ({
  schema, name, kind: 'table', columns: [{ name: 'id', type: 'int', isPk: true }],
  primaryKey: ['id'], foreignKeys: [], indices: [],
})

const model = {
  database: 'shop',
  engine: 'postgresql',
  schemas: [
    { name: 'public', system: false, tables: [tbl('public', 'orders'), tbl('public', 'customers')], views: [] },
    { name: 'audit', system: false, tables: [tbl('audit', 'audit_log')], views: [] },
  ],
}

const META_KEY = 'erd_meta:postgresql:shop:public'
const POS_KEY = 'erd_pos:postgresql:shop:public'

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

const dropZone = () => document.querySelector('[data-testid="diagram-drop"]')
const table = (schema, name) => ({ type: 'table', schema, name })
const payload = (...items) => {
  const dt = dataTransferStub()
  dt.setData(DRAG_MIME, serializeSelection(items))
  return dt
}

/**
 * Drop AT a point. jsdom has no DragEvent, so testing-library builds a plain
 * Event and silently drops clientX/clientY from the init — the coordinates the
 * drop position is computed from have to be defined onto the event by hand.
 */
function dropAt(dt, x, y) {
  const ev = createEvent.drop(dropZone(), { dataTransfer: dt })
  Object.defineProperty(ev, 'clientX', { value: x })
  Object.defineProperty(ev, 'clientY', { value: y })
  fireEvent(dropZone(), ev)
}

const toast = vi.fn()
const draw = () => render(<LiveDiagram model={model} toast={toast} connectionId={1} />)

/** A saved view is the only thing that can hide a table of the open schema. */
function saveViewShowing(names) {
  localStorage.setItem(META_KEY, JSON.stringify({
    notes: [],
    colors: {},
    views: { Billing: { tables: names.map((n) => nodeId('public', n)), overrides: {}, colors: {}, notes: [] } },
  }))
}

function openView() {
  fireEvent.click(screen.getByRole('button', { name: /Views/ }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Billing' }))
}

const savedView = () => JSON.parse(localStorage.getItem(META_KEY)).views.Billing
// The world canvas is the viewport's first child; its transform IS the pan/zoom.
const canvasTransform = () => dropZone().firstElementChild.style.transform

beforeEach(() => { toast.mockClear() })
afterEach(() => { cleanup(); localStorage.clear() })

describe('B37 — dropping tables onto the ER diagram', () => {
  it('a drag carrying our payload shows that the drop will be accepted', () => {
    draw()
    expect(screen.queryByText('Drop to add to the diagram')).toBeNull()
    fireEvent.dragOver(dropZone(), { dataTransfer: payload(table('public', 'orders')) })
    expect(screen.getByText('Drop to add to the diagram')).toBeTruthy()
  })

  it('an ordinary text drag is left to the browser, not swallowed', () => {
    draw()
    const dt = dataTransferStub()
    dt.setData('text/plain', 'some words from another window')
    fireEvent.dragOver(dropZone(), { dataTransfer: dt })
    expect(screen.queryByText('Drop to add to the diagram')).toBeNull()
    // Not preventDefault'ed, so the browser's own handling still applies.
    const ev = createEvent.drop(dropZone(), { dataTransfer: dt })
    fireEvent(dropZone(), ev)
    expect(ev.defaultPrevented).toBe(false)
    expect(toast).not.toHaveBeenCalled()
  })

  it('a table hidden by the active view is added to it, at the drop position', async () => {
    saveViewShowing(['orders'])
    draw()
    openView()
    await waitFor(() => expect(screen.queryByText('customers')).toBeNull())

    dropAt(payload(table('public', 'customers')), 300, 200)

    await screen.findByText('customers')
    expect(savedView().tables).toContain(nodeId('public', 'customers'))
    // Placed where it was let go, not wherever auto-layout would have put it.
    const at = savedView().overrides[nodeId('public', 'customers')]
    expect(Number.isFinite(at.x) && Number.isFinite(at.y)).toBe(true)
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Added 1 table/), 'success')
  })

  it('several tables dropped together do not stack on one spot', async () => {
    saveViewShowing([])
    draw()
    openView()

    dropAt(payload(table('public', 'orders'), table('public', 'customers')), 120, 90)

    await screen.findByText('customers')
    const { overrides } = savedView()
    const a = overrides[nodeId('public', 'orders')]
    const b = overrides[nodeId('public', 'customers')]
    expect(Number.isFinite(a.x) && Number.isFinite(b.x)).toBe(true)
    expect(a.x === b.x && a.y === b.y).toBe(false)
  })

  it('dropping a table already on the canvas brings it into view, it does not duplicate it', async () => {
    draw()
    // Nothing is hidden: every table of the schema is already drawn.
    const before = screen.getAllByText('orders').length
    // Let the first-render framing settle, so the pan below moved because of
    // the drop and not because the diagram was still framing itself.
    await waitFor(() => expect(canvasTransform()).toMatch(/translate/))
    const framed = canvasTransform()

    dropAt(payload(table('public', 'orders')), 200, 150)

    // Centred on the table that was dropped — the whole point of dropping one
    // that is already there — and still exactly one of it.
    await waitFor(() => expect(canvasTransform()).not.toBe(framed))
    expect(screen.getAllByText('orders').length).toBe(before)
    // Nothing was "added": no view write, no layout override, no added toast.
    expect(toast).not.toHaveBeenCalled()
    expect(localStorage.getItem(POS_KEY)).toBeNull()
  })

  it('a dragged column counts as its table', async () => {
    saveViewShowing(['orders'])
    draw()
    openView()
    await waitFor(() => expect(screen.queryByText('customers')).toBeNull())

    dropAt(payload({ type: 'column', name: 'id', table: 'customers', schema: 'public' }), 80, 80)
    await screen.findByText('customers')
  })

  it('a table from another schema switches the diagram to that schema', async () => {
    draw()
    expect(screen.queryByText('audit_log')).toBeNull()
    dropAt(payload(table('audit', 'audit_log')), 100, 100)
    await screen.findByText('audit_log')
  })

  it('a name this database does not have says so instead of failing silently', () => {
    draw()
    dropAt(payload(table('public', 'nope')), 10, 10)
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('nope'), 'error')
  })
})

describe('undo right after a toolbar button', () => {
  it('still takes back the last layout change while the toolbar has the focus', async () => {
    const model = { database: 'd', engine: 'sqlite', schemas: [{ name: 'main', system: false, tables: [tbl('main', 'a'), tbl('main', 'b')], views: [] }] }
    render(<LiveDiagram model={model} toast={() => {}} connectionId={1} />)
    const undo = screen.getByTitle(/^Undo/)
    fireEvent.click(screen.getByTitle('Pack every table into a grid'))
    await vi.waitFor(() => expect(undo.disabled).toBe(false))
    const button = screen.getByTitle('Zoom out')
    button.focus()
    fireEvent.keyDown(button, { key: 'z', ctrlKey: true })
    await vi.waitFor(() => expect(undo.disabled).toBe(true))
  })
})
