// Printing the diagram opens no new window (the desktop app refuses one) and asks to print once.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { listVirtualFks: vi.fn(async () => ({ success: true, vfks: [] })) } }))

import LiveDiagram from '../../src/components/LiveDiagram.jsx'
import { exportDiagramPDF } from '../../src/utils/diagramExport.js'
import { printDocument } from '../../src/utils/printDocument.js'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); document.body.innerHTML = '' })

// The page to be printed, and a spy on its print dialog.
function watchPrint() {
  const printed = []
  const append = document.body.appendChild.bind(document.body)
  vi.spyOn(document.body, 'appendChild').mockImplementation((el) => {
    append(el)
    if (el.tagName === 'IFRAME') el.contentWindow.print = () => printed.push(el.contentDocument.body.innerHTML)
    return el
  })
  return printed
}
const open = () => vi.spyOn(window, 'open').mockReturnValue(null)
const column = [{ name: 'id', type: 'int', isPk: true }]
const model = { database: 'd', engine: 'sqlite', schemas: [{ name: 'main', system: false, views: [], tables: [{ schema: 'main', name: 'orders', kind: 'table', columns: column, primaryKey: ['id'], foreignKeys: [], indices: [] }] }] }

describe('printing a diagram', () => {
  it('the live diagram prints from a hidden frame', async () => {
    const printed = watchPrint()
    const opened = open()
    render(<LiveDiagram model={model} toast={() => {}} connectionId={1} />)
    fireEvent.click(screen.getByTitle('Print, or save as PDF from the print dialog'))
    await vi.waitFor(() => expect(printed).toHaveLength(1))
    expect(printed[0]).toContain('orders')
    expect(opened).not.toHaveBeenCalled()
  })

  it('so does the PLC diagram PDF, and a second print replaces the first frame', async () => {
    const printed = watchPrint()
    const opened = open()
    const measurements = [{ id: 'line', label: 'Line', color: '#fff' }]
    const rows = [{ sub: 'line', key: 'speed', dtype: 'u16', itype: 'integer' }]
    expect(exportDiagramPDF(measurements, rows).success).toBe(true)
    await vi.waitFor(() => expect(printed).toHaveLength(1))
    printDocument('<p>again</p>')
    await vi.waitFor(() => expect(printed).toHaveLength(2))
    expect(document.querySelectorAll('iframe')).toHaveLength(1)
    expect(opened).not.toHaveBeenCalled()
  })
})
