import { expect, test, vi } from 'vitest'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { REWRITE_DRAFT_MAX_CHARS } from '@zumibot/shared/rewrite'
import {
  REWRITE_MAX_CHARS,
  REWRITE_REPLY_CHARS,
  parseRewrite,
  rewriteArgs,
  rewriteContext,
  rewritePrompt
} from '../../src/core/chat/rewrite'
import { Rewrites, type RewriteDeps } from '../../src/core/chat/rewriteService'

const single = { agentName: 'git-helper' } as ChatMeta
const room = { agentName: '', group: { members: ['alice', 'bob'] } } as unknown as ChatMeta
const said = (id: string, text: string, agent?: string): ChatItem =>
  ({ type: 'assistant', id, text, ts: 1, ...(agent ? { agent } : {}) }) as ChatItem
const user = (id: string, text: string): ChatItem => ({ type: 'user', id, text, ts: 1 }) as ChatItem

test('the call is a toolless, sessionless Haiku call with a schema', () => {
  const args = rewriteArgs()
  expect(args.slice(0, 3)).toEqual(['-p', '--model', 'haiku'])
  expect(args).toContain('--no-session-persistence')
  expect(args[args.indexOf('--tools') + 1]).toBe('')
  expect(args).toContain('--json-schema')
})

test('the context is the last reply with text, and a room heads it by its speaker', () => {
  const items = [user('u1', 'hi'), said('a1', 'Pick A or B?'), said('a2', '  '), user('u2', 'x')]
  expect(rewriteContext(single, items)).toEqual({ agents: ['git-helper'], lastReply: 'Pick A or B?' })
  expect(rewriteContext(single, [user('u', 'hi')])).toEqual({ agents: ['git-helper'], lastReply: '' })
  expect(rewriteContext(room, [said('a', 'Try X?', 'bob')])).toEqual({ agents: ['alice', 'bob'], lastReply: 'Bob:\nTry X?' })
})

test('the prompt names each agent and its role, and keeps only the end of a long reply', () => {
  const long = 'start ' + 'y'.repeat(REWRITE_REPLY_CHARS) + ' end'
  const p = rewritePrompt({ agents: [{ name: 'git-helper', description: 'Handles git' }], draft: 'do 2nd', lastReply: long })
  expect(p).toContain('Assistant: Git Helper\nRole: Handles git')
  expect(p).toContain('<draft>do 2nd</draft>')
  expect(p).not.toContain('start ')
  expect(p).toContain(' end</last_reply>')
  const bare = rewritePrompt({ agents: [{ name: 'a', description: '' }], draft: 'd', lastReply: '' })
  expect(bare).toContain('Role: (none)')
  expect(bare).not.toContain('<last_reply>')
})

test('the answer keeps its line breaks and drops anything unusable', () => {
  const out = (text: unknown) => JSON.stringify({ structured_output: { text } })
  expect(parseRewrite(out('  Fix the bug.\n\n- step one\n- step two \n'))).toBe('Fix the bug.\n\n- step one\n- step two')
  expect(parseRewrite(JSON.stringify({ result: JSON.stringify({ text: 'From result' }) }))).toBe('From result')
  expect(parseRewrite(out('   '))).toBeNull()
  expect(parseRewrite(out(5))).toBeNull()
  expect(parseRewrite(out('x'.repeat(REWRITE_MAX_CHARS + 1)))).toBeNull()
  expect(parseRewrite(JSON.stringify({ is_error: true, structured_output: { text: 'x' } }))).toBeNull()
  expect(parseRewrite('not json')).toBeNull()
})

const deps = (over: Partial<RewriteDeps> = {}): RewriteDeps => ({
  store: {
    get: async (id: string) => (id === 'c1' ? single : null),
    loadItems: async () => [said('a1', 'Which one?')]
  } as unknown as RewriteDeps['store'],
  description: async (agent) => `${agent} role`,
  read: async (_chatId, input) => `clear: ${input.draft}`,
  ...over
})

test('a rewrite reads the chat and returns the answer, storing nothing', async () => {
  const read = vi.fn(async () => 'Clear task')
  const r = new Rewrites(deps({ read }))
  await expect(r.rewrite('c1', '  the first  ')).resolves.toBe('Clear task')
  expect(read).toHaveBeenCalledWith(
    'c1',
    { agents: [{ name: 'git-helper', description: 'git-helper role' }], draft: 'the first', lastReply: 'Which one?' },
    expect.any(AbortSignal)
  )
})

test('a draft that cannot be rewritten, or a missing chat, is refused', async () => {
  const r = new Rewrites(deps())
  await expect(r.rewrite('c1', '  ')).rejects.toThrow('Type a draft first')
  await expect(r.rewrite('c1', '/btw what')).rejects.toThrow('Commands are sent as typed')
  await expect(r.rewrite('c1', 'x'.repeat(REWRITE_DRAFT_MAX_CHARS + 1))).rejects.toThrow('Too long')
  await expect(r.rewrite('nope', 'hi')).rejects.toThrow('No such chat')
})

test('a second press aborts the first, and close aborts all', async () => {
  const signals: AbortSignal[] = []
  const read = (_c: string, _i: unknown, signal: AbortSignal) =>
    new Promise<string | null>((resolve) => {
      signals.push(signal)
      signal.addEventListener('abort', () => resolve(null))
      setTimeout(() => resolve('late'), 20)
    })
  const r = new Rewrites(deps({ read }))
  const first = r.rewrite('c1', 'one')
  const second = r.rewrite('c1', 'two')
  await expect(first).resolves.toBeNull()
  await expect(second).resolves.toBe('late')
  const third = r.rewrite('c1', 'three')
  await new Promise((res) => setTimeout(res, 1))
  r.close()
  await expect(third).resolves.toBeNull()
  await expect(r.rewrite('c1', 'four')).resolves.toBeNull()
  expect(signals.length).toBe(3)
})

test('a failing call answers null without logging the draft', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const r = new Rewrites(deps({ read: async () => Promise.reject(new Error('secret draft')) }))
  await expect(r.rewrite('c1', 'secret draft')).resolves.toBeNull()
  expect(JSON.stringify(log.mock.calls)).not.toContain('secret')
  log.mockRestore()
})
