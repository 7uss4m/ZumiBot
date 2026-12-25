import { expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { proofMessage } from '../../../src/core/proof/proofPrompt'

it('proof turn ends skip every ordinary reply consumer', () => {
  const source = readFileSync(new URL('../../../src/app.ts', import.meta.url), 'utf8')
  const body = source.split('      onTurnEnd: (e) => {')[1]!.split('\n      },\n      memory:')[0]!
  const names = [
    'notify',
    'reads',
    'conflictRadar',
    'todos',
    'attemptTurnEnded',
    'goals',
    'checks',
    'autopilot',
    'nightShift',
    'remembering',
    'fireChatEvent'
  ]
  const called = vi.fn(() => {
    throw new Error('ordinary reply hook')
  })
  const hooks = names.map(() => new Proxy(called, { get: () => called }))
  const proof = { turnEnded: vi.fn(async () => {}) }
  const end = new Function(...names, 'proof', `return (e) => {${body}\n}`)(...hooks, proof)
  end({ chatId: 'chat', proof: true, outcome: 'ok' })
  expect(called).not.toHaveBeenCalled()
  expect(proof.turnEnded).toHaveBeenCalledOnce()
})
it('asks for app start, honest steps, cleanup and finish in order', () => {
  const message = proofMessage({ title: 'Export', description: 'Filters' })
  const rules = [
    'Start the app',
    'browser_proof_none',
    'browser_proof_start',
    'before and after',
    'failed',
    'Do not change files',
    'Stop processes',
    'browser_proof_finish'
  ]
  let before = -1
  for (const rule of rules) {
    const at = message.indexOf(rule)
    expect(at).toBeGreaterThan(before)
    before = at
  }
})
