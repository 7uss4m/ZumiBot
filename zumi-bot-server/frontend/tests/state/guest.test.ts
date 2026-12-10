import { describe, expect, it } from 'vitest'
import type { GuestChat } from '@zumibot/shared/invite'
import type { ChatItem, ItemsPage } from '@zumibot/shared/types'
import { emptyGuest, expiresLabel, guestReducer, waitingLine, type GuestState } from '../../src/state/guest'

const user = (id: string, text: string): ChatItem => ({ type: 'user', id, text, ts: 1 })
const asst = (id: string, text: string): ChatItem => ({ type: 'assistant', id, text, ts: 2 })
const chat = (id: string, o: Partial<GuestChat> = {}): GuestChat => ({ id, title: id, running: false, paused: false, updatedAt: 1, ...o })
const page = (items: ChatItem[], seq: number, start = 0): ItemsPage => ({ items, start, seq, quoted: [] })

const loaded = (items: ChatItem[], seq: number): GuestState =>
  guestReducer(emptyGuest, { kind: 'loaded', chatId: 'c1', page: page(items, seq) })

describe('guestReducer', () => {
  it('a loaded page becomes the chat view and marks it loaded', () => {
    const s = loaded([user('u1', 'hi')], 1)
    expect(s.views.c1.view.items.map((i) => i.id)).toEqual(['u1'])
    expect(s.views.c1.loaded).toBe(true)
    expect(s.views.c1.sync.held).toBe(1)
  })

  it('an items delta that fits is spliced in after the loaded items', () => {
    let s = loaded([user('u1', 'hi')], 1)
    s = guestReducer(s, {
      kind: 'push',
      push: { chatId: 'c1', kind: 'items', seq: 2, base: 1, from: 1, items: [asst('a1', 'hello')], clearStreaming: false }
    })
    expect(s.views.c1.view.items.map((i) => i.id)).toEqual(['u1', 'a1'])
    expect(s.views.c1.sync.held).toBe(2)
    expect(s.views.c1.reload).toBe(false)
  })

  it('a delta built on a list the view does not hold is dropped and asks for a reload', () => {
    let s = loaded([user('u1', 'hi')], 1)
    s = guestReducer(s, {
      kind: 'push',
      push: { chatId: 'c1', kind: 'items', seq: 5, base: 4, from: 1, items: [asst('a1', 'x')], clearStreaming: false }
    })
    expect(s.views.c1.view.items.map((i) => i.id)).toEqual(['u1'])
    expect(s.views.c1.reload).toBe(true)
  })

  it('a whole list (base null) replaces the items even for a chat not loaded yet, without a reload', () => {
    const s = guestReducer(emptyGuest, {
      kind: 'push',
      push: { chatId: 'c1', kind: 'items', seq: 3, base: null, from: 0, items: [user('u1', 'a'), asst('a1', 'b')], clearStreaming: true }
    })
    expect(s.views.c1.view.items).toHaveLength(2)
    expect(s.views.c1.reload).toBe(false)
  })

  it('text deltas stream and the next items push with clearStreaming ends them', () => {
    let s = loaded([user('u1', 'hi')], 1)
    s = guestReducer(s, { kind: 'push', push: { chatId: 'c1', kind: 'delta', text: 'Hel' } })
    s = guestReducer(s, { kind: 'push', push: { chatId: 'c1', kind: 'delta', text: 'lo' } })
    expect(s.views.c1.view.streaming).toBe('Hello')
    s = guestReducer(s, {
      kind: 'push',
      push: { chatId: 'c1', kind: 'items', seq: 2, base: 1, from: 1, items: [asst('a1', 'Hello')], clearStreaming: true }
    })
    expect(s.views.c1.view.streaming).toBe('')
  })

  it('waiting pushes set and clear the flag', () => {
    let s = loaded([user('u1', 'hi')], 1)
    s = guestReducer(s, { kind: 'push', push: { chatId: 'c1', kind: 'waiting', waiting: true } })
    expect(s.views.c1.waiting).toBe(true)
    s = guestReducer(s, { kind: 'push', push: { chatId: 'c1', kind: 'waiting', waiting: false } })
    expect(s.views.c1.waiting).toBe(false)
  })

  it('a chat push replaces that chat in the list and adds a new one at the top', () => {
    let s = guestReducer(emptyGuest, { kind: 'chats', chats: [chat('c1', { title: 'Old' }), chat('c2', { updatedAt: 5 })] })
    s = guestReducer(s, {
      kind: 'push',
      push: { chatId: 'c1', kind: 'chat', chat: chat('c1', { title: 'New', running: true, updatedAt: 9 }) }
    })
    expect(s.chats.find((c) => c.id === 'c1')).toMatchObject({ title: 'New', running: true })
    s = guestReducer(s, { kind: 'push', push: { chatId: 'c3', kind: 'chat', chat: chat('c3', { updatedAt: 20 }) } })
    expect(s.chats.map((c) => c.id)).toEqual(['c3', 'c1', 'c2'])
  })

  it('ended keeps the page on the ended state, whatever comes after', () => {
    let s = guestReducer(emptyGuest, { kind: 'ended' })
    s = guestReducer(s, { kind: 'push', push: { chatId: 'c1', kind: 'waiting', waiting: true } })
    expect(s.ended).toBe(true)
  })

  it('resync marks every loaded chat for a reload (after a reconnect)', () => {
    let s = loaded([user('u1', 'hi')], 1)
    s = guestReducer(s, { kind: 'resync' })
    expect(s.views.c1.reload).toBe(true)
  })

  it('loadStart clears the reload mark and blocks a second load', () => {
    let s = guestReducer(loaded([user('u1', 'hi')], 1), { kind: 'resync' })
    s = guestReducer(s, { kind: 'loadStart', chatId: 'c1' })
    expect(s.views.c1.reload).toBe(false)
    expect(s.views.c1.sync.loading).toBe(true)
  })

  it('resync asks again for a chat whose load failed, and clears the error', () => {
    let s = guestReducer(emptyGuest, { kind: 'loadStart', chatId: 'c1' })
    s = guestReducer(s, { kind: 'loadFailed', chatId: 'c1' })
    s = guestReducer(s, { kind: 'resync' })
    expect(s.views.c1.reload).toBe(true)
    expect(s.views.c1.error).toBe(false)
  })

  it('a failed load is not retried by itself', () => {
    let s = guestReducer(emptyGuest, { kind: 'loadStart', chatId: 'c1' })
    s = guestReducer(s, { kind: 'loadFailed', chatId: 'c1' })
    expect(s.views.c1.error).toBe(true)
    expect(s.views.c1.sync.loading).toBe(false)
  })
})

