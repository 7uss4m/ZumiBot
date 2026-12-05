import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isArchived } from '@zumibot/shared/archive'
import type { RpcResponse } from '@zumibot/shared/rpc'
import type { ChatMeta } from '@zumibot/shared/types'
import type { TerminalAttach, TerminalInfo } from '@zumibot/shared/terminals'
import { startServer, type RunningServer } from '../src/app'
import { loadConfig } from '../src/config'
import type { PtyLike, PtySpawn } from '../src/core/terminals/terminalService'

// The whole server (startServer), so the wiring between the terminal service, the handlers and the chat store is the real one.
const SECRET = 'test-secret-'.padEnd(40, 'x')

class FakePty implements PtyLike {
  kills: Array<string | undefined> = []
  exitCb: (e: { exitCode: number }) => void = () => {}
  onData() {}
  onExit(cb: (e: { exitCode: number }) => void) {
    this.exitCb = cb
  }
  write() {}
  resize() {}
  kill(sig?: string) {
    this.kills.push(sig)
  }
}

let root: string
let started: RunningServer | null = null
let ptys: FakePty[]
let sockets: WebSocket[]

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cb-termapp-'))
  await mkdir(join(root, 'data'))
  await mkdir(join(root, 'agents'))
  await mkdir(join(root, 'repo'))
  await writeFile(join(root, 'agents', 'tester.md'), '---\nname: tester\ndescription: Test agent\n---\nTest agent.')
  // Already switched over: no first-start connector probe.
  await writeFile(join(root, 'data', 'connectors.json'), JSON.stringify({ v: 1, agents: {}, migration: 'kept' }))
  ptys = []
  sockets = []
})
afterEach(async () => {
  for (const s of sockets) s.terminate()
  await started?.close()
  started = null
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
})

async function boot(): Promise<number> {
  const env = {
    HOME: root,
    ZUMIBOT_MODE: 'local',
    ZUMIBOT_LOCAL_SECRET: SECRET,
    ZUMIBOT_DATA_DIR: join(root, 'data'),
    ZUMIBOT_AGENTS_DIR: join(root, 'agents'),
    ZUMIBOT_VAULT_KEY_FILE: join(root, 'zumibot-vault', 'vault.key'),
    ZUMIBOT_PORT: '0'
  }
  const spawn: PtySpawn = () => {
    const p = new FakePty()
    ptys.push(p)
    return p
  }
  const s = await startServer(loadConfig(env), { out: () => {}, ptySpawn: async () => spawn })
  started = s
  return s.port
}

function connect(port: number): Promise<{ call<T = unknown>(method: string, ...args: unknown[]): Promise<T> }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Cookie: `cb_local=${SECRET}`, Origin: `http://127.0.0.1:${port}` } })
  sockets.push(ws)
  const waiting = new Map<number, (r: RpcResponse) => void>()
  let id = 0
  ws.on('message', (d) => {
    const m = JSON.parse(String(d)) as RpcResponse | { event: string }
    if ('id' in m) waiting.get(m.id)?.(m)
  })
  return new Promise((resolve, reject) => {
    ws.once('error', reject)
    ws.once('open', () =>
      resolve({
        call: <T>(method: string, ...args: unknown[]) =>
          new Promise<T>((res, rej) => {
            const n = ++id
            waiting.set(n, (r) => (r.ok ? res(r.value as T) : rej(new Error(r.error))))
            ws.send(JSON.stringify({ id: n, method, args }))
          })
      })
    )
  })
}

describe('terminals through startServer', () => {
  it('lists after a reload and ends the shell on archive', async () => {
    const c = await connect(await boot())
    const chat = await c.call<ChatMeta>('chats:create', 'tester', join(root, 'repo'))
    const opened = await c.call<TerminalAttach>('terminal:open', chat.id, 80, 24)
    expect(ptys).toHaveLength(1)
    // A second connection (a reload) sees it: the handlers have the service.
    const c2 = await connect(started!.port)
    expect((await c2.call<TerminalInfo[]>('terminal:list', chat.id)).map((t) => t.id)).toEqual([opened.info.id])
    expect(await c2.call('terminal:counts')).toEqual({ [chat.id]: 1 })
    const meta = await c.call<ChatMeta>('chats:archive', chat.id, true)
    expect(isArchived(meta)).toBe(true)
    expect(ptys[0].kills).toContain('SIGHUP')
    expect(await c.call<TerminalInfo[]>('terminal:list', chat.id)).toEqual([])
  })

  it('ends the shell when the chat is deleted, through the real removal listener', async () => {
    const c = await connect(await boot())
    const chat = await c.call<ChatMeta>('chats:create', 'tester', join(root, 'repo'))
    await c.call('terminal:open', chat.id, 80, 24)
    expect(ptys[0].kills).toEqual([])
    await c.call('chats:remove', chat.id)
    expect(ptys[0].kills).toContain('SIGHUP')
    expect(await c.call<TerminalInfo[]>('terminal:list', chat.id)).toEqual([])
  })
})
