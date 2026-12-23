import { describe, expect, it, vi } from 'vitest'
import { createTeleportHandlers } from '../../src/rpc/handlers/teleportHandlers'

const service = () => ({
  options: vi.fn(async () => ({ refusal: null, targets: [] })),
  check: vi.fn(async () => ({}) as never),
  move: vi.fn(async () => {}),
  bringBack: vi.fn(async () => {}),
  cancel: vi.fn(async () => true),
  unlock: vi.fn(async () => {})
})
const to = { id: 'p1', dir: 'out' }

describe('teleport handlers', () => {
  it('pass checked arguments on', async () => {
    const teleport = service()
    const h = createTeleportHandlers({ teleport })
    await h['teleport:move']('c', { ...to, extra: 1 }, { ignored: ['.env'], folder: '/r' })
    expect(teleport.move).toHaveBeenCalledWith('c', to, { ignored: ['.env'], folder: '/r' })
    await h['teleport:check']('c', to, '')
    expect(teleport.check).toHaveBeenCalledWith('c', to, undefined)
  })

  it('refuse a bad target, option or path before the service sees it', () => {
    const teleport = service()
    const h = createTeleportHandlers({ teleport })
    for (const args of [
      ['c', { id: 'p1', dir: 'up' }, { ignored: [] }],
      ['c', to, { ignored: ['../x'] }],
      ['c', to, { ignored: '.env' }],
      ['c', to, { ignored: [], more: 1 }],
      [1, to, { ignored: [] }]
    ])
      expect(() => h['teleport:move'](...args), JSON.stringify(args)).toThrow()
    expect(teleport.move).not.toHaveBeenCalled()
  })

  it('say so when the server has no teleport', () => {
    expect(() => createTeleportHandlers({})['teleport:options']('c')).toThrow(/not available/)
  })
})
