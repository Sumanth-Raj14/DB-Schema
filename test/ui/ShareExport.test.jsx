import React from 'react'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

// The three export buttons under Share & collaborate, and what the JSON import
// does with each file they write.

let ctx
vi.mock('../../src/contexts/SchemaContext', () => ({ useSchema: () => ctx }))
const { default: Modals } = await import('../../src/components/Modals')

const measurements = [{ id: 'press', label: 'Press', regStart: 'D100', regEnd: 'D101', color: '#000' }]
const rows = [{ sub: 'press', reg: 'D100', off: 0, key: 'Force', dtype: 'f32', itype: 'float', w: '2W', pk: true, fk: '', nn: true, uq: false, def: '', tag: false, ai: false, chk: '', desc: 'Ram force' }]
const config = { bucket: 'plc', org: 'works', tags: 'plc_ip' }

function open(activeModal) {
  ctx = {
    activeModal, measurements, rows, config, SWATCHES: ['#000'],
    toast: vi.fn(), setRows: vi.fn(), setMeasurements: vi.fn(), setConfig: vi.fn(), setActiveModal: vi.fn(),
  }
  return render(<Modals />)
}

const read = (blob) => new Promise((done) => {
  const r = new FileReader()
  r.onload = () => done(r.result)
  r.readAsText(blob)
})

/** Press one export button and return the file it downloaded. */
async function download(button) {
  let blob; let name
  URL.createObjectURL = vi.fn((b) => { blob = b; return 'blob:x' })
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { name = this.download })
  open('collaboration')
  fireEvent.click(screen.getByRole('button', { name: 'Export' }))
  fireEvent.click(screen.getByRole('button', { name: button }))
  cleanup()
  return { text: await read(blob), name }
}

/** Paste a file into Import JSON, replace mode. */
function importText(text) {
  open('importJSON')
  fireEvent.click(screen.getByRole('button', { name: /^Replace/ }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Import' }))
}

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('Share & collaborate exports', () => {
  it('Full Backup holds tables, fields and config', async () => {
    const { text } = await download(/Full Backup/)
    expect(JSON.parse(text)).toEqual({ measurements, rows, config })
  })

  it('Minimal Export holds only the tables and field keys', async () => {
    const { text } = await download(/Minimal Export/)
    expect(JSON.parse(text)).toEqual({ measurements, rows: [{ sub: 'press', key: 'Force' }] })
  })

  it('the Minimal file imports with a type and a register on every field', async () => {
    const { text } = await download(/Minimal Export/)
    importText(text)
    const [imported] = ctx.setRows.mock.calls[0][0]
    expect(imported).toMatchObject({ sub: 'press', key: 'Force', dtype: 'u16', reg: '?' })
    expect(imported.id).toBeTruthy()
  })

  it('a full backup still imports unchanged', async () => {
    const { text } = await download(/Full Backup/)
    importText(text)
    expect(ctx.setRows.mock.calls[0][0][0]).toMatchObject(rows[0])
  })

  it('the documentation snapshot is a page to read that the import refuses', async () => {
    const { text, name } = await download(/Documentation Snapshot/)
    expect(name).toMatch(/\.html$/)
    expect(text).toContain('Force')
    importText(text)
    expect(ctx.setRows).not.toHaveBeenCalled()
    expect(ctx.toast).toHaveBeenCalledWith(expect.stringMatching(/^Import error/), 'error')
  })
})
