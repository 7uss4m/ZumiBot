import { describe, expect, it } from 'vitest'
import { expiresIn, isShareLink, isShareTtl, parseSharePath, shareUrl } from '../src/share'

const T = 'A_-z'.repeat(10) + 'abc'

describe('share links', () => {
  it('reads a token from a /share/ path only when it is token-shaped', () => {
    expect(parseSharePath(`/share/${T}`)).toBe(T)
    for (const p of ['/share/', '/share/abc', `/share/${T}/x`, `/share/${T}x`, `/shares/${T}`, `/share/${T.slice(0, 42)}.`])
      expect(parseSharePath(p), p).toBeNull()
  })

  it('builds the url from the origin', () => {
    expect(shareUrl('https://bot.example.com/', T)).toBe(`https://bot.example.com/share/${T}`)
  })

  it('knows its ttls', () => {
    expect(isShareTtl('7d')).toBe(true)
    expect(isShareTtl('never')).toBe(false)
  })

  it('checks a stored link', () => {
    const l = { id: 'i', token: T, chatId: 'c', item: null, steps: false, title: 't', createdAt: 1, expiresAt: 2 }
    expect(isShareLink(l)).toBe(true)
    expect(isShareLink({ ...l, token: 'short' })).toBe(false)
  })

  it('says how long a link has left', () => {
    expect(expiresIn(1000, 1000)).toBe('Expired')
    expect(expiresIn(60_000, 0)).toBe('Expires in 1 minute')
    expect(expiresIn(3 * 3_600_000, 0)).toBe('Expires in 3 hours')
    expect(expiresIn(7 * 86_400_000, 0)).toBe('Expires in 7 days')
  })
})
