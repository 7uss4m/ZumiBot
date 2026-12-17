import { describe, expect, it } from 'vitest'
import { NO_CHAT_REMEMBER, REMEMBER_DESCRIPTION, REMEMBER_NAME, rememberIssue, rememberPrompt } from '../src/remember'
import type { AgentSummary } from '../src/types'

const agent = (o: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: '/a/wk.md',
  name: 'wk',
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  memory: 'user',
  ...o
})
const chat = (o: { agentName?: string; replyAt?: number; inFlight?: boolean; engine?: 'codex'; group?: unknown } = {}) => ({
  agentName: 'wk',
  replyAt: 1,
  inFlight: false,
  ...o
})

describe('remember names', () => {
  it('are fixed', () => {
    expect(REMEMBER_NAME).toBe('remember')
    expect(REMEMBER_DESCRIPTION).toBe('Save what you told this agent here to its memory')
    expect(NO_CHAT_REMEMBER).toBe('Start the chat first, then use /remember in it')
  })
})

describe('rememberPrompt', () => {
  it('with no args saves what was told in this conversation', () => {
    const p = rememberPrompt('')
    expect(p).toContain('this conversation')
    expect(p).toContain('secrets')
    expect(p).toContain('one line each')
  })
  it('with args saves that', () => {
    const p = rememberPrompt('I use pnpm')
    expect(p).toContain('I use pnpm')
    expect(p).not.toContain('this conversation')
    expect(p).toContain('rather than duplicate')
  })
})

describe('rememberIssue', () => {
  it('refuses a room, Zumi Bot, a missing or broken agent, another engine and no memory', () => {
    expect(rememberIssue(chat({ group: {} }), agent())).toBe('Use /remember in a chat with one agent')
    expect(rememberIssue(chat({ agentName: 'zumi-bot' }), agent({ name: 'zumi-bot' }))).toBe('Zumi Bot has no memory')
    expect(rememberIssue(chat(), undefined)).toBe('This agent is missing or broken')
    expect(rememberIssue(chat(), agent({ error: 'bad yaml' }))).toBe('This agent is missing or broken')
    expect(rememberIssue(chat(), agent({ provider: 'ag-ui' }))).toBe("This agent can't keep memories")
    expect(rememberIssue(chat(), agent({ name: 'workiom5-assistance', memory: undefined }))).toBe(
      'Workiom5 Assistance has no memory. Turn it on in Agent Studio, under Memory'
    )
  })
  it('checks in order: room, Zumi Bot, missing, engine, memory', () => {
    expect(rememberIssue(chat({ group: {}, agentName: 'zumi-bot' }), undefined)).toBe('Use /remember in a chat with one agent')
    expect(rememberIssue(chat({ agentName: 'zumi-bot' }), undefined)).toBe('Zumi Bot has no memory')
    expect(rememberIssue(chat(), undefined)).toBe('This agent is missing or broken')
    expect(rememberIssue(chat(), agent({ provider: 'ag-ui', memory: undefined }))).toBe("This agent can't keep memories")
  })
  it('treats only user, project and local as memory on', () => {
    const none = 'Workiom5 Assistance has no memory. Turn it on in Agent Studio, under Memory'
    for (const memory of ['', 'off', 'team', 'User']) {
      expect(rememberIssue(chat(), agent({ name: 'workiom5-assistance', memory }))).toBe(none)
    }
    expect(rememberIssue(chat(), agent({ memory: 'local' }))).toBeNull()
  })
  it('accepts a Claude agent with any memory scope, with or without a reply', () => {
    expect(rememberIssue(chat(), agent({ memory: 'user' }))).toBeNull()
    expect(rememberIssue(chat(), agent({ memory: 'project' }))).toBeNull()
    expect(rememberIssue(chat({ replyAt: undefined }), agent({ memory: 'user' }))).toBeNull()
  })
  it("accepts another local engine only with the memory ZumiBot's tools know", () => {
    for (const provider of ['codex', 'agy', 'grok', 'acp'] as const) {
      expect(rememberIssue(chat(), agent({ provider, memory: 'user' }))).toBeNull()
      expect(rememberIssue(chat(), agent({ provider, memory: 'project' }))).toMatch(/has no memory/)
    }
  })
  it("goes by the engine the chat runs on, not only the agent's", () => {
    expect(rememberIssue(chat({ engine: 'codex' }), agent({ memory: 'project' }))).toMatch(/has no memory/)
    expect(rememberIssue(chat({ engine: 'codex' }), agent({ memory: 'user' }))).toBeNull()
  })
})
