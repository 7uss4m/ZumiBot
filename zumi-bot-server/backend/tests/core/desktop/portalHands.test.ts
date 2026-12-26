import type { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPortalHands } from '../../../src/core/desktop/portalHands'

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  received: Record<string, unknown>[] = []
  stdin = new Writable({
    write: (chunk, _encoding, done) => {
      const message = JSON.parse(String(chunk))
      this.received.push(message)
      if ('token' in message) this.emitLine({ ready: true })
      this.emit('request', message)
      done()
    }
  })
  emitLine(message: object) {
    this.stdout.write(JSON.stringify(message) + '\n')
  }
  kill = vi.fn(() => {
    this.emit('exit')
    return true
  })
}

let dir: string
let file: string
let children: FakeChild[]
let spawnOptions: unknown[]
let portal: ReturnType<typeof createPortalHands>
let respond: (child: FakeChild, message: Record<string, unknown>) => void
const signal = () => new AbortController().signal
const click = (window: number) => ({ op: 'click' as const, x: 10, y: 20, window })

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'portal-hands-'))
  file = join(dir, 'portal.json')
  children = []
  spawnOptions = []
  respond = (child, message) => {
    if ('id' in message) child.emitLine({ id: message.id, ok: true, last: message.window ?? message.last })
  }
  portal = createPortalHands({
    file,
    idleMs: 100,
    spawn: ((...args: unknown[]) => {
      spawnOptions.push(args)
      const child = new FakeChild()
      children.push(child)
      child.on('request', (message) => respond(child, message))
      return child
    }) as unknown as typeof spawn
  })
})
afterEach(async () => {
  await portal?.close()
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true })
})

const agent = () => portal.forAgent('/fake/python', {})
const ops = (child = children[0]) => child.received.map((message) => message.op).filter(Boolean)

it('shares one concurrent open and keeps last windows per agent', async () => {
  const a = agent(),
    b = agent()
  expect(await Promise.all([a.prepare(signal()), b.prepare(signal())])).toEqual([{ ok: true }, { ok: true }])
  await a.request(click(7), signal())
  await b.request(click(8), signal())
  await a.request({ op: 'type', text: 'hello' }, signal())
  expect(ops()).toEqual(['open', 'click', 'click', 'type'])
  expect(children[0].received.at(-1)).toMatchObject({ last: 7 })
})

it('matches replies by id', async () => {
  const a = agent()
  await a.prepare(signal())
  const send = respond
  respond = (child, message) => {
    child.emitLine({ id: Number(message.id) + 1, ok: false, code: 'focus_lost' })
    send(child, message)
  }
  expect(await a.request(click(7), signal())).toEqual({ ok: true })
})

it('persists replacement tokens and sends the latest on restart', async () => {
  await writeFile(file, JSON.stringify({ token: 'old' }), { mode: 0o600 })
  const send = respond
  respond = (child, message) => {
    if (message.op === 'open') child.emitLine({ token: 'new' })
    send(child, message)
  }
  const a = agent()
  await a.prepare(signal())
  expect(children[0].received[0]).toEqual({ token: 'old' })
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ token: 'new' })
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  children[0].emit('exit')
  expect(await a.prepare(signal())).toEqual({ ok: true })
  expect(children[1].received[0]).toEqual({ token: 'new' })
  expect(spawnOptions).toEqual([
    ['/fake/python', expect.any(Array), { env: {}, stdio: ['pipe', 'pipe', 'ignore'] }],
    ['/fake/python', expect.any(Array), { env: {}, stdio: ['pipe', 'pipe', 'ignore'] }]
  ])
  expect((spawnOptions[0] as [string, string[]])[1]).toHaveLength(3)
  expect((spawnOptions[1] as [string, string[]])[1]).toHaveLength(3)
})

it.each(['broken', '{"token":3}', JSON.stringify({ token: 'x'.repeat(65536) })])('ignores unusable token files (%#)', async (contents) => {
  await writeFile(file, contents)
  expect(await agent().prepare(signal())).toEqual({ ok: true })
  expect(children[0].received[0]).toEqual({ token: null })
})

