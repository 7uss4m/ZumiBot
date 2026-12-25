import { describe, expect, it, vi } from 'vitest'
import type { ChatItem, ChatPush } from '@zumibot/shared/types'
import { PeerReplies, REPLY_GONE } from '../../../src/core/peers/peerReplies'

type Reply = Extract<ChatItem, { type: 'peerReply' }>

function setup(opts: { busy?: Promise<void>; private?: true } = {}) {
  let items: ChatItem[] = [{ type: 'user', id: 'u1', text: 'hi', ts: 1 }]
  const pushes: ChatPush[] = []
  const counts: { chatId: string; key: string; n: number; agent: string }[] = []
  const claims: string[] = []
  const released: string[] = []
  let stop: (() => void) | null = null
  let n = 0
  const replies = new PeerReplies({
    store: {
      get: async () => ({ id: 'c1', private: opts.private }) as any,
      loadItems: async () => [...items],
      saveItems: async (_id: string, next: ChatItem[]) => {
        items = [...next]
      }
    },
    push: (p) => pushes.push(p),
    claim: async (chatId, signal, onStop) => {
      claims.push(chatId)
      await opts.busy
      if (signal.aborted) return null
      stop = onStop
      return () => released.push(chatId)
    },
    pending: (chatId, key, count, agent) => counts.push({ chatId, key, n: count, agent }),
    now: () => 1000,
    newId: () => `r${++n}`
  })
  const reply = (): Reply => items.find((i): i is Reply => i.type === 'peerReply')!
  return { replies, items: () => items, reply, pushes, counts, claims, released, stop: () => stop?.() }
}
const sig = () => new AbortController().signal
const held = { to: 'bob', text: 'the answer', agent: 'b' }

describe('PeerReplies.hold', () => {
  it('adds a pending item, counts it as waiting under its key and pushes the list', async () => {
    const t = setup()
    const p = t.replies.hold('c1', { ...held, signal: sig() })
    await vi.waitFor(() => expect(t.counts).toHaveLength(1))
    expect(t.reply()).toEqual({ type: 'peerReply', id: 'r1', ts: 1000, to: 'bob', text: 'the answer', state: 'pending', agent: 'b' })
    expect(t.counts[0]).toEqual({ chatId: 'c1', key: 'r1', n: 1, agent: 'b' })
    expect(t.pushes.at(-1)).toMatchObject({ chatId: 'c1', kind: 'items', clearStreaming: false })
    expect((t.pushes.at(-1) as { items: ChatItem[] }).items.at(-1)).toMatchObject({ type: 'peerReply', state: 'pending' })
    t.replies.answer('c1', 'r1', { decline: true })
    await p
  })
  it('Send gives the original text, marks the item sent, frees the count and the claim', async () => {
    const t = setup()
    const p = t.replies.hold('c1', { ...held, signal: sig() })
    await vi.waitFor(() => expect(t.counts).toHaveLength(1))
    t.replies.answer('c1', 'r1', { send: true })
    expect(await p).toEqual({ send: 'the answer' })
    expect(t.reply()).toMatchObject({ state: 'sent', text: 'the answer' })
    expect(t.counts.at(-1)).toEqual({ chatId: 'c1', key: 'r1', n: 0, agent: 'b' })
    expect(t.released).toEqual(['c1'])
  })
  it('Edit and send gives the edited text and stores it', async () => {
    const t = setup()
    const p = t.replies.hold('c1', { ...held, signal: sig() })
    await vi.waitFor(() => expect(t.counts).toHaveLength(1))
    t.replies.answer('c1', 'r1', { send: true, text: 'a better answer' })
    expect(await p).toEqual({ send: 'a better answer' })
    expect(t.reply()).toMatchObject({ state: 'sent', text: 'a better answer' })
  })
  it('Decline marks the item declined and keeps its text', async () => {
    const t = setup()
    const p = t.replies.hold('c1', { ...held, signal: sig() })
    await vi.waitFor(() => expect(t.counts).toHaveLength(1))
    t.replies.answer('c1', 'r1', { decline: true })
    expect(await p).toEqual({ declined: true })
    expect(t.reply()).toMatchObject({ state: 'declined', text: 'the answer' })
    expect(t.counts.at(-1)?.n).toBe(0)
  })
  it('an abort while held declines the item and ends stopped', async () => {
    const t = setup()
    const ctl = new AbortController()
    const p = t.replies.hold('c1', { ...held, signal: ctl.signal })
    await vi.waitFor(() => expect(t.counts).toHaveLength(1))
    ctl.abort()
    expect(await p).toEqual({ stopped: true })
    expect(t.reply()).toMatchObject({ state: 'declined' })
    expect(t.counts.at(-1)?.n).toBe(0)
    expect(t.released).toEqual(['c1'])
  })
  it('a Stop of the chat (its claim told) ends it the same way', async () => {
    const t = setup()
    const p = t.replies.hold('c1', { ...held, signal: sig() })
    await vi.waitFor(() => expect(t.counts).toHaveLength(1))
    t.stop()
    expect(await p).toEqual({ stopped: true })
    expect(t.reply()).toMatchObject({ state: 'declined' })
  })
  it('an abort before the chat is free adds no item', async () => {
    const ctl = new AbortController()
    ctl.abort()
    const t = setup()
    expect(await t.replies.hold('c1', { ...held, signal: ctl.signal })).toEqual({ stopped: true })
    expect(t.items()).toHaveLength(1)
    expect(t.counts).toEqual([])
  })
  it('waits for a busy chat before it adds the item', async () => {
    let free: () => void = () => {}
    const t = setup({ busy: new Promise<void>((r) => (free = r)) })
    const p = t.replies.hold('c1', { ...held, signal: sig() })
    await new Promise((r) => setTimeout(r, 5))
    expect(t.items()).toHaveLength(1)
    free()
    await vi.waitFor(() => expect(t.counts).toHaveLength(1))
    t.replies.answer('c1', 'r1', { decline: true })
    await p
  })
  it('a store failure rejects, never sends', async () => {
    const replies = new PeerReplies({
      store: {
        get: async () => ({ id: 'c1' }) as any,
        loadItems: async () => [],
        saveItems: async () => Promise.reject(new Error('/disk/path full'))
      },
      push: () => {},
      claim: async () => () => {},
      pending: () => {},
      now: () => 1,
      newId: () => 'x'
    })
    await expect(replies.hold('c1', { ...held, signal: sig() })).rejects.toThrow()
  })
})

