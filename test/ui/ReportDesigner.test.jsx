import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, createEvent, within, waitFor } from '@testing-library/react'

// Gates B39 (the visual report designer), B40 (report data sources and their
// run log), B41 (printer logging) and B42 (the render profile).
// Everything here is MOUNTED and driven through the DOM: real drag/drop event
// sequences, a real Save whose bytes are read back, a real file Open. The
// failure this repo keeps repeating is a feature no test ever renders.

vi.mock('../../src/utils/exportUtils.js', () => ({ downloadBlob: vi.fn() }))
// No server here: the data-source tests answer the api calls themselves.
vi.mock('../../src/utils/api.js', () => ({
  api: { getConnections: vi.fn(), executeQuery: vi.fn(), mongoOp: vi.fn() },
}))
// jsdom has no Web Worker. The sandbox itself is proven on a real thread in
// test/reportScripts.test.mjs; here the script is evaluated in place so the
// designer's own wiring — script, rows, preview, run log — runs for real.
vi.mock('../../src/utils/scriptRuntime.js', async (importOriginal) => ({
  ...(await importOriginal()),
  runScript: async (code, input) => {
    try { return { ok: true, value: new Function('rows', code)(input), ms: 1 } }
    catch (e) { return { ok: false, error: e.message, ms: 1 } }
  },
}))
import { downloadBlob } from '../../src/utils/exportUtils.js'
import { api } from '../../src/utils/api.js'
import ReportDesigner from '../../src/components/ReportDesigner.jsx'
import ReportModal from '../../src/components/ReportModal.jsx'
import { createReport, createControl, createPart, parseReport, serializeReport, LIMITS } from '../../src/utils/reportModel.js'
import { PRINT_LOG_KEY } from '../../src/utils/printLog.js'
import { registerPromptHost } from '../../src/utils/dialogs.js'

const columns = ['item', 'qty']
const rows = [{ item: 'Bolt', qty: 3 }, { item: 'Nut', qty: 12 }]

/** The DataTransfer jsdom does not implement: one bag shared by dragstart, dragover and drop. */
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

/** jsdom has no DragEvent, so clientX/Y must be defined onto the event by hand. */
function dropAt(target, dt, x, y) {
  const ev = createEvent.drop(target, { dataTransfer: dt })
  Object.defineProperty(ev, 'clientX', { value: x })
  Object.defineProperty(ev, 'clientY', { value: y })
  fireEvent(target, ev)
  return ev
}

/** Drag `source` and drop it on `target` at (x, y): dragstart → dragover → drop, sharing one DataTransfer. */
function dragDrop(source, target, x = 0, y = 0) {
  const dt = dataTransferStub()
  fireEvent.dragStart(source, { dataTransfer: dt })
  const over = createEvent.dragOver(target, { dataTransfer: dt })
  fireEvent(target, over)
  const drop = dropAt(target, dt, x, y)
  return { dt, over, drop }
}

const blobText = (b) => new Promise((resolve) => {
  const r = new FileReader()
  r.onload = () => resolve(r.result)
  r.readAsText(b)
})

const designer = () => screen.getByRole('dialog', { name: 'Report designer' })
const canvas = () => screen.getByTestId('report-canvas')
const status = () => within(designer()).getByRole('status')
const tabNames = () => within(designer()).getAllByRole('tab').map((t) => t.firstChild.textContent)

function openDesigner(props = {}) {
  const onClose = vi.fn()
  const onPrint = vi.fn()
  render(<ReportDesigner columns={columns} rows={rows} onClose={onClose} onPrint={onPrint} {...props} />)
  return { onClose, onPrint }
}

/** Put the active part's canvas on the Detail part (createReport's middle tab). */
function goToDetail() {
  fireEvent.click(within(designer()).getByRole('tab', { name: /^Detail/ }))
}

async function chooseFile(text) {
  const file = new File([text], 'layout.report.json', { type: 'application/json' })
  fireEvent.change(screen.getByLabelText('Report definition file'), { target: { files: [file] } })
}

const previewHtml = () => screen.getByTitle('Designed report preview').getAttribute('srcdoc')

/**
 * Report whether `input.value = ''` ran. A browser fires no change event for
 * the file that is already chosen, and jsdom cannot show that, so the reset
 * itself is what is observed.
 */
function watchValueReset(input) {
  const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  let reset = false
  Object.defineProperty(input, 'value', {
    configurable: true,
    get() { return proto.get.call(this) },
    set(v) { if (v === '') reset = true; proto.set.call(this, v) },
  })
  return () => reset
}

beforeEach(() => { downloadBlob.mockReset() })
afterEach(() => { cleanup(); localStorage.clear(); delete window.electronAPI })

