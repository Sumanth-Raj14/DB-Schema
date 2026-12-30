// A snippet typed by its shortcut, or inserted from the picker, leaves blanks that Tab moves between.
import { describe, it, expect } from 'vitest'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { snippet, nextSnippetField } from '@codemirror/autocomplete'
import { editorSnippet } from '../../src/utils/snippets.js'

function insert(body, values) {
  // several cursors, as the app's editor setup allows
  const view = new EditorView({ state: EditorState.create({ doc: '', extensions: EditorState.allowMultipleSelections.of(true) }), parent: document.body })
  snippet(editorSnippet(body, values))(view, null, 0, 0)
  const picked = () => view.state.selection.ranges.map((r) => view.state.sliceDoc(r.from, r.to))
  return { view, picked, text: () => view.state.doc.toString() }
}

describe('snippet blanks', () => {
  it('are selected in order, every copy of one together, and the caret comes last', () => {
    const e = insert('SELECT * FROM ${table:orders} WHERE ${table:orders}.id = ${id} $0;')
    expect(e.text()).toBe('SELECT * FROM orders WHERE orders.id = id ;')
    expect(e.picked()).toEqual(['orders', 'orders'])
    nextSnippetField(e.view)
    expect(e.picked()).toEqual(['id'])
    nextSnippetField(e.view)
    expect(e.view.state.selection.main.head).toBe(e.text().length - 1)
  })

  it('a value filled in beforehand is plain text, and braces stay braces', () => {
    const e = insert("SELECT '{\"a\": 1}' AS ${name:doc} FROM ${table:t}, \\${x};", { name: 'doc', table: 'people' })
    expect(e.text()).toBe("SELECT '{\"a\": 1}' AS doc FROM people, ${x};")
    expect(e.picked()).toEqual(['doc'])
  })
})
