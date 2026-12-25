import { it, expect, vi } from 'vitest'
import { TurnTimes } from '../../../src/core/usage/turnTimes'
it('loads, refines once per tool, records success and forgets', async () => {
  let now = 0
  const append = vi.fn().mockResolvedValue(undefined),
    emit = vi.fn()
  const s = new TurnTimes({
    store: {
      load: async () => Array.from({ length: 5 }, () => ({ agent: 'a', at: 0, ms: 100, chars: 10, attach: false, tools: ['Bash'] })),
      append,
      renameAgent: async () => {}
    },
    emit,
    now: () => now
  })
  s.start('c', 'a', { chars: 10, attach: false })
  await vi.waitFor(() => expect(s.list()[0].expectedMs).toBe(100))
  emit.mockClear()
  s.tool('c', 'a', 'Bash')
  s.tool('c', 'a', 'Bash')
  expect(emit).toHaveBeenCalledTimes(1)
  now = 200
  s.end('c', 'a', { ok: true, stopped: false })
  expect(append).toHaveBeenCalledWith({ agent: 'a', at: 200, ms: 200, chars: 10, attach: false, tools: ['Bash'] })
  expect(s.list()).toEqual([])
  expect(emit.mock.calls.at(-1)?.[0].endedAt).toBe(200)
  for (const result of [
    { ok: false, stopped: false },
    { ok: true, stopped: true }
  ]) {
    s.start('c', 'a', { chars: 0, attach: false })
    s.end('c', 'a', result)
  }
  expect(append).toHaveBeenCalledTimes(1)
  s.start('c', 'a', { chars: 0, attach: false })
  emit.mockClear()
  s.forget('c')
  expect(s.list()).toEqual([])
  expect(emit).not.toHaveBeenCalled()
})
it('contains append failures', async () => {
  const s = new TurnTimes({
    store: {
      load: async () => [],
      append: async () => {
        throw Error('disk')
      },
      renameAgent: async () => {}
    },
    emit: () => {},
    now: () => 0
  })
  s.start('c', 'a', { chars: 0, attach: false })
  expect(() => s.end('c', 'a', { ok: true, stopped: false })).not.toThrow()
  await new Promise((r) => setTimeout(r, 0))
})
it('ends under the renamed identity while its history rewrite is pending', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  const append = vi.fn().mockResolvedValue(undefined)
  const s = new TurnTimes({ store: { load: async () => [], append, renameAgent: () => gate }, emit: () => {}, now: () => 10 })
  s.start('c', 'old', { chars: 3, attach: false })
  const renamed = s.renameAgent('old', 'new')
  await new Promise((r) => setTimeout(r, 0))
  s.end('c', 'old', { ok: true, stopped: false })
  release()
  await renamed
  expect(append.mock.calls[0]?.[0].agent).toBe('new')
  expect(s.list()).toEqual([])
})
