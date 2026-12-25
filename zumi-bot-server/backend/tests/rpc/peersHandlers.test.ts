import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PeersView } from '@zumibot/shared/peers'
import type { AgentSummary } from '@zumibot/shared/types'
import { PeerStore } from '../../src/core/peers/peerStore'
import { createHandlers, type HandlerDeps, type Handlers } from '../../src/rpc/handlers'

const LOCAL_ERROR = "This server can't be asked: it runs on this computer only"
const SID = 'a'.repeat(16)

const vault = {
  sealExtra: async (id: string, at: number, body: unknown) => `s:${id}:${at}:${JSON.stringify(body)}`,
  openExtra: (id: string, at: number, sealed: string): unknown => {
    const p = `s:${id}:${at}:`
    return sealed.startsWith(p) ? JSON.parse(sealed.slice(p.length)) : null
  }
}
const agent = (name: string, o: Partial<AgentSummary> = {}): AgentSummary =>
  ({
    filePath: `/agents/${name}.md`,
    name,
    description: '',
    color: null,
    icon: null,
    error: null,
    builtIn: name === 'zumi-bot',
    ...o
  }) as AgentSummary

let dir: string
let seed: number
let store: PeerStore
let h: Handlers
let pushed: PeersView[]
let stopped: string[]
let pairCalls: unknown[][]
let agentCalls: string[]
let pairResult: { ok: true } | { error: string }

