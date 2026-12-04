import { expect, test, vi } from 'vitest'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import {
  CATCH_UP_HEAD_CHARS,
  CATCH_UP_LINE_MAX_CHARS,
  CATCH_UP_MIN_CHARS,
  CATCH_UP_MIN_ITEMS,
  CATCH_UP_TAIL_CHARS,
  catchUpInput,
  catchUpPrompt,
  parseCatchUp,
  type CatchUpInput
} from '../../src/core/chat/catchUp'
import { CATCH_UP_CACHE_MAX, CatchUps } from '../../src/core/chat/catchUpService'

const meta = { agentName: 'git-helper' } as Pick<ChatMeta, 'agentName' | 'group'>

const said = (n: number, ts: number, text = `reply ${n}`): ChatItem => ({ type: 'assistant', id: `a${n}`, text, ts })
const many = (count: number, from = 10): ChatItem[] => Array.from({ length: count }, (_, n) => said(n, from + n))

test('a short unread part gets no summary', () => {
  expect(catchUpInput(meta, many(CATCH_UP_MIN_ITEMS - 1), 0)).toBeNull()
  expect(catchUpInput(meta, many(20), 1000)).toBeNull()
})

test('enough items, or one long reply, is worth a summary', () => {
  expect(catchUpInput(meta, many(CATCH_UP_MIN_ITEMS), 0)?.last).toBe(`a${CATCH_UP_MIN_ITEMS - 1}`)
  expect(catchUpInput(meta, [said(0, 5, 'x'.repeat(CATCH_UP_MIN_CHARS))], 0)?.last).toBe('a0')
})

test('only items after the line count, and thinking or notices do not', () => {
  const items: ChatItem[] = [
    ...many(CATCH_UP_MIN_ITEMS, 1),
    { type: 'thinking', id: 't', text: 'hm', ts: 50 },
    { type: 'notice', id: 'n', kind: 'stopped', text: 'Stopped', ts: 51 }
  ]
  // The first item is at or before the line, so one short.
  expect(catchUpInput(meta, items, 1)).toBeNull()
  expect(catchUpInput(meta, items, 0)?.last).toBe(`a${CATCH_UP_MIN_ITEMS - 1}`)
})

test('the transcript names speakers and folds a run of tool calls into one line', () => {
  const tool = (id: string, name: string, ts: number): ChatItem =>
    ({ type: 'tool', id, name, input: {}, result: 'out', isError: false, blocked: false, ts }) as ChatItem
  const items: ChatItem[] = [
    { type: 'user', id: 'u', text: 'fix the build', ts: 1 },
    tool('t1', 'Bash', 2),
    tool('t2', 'Edit', 3),
    tool('t3', 'Bash', 4),
    said(1, 5, 'Fixed it.'),
    { type: 'error', id: 'e', text: 'boom', ts: 6 },
    said(2, 7, 'Retried.'),
    tool('t4', 'Read', 8),
    tool('t5', 'Read', 9)
  ]
  expect(catchUpInput(meta, items, 0)?.transcript).toBe(
    ['User: fix the build', '[used Bash, Edit]', 'Git Helper: Fixed it.', '[error: boom]', 'Git Helper: Retried.', '[used Read]'].join(
      '\n\n'
    )
  )
})

test('a room names each member', () => {
  const items = many(CATCH_UP_MIN_ITEMS).map((i, n) => ({ ...i, agent: n % 2 ? 'bob' : 'alice' }) as ChatItem)
  const t = catchUpInput({ agentName: 'alice', group: {} as ChatMeta['group'] }, items, 0)!.transcript
  expect(t).toContain('Alice: reply 0')
  expect(t).toContain('Bob: reply 1')
})

test('a long transcript keeps its start and its end', () => {
  const items = many(40).map((i) => ({ ...i, text: 'y'.repeat(1000) }) as ChatItem)
  items[0] = said(0, 10, 'START ' + 'y'.repeat(900))
  items[39] = said(39, 49, 'y'.repeat(900) + ' END')
  const t = catchUpInput(meta, items, 0)!.transcript
  expect(t.startsWith('Git Helper: START')).toBe(true)
  expect(t.endsWith(' END')).toBe(true)
  expect(t).toContain('[…]')
  expect([...t].length).toBe(CATCH_UP_HEAD_CHARS + CATCH_UP_TAIL_CHARS + '\n\n[…]\n\n'.length)
})

