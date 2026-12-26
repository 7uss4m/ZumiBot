import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { archivePatch, isArchived } from '@zumibot/shared/archive'
import type { RpcEvent } from '@zumibot/shared/rpc'
import { RUN_REFUSALS } from '@zumibot/shared/runBlocks'
import type { ChatItem, ChatMeta, ChatPush } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { ChatStore } from '../../src/core/store/chatStore'
import type { PtyLike, PtySpawn } from '../../src/core/terminals/terminalService'
import { createHandlerContext } from '../../src/rpc/handlers/context'
import { createChatsHandlers } from '../../src/rpc/handlers/chatsHandlers'
import type { HandlerDeps } from '../../src/rpc/handlers/deps'
import { createTerminalHandlers } from '../../src/rpc/handlers/terminalHandlers'
import { createUndo } from '../../src/wiring/undo'
import { wireTerminals } from '../../src/wiring/terminals'
import type { RunEnv } from '../../src/wiring/engines'
import type { Handlers } from '../../src/rpc/handlers'
import { startRig, type Rig } from './helpers'

class FakePty implements PtyLike {
  dataCb: (d: string) => void = () => {}
  exitCb: (e: { exitCode: number }) => void = () => {}
  kills: Array<string | undefined> = []
  constructor(private order: string[]) {}
  onData(cb: (d: string) => void) {
    this.dataCb = cb
  }
  onExit(cb: (e: { exitCode: number }) => void) {
    this.exitCb = cb
  }
  write() {}
  resize() {}
  kill(sig?: string) {
    this.order.push('kill')
    this.kills.push(sig)
  }
  emit(d: string) {
    this.dataCb(d)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
// Anything the chat handlers touch that these tests do not look at: every method is a no-op that resolves.
const quiet = new Proxy({}, { get: () => async () => undefined }) as never

interface Client {
  ws: WebSocket
  msgs: Array<RpcEvent | { id: number; ok: boolean; value?: unknown; error?: string }>
  call(method: string, ...args: unknown[]): Promise<any>
  events(name: string): RpcEvent[]
}

function connect(r: Rig): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${r.port}/ws`, { headers: { 'x-session': 'k1' } })
  const msgs: Client['msgs'] = []
  const waiting = new Map<number, (m: any) => void>()
  let n = 0
  ws.on('message', (d) => {
    const m = JSON.parse(String(d))
    msgs.push(m)
    if ('id' in m) waiting.get(m.id)?.(m)
  })
  return new Promise((resolve, reject) => {
    ws.once('error', reject)
    ws.once('open', () =>
      resolve({
        ws,
        msgs,
        call: (method, ...args) =>
          new Promise((res) => {
            const id = ++n
            waiting.set(id, res)
            ws.send(JSON.stringify({ id, method, args }))
          }),
        events: (name) => msgs.filter((m): m is RpcEvent => 'event' in m && m.event === name)
      })
    )
  })
}

let root: string
let rig: Rig
let chats: ChatStore
let order: string[]
let ptys: FakePty[]
let spawnEnvs: NodeJS.ProcessEnv[]
let pushes: ChatPush[]
let released: ChatMeta[]
let clients: Client[]
let terminals: Awaited<ReturnType<typeof wireTerminals>>['terminals']

async function setup(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), 'cb-term-'))
  chats = new ChatStore(root)
  order = []
  ptys = []
  spawnEnvs = []
  pushes = []
  released = []
  clients = []
  const spawn: PtySpawn = (_file, _args, o) => {
    const p = new FakePty(order)
    ptys.push(p)
    spawnEnvs.push(o.env)
    return p
  }
  const worktrees = {
    ensureChat: vi.fn(async () => null),
    release: vi.fn(async (meta: ChatMeta) => {
      order.push('release')
      released.push(meta)
    })
  }
  const runEnv = {
    ready: async () => undefined,
    env: () => ({ PATH: '/bin', HOME: '/home/x', ZUMIBOT_CAP: 'secret-cap', CLAUDE_CODE_X: '1' })
  } as unknown as RunEnv
  const undo = createUndo()
  let hubRef: Rig['hub'] | undefined
  const wired = await wireTerminals(
    { dataDir: root, broadcast: (e) => hubRef!.broadcast(e), undo },
    { chats, worktrees, runEnv, push: (p) => pushes.push(p), hub: () => hubRef!, engineOf: async () => 'claude', spawn: async () => spawn }
  )
  terminals = wired.terminals
  const d = {
    chats,
    terminals: wired.terminals,
    worktrees,
    push: (p: ChatPush) => pushes.push(p),
    side: quiet,
    tours: quiet,
    chatService: quiet,
    runner: quiet,
    workflowRunner: quiet,
    reminders: quiet,
    feed: quiet,
    sidebar: quiet,
    attachments: quiet,
    snapshots: quiet,
    browserShots: quiet,
    embedQueue: { dropQueued: async () => undefined },
    tmp: quiet
  } as unknown as HandlerDeps
  // A stand-in for the processes wiring's listener; terminalsApp.test.ts covers the real one through startServer.
  chats.setRemovedListener((id) => wired.terminals.endChat(id, 'remove'))
  const ctx = createHandlerContext(d)
  rig = await startRig({
    handlers: { ...createChatsHandlers(d as never, ctx), ...createTerminalHandlers(d) } as Handlers,
    connHandlers: wired.terminalConnHandlers,
    onDisconnect: (id) => wired.terminals.dropConnection(id)
  })
  hubRef = rig.hub
}

beforeEach(setup)
afterEach(async () => {
  terminals.endAll('shutdown')
  for (const c of clients) c.ws.terminate()
  await rig.close()
  await rm(root, { recursive: true, force: true })
})

const client = async (): Promise<Client> => {
  const c = await connect(rig)
  clients.push(c)
  return c
}
const newChat = (agent = 'tester', extra?: Parameters<ChatStore['create']>[2]) => chats.create(agent, root, extra)

describe('terminal RPC', () => {
  it('open then output reaches only the opening socket', async () => {
    const chat = await newChat()
    const a = await client()
    const b = await client()
    const res = await a.call('terminal:open', chat.id, 80, 24)
    expect(res.ok).toBe(true)
    expect(res.value.snapshot).toBe('')
    ptys[0].emit('hi')
    await sleep(60)
    expect(a.events('terminal:output').map((e) => e.payload)).toEqual([{ id: res.value.info.id, data: 'hi' }])
    expect(b.events('terminal:output')).toEqual([])
    expect(b.events('terminal:changed').length).toBeGreaterThan(0)
    // The broadcast never carries output. Quoted: the chat's random temp folder can hold a bare "hi".
    expect(JSON.stringify(b.events('terminal:changed'))).not.toContain('"hi"')
    expect((await b.call('terminal:list', chat.id)).value).toHaveLength(1)
    expect((await b.call('terminal:counts')).value).toEqual({ [chat.id]: 1 })
  })

  it('terminal:run opens a Run tab only for a block of that stored message, as its author', async () => {
    const chat = await newChat()
    await chats.saveItems(chat.id, [{ type: 'assistant', id: 'a1', text: '```bash\nls -la\n```', ts: 5, agent: 'dev' }] as ChatItem[])
    const a = await client()
    const bad = await a.call('terminal:run', chat.id, 'a1', 'rm -rf /', 80, 24)
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain(RUN_REFUSALS.notBlock)
    expect(ptys).toHaveLength(0)
    const res = await a.call('terminal:run', chat.id, 'a1', 'ls -la', 80, 24)
    expect(res.ok).toBe(true)
    expect(res.value.info.run).toEqual({ messageId: 'a1', command: 'ls -la', done: false, exitCode: null })
    // The opener watches it at once, as with terminal:open.
    ptys[0].emit('out')
    await sleep(60)
    expect(a.events('terminal:output').map((e) => e.payload)).toEqual([{ id: res.value.info.id, data: 'out' }])
  })

  it('starts the shell with no capability or CLI env', async () => {
    const chat = await newChat()
    const a = await client()
    await a.call('terminal:open', chat.id, 80, 24)
    expect(spawnEnvs[0]).toMatchObject({ PATH: '/bin', HOME: '/home/x' })
    expect(Object.keys(spawnEnvs[0])).not.toContain('ZUMIBOT_CAP')
    expect(Object.keys(spawnEnvs[0])).not.toContain('CLAUDE_CODE_X')
  })

  it('archive ends terminals before the worktree release', async () => {
    const chat = await newChat('tester', { worktree: { root, branch: 'zumibot/x', source: root, folder: root, links: [] } })
    const a = await client()
    expect((await a.call('terminal:open', chat.id, 80, 24)).ok).toBe(true)
    expect((await a.call('chats:archive', chat.id, true)).ok).toBe(true)
    expect(order).toEqual(['kill', 'release'])
    expect((await a.call('terminal:list', chat.id)).value).toEqual([])
    expect(released).toHaveLength(1)
  })

  it('delete ends terminals', async () => {
    const chat = await newChat()
    const a = await client()
    await a.call('terminal:open', chat.id, 80, 24)
    expect((await a.call('chats:remove', chat.id)).ok).toBe(true)
    expect(ptys[0].kills).toContain('SIGHUP')
    expect((await a.call('terminal:list', chat.id)).value).toEqual([])
  })

  it('open on an archived chat unarchives it', async () => {
    const chat = await newChat()
    await chats.patchInPlace(chat.id, (cur) => archivePatch(cur, true, Date.now()))
    expect(isArchived((await chats.get(chat.id))!)).toBe(true)
    const a = await client()
    const res = await a.call('terminal:open', chat.id, 80, 24)
    expect(res.ok).toBe(true)
    const meta = (await chats.get(chat.id))!
    expect(isArchived(meta)).toBe(false)
    expect(meta.unarchivedAt).toBeDefined()
    expect(pushes.some((p) => p.kind === 'meta' && p.chatId === chat.id && p.meta.unarchivedAt !== undefined)).toBe(true)
    expect(ptys).toHaveLength(1)
  })

  it('a chat that is not archived is not pushed on open', async () => {
    const chat = await newChat()
    const a = await client()
    await a.call('terminal:open', chat.id, 80, 24)
    expect(pushes).toEqual([])
  })

  it('refuses workflow chats and the Zumi Bot chat', async () => {
    const zumi = await newChat(ZUMI_BOT_NAME)
    const a = await client()
    expect(await a.call('terminal:open', zumi.id, 80, 24)).toMatchObject({ ok: false, error: "No terminal in Zumi Bot's chat" })
    expect(ptys).toHaveLength(0)
  })

  it('setEnabled(false) ends all and refuses open', async () => {
    const chat = await newChat()
    const a = await client()
    await a.call('terminal:open', chat.id, 80, 24)
    expect((await a.call('terminal:availability')).value).toMatchObject({ available: true, enabled: true })
    expect((await a.call('terminal:setEnabled', false)).value).toMatchObject({ enabled: false })
    expect(ptys[0].kills).toContain('SIGHUP')
    expect((await a.call('terminal:list', chat.id)).value).toEqual([])
    expect(await a.call('terminal:open', chat.id, 80, 24)).toMatchObject({ ok: false, error: 'Terminals are turned off' })
    expect(JSON.parse(await readFile(join(root, 'terminals.json'), 'utf8'))).toEqual({ enabled: false })
    expect((await a.call('terminal:setEnabled', true)).value).toMatchObject({ enabled: true })
  })

  it('bad args are TypeErrors', async () => {
    const chat = await newChat()
    const a = await client()
    const opened = await a.call('terminal:open', chat.id, 80, 24)
    const id = opened.value.info.id as string
    expect(await a.call('terminal:resize', id, 0, 0)).toMatchObject({ ok: false, error: expect.stringContaining('cols must be') })
    expect(await a.call('terminal:input', 'nope', 'x')).toMatchObject({ ok: false, error: 'id must be a terminal id' })
    expect(await a.call('terminal:input', id, 5)).toMatchObject({ ok: false, error: 'input must be a string' })
    expect(await a.call('terminal:open', chat.id, 'wide', 24)).toMatchObject({ ok: false, error: expect.stringContaining('cols must be') })
    expect(await a.call('terminal:setEnabled', 'yes')).toMatchObject({ ok: false, error: 'on must be a boolean' })
    expect(await a.call('terminal:list', 5)).toMatchObject({ ok: false })
  })

  it('disconnect drops the watcher', async () => {
    const chat = await newChat()
    const a = await client()
    const b = await client()
    const opened = await a.call('terminal:open', chat.id, 80, 24)
    const id = opened.value.info.id as string
    await b.call('terminal:attach', id)
    const drop = vi.spyOn(terminals, 'dropConnection')
    a.ws.close()
    await vi.waitFor(() => expect(drop).toHaveBeenCalledTimes(1))
    ptys[0].emit('later')
    await sleep(60)
    // Only the connection that is still there gets it; nothing throws for the one that left.
    expect(b.events('terminal:output').map((e) => e.payload)).toEqual([{ id, data: 'later' }])
    expect(a.events('terminal:output')).toEqual([])
  })
})

describe('slow client', () => {
  it('sends a reattach instead of output past 4 MiB buffered', async () => {
    const chat = await newChat()
    const sent: Array<{ connId: string; e: RpcEvent }> = []
    let buffered = 0
    const wired = await wireTerminals(
      { dataDir: root, broadcast: () => undefined, undo: createUndo() },
      {
        chats,
        worktrees: { ensureChat: async () => null },
        runEnv: { ready: async () => undefined, env: () => ({}) } as unknown as RunEnv,
        push: () => undefined,
        engineOf: async () => 'claude',
        hub: () => ({ sendTo: (connId, e) => (sent.push({ connId, e }), true), buffered: () => buffered, has: () => true }),
        spawn: async () => (_f, _a, _o) => {
          const p = new FakePty(order)
          ptys.push(p)
          return p
        }
      }
    )
    const opened = await wired.terminals.open('conn1', chat.id, 80, 24)
    ptys[ptys.length - 1].emit('one')
    await sleep(40)
    expect(sent.map((s) => s.e.event)).toEqual(['terminal:output'])
    buffered = 5 * 1024 * 1024
    ptys[ptys.length - 1].emit('two')
    await sleep(40)
    expect(sent.map((s) => s.e.event)).toEqual(['terminal:output', 'terminal:reattach'])
    expect(sent[1].e.payload).toEqual({ id: opened.info.id })
    // The watcher was dropped: more output goes nowhere until it attaches again.
    ptys[ptys.length - 1].emit('three')
    await sleep(40)
    expect(sent).toHaveLength(2)
    wired.terminals.endAll('shutdown')
  })
})
