import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import ShortcutsModal from '../../src/components/ShortcutsModal.jsx'
import { useKeymap } from '../../src/hooks/useKeymap'
import { buildKeymap, loadOverrides, resolveCommand, chordFor, saveOverrides } from '../../src/utils/keymap'

beforeEach(() => localStorage.clear())
afterEach(cleanup)

const open = () => render(<ShortcutsModal close={() => {}} />)
const shown = (label) => screen.getByLabelText(`${label} shortcut`).textContent
const press = (init) => fireEvent.keyDown(window, { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init })

describe('ShortcutsModal', () => {
  it('is rendered from the keymap, not a hardcoded list', () => {
    open()
    expect(shown('Run query')).toBe('Ctrl+Enter')
    expect(shown('Explain plan')).toBe('Ctrl+Shift+Enter')
    expect(shown('Command palette')).toBe('Ctrl+K')
    expect(screen.getByLabelText('SQL editor shortcuts')).toBeInTheDocument()
  })

  it('Change captures the next chord and the remap is saved and takes effect', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Change Run query' }))
    expect(screen.getByText(/Press the new shortcut/)).toBeInTheDocument()
    press({ ctrlKey: true, key: 'r' })
    expect(shown('Run query')).toBe('Ctrl+R')
    expect(screen.getByText('· custom')).toBeInTheDocument()
    // What every consumer reads:
    const km = buildKeymap(loadOverrides())
    expect(resolveCommand(km, 'Mod+R', 'editor')).toBe('query.run')
    expect(resolveCommand(km, 'Mod+Enter', 'editor')).toBeNull()
  })

  it('the chord being recorded is not ALSO executed by the app', () => {
    const appHandler = vi.fn()
    window.addEventListener('keydown', appHandler)   // App / palette listen on the bubble phase
    try {
      open()
      fireEvent.click(screen.getByRole('button', { name: 'Change Command palette' }))
      press({ ctrlKey: true, key: 's' })
      expect(appHandler).not.toHaveBeenCalled()
    } finally { window.removeEventListener('keydown', appHandler) }
  })

  it('a bare modifier does not end the capture; Escape cancels it', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Change Format SQL' }))
    press({ ctrlKey: true, key: 'Control' })
    expect(screen.getByText(/Press the new shortcut/)).toBeInTheDocument()
    press({ key: 'Escape' })
    expect(screen.queryByText(/Press the new shortcut/)).toBeNull()
    expect(shown('Format SQL')).toBe('Ctrl+Shift+F')
  })

  it('taking a chord from another command asks first, and leaves that command unbound', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Change Redo' }))
    press({ ctrlKey: true, key: 'k' })
    const ask = screen.getByRole('alertdialog', { name: 'Shortcut already in use' })
    expect(ask.textContent).toMatch(/Ctrl\+K is already Command palette/)
    expect(shown('Redo')).toBe('Ctrl+Shift+Z')   // nothing changes until confirmed
    fireEvent.click(screen.getByRole('button', { name: 'Reassign' }))
    expect(shown('Redo')).toBe('Ctrl+K')
    expect(shown('Command palette')).toBe('unbound')
    expect(screen.queryByRole('alert')).toBeNull()   // no conflict left behind
  })

  it('"Keep both as they were" changes nothing', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Change Redo' }))
    press({ ctrlKey: true, key: 'k' })
    fireEvent.click(screen.getByRole('button', { name: 'Keep both as they were' }))
    expect(shown('Redo')).toBe('Ctrl+Shift+Z')
    expect(shown('Command palette')).toBe('Ctrl+K')
    expect(loadOverrides()).toEqual({})
  })

  it('a binding resets to its default, and Reset all clears every override', () => {
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Change Run query' }))
    press({ ctrlKey: true, key: 'r' })
    fireEvent.click(screen.getByRole('button', { name: 'Change Explain plan' }))
    press({ ctrlKey: true, key: 'e' })
    fireEvent.click(screen.getByRole('button', { name: 'Reset Run query' }))
    expect(shown('Run query')).toBe('Ctrl+Enter')
    expect(shown('Explain plan')).toBe('Ctrl+E')
    fireEvent.click(screen.getByRole('button', { name: 'Reset all' }))
    expect(shown('Explain plan')).toBe('Ctrl+Shift+Enter')
    expect(loadOverrides()).toEqual({})
  })

  it('a conflict already in storage is reported', () => {
    localStorage.setItem('bbf_keymap_overrides', JSON.stringify({ 'edit.undo': 'Mod+K' }))
    open()
    expect(screen.getByRole('alert').textContent).toMatch(/Ctrl\+K is bound to Undo and Command palette/)
  })
})

describe('useKeymap', () => {
  function Probe() {
    const km = useKeymap()
    return <span data-testid="run">{chordFor(km, 'query.run')}</span>
  }
  it('an already-mounted consumer picks up a remap without a reload', () => {
    render(<Probe />)
    expect(screen.getByTestId('run').textContent).toBe('Mod+Enter')
    act(() => { saveOverrides({ 'query.run': 'Mod+R' }) })
    expect(screen.getByTestId('run').textContent).toBe('Mod+R')
  })
})
