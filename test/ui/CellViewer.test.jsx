import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import CellViewer from '../../src/components/CellViewer.jsx'
import { worthViewing } from '../../src/utils/cellTypes.js'

afterEach(cleanup)

function open(props = {}) {
  const onReplace = vi.fn()
  const onClose = vi.fn()
  const utils = render(
    <CellViewer value={null} columnName="col" onClose={onClose} onReplace={onReplace} {...props} />,
  )
  return { onReplace, onClose, ...utils }
}

/** Open, change nothing, Apply — the value the grid gets back must be the one it gave. */
function applyUntouched(props) {
  const { onReplace } = open(props)
  const apply = screen.getByRole('button', { name: /^apply$/i })
  expect(apply.disabled).toBe(true)      // nothing touched, nothing to write
  fireEvent.click(apply)
  return onReplace
}

describe('CellViewer type-specific editors', () => {
  it('a SQL Server ROWVERSION renders but cannot be edited, and says why', () => {
    open({ value: '0x00000000000007D1', column: { type: 'timestamp' }, engine: 'mssql' })
    expect(screen.getByText(/ROWVERSION/)).toBeInTheDocument()
    // No editor and no file load: both would produce a server error every time.
    expect(screen.queryByRole('button', { name: /^apply$/i })).toBeNull()
    expect(screen.queryByText(/^Load$/)).toBeNull()
  })

  it('the same type name on PostgreSQL is an ordinary editable datetime', () => {
    open({ value: '2020-01-02 03:04:05', column: { type: 'timestamp' }, engine: 'postgresql' })
    expect(screen.queryByText(/ROWVERSION/)).toBeNull()
    // jsdom normalises a datetime-local value to millisecond precision; the
    // seconds matter, the trailing .000 the DOM adds does not.
    expect(document.querySelector('input[type="datetime-local"]').value)
      .toMatch(/^2020-01-02T03:04:05/)
  })

  it('a UUID column gets a validating input', () => {
    open({ value: '6f9619ff-8b86-d011-b42d-00c04fc964ff', column: { type: 'uniqueidentifier' }, engine: 'mssql' })
    expect(screen.getByText(/valid UUID/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('UUID'), { target: { value: 'nope' } })
    expect(screen.getByText(/not a valid UUID/)).toBeInTheDocument()
  })

  it('a datetime the picker cannot read keeps its text instead of blanking', () => {
    // MySQL TIME reaches 838:59:59. A time input cannot hold it, and an empty
    // picker followed by a save is how a cell gets silently emptied.
    open({ value: '838:59:59', column: { type: 'time' }, engine: 'mysql' })
    expect(document.querySelector('input[type="time"]')).toBeNull()
    expect(screen.getByLabelText('time value').value).toBe('838:59:59')
    expect(screen.getByText(/editing as text so the value is kept/)).toBeInTheDocument()
  })

  it('an unreadable datetime survives an open-and-apply untouched', () => {
    const onReplace = applyUntouched({ value: '02-JAN-20', column: { type: 'date' }, engine: 'oracle' })
    expect(onReplace).not.toHaveBeenCalled()
  })

  it('clearing the picker does not clear the cell', () => {
    const { onReplace } = open({ value: '2020-01-02', column: { type: 'date' }, engine: 'postgresql' })
    const picker = document.querySelector('input[type="date"]')
    fireEvent.change(picker, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }))
    expect(onReplace).not.toHaveBeenCalled()
  })

  it('editing a date keeps the fractional seconds and offset the picker has no field for', () => {
    const { onReplace } = open({
      value: '2020-01-02 03:04:05.123456+05:30', column: { type: 'timestamptz' }, engine: 'postgresql',
    })
    // The picker hands back millisecond precision of its own. It must not
    // overwrite the six digits the column actually stores.
    fireEvent.change(document.querySelector('input[type="datetime-local"]'), {
      target: { value: '2021-06-07T08:09:10.000' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }))
    expect(onReplace).toHaveBeenCalledWith('2021-06-07 08:09:10.123456+05:30')
  })

  it('a PostgreSQL array gets one row per element and rebuilds the literal', () => {
    const { onReplace } = open({ value: '{a,"b,c",NULL}', column: { type: 'text[]' }, engine: 'postgresql' })
    expect(screen.getByLabelText('Element 1').value).toBe('a')
    expect(screen.getByLabelText('Element 2').value).toBe('b,c')   // the comma stayed inside
    expect(screen.getByLabelText('Element 3').disabled).toBe(true) // NULL
    expect(screen.getByLabelText('Element 3 is NULL').checked).toBe(true)

    fireEvent.change(screen.getByLabelText('Element 1'), { target: { value: 'x,y' } })
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }))
    expect(onReplace).toHaveBeenCalledWith('{"x,y","b,c",NULL}')
  })

  it('an array literal round-trips untouched', () => {
    const onReplace = applyUntouched({
      value: '{a,"b,c",NULL,"NULL",""}', column: { type: 'text[]' }, engine: 'postgresql',
    })
    expect(onReplace).not.toHaveBeenCalled()
    // And the literal the editor would write back is the one it was given.
    expect(screen.getByText('literal: {a,"b,c",NULL,"NULL",""}')).toBeInTheDocument()
  })

  it('a multi-dimensional array is edited as text rather than reshaped', () => {
    open({ value: '{{1,2},{3,4}}', column: { type: 'integer[]' }, engine: 'postgresql' })
    expect(screen.queryByLabelText('Element 1')).toBeNull()
    expect(screen.getByLabelText('Array literal').value).toBe('{{1,2},{3,4}}')
  })

  it('a MySQL enum offers its declared values', () => {
    const { onReplace } = open({ value: 'small', column: { type: "enum('small','large')" }, engine: 'mysql' })
    const select = screen.getByLabelText('Allowed values')
    expect([...select.options].map((o) => o.value)).toEqual(['small', 'large'])
    fireEvent.change(select, { target: { value: 'large' } })
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }))
    expect(onReplace).toHaveBeenCalledWith('large')
  })

  it('a PostgreSQL enum uses the values from column metadata', () => {
    open({ value: 'ok', column: { type: 'mood', enumValues: ['sad', 'ok', 'happy'] }, engine: 'postgresql' })
    expect([...screen.getByLabelText('Allowed values').options].map((o) => o.value))
      .toEqual(['sad', 'ok', 'happy'])
  })

  it('an enum value not in the list is still offered, so it cannot be lost by opening the cell', () => {
    open({ value: 'legacy', column: { type: 'mood', enumValues: ['sad', 'ok'] }, engine: 'postgresql' })
    expect(screen.getByLabelText('Allowed values').value).toBe('legacy')
  })

  it('an image column shows the picture, not a hex dump', () => {
    // A 1x1 GIF, as a driver hands it over: a JSON-serialised Buffer.
    const gif = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0x80, 0, 0]
    open({ value: { type: 'Buffer', data: gif }, column: { type: 'image' }, engine: 'mssql' })
    const img = document.querySelector('img')
    expect(img).not.toBeNull()
    expect(img.src.startsWith('data:image/gif;base64,')).toBe(true)
  })

  it('a binary column that is not a picture says so instead of showing a broken image', () => {
    open({ value: { type: 'Buffer', data: [1, 2, 3, 4, 5, 6, 7, 8, 9] }, column: { type: 'image' }, engine: 'mssql' })
    expect(document.querySelector('img')).toBeNull()
    expect(screen.getByText(/No image signature/)).toBeInTheDocument()
  })

  it('a varbinary hex string is dumped as bytes, not printed as a string', () => {
    open({ value: '0x48656c6c6f', column: { type: 'varbinary(max)' }, engine: 'mssql' })
    expect(screen.getByText(/48 65 6c 6c 6f/)).toBeInTheDocument()
  })

  it('dropping a file on the viewer replaces the value', () => {
    const { onReplace } = open({ value: 'old', column: { type: 'varchar(10)' }, engine: 'postgresql' })
    const file = new File(['new text'], 'a.txt', { type: 'text/plain' })
    fireEvent.drop(screen.getByRole('dialog'), { dataTransfer: { files: [file] } })
    // FileReader is async; the assertion is that the drop was accepted at all.
    return vi.waitFor(() => expect(onReplace).toHaveBeenCalledWith('new text'))
  })

  it('a geometry column renders a shape with a readable summary, and no map until asked', () => {
    open({ value: 'POINT(30 10)', column: { type: 'geometry(Point,4326)' }, engine: 'postgresql' })
    expect(screen.getByRole('img', { name: /point/i })).toBeInTheDocument()
  })

  it('a geometry value that cannot be plotted gets one true line about it', () => {
    open({ value: 'GEOMETRYCOLLECTION EMPTY', column: { type: 'geometry' }, engine: 'postgresql' })
    expect(screen.getByText(/not plottable/)).toBeInTheDocument()
  })

  it('the HTML editor shows source and never renders it as markup', () => {
    const { onReplace } = open({ value: '<b>hi</b><script>x()</script>', column: { type: 'html' }, engine: 'postgresql' })
    expect(document.querySelector('b')).toBeNull()
    expect(document.querySelector('script')).toBeNull()
    const box = screen.getByLabelText('HTML source')
    fireEvent.change(box, { target: { value: '<i>ok</i>' } })
    fireEvent.click(screen.getByRole('button', { name: /^apply$/i }))
    expect(onReplace).toHaveBeenCalledWith('<i>ok</i>')
  })

  it('still works with no column metadata at all — the old auto-detect path', () => {
    open({ value: '{"a":1}', column: undefined, engine: undefined })
    expect(screen.getByText(/JSON object/)).toBeInTheDocument()
    expect(screen.getByText(/"a": 1/)).toBeInTheDocument()
  })

  it('a NULL cell says NULL and offers no editor', () => {
    open({ value: null, column: { type: 'text[]' }, engine: 'postgresql' })
    expect(screen.getByText('NULL')).toBeInTheDocument()
    expect(screen.queryByLabelText('Element 1')).toBeNull()
  })
})

