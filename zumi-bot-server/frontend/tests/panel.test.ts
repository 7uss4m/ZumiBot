import { describe, expect, it } from 'vitest'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { panelMessage, shellMessage } from '@zumibot/shared/webPanel'
import { NOT_IN_PANEL, isNotInPanel, panelChats, panelError } from '../src/state/panel'

const agents = [{ name: 'web-dev' }] as AgentSummary[]
const chat = (id: string, o: Partial<ChatMeta> = {}) => ({ id, agentName: 'web-dev', title: `Chat ${id}`, updatedAt: 1, ...o }) as ChatMeta

describe('the panel’s list', () => {
  it('shows what the user can write in, newest first', () => {
    const list = [
      chat('a', { updatedAt: 1 }),
      chat('b', { updatedAt: 3 }),
      chat('old', { archivedAt: 5 }),
      chat('asked', { asked: {} as never }),
      chat('site', { embed: {} as never }),
      chat('orphan', { agentName: 'gone' })
    ]
    expect(panelChats(list, agents, '').map((c) => c.id)).toEqual(['b', 'a'])
  })
  it('searches every chat, past the ones it lists', () => {
    const many = Array.from({ length: 80 }, (_, i) => chat(`c${i}`, { updatedAt: i, title: i === 0 ? 'Needle' : 'Hay' }))
    expect(panelChats(many, agents, '')).toHaveLength(50)
    expect(panelChats(many, agents, ' needle ').map((c) => c.id)).toEqual(['c0'])
  })
  it('says a method it lacks in words', () => {
    const e = panelError(new Error('Unknown method: vault:list'))
    expect((e as Error).message).toBe(NOT_IN_PANEL)
    expect(isNotInPanel(e)).toBe(true)
    expect(panelError('x')).toBe('x')
  })
})

describe('messages between the page and the extension', () => {
  it('drops what neither side knows', () => {
    expect(panelMessage({ type: 'pick', tabId: 4 })).toEqual({ type: 'pick' })
    expect(shellMessage({ type: 'code', code: 'a'.repeat(43) })).not.toBeNull()
    for (const bad of [null, 'code', { type: 'code', code: 'short' }, { type: 'picked' }, { type: 'eval', text: 'x' }])
      expect(shellMessage(bad)).toBeNull()
    for (const bad of [null, { type: 'token' }]) expect(panelMessage(bad)).toBeNull()
  })
})
