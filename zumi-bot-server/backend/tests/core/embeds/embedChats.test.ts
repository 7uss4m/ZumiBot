import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { archivePatch } from '@zumibot/shared/archive'
import { EMBED_DEFAULTS, type Embed } from '@zumibot/shared/embeds'
import { EmbedChats, isEmbedChat } from '../../../src/core/embeds/embedChats'
import { ChatStore } from '../../../src/core/store/chatStore'

const embed: Embed = {
  id: 'e1',
  publicKey: 'pk_aaaaaaaaaaaaaaaaaaaaaa',
  name: 'Shop',
  agent: 'helper',
  folder: '/srv/docs',
  origins: ['https://example.com'],
  enabled: true,
  dailyCapUsd: 5,
  visitorDailyCapUsd: 0.5,
  visitorDailyMessages: 30,
  createdAt: 1
}
const V1 = 'abcdEFGHijklMNOPqrstuv'
const V2 = 'wxyzEFGHijklMNOPqrstuv'

let dir: string
let clock: number
let store: ChatStore
const make = () => new EmbedChats({ store, now: () => clock })

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'embed-chats-'))
  clock = 1_000_000
  store = new ChatStore(dir, () => clock)
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('EmbedChats', () => {
  it('creates a chat with the embed agent, folder, title and mark', async () => {
    const meta = await make().chatFor(embed, V1)
    expect(meta.agentName).toBe('helper')
    expect(meta.cwd).toBe('/srv/docs')
    expect(meta.title).toBe('Shop · visitor abcd')
    expect(meta.embed).toEqual({ embedId: 'e1', visitorId: V1 })
    expect(isEmbedChat(meta)).toBe(true)
    expect((await store.list()).length).toBe(1)
  })

  it('open says whether it made the chat: the first call yes, the same visitor again no', async () => {
    const chats = make()
    const first = await chats.open(embed, V1)
    expect(first.created).toBe(true)
    const again = await chats.open(embed, V1)
    expect(again).toEqual({ chat: first.chat, created: false })
    expect((await chats.open(embed, V2)).created).toBe(true)
    // Two first messages at once make one chat, and only one of them made it.
    const [a, b] = await Promise.all([chats.open(embed, 'qqqqEFGHijklMNOPqrstuv'), chats.open(embed, 'qqqqEFGHijklMNOPqrstuv')])
    expect(a.chat.id).toBe(b.chat.id)
    expect([a.created, b.created].sort()).toEqual([false, true])
  })

  it('returns the same chat on the second call', async () => {
    const chats = make()
    const a = await chats.chatFor(embed, V1)
    clock += 1000
    expect((await chats.chatFor(embed, V1)).id).toBe(a.id)
    expect((await store.list()).length).toBe(1)
  })

  it('does not double-create on concurrent calls', async () => {
    const chats = make()
    const [a, b] = await Promise.all([chats.chatFor(embed, V1), chats.chatFor(embed, V1)])
    expect(a.id).toBe(b.id)
    expect((await store.list()).length).toBe(1)
  })

  it('finds the chat again after a restart (index rebuilt from the store)', async () => {
    const a = await make().chatFor(embed, V1)
    expect((await make().chatFor(embed, V1)).id).toBe(a.id)
    expect((await make().existing(embed, V1))?.id).toBe(a.id)
  })

  it('starts a new chat once the old one has been idle 31 days', async () => {
    const chats = make()
    const a = await chats.chatFor(embed, V1)
    clock += 31 * 86_400_000
    const b = await chats.chatFor(embed, V1)
    expect(b.id).not.toBe(a.id)
    expect(await chats.existing(embed, V1)).toMatchObject({ id: b.id })
  })

  it('keeps a chat idle exactly idleMs', async () => {
    const chats = make()
    const a = await chats.chatFor(embed, V1)
    clock += EMBED_DEFAULTS.idleMs
    expect((await chats.chatFor(embed, V1)).id).toBe(a.id)
  })

  it('starts a new chat when the old one is archived', async () => {
    const chats = make()
    const a = await chats.chatFor(embed, V1)
    await store.update(a.id, archivePatch(a, true, clock))
    const b = await chats.chatFor(embed, V1)
    expect(b.id).not.toBe(a.id)
  })

  it('finds an older chat that was unarchived when the newest is archived', async () => {
    const chats = make()
    const a = await chats.chatFor(embed, V1)
    await store.update(a.id, archivePatch(a, true, clock))
    clock += 10
    const b = await chats.chatFor(embed, V1)
    const cur = (await store.get(a.id))!
    await store.update(a.id, archivePatch(cur, false, clock + 20))
    await store.update(b.id, archivePatch(b, true, clock + 30))
    expect((await chats.chatFor(embed, V1)).id).toBe(a.id)
  })

  it('gives two visitors two chats, and two embeds two chats', async () => {
    const chats = make()
    const a = await chats.chatFor(embed, V1)
    const b = await chats.chatFor(embed, V2)
    const c = await chats.chatFor({ ...embed, id: 'e2' }, V1)
    expect(new Set([a.id, b.id, c.id]).size).toBe(3)
  })

  it('existing never creates', async () => {
    const chats = make()
    expect(await chats.existing(embed, V1)).toBeNull()
    expect((await store.list()).length).toBe(0)
    const a = await chats.chatFor(embed, V1)
    expect((await chats.existing(embed, V1))?.id).toBe(a.id)
    clock += 40 * 86_400_000
    expect(await chats.existing(embed, V1)).toBeNull()
    expect((await store.list()).length).toBe(1)
  })
})

describe('EmbedChats read failure', () => {
  it('recovers after the first store.list() rejects', async () => {
    let fail = true
    const flaky = {
      create: store.create.bind(store),
      get: store.get.bind(store),
      list: () => (fail ? ((fail = false), Promise.reject(new Error('disk hiccup'))) : store.list())
    }
    const chats = new EmbedChats({ store: flaky, now: () => clock })
    await expect(chats.chatFor(embed, V1)).rejects.toThrow('disk hiccup')
    const meta = await chats.chatFor(embed, V1)
    expect(meta.embed).toEqual({ embedId: 'e1', visitorId: V1 })
    expect((await chats.existing(embed, V1))?.id).toBe(meta.id)
  })
})

describe('isEmbedChat', () => {
  it('is true only for chats with an embed mark', () => {
    expect(isEmbedChat({ embed: { embedId: 'e', visitorId: 'v' } })).toBe(true)
    expect(isEmbedChat({})).toBe(false)
    expect(isEmbedChat(null)).toBe(false)
    expect(isEmbedChat(undefined)).toBe(false)
  })
})