describe('B39 — the visual report designer', () => {
  it('a result field dragged onto the canvas becomes a field control bound to that column, at the drop point', async () => {
    openDesigner()
    goToDetail()
    const { over, drop } = dragDrop(screen.getByRole('button', { name: 'qty' }), canvas(), 40, 6)
    expect(over.defaultPrevented).toBe(true)     // the canvas accepts it
    expect(drop.defaultPrevented).toBe(true)

    const ctl = within(canvas()).getByRole('button', { name: 'Field [qty]' })
    expect(ctl.style.left).toBe('40px')
    expect(ctl.style.top).toBe('6px')
    // Dropped and selected: its properties show the binding.
    expect(screen.getByLabelText(/^Field \(column/).value).toBe('qty')

    // The live preview renders the bound value for every row.
    await waitFor(() => {
      const html = screen.getByTitle('Designed report preview').getAttribute('srcdoc')
      expect(html).toContain('>3<')
      expect(html).toContain('>12<')
    })
  })

  it('a palette control dropped on the canvas is created at the drop point; a foreign drag is ignored', () => {
    openDesigner()
    goToDetail()
    dragDrop(screen.getByRole('button', { name: 'Box' }), canvas(), 100, 2)
    expect(within(canvas()).getByRole('button', { name: 'Box' }).style.left).toBe('100px')

    const dt = dataTransferStub()
    dt.setData('text/plain', 'words from another window')
    const over = createEvent.dragOver(canvas(), { dataTransfer: dt })
    fireEvent(canvas(), over)
    expect(over.defaultPrevented).toBe(false)
    expect(dropAt(canvas(), dt, 5, 5).defaultPrevented).toBe(false)
    expect(within(canvas()).getAllByRole('button')).toHaveLength(1)
  })

  it('palette and fields also work without a mouse: clicking adds the control', () => {
    openDesigner()
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    fireEvent.click(screen.getByRole('button', { name: 'Text' }))
    expect(within(canvas()).getByRole('button', { name: 'Field [item]' })).toBeInTheDocument()
    expect(within(canvas()).getByRole('button', { name: 'Text Text' })).toBeInTheDocument()
  })

  it('a dragged control moves within its part', () => {
    openDesigner()
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    const ctl = within(canvas()).getByRole('button', { name: 'Field [item]' })
    dragDrop(ctl, canvas(), 200, 8)
    expect(within(canvas()).getByRole('button', { name: 'Field [item]' }).style.left).toBe('200px')
    // The keyboard nudge is the non-mouse way to do the same.
    fireEvent.keyDown(within(canvas()).getByRole('button', { name: 'Field [item]' }), { key: 'ArrowRight', shiftKey: true })
    expect(within(canvas()).getByRole('button', { name: 'Field [item]' }).style.left).toBe('210px')
  })

  it('selecting a control edits geometry, rotation, colours, opacities, justify and fill-in', async () => {
    openDesigner()
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    const set = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
    set('Width', '300')
    set('Rotation°', '90')
    set('Text colour', '#ff0000')
    set('Background', 'yellow')
    set('Text opacity', '0.5')
    set('Border opacity', '0.25')
    set('Align', 'justify')
    set('Fill-in character', '.')
    const ctl = within(canvas()).getByRole('button', { name: 'Field [item]' })
    expect(ctl.style.width).toBe('300px')
    expect(ctl.style.transform).toBe('rotate(90deg)')
    expect(ctl.style.textAlign).toBe('justify')
    await waitFor(() => {
      const html = screen.getByTitle('Designed report preview').getAttribute('srcdoc')
      expect(html).toContain('text-align:justify;text-align-last:justify;opacity:0.5')
      expect(html).toContain('class="lead"')      // the fill-in leader
      expect(html).toContain('color:#ff0000')
    })
  })

  it('right-click converts a control and says which properties were dropped', () => {
    openDesigner()
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'qty' }))
    fireEvent.contextMenu(within(canvas()).getByRole('button', { name: 'Field [qty]' }), { clientX: 50, clientY: 50 })
    const menu = screen.getByRole('menu', { name: 'Control menu' })
    // The current type is not offered.
    expect(within(menu).queryByRole('menuitem', { name: 'Field' })).toBeNull()
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Box' }))

    expect(screen.queryByRole('menu')).toBeNull()
    expect(within(canvas()).getByRole('button', { name: 'Box' })).toBeInTheDocument()
    expect(status().textContent).toMatch(/Converted to Box\. Dropped: field \(was "qty"\), aggregate, fillIn\./)
  })

  it('conditional styles are edited per control and reach the render', async () => {
    openDesigner()
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'qty' }))
    fireEvent.click(screen.getByRole('button', { name: /Add condition/ }))
    const cond = screen.getByRole('group', { name: 'If' })
    fireEvent.change(within(cond).getByLabelText('Field'), { target: { value: 'qty' } })
    fireEvent.change(within(cond).getByLabelText('Is'), { target: { value: 'gt' } })
    fireEvent.change(within(cond).getByLabelText('Value'), { target: { value: '10' } })
    fireEvent.change(within(cond).getByLabelText('Then text colour'), { target: { value: '#00ff00' } })
    fireEvent.change(within(cond).getByLabelText('Then bold'), { target: { value: 'true' } })
    await waitFor(() => {
      const html = screen.getByTitle('Designed report preview').getAttribute('srcdoc')
      // Only the row with qty 12 matches.
      expect(html.match(/color:#00ff00/g)).toHaveLength(1)
      expect(html).toContain('font-weight:700')
    })
  })

  it('part tabs reorder by dragging and by Alt+arrow', () => {
    openDesigner()
    expect(tabNames()).toEqual(['Page header', 'Detail', 'Page footer'])
    const [header, , footer] = within(designer()).getAllByRole('tab')
    const dt = dataTransferStub()
    fireEvent.dragStart(header, { dataTransfer: dt })
    const over = createEvent.dragOver(footer, { dataTransfer: dt })
    fireEvent(footer, over)
    expect(over.defaultPrevented).toBe(true)
    fireEvent.drop(footer, { dataTransfer: dt })
    expect(tabNames()).toEqual(['Detail', 'Page footer', 'Page header'])

    const detail = within(designer()).getByRole('tab', { name: /^Detail/ })
    fireEvent.keyDown(detail, { key: 'ArrowRight', altKey: true })
    expect(tabNames()).toEqual(['Page footer', 'Detail', 'Page header'])
    expect(document.activeElement).toBe(within(designer()).getByRole('tab', { name: /^Detail/ }))
    expect(status().textContent).toMatch(/Moved "Detail" to position 2 of 3/)
  })

  it('a second page header is refused, and a removed part comes back with Undo', () => {
    openDesigner()
    fireEvent.change(screen.getByLabelText('New part kind'), { target: { value: 'header' } })
    fireEvent.click(screen.getByRole('button', { name: /Add part/ }))
    expect(status().textContent).toMatch(/only one page header/)
    expect(tabNames()).toHaveLength(3)

    fireEvent.change(screen.getByLabelText('New part kind'), { target: { value: 'lastPageFooter' } })
    fireEvent.click(screen.getByRole('button', { name: /Add part/ }))
    expect(tabNames()).toEqual(['Page header', 'Detail', 'Page footer', 'Last page footer'])
    fireEvent.click(screen.getByRole('button', { name: /Remove part/ }))
    expect(tabNames()).toHaveLength(3)
    fireEvent.click(screen.getByRole('button', { name: /Undo/ }))
    expect(tabNames()).toHaveLength(4)
  })

  it('parameters: multi-select copy, paste and delete', () => {
    openDesigner()
    const add = screen.getByRole('button', { name: 'Add parameter' })
    fireEvent.click(add)
    fireEvent.click(add)
    fireEvent.click(add)
    const names = () => within(screen.getByRole('region', { name: 'Parameters' }))
      .queryAllByLabelText(/^Name of parameter/).map((i) => i.value)
    expect(names()).toEqual(['param', 'param2', 'param3'])

    fireEvent.click(screen.getByLabelText('Select param'))
    fireEvent.click(screen.getByLabelText('Select param3'))
    fireEvent.click(screen.getByRole('button', { name: 'Copy parameters' }))
    fireEvent.click(screen.getByRole('button', { name: 'Paste parameters' }))
    expect(names()).toEqual(['param', 'param_copy', 'param2', 'param3', 'param3_copy'])
    expect(status().textContent).toBe('Pasted 2 parameters.')

    // The selection still names the originals; delete takes both at once.
    fireEvent.click(screen.getByRole('button', { name: 'Delete parameters' }))
    expect(names()).toEqual(['param_copy', 'param2', 'param3_copy'])
  })

  it('watermark and labels mode are switched on from the report settings and reach the render', async () => {
    openDesigner()
    fireEvent.click(screen.getByLabelText('Watermark'))
    fireEvent.change(screen.getByLabelText('Watermark text'), { target: { value: 'COPY' } })
    fireEvent.click(screen.getByLabelText('Labels mode'))
    fireEvent.change(screen.getByLabelText('Columns'), { target: { value: '2' } })
    await waitFor(() => {
      const html = screen.getByTitle('Designed report preview').getAttribute('srcdoc')
      expect(html).toContain('>COPY</div>')
      expect(html).toContain('class="cell"')       // labels, not bands
    })
  })

  it('Save writes the definition; Open reads it back; a bad file changes nothing', async () => {
    openDesigner()
    goToDetail()
    fireEvent.change(screen.getByLabelText('Report title'), { target: { value: 'Stock list' } })
    dragDrop(screen.getByRole('button', { name: 'qty' }), canvas(), 30, 4)
    fireEvent.click(screen.getByRole('button', { name: 'Add parameter' }))

    fireEvent.click(screen.getByRole('button', { name: /^Save/ }))
    expect(downloadBlob).toHaveBeenCalledTimes(1)
    const [blob, name] = downloadBlob.mock.calls[0]
    expect(name).toBe('Stock_list.report.json')
    const saved = await blobText(blob)
    const parsed = parseReport(saved)
    expect(parsed.errors).toEqual([])
    expect(parsed.report.title).toBe('Stock list')
    expect(parsed.report.parameters.map((p) => p.name)).toEqual(['param'])

    // Change the design, then open the saved file: the saved design comes back.
    fireEvent.click(within(canvas()).getByRole('button', { name: 'Field [qty]' }))
    fireEvent.click(screen.getByRole('button', { name: /^Delete$/ }))
    fireEvent.change(screen.getByLabelText('Report title'), { target: { value: 'Changed' } })
    expect(within(canvas()).queryByRole('button', { name: 'Field [qty]' })).toBeNull()

    await chooseFile(saved)
    await waitFor(() => expect(screen.getByLabelText('Report title').value).toBe('Stock list'))
    goToDetail()
    expect(within(canvas()).getByRole('button', { name: 'Field [qty]' }).style.left).toBe('30px')
    expect(status().textContent).toMatch(/Opened "Stock list"/)

    // A file that fails validation shows why and leaves the design alone.
    const bad = JSON.parse(saved)
    bad.parts[1].controls[0].foreground = 'url(javascript:alert(1))'
    bad.page.margin = 999
    await chooseFile(JSON.stringify(bad))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/not opened; the current design is unchanged/)
    expect(alert.textContent).toMatch(/report\.page\.margin: must be a number from 0 to 100/)
    expect(alert.textContent).toMatch(/foreground: must be a colour/)
    expect(screen.getByLabelText('Report title').value).toBe('Stock list')
    expect(within(canvas()).getByRole('button', { name: 'Field [qty]' })).toBeInTheDocument()

    // Not JSON at all: same promise.
    await chooseFile('{nope')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/not valid JSON/))
    expect(screen.getByLabelText('Report title').value).toBe('Stock list')
  })

  it('Save refuses a definition that would not open again, and lists the problems', () => {
    openDesigner()
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    fireEvent.change(screen.getByLabelText('Text colour'), { target: { value: 'not a colour!' } })
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }))
    expect(downloadBlob).not.toHaveBeenCalled()
    expect(status().textContent).toMatch(/Fix the 1 problem first/)
    expect(screen.getByRole('list', { name: 'Problems' }).textContent).toMatch(/foreground: must be a colour/)
  })

  it('starts from a given definition and hands the current one back on close and print', () => {
    const def = createReport({ title: 'Given' })
    def.parts[1].controls.push(createControl('field', { field: 'item' }))
    const { onClose, onPrint } = openDesigner({ initial: parseReport(serializeReport(def)).report, initialNotice: 'hello' })
    expect(status().textContent).toBe('hello')
    goToDetail()
    expect(within(canvas()).getByRole('button', { name: 'Field [item]' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /^Print$/ }))
    const [html, options, title] = onPrint.mock.calls[0]
    expect(html).toContain('>Bolt<')
    expect(html).toContain('>Nut<')
    expect(options).toMatchObject({ source: 'designer', pageSize: 'A4', orientation: 'portrait', rows: 2, truncated: false })
    expect(title).toBe('Given')     // so the print log names the designed report

    fireEvent.keyDown(designer(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onClose.mock.calls[0][0].title).toBe('Given')
  })
})

