import { describe, expect, it } from 'vitest'
import type { RememberingThreadView } from '@zumibot/shared/remembering'
import { budgetField, budgetLine, budgetText, heldLine, threadLine } from '../src/state/remembering'

const thread = (over: Partial<RememberingThreadView> = {}): RememberingThreadView => ({
  routineId: 'r1',
  chatId: 'c1',
  chatTitle: 'Trip',
  subject: 'Flight prices to Lisbon',
  since: Date.UTC(2026, 2, 4, 12),
  lastFinding: null,
  endsAt: Date.UTC(2026, 5, 1, 12),
  enabled: true,
  ...over
})
const now = Date.UTC(2026, 2, 10, 12)

describe('remembering: threadLine', () => {
  it('titles with the subject and says nothing new yet', () => {
    expect(threadLine(thread(), now, 'UTC')).toEqual({
      title: 'Flight prices to Lisbon',
      meta: 'since Mar 4 · ends Jun 1 · nothing new yet'
    })
  })

  it('shows the last finding instead', () => {
    expect(threadLine(thread({ lastFinding: 'Fares dropped to $90' }), now, 'UTC').meta).toBe(
      'since Mar 4 · ends Jun 1 · Fares dropped to $90'
    )
  })

  it('says paused when the thread is switched off', () => {
    expect(threadLine(thread({ enabled: false }), now, 'UTC').meta).toBe('paused · since Mar 4 · ends Jun 1 · nothing new yet')
  })

  it('leaves out the end when none is set and uses the given zone', () => {
    expect(threadLine(thread({ endsAt: null, since: Date.UTC(2026, 2, 4, 23, 30) }), now, 'Asia/Tokyo').meta).toBe(
      'since Mar 5 · nothing new yet'
    )
  })
})

describe('remembering: budgetLine', () => {
  it('reads spent of budget this week', () => {
    expect(budgetLine(0.4, 2)).toBe('$0.40 of $2.00 this week')
  })
})

describe('remembering: budgetField', () => {
  it('accepts an amount and refuses empty or bad text', () => {
    expect(budgetField('2.5')).toEqual({ value: 2.5, error: null })
    expect(budgetField('').value).toBeNull()
    expect(budgetField('').error).toMatch(/Enter an amount/)
    expect(budgetField('abc').error).toMatch(/Enter an amount/)
  })
})

describe('remembering: budgetText', () => {
  it('keeps a touched draft such as "1." when the saved value is 1', () => {
    expect(budgetText('1.', 1, true)).toBe('1.')
  })
  it('keeps an invalid draft "0." through a push', () => {
    expect(budgetText('0.', 2, true)).toBe('0.')
  })
  it('keeps a longer draft when a reply for an earlier keystroke arrives', () => {
    expect(budgetText('1.5', 1, true)).toBe('1.5')
  })
  it('replaces an untouched field with the saved amount', () => {
    expect(budgetText('2', 3.5, false)).toBe('3.50')
  })
})

describe('remembering: heldLine', () => {
  it('counts findings waiting to be shared, and is null with none', () => {
    expect(heldLine(0)).toBeNull()
    expect(heldLine(1)).toBe('1 finding waiting to be shared')
    expect(heldLine(3)).toBe('3 findings waiting to be shared')
  })
})
