import { describe, expect, it } from 'vitest'
import type { NotifyPayload } from '@zumibot/shared/notify'
import { notificationData } from '../src/sw/notificationData'
import { clickUrl } from '../src/sw/clickTarget'

const base: NotifyPayload = { v: 1, kind: 'reminder', tag: 't', chatId: null, title: 'x', agent: '', at: 5 }

describe('notificationData', () => {
  it('a card reminder keeps its card, so the click opens the card', () => {
    const data = notificationData({ ...base, card: 'k 1' }, [])
    expect(data.card).toBe('k 1')
    expect(clickUrl(data)).toBe('/todos/k%201')
  })

  it('no card gives null, and the rest is carried over', () => {
    const data = notificationData({ ...base, chatId: 'c1', inbox: true, message: 'm1' }, ['a'])
    expect(data).toMatchObject({ chatId: 'c1', kind: 'reminder', at: 5, agents: ['a'], run: null, message: 'm1', inbox: true, card: null })
  })
})
