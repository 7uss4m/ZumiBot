import { describe, expect, it, vi } from 'vitest'
import { createTwinHandlers } from '../../src/rpc/handlers/twinHandlers'

const make = () => {
  const twin = {
    status: vi.fn(async () => null as never),
    setSettings: vi.fn(async () => null as never),
    entries: vi.fn(async () => []),
    review: vi.fn(async () => null as never),
    learnFromHistory: vi.fn(async () => 3)
  }
  return { twin, h: createTwinHandlers({ twin }) }
}

describe('twin handlers', () => {
  it('passes a settings patch with exact keys only', async () => {
    const { twin, h } = make()
    await h['twin:set']({ enabled: true, threshold: 0.7 })
    expect(twin.setSettings).toHaveBeenCalledWith({ enabled: true, threshold: 0.7 })
    expect(() => h['twin:set']({ enabled: true, other: 1 })).toThrow('unknown key other')
    expect(() => h['twin:set']({ threshold: '0.7' })).toThrow('threshold must be a number')
    expect(() => h['twin:set'](null)).toThrow('patch must be an object')
  })

  it('passes a whole report schedule and refuses a bad one', async () => {
    const { twin, h } = make()
    const report = { freq: 'weekly', time: '21:00', weekday: 5, monthDay: 1 }
    await h['twin:set']({ report })
    expect(twin.setSettings).toHaveBeenCalledWith({ report })
    expect(() => h['twin:set']({ report: { ...report, time: '25:00' } })).toThrow('report is not a valid schedule')
  })

  it('checks the review verdict and the limit', async () => {
    const { twin, h } = make()
    await h['twin:review']('e1', 'wrong', 'Jest')
    expect(twin.review).toHaveBeenCalledWith('e1', 'wrong', 'Jest')
    await h['twin:review']('e1', 'right', undefined)
    expect(twin.review).toHaveBeenLastCalledWith('e1', 'right', null)
    expect(() => h['twin:review']('e1', 'maybe', null)).toThrow("verdict must be 'right' or 'wrong'")
    await h['twin:entries'](undefined)
    expect(twin.entries).toHaveBeenCalledWith(50)
    expect(() => h['twin:entries'](0)).toThrow('limit must be 1 to 500')
  })

  it('learns from history', async () => {
    const { h } = make()
    expect(await h['twin:learn']()).toBe(3)
  })
})