describe('B39 — designer guards', () => {
  it('parameter selection is per row: two rows sharing a name are ticked and deleted separately', () => {
    openDesigner()
    const add = screen.getByRole('button', { name: 'Add parameter' })
    fireEvent.click(add)
    fireEvent.click(add)
    const names = () => within(screen.getByRole('region', { name: 'Parameters' }))
      .queryAllByLabelText(/^Name of parameter/).map((i) => i.value)
    // Mid-edit, the second row is renamed onto the first one's name.
    fireEvent.change(screen.getByLabelText('Name of parameter 2'), { target: { value: 'param' } })
    expect(names()).toEqual(['param', 'param'])

    fireEvent.click(screen.getAllByLabelText('Select param')[0])
    expect(screen.getAllByLabelText('Select param').map((b) => b.checked)).toEqual([true, false])
    // Renaming the ticked row keeps it ticked.
    fireEvent.change(screen.getByLabelText('Name of parameter 1'), { target: { value: 'first' } })
    expect(screen.getByLabelText('Select first').checked).toBe(true)
    expect(screen.getByLabelText('Select param').checked).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'Delete parameters' }))
    expect(names()).toEqual(['param'])
  })

  it('a typed parameter value reaches the preview and the print', async () => {
    const { onPrint } = openDesigner()
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'Add parameter' }))
    fireEvent.change(screen.getByLabelText('Type of param'), { target: { value: 'number' } })
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    fireEvent.change(screen.getByLabelText(/^Field \(column/), { target: { value: ':param' } })

    const value = screen.getByLabelText('Value of param')
    expect(value.type).toBe('number')       // an input typed by the parameter's type
    fireEvent.change(value, { target: { value: '42' } })
    await waitFor(() => expect(previewHtml()).toContain('>42<'))

    fireEvent.click(screen.getByRole('button', { name: /^Print$/ }))
    expect(onPrint.mock.calls[0][0]).toContain('>42<')
  })

  it('Save refuses a design too large to open again — the limit Open enforces', () => {
    // Every control is valid on its own; together they pass the file-size cap.
    const def = createReport({ title: 'Huge' })
    const notes = { ...createPart('section', 'Notes'), height: 0 }   // not drawn, so the preview stays cheap
    const text = 'x'.repeat(LIMITS.text)
    for (let i = 0; i <= LIMITS.json / LIMITS.text; i++) notes.controls.push(createControl('text', { text }))
    def.parts.push(notes)
    const bytes = serializeReport(def)
    expect(bytes.length).toBeGreaterThan(LIMITS.json)
    expect(parseReport(bytes).report).toBeNull()       // Open would refuse exactly this file

    openDesigner({ initial: def })
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }))
    expect(downloadBlob).not.toHaveBeenCalled()
    expect(status().textContent).toMatch(/Not saved: .* cannot be opened again/)
  })

  it('Print does not silently print a truncated report: it asks, and Cancel prints nothing', () => {
    const def = createReport({ title: 'Long' })
    def.parts[1].height = 5000                          // several pages per row
    const many = Array.from({ length: 600 }, (_, i) => ({ item: `Part ${i}`, qty: i }))
    const { onPrint } = openDesigner({ initial: def, rows: many })
    fireEvent.click(screen.getByLabelText('Live preview'))   // the guard is about print, not the preview

    const print = () => fireEvent.click(screen.getByRole('button', { name: /^Print$/ }))
    print()
    let ask = screen.getByRole('alertdialog', { name: 'Print a partial report?' })
    expect(ask.textContent).toMatch(/Only part of this report would print/)
    expect(onPrint).not.toHaveBeenCalled()
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }))
    expect(onPrint).not.toHaveBeenCalled()
    expect(status().textContent).toMatch(/Not printed/)

    print()
    ask = screen.getByRole('alertdialog', { name: 'Print a partial report?' })
    fireEvent.click(within(ask).getByRole('button', { name: 'Print partial report' }))
    expect(onPrint).toHaveBeenCalledTimes(1)
    expect(onPrint.mock.calls[0][1]).toMatchObject({ truncated: true, rows: 600 })
    expect(onPrint.mock.calls[0][2]).toBe('Long')
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('Open and the image picker clear their file input, so the same file can be chosen again', async () => {
    openDesigner()
    const open = screen.getByLabelText('Report definition file')
    const openReset = watchValueReset(open)
    await chooseFile(serializeReport(createReport({ title: 'Again' })))
    await waitFor(() => expect(screen.getByLabelText('Report title').value).toBe('Again'))
    expect(openReset()).toBe(true)

    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'Image' }))
    const picker = screen.getByLabelText('Image file (embedded in the report)')
    const pickerReset = watchValueReset(picker)
    fireEvent.change(picker, { target: { files: [new File(['not an image'], 'note.txt', { type: 'text/plain' })] } })
    expect(pickerReset()).toBe(true)
    await waitFor(() => expect(status().textContent).toMatch(/not a PNG/))
  })
})