describe('waitingLine', () => {
  it('is the guest-safe text of the last held notice, else a fixed line', () => {
    const held: ChatItem = { type: 'notice', id: 'n1', kind: 'held', text: 'Waiting for the owner to approve a step', ts: 3 }
    expect(waitingLine([user('u1', 'x'), held])).toBe('Waiting for the owner to approve a step')
    expect(waitingLine([user('u1', 'x')])).toBe('Waiting for the owner to approve a step')
  })
})

describe('expiresLabel', () => {
  const now = 1_000_000_000_000
  const H = 3_600_000
  it('days', () => expect(expiresLabel(now + 6 * 24 * H + 5 * 60_000, now)).toBe('expires in 6 days'))
  it('one day is singular', () => expect(expiresLabel(now + 25 * H, now)).toBe('expires in 1 day'))
  it('hours', () => expect(expiresLabel(now + 3 * H + 10 * 60_000, now)).toBe('expires in 3 hours'))
  it('minutes', () => expect(expiresLabel(now + 12 * 60_000 + 20_000, now)).toBe('expires in 12 minutes'))
  it('under a minute reads as one minute', () => expect(expiresLabel(now + 20_000, now)).toBe('expires in 1 minute'))
  it('past expiry', () => expect(expiresLabel(now - 1, now)).toBe('expired'))
})
