import { mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isPublicKey } from '@zumibot/shared/embeds'
import type { AgentSummary, ChatPush } from '@zumibot/shared/types'
import { createAgentsSync } from '../../src/core/agents/agentsSync'
import { ChatStore } from '../../src/core/store/chatStore'
import type { Config } from '../../src/config'
import { createUndo } from '../../src/wiring/undo'
import { watchProxy, wireEmbeds, type EmbedsNeeds } from '../../src/wiring/embeds'

const agent = (name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/agents/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...extra
})

let root: string
let home: string
let dataDir: string
let site: string
let chats: ChatStore
let agents: AgentSummary[]
let pushes: Set<(p: ChatPush) => void>
let unlistened: number
let sent: string[]
let hook: { node: string; entry: string; electronNode: boolean } | null
let mode: 'vps' | 'local'
let undo: ReturnType<typeof createUndo>
let steps: string[]
let notices: string[]
let unread: string[]
let noted: string[]

const wire = async (extra: Partial<EmbedsNeeds> = {}) =>
  wireEmbeds(
    {
      config: { mode, origin: 'https://zumi.example.com', webDir: join(root, 'web') } as Config,
      dataDir,
      home,
      claudeDir: join(home, '.claude'),
      keyDir: join(home, '.config', 'zumibot-vault'),
      now: () => 1_000,
      undo
    },
    {
      chats: {
        send: async (id, text) => void sent.push(`${id}:${text}`),
        stop: () => undefined,
        stopForEmbedCap: () => undefined,
        addUserItems: async () => undefined
      },
      store: chats,
      usage: { chatsSpend: () => 0, noteEmbedChat: (id, embedId) => void noted.push(`${id}:${embedId}`) },
      notify: { embedNotice: (o) => void notices.push(`${o.notice}:${o.embedName}:${o.chatId ?? '-'}`) },
      reads: { visitorWrote: async (id) => void unread.push(id) },
      settings: { timeZone: async () => 'UTC' },
      vault: { secrets: () => ({ values: ['hunter2'], cards: [] }) },
      agents: {
        list: async () => agents,
        inlineOf: async (name) =>
          agents.some((a) => a.name === name) ? { description: `About ${name}`, body: `You are ${name}.\n`, model: null } : null
      },
      onPush: (fn) => {
        pushes.add(fn)
        return () => {
          pushes.delete(fn)
          unlistened++
        }
      },
      push: () => undefined,
      fileHook: () => hook,
      ...extra
    }
  )

const input = (o: Record<string, unknown> = {}) => ({
  name: 'Docs',
  agent: 'helper',
  folder: site,
  origins: ['https://example.com'],
  enabled: true,
  dailyCapUsd: 5,
  ...o
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'embeds-wiring-'))
  home = join(root, 'home')
  dataDir = join(home, '.local', 'share', 'zumibot')
  site = join(home, 'site')
  await mkdir(site, { recursive: true })
  await mkdir(dataDir, { recursive: true })
  chats = new ChatStore(join(dataDir, 'chats'), () => 1_000)
  agents = [agent('helper'), agent('codex-bot', { provider: 'codex' })]
  pushes = new Set()
  unlistened = 0
  sent = []
  hook = { node: '/usr/bin/node', entry: '/app/sandboxFileHook.mjs', electronNode: false }
  mode = 'vps'
  steps = []
  notices = []
  unread = []
  noted = []
  undo = createUndo((l) => steps.push(l))
})
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5 }))

