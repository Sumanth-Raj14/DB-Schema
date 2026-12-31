import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { browseFiles: vi.fn() } }))
import { api } from '../../src/utils/api'
import FilePathField from '../../src/components/FilePathField.jsx'

afterEach(cleanup)
const folder = (dir, entries) => ({ success: true, dir, parent: null, drives: [], entries, more: false })

describe('the File Path of a database file', () => {
  it('is picked by browsing, folder by folder', async () => {
    api.browseFiles.mockImplementation(async (at) => (at === '/data'
      ? folder('/data', [{ name: 'shop.db', path: '/data/shop.db', folder: false }])
      : folder('/', [{ name: 'data', path: '/data', folder: true }])))
    const onChange = vi.fn()
    render(<FilePathField value="" onChange={onChange} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }))
    fireEvent.click(await screen.findByRole('button', { name: 'data' }))
    fireEvent.click(await screen.findByRole('button', { name: 'shop.db' }))
    expect(onChange).toHaveBeenCalledWith('/data/shop.db')
    expect(screen.queryByRole('button', { name: 'shop.db' })).toBeNull()
  })

  it('says to type the path when the folders are not listed', async () => {
    api.browseFiles.mockResolvedValue({ success: false, code: 'NOT_LOCAL', error: 'no' })
    render(<FilePathField value="" onChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Browse…' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Type the full path/)
    expect(screen.getByLabelText('File Path')).toBeTruthy()
  })
})
