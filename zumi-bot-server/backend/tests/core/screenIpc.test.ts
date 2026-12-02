import { afterEach, expect, it } from 'vitest'
import { connect } from 'node:net'
import { once } from 'node:events'
import { stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { serveScreenIpc, ScreenIpcClient } from '../../src/core/screen/screenIpc'
import type { ScreenOutcome, ScreenOwner } from '../../src/core/screen/screenRequests'

const runtime = { node: '/usr/bin/node', screenBridgeEntry: '/opt/cb/screenBridge.mjs', electronNode: true }
const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close()
})

interface Seen {
  owner: ScreenOwner
  reason: string
  signal: AbortSignal
}
/** A service that answers at once with `outcome`, or waits until its signal aborts (wait). */
function fakeService(opts: { outcome?: ScreenOutcome; wait?: boolean; fail?: Error } = {}) {
  const seen: Seen[] = []
  const service = {
    look: async (owner: ScreenOwner, reason: string, signal: AbortSignal): Promise<ScreenOutcome> => {
      seen.push({ owner, reason, signal })
      if (opts.fail) throw opts.fail
      if (!opts.wait) return opts.outcome ?? { ok: false, status: 'denied' }
      return await new Promise<ScreenOutcome>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Stopped')), { once: true })
      })
    }
  }
  return { service, seen }
}
async function fixture(service: ReturnType<typeof fakeService>['service']) {
  const ipc = await serveScreenIpc({ service, waitMs: 600000, runtime })
  cleanups.push(() => ipc.close())
  return ipc
}
const owner = (): ScreenOwner => ({ chatId: 'c1', turnId: 't1', agent: () => 'ann' })
async function client(ipc: Awaited<ReturnType<typeof fixture>>, token: string) {
  const c = await ScreenIpcClient.connect(ipc.socketPath, token)
  cleanups.push(() => c.close())
  return c
}
const never = () => new AbortController().signal

it('uses a private socket and binds the owner from the token', async () => {
  const f = fakeService()
  const ipc = await fixture(f.service)
  if (process.platform !== 'win32') expect((await stat(ipc.socketPath)).mode & 0o777).toBe(0o600)
  if (process.platform !== 'win32') expect((await stat(dirname(ipc.socketPath))).mode & 0o777).toBe(0o700)
  const turn = ipc.createScreenTurn(owner())
  const c = await client(ipc, turn.env.ZUMIBOT_SCREEN_CAPABILITY!)
  expect(await c.look('the dialog', never())).toEqual({ ok: false, status: 'denied' })
  expect(f.seen[0].owner).toMatchObject({ chatId: 'c1', turnId: 't1' })
  expect(f.seen[0].owner.agent()).toBe('ann')
  expect(f.seen[0].reason).toBe('the dialog')
  turn.dispose()
})

it('carries a 4 MiB frame back byte-identical', async () => {
  const data = Buffer.alloc(4 * 1024 * 1024)
  for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) & 0xff
  const f = fakeService({ outcome: { ok: true, mime: 'image/jpeg', data, width: 1920, height: 1080 } })
  const ipc = await fixture(f.service)
  const turn = ipc.createScreenTurn(owner())
  const c = await client(ipc, turn.env.ZUMIBOT_SCREEN_CAPABILITY!)
  const outcome = await c.look('x', never())
  expect(outcome.ok).toBe(true)
  if (!outcome.ok) return
  expect(outcome).toMatchObject({ mime: 'image/jpeg', width: 1920, height: 1080 })
  expect(outcome.data.equals(data)).toBe(true)
  turn.dispose()
})

it('carries source and surface across the socket', async () => {
  const data = Buffer.from([1, 2, 3])
  const f = fakeService({ outcome: { ok: true, mime: 'image/png', data, width: 4, height: 3, source: 'RedApp', surface: 'window' } })
  const ipc = await fixture(f.service)
  const turn = ipc.createScreenTurn(owner())
  const c = await client(ipc, turn.env.ZUMIBOT_SCREEN_CAPABILITY!)
  expect(await c.look('x', never())).toEqual({
    ok: true,
    mime: 'image/png',
    data,
    width: 4,
    height: 3,
    source: 'RedApp',
    surface: 'window'
  })
  turn.dispose()
})

