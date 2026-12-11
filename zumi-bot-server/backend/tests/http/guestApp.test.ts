import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Invite } from '@zumibot/shared/invite'
import type { RpcEvent, RpcResponse } from '@zumibot/shared/rpc'
import type { ChatMeta } from '@zumibot/shared/types'
import { startServer } from '../../src/app'
import { loadConfig } from '../../src/config'
import { writeFakeBin } from '../support/fakeBin'

// The whole app, not fakes: an invite stored for a chat, a guest socket on /guest/ws, and the owner deleting the chat.

const SECRET = 'test-secret-'.padEnd(40, 'x')
const fake = fileURLToPath(new URL('../fixtures/fake-claude.mjs', import.meta.url))
// 43 base64url characters, the shape of a real invite token.
const TOKEN_A = 'A'.repeat(43)
const TOKEN_B = 'B'.repeat(43)

let root: string
let dataDir: string
let agentsDir: string
let started: { close(): Promise<void>; port: number } | null = null

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cb-guestapp-'))
  dataDir = join(root, 'data')
  agentsDir = join(root, 'agents')
  await mkdir(dataDir)
  await mkdir(agentsDir)
  await writeFile(join(agentsDir, 'tester.md'), '---\nname: tester\ndescription: Test agent\n---\nTest agent.')
  const claude = writeFakeBin(root, 'claude', fake)
  await writeFile(join(dataDir, 'settings.json'), JSON.stringify({ claudePath: claude }))
  await writeFile(join(dataDir, 'connectors.json'), JSON.stringify({ v: 1, agents: {}, migration: 'kept' }))
})

afterEach(async () => {
  await started?.close()
  started = null
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
})

const boot = async () => {
  const s = await startServer(
    loadConfig({
      HOME: root,
      ZUMIBOT_MODE: 'local',
      ZUMIBOT_LOCAL_SECRET: SECRET,
      ZUMIBOT_DATA_DIR: dataDir,
      ZUMIBOT_AGENTS_DIR: agentsDir,
      ZUMIBOT_PORT: '0'
    }),
    { out: () => undefined }
  )
  started = s
  return s
}

async function open(port: number, path: string, cookie: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { Cookie: cookie, Origin: `http://127.0.0.1:${port}` } })
  const events: RpcEvent[] = []
  const waiting = new Map<number, (r: RpcResponse) => void>()
  let id = 0
  const closed = new Promise<number>((res) => ws.once('close', (code) => res(code)))
  ws.on('message', (d) => {
    const m = JSON.parse(String(d)) as RpcResponse | RpcEvent
    if ('event' in m) events.push(m)
    else waiting.get(m.id)?.(m)
  })
  await new Promise((r, j) => {
    ws.once('open', r)
    ws.once('error', j)
  })
  const call = <T = unknown>(method: string, ...args: unknown[]) =>
    new Promise<T>((res, rej) => {
      const n = ++id
      waiting.set(n, (r) => (r.ok ? res(r.value as T) : rej(new Error(r.error))))
      ws.send(JSON.stringify({ id: n, method, args }))
    })
  return { ws, call, events, closed }
}

const owner = (port: number) => open(port, '/ws', `cb_local=${SECRET}`)
const guest = (port: number, token: string) => open(port, '/guest/ws', `cb_guest=${token}`)

const until = async (cond: () => boolean, ms = 8000): Promise<void> => {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 20))
  }
}

const invite = (id: string, token: string, chatId: string): Invite => ({
  id,
  tokenHash: createHash('sha256').update(token).digest('hex'),
  scope: { kind: 'chat', chatId },
  guestName: 'Sam',
  createdAt: Date.now(),
  expiresAt: Date.now() + 60 * 60_000,
  spendCapUsd: null,
  spentUsd: 0,
  allowPlans: false
})

describe('scoped invites in the running app', () => {
  it('deleting a chat closes its invite guest socket, ends the invite and tells the owner; other guests stay', async () => {
    // First run only makes the two chats: their ids are not known before.
    let first = await boot()
    let o = await owner(first.port)
    const a = (await o.call('chats:create', 'tester', root)) as ChatMeta
    const b = (await o.call('chats:create', 'tester', root)) as ChatMeta
    o.ws.close()
    await first.close()
    started = null
    first = null as never
    await writeFile(
      join(dataDir, 'invites.json'),
      JSON.stringify({ v: 1, items: [invite('inv-a', TOKEN_A, a.id), invite('inv-b', TOKEN_B, b.id)] })
    )

    const s = await boot()
    o = await owner(s.port)
    const ga = await guest(s.port, TOKEN_A)
    const gb = await guest(s.port, TOKEN_B)
    // Both sockets work, and each sees only its own chat.
    expect(((await ga.call('guest:chats')) as { id: string }[]).map((c) => c.id)).toEqual([a.id])
    expect(((await gb.call('guest:chats')) as { id: string }[]).map((c) => c.id)).toEqual([b.id])
    // The owner's list shows both, without a token hash.
    const listed = (await o.call('invites:list')) as Record<string, unknown>[]
    expect(listed).toHaveLength(2)
    for (const v of listed) expect(v).not.toHaveProperty('tokenHash')
    // A guest socket reaches no owner method.
    await expect(ga.call('invites:list')).rejects.toThrow()

    await o.call('chats:remove', a.id)

    expect(await ga.closed).toBeGreaterThan(0)
    await until(() => o.events.some((e) => e.event === 'invites:changed'))
    expect(((await o.call('invites:list')) as { id: string }[]).map((v) => v.id)).toEqual(['inv-b'])
    expect(gb.ws.readyState).toBe(WebSocket.OPEN)
    expect(((await gb.call('guest:chats')) as { id: string }[]).map((c) => c.id)).toEqual([b.id])
    gb.ws.close()
    o.ws.close()
  })

  it('a guest socket with no live invite is refused, and invites:create says VPS mode is needed in Local mode', async () => {
    const s = await boot()
    const o = await owner(s.port)
    await expect(
      o.call('invites:create', {
        scope: { kind: 'agent', agent: 'tester' },
        guestName: 'Sam',
        ttl: '1d',
        spendCapUsd: null,
        allowPlans: false
      })
    ).rejects.toThrow('Invites need a server reachable from the internet (VPS mode)')
    const g = await guest(s.port, TOKEN_A)
    expect(await g.closed).toBeGreaterThan(0)
    o.ws.close()
  })
})