describe('wireEmbeds', () => {
  it('keeps embeds in embeds.json of the data folder, with a pk_ key of 22 url-safe chars', async () => {
    const w = await wire()
    const v = await w.admin.save(null, input())
    expect(isPublicKey(v.publicKey)).toBe(true)
    expect(v.scriptTag).toBe(`<script src="https://zumi.example.com/embed.js" data-embed="${v.publicKey}" async></script>`)
    const file = JSON.parse(await readFile(join(dataDir, 'embeds.json'), 'utf8'))
    expect(file.embeds).toHaveLength(1)
    // A second one never repeats a key.
    const other = await w.admin.save(null, input({ name: 'Two' }))
    expect(other.publicKey).not.toBe(v.publicKey)
    // A new process reads the same embeds back.
    expect((await (await wire()).admin.list()).map((e) => e.id).sort()).toEqual([v.id, other.id].sort())
  })

  it('refuses a non-Claude agent and Local mode through the one admin', async () => {
    await expect((await wire()).admin.save(null, input({ agent: 'codex-bot' }))).rejects.toThrow('Website embeds need a Claude agent')
    mode = 'local'
    await expect((await wire()).admin.save(null, input())).rejects.toThrow('Needs a VPS or Tailscale-served server')
  })

  it('has one service, and closes it when the server stops', async () => {
    const w = await wire()
    expect(steps).toEqual([])
    const v = await w.admin.save(null, input())
    const events: string[] = []
    const off = w.service.subscribe(v.publicKey, 'a'.repeat(22), 'https://example.com', (e) => events.push(e.type))
    expect(off).not.toBeNull()
    expect(pushes.size).toBe(1) // the stream listens to chat pushes
    await undo.unwind()
    expect(steps).toEqual(['embeds'])
    await new Promise((r) => setTimeout(r, 20))
    expect(events).toContain('closed')
    expect(unlistened).toBe(1)
  })

  it('serves nothing in Local mode: every embed route is a plain 404', async () => {
    mode = 'local'
    const w = await wire()
    const res = {
      statusCode: 0,
      setHeader: () => undefined,
      writeHead(c: number) {
        this.statusCode = c
        return this
      },
      end: () => undefined
    }
    const req = {
      method: 'GET',
      url: '/embed.js',
      headers: { origin: 'https://example.com' },
      socket: { remoteAddress: '127.0.0.1' }
    } as unknown as IncomingMessage
    await w.handler(req, res as unknown as ServerResponse, '/embed.js')
    expect(res.statusCode).toBe(404)
  })
})

describe('the owner jump-in', () => {
  it('stops the chat, stores the reply through ChatService, and hands a hand-back note to the next send', async () => {
    const calls: string[] = []
    const stored: string[] = []
    const w = await wire({
      chats: {
        send: async (id, text, _a, _b, _c, _d, _e, _f, _g, _h, _i, _j, _k, handBack) =>
          void calls.push(`send:${id}:${text}:${handBack ?? ''}`),
        stop: (id) => void calls.push(`stop:${id}`),
        stopForEmbedCap: () => undefined,
        addUserItems: async (id, items) => void stored.push(`${id}:${items.map((i) => `${i.by ?? 'visitor'}=${i.text}`).join(',')}`)
      },
      push: (p) => void calls.push(`push:${p.kind}`)
    })
    const v = await w.admin.save(null, input())
    const chat = await chats.create('helper', site, { embed: { embedId: v.id, visitorId: 'v'.repeat(22) } })
    await w.human.ownerSend(chat.id, 'a person here')
    expect(calls).toContain(`stop:${chat.id}`)
    expect(stored).toEqual([`${chat.id}:support=a person here`])
    expect(calls).toContain('push:meta')
    await w.human.handBack(chat.id)
    expect((await chats.get(chat.id))!.embed).toMatchObject({ handedBack: { since: 1_000 } })
  })
})

