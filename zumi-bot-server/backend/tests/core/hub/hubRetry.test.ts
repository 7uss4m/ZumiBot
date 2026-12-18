import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HUB_MODULE_KEYS, HUB_MODULES_DEFAULT, HUB_V, type HubState } from '@zumibot/shared/hub'
import { HubClient } from '../../../src/core/hub/hubClient'

// The automatic retries of a hub call: three, only where nothing can be done twice.

const ID = 'a'.repeat(16)
let server: http.Server
let port: number
let seen: string[]
let answer: (req: http.IncomingMessage, res: http.ServerResponse) => void
let states: HubState[]
const sockets = new Set<Socket>()

const ok = (q: http.IncomingMessage, res: http.ServerResponse): void => {
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(q.method === 'GET' ? { v: HUB_V, modules: HUB_MODULE_KEYS, you: 'laptop' } : { result: 'fine' }))
}
const cut = (req: http.IncomingMessage): void => void req.socket.destroy()

/** `lookups`: how many name lookups fail first, as while a Wi-Fi reconnects (the call never leaves). */
const client = (o: { lookups?: number; tries?: number[] } = {}): { c: HubClient; looked: () => number } => {
  let n = 0
  const c = new HubClient({
    store: {
      hub: () => ({ peerId: ID, modules: { ...HUB_MODULES_DEFAULT } }),
      outbound: async () => [{ id: ID, label: 'office', url: `http://localhost:${port}` }] as never,
      tokenOf: async () => 't'.repeat(43),
      updateOutbound: async () => true
    },
    lookup: async () => {
      if (++n <= (o.lookups ?? 0)) throw new Error('EAI_AGAIN')
      return [{ address: '127.0.0.1', family: 4 }]
    },
    onState: (s) => states.push(s),
    retryMs: o.tries ?? [1, 1, 1]
  })
  return { c, looked: () => n }
}

beforeEach(async () => {
  process.env['ZUMIBOT_TEST_PEER_HTTP'] = '1'
  seen = []
  states = []
  answer = ok
  server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url!.split('?')[0]}`)
    answer(req, res)
  })
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('close', () => sockets.delete(s))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as AddressInfo).port
})
afterEach(async () => {
  delete process.env['ZUMIBOT_TEST_PEER_HTTP']
  for (const s of sockets) s.destroy()
  await new Promise((r) => server.close(r))
})

describe('hub call retries', () => {
  it('heals a short drop without the hub ever reading unreachable, a change being sent once', async () => {
    const { c, looked } = client({ lookups: 3 })
    expect(await c.call('move', ['x', 'todo'])).toBe('fine')
    expect(looked()).toBe(4)
    expect(seen).toEqual(['POST /api/peer/todos/call'])
    expect(states).toEqual(['ok'])
  })

  it('gives up after three retries with the fixed sentence', async () => {
    const { c, looked } = client({ lookups: 99 })
    await expect(c.call('board', [])).rejects.toThrow('Hub (office) is unreachable.')
    expect(looked()).toBe(4)
    expect(states).toEqual(['unreachable'])
  })

  it('never sends a change again once the hub may have seen it, but does a read', async () => {
    answer = cut
    await expect(client().c.call('add', [{}])).rejects.toThrow('unreachable')
    expect(seen).toHaveLength(1)
    seen = []
    await expect(client().c.call('board', [])).rejects.toThrow('unreachable')
    expect(seen).toHaveLength(4)
  })

  it('fails at once while the hub is known to be away; check() still retries and brings it back', async () => {
    const { c, looked } = client({ lookups: 7 })
    await expect(c.call('board', [])).rejects.toThrow('unreachable') // 1-4
    await expect(c.call('board', [])).rejects.toThrow('unreachable') // 5
    expect(looked()).toBe(5)
    expect(await c.check()).toBe('ok') // 6-8
    expect(states).toEqual(['unreachable', 'ok'])
  })

  it('a turn hook is tried once, so it never holds a turn', async () => {
    const { c, looked } = client({ lookups: 99 })
    await expect(c.hook({ op: 'settle', chatId: 'c', agent: 'coder', turn: 't', link: {}, args: {} } as never)).rejects.toThrow(
      'unreachable'
    )
    expect(looked()).toBe(1)
  })
})
