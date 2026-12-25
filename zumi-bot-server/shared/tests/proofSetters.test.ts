import { expect, it } from 'vitest'
import { addTodos, emptyTodos, setProof, setRecordProof } from '../src/todos'
import type { TodoProof } from '../src/proof'
it('restamps proof settings and results without changing the board revision', () => {
  const f = addTodos(
    emptyTodos(),
    [{ text: 'task' }],
    'user',
    { chatId: null, turn: 't', itemId: 'i', label: '', at: 1 },
    1,
    () => 'card'
  ).file
  const on = setRecordProof(f, 'card', true, 2)
  expect(on.item.recordProof).toBe(true)
  expect(on.item.updatedAt).toBe(2)
  expect(on.file.rev).toBe(f.rev)
  expect(setRecordProof(on.file, 'card', true, 3).file).toBe(on.file)
  expect(setRecordProof(on.file, 'card', false, 3).item.recordProof).toBeUndefined()
  const proof = { id: 'p', state: 'none' } as TodoProof
  const result = setProof(on.file, 'card', proof, 4)
  expect(result.item.proof).toEqual(proof)
  expect(result.file.rev).toBe(f.rev)
  expect(setProof(result.file, 'card', null, 5).item.proof).toBeUndefined()
})