describe('owner notices', () => {
  const V = 'v'.repeat(22)
  const ORIGIN = 'https://example.com'
  const say = (w: Awaited<ReturnType<typeof wire>>, key: string, text = 'hi') =>
    w.service.post({ key, visitorId: V, text, clientId: `c-${text}-xxxx`, ip: '1.2.3.4', origin: ORIGIN })
  const settle = () => new Promise((r) => setTimeout(r, 20))

  it("tells the owner of a visitor's first message, once, with the embed's name, and names the chat to Usage under its embed", async () => {
    const w = await wire()
    const v = await w.admin.save(null, input({ name: 'Docs site' }))
    await say(w, v.publicKey)
    await settle()
    const chat = (await chats.list())[0]!
    expect(notices).toEqual([`new:Docs site:${chat.id}`])
    expect(noted).toEqual([`${chat.id}:${v.id}`])
    await say(w, v.publicKey, 'again')
    await settle()
    expect(notices).toHaveLength(1)
  })

  it('tells the owner when a visitor asks for a person', async () => {
    const w = await wire()
    const v = await w.admin.save(null, input({ name: 'Docs site' }))
    await say(w, v.publicKey)
    await settle()
    notices.length = 0
    expect(await w.service.askHuman(v.publicKey, V, ORIGIN)).toBe(true)
    expect(notices).toEqual([`human:Docs site:${(await chats.list())[0]!.id}`])
  })

  it('a visitor message while the owner answers marks the chat unread and tells the owner', async () => {
    const w = await wire({
      chats: {
        send: async () => undefined,
        stop: () => undefined,
        stopForEmbedCap: () => undefined,
        // Like ChatService.addUserItems: stored, no turn.
        addUserItems: async (id, items) => {
          await chats.saveItems(id, [...(await chats.loadItems(id)), ...items])
        }
      }
    })
    const v = await w.admin.save(null, input({ name: 'Docs site' }))
    await say(w, v.publicKey)
    await settle()
    const chat = (await chats.list())[0]!
    await w.human.ownerSend(chat.id, 'a person here')
    notices.length = 0
    unread.length = 0
    await say(w, v.publicKey, 'thanks')
    expect(unread).toEqual([chat.id])
    expect(notices).toEqual([`message:Docs site:${chat.id}`])
    // The owner's own reply never marks anything unread.
    expect(unread).toHaveLength(1)
  })

  it('tells the owner when the embed hits its day cap, and when a visitor hits their own', async () => {
    const w = await wire()
    const v = await w.admin.save(null, input({ name: 'Docs site', dailyCapUsd: 5, visitorDailyCapUsd: 0.5 }))
    await say(w, v.publicKey)
    await settle()
    const chat = (await chats.list())[0]!
    notices.length = 0
    await w.service.onSpend(chat.id, 0.6)
    expect(notices).toEqual(['visitorCap:Docs site:-'])
    await w.service.onSpend(chat.id, 6)
    expect(notices).toEqual(['visitorCap:Docs site:-', 'cap:Docs site:-'])
  })
})

