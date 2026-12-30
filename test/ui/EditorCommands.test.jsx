import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

// The gates these cover (B8, B24, B26, B35) are all "the library exists but is
// it WIRED". So this mounts the real SqlEditor and drives its real buttons,
// with only CodeMirror swapped for a textarea plus a fake EditorView — the
// editor's own rendering is not what can be wrong here, the plumbing is.

const view = {
  doc: '',
  sel: { from: 0, to: 0 },
  focus: vi.fn(),
}

// Minimal EditorView surface, exactly what SqlEditor reaches for.
const fakeView = {
  get state() {
    return {
      doc: {
        toString: () => view.doc,
        get length() { return view.doc.length },
        lineAt(pos) {
          const before = view.doc.slice(0, pos).split('\n')
          const number = before.length
          const from = pos - before[before.length - 1].length
          return { number, from, to: from + (view.doc.split('\n')[number - 1] ?? '').length }
        },
      },
      selection: { main: { from: view.sel.from, to: view.sel.to, head: view.sel.to } },
      sliceDoc: (a, b) => view.doc.slice(a, b),
    }
  },
  dispatch(tr) {
    if (tr.changes) {
      const { from, to, insert } = tr.changes
      view.doc = view.doc.slice(0, from) + insert + view.doc.slice(to)
      onChangeSpy(view.doc)
    }
    if (tr.selection) view.sel = { from: tr.selection.anchor, to: tr.selection.anchor }
  },
  focus: view.focus,
}

let onChangeSpy = () => {}

vi.mock('@uiw/react-codemirror', async () => {
  const React = await import('react')
  const Mock = ({ value, onChange, onCreateEditor }) => {
    React.useEffect(() => { onCreateEditor?.(fakeView) }, [onCreateEditor])
    onChangeSpy = onChange
    return React.createElement('textarea', {
      'aria-label': 'sql',
      value,
      onChange: (e) => onChange(e.target.value),
    })
  }
  return {
    default: Mock,
    keymap: { of: () => [] },
    EditorView: { lineWrapping: [], updateListener: { of: () => [] } },
    Prec: { highest: (x) => x },
    ExternalChange: { of: () => ({}) },
  }
})

const api = {
  listDatabases: vi.fn(async () => ({ success: true, databases: ['app'] })),
  introspectSchema: vi.fn(async () => ({
    success: true,
    tables: [
      { schema: 'dbo', name: 'users', columns: [{ name: 'id' }, { name: 'email' }] },
      { schema: 'sales', name: 'orders', columns: [{ name: 'id' }] },
    ],
  })),
  listHistory: vi.fn(async () => ({ success: true, history: [] })),
  listScripts: vi.fn(async () => ({ success: true, scripts: [] })),
  recordHistory: vi.fn(async () => ({ success: true })),
  executeQuery: vi.fn(async () => ({ success: true, rows: [], fields: [], rowCount: 0, ms: 1 })),
  cancelQuery: vi.fn(async () => ({})),
}
vi.mock('../../src/utils/api', () => ({ api: new Proxy({}, { get: (_t, k) => apiRef[k] }) }))
let apiRef = api

const toast = vi.fn()
let connection = { id: 1, name: 'live', type: 'mssql', database: 'app' }
vi.mock('../../src/contexts/SchemaContext', () => ({
  useSchema: () => ({ activeConnection: connection, toast, theme: 'light', setActiveTab: vi.fn(), setQueryResults: vi.fn() }),
}))

const { default: SqlEditor } = await import('../../src/components/SqlEditor.jsx')

// The editor is the source of truth for the text, so a test "types" by setting
// the fake document and letting the component read it back.
const setDoc = (text, sel) => {
  view.doc = text
  view.sel = sel || { from: 0, to: 0 }
}

const runBtn = () => screen.getByRole('button', { name: /^Run(?: selection)?$/ })

const mounted = async () => {
  render(<SqlEditor />)
  await waitFor(() => expect(api.introspectSchema).toHaveBeenCalled())
}

beforeEach(() => {
  vi.clearAllMocks()
  apiRef = api
  connection = { id: 1, name: 'live', type: 'mssql', database: 'app' }
  setDoc('')
  localStorage.clear()
})
afterEach(cleanup)

describe('B8 — run only the selected SQL', () => {
  it('sends just the selection, never the statements around it', async () => {
    await mounted()
    const script = 'SELECT 1;\nDROP TABLE audit;\nSELECT 2;'
    const from = script.indexOf('SELECT 2')
    setDoc(script, { from, to: from + 8 })

    fireEvent.click(runBtn())

    await waitFor(() => expect(api.executeQuery).toHaveBeenCalled())
    const sent = api.executeQuery.mock.calls[0][1]
    expect(sent).toBe('SELECT 2')
    expect(sent).not.toContain('DROP')
  })

  it('runs the whole script when nothing is selected', async () => {
    await mounted()
    setDoc('SELECT 1;\nSELECT 2;')
    fireEvent.click(runBtn())
    await waitFor(() => expect(api.executeQuery).toHaveBeenCalled())
    expect(api.executeQuery.mock.calls[0][1]).toBe('SELECT 1;\nSELECT 2;')
  })
})

