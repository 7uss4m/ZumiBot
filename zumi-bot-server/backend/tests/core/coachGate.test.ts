import { describe, expect, it } from 'vitest'
import type { ChatItem } from '@zumibot/shared/types'
import { correctionGate, typedByUser } from '../../src/core/coach/coachGate'

describe('correctionGate', () => {
  it.each([
    'no, use pnpm',
    'Nope. Wrong file',
    "don't add comments",
    'stop using npm',
    'always run the tests first',
    'never commit',
    'use pnpm instead',
    'I told you to use tabs',
    'from now on write in British English',
    'why did you delete that?',
    'لا تستخدم npm',
    'من الآن اكتب بالعربية'
  ])('hits %j', (text) => {
    expect(correctionGate(text)).toBe(true)
  })

  it.each(['thanks, looks good', 'add a login page', 'now do the same for the footer', 'notice the bug in line 4', 'what is the status?'])(
    'misses %j',
    (text) => {
      expect(correctionGate(text)).toBe(false)
    }
  )
})

describe('typedByUser', () => {
  const user = { type: 'user', id: 'u', text: 'hi', ts: 1 } as const
  it('is true for a plain user item', () => {
    expect(typedByUser(user)).toBe(true)
  })
  it.each([
    ['from', { from: 'helper' }],
    ['workflowSent', { workflowSent: { workflow: 'w', run: 'r' } }],
    ['run', { run: { id: 'r' } }],
    ['auto', { auto: true }]
  ])('is false with %s', (_n, extra) => {
    expect(typedByUser({ ...user, ...extra } as unknown as ChatItem)).toBe(false)
  })
  it('is false for an assistant item', () => {
    expect(typedByUser({ type: 'assistant', id: 'a', text: 'x', ts: 1 })).toBe(false)
  })
})