describe('B42 — the render profile under the preview', () => {
  it('lists each part with its render time, and the rows a page break split', async () => {
    openDesigner()
    const profile = screen.getByRole('region', { name: 'Render profile' })
    const partNames = within(profile).getAllByRole('row').slice(1).map((r) => r.firstChild.textContent)
    expect(partNames).toEqual(['Page header', 'Detail', 'Page footer'])
    expect(within(profile).getAllByText(/\d ms$/)).toHaveLength(3)
    expect(profile.textContent).toMatch(/No region splits across a page/)

    // A detail band taller than the page body has to split, row by row.
    goToDetail()
    fireEvent.change(screen.getByLabelText('Height (px)'), { target: { value: '1000' } })
    await waitFor(() => {
      const splits = within(screen.getByRole('region', { name: 'Render profile' })).getByRole('list', { name: 'Page splits' })
      expect(within(splits).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
        'Detail, row 1: split across a page break, starting on page 1',
        'Detail, row 2: split across a page break, starting on page 2',
      ])
    })
  })
})

describe('B40 — data sources feed the designer, and every run is logged', () => {
  beforeEach(() => {
    api.getConnections.mockReset().mockResolvedValue({
      success: true, connections: [{ id: 7, name: 'Plant', type: 'postgres' }, { id: 9, name: 'Docs', type: 'mongodb' }],
    })
    api.executeQuery.mockReset()
    api.mongoOp.mockReset()
  })

  const source = () => within(screen.getByRole('region', { name: 'Data source' }))
  const setScript = (text) => fireEvent.change(source().getByLabelText('Script'), { target: { value: text } })
  const run = () => fireEvent.click(source().getByRole('button', { name: 'Run' }))
  const runLines = () => within(screen.getByRole('region', { name: 'Script runs' })).queryAllByRole('listitem').map((li) => li.textContent)
  async function pickConnection(kind, id, name) {
    fireEvent.change(source().getByLabelText('Kind'), { target: { value: kind } })
    const conn = source().getByLabelText('Connection')
    await waitFor(() => expect(within(conn).getByRole('option', { name })).toBeInTheDocument())
    fireEvent.change(conn, { target: { value: String(id) } })
  }

  it('one JavaScript, SQL and MongoDB run each replace the rows the report uses', async () => {
    openDesigner()
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'item' }))   // a field bound to `item`
    expect(runLines()).toEqual([])

    // JavaScript sees the rows the designer was opened with.
    setScript("return rows.map(function (r) { return { item: r.item + ' (checked)', qty: r.qty }; });")
    run()
    await waitFor(() => expect(previewHtml()).toContain('>Bolt (checked)<'))

    // SQL goes through api.executeQuery, read-only.
    await pickConnection('sql', 7, 'Plant (postgres)')
    api.executeQuery.mockResolvedValue({ success: true, rows: [{ item: 'Gear', qty: 7, bin: 'A1' }], fields: ['item', 'qty', 'bin'] })
    setScript('SELECT item, qty, bin FROM stock')
    run()
    await waitFor(() => expect(previewHtml()).toContain('>Gear<'))
    expect(api.executeQuery).toHaveBeenCalledWith(7, 'SELECT item, qty, bin FROM stock', { allowWrite: false })
    // The new result's columns are the ones offered as fields.
    expect(screen.getByRole('button', { name: 'bin' })).toBeInTheDocument()

    // A write is refused before the api is called, and the rows stay as they were.
    setScript('DELETE FROM stock')
    run()
    await waitFor(() => expect(runLines()).toHaveLength(3))
    expect(api.executeQuery).toHaveBeenCalledTimes(1)
    expect(previewHtml()).toContain('>Gear<')

    // MongoDB: the query becomes a read-only aggregate on the chosen collection.
    await pickConnection('mongo', 9, 'Docs (mongodb)')
    fireEvent.change(source().getByLabelText('Collection'), { target: { value: 'parts' } })
    api.mongoOp.mockResolvedValue({ success: true, rows: [{ item: 'Washer', qty: 50 }] })
    setScript('{ "status": "open" }')
    run()
    await waitFor(() => expect(previewHtml()).toContain('>Washer<'))
    expect(api.mongoOp).toHaveBeenCalledWith({
      connectionId: 9, collection: 'parts', op: 'aggregate', stages: [{ op: '$match', spec: { status: 'open' } }],
    })

    // Every run is listed, newest first, the refused one with its reason.
    const lines = runLines()
    expect(lines).toHaveLength(4)
    expect(lines[0]).toMatch(/MONGO · ok/)
    expect(lines[1]).toMatch(/SQL · failed .*only read/)
    expect(lines[2]).toMatch(/SQL · ok/)
    expect(lines[3]).toMatch(/JS · ok/)
  })
})

