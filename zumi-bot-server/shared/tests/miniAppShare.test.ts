import { describe, expect, it } from 'vitest'
import {
  MINIAPP_SHARE_ROUTE,
  isMiniAppShareLink,
  mergeIssues,
  miniAppShareUrl,
  parseMiniAppSharePath,
  sortIssues,
  type ShareIssue
} from '../src/miniAppShare'

const T = 'A_-z'.repeat(10) + 'abc'
const issue = (severity: ShareIssue['severity'], title: string, source: ShareIssue['source'] = 'scan'): ShareIssue => ({
  severity,
  title,
  detail: 'd',
  fix: 'f',
  source
})

describe('miniAppShare paths', () => {
  it('parses the token and the data sub-route only', () => {
    expect(MINIAPP_SHARE_ROUTE).toBe('/share/app/')
    expect(parseMiniAppSharePath(`/share/app/${T}`)).toEqual({ token: T, sub: '' })
    expect(parseMiniAppSharePath(`/share/app/${T}/data`)).toEqual({ token: T, sub: 'data' })
    expect(parseMiniAppSharePath('/share/app/bad')).toBeNull()
    expect(parseMiniAppSharePath(`/share/app/${T}/x`)).toBeNull()
    expect(parseMiniAppSharePath(`/share/${T}`)).toBeNull()
  })

  it('builds the url without a doubled slash', () => {
    expect(miniAppShareUrl('https://x.test/', T)).toBe(`https://x.test/share/app/${T}`)
  })
})

describe('miniAppShare link guard', () => {
  const ok = { id: 'i', token: T, appId: 'a', title: 't', createdAt: 1, expiresAt: 2, paused: null, reviewedHash: 'h', dataFindings: ['k'] }
  it('accepts a well-formed link and rejects bad ones', () => {
    expect(isMiniAppShareLink(ok)).toBe(true)
    expect(isMiniAppShareLink({ ...ok, paused: 'data' })).toBe(true)
    expect(isMiniAppShareLink({ ...ok, paused: 'x' })).toBe(false)
    expect(isMiniAppShareLink({ ...ok, dataFindings: [1] })).toBe(false)
    expect(isMiniAppShareLink(null)).toBe(false)
  })
})

describe('miniAppShare issues', () => {
  it('sorts high, medium, low and keeps order within a level', () => {
    const out = sortIssues([issue('low', 'l'), issue('high', 'h1'), issue('medium', 'm'), issue('high', 'h2')])
    expect(out.map((i) => i.title)).toEqual(['h1', 'h2', 'm', 'l'])
  })

  it('keeps every scan issue and drops an AI duplicate by title', () => {
    const scan = [issue('high', 'Secret in code')]
    expect(mergeIssues(scan, [])).toHaveLength(1)
    const merged = mergeIssues(scan, [issue('low', 'secret IN code', 'ai'), issue('medium', 'Other', 'ai')])
    expect(merged.map((i) => i.title)).toEqual(['Secret in code', 'Other'])
  })
})
