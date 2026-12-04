import { describe, expect, it } from 'vitest'
import { learnText } from '@zumibot/shared/learn'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import type { AgentSummary, ChatMeta, GroupInfo } from '@zumibot/shared/types'
import { pathFor } from '../src/state/route'
import { learnRequest } from '../src/state/learn'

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
const agents = [agent('coder'), agent('remote', { provider: 'ag-ui' }), agent(ZUMI_BOT_NAME, { builtIn: true })]
const chat = (o: Partial<ChatMeta> = {}): ChatMeta => ({
  id: 'abc',
  agentName: 'coder',
  sessionId: null,
  cwd: '/work',
  title: 'Fix',
  createdAt: 1,
  updatedAt: 2,
  inFlight: false,
  replyAt: 2,
  ...o
})
const room = (): ChatMeta => chat({ id: 'room', group: { members: ['coder'] } as unknown as GroupInfo })

describe('learnRequest', () => {
  it("is Zumi Bot's command for this chat, with the focus", () => {
    expect(learnRequest('abc', [chat()], agents, 'tests')).toBe(learnText('coder', pathFor('abc'), 'tests'))
    expect(learnRequest('abc', [chat()], agents, '')).toBe(learnText('coder', pathFor('abc'), ''))
  })
  it('is null for a chat that is gone', () => {
    expect(learnRequest('nope', [chat()], agents, '')).toBeNull()
  })
  it('is null for a room, for Zumi Bot, and for a remote agent', () => {
    expect(learnRequest('room', [room()], agents, '')).toBeNull()
    expect(learnRequest('z', [chat({ id: 'z', agentName: ZUMI_BOT_NAME })], agents, '')).toBeNull()
    expect(learnRequest('r', [chat({ id: 'r', agentName: 'remote' })], agents, '')).toBeNull()
  })
  it('is null for a chat with no reply, a missing agent and a broken one', () => {
    expect(learnRequest('abc', [chat({ replyAt: undefined })], agents, '')).toBeNull()
    expect(learnRequest('abc', [chat({ agentName: 'gone' })], agents, '')).toBeNull()
    expect(learnRequest('abc', [chat()], [agent('coder', { error: 'bad' })], '')).toBeNull()
  })
})
