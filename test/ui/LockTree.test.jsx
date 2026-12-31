import { it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import { analyseLocks, summarise } from '../../server/lockChain.js'

vi.mock('../../src/utils/api', () => ({ api: { blockingChain: vi.fn(), listReports: vi.fn(), killSession: vi.fn() } }))
import { api } from '../../src/utils/api'
import DbHealthModal from '../../src/components/DbHealthModal.jsx'

afterEach(cleanup)

const show = (rows) => {
  const analysis = analyseLocks(rows)
  api.blockingChain.mockResolvedValue({ success: true, ...analysis, summary: summarise(analysis) })
  api.listReports.mockResolvedValue({ success: true, reports: [] })
  render(<DbHealthModal open connection={{ id: 1, name: 'db', type: 'postgresql' }} onClose={() => {}} />)
}
const row = (pid, ...blockedBy) => ({ pid, blocked_by: blockedBy, query: `update t${pid}` })
const listed = () => [...document.querySelectorAll('[style*="padding-left"]')].map((n) => [n.textContent.match(/update t(\d+)/)[1], n.style.paddingLeft])

it('lists every session in the pile-up, however far back, indented by depth', async () => {
  show([row(10), row(11, 10), row(12, 11), row(13, 12), row(14, 10)])
  await screen.findByText('update t13')
  expect(listed()).toEqual([['11', '0px'], ['12', '18px'], ['13', '36px'], ['14', '0px']])
  expect(document.body.textContent).toContain('behind 12')
})

it('lists those stuck behind a deadlock, which has no root to hang them from', async () => {
  show([row(1, 2), row(2, 1), row(3, 1), row(4, 3)])
  await screen.findByText('update t4')
  expect(listed()).toEqual([['3', '0px'], ['4', '18px']])
})
