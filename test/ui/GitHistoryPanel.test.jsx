import { describe, it, expect, afterEach, vi, beforeEach } from 'vitest'
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react'

vi.mock('../../src/utils/api', () => ({ api: { gitStatus: vi.fn(), gitLog: vi.fn(), gitShow: vi.fn(), gitDiff: vi.fn(), scriptDiff: vi.fn() } }))
import { api } from '../../src/utils/api'
import GitHistoryPanel from '../../src/components/GitHistoryPanel.jsx'

const commits = [
  { hash: 'b'.repeat(40), short: 'bbbbbbbb', author: 'ada', date: '2024-03-02 10:00:00 +0000', subject: 'Update report' },
  { hash: 'a'.repeat(40), short: 'aaaaaaaa', author: 'ada', date: '2024-03-01 10:00:00 +0000', subject: 'Add other' },
]

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset()
  api.gitStatus.mockResolvedValue({ success: true, available: true })
  api.gitLog.mockResolvedValue({ success: true, commits })
  api.gitShow.mockImplementation(async (file, hash) => (hash.startsWith('b')
    ? { success: true, content: 'SELECT 1;\nSELECT 2;' }
    : { success: false, error: "fatal: path 'report.sql' does not exist in 'aaaaaaaa'" }))
  api.scriptDiff.mockResolvedValue({ success: true, diff: [{ type: 'same', text: 'SELECT 1;' }, { type: 'removed', text: 'SELECT 2;' }, { type: 'added', text: 'SELECT 3;' }] })
  api.gitDiff.mockResolvedValue({ success: true, diff: '' })
})
afterEach(cleanup)

function open(props = {}) {
  const onRestore = vi.fn()
  const onClose = vi.fn()
  render(<GitHistoryPanel scriptName="report" editorSql={'SELECT 1;\nSELECT 3;'} onRestore={onRestore} onClose={onClose} {...props} />)
  return { onRestore, onClose }
}
const commit = async (short) => within(await screen.findByLabelText('Commits')).findByText(short)

describe('GitHistoryPanel', () => {
  it('lists commits and shows the script as it was at one', async () => {
    open()
    fireEvent.click(await commit('bbbbbbbb'))
    const at = await screen.findByLabelText('Script at commit')
    expect(api.gitShow).toHaveBeenCalledWith('report', 'b'.repeat(40))
    expect(at.textContent).toBe('SELECT 1;\nSELECT 2;')
  })

  it('compares that version with the editor as a line diff', async () => {
    open()
    fireEvent.click(await commit('bbbbbbbb'))
    await screen.findByLabelText('Script at commit')
    fireEvent.click(screen.getByRole('button', { name: 'Compare with editor' }))
    const d = await screen.findByLabelText('Diff with editor')
    expect(api.scriptDiff).toHaveBeenCalledWith({ fromSql: 'SELECT 1;\nSELECT 2;', toSql: 'SELECT 1;\nSELECT 3;' })
    expect(d.textContent).toMatch(/1 line\(s\) added, 1 removed since bbbbbbbb/)
    expect(d.textContent).toMatch(/- SELECT 2;/)
    expect(d.textContent).toMatch(/\+ SELECT 3;/)
  })

  it('a commit that does not contain this script says so plainly', async () => {
    open()
    fireEvent.click(await commit('aaaaaaaa'))
    expect(await screen.findByText('report is not in commit aaaaaaaa.')).toBeInTheDocument()
  })

  it('an old version can be put back into the editor', async () => {
    const { onRestore, onClose } = open()
    fireEvent.click(await commit('bbbbbbbb'))
    await screen.findByLabelText('Script at commit')
    fireEvent.click(screen.getByRole('button', { name: 'Put this version in the editor' }))
    expect(onRestore).toHaveBeenCalledWith('SELECT 1;\nSELECT 2;')
    expect(onClose).toHaveBeenCalled()
  })

  it('shows the repository\'s own uncommitted changes to the file', async () => {
    api.gitDiff.mockResolvedValue({ success: true, diff: 'diff --git a/report.sql b/report.sql\n-SELECT 2;\n+SELECT 9;' })
    open()
    fireEvent.click(await screen.findByRole('button', { name: /Uncommitted changes in the repo/ }))
    const w = await screen.findByLabelText('Uncommitted changes')
    expect(api.gitDiff).toHaveBeenCalledWith('report')
    expect(w.textContent).toMatch(/\+SELECT 9;/)
  })

  it('without git, it explains rather than showing an empty list', async () => {
    api.gitStatus.mockResolvedValue({ success: true, available: false, reason: 'git was not found on PATH' })
    open()
    expect((await screen.findByRole('alert')).textContent).toMatch(/git was not found on PATH/)
    expect(api.gitLog).not.toHaveBeenCalled()
  })
})
