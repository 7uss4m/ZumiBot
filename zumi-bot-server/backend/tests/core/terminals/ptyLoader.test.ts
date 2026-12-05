import { describe, expect, it } from 'vitest'
import { loadPty } from '../../../src/core/terminals/ptyLoader'

describe('ptyLoader', () => {
  it('resolves to a spawn or a short error, never throws, and is cached', async () => {
    const first = await loadPty()
    if ('error' in first) expect(first.error.length).toBeGreaterThan(0)
    else expect(typeof first.spawn).toBe('function')
    expect(await loadPty()).toBe(first)
  })
})
