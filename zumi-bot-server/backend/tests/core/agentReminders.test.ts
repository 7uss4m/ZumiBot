import { describe, expect, it } from 'vitest'
import { REMIND_ERRORS, type Reminder } from '@zumibot/shared/reminders'
import { agentReminders, CARD_GONE } from '../../src/core/reminders/agentReminders'
import { ReminderService } from '../../src/core/reminders/reminderService'

// 2026-12-18 11:45 UTC.
const NOW = Date.UTC(2026, 11, 18, 11, 45)

function setup(open = new Set<string>(['k1'])) {
  const items = new Map<string, Reminder>()
  const service = new ReminderService({
    store: {
      list: () => [...items.values()],
      get: (id: string) => items.get(id) ?? null,
      put: async (r: Reminder) => void items.set(r.id, r),
      update: async (id: string, fn: (r: Reminder) => Reminder | null) => {
        const r = items.get(id)
        const next = r ? fn(r) : null
        if (next) items.set(id, next)
        return next
      }
    },
    deliver: () => {},
    changed: () => {},
    now: () => NOW,
    newId: () => `r${items.size + 1}`,
    setTimer: () => ({ clear: () => {} })
  })
  const bridge = agentReminders({ reminders: service, timeZone: async () => 'UTC', openCardIds: async () => open, now: () => NOW })
  return { bridge, items }
}

describe('agentReminders', () => {
  it("sets a reminder on the calling chat, by the agent, and answers the time read in the user's zone", async () => {
    const { bridge, items } = setup()
    const r = await bridge.add('c1', 'ann', { text: 'Tell Obada how you are doing', when: 'in 10m' })
    expect(r.at).toBe(NOW + 10 * 60_000)
    expect(r.text).toBe('Tell Obada how you are doing')
    expect(r.answer).toContain('today at 11:55 (UTC)')
    expect([...items.values()]).toMatchObject([{ target: { kind: 'chat', chatId: 'c1' }, via: 'agent', setBy: 'ann', firedAt: null }])
  })

  it('keeps time words in the text as text', async () => {
    const { bridge } = setup()
    expect((await bridge.add('c1', 'ann', { text: 'tomorrow standup notes', when: '5pm' })).text).toBe('tomorrow standup notes')
  })

  it('targets an open card, and refuses one that is done or gone', async () => {
    const { bridge, items } = setup()
    await bridge.add('c1', 'ann', { text: 'Review', when: '5pm', cardId: 'k1' })
    expect([...items.values()][0]?.target).toEqual({ kind: 'card', id: 'k1' })
    await expect(bridge.add('c1', 'ann', { text: 'Review', when: '5pm', cardId: 'gone' })).rejects.toThrow(CARD_GONE)
    expect(items.size).toBe(1)
  })

  it("answers the parser's error so the agent can retry", async () => {
    const { bridge, items } = setup()
    await expect(bridge.add('c1', 'ann', { text: 'x', when: 'whenever' })).rejects.toThrow(REMIND_ERRORS.noTime)
    await expect(bridge.add('c1', 'ann', { text: 'x', when: 'dec 18 9am' })).rejects.toThrow(REMIND_ERRORS.passed)
    expect(items.size).toBe(0)
  })
})