it('a frame with no meta crosses with none', async () => {
  const f = fakeService({ outcome: { ok: true, mime: 'image/png', data: Buffer.from([1]), width: 4, height: 3 } })
  const ipc = await fixture(f.service)
  const turn = ipc.createScreenTurn(owner())
  const c = await client(ipc, turn.env.ZUMIBOT_SCREEN_CAPABILITY!)
  const outcome = await c.look('x', never())
  expect(outcome).not.toHaveProperty('source')
  expect(outcome).not.toHaveProperty('surface')
  turn.dispose()
})

it('the client refuses a wire with a badly typed source or surface, and cleans the name again', async () => {
  const ipc = await fixture(fakeService().service)
  const turn = ipc.createScreenTurn(owner())
  const wires: unknown[] = []
  const c = await client(ipc, turn.env.ZUMIBOT_SCREEN_CAPABILITY!)
  // The server side is trusted to build the wire; readOutcome is exercised through a service returning odd values.
  ;(void c, wires)
  turn.dispose()
  for (const [outcome, ok] of [
    [{ source: 5 }, false],
    [{ surface: 'desktop' }, false],
    [{ source: '  a\u202eb  ', surface: 'window' }, true]
  ] as const) {
    const f = fakeService({
      outcome: { ok: true, mime: 'image/png', data: Buffer.from([1]), width: 1, height: 1, ...outcome } as unknown as ScreenOutcome
    })
    const i = await fixture(f.service)
    const t = i.createScreenTurn(owner())
    const cc = await client(i, t.env.ZUMIBOT_SCREEN_CAPABILITY!)
    if (ok) expect(await cc.look('x', never())).toMatchObject({ ok: true, source: 'ab', surface: 'window' })
    else await expect(cc.look('x', never())).rejects.toThrow('Screen sharing unavailable')
    t.dispose()
  }
})

it('refuses a wrong token', async () => {
  const ipc = await fixture(fakeService().service)
  await expect(ScreenIpcClient.connect(ipc.socketPath, 'unknown')).rejects.toThrow('Screen sharing unavailable')
})

it('a foreign key in a request cuts the socket and never reaches the service', async () => {
  const f = fakeService()
  const ipc = await fixture(f.service)
  const turn = ipc.createScreenTurn(owner())
  const raw = connect(ipc.socketPath)
  cleanups.push(() => {
    raw.destroy()
  })
  const lines: string[] = []
  raw.on('data', (b) => lines.push(...String(b).split('\n').filter(Boolean)))
  raw.write(JSON.stringify({ type: 'auth', token: turn.env.ZUMIBOT_SCREEN_CAPABILITY }) + '\n')
  await expect.poll(() => lines.length).toBe(1)
  const closed = once(raw, 'close')
  raw.write(JSON.stringify({ type: 'run', id: 1, chatId: 'other', command: { type: 'look', reason: 'hi' } }) + '\n')
  await closed
  expect(f.seen).toHaveLength(0)
  turn.dispose()
})

it('the client refuses a bad reason before sending, and the server answers a raw one unavailable', async () => {
  const f = fakeService()
  const ipc = await fixture(f.service)
  const turn = ipc.createScreenTurn(owner())
  const c = await client(ipc, turn.env.ZUMIBOT_SCREEN_CAPABILITY!)
  await expect(c.look(' ', never())).rejects.toThrow('Screen sharing unavailable')
  const raw = connect(ipc.socketPath)
  cleanups.push(() => {
    raw.destroy()
  })
  const lines: string[] = []
  raw.on('data', (b) => lines.push(...String(b).split('\n').filter(Boolean)))
  raw.write(JSON.stringify({ type: 'auth', token: turn.env.ZUMIBOT_SCREEN_CAPABILITY }) + '\n')
  await expect.poll(() => lines.length).toBe(1)
  raw.write(JSON.stringify({ type: 'run', id: 1, command: { type: 'look', reason: 'x'.repeat(201) } }) + '\n')
  await expect.poll(() => lines.length).toBe(2)
  expect(JSON.parse(lines[1]!)).toEqual({ type: 'result', id: 1, result: { ok: false, status: 'unavailable' } })
  expect(f.seen).toHaveLength(0)
  turn.dispose()
})

