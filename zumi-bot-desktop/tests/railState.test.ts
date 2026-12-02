import { describe, expect, it } from 'vitest'
import type { FleetCounts } from '@zumibot/shared/fleet'
import {
  OLDER_AFTER_MS,
  RAIL_WIDTH,
  badgeText,
  contentBounds,
  railIcons,
  railLetters,
  retryDelay,
  retryPlan,
  viewStateAt,
  type ViewState
} from '../src/main/railState'

describe('railLetters', () => {
  it('takes the initials of two words', () => {
    expect(railLetters('This PC')).toBe('TP')
    expect(railLetters('zumibot-mac')).toBe('ZM')
  })
  it('takes the first two letters of one word, only the first capitalised', () => {
    expect(railLetters('Mac')).toBe('Ma')
    expect(railLetters('é')).toBe('É')
  })
  it('keeps whole code points', () => {
    expect(railLetters('🦊 Fox')).toBe('🦊F')
    expect(railLetters('🦊🐻x')).toBe('🦊🐻')
  })
})

describe('badgeText', () => {
  it('is null at zero, the number, then 99+', () => {
    expect(badgeText(0)).toBeNull()
    expect(badgeText(3)).toBe('3')
    expect(badgeText(99)).toBe('99')
    expect(badgeText(120)).toBe('99+')
  })
})

const servers = [
  { id: 'a', label: 'This PC', origin: 'http://127.0.0.1:1' },
  { id: 'b', label: 'Mac', origin: 'https://mac.example' }
]
const counts: FleetCounts = { waiting: 2, unread: true, running: false, newMessages: true }
const NOW = 100_000

function icons(views: Map<string, { state: ViewState; appSince: number | null }>, c: FleetCounts | null, selected = 'b') {
  return railIcons({ servers, selected, views, counts: () => c, now: NOW })
}

describe('railIcons', () => {
  it('is connecting with no view', () => {
    const [a] = icons(new Map(), counts)
    expect(a.state).toBe('connecting')
    expect(a.waiting).toBeNull()
    expect(a.unread).toBe(false)
  })

  it('shows the counts of an app page', () => {
    const [a] = icons(new Map([['a', { state: 'app', appSince: NOW - 10 }]]), counts)
    expect(a).toMatchObject({ state: 'app', waiting: '2', unread: true, newMessages: true, running: false })
  })

  it('is older after the grace period with no report, connecting before it', () => {
    const at = (ms: number) => icons(new Map([['a', { state: 'app' as const, appSince: NOW - ms }]]), null)[0]
    expect(at(OLDER_AFTER_MS + 1)).toMatchObject({ state: 'older', waiting: null, unread: false, newMessages: false, running: false })
    expect(at(OLDER_AFTER_MS - 1).state).toBe('connecting')
  })

  it('passes sign-in and unreachable through with no badges', () => {
    for (const state of ['signin', 'unreachable'] as const) {
      const [a] = icons(new Map([['a', { state, appSince: null }]]), counts)
      expect(a).toMatchObject({ state, waiting: null, unread: false, newMessages: false, running: false })
    }
  })

  it('marks home on the first and selected on the chosen id', () => {
    const [a, b] = icons(new Map(), null, 'b')
    expect([a.home, b.home]).toEqual([true, false])
    expect([a.selected, b.selected]).toEqual([false, true])
    expect(a).toMatchObject({ id: 'a', label: 'This PC', origin: 'http://127.0.0.1:1', letters: 'TP' })
  })
})

describe('contentBounds', () => {
  it('leaves room for the rail only when it shows', () => {
    expect(RAIL_WIDTH).toBe(56)
    expect(contentBounds({ width: 1200, height: 800 }, true)).toEqual({ x: 56, y: 0, width: 1144, height: 800 })
    expect(contentBounds({ width: 1200, height: 800 }, false)).toEqual({ x: 0, y: 0, width: 1200, height: 800 })
  })
  it('never goes negative in a window narrower than the rail', () => {
    expect(contentBounds({ width: 40, height: 800 }, true).width).toBe(0)
  })
})

describe('retryDelay', () => {
  it('doubles from 10 s and caps at 5 min', () => {
    expect([0, 1, 4, 5, 50].map(retryDelay)).toEqual([10_000, 20_000, 160_000, 300_000, 300_000])
  })
})

describe('viewStateAt', () => {
  const o = 'https://zumibot-mac.example.ts.net'
  it('is app on the server origin, signin on its /login', () => {
    expect(viewStateAt(`${o}/`, o, false)).toBe('app')
    expect(viewStateAt(`${o}/chats/1?x=2`, o, false)).toBe('app')
    expect(viewStateAt(`${o}/login`, o, false)).toBe('signin')
    expect(viewStateAt(`${o}/login/2fa`, o, false)).toBe('signin')
  })
  it('is unreachable on a server error or the shell error page', () => {
    expect(viewStateAt(`${o}/`, o, true)).toBe('unreachable')
    expect(viewStateAt('file:///opt/zumibot/pages/error.html', o, false)).toBe('unreachable')
  })
  it('says nothing for another origin', () => {
    expect(viewStateAt('https://evil.example.com/', o, false)).toBeNull()
    expect(viewStateAt('not a url', o, false)).toBeNull()
  })
})

describe('retryPlan', () => {
  it('backs off and counts the attempt', () => {
    expect(retryPlan(0, false)).toEqual({ delay: 10_000, next: 1 })
    expect(retryPlan(3, false)).toEqual({ delay: 80_000, next: 4 })
  })
  it("keeps home's quiet step fixed and uncounted", () => {
    expect(retryPlan(0, true)).toEqual({ delay: 10_000, next: 0 })
    expect(retryPlan(2, true)).toEqual({ delay: 10_000, next: 2 })
  })
  it('a quiet start that gives up retries at the first step, not the cap', () => {
    let attempt = 0
    for (let i = 0; i < 11; i++) attempt = retryPlan(attempt, true).next // ~2 minutes of quiet retries
    expect(retryPlan(attempt, false).delay).toBe(10_000)
  })
})
