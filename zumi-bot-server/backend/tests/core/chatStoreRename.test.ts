import { describe, expect, it } from 'vitest'
import { renameTodos } from '../../src/core/store/chatStore'
import { addTodos, emptyTodos, setNightAttempts } from '@zumibot/shared/todos'

describe('renameTodos', () => {
  it('moves nightAttempts agents', () => {
    const from = { chatId: null, turn: 'user', itemId: null, label: 'Added by you', at: 1 }
    const f0 = addTodos(emptyTodos(), [{ text: 'x' }], 'user', from, 5, () => 'c1').file
    const f = setNightAttempts(f0, 'c1', { agents: ['a', 'b'], folder: '/repo' }, 6).file
    const out = renameTodos(f, (n) => (n === 'a' ? 'z' : n))
    expect(out.items[0]!.nightAttempts).toEqual({ agents: ['z', 'b'], folder: '/repo' })
  })
})
