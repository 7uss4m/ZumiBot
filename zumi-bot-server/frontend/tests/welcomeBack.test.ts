import { describe, expect, it } from 'vitest'
import { awayFor, digestEmpty, usd, WELCOME_PING_MS, type WelcomeDigest } from '@zumibot/shared/welcomeBack'
import { digestKey, pingDue, welcomeCount } from '../src/state/welcomeBack'

const d = (o: Partial<WelcomeDigest> = {}): WelcomeDigest => ({
  since: 0,
  until: 1,
  shipped: { lines: [], more: 0 },
  waiting: { lines: [], more: 0 },
  failed: { lines: [], more: 0 },
  cost: { totalUsd: 0, agents: [] },
  ...o
})
const line = { text: 't', at: 0, target: { kind: 'chat' as const, chatId: 'c' } }

describe('welcome back', () => {
  it('pings only while the tab shows, at most once a minute', () => {
    expect(pingDue(WELCOME_PING_MS, 0, true)).toBe(true)
    expect(pingDue(WELCOME_PING_MS - 1, 0, true)).toBe(false)
    expect(pingDue(WELCOME_PING_MS, 0, false)).toBe(false)
  })
  it('counts every line, more included', () => {
    expect(welcomeCount(d({ shipped: { lines: [line], more: 2 }, failed: { lines: [line], more: 0 } }))).toBe(4)
  })
  it('keys a card by its gap', () => {
    expect(digestKey(null)).toBe('')
    expect(digestKey(d({ since: 5, until: 9 }))).toBe('5:9')
  })
  it('says how long and how much', () => {
    expect(awayFor(3 * 3_600_000)).toBe('3 hours')
    expect(awayFor(26 * 3_600_000)).toBe('1 day 2 hours')
    expect(awayFor(45 * 60_000)).toBe('45 minutes')
    expect(usd(0.001)).toBe('<$0.01')
    expect(usd(0.426)).toBe('$0.43')
    expect(usd(12.4)).toBe('$12')
  })
  it('is empty with no line and no spend', () => {
    expect(digestEmpty(d())).toBe(true)
    expect(digestEmpty(d({ cost: { totalUsd: 1, agents: [] } }))).toBe(false)
    expect(digestEmpty(d({ waiting: { lines: [line], more: 0 } }))).toBe(false)
  })
})