describe('B8 — find and replace, and moving statements', () => {
  const openFind = () => fireEvent.click(screen.getByRole('button', { name: /Find/ }))

  it('a replacement scoped to the selection leaves the rest of the script alone', async () => {
    await mounted()
    const script = 'SELECT a FROM t1;\nSELECT a FROM t2;'
    setDoc(script, { from: 0, to: script.indexOf('\n') })

    openFind()
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: 'a' } })
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'b' } })
    fireEvent.click(screen.getByRole('button', { name: /Replace in/ }))

    expect(view.doc).toBe('SELECT b FROM t1;\nSELECT a FROM t2;')
  })

  it('a regex that could run away is still held inside the selection', async () => {
    await mounted()
    setDoc('one\ntwo', { from: 0, to: 3 })
    openFind()
    fireEvent.click(screen.getByLabelText(/Regex/))
    fireEvent.change(screen.getByLabelText('Find'), { target: { value: '.*' } })
    fireEvent.change(screen.getByLabelText('Replace with'), { target: { value: 'X' } })
    fireEvent.click(screen.getByRole('button', { name: /Replace in/ }))

    expect(view.doc).toBe('X\ntwo')
  })

  it('moves a whole statement, not just the line the caret is on', async () => {
    await mounted()
    setDoc('SELECT a,\n  b\nFROM t1;\nSELECT 2;', { from: 0, to: 0 })
    openFind()
    const [up, down] = screen.getAllByRole('button', { name: /Statement/ })
    fireEvent.click(up)   // already the first statement: a no-op, not a scramble
    expect(view.doc).toBe('SELECT a,\n  b\nFROM t1;\nSELECT 2;')

    fireEvent.click(down)
    expect(view.doc).toBe('SELECT 2;\nSELECT a,\n  b\nFROM t1;')
  })
})

describe('B26 — clean up code pasted from a host language', () => {
  it('turns a Java string literal back into SQL', async () => {
    await mounted()
    setDoc('String sql = "SELECT * FROM users "\n  + "WHERE id = " + id;')
    fireEvent.click(screen.getByRole('button', { name: /Unquote/ }))
    expect(view.doc).toBe('SELECT * FROM users WHERE id = ?')
  })

  it('refuses to mangle ordinary SQL that merely contains quotes', async () => {
    await mounted()
    const sql = "SELECT * FROM users WHERE city = 'NY'"
    setDoc(sql)
    fireEvent.click(screen.getByRole('button', { name: /Unquote/ }))
    expect(view.doc).toBe(sql)
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('not a string literal'), 'info')
  })
})

describe('B24 — schema refresh and the default-schema menu', () => {
  it('re-reads the schema after DDL, and not after a plain SELECT', async () => {
    await mounted()
    const calls = () => api.introspectSchema.mock.calls.length
    const before = calls()

    setDoc('SELECT 1')
    fireEvent.click(runBtn())
    await waitFor(() => expect(api.executeQuery).toHaveBeenCalledTimes(1))
    expect(calls()).toBe(before)

    setDoc('CREATE TABLE t (id int)')
    fireEvent.click(runBtn())
    await waitFor(() => expect(calls()).toBe(before + 1))
  })

  it('offers SQL Server its schemas, and offers no menu to Postgres', async () => {
    await mounted()
    const menu = screen.getByLabelText('Default schema')
    expect([...menu.options].map((o) => o.value)).toEqual(['', 'dbo', 'sales'])

    cleanup()
    connection = { id: 2, name: 'pg', type: 'postgresql', database: 'app' }
    await mounted()
    expect(screen.queryByLabelText('Default schema')).toBeNull()
  })

  it('qualifies a table outside the chosen default schema', async () => {
    await mounted()
    fireEvent.change(screen.getByLabelText('Default schema'), { target: { value: 'dbo' } })

    // The explorer's ▶ runs SELECT * for that table.
    const peeks = screen.getAllByTitle(/SELECT \*/)
    fireEvent.click(peeks[0])                        // dbo.users → bare
    await waitFor(() => expect(api.executeQuery).toHaveBeenCalled())
    expect(api.executeQuery.mock.calls[0][1]).toContain('FROM [users]')

    fireEvent.click(peeks[1])                        // sales.orders → qualified
    await waitFor(() => expect(api.executeQuery).toHaveBeenCalledTimes(2))
    expect(api.executeQuery.mock.calls[1][1]).toContain('FROM [sales].[orders]')
  })
})

describe('B35 — the completion source is registered, not overridden', () => {
  it('adds sources through the language data facet', async () => {
    const src = (await import('../../src/components/SqlEditor.jsx?raw')).default
    expect(src).toMatch(/language\.data\.of\(\{ autocomplete: identifierCompletion \}\)/)
    expect(src).toMatch(/language\.data\.of\(\{ autocomplete: aliasCompletion \}\)/)
    // `override` would replace every source, taking keyword completion with it.
    expect(src).not.toMatch(/override:/)
    // Identifiers are boosted above the -1 lang-sql gives keywords.
    expect(src).toMatch(/boost: Math\.max\(1,/)
  })
})