describe('what a cell holds decides how it opens', () => {
  const png = { type: 'Buffer', data: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0] }

  it.each(['bytea', 'blob'])('a picture in a %s column opens as the picture', (type) => {
    open({ value: png, column: { type }, engine: type === 'blob' ? 'sqlite' : 'postgres' })
    expect(screen.getByRole('img', { name: 'col' })).toBeInTheDocument()
  })

  it('short JSON, XML and map shapes are offered a viewer; plain text is not', () => {
    for (const v of ['{"a":1}', '[1]', '<a>b</a>', 'POINT(1 2)', 'SRID=4326;POINT(1 2)', '0101000000000000000000F03F0000000000000040']) {
      expect(worthViewing(v), v).toBe(true)
    }
    for (const v of ['hello', '42', '{not json', '<3', 'a POINT to make', '']) expect(worthViewing(v), v).toBe(false)
  })
})

describe('CellViewer map', () => {
  const map = () => screen.queryByRole('img', { name: 'Position on a world map' })

  it('a longitude/latitude value can be shown on the outline map, and back', () => {
    open({ value: 'POINT(2.35 48.85)', column: { type: 'geometry(Point,4326)' }, engine: 'postgresql' })
    expect(map()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show on map' }))
    expect(map().querySelector('path').getAttribute('d').length).toBeGreaterThan(1000)   // coastlines
    expect(map().querySelectorAll('circle')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Show the shape alone' }))
    expect(map()).toBeNull()
  })

  it('GeoJSON kept in a text column is a shape too, and plain JSON stays JSON', () => {
    open({ value: '{"type":"Point","coordinates":[77.59,12.97]}', column: { type: 'text' }, engine: 'postgresql' })
    fireEvent.click(screen.getByRole('button', { name: 'Show on map' }))
    expect(map().querySelectorAll('circle')).toHaveLength(1)
    cleanup()
    open({ value: '{"type":"Point","note":"no coordinates"}', column: { type: 'text' }, engine: 'postgresql' })
    expect(screen.queryByRole('button', { name: /map/i })).toBeNull()
  })

  it('with no coordinate system named, the button says what it assumes', () => {
    open({ value: 'LINESTRING(10 10, 10.1 10.1)', column: { type: 'geometry' }, engine: 'postgresql' })
    fireEvent.click(screen.getByRole('button', { name: /reading x as longitude/ }))
    expect(map().querySelector('circle[r="9"]')).not.toBeNull()   // too small to see without a ring
  })

  it('another coordinate system is never put on the map', () => {
    open({ value: 'SRID=3857;POINT(100 50)', column: { type: 'geometry' }, engine: 'postgresql' })
    expect(screen.queryByRole('button', { name: /map/i })).toBeNull()
    expect(screen.getByText(/No map/)).toBeInTheDocument()
  })
})

describe('a file too large for a cell', () => {
  it('is refused with the maximum named, and nothing is written', () => {
    const { onReplace, onClose, container } = open({ value: 'x' })
    const big = new File(['x'], 'scan.pdf')
    Object.defineProperty(big, 'size', { value: 25 * 1024 * 1024 + 1 })
    fireEvent.change(container.ownerDocument.querySelector('input[type="file"]'), { target: { files: [big] } })
    expect(screen.getByRole('alert').textContent).toBe('scan.pdf is larger than 25 MB, the most a file in a cell may be.')
    expect(onReplace).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})
