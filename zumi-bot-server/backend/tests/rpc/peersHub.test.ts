import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HUB_MODULES_DEFAULT, type HubModule, type HubState } from '@zumibot/shared/hub'
import type { PeersView } from '@zumibot/shared/peers'
import { PeerStore } from '../../src/core/peers/peerStore'
import { createHandlers, type HandlerDeps, type Handlers } from '../../src/rpc/handlers'

// Settings › Peers' hub block (docs/architecture/hub.md): peers:setHub and the hub in the view.

const SID = 'a'.repeat(16)
const vault = {
  sealExtra: async (id: string, at: number, body: unknown) => `s:${id}:${at}:${JSON.stringify(body)}`,
  openExtra: (id: string, at: number, sealed: string): unknown => {
    const p = `s:${id}:${at}:`
    return sealed.startsWith(p) ? JSON.parse(sealed.slice(p.length)) : null
  }
}

let dir: string
let store: PeerStore
let h: Handlers
let pushed: PeersView[]
let checkState: HubState
let checked: (string | undefined)[]
let renamed: [string, string][]

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'peers-hub-'))
  let seed = 0
  store = new PeerStore({
    file: join(dir, 'peers.json'),
    vault,
    random: (n) => createHash('sha256').update(`s${++seed}`).digest().subarray(0, n)
  })
  await store.load()
  await store.addOutbound({ serverId: SID, label: 'office', url: 'https://office.test', token: 't'.repeat(43), agents: [], mine: true })
  pushed = []
  checkState = 'ok'
  checked = []
  renamed = []
  h = createHandlers({
    agents: { list: async () => [] },
    peerAdmin: {
      store,
      origin: () => 'https://box.test',
      client: { pair: async () => ({ ok: true }), agents: async () => [] },
      changed: (v: PeersView) => pushed.push(v),
      hub: {
        store,
        check: async (id?: string) => {
          checked.push(id)
          return checkState
        },
        status: () => ({ state: checkState, you: 'laptop' }),
        served: () => served
      },
      inboundRenamed: async (a: string, b: string) => void renamed.push([a, b])
    }
  } as unknown as HandlerDeps)
})
afterEach(async () => {
  await store.flush()
  await fs.rm(dir, { recursive: true, force: true })
})

// What the hub says it serves (HUB_SERVED of a current hub).
let served: HubModule[] = ['board', 'routines', 'workflows', 'apps', 'missions']
const SERVED_ONLY = { board: true, workflows: true, routines: true, apps: true, missions: true }

describe('peers:setHub', () => {
  it('sets a mine peer as the hub once it answers, and shows it in the view', async () => {
    const v = (await h['peers:setHub'](SID, { board: true })) as PeersView
    expect(checked).toEqual([SID])
    expect(v.hub).toEqual({ peerId: SID, label: 'office', modules: SERVED_ONLY, state: 'ok', you: 'laptop' })
    expect(pushed.at(-1)?.hub?.peerId).toBe(SID)
    expect(store.hub()?.peerId).toBe(SID)
  })

  it('refuses a peer not marked mine, an unknown one and a hub that cannot serve the board, saving nothing', async () => {
    await store.updateOutbound(SID, { mine: false })
    await expect(h['peers:setHub'](SID, {})).rejects.toThrow('Only a server you marked as yours')
    await expect(h['peers:setHub']('b'.repeat(16), {})).rejects.toThrow('not paired any more')
    await store.updateOutbound(SID, { mine: true })
    checkState = 'notMine'
    await expect(h['peers:setHub'](SID, {})).rejects.toThrow("doesn't hold this one as yours")
    expect(store.hub()).toBeNull()
  })

  it('refuses an unknown module key', async () => {
    await expect(h['peers:setHub'](SID, { board: true, mail: true })).rejects.toThrow('unknown field')
  })

  it('clears with null, on unmarking mine and on removing the pairing', async () => {
    await h['peers:setHub'](SID, {})
    expect(((await h['peers:setHub'](null, {})) as PeersView).hub?.state).toBe('off')
    await h['peers:setHub'](SID, {})
    await h['peers:updateOutbound'](SID, { mine: false })
    expect(store.hub()).toBeNull()
    await store.updateOutbound(SID, { mine: true })
    await h['peers:setHub'](SID, {})
    await h['peers:removeOutbound'](SID)
    expect(store.hub()).toBeNull()
  })

  it('keeps the hub across a reload of peers.json', async () => {
    await h['peers:setHub'](SID, { board: true, apps: false })
    await store.flush()
    const again = new PeerStore({ file: join(dir, 'peers.json'), vault })
    await again.load()
    expect(again.hub()).toEqual({ peerId: SID, modules: { ...SERVED_ONLY, apps: false } })
  })

  it("switches off the modules the hub doesn't serve: an older hub keeps the routines here", async () => {
    served = ['board']
    try {
      await h['peers:setHub'](SID, { ...HUB_MODULES_DEFAULT })
      expect(store.hub()?.modules).toEqual({ ...SERVED_ONLY, routines: false, workflows: false, apps: false, missions: false })
    } finally {
      served = ['board', 'routines', 'workflows', 'apps', 'missions']
    }
  })

  it('an older hub that serves the routines only keeps the workflows here', async () => {
    served = ['board', 'routines']
    try {
      await h['peers:setHub'](SID, { ...HUB_MODULES_DEFAULT })
      expect(store.hub()?.modules).toEqual({ ...SERVED_ONLY, workflows: false, apps: false, missions: false })
    } finally {
      served = ['board', 'routines', 'workflows', 'apps', 'missions']
    }
  })
})

describe('an inbound label change', () => {
  it("moves that server's agents on the board", async () => {
    const { code } = await store.invite('https://box.test', { agents: [], auto: false, mine: true })
    await store.redeem(code.split('#')[1]!, { serverId: 'c'.repeat(16), label: 'laptop' })
    await h['peers:updateInbound']('c'.repeat(16), { label: 'work-laptop' })
    expect(renamed).toEqual([['laptop', 'work-laptop']])
  })
})