describe('embedRun', () => {
  const chatOf = async (embedId: string) => chats.create('helper', site, { embed: { embedId, visitorId: 'v'.repeat(22) } })

  it("is the embed spec for the real folder: the guard's one read root, three tools", async () => {
    const link = join(root, 'link')
    await symlink(site, link)
    const w = await wire()
    const v = await w.admin.save(null, input({ folder: link }))
    const spec = await w.embedRun((await chatOf(v.id)).id)
    expect(spec?.folder).toBe(await realpath(site))
    expect(spec?.extraArgs).toContain('--allowedTools')
    expect(spec?.extraArgs.join(' ')).toContain('/app/sandboxFileHook.mjs')
    expect(spec?.appendSystemPrompt).toContain('https://example.com')
    expect(spec?.disallowedTools).toContain('Bash')
    expect(spec?.disallowedTools).not.toContain('Read')
  })

  it("hands the embed's agent over inline, and follows the embed when its agent is changed: the chat keeps the agent it was made under", async () => {
    agents = [...agents, agent('other')]
    const w = await wire()
    const v = await w.admin.save(null, input())
    const c = await chatOf(v.id) // made for `helper`
    const inlineOf = (a: string[] | undefined) => JSON.parse(a![a!.indexOf('--agents') + 1])
    const first = await w.embedRun(c.id)
    expect(first?.agent).toBe('helper')
    expect(inlineOf(first?.extraArgs)).toEqual({ helper: { description: 'About helper', prompt: 'You are helper.\n' } })
    await w.admin.save(v.id, input({ agent: 'other' }))
    const next = await w.embedRun(c.id)
    expect(next?.agent).toBe('other')
    expect(inlineOf(next?.extraArgs)).toEqual({ other: { description: 'About other', prompt: 'You are other.\n' } })
  })

  it('is null for a plain chat, an embed that is gone or off, or one whose agent was deleted', async () => {
    const w = await wire()
    expect(await w.embedRun((await chats.create('helper', site)).id)).toBeNull()
    expect(await w.embedRun((await chatOf('nope')).id)).toBeNull()
    expect(await w.embedRun('no-such-chat')).toBeNull()
    const v = await w.admin.save(null, input())
    const c = await chatOf(v.id)
    expect(await w.embedRun(c.id)).not.toBeNull()
    await w.admin.save(v.id, input({ enabled: false }))
    expect(await w.embedRun(c.id)).toBeNull()
    await w.admin.save(v.id, input({ enabled: true }))
    expect(await w.embedRun(c.id)).not.toBeNull()
    await w.store.markAgentMissing('helper')
    expect(await w.embedRun(c.id)).toBeNull()
  })

  it("is null when the agent's file cannot be read now: the turn is refused, never run without its prompt", async () => {
    const w = await wire()
    const v = await w.admin.save(null, input())
    const c = await chatOf(v.id)
    agents = []
    expect(await w.embedRun(c.id)).toBeNull()
  })

  it('is null when the folder now points at a private place: a retargeted link, or an embeds.json from another host', async () => {
    const link = join(root, 'link')
    await symlink(site, link)
    const w = await wire()
    const v = await w.admin.save(null, input({ folder: link }))
    const c = await chatOf(v.id)
    expect(await w.embedRun(c.id)).not.toBeNull()
    await rm(link)
    await symlink(dataDir, link)
    expect(await w.embedRun(c.id)).toBeNull()
    await w.store.update(v.id, { ...input(), visitorDailyCapUsd: 0.5, visitorDailyMessages: 30, folder: home })
    expect(await w.embedRun(c.id)).toBeNull()
    await w.store.update(v.id, { ...input(), visitorDailyCapUsd: 0.5, visitorDailyMessages: 30, folder: root })
    expect(await w.embedRun(c.id)).toBeNull()
    await w.store.update(v.id, { ...input(), visitorDailyCapUsd: 0.5, visitorDailyMessages: 30, folder: site })
    expect(await w.embedRun(c.id)).not.toBeNull()
  })

  it('is null for a folder that is gone, and refuses (so the turn is refused) when this build has no file guard', async () => {
    const w = await wire()
    const v = await w.admin.save(null, input())
    const c = await chatOf(v.id)
    hook = null
    await expect(w.embedRun(c.id)).rejects.toThrow()
    hook = { node: '/usr/bin/node', entry: '/app/h.mjs', electronNode: false }
    await rm(site, { recursive: true })
    expect(await w.embedRun(c.id)).toBeNull()
  })
})

describe('deleting an embed', () => {
  it('archives its chats and no other, tells the tabs, and stops a turn running on one', async () => {
    const stopped: string[] = []
    const pushed: string[] = []
    const w = await wire({
      chats: {
        send: async () => undefined,
        stop: (id) => void stopped.push(id),
        stopForEmbedCap: () => undefined,
        addUserItems: async () => undefined
      },
      push: (p) => void pushed.push(`${p.kind}:${p.chatId}`)
    })
    const v = await w.admin.save(null, input())
    const other = await w.admin.save(null, input({ name: 'Other' }))
    const mine = await chats.create('helper', site, { embed: { embedId: v.id, visitorId: 'a'.repeat(22) } })
    const mine2 = await chats.create('helper', site, { embed: { embedId: v.id, visitorId: 'b'.repeat(22) } })
    const theirs = await chats.create('helper', site, { embed: { embedId: other.id, visitorId: 'c'.repeat(22) } })
    const plain = await chats.create('helper', site)
    await w.admin.remove(v.id)
    expect(w.store.get(v.id)).toBeNull()
    expect((await chats.get(mine.id))!.archivedAt).toBeDefined()
    expect((await chats.get(mine2.id))!.archivedAt).toBeDefined()
    expect((await chats.get(theirs.id))!.archivedAt).toBeUndefined()
    expect((await chats.get(plain.id))!.archivedAt).toBeUndefined()
    expect(stopped.sort()).toEqual([mine.id, mine2.id].sort())
    expect(pushed.sort()).toEqual([`meta:${mine.id}`, `meta:${mine2.id}`].sort())
  })
})

