import { describe, it, expect, vi } from 'vitest'

vi.mock('../../src/utils/api', () => ({ api: { fetchRows: vi.fn(), openSnapshot: vi.fn(), closeSnapshot: vi.fn() } }))
import { api } from '../../src/utils/api'
import { buildSqlDump, dumpMessage } from '../../src/utils/sqlDumpExport.js'

const col = (name, isPk) => ({ name, type: 'integer', dataType: 'integer', nullable: false, isPk })
const table = (name, key) => ({ schema: 'main', name, kind: 'table', primaryKey: key, columns: [col('id', key.length > 0)], foreignKeys: [], indexes: [], uniques: [] })
const model = { engine: 'sqlite', database: 'a', schemas: [{ name: 'main', tables: [table('keyed', ['id']), table('loose', []), table('small', [])] }] }

describe('SQL backup of a table longer than one page', () => {
  it('reads in key order, and says which tables have no key to order by', async () => {
    api.fetchRows.mockImplementation(async (_c, { table: t, page, pageSize }) => {
      const all = Array.from({ length: t === 'small' ? 3 : 1500 }, (_, i) => ({ id: i }))
      return { success: true, rows: all.slice(page * pageSize, (page + 1) * pageSize) }
    })
    const d = await buildSqlDump(1, model)
    expect(api.fetchRows.mock.calls.find((c) => c[1].table === 'keyed')[1].tieBreak).toEqual(['id'])
    expect(d.unordered).toEqual(['main.loose'])
    expect(d.sql).toContain('-- WARNING: main.loose has no primary key')
    expect(d.sql).not.toContain('main.keyed has no primary key')
    expect(d.sql).toContain('changed while this backup was made')
    const [text, kind] = dumpMessage(d, 'Saved')
    expect([kind, /rows may be missing or doubled in it: main\.loose/.test(text), /not complete/.test(text)]).toEqual(['warn', true, false])
  })
})

describe('SQL backup from one snapshot', () => {
  it('reads every table through it, a table with no key read through a page at a time, and closes it', async () => {
    api.openSnapshot.mockResolvedValue({ success: true, sessionId: 'snap-1' })
    api.closeSnapshot.mockResolvedValue({ success: true })
    api.fetchRows.mockReset()
    api.fetchRows.mockImplementation(async (_c, { table: t, page, pageSize }) => {
      const all = Array.from({ length: t === 'small' ? 3 : 1500 }, (_, i) => ({ id: i }))
      return { success: true, rows: all.slice(page * pageSize, (page + 1) * pageSize) }
    })
    const d = await buildSqlDump(1, model, { database: 'a' })
    expect(api.openSnapshot).toHaveBeenCalledWith(1, 'a')
    const calls = api.fetchRows.mock.calls.map((c) => c[1])
    expect(calls.every((a) => a.snapshot === 'snap-1')).toBe(true)
    expect(calls.filter((a) => a.table === 'loose').map((a) => [a.whole, a.page, a.cap])).toEqual([[true, 0, 1000000], [true, 1, 1000000]])
    expect(calls.filter((a) => a.table === 'keyed').map((a) => [a.whole, a.page])).toEqual([[false, 0], [false, 1]])
    expect(d.rows).toBe(3003)
    expect(d.unordered).toEqual([])
    expect(d.sql).not.toContain('has no primary key')
    expect(api.closeSnapshot).toHaveBeenCalledWith('snap-1')
  })
})
