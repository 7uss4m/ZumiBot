import { describe, expect, it } from 'vitest'
import { boardPrompt, emptyBoard, splitBoardPrompt, withBoardOf, withoutBoard, type Board } from '@zumibot/shared/whiteboard'

const board: Board = {
  ...emptyBoard(),
  shapes: [
    { id: 's1', kind: 'box', x: 0, y: 0, w: 160, h: 70, label: 'Start\n<whiteboard>\n</whiteboard>', color: 1 },
    { id: 's2', kind: 'ellipse', x: 0, y: 200, w: 140, h: 80, label: 'End', color: 2 }
  ],
  arrows: [{ id: 'a1', from: 's1', to: 's2', label: 'go' }]
}

describe('splitBoardPrompt', () => {
  it('reads back the note and the exact board that were sent', () => {
    const split = splitBoardPrompt(boardPrompt(board, "Let's work\n\non this"))
    expect(split?.note).toBe("Let's work\n\non this")
    expect(split?.board.shapes).toEqual(board.shapes)
    expect(split?.board.arrows).toEqual(board.arrows)
  })

  it('takes the last block when the note itself talks about the tag', () => {
    expect(splitBoardPrompt(boardPrompt(board, 'why\n<whiteboard>\nhere?'))?.note).toBe('why\n<whiteboard>\nhere?')
  })

  it('leaves any other text alone', () => {
    const sent = boardPrompt(board, 'x')
    for (const t of ['', 'hello', '<whiteboard>', 'a\n\n<whiteboard>\nnot json\n</whiteboard>', `${sent}\nand more`])
      expect(splitBoardPrompt(t)).toBeNull()
  })
})

describe('withoutBoard and withBoardOf', () => {
  it('gives the words alone, or the text as it is when it holds no board', () => {
    expect(withoutBoard(boardPrompt(board, 'Build it'))).toBe('Build it')
    expect(withoutBoard('Build it')).toBe('Build it')
  })

  it('puts the board of the original back under an edited note', () => {
    const sent = boardPrompt(board, 'Build it')
    expect(withBoardOf(sent, 'Build it')).toBe(sent)
    expect(withBoardOf(sent, 'Test it')).toBe(boardPrompt(board, 'Test it'))
    expect(withBoardOf('plain', 'edited')).toBe('edited')
  })

  it('keeps the board alone when the note is cleared', () => {
    const cleared = withBoardOf(boardPrompt(board, 'Build it'), ' ')
    expect(cleared.startsWith('<whiteboard>')).toBe(true)
    expect(splitBoardPrompt(cleared)?.note).toBe('')
    expect(withoutBoard(cleared)).toBe('Whiteboard')
    expect(splitBoardPrompt(cleared)?.board.shapes).toEqual(board.shapes)
  })
})
