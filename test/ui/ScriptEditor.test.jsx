import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'

// Only runScript is faked: it is the one thing jsdom cannot do (no Web Worker).
// summarizeResult stays real, so these tests check the rendering the user
// actually gets rather than a stub's idea of it.
vi.mock('../../src/utils/scriptRuntime.js', async (importOriginal) => ({
  ...(await importOriginal()),
  runScript: vi.fn(),
}))
import { runScript } from '../../src/utils/scriptRuntime.js'
import { SCRIPT_TEMPLATES } from '../../src/utils/scriptTemplates.js'
import ScriptEditor from '../../src/components/ScriptEditor.jsx'
import Modals from '../../src/components/Modals.jsx'

const schema = vi.hoisted(() => ({ activeModal: null }))
vi.mock('../../src/contexts/SchemaContext', () => ({
  useSchema: () => ({ measurements: [], rows: [], config: {}, setActiveModal: () => {}, ...schema }),
}))

const ROWS = [{ tag: 'PUMP_1', area: 'north' }, { tag: 'VALVE_2', area: 'south' }]

beforeEach(() => { runScript.mockReset() })
afterEach(cleanup)

function open(rows = ROWS) {
  const onClose = vi.fn()
  render(<ScriptEditor rows={rows} onClose={onClose} />)
  return { onClose }
}

describe('ScriptEditor', () => {
  it('mounts with a runnable template already in the editor', () => {
    open()
    // Failure this catches: the component throwing on first render, which a
    // suite that never mounted it would never see.
    expect(screen.getByLabelText('Script').value).toBe(SCRIPT_TEMPLATES[0].code)
    expect(screen.getByRole('dialog', { name: 'Script editor' })).toBeInTheDocument()
  })

  it('says plainly that a script has no shell, no files and no network', () => {
    open()
    const note = screen.getByRole('note', { name: 'What a script can do' })
    expect(note.textContent).toMatch(/no shell, no files, no network/)
  })

  it('picking a template replaces the code with that template', () => {
    open()
    fireEvent.change(screen.getByLabelText('Template'), { target: { value: 'to-csv' } })
    expect(screen.getByLabelText('Script').value).toBe(SCRIPT_TEMPLATES.find((t) => t.id === 'to-csv').code)
  })

  it('runs the edited code against the rows on screen and renders the result rows', async () => {
    runScript.mockResolvedValue({ ok: true, value: [{ tag: 'PUMP_1' }], ms: 4 })
    open()
    fireEvent.change(screen.getByLabelText('Script'), { target: { value: 'return rows.slice(0, 1);' } })
    fireEvent.click(screen.getByRole('button', { name: /Run/ }))

    const table = await screen.findByLabelText('Result rows')
    expect(runScript).toHaveBeenCalledWith('return rows.slice(0, 1);', ROWS, { timeoutMs: 2000 })
    expect(within(table).getByText('PUMP_1')).toBeInTheDocument()
    expect(screen.getByLabelText('Script result').textContent).toMatch(/1 row in 4 ms/)
  })

  it('a runaway loop comes back as "stopped", not a frozen dialog', async () => {
    runScript.mockResolvedValue({ ok: false, timedOut: true, error: 'Script ran for longer than 2000 ms and was stopped.', ms: 2001 })
    open()
    fireEvent.click(screen.getByRole('button', { name: /Run/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/longer than 2000 ms and was stopped/)
    // The Run button must come back, or the dialog is dead after one bad script.
    expect(screen.getByRole('button', { name: /Run/ })).not.toBeDisabled()
  })

  it('surfaces a script error with the line it came from', async () => {
    runScript.mockResolvedValue({ ok: false, error: 'Unexpected token ;', line: 3, ms: 1 })
    open()
    fireEvent.click(screen.getByRole('button', { name: /Run/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Unexpected token ; \(line 3\)/)
  })

  it('a return value that cannot leave the sandbox says so instead of showing nothing', async () => {
    runScript.mockResolvedValue({ ok: true, unserialisable: true, text: 'function () {}', ms: 2 })
    open()
    fireEvent.click(screen.getByRole('button', { name: /Run/ }))
    const result = await screen.findByLabelText('Script result')
    expect(result.textContent).toMatch(/cannot leave the sandbox/)
  })

  it('an environment with no Web Worker reports that, rather than appearing to run', async () => {
    runScript.mockResolvedValue({ ok: false, error: 'Script runner unavailable: Web Workers are not available here', ms: 0 })
    open()
    fireEvent.click(screen.getByRole('button', { name: /Run/ }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Script runner unavailable/)
  })

  it('a script returning nothing is reported as nothing, not as an empty table', async () => {
    runScript.mockResolvedValue({ ok: true, value: undefined, ms: 1 })
    open()
    fireEvent.click(screen.getByRole('button', { name: /Run/ }))
    const result = await screen.findByLabelText('Script result')
    expect(result.textContent).toMatch(/returned nothing/)
    expect(screen.queryByLabelText('Result rows')).toBeNull()
  })

  it('closes on the close button', () => {
    const { onClose } = open()
    fireEvent.click(screen.getByLabelText('Close'))
    expect(onClose).toHaveBeenCalled()
  })

  it('an empty result set still mounts and still runs', async () => {
    runScript.mockResolvedValue({ ok: true, value: [], ms: 1 })
    open([])
    expect(screen.getByRole('dialog', { name: 'Script editor' }).textContent).toMatch(/Rows from the PLC model.*: 0\./)
    fireEvent.click(screen.getByRole('button', { name: /Run/ }))
    expect((await screen.findByLabelText('Script result')).textContent).toMatch(/0 rows in 1 ms/)
  })
})

describe('the shared window host', () => {
  it.each(['scriptEditor', 'workspaces', 'pgObjects', 'somethingAddedLater'])('puts no layer of its own over %s', (id) => {
    // An empty blurred layer lay over the script editor: unreadable, and the
    // first click closed it.
    schema.activeModal = id
    expect(render(<Modals />).container).toBeEmptyDOMElement()
  })

  it('still opens its own windows', () => {
    schema.activeModal = 'validator'
    render(<Modals />)
    expect(screen.getByText(/Schema Validation/)).toBeInTheDocument()
  })
})