describe('B39 — reachable from the report dialog', () => {
  it('"Design layout" opens the designer on the current table layout; Esc closes only the designer; reopening resumes', () => {
    const onClose = vi.fn()
    render(<ReportModal title="Stock" columns={columns} rows={rows} onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: /Design layout/ }))

    expect(designer()).toBeInTheDocument()
    expect(status().textContent).toMatch(/Started from the current table layout/)
    // The migrated layout: column captions in the header, one field per column in the detail.
    expect(within(canvas()).getByRole('button', { name: 'Text item' })).toBeInTheDocument()
    goToDetail()
    expect(within(canvas()).getByRole('button', { name: 'Field [qty]' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Report title'), { target: { value: 'Edited' } })
    fireEvent.keyDown(designer(), { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Report designer' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: /Design layout/ }))
    expect(screen.getByLabelText('Report title').value).toBe('Edited')
  })
})

describe('the report dialog', () => {
  it('switching away from QR while it encodes brings the preview back', async () => {
    render(<ReportModal title="Stock" columns={columns} rows={rows} onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('From column'), { target: { value: 'item' } })
    fireEvent.change(screen.getByLabelText('Symbology'), { target: { value: 'QR' } })
    expect(screen.getByText(/Encoding QR codes/)).toBeInTheDocument()

    // Changed before the encode finishes: that encode is cancelled.
    fireEvent.change(screen.getByLabelText('Symbology'), { target: { value: 'CODE128' } })
    await waitFor(() => expect(screen.getByTitle('Report preview')).toBeInTheDocument())
    // ...and the cancelled encode settling later does not hide it again.
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByText(/Encoding QR codes/)).toBeNull()
  })

  it('PostScript and ODT exports use the edited title, the chosen paper and the calculated columns', async () => {
    render(<ReportModal title="Stock" columns={columns} rows={rows} onClose={() => {}} />)
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Edited stock' } })
    fireEvent.change(screen.getByLabelText('Page'), { target: { value: 'Letter' } })
    fireEvent.click(screen.getByRole('button', { name: '+ add calculated field' }))
    fireEvent.change(screen.getByPlaceholderText('e.g. round(qty * price, 2)'), { target: { value: 'qty * 2' } })

    fireEvent.click(screen.getByRole('button', { name: /PostScript/ }))
    const [psBlob, psName] = downloadBlob.mock.calls[0]
    expect(psName).toBe('Edited_stock.ps')
    const ps = await blobText(psBlob)
    expect(ps).toContain('%%Title: (Edited stock)')
    expect(ps).toContain('%%BoundingBox: 0 0 612 792')      // Letter, not the old fixed A4
    expect(ps).toContain('(calc1) show')
    expect(ps).toContain('(24) show')                       // 12 * 2, from the derived rows

    fireEvent.click(screen.getByRole('button', { name: /ODT/ }))
    const [odtBlob, odtName] = downloadBlob.mock.calls[1]
    expect(odtName).toBe('Edited_stock.odt')
    const odt = await blobText(odtBlob)                     // stored, not deflated: the XML is readable
    expect(odt).toContain('Edited stock')
    expect(odt).toContain('calc1')
  })

  it('closing with an unsaved designed layout asks first; an untouched or saved one closes at once', async () => {
    const asked = []
    let answer = null
    const off = registerPromptHost((req) => { asked.push(req.title); req.resolve(answer) })
    try {
      const onClose = vi.fn()
      render(<ReportModal title="Stock" columns={columns} rows={rows} onClose={onClose} />)
      const designLayout = () => fireEvent.click(screen.getByRole('button', { name: /Design layout/ }))
      const closeDesigner = () => fireEvent.click(screen.getByRole('button', { name: 'Close designer' }))

      // Opened and left untouched: nothing to lose, no question.
      designLayout()
      closeDesigner()
      fireEvent.keyDown(window, { key: 'Escape' })
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
      expect(asked).toEqual([])

      // Edited and not saved: Esc, the backdrop and the close button all ask; "no" keeps it.
      designLayout()
      fireEvent.change(screen.getByLabelText('Report title'), { target: { value: 'Hand-made' } })
      closeDesigner()
      fireEvent.keyDown(window, { key: 'Escape' })
      await waitFor(() => expect(asked).toHaveLength(1))
      fireEvent.click(screen.getByRole('dialog', { name: 'Report generator' }).parentElement)
      await waitFor(() => expect(asked).toHaveLength(2))
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(asked[0]).toBe('Discard the designed layout?')

      answer = ''                                          // "Discard layout"
      fireEvent.click(screen.getByRole('button', { name: 'Close report generator' }))
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2))

      // Saved from the designer: closing loses nothing, so it does not ask.
      designLayout()
      fireEvent.click(screen.getByRole('button', { name: /^Save/ }))
      closeDesigner()
      fireEvent.click(screen.getByRole('button', { name: 'Close report generator' }))
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(3))
      expect(asked).toHaveLength(3)
    } finally {
      off()
    }
  })
})

