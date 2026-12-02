import { describe, expect, it } from 'vitest'
import { createUndo } from '../../src/wiring/undo'

describe('createUndo', () => {
  it('runs cleanups in reverse, tells the hook each label first, and a failing one does not stop the rest', async () => {
    const ran: string[] = []
    const told: string[] = []
    const undo = createUndo((l) => told.push(l))
    undo.push('a', async () => void ran.push('a'))
    undo.push('b', async () => {
      throw new Error('boom')
    })
    undo.push('c', async () => void ran.push('c'))
    await undo.unwind()
    expect(ran).toEqual(['c', 'a'])
    expect(told).toEqual(['c', 'b', 'a'])
  })

  it('a second unwind runs nothing again, only what was pushed since', async () => {
    const ran: string[] = []
    const undo = createUndo()
    undo.push('a', async () => void ran.push('a'))
    await undo.unwind()
    undo.push('b', async () => void ran.push('b'))
    await undo.unwind()
    expect(ran).toEqual(['a', 'b'])
  })
})
