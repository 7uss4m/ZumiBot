import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { RATING_REPLY_MAX } from '@zumibot/shared/ratings'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { RatingStore } from '../../src/core/ratings/ratingStore'
import { RatingError, RatingService } from '../../src/core/ratings/ratingService'

let dir: string
let store: RatingStore
let now: number
let metas: Map<string, ChatMeta>
let itemsByChat: Map<string, ChatItem[]>
let changed: string[]
let service: RatingService

const meta = (id: string, o: Partial<ChatMeta> = {}): ChatMeta => ({
  id,
  agentName: 'writer',
  sessionId: null,
  cwd: '/tmp',
  title: 'Chat',
  createdAt: 1,
  updatedAt: 1,
  inFlight: false,
  ...o
})

const userItem = (id: string, text: string): ChatItem => ({ type: 'user', id, text, ts: 10 })
const assistantItem = (id: string, text: string, o: Partial<Extract<ChatItem, { type: 'assistant' }>> = {}): ChatItem => ({
  type: 'assistant',
  id,
  text,
  ts: 20,
  ...o
})

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-rating-svc-'))
  now = 1000
  store = new RatingStore(join(dir, 'ratings.json'), () => now)
  metas = new Map([['c1', meta('c1')]])
  itemsByChat = new Map([
    [
      'c1',
      [
        userItem('u1', 'first question'),
        assistantItem('a1', 'first reply'),
        userItem('u2', 'second question'),
        assistantItem('a2', 'second reply', { agent: 'reviewer' })
      ]
    ]
  ])
  changed = []
  service = new RatingService({
    store,
    chats: {
      get: async (id) => metas.get(id) ?? null,
      loadItems: async (id) => itemsByChat.get(id) ?? []
    },
    changed: (chatId) => changed.push(chatId),
    now: () => now
  })
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('RatingService', () => {
  test('rating a reply uses item.agent or meta.agentName, captures nearest prompt, cuts reply at 4000, and notifies changed', async () => {
    const longReply = 'x'.repeat(RATING_REPLY_MAX + 50)
    itemsByChat.set('c1', [
      userItem('u1', 'older prompt'),
      assistantItem('a1', longReply),
      userItem('u2', 'newer prompt'),
      assistantItem('a2', 'room reply', { agent: 'reviewer' })
    ])

    const r1 = await service.set('c1', 'a1', 'up', 'good')
    expect(r1).toEqual({ itemId: 'a1', agent: 'writer', rating: 'up', note: 'good', updatedAt: 1000 })
    now = 2000
    const r2 = await service.set('c1', 'a2', 'down', null)
    expect(r2).toEqual({ itemId: 'a2', agent: 'reviewer', rating: 'down', note: null, updatedAt: 2000 })
    expect(changed).toEqual(['c1', 'c1'])

    const file = await store.read()
    const rec1 = file.ratings.find((r) => r.itemId === 'a1')!
    expect(rec1.agent).toBe('writer')
    expect(rec1.prompt).toBe('older prompt')
    expect([...rec1.reply].length).toBe(RATING_REPLY_MAX + 1)
    expect(rec1.reply.endsWith('…')).toBe(true)

    const rec2 = file.ratings.find((r) => r.itemId === 'a2')!
    expect(rec2.agent).toBe('reviewer')
    expect(rec2.prompt).toBe('newer prompt')
    expect(rec2.note).toBeUndefined()
  })

  test('re-rating: same rating and note is a no-op; switching keeps createdAt and bumps updatedAt; whitespace note is absent', async () => {
    await service.set('c1', 'a1', 'up', '  nice  ')
    expect(changed).toEqual(['c1'])

    now = 2000
    const mutateSpy = vi.spyOn(store, 'mutate')
    const same = await service.set('c1', 'a1', 'up', 'nice')
    expect(same).toEqual({ itemId: 'a1', agent: 'writer', rating: 'up', note: 'nice', updatedAt: 1000 })
    expect(changed).toEqual(['c1'])
    expect(mutateSpy).toHaveBeenCalledTimes(1)
    mutateSpy.mockRestore()

    now = 3000
    const switched = await service.set('c1', 'a1', 'down', '   ')
    expect(switched).toEqual({ itemId: 'a1', agent: 'writer', rating: 'down', note: null, updatedAt: 3000 })
    expect(changed).toEqual(['c1', 'c1'])

    const rec = (await store.read()).ratings[0]
    expect(rec.createdAt).toBe(1000)
    expect(rec.updatedAt).toBe(3000)
    expect(rec.ratedAt).toBe(3000)
    expect(rec.note).toBeUndefined()
  })

  test('clearing writes a tombstone without note or prompt, removes it from list, and clearing missing is a no-op', async () => {
    expect(await service.set('c1', 'missing', null, null)).toBeNull()
    expect(changed).toEqual([])

    await service.set('c1', 'a1', 'down', 'bad')
    now = 2000
    // Item hidden/removed from chat items can still be cleared
    itemsByChat.set('c1', [])
    expect(await service.set('c1', 'a1', null, null)).toBeNull()
    expect(changed).toEqual(['c1', 'c1'])
    expect(await service.list('c1')).toEqual([])

    const tomb = (await store.read()).ratings[0]
    expect(tomb).toEqual({
      chatId: 'c1',
      itemId: 'a1',
      agent: 'writer',
      rating: null,
      reply: '',
      createdAt: 1000,
      updatedAt: 2000,
      ratedAt: 2000
    })

    // Clearing a tombstone again does nothing
    now = 3000
    expect(await service.set('c1', 'a1', null, null)).toBeNull()
    expect(changed).toEqual(['c1', 'c1'])
  })

  test('refuses missing chat, asked chat, missing item, user item, blank assistant item, and live item', async () => {
    await expect(service.set('nope', 'a1', 'up', null)).rejects.toThrow(new RatingError('That chat is gone.'))

    metas.set('asked', meta('asked', { asked: { by: 'other', from: 'c1', fromTitle: 'Chat', chain: ['other'] } }))
    await expect(service.set('asked', 'a1', 'up', null)).rejects.toThrow(new RatingError('This chat cannot be rated.'))

    await expect(service.set('c1', 'missing', 'up', null)).rejects.toThrow(new RatingError('That reply is gone.'))
    await expect(service.set('c1', 'u1', 'up', null)).rejects.toThrow(new RatingError('That reply is gone.'))

    itemsByChat.set('c1', [assistantItem('blank', '   '), assistantItem('live', 'streaming...', { turn: 't1' })])
    await expect(service.set('c1', 'blank', 'up', null)).rejects.toThrow(new RatingError('That reply is gone.'))
    await expect(service.set('c1', 'live', 'up', null)).rejects.toThrow(new RatingError('Wait for the reply to finish.'))
  })

  test('list returns only live records of that chat, oldest updatedAt first', async () => {
    metas.set('c2', meta('c2'))
    itemsByChat.set('c2', [assistantItem('b1', 'other chat')])

    now = 3000
    await service.set('c1', 'a2', 'up', null)
    now = 1000
    await service.set('c1', 'a1', 'down', 'late')
    now = 2000
    await service.set('c2', 'b1', 'up', null)

    expect(await service.list('c1')).toEqual([
      { itemId: 'a1', agent: 'writer', rating: 'down', note: 'late', updatedAt: 1000 },
      { itemId: 'a2', agent: 'reviewer', rating: 'up', note: null, updatedAt: 3000 }
    ])
    expect(await service.list('unknown')).toEqual([])
  })

  test('wraps non-RatingError store errors without leaking paths', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(store, 'mutate').mockRejectedValue(Object.assign(new Error(`EACCES: ${dir}/ratings.json`), { code: 'EACCES' }))
    await expect(service.set('c1', 'a1', 'up', null)).rejects.toThrow(new RatingError('Could not save the rating.'))
    expect(JSON.stringify(log.mock.calls)).not.toContain(dir)
    expect(log).toHaveBeenCalledWith('saving a rating failed:', 'EACCES')
    log.mockRestore()
  })
})

test('private ratings keep a permanent mark after deletion and clearing', async () => {
  metas.set('private', meta('private', { private: true }))
  itemsByChat.set('private', [assistantItem('secret', 'private-reply')])
  await service.set('private', 'secret', 'up', 'private-note')
  await service.set('c1', 'a1', 'up', 'ordinary-note')
  const records = (await store.read()).ratings
  expect(records.find((r) => r.chatId === 'private')).toMatchObject({ private: true, note: 'private-note' })
  expect(records.find((r) => r.chatId === 'c1')).not.toHaveProperty('private')
  await service.set('private', 'secret', null, null)
  expect((await store.read()).ratings.find((r) => r.chatId === 'private')).toHaveProperty('private', true)
  metas.delete('private')
  expect((await store.read()).ratings.find((r) => r.chatId === 'private')).toHaveProperty('private', true)
})