describe('B41 — printer name and options are logged with each print', () => {
  // jsdom implements no print(); the iframe's window gets a stub so the log path runs.
  let restore
  beforeEach(() => {
    const desc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow')
    Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
      configurable: true,
      get() { const w = desc.get.call(this); if (w) { w.print = () => {}; w.focus = () => {} } return w },
    })
    restore = () => Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', desc)
  })
  afterEach(() => restore())

  const log = () => JSON.parse(localStorage.getItem(PRINT_LOG_KEY) || '[]')

  it('in the browser it says plainly there is no printer list, and logs the options with no printer', async () => {
    render(<ReportModal title="Stock" columns={columns} rows={rows} onClose={() => {}} />)
    expect(screen.getByText(/Browser: the print dialog picks the printer/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Printer')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Print \/ Save as PDF/ }))
    expect(log()).toHaveLength(1)
    expect(log()[0]).toMatchObject({ report: 'Stock', printer: null, options: { source: 'table', pageSize: 'A4', orientation: 'portrait', rows: 2 } })

    fireEvent.click(screen.getByRole('button', { name: /Print log/ }))
    const region = screen.getByRole('region', { name: 'Print log' })
    expect(region.textContent).toMatch(/\(print dialog\)/)
    expect(region.textContent).toMatch(/pageSize: A4/)
  })

  it('in the desktop app it lists printers, preselects the default, and logs the one used', async () => {
    window.electronAPI = {
      getPrinters: vi.fn(async () => [
        { name: 'HP_LJ', displayName: 'HP LaserJet', isDefault: false },
        { name: 'ZD420', displayName: 'Zebra ZD420', isDefault: true },
      ]),
    }
    render(<ReportModal title="Stock" columns={columns} rows={rows} onClose={() => {}} />)
    const pick = await screen.findByLabelText('Printer')
    expect(pick.value).toBe('ZD420')
    expect(within(pick).getByRole('option', { name: 'Zebra ZD420 (default)' })).toBeInTheDocument()

    fireEvent.change(pick, { target: { value: 'HP_LJ' } })
    fireEvent.click(screen.getByRole('button', { name: /Print \/ Save as PDF/ }))
    expect(log()[0]).toMatchObject({ printer: 'HP_LJ', options: { pageSize: 'A4', layout: 'table' } })

    // The designer prints through the same path, with the same printer picker beside its Print.
    fireEvent.click(screen.getByRole('button', { name: /Design layout/ }))
    expect(within(designer()).getByLabelText('Printer').value).toBe('HP_LJ')
    fireEvent.click(within(designer()).getByRole('button', { name: /^Print$/ }))
    expect(log()).toHaveLength(2)
    expect(log()[0]).toMatchObject({ printer: 'HP_LJ', options: { source: 'designer', labels: false } })
  })

  it('a print from the designer is logged under the designed title, the one the document carries', () => {
    render(<ReportModal title="Stock" columns={columns} rows={rows} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /Design layout/ }))
    fireEvent.change(screen.getByLabelText('Report title'), { target: { value: 'Shelf labels' } })
    fireEvent.click(within(designer()).getByRole('button', { name: /^Print$/ }))
    expect(log()[0]).toMatchObject({ report: 'Shelf labels', options: { source: 'designer' } })
  })

  it('a desktop app with no printers says so instead of an empty dropdown', async () => {
    window.electronAPI = { getPrinters: async () => [] }
    render(<ReportModal title="Stock" columns={columns} rows={rows} onClose={() => {}} />)
    expect(await screen.findByText('No printers found.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Printer')).toBeNull()
  })
})

