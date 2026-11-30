import { describe, expect, it } from 'vitest'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { emptyNewChatDraft } from '../src/state/newChat'
import { STARTERS, chatUsed, ownAgents, pickStarter, showStarters } from '../src/state/starters'

const agent = (name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/agents/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...extra
})
const zumi = agent(ZUMI_BOT_NAME, { builtIn: true })
const someChat = { id: 'c1', sessionId: 's1', title: 'Hi', inFlight: false } as ChatMeta

describe('showStarters', () => {
  it('shows on a first run: no chats, nothing typed, Zumi Bot there', () => {
    expect(showStarters(emptyNewChatDraft, [], [zumi])).toBe(true)
  })
  it('goes once the user has used a chat, so a power user never sees them again', () => {
    expect(showStarters(emptyNewChatDraft, [someChat], [zumi])).toBe(false)
  })
  it('goes while something is typed, and in group mode', () => {
    expect(showStarters({ ...emptyNewChatDraft, text: 'hi' }, [], [zumi])).toBe(false)
    expect(showStarters({ ...emptyNewChatDraft, mode: 'group' }, [], [zumi])).toBe(false)
  })
  it('needs a working built-in Zumi Bot to answer them', () => {
    expect(showStarters(emptyNewChatDraft, [], [agent('reviewer')])).toBe(false)
    expect(showStarters(emptyNewChatDraft, [], [agent(ZUMI_BOT_NAME, { builtIn: true, error: 'bad' })])).toBe(false)
  })
})

describe('pickStarter', () => {
  it('writes the text into the box and picks Zumi Bot, sending nothing', () => {
    const next = pickStarter({ ...emptyNewChatDraft, agentName: 'reviewer' }, STARTERS[0].text)
    expect(next).toMatchObject({ agentName: ZUMI_BOT_NAME, text: STARTERS[0].text, mode: 'single' })
  })
})

describe('chatUsed', () => {
  const chat = (extra: Partial<ChatMeta> = {}): ChatMeta =>
    ({
      id: 'c',
      agentName: ZUMI_BOT_NAME,
      sessionId: null,
      cwd: '/x',
      title: '',
      createdAt: 0,
      updatedAt: 0,
      inFlight: false,
      ...extra
    }) as ChatMeta
  it("doesn't count the empty chat opening an agent makes, so first-run help stays", () => {
    expect(chatUsed(chat())).toBe(false)
    expect(showStarters(emptyNewChatDraft, [chat()], [zumi])).toBe(true)
  })
  it('counts a chat once a turn ran, a reply came back, it runs, it has a title, or it is a room', () => {
    expect(chatUsed(chat({ sessionId: 's1' }))).toBe(true)
    expect(chatUsed(chat({ replyAt: 1 }))).toBe(true)
    expect(chatUsed(chat({ inFlight: true }))).toBe(true)
    expect(chatUsed(chat({ title: 'Plan my week' }))).toBe(true)
    expect(chatUsed(chat({ agentName: '', group: { members: ['a', 'b'] } as ChatMeta['group'] }))).toBe(true)
  })
})

describe('ownAgents', () => {
  it("lists the user's own working agents, never the built-in or a broken one", () => {
    const list = ownAgents([zumi, agent('reviewer'), agent('broken', { error: 'bad' }), agent('writer')])
    expect(list.map((a) => a.name)).toEqual(['reviewer', 'writer'])
  })
  it('caps the row', () => {
    expect(ownAgents(['a', 'b', 'c', 'd', 'e'].map((n) => agent(n))).length).toBe(3)
  })
})
