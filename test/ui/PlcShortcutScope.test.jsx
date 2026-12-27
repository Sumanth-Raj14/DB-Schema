import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, cleanup, fireEvent } from '@testing-library/react'

// Ctrl+Z / Ctrl+Y / Ctrl+S at the window level drive the PLC MODEL's history.
// They used to fire on every tab and inside text fields, so Ctrl+Z on the live
// ERD — or in a dialog's input — silently reverted a PLC edit instead of the
// typing, and Ctrl+S on the Databases tab applied PLC changes.
const ctx = {
  activeTab: 'database', editorLane: null, activeModal: null,
  undo: vi.fn(), redo: vi.fn(), applyChanges: vi.fn(),
  setActiveTab: vi.fn(), setActiveModal: vi.fn(), toast: vi.fn(),
  measurements: [], rows: [], config: {}, selectedSub: null,
  discardChanges: vi.fn(), setSelectedSub: vi.fn(), theme: 'dark', toggleTheme: vi.fn(),
  activeConnection: null, pendingChanges: 0, toasts: [],
}
vi.mock('../../src/contexts/SchemaContext', () => ({
  useSchema: () => ctx,
  SchemaProvider: ({ children }) => children,
}))
// The chrome is irrelevant here; only the window key handler is under test.
// Each factory is inline: vi.mock is hoisted above any helper it would use.
vi.mock('../../src/components/Sidebar', () => ({ default: () => null }))
vi.mock('../../src/components/TopNav', () => ({ default: () => null }))
vi.mock('../../src/components/PropertiesPanel', () => ({ default: () => null }))
vi.mock('../../src/components/Modals', () => ({ default: () => null }))
vi.mock('../../src/components/CommandPalette', () => ({ default: () => null }))
vi.mock('../../src/components/Tour', () => ({ default: () => null }))
vi.mock('../../src/components/FeatureMapModal', () => ({ default: () => null }))
vi.mock('animejs', () => ({ default: Object.assign(() => {}, { stagger: () => 0 }) }))

const App = (await import('../../src/App.jsx')).default

const press = (key, init = {}) => fireEvent.keyDown(window, { key, ctrlKey: true, ...init })

beforeEach(() => {
  ctx.undo.mockClear(); ctx.redo.mockClear(); ctx.applyChanges.mockClear()
  ctx.activeTab = 'database'; ctx.editorLane = null
})
afterEach(cleanup)

describe('PLC history shortcuts are scoped to the PLC model', () => {
  it('Ctrl+Z on the Databases tab does NOT touch the PLC model', () => {
    render(<App />)
    press('z')
    expect(ctx.undo).not.toHaveBeenCalled()
  })

  it('Ctrl+Z while editing the PLC model does undo it', () => {
    ctx.activeTab = 'table'; ctx.editorLane = 'plc'
    render(<App />)
    press('z')
    expect(ctx.undo).toHaveBeenCalled()
  })

  it('Ctrl+Z in the DATABASE lane of the table editor leaves the PLC model alone', () => {
    ctx.activeTab = 'table'; ctx.editorLane = 'db'
    render(<App />)
    press('z')
    expect(ctx.undo).not.toHaveBeenCalled()
  })

  it('Ctrl+Z inside a text field never reverts a PLC edit — the field keeps its own undo', () => {
    ctx.activeTab = 'table'; ctx.editorLane = 'plc'
    render(<App />)
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true, bubbles: true })
    expect(ctx.undo).not.toHaveBeenCalled()
    input.remove()
  })

  it('Ctrl+Shift+Z and Ctrl+Y redo only in the PLC model', () => {
    ctx.activeTab = 'database'; ctx.editorLane = 'plc'   // right lane, wrong tab
    render(<App />)
    press('Z', { shiftKey: true })
    press('y')
    expect(ctx.redo).not.toHaveBeenCalled()
    cleanup()

    ctx.activeTab = 'diagram'
    render(<App />)
    press('Z', { shiftKey: true })
    expect(ctx.redo).toHaveBeenCalled()
  })

  it('Ctrl+S does not apply PLC changes from the Databases tab', () => {
    render(<App />)
    press('s')
    expect(ctx.applyChanges).not.toHaveBeenCalled()

    cleanup()
    ctx.activeTab = 'table'; ctx.editorLane = 'plc'
    render(<App />)
    press('s')
    expect(ctx.applyChanges).toHaveBeenCalled()
  })
})