describe('B44 — the desktop app prints on the printer that was picked', () => {
  const log = () => JSON.parse(localStorage.getItem(PRINT_LOG_KEY) || '[]')
  const desktop = (printReport) => {
    window.electronAPI = { getPrinters: async () => [{ name: 'HP_LJ', displayName: 'HP', isDefault: false }, { name: 'ZD420', displayName: 'Zebra', isDefault: true }], printReport }
    return window.electronAPI
  }

  it('sends the job to that printer, opens no print dialog, and logs that printer', async () => {
    const { printReport } = desktop(vi.fn(async () => ({ ok: true })))
    render(<ReportModal title="Stock" columns={columns} rows={rows} onClose={() => {}} />)
    fireEvent.change(await screen.findByLabelText('Printer'), { target: { value: 'HP_LJ' } })
    // Printing through the dialog leaves a frame in the page that removes itself a
    // second later, so frames from earlier tests may vanish at any moment here:
    // look for a new one, not at how many there are.
    const frames = new Set(document.querySelectorAll('body > iframe'))
    fireEvent.click(screen.getByRole('button', { name: /Print \/ Save as PDF/ }))
    await waitFor(() => expect(log()).toHaveLength(1))
    expect(printReport).toHaveBeenCalledTimes(1)
    expect(printReport.mock.calls[0][0]).toMatchObject({ printer: 'HP_LJ', pageSize: 'A4', orientation: 'portrait' })
    expect(printReport.mock.calls[0][0].html).toContain('Bolt')
    expect(log()[0].printer).toBe('HP_LJ')
    expect([...document.querySelectorAll('body > iframe')].filter((f) => !frames.has(f))).toEqual([])
  })

  it('a job the printer refused is reported and never logged as printed', async () => {
    desktop(async () => ({ ok: false, error: 'Printer offline' }))
    const toast = vi.fn()
    render(<ReportModal title="Stock" columns={columns} rows={rows} onClose={() => {}} toast={toast} />)
    await screen.findByLabelText('Printer')
    fireEvent.click(screen.getByRole('button', { name: /Print \/ Save as PDF/ }))
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Not printed on ZD420: Printer offline', 'error'))
    expect(log()).toHaveLength(0)
  })
})

describe('B45 — the designer shows the time each region took', () => {
  it('the costlier region shows more milliseconds', () => {
    const def = createReport()
    def.parts[1].height = 2
    def.parts[1].controls = Array.from({ length: 80 }, (_, i) => createControl('field', { field: 'qty', x: i }))
    const many = Array.from({ length: 500 }, (_, i) => ({ item: `P${i}`, qty: i }))
    openDesigner({ initial: def, rows: many })
    const cells = Object.fromEntries(within(screen.getByRole('region', { name: 'Render profile' })).getAllByRole('row').slice(1)
      .map((r) => [r.children[0].textContent, parseFloat(r.children[1].textContent)]))
    expect(cells.Detail).toBeGreaterThan(cells['Page header'])
    expect(cells.Detail).toBeGreaterThan(0.5)
  })
})

describe('B46 — scripts on report objects', () => {
  it('a script typed on a control and on its part reach the preview and the print', async () => {
    const { onPrint } = openDesigner()
    goToDetail()
    fireEvent.change(within(screen.getByRole('region', { name: 'Part properties' })).getByLabelText('Script'), { target: { value: 'row.qty > 5' } })
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    fireEvent.change(within(screen.getByRole('region', { name: 'Control properties' })).getByLabelText('Script'), { target: { value: 'row.item + " x" + row.qty' } })
    await waitFor(() => expect(previewHtml()).toContain('>Nut x12<'))
    expect(previewHtml()).not.toContain('Bolt')
    fireEvent.click(screen.getByRole('button', { name: /^Print$/ }))
    await waitFor(() => expect(onPrint).toHaveBeenCalledTimes(1))
    expect(onPrint.mock.calls[0][0]).toContain('>Nut x12<')
  })

  it('a broken script is named under the preview, and Print asks first', async () => {
    const { onPrint } = openDesigner()
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    fireEvent.change(within(screen.getByRole('region', { name: 'Control properties' })).getByLabelText('Script'), { target: { value: 'row.nope.deep' } })
    expect((await screen.findByRole('list', { name: 'Script errors' })).textContent).toMatch(/item, row 1: /)
    fireEvent.click(screen.getByRole('button', { name: /^Print$/ }))
    expect((await screen.findByRole('alertdialog')).textContent).toMatch(/1 script failed/)
    expect(onPrint).not.toHaveBeenCalled()
  })
})

describe('B47 — a report from JSON data', () => {
  const source = () => within(screen.getByRole('region', { name: 'Data source' }))
  const run = () => fireEvent.click(source().getByRole('button', { name: 'Run' }))

  it('pasted and opened JSON become the rows, and offer their own fields', async () => {
    openDesigner()
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    fireEvent.change(source().getByLabelText('Kind'), { target: { value: 'json' } })
    expect(source().queryByLabelText('Connection')).toBeNull()
    fireEvent.change(source().getByLabelText('JSON'), { target: { value: '[{"item":"Pasted","shelf":"A1"}]' } })
    run()
    await waitFor(() => expect(previewHtml()).toContain('>Pasted<'))
    expect(screen.getByRole('button', { name: 'shelf' })).toBeInTheDocument()

    const file = new File(['{"data":[{"item":"From file"}]}'], 'rows.json', { type: 'application/json' })
    fireEvent.change(source().getByLabelText('JSON file'), { target: { files: [file] } })
    await waitFor(() => expect(status().textContent).toMatch(/Opened rows.json/))
    run()
    await waitFor(() => expect(previewHtml()).toContain('>From file<'))
  })
})

