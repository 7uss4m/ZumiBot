import { describe, expect, it } from 'vitest'
import { linkMenuUrl } from '../../src/state/linkMenu'

describe('linkMenuUrl', () => {
  it('keeps http(s) links and resolves relative ones', () => {
    expect(linkMenuUrl('https://example.com/a?b=1', 'http://localhost:3000')).toBe('https://example.com/a?b=1')
    expect(linkMenuUrl('/chats/1', 'http://localhost:3000')).toBe('http://localhost:3000/chats/1')
  })
  it('refuses other schemes and empty hrefs', () => {
    expect(linkMenuUrl('javascript:alert(1)', 'http://localhost:3000')).toBeNull()
    expect(linkMenuUrl('mailto:a@b.c', 'http://localhost:3000')).toBeNull()
    expect(linkMenuUrl(undefined, 'http://localhost:3000')).toBeNull()
  })
})
