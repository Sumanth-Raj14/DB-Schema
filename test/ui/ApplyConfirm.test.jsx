import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../src/utils/api', () => ({ api: { getConnections: vi.fn(), applyMigration: vi.fn() } }))
vi.mock('../../src/utils/dialogs.js', () => ({ askText: vi.fn() }))

import { api } from '../../src/utils/api'
import { askText } from '../../src/utils/dialogs.js'
import { applyMigration } from '../../src/utils/applyMigration'

const SQL = 'ALTER TABLE t DROP COLUMN a;'

describe('applying from the diagram or the advisor', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.applyMigration.mockResolvedValue([{ success: true }])
    api.getConnections.mockResolvedValue({ connections: [
      { id: 1, name: 'live', environment: 'production' }, { id: 2, name: 'scratch' },
    ] })
  })

  it('sends nothing to a production connection until its name is typed', async () => {
    askText.mockResolvedValue(null)
    expect((await applyMigration(1, SQL)).ok).toBe(false)
    expect(api.applyMigration).not.toHaveBeenCalled()

    askText.mockResolvedValue('live')
    expect((await applyMigration(1, SQL)).ok).toBe(true)
    expect(api.applyMigration).toHaveBeenCalledTimes(1)
  })

  it('does not ask for other connections', async () => {
    expect((await applyMigration(2, SQL)).ok).toBe(true)
    expect(askText).not.toHaveBeenCalled()
  })
})