it('a service failure reaches the caller as unavailable, never its text', async () => {
  const ipc = await fixture(fakeService({ fail: new Error('ENOENT /secret/path') }).service)
  const turn = ipc.createScreenTurn(owner())
  const c = await client(ipc, turn.env.ZUMIBOT_SCREEN_CAPABILITY!)
  expect(await c.look('x', never())).toEqual({ ok: false, status: 'unavailable' })
  turn.dispose()
})

it('aborting the client signal sends a cancel and aborts the service signal', async () => {
  const f = fakeService({ wait: true })
  const ipc = await fixture(f.service)
  const turn = ipc.createScreenTurn(owner())
  const c = await client(ipc, turn.env.ZUMIBOT_SCREEN_CAPABILITY!)
  const ctl = new AbortController()
  const look = c.look('x', ctl.signal)
  await expect.poll(() => f.seen.length).toBe(1)
  expect(f.seen[0].signal.aborted).toBe(false)
  ctl.abort()
  await expect(look).rejects.toThrow('Screen sharing unavailable')
  await expect.poll(() => f.seen[0].signal.aborted).toBe(true)
  turn.dispose()
})

it('closing the client socket aborts the service signal', async () => {
  const f = fakeService({ wait: true })
  const ipc = await fixture(f.service)
  const turn = ipc.createScreenTurn(owner())
  const c = await ScreenIpcClient.connect(ipc.socketPath, turn.env.ZUMIBOT_SCREEN_CAPABILITY!)
  const look = c.look('x', never()).catch(() => {})
  await expect.poll(() => f.seen.length).toBe(1)
  c.close()
  await look
  await expect.poll(() => f.seen[0].signal.aborted).toBe(true)
  turn.dispose()
})

it('dispose aborts an in-flight look and rejects new calls and connections', async () => {
  const f = fakeService({ wait: true })
  const ipc = await fixture(f.service)
  const turn = ipc.createScreenTurn(owner())
  const token = turn.env.ZUMIBOT_SCREEN_CAPABILITY!
  const c = await client(ipc, token)
  const look = c.look('x', never()).catch((e: Error) => e)
  await expect.poll(() => f.seen.length).toBe(1)
  turn.dispose()
  expect(f.seen[0].signal.aborted).toBe(true)
  expect(((await look) as Error).message).toBe('Screen sharing unavailable')
  await expect(c.look('x', never())).rejects.toThrow('Screen sharing unavailable')
  await expect(ScreenIpcClient.connect(ipc.socketPath, token)).rejects.toThrow('Screen sharing unavailable')
})

it('puts the capability in env only, with a timeout past the wait and no MCP auto-background', async () => {
  const ipc = await fixture(fakeService().service)
  const turn = ipc.createScreenTurn(owner())
  expect(turn.mcp.timeoutMs).toBe(660000)
  expect(turn.args[0]).toBe('--mcp-config')
  expect(turn.args).toHaveLength(2)
  expect(JSON.parse(turn.args[1]).mcpServers.zumibot_screen).toEqual({
    type: 'stdio',
    command: '/usr/bin/node',
    args: ['/opt/cb/screenBridge.mjs'],
    timeout: 660000,
    env: {
      ZUMIBOT_SCREEN_CAPABILITY: '${ZUMIBOT_SCREEN_CAPABILITY}',
      ZUMIBOT_SCREEN_IPC: '${ZUMIBOT_SCREEN_IPC}',
      ELECTRON_RUN_AS_NODE: '1'
    }
  })
  expect(turn.args.join(' ')).not.toContain(turn.env.ZUMIBOT_SCREEN_CAPABILITY!)
  expect(turn.env).toMatchObject({ ZUMIBOT_SCREEN_IPC: ipc.socketPath, CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' })
  expect(turn.env.ZUMIBOT_SCREEN_CAPABILITY).toMatch(/^[0-9a-f]{64}$/)
  expect(ipc.createScreenTurn(owner()).env.ZUMIBOT_SCREEN_CAPABILITY).not.toBe(turn.env.ZUMIBOT_SCREEN_CAPABILITY)
})