async function build(ownerAllowed: boolean): Promise<void> {
  const random = (n: number) => createHash('sha256').update(`seed-${++seed}`).digest().subarray(0, n)
  store = new PeerStore({ file: join(dir, 'peers.json'), vault, random, ownerAllowed })
  // The wiring does this: a revoked peer's running asks stop at once.
  store.onInboundRemoved((id) => stopped.push(id))
  h = createHandlers({
    agents: {
      list: async () => [
        agent('dev'),
        agent('ops'),
        agent('zumi-bot'),
        agent('broken', { error: 'bad' }),
        agent('remote', { provider: 'ag-ui' })
      ]
    },
    peerAdmin: {
      store,
      origin: () => 'https://box.example.com',
      client: {
        pair: async (...a: unknown[]) => {
          pairCalls.push(a)
          if ('ok' in pairResult) {
            await store.addOutbound({
              serverId: SID,
              label: a[1] as string,
              url: 'https://box.example.com',
              token: 't'.repeat(43),
              agents: [],
              mine: a[2] as boolean
            })
          }
          return pairResult
        },
        agents: async (id: string) => {
          agentCalls.push(id)
          return []
        }
      },
      changed: (v: PeersView) => pushed.push(v)
    }
  } as unknown as HandlerDeps)
}

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'peers-handlers-'))
  seed = 0
  pushed = []
  stopped = []
  pairCalls = []
  agentCalls = []
  pairResult = { ok: true }
  await build(true)
})
afterEach(async () => {
  await store.flush()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('peers handlers: list', () => {
  it('never holds a token or a hash', async () => {
    const inv = (await h['peers:invite']({ agents: ['dev'], auto: false, mine: false })) as { code: string }
    const secret = inv.code.split('#')[1]
    await h['peers:add']('https://box.example.com#' + 'x'.repeat(43), 'box', false)
    const text = JSON.stringify(await h['peers:list']())
    expect(text).not.toContain(secret)
    expect(text).not.toContain('t'.repeat(43))
    expect(text).not.toMatch(/token|hash|sealed/i)
  })
})

describe('peers handlers: invite', () => {
  it('rejects in Local mode with the fixed sentence, whatever the arguments', async () => {
    await build(false)
    await expect(h['peers:invite']({ agents: ['dev'], auto: false, mine: true })).rejects.toThrow(LOCAL_ERROR)
    expect((await store.view()).invites).toEqual([])
  })

  it('checks the argument shape first, exact keys only', async () => {
    await expect(h['peers:invite']({ agents: ['dev'], auto: false })).rejects.toThrow(TypeError)
    await expect(h['peers:invite']({ agents: ['dev'], auto: false, mine: true, extra: 1 })).rejects.toThrow(TypeError)
    await expect(h['peers:invite']({ agents: 'dev', auto: false, mine: true })).rejects.toThrow(TypeError)
    await expect(h['peers:invite']({ agents: ['dev'], auto: 'no', mine: true })).rejects.toThrow(TypeError)
    await expect(h['peers:invite'](null)).rejects.toThrow(TypeError)
  })

  it('filters the agents on the server: Zumi Bot, broken, remote and unknown names never go in', async () => {
    const r = (await h['peers:invite']({ agents: ['dev', 'zumi-bot', 'broken', 'remote', 'ghost', 'dev'], auto: true, mine: false })) as {
      code: string
      expiresAt: number
    }
    expect(r.code.startsWith('https://box.example.com#')).toBe(true)
    expect(typeof r.expiresAt).toBe('number')
    // The invite's agents show on the inbound peer once redeemed.
    const secret = r.code.split('#')[1]
    await store.redeem(secret, { serverId: SID, label: 'asker' })
    const v = await store.view()
    expect(v.inbound[0].agents).toEqual(['dev'])
    expect(v.inbound[0].auto).toBe(true)
  })

  it('returns the code to the caller only: the pushed view has no code', async () => {
    const r = (await h['peers:invite']({ agents: [], auto: false, mine: false })) as { code: string }
    expect(pushed).toHaveLength(1)
    expect(pushed[0].invites).toHaveLength(1)
    expect(JSON.stringify(pushed)).not.toContain(r.code.split('#')[1])
  })

  it('says why in a fixed sentence when the store refuses', async () => {
    for (let i = 0; i < 3; i++) await h['peers:invite']({ agents: [], auto: false, mine: false })
    await expect(h['peers:invite']({ agents: [], auto: false, mine: false })).rejects.toThrow(/too many/i)
  })
})

describe('peers handlers: add', () => {
  it('normalizes the label, pairs, then asks the peer for its agents once without waiting', async () => {
    const r = await h['peers:add']('https://box.example.com#' + 'x'.repeat(43), 'My Box!', true)
    expect(r).toEqual({ ok: true })
    expect(pairCalls[0][1]).toBe('my-box')
    expect(pairCalls[0][2]).toBe(true)
    await vi.waitFor(() => expect(agentCalls).toEqual([SID]))
    expect(pushed.length).toBeGreaterThan(0)
    expect(pushed.at(-1)!.outbound.map((p) => p.label)).toEqual(['my-box'])
  })

  it('passes the error through and fetches nothing', async () => {
    pairResult = { error: 'That is not a valid pair code.' }
    expect(await h['peers:add']('nope', 'box', false)).toEqual({ error: 'That is not a valid pair code.' })
    expect(agentCalls).toEqual([])
  })

  it('bounds the code and the label before anything reads them', async () => {
    await expect(h['peers:add']('x'.repeat(601), 'box', false)).rejects.toThrow(TypeError)
    await expect(h['peers:add']('c', 'x'.repeat(61), false)).rejects.toThrow(TypeError)
    expect(pairCalls).toEqual([])
  })

  it('checks its arguments', async () => {
    await expect(h['peers:add'](1, 'box', false)).rejects.toThrow(TypeError)
    await expect(h['peers:add']('c', 2, false)).rejects.toThrow(TypeError)
    await expect(h['peers:add']('c', 'box', 'yes')).rejects.toThrow(TypeError)
    expect(pairCalls).toEqual([])
  })
})

describe('peers handlers: update', () => {
  beforeEach(async () => {
    const r = (await h['peers:invite']({ agents: ['dev'], auto: false, mine: false })) as { code: string }
    await store.redeem(r.code.split('#')[1], { serverId: SID, label: 'asker' })
    await h['peers:add']('https://box.example.com#' + 'x'.repeat(43), 'box', false)
    // The invite, the add and the agents fetch that follows the add each push once; wait for the last before counting.
    await vi.waitFor(() => expect(pushed).toHaveLength(3))
    pushed = []
  })

  it('updates an inbound peer, filters its agents and pushes the new view', async () => {
    const v = (await h['peers:updateInbound'](SID, {
      agents: ['ops', 'zumi-bot', 'ghost'],
      auto: true,
      sendWithoutOk: true,
      mine: true,
      dailyCap: 5,
      label: 'mac'
    })) as PeersView
    expect(v.inbound[0]).toMatchObject({ agents: ['ops'], auto: true, sendWithoutOk: true, mine: true, dailyCap: 5, label: 'mac' })
    expect(pushed).toHaveLength(1)
  })

  it('refuses unknown keys, bad types and a cap outside 1..1000', async () => {
    for (const patch of [
      { token: 'x' },
      { dailyCap: 0 },
      { dailyCap: 1001 },
      { dailyCap: 1.5 },
      { dailyCap: '5' },
      { auto: 1 },
      { mine: 'y' },
      { agents: 'ops' },
      { label: 3 },
      null,
      [],
      'x'
    ]) {
      await expect(h['peers:updateInbound'](SID, patch), JSON.stringify(patch)).rejects.toThrow(TypeError)
    }
    expect((await store.view()).inbound[0].dailyCap).toBe(20)
    await h['peers:updateInbound'](SID, { dailyCap: 1 })
    await h['peers:updateInbound'](SID, { dailyCap: 1000 })
  })

  it('refuses a bad or taken label with a fixed sentence', async () => {
    await expect(h['peers:updateInbound'](SID, { label: 'Bad Label' })).rejects.toThrow(/label/i)
    const r = (await h['peers:invite']({ agents: [], auto: false, mine: false })) as { code: string }
    await store.redeem(r.code.split('#')[1], { serverId: 'b'.repeat(16), label: 'other' })
    await expect(h['peers:updateInbound'](SID, { label: 'other' })).rejects.toThrow(/label/i)
  })

  it('names an unknown peer in a fixed sentence', async () => {
    await expect(h['peers:updateInbound']('c'.repeat(16), { mine: true })).rejects.toThrow(/not paired/i)
    await expect(h['peers:updateOutbound']('c'.repeat(16), { mine: true })).rejects.toThrow(/not paired/i)
  })

  it('lets only a server marked as mine move chats, and turns that off with mine', async () => {
    await h['peers:updateInbound'](SID, { mine: false })
    for (const m of ['peers:updateInbound', 'peers:updateOutbound'] as const) {
      const side = m === 'peers:updateInbound' ? 'inbound' : 'outbound'
      await h[m](SID, { mine: false })
      await expect(h[m](SID, { teleport: true })).rejects.toThrow('Only a server marked as mine can move chats.')
      await expect(h[m](SID, { teleport: 1 })).rejects.toThrow(TypeError)
      expect(((await h[m](SID, { mine: true, teleport: true })) as PeersView)[side][0].teleport).toBe(true)
      expect(((await h[m](SID, { mine: false })) as PeersView)[side][0].teleport).toBe(false)
    }
  })

  it('updates an outbound peer: label and mine only', async () => {
    const v = (await h['peers:updateOutbound'](SID, { label: 'bigbox', mine: true })) as PeersView
    expect(v.outbound[0]).toMatchObject({ label: 'bigbox', mine: true })
    await expect(h['peers:updateOutbound'](SID, { state: 'ok' })).rejects.toThrow(TypeError)
    await expect(h['peers:updateOutbound'](SID, { agents: [] })).rejects.toThrow(TypeError)
    await expect(h['peers:updateOutbound'](SID, { label: 'Bad Label' })).rejects.toThrow(/label/i)
  })
})

describe('peers handlers: remove and refresh', () => {
  beforeEach(async () => {
    const r = (await h['peers:invite']({ agents: ['dev'], auto: false, mine: false })) as { code: string }
    await store.redeem(r.code.split('#')[1], { serverId: SID, label: 'asker' })
    await h['peers:add']('https://box.example.com#' + 'x'.repeat(43), 'box', false)
    // The invite, the add and the agents fetch that follows the add each push once; wait for the last before counting.
    await vi.waitFor(() => expect(pushed).toHaveLength(3))
    pushed = []
  })

  it('removing an inbound peer stops its running asks, exactly once', async () => {
    const v = (await h['peers:removeInbound'](SID)) as PeersView
    expect(v.inbound).toEqual([])
    expect(stopped).toEqual([SID])
    expect(pushed).toHaveLength(1)
    // Idempotent: a second Remove (another tab) stops nothing more.
    await h['peers:removeInbound'](SID)
    expect(stopped).toEqual([SID])
  })

  it('removing an outbound peer forgets it', async () => {
    const v = (await h['peers:removeOutbound'](SID)) as PeersView
    expect(v.outbound).toEqual([])
    expect(pushed).toHaveLength(1)
  })

  it('refresh asks the peer for its agents and returns the view', async () => {
    agentCalls = []
    const v = (await h['peers:refresh'](SID)) as PeersView
    expect(agentCalls).toEqual([SID])
    expect(v.outbound).toHaveLength(1)
  })

  it('checks the id', async () => {
    await expect(h['peers:removeInbound'](3)).rejects.toThrow(TypeError)
    await expect(h['peers:refresh']('')).rejects.toThrow(TypeError)
  })
})

describe('peers handlers: unexpected failures', () => {
  it('never show the raw message of a non-store error', async () => {
    const g = createHandlers({
      agents: { list: async () => [] },
      peerAdmin: {
        store: {
          view: async () => ({ ownerAllowed: true }),
          invite: async () => Promise.reject(new Error('ENOENT /secret/path')),
          updateInbound: async () => Promise.reject(new Error('EIO /x'))
        },
        client: {},
        origin: () => 'https://x.example.com',
        changed: () => undefined
      }
    } as unknown as HandlerDeps)
    await expect(g['peers:invite']({ agents: [], auto: false, mine: false })).rejects.toThrow('Something went wrong; try again.')
    await expect(g['peers:updateInbound'](SID, { mine: true })).rejects.toThrow('Something went wrong; try again.')
  })
})

describe('peers handlers: absent service', () => {
  it('refuses with a fixed sentence when the server has none', async () => {
    const bare = createHandlers({ agents: { list: async () => [] } } as unknown as HandlerDeps)
    await expect(bare['peers:list']()).rejects.toThrow(/not available/i)
  })
})
