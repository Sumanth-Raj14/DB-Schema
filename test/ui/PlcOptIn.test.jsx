import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import TableEditor from '../../src/components/TableEditor.jsx'

// The PLC editor is a separate world. It must not be what you meet on opening
// the app — it used to be whenever no connection was open — and it must be
// reachable and leavable in one click.
let lane = null
const setEditorLane = vi.fn((v) => { lane = v })
vi.mock('../../src/contexts/SchemaContext', () => ({
  useSchema: () => ({
    editorLane: lane,
    setEditorLane,
    activeConnection: null,          // the old default sent this straight to PLC
    rows: [], measurements: [], selectedSub: null, config: {},
    updateRow: () => {}, deleteRow: () => {}, duplicateRow: () => {}, moveRow: () => {}, addRow: () => {},
    setActiveModal: () => {}, setSelectedField: () => {}, toast: () => {},
    pendingChanges: 0, lastSavedTime: null,
  }),
}))
vi.mock('../../src/components/LiveTableEditor', () => ({ default: () => <div>live table editor</div> }))

afterEach(() => { cleanup(); lane = null; setEditorLane.mockClear() })

describe('PLC is opt-in', () => {
  it('opens on the database editor even with no connection', () => {
    render(<TableEditor />)
    expect(screen.getByText('live table editor')).toBeInTheDocument()
    expect(screen.getByText(/Editing database tables/i)).toBeInTheDocument()
  })

  it('offers one button to open the PLC model, and no always-on PLC pane', () => {
    render(<TableEditor />)
    const open = screen.getByRole('button', { name: /Open PLC model/i })
    fireEvent.click(open)
    expect(setEditorLane).toHaveBeenCalledWith('plc')
  })

  it('once open, it is clearly the PLC model and has a way back', () => {
    lane = 'plc'
    render(<TableEditor />)
    expect(screen.getByText(/PLC register model/i)).toBeInTheDocument()
    expect(screen.queryByText('live table editor')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Back to database tables/i }))
    expect(setEditorLane).toHaveBeenCalledWith('db')
  })
})
