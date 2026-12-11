import { describe, expect, it } from 'vitest'
import type { InviteScope, InviteView } from '@zumibot/shared/invite'
import { GUEST_NAME_MAX } from '@zumibot/shared/invite'
import type { ChatMeta } from '@zumibot/shared/types'
import { dialogDismissible, guestBadge, inviteForm, invitesFor, sharedChip, spentLabel } from '../../src/state/invites'

const chatScope: InviteScope = { kind: 'chat', chatId: 'c1' }
const agentScope: InviteScope = { kind: 'agent', agent: 'helper' }

const view = (id: string, scope: InviteScope, o: Partial<InviteView> = {}): InviteView => ({
  id,
  scope,
  guestName: 'Ali',
  createdAt: 1,
  expiresAt: 2,
  spendCapUsd: 5,
  spentUsd: 1.2,
  allowPlans: false,
  title: 'T',
  ...o
})

const input = (o: Partial<Parameters<typeof inviteForm>[0]> = {}): Parameters<typeof inviteForm>[0] => ({
  scope: chatScope,
  name: 'Ali',
  ttl: '7d',
  cap: '5',
  allowPlans: false,
  ...o
})

describe('inviteForm', () => {
  it('builds an InviteCreate from good input', () => {
    expect(inviteForm(input())).toEqual({
      ok: true,
      value: { scope: chatScope, guestName: 'Ali', ttl: '7d', spendCapUsd: 5, allowPlans: false }
    })
  })

  it('trims the name', () => {
    const r = inviteForm(input({ name: '  Ali  ' }))
    expect(r.ok && r.value.guestName).toBe('Ali')
  })

  it('rejects an empty or blank name', () => {
    expect(inviteForm(input({ name: '   ' }))).toEqual({ ok: false, error: 'Enter a name for the guest' })
  })

  it('rejects a name over the limit', () => {
    const r = inviteForm(input({ name: 'a'.repeat(GUEST_NAME_MAX + 1) }))
    expect(r).toEqual({ ok: false, error: `The name can be at most ${GUEST_NAME_MAX} characters` })
    expect(inviteForm(input({ name: 'a'.repeat(GUEST_NAME_MAX) })).ok).toBe(true)
  })

  it('rejects control and invisible characters in the name', () => {
    expect(inviteForm(input({ name: 'Al​i' })).ok).toBe(false)
    expect(inviteForm(input({ name: 'Al\ni' })).ok).toBe(false)
  })

  it("reads '' as no cap and '5' as 5", () => {
    const none = inviteForm(input({ cap: '' }))
    expect(none.ok && none.value.spendCapUsd).toBeNull()
    const five = inviteForm(input({ cap: '5' }))
    expect(five.ok && five.value.spendCapUsd).toBe(5)
    const cents = inviteForm(input({ cap: ' $2.5 ' }))
    expect(cents.ok && cents.value.spendCapUsd).toBe(2.5)
  })

  it("rejects '0', 'abc' and a negative cap", () => {
    const bad = { ok: false, error: 'Spend cap must be a number above 0' }
    expect(inviteForm(input({ cap: '0' }))).toEqual(bad)
    expect(inviteForm(input({ cap: 'abc' }))).toEqual(bad)
    expect(inviteForm(input({ cap: '-1' }))).toEqual(bad)
  })

  it('rejects a cap above the maximum', () => {
    expect(inviteForm(input({ cap: '10001' }))).toEqual({ ok: false, error: 'Spend cap can be at most $10,000' })
  })

  it('carries the plans switch and the scope', () => {
    const r = inviteForm(input({ allowPlans: true, scope: agentScope }))
    expect(r.ok && r.value.allowPlans).toBe(true)
    expect(r.ok && r.value.scope).toEqual(agentScope)
  })
})

describe('invitesFor', () => {
  const list = [view('a', chatScope), view('b', agentScope), view('c', { kind: 'chat', chatId: 'c2' }), view('d', chatScope)]

  it('keeps only the invites of that exact scope', () => {
    expect(invitesFor(list, chatScope).map((i) => i.id)).toEqual(['a', 'd'])
    expect(invitesFor(list, agentScope).map((i) => i.id)).toEqual(['b'])
    expect(invitesFor(list, { kind: 'agent', agent: 'other' })).toEqual([])
  })
})

describe('spentLabel', () => {
  it('shows spent of the cap', () => {
    expect(spentLabel(view('a', chatScope, { spentUsd: 1.2, spendCapUsd: 5 }))).toBe('$1.20 of $5.00')
  })

  it('says no cap when there is none', () => {
    expect(spentLabel(view('a', chatScope, { spentUsd: 1.2, spendCapUsd: null }))).toBe('$1.20, no cap')
    expect(spentLabel(view('a', chatScope, { spentUsd: 0, spendCapUsd: null }))).toBe('$0.00, no cap')
  })
})

describe('sharedChip', () => {
  const chat = (o: Partial<ChatMeta> = {}): Pick<ChatMeta, 'id' | 'invite'> => ({ id: 'c1', ...o })

  it('is null when nothing covers the chat', () => {
    expect(sharedChip(chat(), [])).toBeNull()
    expect(sharedChip(chat(), [view('a', { kind: 'chat', chatId: 'c2' })])).toBeNull()
    expect(sharedChip(chat(), [view('a', agentScope)])).toBeNull()
  })

  it('names the guest of a live chat invite', () => {
    expect(sharedChip(chat(), [view('a', chatScope, { guestName: 'Ali' })])).toBe('Shared with Ali')
  })

  it('names the guest of the agent invite that made the chat', () => {
    expect(sharedChip(chat({ invite: 'b' }), [view('b', agentScope, { guestName: 'Sam' }), view('x', agentScope)])).toBe('Shared with Sam')
  })

  it('folds several guests into the first and a count', () => {
    const list = [
      view('a', chatScope, { guestName: 'Ali' }),
      view('b', chatScope, { guestName: 'Sam' }),
      view('c', chatScope, { guestName: 'Lee' })
    ]
    expect(sharedChip(chat(), list)).toBe('Shared with Ali +2')
  })

  it('still marks a chat an ended agent invite made', () => {
    expect(sharedChip(chat({ invite: 'gone' }), [])).toBe('Guest chat')
  })
})

describe('guestBadge', () => {
  it('names the guest', () => {
    expect(guestBadge('Ali')).toBe('Ali (guest)')
  })
})

describe('dialogDismissible', () => {
  it('lets Esc and a backdrop click close the form, but not the one-time link', () => {
    expect(dialogDismissible(null)).toBe(true)
    expect(dialogDismissible('https://x.example/invite/abc')).toBe(false)
  })
})
