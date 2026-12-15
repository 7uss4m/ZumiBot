import { describe, expect, it } from 'vitest'
import type { AgentSummary, ChatItem, ChatMeta } from '@zumibot/shared/types'
import { TURN_INTO_APP_PROMPT, canTurnIntoApp, chatHasData, showTurnIntoApp, textHasData } from '../src/state/chatToApp'

const agent = (name: string, o: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/agents/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...o
})
const agents = [agent('coder'), agent('codexer', { provider: 'codex' })]
const chat = (o: Partial<ChatMeta> = {}): ChatMeta =>
  ({ id: 'c1', agentName: 'coder', title: 't', createdAt: 1, updatedAt: 1, inFlight: false, replyAt: 5, ...o }) as ChatMeta
const reply = (text: string): ChatItem => ({ type: 'assistant', id: 'a', text, ts: 1 })
const TABLE = '| Item | Cost |\n| --- | ---: |\n| Rent | 900 |'

describe('textHasData', () => {
  it('sees a markdown table', () => {
    expect(textHasData(TABLE)).toBe(true)
  })

  it('sees a list of three or more lines, bullets, numbers or checkboxes', () => {
    expect(textHasData('Plan:\n- one\n- two\n- three')).toBe(true)
    expect(textHasData('1. a\n2. b\n3) c')).toBe(true)
    expect(textHasData('- [ ] buy milk\n- [x] pay rent\n* call mum')).toBe(true)
    expect(textHasData('- one\n- two')).toBe(false)
  })

  it('sees five or more numbers', () => {
    expect(textHasData('Sales were 120, 340, 1,200.50, 75% and $9 this week.')).toBe(true)
    expect(textHasData('I fixed 2 bugs in 3 files.')).toBe(false)
  })

  it('ignores fenced code', () => {
    expect(textHasData('Here:\n```ts\nconst a = [1, 2, 3, 4, 5, 6]\n- x\n- y\n- z\n```\nDone.')).toBe(false)
  })

  it('reads plain prose as no data', () => {
    expect(textHasData('Sure, I can help you write that email.')).toBe(false)
  })
})

describe('chatHasData', () => {
  it('reads user and agent text only', () => {
    expect(chatHasData([reply('hello')])).toBe(false)
    expect(chatHasData([reply('hello'), { type: 'user', id: 'u', text: TABLE, ts: 1 }])).toBe(true)
    expect(chatHasData([{ type: 'thinking', id: 't', text: TABLE, ts: 1 }])).toBe(false)
  })
})

describe('showTurnIntoApp', () => {
  const items = [reply(TABLE)]
  const show = (c: ChatMeta, its: ChatItem[] = items) => showTurnIntoApp(c, agents, its)

  it('shows for a replied single Claude chat with data', () => {
    expect(show(chat())).toBe(true)
  })

  it('hides without data or before the first reply', () => {
    expect(show(chat(), [reply('hi')])).toBe(false)
    expect(show(chat({ replyAt: undefined }))).toBe(false)
  })

  it('hides where the quiet refresh cannot run: rooms, other engines, asked chats', () => {
    expect(show(chat({ group: { members: ['coder', 'x'] } } as Partial<ChatMeta>))).toBe(false)
    expect(show(chat({ agentName: 'codexer' }))).toBe(false)
    expect(show(chat({ asked: { by: 'x' } } as Partial<ChatMeta>))).toBe(false)
  })
})

describe('canTurnIntoApp and the prompt', () => {
  it('waits for a running reply', () => {
    expect(canTurnIntoApp({ inFlight: true })).toBe(false)
    expect(canTurnIntoApp({ inFlight: false })).toBe(true)
  })

  it('names both tools the agent must call', () => {
    expect(TURN_INTO_APP_PROMPT).toContain('miniapps_create')
    expect(TURN_INTO_APP_PROMPT).toContain('miniapps_set_refresh')
    expect(TURN_INTO_APP_PROMPT).toContain('zumi.data')
  })
})
