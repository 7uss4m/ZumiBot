import { expect, it, vi } from 'vitest'
import { PROOF } from '@zumibot/shared/proof'
import { mergeHandlerAreas } from '../../src/rpc/handlers'
import { createProofHandlers } from '../../src/rpc/handlers/proofHandlers'

function make() {
  const proof = {
    setRecord: vi.fn(async () => {}),
    record: vi.fn(async () => {}),
    canRecord: vi.fn(async () => true),
    host: async () => 'h',
    sendBack: vi.fn(
      async (id: string, _p: string, _at: number, text: string, reply: (i: string, t: string, s: string[]) => Promise<void>) =>
        reply(id, text, ['frame'])
    )
  }
  const reply = vi.fn(async () => {})
  const card = vi.fn(async (id: string) => ({ id }))
  const area = createProofHandlers({ proof, todos: { card } as never }, { taskCards: { reply } as never })
  return { h: mergeHandlerAreas([area]), proof, reply }
}

it('passes checked arguments on', async () => {
  const { h, proof, reply } = make()
  await h['proof:setRecord']!('card', true)
  await h['proof:record']!('card')
  expect(await h['proof:canRecord']!('card')).toBe(true)
  await h['proof:sendBack']!('card', 'p-1', 1200, 'Wrong')
  expect(proof.setRecord).toHaveBeenCalledWith('card', true)
  expect(proof.record).toHaveBeenCalledWith('card')
  expect(reply).toHaveBeenCalledWith('card', 'Wrong', ['frame'])
})

it('refuses a bad moment, text, id or switch', async () => {
  const { h, proof } = make()
  for (const at of [-1, 1.5, NaN, '3', PROOF.maxMs + 1]) await expect(h['proof:sendBack']!('card', 'p', at, 'x')).rejects.toThrow(TypeError)
  for (const text of ['', '  ', 7]) await expect(h['proof:sendBack']!('card', 'p', 0, text)).rejects.toThrow(TypeError)
  await expect(h['proof:sendBack']!('card', '../p', 0, 'x')).rejects.toThrow(TypeError)
  await expect(h['proof:setRecord']!('card', 'yes')).rejects.toThrow(TypeError)
  await expect(h['proof:record']!(3)).rejects.toThrow(TypeError)
  expect(proof.sendBack).not.toHaveBeenCalled()
})