test('the prompt wraps the transcript', () => {
  expect(catchUpPrompt({ last: 'a', transcript: 'hi' })).toBe('<transcript>hi</transcript>')
})

test('parse reads the line from structured output or the result text', () => {
  expect(parseCatchUp(JSON.stringify({ structured_output: { line: '  Fixed   the build. ' } }))).toBe('Fixed the build.')
  expect(parseCatchUp(JSON.stringify({ result: JSON.stringify({ line: 'Done.' }) }))).toBe('Done.')
  expect(parseCatchUp(JSON.stringify({ structured_output: { line: 'x'.repeat(CATCH_UP_LINE_MAX_CHARS + 1) } }))).toBe('')
  expect(parseCatchUp(JSON.stringify({ is_error: true, structured_output: { line: 'x' } }))).toBeNull()
  expect(parseCatchUp(JSON.stringify({ structured_output: { line: 3 } }))).toBeNull()
  expect(parseCatchUp('not json')).toBeNull()
})

function service(items: ChatItem[], read: (chatId: string, input: CatchUpInput, signal: AbortSignal) => Promise<string | null>) {
  const m = { id: 'c1', agentName: 'git-helper' } as ChatMeta
  return new CatchUps({ store: { get: async (id) => (id === 'c1' ? m : null), loadItems: async () => items }, read })
}

test('the service answers once per chat, line and last item, and shares a call in flight', async () => {
  const items = many(CATCH_UP_MIN_ITEMS)
  const read = vi.fn(async () => 'Caught up.')
  const s = service(items, read)
  const [a, b] = await Promise.all([s.get('c1', 0), s.get('c1', 0)])
  expect([a, b]).toEqual(['Caught up.', 'Caught up.'])
  expect(await s.get('c1', 0)).toBe('Caught up.')
  expect(read).toHaveBeenCalledTimes(1)
  items.push(said(99, 999))
  await s.get('c1', 0)
  expect(read).toHaveBeenCalledTimes(2)
})

test('the service makes no call for a short part or an unknown chat, and keeps no failure', async () => {
  const read = vi.fn(async (): Promise<string | null> => null)
  const s = service(many(CATCH_UP_MIN_ITEMS), read)
  expect(await s.get('gone', 0)).toBeNull()
  expect(await s.get('c1', 1000)).toBeNull()
  expect(read).not.toHaveBeenCalled()
  expect(await s.get('c1', 0)).toBeNull()
  read.mockResolvedValueOnce('Now.')
  expect(await s.get('c1', 0)).toBe('Now.')
  expect(read).toHaveBeenCalledTimes(2)
})

test('an unusable line is kept as none, so it is not paid for again', async () => {
  const read = vi.fn(async () => '')
  const s = service(many(CATCH_UP_MIN_ITEMS), read)
  expect(await s.get('c1', 0)).toBeNull()
  expect(await s.get('c1', 0)).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
})

test('close aborts a call in flight and refuses new ones', async () => {
  let signal: AbortSignal | undefined
  const s = service(many(CATCH_UP_MIN_ITEMS), (_c, _i, sig) => {
    signal = sig
    return new Promise((resolve) => sig.addEventListener('abort', () => resolve(null)))
  })
  const pending = s.get('c1', 0)
  await vi.waitFor(() => expect(signal).toBeDefined())
  s.close()
  expect(signal!.aborted).toBe(true)
  expect(await pending).toBeNull()
  expect(await s.get('c1', 0)).toBeNull()
})

test('the cache drops its oldest line past its cap', async () => {
  const read = vi.fn(async () => 'L')
  const s = service(many(CATCH_UP_MIN_ITEMS, 100_000), read)
  for (let since = 0; since <= CATCH_UP_CACHE_MAX; since++) await s.get('c1', since)
  expect(read).toHaveBeenCalledTimes(CATCH_UP_CACHE_MAX + 1)
  await s.get('c1', CATCH_UP_CACHE_MAX)
  expect(read).toHaveBeenCalledTimes(CATCH_UP_CACHE_MAX + 1)
  await s.get('c1', 0)
  expect(read).toHaveBeenCalledTimes(CATCH_UP_CACHE_MAX + 2)
})
