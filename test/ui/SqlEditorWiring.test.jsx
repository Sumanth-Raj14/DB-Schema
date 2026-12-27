import { describe, it, expect } from 'vitest'
import sqlEditorSrc from '../../src/components/SqlEditor.jsx?raw'
import snippetPickerSrc from '../../src/components/SnippetPicker.jsx?raw'
import mongoToolsSrc from '../../src/components/MongoToolsModal.jsx?raw'
import topNavSrc from '../../src/components/TopNav.jsx?raw'
import dataModalSrc from '../../src/components/DataModal.jsx?raw'
import appSrc from '../../src/App.jsx?raw'

// A static map, because a specifier built from a variable is not analysable by
// Vite and made the whole run exit non-zero while every test passed.
const SOURCES = {
  'components/SqlEditor.jsx': sqlEditorSrc,
  'components/SnippetPicker.jsx': snippetPickerSrc,
  'components/MongoToolsModal.jsx': mongoToolsSrc,
  'components/TopNav.jsx': topNavSrc,
  'components/DataModal.jsx': dataModalSrc,
  'App.jsx': appSrc,
}
const read = async (p) => {
  const src = SOURCES[p]
  if (src == null) throw new Error(`No source registered for ${p} — add it to SOURCES.`)
  return src
}

// The repeated failure in this project is a feature that is BUILT and then not
// reachable. These read the source rather than mounting SqlEditor, whose
// dependency tree is large — the question here is only "is it connected", which
// the import and call sites answer.


describe('the new editor libraries are actually connected', () => {
  it('B1: error look-up explains failures in the errors panel', async () => {
    const src = await read('components/SqlEditor.jsx')
    expect(src).toMatch(/import \{ lookupError \}/)
    expect(src).toMatch(/lookupError\(engineKind/)
  })

  it('B2: every failure path records into the session error log', async () => {
    const src = await read('components/SqlEditor.jsx')
    expect(src).toMatch(/createErrorLog/)
    // Both failure sites — a single Run and a statement inside Run all.
    expect(src.match(/noteError\(/g)?.length).toBeGreaterThanOrEqual(3)
    expect(src).toMatch(/errorsOpen && \(/)
  })

  it('B19: DELIMITER is stripped before anything reaches the driver', async () => {
    const src = await read('components/SqlEditor.jsx')
    expect(src).toMatch(/import \{ stripDelimiters \}/)
    expect(src).toMatch(/stripDelimiters\(q\)/)
    // and the stripped text is what actually runs
    expect(src).toMatch(/bindParams\(sqlToRun/)
  })

  it('B16: the snippet picker is scoped to the connection engine', async () => {
    const picker = await read('components/SnippetPicker.jsx')
    expect(picker).toMatch(/snippetsFor\(engine/)
    expect(picker).toMatch(/hiddenCount\(engine/)
    // ...and the hidden count is rendered, not just computed
    expect(picker).toMatch(/hidden > 0 &&/)

    const editor = await read('components/SqlEditor.jsx')
    expect(editor).toMatch(/engine=\{activeConnection\?\.type \|\| null\}/)
  })

  it('B33: the editor dialect comes from the catalogue, not the engine name', async () => {
    const src = await read('components/SqlEditor.jsx')
    expect(src).toMatch(/DIALECT_BY_KIND/)
    expect(src).not.toMatch(/t\.startsWith\('postgres'\)/)
  })

  it('B18: the server log is reachable from the Tools menu', async () => {
    const nav = await read('components/TopNav.jsx')
    expect(nav).toMatch(/setActiveModal\('serverLogs'\)/)
    const app = await read('App.jsx')
    expect(app).toMatch(/activeModal === 'serverLogs'/)
    expect(app).toMatch(/<ServerLogsModal/)
  })

  it('B29: HTML and SQL export are in the grid export menu', async () => {
    const grid = await read('components/DataModal.jsx')
    expect(grid).toMatch(/exportHtml/)
    expect(grid).toMatch(/exportInsertSql/)
    expect(grid).toMatch(/\['HTML', exportHtml/)
    expect(grid).toMatch(/\['SQL', exportInsertSql/)
  })
})

describe('B20: Mongo templates are reachable', () => {
  it('the command templates have a tab in the Mongo tools modal', async () => {
    const mongo = await read('components/MongoToolsModal.jsx')
    expect(mongo).toMatch(/from '\.\.\/utils\/mongoTemplates'/)
    expect(mongo).toMatch(/\['templates', 'Templates'\]/)
    expect(mongo).toMatch(/tab === 'templates' &&/)
  })
})

describe('B23: alias-aware completion is reachable', () => {
  it('registers an extra completion source WITHOUT replacing the built-in ones', async () => {
    const src = await read('components/SqlEditor.jsx')
    expect(src).toMatch(/import \{ aliasContext \}/)
    expect(src).toMatch(/aliasContext\(ctx\.state\.doc\.toString\(\)/)
    // Through the language data facet. Using autocompletion's `override` would
    // REPLACE every source and silently kill table and keyword completion.
    expect(src).toMatch(/language\.data\.of\(\{ autocomplete: aliasCompletion \}\)/)
    expect(src).not.toMatch(/override: \[aliasCompletion/)
  })
})
