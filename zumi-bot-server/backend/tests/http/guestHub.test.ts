import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import type { Invite } from '@zumibot/shared/invite'
import { CLOSE_SIGNED_OUT } from '@zumibot/shared/rpc'
import type { ChatItem, ChatMeta, ChatPush } from '@zumibot/shared/types'
import { createHub, type Hub } from '../../src/rpc/hub'
import { createGuestHub, type GuestHub } from '../../src/rpc/guestHub'

const invite = (id: string, scope: Invite['scope']): Invite => ({
  id,
  tokenHash: 'a'.repeat(64),
  scope,
  guestName: 'Sam',
  createdAt: 0,
  expiresAt: Date.now() + 1e6,
  spendCapUsd: null,
  spentUsd: 0,
  allowPlans: false
})

const logs: string[] = []
let chatLookup = async (id: string): Promise<{ id: string; invite?: string } | null> => chats.get(id) ?? null
const invites = new Map<string, Invite>()
const chats = new Map<string, { id: string; invite?: string }>()

interface Rig {
  server: Server
  main: Hub
  guests: GuestHub
  port: number
  valid: Set<string>
}
let rig: Rig
let sockets: WebSocket[] = []

async function start(pingMs = 30_000, anyLive?: () => boolean): Promise<Rig> {
  const valid = new Set(invites.keys())
  const main = createHub({}, { pingMs })
  const guests = createGuestHub({
    handlers: { 'guest:ping': async () => 'pong' },
    isValid: async (id) => valid.has(id),
    invite: (id) => invites.get(id) ?? null,
    ...(anyLive ? { anyLive } : {}),
    chatOf: (id) => chatLookup(id),
    pingMs,
    log: (line) => logs.push(line)
  })
  const server = createServer()
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, sock, head) => {
    wss.handleUpgrade(req, sock, head, (ws) => {
      if (req.url === '/guest/ws') guests.attach(ws, String(req.headers['x-invite']))
      else main.attach(ws, 'owner')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { server, main, guests, port: (server.address() as AddressInfo).port, valid }
}

function open(path: string, inviteId = 'i1'): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${rig.port}${path}`, { headers: { 'x-invite': inviteId } })
    sockets.push(ws)
    ws.once('open', () => resolve(ws))
    ws.once('error', reject)
  })
}
const guest = (id = 'i1'): Promise<WebSocket> => open('/guest/ws', id)

// Every message a socket gets, as parsed JSON.
function collect(ws: WebSocket): any[] {
  const got: any[] = []
  ws.on('message', (d) => got.push(JSON.parse(String(d))))
  return got
}
const call = (ws: WebSocket, req: object): Promise<any> =>
  new Promise((resolve) => {
    ws.once('message', (d) => resolve(JSON.parse(String(d))))
    ws.send(JSON.stringify(req))
  })
const closed = (ws: WebSocket): Promise<number> => new Promise((r) => ws.once('close', (code) => r(code)))
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const user = (id: string, text: string): ChatItem => ({ type: 'user', id, text, ts: 1 })
const meta = (chatId: string): ChatMeta =>
  ({ id: chatId, title: 'T', inFlight: true, updatedAt: 5, cwd: '/home/owner/secret' }) as unknown as ChatMeta

afterEach(async () => {
  for (const s of sockets) s.terminate()
  sockets = []
  rig.main.closeSession('all')
  rig.main.dispose()
  rig.guests.dispose()
  rig.server.closeAllConnections()
  await new Promise<void>((r) => rig.server.close(() => r()))
  invites.clear()
  chats.clear()
  logs.length = 0
  chatLookup = async (id) => chats.get(id) ?? null
})

function seed(): void {
  invites.set('i1', invite('i1', { kind: 'chat', chatId: 'c1' }))
  invites.set('i2', invite('i2', { kind: 'agent', agent: 'bot' }))
  chats.set('c1', { id: 'c1' })
  chats.set('c2', { id: 'c2' })
  chats.set('c3', { id: 'c3', invite: 'i2' })
}

describe('guest hub', () => {
  it('delivers an in-scope push as guest:push and nothing for another chat', async () => {
    seed()
    rig = await start()
    const ws = await guest()
    const got = collect(ws)
    await rig.guests.publishChat({ chatId: 'c2', kind: 'delta', text: 'other' })
    await rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'mine' })
    await sleep(40)
    expect(got).toEqual([{ event: 'guest:push', payload: { chatId: 'c1', kind: 'delta', text: 'mine' } }])
  })

  it('an agent-scoped invite gets the chats that carry its id, not a chat of another invite', async () => {
    seed()
    rig = await start()
    const ws = await guest('i2')
    const got = collect(ws)
    await rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'no' })
    await rig.guests.publishChat({ chatId: 'c3', kind: 'delta', text: 'yes' })
    await sleep(40)
    expect(got.map((m) => m.payload.text)).toEqual(['yes'])
  })

  it('a meta push arrives without cwd, and thought deltas are dropped', async () => {
    seed()
    rig = await start()
    const ws = await guest()
    const got = collect(ws)
    await rig.guests.publishChat({ chatId: 'c1', kind: 'meta', meta: meta('c1') })
    await rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'hmm', thought: true })
    await sleep(40)
    expect(got).toHaveLength(1)
    expect(got[0].payload.kind).toBe('chat')
    expect(JSON.stringify(got)).not.toContain('secret')
    expect(JSON.stringify(got)).not.toContain('cwd')
  })

  it('numbers items with its own feed, filtered lists included, even when a list turns out empty', async () => {
    seed()
    rig = await start()
    const ws = await guest()
    const got = collect(ws)
    const owner = (items: ChatItem[]): ChatPush => ({ chatId: 'c1', kind: 'items', items, clearStreaming: false })
    const think: ChatItem = { type: 'thinking', id: 't1', text: 'x', ts: 1 } as ChatItem
    await rig.guests.publishChat(owner([user('u1', 'hi'), think]))
    await rig.guests.publishChat(owner([user('u1', 'hi'), think, think]))
    await rig.guests.publishChat(owner([user('u1', 'hi'), think, user('u2', 'again')]))
    await sleep(40)
    const p = got.map((m) => m.payload)
    expect(p.map((x) => x.items.map((i: ChatItem) => i.id))).toEqual([['u1'], [], ['u2']])
    expect(p[0]).toMatchObject({ seq: 1, base: null, from: 0 })
    // The second list filtered to the same one: nothing past it, but it still counts.
    expect(p[1]).toMatchObject({ base: p[0].seq, from: 1 })
    expect(p[2]).toMatchObject({ base: p[1].seq, from: 1 })
  })

  it('the main hub broadcast never reaches a guest socket', async () => {
    seed()
    rig = await start()
    const g = await guest()
    const o = await open('/ws')
    const gotG = collect(g)
    const gotO = collect(o)
    rig.main.broadcast({ event: 'vault:changed', payload: null })
    rig.main.broadcast({ event: 'chats:push', payload: { chatId: 'c1', kind: 'delta', text: 'owner' } })
    await sleep(40)
    expect(gotO).toHaveLength(2)
    expect(gotG).toEqual([])
  })

  it('answers an owner method name as unknown and a guest method through the guest map', async () => {
    seed()
    rig = await start()
    const ws = await guest()
    expect(await call(ws, { id: 1, method: 'chats:list', args: [] })).toEqual({
      id: 1,
      ok: false,
      error: 'Unknown method: chats:list'
    })
    expect(await call(ws, { id: 3, method: 'chats:outline', args: ['c1'] })).toMatchObject({
      ok: false,
      error: 'Unknown method: chats:outline'
    })
    expect(await call(ws, { id: 2, method: 'guest:ping', args: [] })).toEqual({ id: 2, ok: true, value: 'pong' })
  })

  it('closeSession(id) closes every socket of that invite with 4401 and stops later pushes', async () => {
    seed()
    rig = await start()
    const a = await guest('i1')
    const b = await guest('i1')
    const other = await guest('i2')
    const gotOther = collect(other)
    const codes = Promise.all([closed(a), closed(b)])
    rig.guests.closeSession('i1')
    expect(await codes).toEqual([CLOSE_SIGNED_OUT, CLOSE_SIGNED_OUT])
    await rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'late' })
    await rig.guests.publishChat({ chatId: 'c3', kind: 'delta', text: 'for i2' })
    await sleep(40)
    expect(gotOther.map((m) => m.payload.text)).toEqual(['for i2'])
  })

  it('a socket gone is forgotten: a later push does not throw', async () => {
    seed()
    rig = await start()
    const a = await guest()
    const done = closed(a)
    a.close()
    await done
    await sleep(30)
    await expect(rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'x' })).resolves.toBeUndefined()
  })

  it('closes a socket whose invite stops being valid at the next ping', async () => {
    seed()
    rig = await start(20)
    const ws = await guest()
    await sleep(70)
    expect(ws.readyState).toBe(WebSocket.OPEN)
    rig.valid.delete('i1')
    expect(await closed(ws)).toBe(CLOSE_SIGNED_OUT)
  })

  it('two sockets on one invite both get a push', async () => {
    seed()
    rig = await start()
    const a = collect(await guest('i1'))
    const b = collect(await guest('i1'))
    await rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'both' })
    await sleep(40)
    expect(a).toHaveLength(1)
    expect(b).toHaveLength(1)
  })

  it('a push whose chat lookup is pending across closeSession reaches nobody', async () => {
    seed()
    rig = await start()
    const ws = await guest('i1')
    const got = collect(ws)
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    chatLookup = async (id) => {
      await gate
      return chats.get(id) ?? null
    }
    const pending = rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'late' })
    const done = closed(ws)
    rig.guests.closeSession('i1')
    release()
    await pending
    await done
    expect(got).toEqual([])
  })

  it('an expired but unrevoked invite stops receiving at once', async () => {
    seed()
    rig = await start()
    const got = collect(await guest('i1'))
    invites.set('i1', { ...invites.get('i1')!, expiresAt: Date.now() - 1 })
    await rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'x' })
    await sleep(40)
    expect(got).toEqual([])
  })

  it('logs a failed chat lookup without chat content and does not reject', async () => {
    seed()
    rig = await start()
    await guest()
    chatLookup = async () => {
      throw new Error('boom c1 secret text')
    }
    await expect(rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'secret text' })).resolves.toBeUndefined()
    expect(logs).toEqual(['guests: chat lookup failed'])
  })

  it('skips the lookup for a non-items push when no guest is connected', async () => {
    seed()
    rig = await start()
    let looked = 0
    chatLookup = async () => (looked++, null)
    await rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'x' })
    expect(looked).toBe(0)
  })
})

describe('guest hub with no live invite', () => {
  it('costs an owner push nothing: no lookup, no numbered list, and a held list is forgotten', async () => {
    seed()
    let live = true
    rig = await start(30_000, () => live)
    const push: ChatPush = { chatId: 'c1', kind: 'items', items: [user('u1', 'hi')], clearStreaming: false }
    await rig.guests.publishChat(push)
    expect(rig.guests.feed.peek('c1')).not.toBeNull() // a live invite: numbered even with no socket, so a guest connecting builds on it
    live = false
    let looked = 0
    chatLookup = async () => (looked++, null)
    await rig.guests.publishChat(push)
    expect(looked).toBe(0)
    expect(rig.guests.feed.peek('c1')).toBeNull()
  })

  it('still delivers while a guest socket is connected', async () => {
    seed()
    rig = await start(30_000, () => false)
    const ws = await guest()
    const got = collect(ws)
    await rig.guests.publishChat({ chatId: 'c1', kind: 'delta', text: 'hey' })
    await sleep(30)
    expect(got).toHaveLength(1)
  })
})

describe('guest hub shutdown', () => {
  it('after drain a guest call answers the shutting-down error', async () => {
    seed()
    rig = await start()
    const ws = await guest()
    rig.guests.drain()
    expect(await call(ws, { id: 1, method: 'guest:ping', args: [] })).toEqual({
      id: 1,
      ok: false,
      error: 'Server is shutting down'
    })
  })

  it('closeAll(1001) closes with 1001, not the signed-out code', async () => {
    seed()
    rig = await start()
    const a = await guest('i1')
    const b = await guest('i2')
    const codes = Promise.all([closed(a), closed(b)])
    rig.guests.closeAll(1001)
    expect(await codes).toEqual([1001, 1001])
  })
})
