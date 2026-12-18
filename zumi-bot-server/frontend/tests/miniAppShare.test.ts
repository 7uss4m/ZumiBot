import { describe, expect, it } from 'vitest'
import type { MiniAppShareReview, ShareIssue } from '@zumibot/shared/miniAppShare'
import { canShare, dataPaused, fixMessage, pauseText, reportView } from '../src/state/miniAppShare'

const issue = (severity: ShareIssue['severity'], title: string, source: ShareIssue['source'] = 'scan'): ShareIssue => ({
  severity,
  title,
  detail: 'd',
  fix: `fix ${title}`,
  source
})

const review = (over: Partial<MiniAppShareReview> = {}): MiniAppShareReview => ({
  reviewId: 'r',
  appId: 'a',
  codeHash: 'h',
  createdAt: 0,
  live: false,
  scan: [],
  ai: { summary: 'A tracker.', exposes: [{ what: 'Notes', detail: 'all of them' }], issues: [] },
  ...over
})

describe('miniAppShare reportView', () => {
  it('sorts high first and merges scan with ai, keeping scan issues', () => {
    const v = reportView(
      review({
        scan: [issue('low', 'Scan low'), issue('high', 'Key in code')],
        ai: { summary: 's', exposes: [], issues: [issue('medium', 'Ai medium', 'ai'), issue('high', 'key in code', 'ai')] }
      })
    )
    expect(v.issues.map((i) => i.title)).toEqual(['Key in code', 'Ai medium', 'Scan low'])
    expect(v.hasHigh).toBe(true)
    expect(v.aiFailed).toBe(false)
    expect(v.summary).toBe('s')
  })
  it('hasHigh is false without a high issue', () => {
    expect(reportView(review({ scan: [issue('low', 'x')] })).hasHigh).toBe(false)
  })
  it('an AI failure still shows the scan', () => {
    const v = reportView(review({ scan: [issue('high', 'Key')], ai: { error: 'timeout' } }))
    expect(v.aiFailed).toBe(true)
    expect(v.issues.map((i) => i.title)).toEqual(['Key'])
    expect(v.exposes).toEqual([])
    expect(v.hasHigh).toBe(true)
  })
  it('liveLine only when the app is live', () => {
    expect(reportView(review()).liveLine).toBeNull()
    expect(reportView(review({ live: true })).liveLine).toBe('Data keeps updating: future refreshes will show here too.')
  })
})

describe('miniAppShare canShare', () => {
  it('blocks a high issue until acknowledged', () => {
    expect(canShare({ hasHigh: true }, false)).toBe(false)
    expect(canShare({ hasHigh: true }, true)).toBe(true)
    expect(canShare({ hasHigh: false }, false)).toBe(true)
  })
})

describe('miniAppShare fixMessage', () => {
  it('starts with the prefix and lists one line per issue', () => {
    const msg = fixMessage('Notes', [issue('high', 'Key in code'), issue('low', 'Open data')])
    expect(msg).toBe(
      'Before I share the mini-app "Notes", fix these security issues:\n- [high] Key in code: fix Key in code\n- [low] Open data: fix Open data'
    )
  })
})

describe('miniAppShare pauseText', () => {
  it('names each pause in plain words', () => {
    expect(pauseText(null)).toBeNull()
    expect(pauseText('code')).toBe('Paused: code changed')
    expect(pauseText('data')).toBe('A data update looked like it contains a secret; shared links stopped sending data')
  })
  it('dataPaused finds a data-paused link', () => {
    expect(dataPaused([{ paused: 'code' }, { paused: 'data' }] as never)).toBe(true)
    expect(dataPaused([{ paused: 'code' }] as never)).toBe(false)
  })
})
