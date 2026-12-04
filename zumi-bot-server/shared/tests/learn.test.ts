import { describe, expect, it } from 'vitest'
import {
  ISLAND_LEARN,
  LEARN_DESCRIPTION,
  LEARN_FILES,
  LEARN_NAME,
  NO_CHAT_LEARN,
  ZUMI_LEARN_COMMAND,
  learnIssue,
  learnRest,
  learnText
} from '../src/learn'
import type { AgentSummary } from '../src/types'

const agent = (o: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: '/a/wk.md',
  name: 'wk',
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...o
})
const chat = (o: { agentName?: string; replyAt?: number; inFlight?: boolean; group?: unknown } = {}) => ({
  agentName: 'wk',
  replyAt: 1,
  inFlight: false,
  ...o
})

describe('learn names', () => {
  it('are fixed', () => {
    expect(LEARN_NAME).toBe('learn')
    expect(ZUMI_LEARN_COMMAND).toBe('learn-from-chat')
    expect(LEARN_DESCRIPTION).toBe("Teach this agent what you told it here: Zumi Bot adds it to the agent's instructions")
    expect(NO_CHAT_LEARN).toBe('Start the chat first, then use /learn in it')
    expect(ISLAND_LEARN).toBe('Open the chat in the main window to use /learn')
    expect(LEARN_FILES).toBe("Files and picks can't go with /learn")
  })
})

describe('learnRest', () => {
  it('reads a leading /learn only', () => {
    expect(learnRest('/learn')).toBe('')
    expect(learnRest('/learn  only tests ')).toBe('only tests')
    expect(learnRest('/learn\nonly tests')).toBe('only tests')
    expect(learnRest('/learning')).toBeNull()
    expect(learnRest('/learnx a')).toBeNull()
    expect(learnRest(' /learn')).toBeNull()
    expect(learnRest('hi /learn')).toBeNull()
  })
})

describe('learnText', () => {
  it('names the agent and the chat, then the focus', () => {
    expect(learnText('wk', '/chat/c1', '')).toBe('/learn-from-chat wk /chat/c1')
    expect(learnText('wk', '/chat/c1', 'only tests')).toBe('/learn-from-chat wk /chat/c1 only tests')
  })
})

describe('learnIssue', () => {
  it('refuses a room, Zumi Bot, a missing or broken agent, ag-ui and a chat with no reply', () => {
    expect(learnIssue(chat({ group: {} }), agent())).toBe('Use /learn in a chat with one agent')
    expect(learnIssue(chat({ agentName: 'zumi-bot' }), agent({ name: 'zumi-bot' }))).toBe("Zumi Bot can't learn from its own chat")
    expect(learnIssue(chat(), undefined)).toBe('This agent is missing or broken')
    expect(learnIssue(chat(), agent({ error: 'bad yaml' }))).toBe('This agent is missing or broken')
    expect(learnIssue(chat(), agent({ provider: 'ag-ui' }))).toBe("A remote agent's instructions live on its server")
    expect(learnIssue(chat({ replyAt: undefined }), agent())).toBe('Chat with the agent first, then use /learn')
  })
  it('refuses while a reply runs, after the reply check', () => {
    expect(learnIssue(chat({ inFlight: true }), agent())).toBe('Wait for the reply to finish, then use /learn')
    expect(learnIssue(chat({ inFlight: true, replyAt: undefined }), agent())).toBe('Chat with the agent first, then use /learn')
  })
  it('checks in order: room, Zumi Bot, missing, engine, reply', () => {
    expect(learnIssue(chat({ group: {}, agentName: 'zumi-bot', replyAt: undefined }), undefined)).toBe(
      'Use /learn in a chat with one agent'
    )
    expect(learnIssue(chat({ agentName: 'zumi-bot', replyAt: undefined }), undefined)).toBe("Zumi Bot can't learn from its own chat")
    expect(learnIssue(chat({ replyAt: undefined }), undefined)).toBe('This agent is missing or broken')
    expect(learnIssue(chat({ replyAt: undefined }), agent({ provider: 'ag-ui' }))).toBe("A remote agent's instructions live on its server")
  })
  it('accepts Claude, Codex and ACP agents that have replied', () => {
    expect(learnIssue(chat(), agent())).toBeNull()
    expect(learnIssue(chat(), agent({ provider: 'codex' }))).toBeNull()
    expect(learnIssue(chat(), agent({ provider: 'acp' }))).toBeNull()
  })
})