describe('PeerReplies: a failed final write', () => {
  it("still returns the owner's answer, and logs without the reply text", async () => {
    let saves = 0
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const replies = new PeerReplies({
      store: {
        get: async () => ({ id: 'c1' }) as any,
        loadItems: async () => [],
        saveItems: async () => {
          if (++saves > 1) throw Object.assign(new Error('/secret/path disk full'), { code: 'ENOSPC' })
        }
      },
      push: () => {},
      claim: async () => () => {},
      pending: () => {},
      now: () => 1,
      newId: () => 'r1'
    })
    const p = replies.hold('c1', { to: 'bob', text: 'private answer text', agent: 'b', signal: new AbortController().signal })
    await vi.waitFor(() => expect(saves).toBe(1))
    replies.answer('c1', 'r1', { send: true, text: 'edited private text' })
    expect(await p).toEqual({ send: 'edited private text' })
    expect(log).toHaveBeenCalledWith('held peer reply not recorded:', 'ENOSPC')
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private|secret/)
    log.mockRestore()
  })
})

describe('PeerReplies.answer', () => {
  it('an unknown item, another chat and a second answer all read as gone', async () => {
    const t = setup()
    expect(() => t.replies.answer('c1', 'nope', { decline: true })).toThrow(REPLY_GONE)
    const p = t.replies.hold('c1', { ...held, signal: sig() })
    await vi.waitFor(() => expect(t.counts).toHaveLength(1))
    expect(() => t.replies.answer('other', 'r1', { decline: true })).toThrow(REPLY_GONE)
    t.replies.answer('c1', 'r1', { send: true })
    expect(() => t.replies.answer('c1', 'r1', { send: true })).toThrow(REPLY_GONE)
    await p
    expect(() => t.replies.answer('c1', 'r1', { decline: true })).toThrow(REPLY_GONE)
  })
  it('REPLY_GONE is the fixed sentence', () => {
    expect(REPLY_GONE).toBe('Already answered or gone')
  })
})

it('private peer replies omit private text and retain ordinary replies', async () => {
  const privateReply = await setup({ private: true }).replies.hold('c1', { ...held, text: 'private-peer-secret', signal: sig() })
  const t = setup()
  const pending = t.replies.hold('c1', { ...held, text: 'ordinary-peer-text', signal: sig() })
  await vi.waitFor(() => expect(t.counts).toHaveLength(1))
  t.replies.answer('c1', 'r1', { send: true })
  expect(JSON.stringify(privateReply)).not.toContain('private-peer-secret')
  expect(JSON.stringify(await pending)).toContain('ordinary-peer-text')
})