describe('B48 — multi-column layout', () => {
  it('is switched on in the settings, narrows the canvas, and prints a column header per column', async () => {
    openDesigner()
    goToDetail()
    const full = parseFloat(canvas().style.width)
    fireEvent.click(screen.getByLabelText('Multi-column layout'))
    fireEvent.change(screen.getByLabelText('Fill columns'), { target: { value: 'across' } })
    expect(parseFloat(canvas().style.width)).toBeLessThan(full / 2)
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    fireEvent.change(screen.getByLabelText('New part kind'), { target: { value: 'columnHeader' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add part' }))
    await waitFor(() => {
      const lefts = [...previewHtml().matchAll(/data-row="\d" style="left:([\d.]+)px;top:([\d.]+)px/g)].map((m) => [m[1], m[2]])
      expect(lefts).toHaveLength(2)
      expect(lefts[0][0]).not.toBe(lefts[1][0])   // side by side
      expect(lefts[0][1]).toBe(lefts[1][1])
    })
    const profile = screen.getByRole('region', { name: 'Render profile' })
    expect(within(profile).getAllByRole('row').find((r) => /Column header/.test(r.textContent)).textContent).toMatch(/2×/)
  })
})

describe('a parameter in a calculated field of the quick report', () => {
  it('has a box for its value, and the field fills in', async () => {
    render(<ReportModal title="Stock" columns={['item', 'qty']} rows={[{ item: 'bolt', qty: 3 }]} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /add calculated field/ }))
    fireEvent.change(screen.getByPlaceholderText('e.g. round(qty * price, 2)'), { target: { value: 'qty * :price' } })
    fireEvent.change(screen.getByLabelText(':price'), { target: { value: '7' } })
    await waitFor(() => expect(screen.getByTitle(/preview/i).getAttribute('srcdoc')).toContain('>21<'))
  })
})

describe('grouping levels in the quick report', () => {
  it('goes three deep, and picking a column for the top level takes it out of the lower ones', async () => {
    const rows = [{ site: 'north', line: 'a', item: 'bolt', qty: 3 }]
    render(<ReportModal title="Stock" columns={['site', 'line', 'item', 'qty']} rows={rows} onClose={() => {}} />)
    const preview = () => screen.getByTitle(/preview/i).getAttribute('srcdoc')
    fireEvent.change(screen.getByLabelText('Group by'), { target: { value: 'site' } })
    fireEvent.change(screen.getAllByLabelText('Then by')[0], { target: { value: 'line' } })
    fireEvent.change(screen.getAllByLabelText('Then by')[1], { target: { value: 'item' } })
    await waitFor(() => expect(preview()).toContain('grouped by site › line › item'))
    expect(preview()).toContain('item: bolt')
    fireEvent.change(screen.getByLabelText('Group by'), { target: { value: 'line' } })
    await waitFor(() => expect(preview()).toContain('grouped by line › item'))
  })
})

describe('a sub-report from the quick report', () => {
  it('is added in the designer that Design layout opens', () => {
    render(<ReportModal title="Stock" columns={['item']} rows={[{ item: 'Nut' }]} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Design layout' }))
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    fireEvent.change(screen.getByLabelText('New part kind'), { target: { value: 'sub' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add part' }))
    expect(screen.getByLabelText('Matching sub-report field')).toBeInTheDocument()
    const source = within(screen.getByRole('region', { name: 'Data source' }))
    expect([...source.getByLabelText('Rows go to').options].map((o) => o.textContent)).toContain('1. Sub-report')
  })
})

describe('sub-reports', () => {
  it('takes its own rows from a data source, prints them under each matching row, and says when it has none', async () => {
    const { onPrint } = openDesigner()
    const source = () => within(screen.getByRole('region', { name: 'Data source' }))
    goToDetail()
    fireEvent.click(screen.getByRole('button', { name: 'item' }))
    fireEvent.change(screen.getByLabelText('New part kind'), { target: { value: 'sub' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add part' }))
    fireEvent.change(screen.getByLabelText('Report field'), { target: { value: 'item' } })
    fireEvent.change(screen.getByLabelText('Matching sub-report field'), { target: { value: 'of' } })

    fireEvent.click(screen.getByRole('button', { name: /^Print/ }))
    await screen.findByRole('alertdialog')
    expect(screen.getByRole('alertdialog').textContent).toContain('No sub-report rows would print for: Sub-report.')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }))
    expect(onPrint).not.toHaveBeenCalled()

    const target = source().getByLabelText('Rows go to')
    fireEvent.change(target, { target: { value: target.options[1].value } })
    fireEvent.change(source().getByLabelText('Kind'), { target: { value: 'json' } })
    fireEvent.change(source().getByLabelText('JSON'), { target: { value: '[{"of":"Nut","size":"M8"}]' } })
    fireEvent.click(source().getByRole('button', { name: 'Run' }))
    // Its columns are the fields on offer in its band, and the report keeps its own rows.
    fireEvent.click(await screen.findByRole('button', { name: 'size' }))
    await waitFor(() => expect(previewHtml()).toContain('>M8<'))
    expect(previewHtml()).toContain('>Bolt<')

    fireEvent.click(screen.getByRole('button', { name: /^Print/ }))
    await waitFor(() => expect(onPrint).toHaveBeenCalled())
    expect(onPrint.mock.calls[0][0]).toContain('>M8<')
  })
})
