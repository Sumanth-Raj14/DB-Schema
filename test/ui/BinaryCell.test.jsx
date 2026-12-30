import { describe, it, expect, afterEach, vi } from 'vitest'
import { Buffer } from 'node:buffer'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import CellViewer from '../../src/components/CellViewer.jsx'
import { api } from '../../src/utils/api.js'

const bytes = [137, 0, 255, 10, 13, 34]
const column = { name: 'b', type: 'blob' }
const value = { type: 'Buffer', data: bytes }
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('A binary cell', () => {
  it('takes a loaded file as its bytes, whatever the file says it is', async () => {
    const onReplace = vi.fn()
    render(<CellViewer value={null} columnName="b" column={column} engine="sqlite" onReplace={onReplace} onClose={() => {}} />)
    fireEvent.drop(screen.getByRole('dialog'), { dataTransfer: { files: [new File([new Uint8Array(bytes)], 'a.json', { type: 'application/json' })] } })
    await waitFor(() => expect(onReplace).toHaveBeenCalledWith(value))
  })

  it('saves its bytes to a file, not a listing of them', async () => {
    let blob
    URL.createObjectURL = vi.fn((b) => { blob = b; return 'blob:x' })
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    render(<CellViewer value={value} columnName="b" column={column} engine="sqlite" onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /save/i }))
    expect(blob.size).toBe(bytes.length)
  })

  it('leaves a text column taking a file as text', async () => {
    const onReplace = vi.fn()
    render(<CellViewer value="" columnName="t" column={{ name: 't', type: 'text' }} engine="sqlite" onReplace={onReplace} onClose={() => {}} />)
    fireEvent.drop(screen.getByRole('dialog'), { dataTransfer: { files: [new File(['hi'], 'a.txt', { type: 'text/plain' })] } })
    await waitFor(() => expect(onReplace).toHaveBeenCalledWith('hi'))
  })

  it('travels as base64', async () => {
    const fetch = vi.fn(async () => new Response('{"success":true}', { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetch)
    await api.updateRow(1, { table: 't', pk: { id: 1 }, changes: { b: value } })
    expect(JSON.parse(fetch.mock.calls[0][1].body).changes.b).toEqual({ type: 'Buffer', base64: Buffer.from(bytes).toString('base64') })
  })
})
