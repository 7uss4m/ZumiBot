import { expect, test } from 'vitest'
import type { ChatItem } from '@zumibot/shared/types'
import { chatTitleArgs, chatTitlePrompt, parseChatTitle, titleInput, TITLE_MAX_CHARS } from '../../src/core/chat/chatTitle'

const out = (structured: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: 'result', is_error: false, structured_output: structured, ...extra })

test('runs Haiku with no tools, settings, MCP or session', () => {
  const args = chatTitleArgs()
  expect(args.slice(0, 3)).toEqual(['-p', '--model', 'haiku'])
  expect(args).toContain('--no-session-persistence')
  expect(args).toContain('--strict-mcp-config')
  expect(args[args.indexOf('--tools') + 1]).toBe('')
})

test('reads the user messages and the latest reply, skipping Run results and routine messages', () => {
  const items: ChatItem[] = [
    { type: 'user', id: 'u1', text: 'Fix the login loop', ts: 0 },
    { type: 'assistant', id: 'a1', text: 'Looking.', ts: 0 },
    { type: 'user', id: 'u2', text: 'exit 0', ts: 0, run: { blockId: 'b', exitCode: 0 } } as unknown as ChatItem,
    { type: 'user', id: 'u3', text: 'nightly check', ts: 0, auto: true },
    { type: 'user', id: 'u4', text: 'also the logout', ts: 0 },
    { type: 'assistant', id: 'a2', text: 'Done with both.', ts: 0 }
  ]
  expect(titleInput(items)).toEqual({ messages: ['Fix the login loop', 'also the logout'], reply: 'Done with both.' })
})

test('files stand in for an empty message; nothing written is null', () => {
  const withFile: ChatItem[] = [
    { type: 'user', id: 'u1', text: '', ts: 0, attachments: [{ id: 'f', name: 'q3.pdf', path: '/x', size: 1, mime: 'application/pdf' }] }
  ] as unknown as ChatItem[]
  expect(titleInput(withFile)).toEqual({ messages: ['[attached: q3.pdf]'], reply: '' })
  expect(titleInput([{ type: 'assistant', id: 'a', text: 'hi', ts: 0 }])).toBeNull()
})

test('long chats keep the first message and the latest ones within the cap', () => {
  const big = 'x'.repeat(2000)
  const items: ChatItem[] = Array.from({ length: 6 }, (_, n) => ({ type: 'user', id: `u${n}`, text: `${n}${big}`, ts: 0 }))
  const input = titleInput(items)!
  expect(input.messages[0].startsWith('0')).toBe(true)
  expect(input.messages.at(-1)!.startsWith('5')).toBe(true)
  expect(input.messages.join('').length).toBeLessThanOrEqual(3010)
})

test('the prompt wraps each message and the reply', () => {
  expect(chatTitlePrompt({ messages: ['a', 'b'], reply: 'r' })).toBe('<message>a</message>\n<message>b</message>\n\n<reply>r</reply>')
})

test('parses the title, trimmed to one line without quotes or a trailing period', () => {
  expect(parseChatTitle(out({ title: '  "Fix login\n redirect loop."  ' }))).toBe('Fix login redirect loop')
  expect(parseChatTitle(out(undefined, { result: '{"title":"Trip plan"}' }))).toBe('Trip plan')
})

test('caps a long title with an ellipsis', () => {
  const t = parseChatTitle(out({ title: 'w'.repeat(100) }))!
  expect([...t].length).toBe(TITLE_MAX_CHARS)
  expect(t.endsWith('…')).toBe(true)
})

test('no title from an error, bad JSON, an empty or a non-text answer', () => {
  expect(parseChatTitle('nope')).toBeNull()
  expect(parseChatTitle(JSON.stringify({ is_error: true, structured_output: { title: 'x' } }))).toBeNull()
  expect(parseChatTitle(out({ title: ' "" ' }))).toBeNull()
  expect(parseChatTitle(out({ title: 3 }))).toBeNull()
})
