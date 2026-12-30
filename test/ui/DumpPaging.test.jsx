import { describe, it, expect, vi } from 'vitest'

vi.mock('../../src/utils/api', () => ({ api: { fetchRows: vi.fn() } }))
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