it('forgets the saved permission when the user ends the share, and counts it for every agent', async () => {
  await writeFile(file, JSON.stringify({ token: 'old' }), { mode: 0o600 })
  const a = agent()
  const b = agent()
  await a.prepare(signal())
  expect([a.sharesEnded(), b.sharesEnded()]).toEqual([0, 0])
  children[0].emitLine({ closed: true })
  await vi.waitFor(async () => expect(await a.request(click(7), signal())).toEqual({ ok: false, code: 'not_shared' }))
  expect(a.sharesEnded()).toBe(0)
  await a.prepare(signal())
  children[0].emitLine({ closed: true, ended: true })
  await vi.waitFor(() => expect([a.sharesEnded(), b.sharesEnded()]).toEqual([1, 1]))
  await vi.waitFor(() => expect(stat(file)).rejects.toThrow())
  children[0].emit('exit')
  await a.prepare(signal())
  expect(children[1].received[0]).toEqual({ token: null })
})

it('closes only after idle time without a pending request', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const a = agent()
  await a.prepare(signal())
  const send = respond
  respond = (child, message) => {
    if (message.op !== 'click') send(child, message)
  }
  const action = a.request(click(7), signal())
  await vi.advanceTimersByTimeAsync(200)
  expect(ops()).toEqual(['open', 'click'])
  children[0].emitLine({ id: children[0].received.at(-1)?.id, ok: true, last: 7 })
  await action
  await vi.advanceTimersByTimeAsync(100)
  expect(ops()).toEqual(['open', 'click', 'close'])
  await a.prepare(signal())
  expect(ops()).toEqual(['open', 'click', 'close', 'open'])
})

it('settles a request on exit and reopens without losing last on a share close', async () => {
  const a = agent()
  await a.prepare(signal())
  await a.request(click(7), signal())
  const send = respond
  respond = (child, message) => {
    if (message.op === 'key') child.emit('exit')
    else send(child, message)
  }
  expect(await a.request({ op: 'key', keys: ['a'] }, signal())).toEqual({ ok: false, code: 'desktop_error' })
  await a.prepare(signal())
  children[1].emitLine({ closed: true })
  await a.prepare(signal())
  await a.request({ op: 'type', text: 'hello' }, signal())
  expect(ops(children[1])).toEqual(['open', 'open', 'type'])
  expect(children[1].received.at(-1)).toMatchObject({ last: 7 })
})

it('aborts a sole permission waiter or active input by stopping the helper', async () => {
  const a = agent()
  const send = respond
  let notify!: () => void
  let received = new Promise<void>((resolve) => {
    notify = resolve
  })
  respond = (_child, message) => {
    if (message.op) notify()
  }
  const waiting = new AbortController()
  const preparing = a.prepare(waiting.signal)
  await received
  waiting.abort()
  expect(await preparing).toEqual({ ok: false, code: 'cancelled' })
  expect(children[0].kill).toHaveBeenCalledWith('SIGTERM')

  respond = send
  await a.prepare(signal())
  received = new Promise<void>((resolve) => {
    notify = resolve
  })
  respond = () => notify()
  const stop = new AbortController()
  const action = a.request(click(7), stop.signal)
  await received
  stop.abort()
  expect(await action).toEqual({ ok: false, code: 'cancelled' })
  expect(children[1].kill).toHaveBeenCalledWith('SIGTERM')
})

it('keeps the open alive when one of two waiters aborts', async () => {
  let opened!: (message: Record<string, unknown>) => void
  const received = new Promise<Record<string, unknown>>((resolve) => {
    opened = resolve
  })
  respond = (_child, message) => {
    if (message.op === 'open') opened(message)
  }
  const stop = new AbortController()
  const a = agent().prepare(stop.signal)
  const b = agent().prepare(signal())
  const message = await received
  stop.abort()
  expect(await a).toEqual({ ok: false, code: 'cancelled' })
  expect(children[0].kill).not.toHaveBeenCalled()
  children[0].emitLine({ id: message.id, ok: true })
  expect(await b).toEqual({ ok: true })
})
