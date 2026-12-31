import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

const paused = (line, extra = {}) => ({
  success: true, id: '7', state: 'paused', func: 100, line, source: '\nBEGIN\n  total := n;\n  RETURN total;\nEND',
  stack: [{ level: 0, name: 'f(integer)', func: 100, line, args: 'n=5' }],
  variables: [{ name: 'total', kind: 'local', type: 'integer', value: '5' }],
  breakpoints: [], notices: [], ...extra,
})

vi.mock('../../src/utils/api', () => ({
  api: {
    routineDebugInfo: vi.fn(async () => ({
      success: true,
      candidates: [{ oid: 100, kind: 'function', signature: 'n integer', template: 'n => NULL', source: '\nBEGIN\nEND', reason: null }],
    })),
    routineDebugStart: vi.fn(async () => paused(3)),
    routineDebugStep: vi.fn(async () => paused(4)),
    routineDebugBreakpoint: vi.fn(async (id, func, line) => paused(3, { breakpoints: [{ func, line }] })),
    routineDebugStop: vi.fn(async () => ({ success: true, id: '7', state: 'stopped', kept: false, partial: false, notices: [] })),
  },
}))

import { api } from '../../src/utils/api'
import RoutineDebugger from '../../src/components/RoutineDebugger.jsx'
import { registerPromptHost } from '../../src/utils/dialogs.js'
import SchemaTree from '../../src/components/SchemaTree.jsx'
import { buildRelationalSchema } from '../../src/utils/relationalModel.js'

const connection = { id: 1, name: 'shop', type: 'postgresql', database: 'shop' }
const open = (onClose = vi.fn()) => render(
  <RoutineDebugger connection={connection} database="shop" routine={{ schema: 'public', name: 'f' }} onClose={onClose} />,
)
const press = (name) => fireEvent.click(screen.getByRole('button', { name }))
async function startWith(args) {
  const box = await screen.findByLabelText('Arguments, written as in SQL')
  expect(box.value).toBe('n => NULL')
  fireEvent.change(box, { target: { value: args } })
  press(/start stepping/i)
  await screen.findByRole('toolbar')
}
const currentLine = () => document.querySelector('[aria-current="step"]').textContent

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => { cleanup() })

describe('stepping through a function', () => {
  it('is offered on a routine in the schema tree, only where the server can do it', async () => {
    const model = buildRelationalSchema({
      database: 'shop', schemas: ['public'], defaultSchema: 'public', tables: [],
      routines: [{ schema: 'public', name: 'f', type: 'FUNCTION', definition: '' }],
    })
    const pick = vi.fn()
    const { rerender } = render(<SchemaTree model={model} connectionName="shop" connectionId={1} onDebugRoutine={pick} toast={vi.fn()} />)
    fireEvent.click(screen.getByTitle('Expand all'))
    fireEvent.contextMenu(screen.getByText('f', { selector: 'span' }))
    press('Step through…')
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ schema: 'public', name: 'f' }))

    rerender(<SchemaTree model={model} connectionName="shop" connectionId={1} toast={vi.fn()} />)
    fireEvent.contextMenu(screen.getByText('f', { selector: 'span' }))
    expect(screen.queryByRole('button', { name: 'Step through…' })).toBeNull()
  })

  it('starts with the typed arguments, rolls back by default, and steps', async () => {
    open()
    await startWith('n => 5')
    expect(api.routineDebugStart).toHaveBeenCalledWith(expect.objectContaining({
      connectionId: 1, database: 'shop', schema: 'public', name: 'f', oid: 100, args: 'n => 5', keep: false,
    }))
    expect(currentLine()).toContain('total := n;')
    expect(screen.getByRole('table', { name: 'Variables' }).textContent).toContain('total')
    expect(screen.getByRole('table', { name: 'Call stack' }).textContent).toContain('f(integer)')

    press(/step over/i)
    await waitFor(() => expect(currentLine()).toContain('RETURN total;'))
    expect(api.routineDebugStep).toHaveBeenCalledWith('7', 'over')

    press('Breakpoint on line 4')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Breakpoint on line 4' }).getAttribute('aria-pressed')).toBe('true'))
    expect(api.routineDebugBreakpoint).toHaveBeenCalledWith('7', 100, 4, true)

    press('Stop')
    await screen.findByText(/Everything it changed was rolled back/)
    expect(api.routineDebugStop).toHaveBeenCalledWith('7')
  })

  it('ends the session when the window is closed', async () => {
    const { unmount } = open()
    await startWith('5')
    unmount()
    expect(api.routineDebugStop).toHaveBeenCalledWith('7')
  })

  it('can be stopped while a step is still running, and ignores the late answer', async () => {
    let answer
    api.routineDebugStep.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    open()
    await startWith('5')
    press(/continue/i)
    await screen.findByText('Running…')
    press('Stop')
    await screen.findByText(/Stopped before the end/)
    answer(paused(4))
    await new Promise((r) => { setTimeout(r, 0) })
    expect(screen.queryByRole('toolbar')).toBeNull()
  })

  it('shows how it ended when it finished just as Stop was pressed', async () => {
    let answer
    api.routineDebugStep.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    api.routineDebugStop.mockResolvedValueOnce({ success: false, code: 'ENDED', error: 'That debug session has ended.' })
    open()
    await startWith('5')
    press(/continue/i)
    await screen.findByText('Running…')
    press('Stop')
    await waitFor(() => expect(api.routineDebugStop).toHaveBeenCalled())
    answer({ success: true, id: '7', state: 'finished', kept: true, partial: false, error: null, rows: [], fields: [], notices: [] })
    await screen.findByText(/The changes were kept/)
  })

  it('starts nothing when the window was closed at the production question', async () => {
    let typed
    const unhost = registerPromptHost((q) => { typed = q.resolve })
    const view = render(
      <RoutineDebugger connection={{ ...connection, environment: 'production' }} database="shop" routine={{ schema: 'public', name: 'f' }} onClose={vi.fn()} />,
    )
    await screen.findByLabelText('Arguments, written as in SQL')
    press(/start stepping/i)
    await waitFor(() => expect(typed).toBeTruthy())
    view.unmount()
    typed('shop')
    await new Promise((r) => { setTimeout(r, 0) })
    expect(api.routineDebugStart).not.toHaveBeenCalled()
    unhost()
  })

  it('shows the server’s reason when it cannot be done', async () => {
    api.routineDebugInfo.mockResolvedValueOnce({ success: false, error: 'This database does not have the function debugger.' })
    open()
    expect((await screen.findByRole('alert')).textContent).toContain('does not have the function debugger')
  })
})
