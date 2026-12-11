import { expect, test } from 'vitest'
import { SWITCH_ENGINES, withChatEngine } from '@zumibot/shared/engine'
import {
  CONTINUE_TEXT,
  continueRefusal,
  continueTargets,
  engineReturnDue,
  engineReturnPending,
  foundTargets
} from '@zumibot/shared/engineSwitch'
import type { AgentSummary, ChatItem } from '@zumibot/shared/types'

const agent = (name: string, o: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/a/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...o
})
const agents = [agent('coder'), agent('cx', { provider: 'codex' }), agent('bad', { error: 'x' }), agent('zumi-bot', { builtIn: true })]
const limit = (id: string, o: { compact?: true } = {}): ChatItem =>
  ({ type: 'error', id, text: 'limit', ts: 2, limit: { resetsAt: 9, ...o } }) as unknown as ChatItem
const user = (id: string): ChatItem => ({ type: 'user', id, text: 'go', ts: 1 })

test('continueRefusal: only a single chat of a loadable Claude agent, not Zumi Bot, not on that engine already', () => {
  for (const e of SWITCH_ENGINES) {
    expect(continueRefusal({ agentName: 'coder' }, agents, e)).toBeNull()
    expect(continueRefusal({ agentName: '', group: {} as never }, agents, e)).toBe(CONTINUE_TEXT.notSingle)
    expect(continueRefusal({ agentName: 'coder', asked: {} as never }, agents, e)).toBe(CONTINUE_TEXT.readOnly)
    expect(continueRefusal({ agentName: 'coder', workflow: {} as never }, agents, e)).toBe(CONTINUE_TEXT.workflow)
    expect(continueRefusal({ agentName: 'zumi-bot' }, agents, e)).toBe('Zumi Bot runs on Claude only.')
    expect(continueRefusal({ agentName: 'bad' }, agents, e)).toBe('No agent named bad')
    expect(continueRefusal({ agentName: 'gone' }, agents, e)).toBe('No agent named gone')
    expect(continueRefusal({ agentName: 'cx' }, agents, e)).toBe("This chat's agent does not run on Claude.")
  }
  expect(continueRefusal({ agentName: 'coder', engine: 'codex' }, agents, 'codex')).toBe('This chat already runs on Codex.')
  expect(continueRefusal({ agentName: 'coder', engine: 'agy' }, agents, 'agy')).toBe('This chat already runs on Antigravity.')
  expect(continueRefusal({ agentName: 'coder', engine: 'grok' }, agents, 'grok')).toBe('This chat already runs on Grok.')
  expect(continueRefusal({ agentName: 'coder', engine: 'grok' }, agents, 'codex')).toBeNull()
  // A moved chat may move on to another native engine.
  expect(continueRefusal({ agentName: 'coder', engine: 'codex' }, agents, 'agy')).toBeNull()
  expect(continueRefusal({ agentName: 'coder', engine: 'agy' }, agents, 'codex')).toBeNull()
})

test('engineReturnPending: only a stored return time, not a stay-where-it-moved chat', () => {
  for (const e of SWITCH_ENGINES) {
    expect(engineReturnPending({ engine: e, engineReturn: { at: 50 } })).toBe(true)
    expect(engineReturnPending({ engine: e, engineReturn: { at: 50, once: true } })).toBe(true)
    expect(engineReturnPending({ engine: e, engineReturn: {} })).toBe(false)
    expect(engineReturnPending({ engine: e, engineReturn: { once: true } })).toBe(false)
  }
  expect(engineReturnPending({ engineReturn: { at: 50 } })).toBe(false)
})

test('engineReturnDue: after the return time, once the button turn is done', () => {
  for (const e of SWITCH_ENGINES) {
    const chat = { engine: e, engineReturn: { at: 50 } }
    expect(engineReturnDue(chat, 50)).toBe(true)
    expect(engineReturnDue(chat, 49)).toBe(false)
    expect(engineReturnDue({ ...chat, engineReturn: { at: 1, once: true } }, 100)).toBe(false)
    expect(engineReturnDue({ engine: e, engineReturn: {} }, 100)).toBe(false)
    expect(engineReturnDue({ engine: e, group: {} as never, engineReturn: { at: 1 } }, 100)).toBe(false)
  }
  expect(engineReturnDue({ engineReturn: { at: 1 } }, 100)).toBe(false)
})

test('continueTargets: the limit notice of the last turn, each engine found and allowed', () => {
  const items = [user('u1'), limit('e1'), user('u2'), limit('e2')]
  const chat = { agentName: 'coder' }
  const both = new Set(SWITCH_ENGINES)
  expect(continueTargets(chat, agents, items, 'e2', both)).toEqual(['codex', 'agy', 'grok'])
  expect(continueTargets(chat, agents, items, 'e2', new Set(['agy'] as const))).toEqual(['agy'])
  expect(continueTargets(chat, agents, items, 'e2', new Set())).toEqual([])
  // An older notice is history.
  expect(continueTargets(chat, agents, items, 'e1', both)).toEqual([])
  expect(continueTargets({ agentName: 'cx' }, agents, items, 'e2', both)).toEqual([])
  // Already on one engine: only the others.
  expect(continueTargets({ agentName: 'coder', engine: 'codex' }, agents, items, 'e2', both)).toEqual(['agy', 'grok'])
  // A /compact the limit stopped is not the turn's own work.
  expect(continueTargets(chat, agents, [user('u1'), limit('c', { compact: true })], 'c', both)).toEqual([])
  // A newer message started a turn the limit has not stopped.
  expect(continueTargets(chat, agents, [user('u1')], 'e2', both)).toEqual([])
})

test('withChatEngine: a moved chat runs its Claude agent on that engine; rooms and other agents ignore it', () => {
  for (const e of SWITCH_ENGINES) {
    expect(withChatEngine({ engine: e }, 'claude')).toBe(e)
    expect(withChatEngine({ engine: e, group: {} as never }, 'claude')).toBe('claude')
    expect(withChatEngine({ engine: e }, 'acp')).toBe('acp')
  }
  expect(withChatEngine({}, 'claude')).toBe('claude')
})

test('foundTargets: only engines whose CLI reported found', () => {
  expect([...foundTargets({ codex: { found: true }, agy: { found: true }, grok: { found: true } })]).toEqual(['codex', 'agy', 'grok'])
  expect([...foundTargets({ codex: { found: false }, agy: { found: true }, grok: undefined })]).toEqual(['agy'])
  expect([...foundTargets({ codex: undefined, agy: undefined, grok: { found: true } })]).toEqual(['grok'])
  expect([...foundTargets({ codex: undefined, agy: undefined, grok: undefined })]).toEqual([])
})