describe('agent hooks', () => {
  const syncOf = (w: Awaited<ReturnType<typeof wire>>) =>
    createAgentsSync({
      ensureBuiltIn: async () => undefined,
      list: async () => agents,
      rename: (from, to) => w.agentHooks.rename(from, to),
      removed: (names) => w.agentHooks.removed(names),
      remembered: () => w.agentHooks.agents(),
      notify: () => undefined,
      onError: (e) => {
        throw e
      }
    })

  it('follows an agent rename', async () => {
    const w = await wire()
    const v = await w.admin.save(null, input())
    const sync = syncOf(w)
    await sync.start()
    agents = [agent('assistant', { filePath: '/agents/helper.md' }), agent('codex-bot', { provider: 'codex' })]
    await sync.changed()
    expect(w.store.get(v.id)).toMatchObject({ agent: 'assistant', enabled: true })
    expect(w.store.get(v.id)?.agentMissing).toBeUndefined()
  })

  it('agent deleted disables embed', async () => {
    const w = await wire()
    const v = await w.admin.save(null, input())
    const sync = syncOf(w)
    await sync.start()
    agents = [agent('codex-bot', { provider: 'codex' })]
    await sync.changed()
    expect(w.store.get(v.id)).toMatchObject({ enabled: false, agentMissing: true, agent: 'helper' })
  })

  it('finds an agent deleted while the server was off', async () => {
    const w = await wire()
    const v = await w.admin.save(null, input())
    agents = [agent('codex-bot', { provider: 'codex' })]
    await syncOf(w).start()
    expect(w.store.get(v.id)).toMatchObject({ enabled: false, agentMissing: true })
  })

  it('does not name an agent again once its embeds are already off for it', async () => {
    const w = await wire()
    const v = await w.admin.save(null, input())
    expect(w.agentHooks.agents()).toEqual(['helper'])
    await w.agentHooks.removed(['helper'])
    expect(w.store.get(v.id)?.agentMissing).toBe(true)
    expect(w.agentHooks.agents()).toEqual([])
  })
})

describe('watchProxy', () => {
  const req = (peer: string, xff?: string) =>
    ({ socket: { remoteAddress: peer }, headers: xff === undefined ? {} : { 'x-forwarded-for': xff } }) as unknown as IncomingMessage

  it('notices a request that came with no visitor address, and a later one that did', () => {
    const p = watchProxy()
    expect(p.unproxied()).toBe(false) // nothing seen yet: nothing to warn about
    expect(p.ipOf(req('127.0.0.1', '203.0.113.9'))).toBe('203.0.113.9')
    expect(p.unproxied()).toBe(false)
    expect(p.ipOf(req('127.0.0.1'))).toBe('127.0.0.1')
    expect(p.unproxied()).toBe(true)
    p.ipOf(req('127.0.0.1', '198.51.100.7'))
    expect(p.unproxied()).toBe(false)
  })

  it('counts a forwarded value that is not an address as no address', () => {
    const p = watchProxy()
    p.ipOf(req('127.0.0.1', 'not-an-ip'))
    expect(p.unproxied()).toBe(true)
  })
})
