import { describe, expect, it, vi } from 'vitest'
import { createGrokInfo, parseGrokModels } from '../../src/core/grok/grokInfo'

const OUT = `You are logged in with cursor.com.

Default model: grok-4.7

Available models:
  * grok-4.7 (default)
  - grok-4.6
  - composer-2.5
  - grok-4.5
`
const IDS = ['grok-4.7', 'grok-4.6', 'composer-2.5', 'grok-4.5']

describe('parseGrokModels', () => {
  it('reads the real output', () => expect(parseGrokModels(OUT)).toEqual(IDS))
  it('survives ANSI colour codes', () => {
    const c = OUT.replace(/(grok-4\.\d|composer-2\.5)/g, '\x1b[1m$1\x1b[0m')
    expect(parseGrokModels(c)).toEqual(IDS)
  })
  it('returns [] for empty, garbage or a missing header', () => {
    expect(parseGrokModels('')).toEqual([])
    expect(parseGrokModels('hello world\n- grok-4.7\n')).toEqual([])
  })
})

describe('createGrokInfo', () => {
  it('not found', async () => {
    const list = vi.fn()
    expect(await createGrokInfo({ locate: async () => null, list })()).toEqual({ found: false, models: [] })
    expect(list).not.toHaveBeenCalled()
  })
  it('list failure is found with no models, then retries', async () => {
    const list = vi.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce(IDS)
    const info = createGrokInfo({ locate: async () => '/bin/grok', list })
    expect(await info()).toEqual({ found: true, models: [] })
    expect(await info()).toEqual({ found: true, models: IDS })
    expect(list).toHaveBeenCalledTimes(2)
  })
  it('caches the first non-empty list', async () => {
    const list = vi.fn().mockResolvedValue(IDS)
    const info = createGrokInfo({ locate: async () => '/bin/grok', list })
    await info()
    expect(await info()).toEqual({ found: true, models: IDS })
    expect(list).toHaveBeenCalledTimes(1)
  })
})
