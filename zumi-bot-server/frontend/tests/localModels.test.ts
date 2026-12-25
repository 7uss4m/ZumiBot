import { describe, expect, it } from 'vitest'
import { LOCAL_TEXT, type LocalCheck } from '@zumibot/shared/localModels'
import { LOCAL_REFUSALS } from '@zumibot/shared/engine'
import { givableAgents, openGivableAgents } from '@zumibot/shared/givable'
import { exposableAgentNames } from '@zumibot/shared/peers'
import type { Routine } from '@zumibot/shared/routines'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { askableAgents } from '../src/state/agentAsk'
import { joinsRooms } from '../src/state/agentEngine'
import { refOptions } from '../src/state/refInput'
import { targetWarning } from '../src/state/routinesList'
import { talkAgents } from '../src/state/talkSettings'
import { routeUtterance } from '../src/state/voiceRoute'
import { stepAgents } from '../src/state/workflowEditor'
import { loadedContext, localModelChoices, localNote, modelLine, privateControls, waitingText } from '../src/state/localModels'

const check: LocalCheck = {
  ok: true,
  kind: 'ollama',
  models: [
    { id: 'qwen3.5:4b', cloud: false, context: 40_000 },
    { id: 'big-cloud', cloud: true, context: null },
    { id: 'my-opus', cloud: false, context: null }
  ]
}

describe('localModelChoices', () => {
  it('turns off cloud and Claude-like models and says why', () => {
    expect(localModelChoices(null, check)).toEqual([
      { value: 'qwen3.5:4b', label: 'qwen3.5:4b', disabled: false },
      { value: 'big-cloud', label: 'big-cloud', disabled: true, title: LOCAL_TEXT.cloud },
      { value: 'my-opus', label: 'my-opus', disabled: true, title: LOCAL_TEXT.claudeName }
    ])
  })
  it('keeps a saved model that is gone, and calls it missing only when the list was read', () => {
    expect(localModelChoices('gone', check)[0]).toEqual({ value: 'gone', label: 'gone (not installed)', disabled: false })
    for (const c of [null, { ok: false, error: 'x' } as const])
      expect(localModelChoices('gone', c)).toEqual([{ value: 'gone', label: 'gone', disabled: false }])
  })
})

describe('localNote', () => {
  it('warns about a window too small to run and one long cards outgrow', () => {
    expect(localNote(40_000, 'core')).toBe('Long cards may struggle below 64,000 tokens.')
    expect(localNote(64_000, 'core')).toBeNull()
    expect(localNote(40_000, 'none')).toBeNull()
    expect(localNote(16_000, 'core')).toBe(LOCAL_TEXT.smallForTools)
    expect(localNote(4_000, 'none')).toBe(LOCAL_TEXT.small)
    expect(localNote(null, 'core')).toBeNull()
  })
})

it('reads a loaded model’s window, and says when one is not loaded', () => {
  expect(loadedContext('qwen3.5:4b', check)).toBe(40_000)
  expect(loadedContext('my-opus', check)).toBeNull()
  expect(loadedContext('qwen3.5:4b', null)).toBeNull()
  expect(modelLine({ id: 'a', cloud: false, context: 40_000 })).toBe('40,000 tokens of context')
  expect(modelLine({ id: 'a', cloud: false, context: null })).toMatch(/^Not loaded/)
  expect(modelLine({ id: 'a', cloud: true, context: null })).toBe(LOCAL_TEXT.cloud)
})

it('a private chat offers nothing that sends its text away', () => {
  expect(privateControls({ private: true })).toEqual({ hostedVoice: false, aiRename: false, continueOn: false })
  expect(privateControls({})).toEqual({ hostedVoice: true, aiRename: true, continueOn: true })
})

it('says a local model is loading until something arrives', () => {
  expect(waitingText('local', false)).toBe('The model is reading. This can take a few minutes…')
  expect(waitingText('local', true)).toBe('Working…')
  expect(waitingText('claude', false)).toBe('Working…')
})

describe('pickers leave a Local agent out', () => {
  const agent = (name: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
    filePath: `/a/${name}.md`,
    name,
    description: '',
    color: null,
    icon: null,
    error: null,
    builtIn: false,
    ...over
  })
  const agents = [agent('claude-one'), agent('loc', { provider: 'local' }), agent('hands', { provider: 'local', localTools: 'core' })]
  const names = (list: readonly AgentSummary[]): string[] => list.map((a) => a.name)
  it('voice, asks, workflow steps, paired servers and rooms', () => {
    expect(names(talkAgents(agents))).toEqual(['claude-one'])
    expect(names(askableAgents(agents, 'other'))).toEqual(['claude-one'])
    expect(names(stepAgents(agents))).toEqual(['claude-one'])
    expect(exposableAgentNames(agents)).toEqual(['claude-one'])
    expect(names(agents.filter((a) => joinsRooms(a)))).toEqual(['claude-one'])
    expect(routeUtterance('ask loc to help', agents, { defaultAgent: 'claude-one', aliases: {} }).kind).not.toBe('agent')
  })
  it('cards only when it has tools', () => {
    expect(names(givableAgents(agents))).toEqual(['claude-one', 'hands'])
    // Never by Night Shift or a comment.
    expect(names(openGivableAgents(agents))).toEqual(['claude-one'])
  })
  it('a routine that names one says why it will not run', () => {
    const r = { target: { kind: 'new-chat', agent: 'loc' } } as unknown as Routine
    expect(targetWarning(r, agents, [])).toBe(LOCAL_REFUSALS.userOnly('loc'))
  })
  it('the # list leaves private chats out', () => {
    const chat = (id: string, over: Partial<ChatMeta> = {}): ChatMeta =>
      ({ id, title: id, agentName: 'claude-one', cwd: '/', createdAt: 1, updatedAt: 1, ...over }) as ChatMeta
    const found = refOptions('', { chats: [chat('open'), chat('secret', { private: true })], cards: [], current: null })
    expect(found.map((o) => (o.kind === 'chat' ? o.chat.id : ''))).toEqual(['open'])
  })
})
