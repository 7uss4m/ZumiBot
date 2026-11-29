import { EditorState, TextSelection } from '@tiptap/pm/state'
import { Schema, type Node } from '@tiptap/pm/model'
import { describe, expect, it } from 'vitest'
import { editorRef } from '../src/composerExtensions'

// editorRef reads `spec.code` of the parent node and the mark named `code`, so the schema only needs those.
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    code_block: { group: 'block', content: 'text*', code: true },
    text: { group: 'inline' }
  },
  marks: { code: { code: true } }
})

const para = (...c: Node[]): Node => schema.node('paragraph', null, c)
const doc = (...b: Node[]): Node => schema.node('doc', null, b)
const text = (t: string, code = false): Node => schema.text(t, code ? [schema.marks.code.create()] : undefined)

// Caret at `pos`, or a range when `to` is given.
const at = (d: Node, pos: number, to = pos): EditorState => {
  const state = EditorState.create({ schema, doc: d })
  return state.apply(state.tr.setSelection(TextSelection.create(d, pos, to)))
}

describe('editorRef', () => {
  it('finds `#fix` at the end of a paragraph, from the `#`', () => {
    const d = doc(para(text('see #fix')))
    // Position 1 is the paragraph start: `see ` takes 4, so the `#` is at 5.
    expect(editorRef(at(d, 9))).toEqual({ from: 5, to: 9, query: 'fix' })
  })

  it('finds a bare `#` with an empty query', () => {
    const d = doc(para(text('#')))
    expect(editorRef(at(d, 2))).toEqual({ from: 1, to: 2, query: '' })
  })

  it('is null inside a code block', () => {
    const d = doc(schema.node('code_block', null, [text('#fix')]))
    expect(editorRef(at(d, 5))).toBeNull()
  })

  it('is null when the text carries the code mark', () => {
    const d = doc(para(text('#fix', true)))
    expect(editorRef(at(d, 5))).toBeNull()
  })

  it('is null for `C#`, a `#` glued to a word', () => {
    const d = doc(para(text('C#')))
    expect(editorRef(at(d, 3))).toBeNull()
  })

  it('is null while a range is selected', () => {
    const d = doc(para(text('#fix')))
    expect(editorRef(at(d, 2, 5))).toBeNull()
  })
})
