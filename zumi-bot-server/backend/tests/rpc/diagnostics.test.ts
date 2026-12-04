import { describe, expect, it, vi } from 'vitest'
import { createHandlers, type HandlerDeps } from '../../src/rpc/handlers'

function make() {
  const diagnostics = {
    report: vi.fn(async () => ({ at: 1 })),
    servers: vi.fn(async () => ({ servers: [], error: null, at: 1 })),
    markChecked: vi.fn(async () => '2.1.322')
  }
  const h = createHandlers({ diagnostics } as unknown as HandlerDeps)
  return { diagnostics, h }
}

describe('diagnostics handlers', () => {
  it('report and markChecked pass through', async () => {
    const { diagnostics, h } = make()
    expect(await h['diagnostics:report']()).toEqual({ at: 1 })
    expect(await h['diagnostics:markChecked']()).toBe('2.1.322')
    expect(diagnostics.markChecked).toHaveBeenCalledOnce()
  })

  it('servers takes null as a cached answer and only a boolean otherwise', async () => {
    const { diagnostics, h } = make()
    await h['diagnostics:servers'](null)
    await h['diagnostics:servers'](true)
    expect(diagnostics.servers.mock.calls).toEqual([[false], [true]])
    await expect(h['diagnostics:servers']('yes')).rejects.toThrow(/boolean/)
  })
})
