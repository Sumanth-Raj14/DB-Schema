import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import PromptHost from '../../src/components/PromptHost.jsx'
import { askText, askConfirm, hasPromptHost } from '../../src/utils/dialogs.js'
import { confirmProduction } from '../../src/utils/environment.js'

// Electron does not implement window.prompt — it throws. Seven call sites used
// it, including the production guard, so in the packaged app the one check
// standing between a user and a production database failed instead of asking.
// These tests run the guard with window.prompt removed, which is what Electron
// effectively gives you.

afterEach(cleanup)

const PROD = { name: 'live-orders', environment: 'production' }

describe('the in-app prompt replaces window.prompt', () => {
  it('asks, and resolves with what was typed', async () => {
    render(<PromptHost />)
    const answer = askText({ title: 'Name this filter', confirmLabel: 'Save' })
    const input = await screen.findByRole('textbox')
    fireEvent.change(input, { target: { value: 'Open orders' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await answer).toBe('Open orders')
  })

  it('resolves null when cancelled, so callers keep their == null guard', async () => {
    render(<PromptHost />)
    const answer = askText({ title: 'Name this view' })
    await screen.findByRole('textbox')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await answer).toBeNull()
  })

  it('Enter accepts and Escape cancels', async () => {
    render(<PromptHost />)
    const a = askText({ title: 'Save script as' })
    const input = await screen.findByRole('textbox')
    fireEvent.change(input, { target: { value: 'Revenue' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(await a).toBe('Revenue')

    const b = askText({ title: 'Save script as' })
    const input2 = await screen.findByRole('textbox')
    fireEvent.keyDown(input2, { key: 'Escape' })
    expect(await b).toBeNull()
  })

  it('resolves null with no host mounted — a missing host can never approve', async () => {
    expect(hasPromptHost()).toBe(false)
    expect(await askText({ title: 'anything' })).toBeNull()
    expect(await askConfirm({ title: 'anything' })).toBe(false)
  })
})

describe('the production guard works where window.prompt does not exist', () => {
  it('does not call window.prompt at all', async () => {
    const spy = vi.spyOn(window, 'prompt').mockImplementation(() => {
      throw new Error('prompt() is and will not be supported')
    })
    render(<PromptHost />)
    const allowed = confirmProduction(PROD, 'apply 3 DDL statements')
    const input = await screen.findByRole('textbox')
    expect(screen.getByRole('dialog')).toHaveAttribute('aria-label', expect.stringMatching(/marked PRODUCTION/i))
    fireEvent.change(input, { target: { value: 'live-orders' } })
    fireEvent.click(screen.getByRole('button', { name: /proceed/i }))
    expect(await allowed).toBe(true)
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('refuses until the connection name is typed exactly', async () => {
    render(<PromptHost />)
    const allowed = confirmProduction(PROD, 'drop a table')
    const input = await screen.findByRole('textbox')
    const go = screen.getByRole('button', { name: /proceed/i })

    expect(go).toBeDisabled()                       // nothing typed
    fireEvent.change(input, { target: { value: 'live-order' } })
    expect(go).toBeDisabled()                       // near miss is still a miss
    fireEvent.change(input, { target: { value: 'LIVE-ORDERS' } })
    expect(go).toBeDisabled()                       // case matters
    fireEvent.change(input, { target: { value: 'live-orders' } })
    await waitFor(() => expect(go).toBeEnabled())
    fireEvent.click(go)
    expect(await allowed).toBe(true)
  })

  it('cancelling refuses the action', async () => {
    render(<PromptHost />)
    const allowed = confirmProduction(PROD, 'truncate orders')
    await screen.findByRole('textbox')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await allowed).toBe(false)
  })

  it('never interrupts a connection that is not marked production', async () => {
    render(<PromptHost />)
    for (const conn of [{ name: 'dev', environment: 'dev' }, { name: 'x', environment: '' }, {}]) {
      expect(await confirmProduction(conn, 'anything')).toBe(true)
    }
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
