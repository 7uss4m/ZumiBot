import { expect, test } from 'vitest'
import { CODEX_CONTINUE_TEXT, codexChatTitle, codexContinueOffered, codexContinueRefusal } from '@zumibot/shared/codexContinue'
import { CLONE_TITLE_MAX } from '@zumibot/shared/roomClone'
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

test('codexContinueRefusal: only a single chat of a loadable Claude agent, not Zumi Bot, not on Codex already', () => {
  expect(codexContinueRefusal({ agentName: 'coder' }, agents)).toBeNull()
  expect(codexContinueRefusal({ agentName: '', group: {} as never }, agents)).toBe(CODEX_CONTINUE_TEXT.notSingle)
  expect(codexContinueRefusal({ agentName: 'coder', asked: {} as never }, agents)).toBe(CODEX_CONTINUE_TEXT.readOnly)
  expect(codexContinueRefusal({ agentName: 'zumi-bot' }, agents)).toBe('Zumi Bot runs on Claude only.')
  expect(codexContinueRefusal({ agentName: 'bad' }, agents)).toBe('No agent named bad')
  expect(codexContinueRefusal({ agentName: 'gone' }, agents)).toBe('No agent named gone')
  expect(codexContinueRefusal({ agentName: 'cx' }, agents)).toBe("This chat's agent does not run on Claude.")
  expect(codexContinueRefusal({ agentName: 'coder', engine: 'codex' }, agents)).toBe('This chat already runs on Codex.')
})

test('codexContinueOffered: the limit notice of the last turn, once codex is found', () => {
  const items = [user('u1'), limit('e1'), user('u2'), limit('e2')]
  const chat = { agentName: 'coder' }
  expect(codexContinueOffered(chat, agents, items, 'e2', true)).toBe(true)
  // An older notice is history.
  expect(codexContinueOffered(chat, agents, items, 'e1', true)).toBe(false)
  expect(codexContinueOffered(chat, agents, items, 'e2', false)).toBe(false)
  expect(codexContinueOffered({ agentName: 'cx' }, agents, items, 'e2', true)).toBe(false)
  // A /compact the limit stopped is not the turn's own work.
  expect(codexContinueOffered(chat, agents, [user('u1'), limit('c', { compact: true })], 'c', true)).toBe(false)
  // A newer message started a turn the limit has not stopped.
  expect(codexContinueOffered(chat, agents, [user('u1')], 'e2', true)).toBe(false)
})

test('codexChatTitle marks the source name, within the title cap', () => {
  expect(codexChatTitle('Build')).toBe('Build (Codex)')
  expect(codexChatTitle('  ')).toBe('Chat (Codex)')
  const long = codexChatTitle('x'.repeat(500))
  expect(long.length).toBe(CLONE_TITLE_MAX)
  expect(long.endsWith(' (Codex)')).toBe(true)
})
