import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HUB_MODULES_DEFAULT, type HubModules } from '@zumibot/shared/hub'
import type { MiniAppPinInput, PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { RoutineInput } from '@zumibot/shared/routines'
import type { AgentSummary } from '@zumibot/shared/types'
import { createLimiter } from '../../../src/auth/rateLimit'
import { HubClient } from '../../../src/core/hub/hubClient'
import { HubMiniApps, RELAY_OFFLINE } from '../../../src/core/hub/hubMiniApps'
import {
  HubAppCalls,
  HubAppCopier,
  HubAppEvents,
  REFRESH_NEEDS_ROUTINES,
  hubAppBridge,
  hubAppRefresh,
  hubAppStore
} from '../../../src/core/hub/hubMiniAppsLocal'
import { MiniAppBridge } from '../../../src/core/miniapps/miniAppBridge'
import { MiniAppRefreshService } from '../../../src/core/miniapps/miniAppRefresh'
import { MiniAppStore, type MiniAppStoreLike } from '../../../src/core/miniapps/miniAppStore'
import { PeerStore } from '../../../src/core/peers/peerStore'
import { ChatStore } from '../../../src/core/store/chatStore'
import { createPeerHandler } from '../../../src/http/peer'
import { createMiniAppsHandlers } from '../../../src/rpc/handlers/miniAppsHandlers'
import { allowGate, startRig, type Rig } from '../../http/helpers'

// A real hub's apps (the peer route, its store, bridge and refresh) and a laptop that uses them, over loopback HTTP.

const HUB_SID = 'a'.repeat(16)
const LAPTOP_SID = 'b'.repeat(16)

const fakeVault = () => ({
  sealExtra: async (id: string, at: number, body: unknown) => `s:${id}:${at}:${Buffer.from(JSON.stringify(body)).toString('base64')}`,
  openExtra: (id: string, at: number, sealed: string): unknown => {
    const prefix = `s:${id}:${at}:`
    return sealed.startsWith(prefix) ? JSON.parse(Buffer.from(sealed.slice(prefix.length), 'base64').toString()) : null
  }
})
const agent = (name: string): AgentSummary => ({
  filePath: `/a/${name}.md`,
  name,
  description: name,
  color: 'blue',
  icon: null,
  error: null,
  builtIn: false
})
const random = (tag: string) => {
  let n = 0
  return (k: number) => createHash('sha256').update(`${tag}${++n}`).digest().subarray(0, k)
}
const noAudit = { record: async () => {} }

let dir: string
let rig: Rig
let hubPeers: PeerStore
let laptopPeers: PeerStore
let hubStore: MiniAppStore
let hubBridge: ReturnType<typeof hubAppBridge>
let laptopOnline: boolean
let calls: HubAppCalls
let copier: HubAppCopier
let localStore: MiniAppStore
let laptopChats: ChatStore
let store: MiniAppStoreLike
let modules: HubModules
let bridge: ReturnType<typeof hubAppBridge>
let refresh: ReturnType<typeof hubAppRefresh>
let events: HubAppEvents
let saved: RoutineInput[]
let pushed: { id: string; updatedAt: number | null }[]
let hubChanged: number
let laptopChat: string
let work: string

beforeEach(async () => {
  process.env['ZUMIBOT_TEST_PEER_HTTP'] = '1'
  dir = await fs.mkdtemp(join(tmpdir(), 'zumibot-hub-apps-'))
  modules = { ...HUB_MODULES_DEFAULT, apps: true, routines: false }
  saved = []
  pushed = []
  hubChanged = 0
  laptopOnline = true
  let ids = 0
  // ---- The hub
  hubStore = new MiniAppStore(join(dir, 'hub'), Date.now, () => `app${++ids}`)
  hubPeers = new PeerStore({ file: join(dir, 'hub-peers.json'), vault: fakeVault(), random: random('h') })
  await hubPeers.load()
  const hubChats = new ChatStore(join(dir, 'hub'))
  const hubOwnBridge = new MiniAppBridge({
    apps: hubStore,
    chats: hubChats,
    tasks: { submit: async () => 'sent' } as never,
    workflows: { list: async () => [] },
    workflowRunner: { run: async () => ({}), problems: async () => [] } as never,
    audit: noAudit,
    home: dir
  })
  const hubRefresh = new MiniAppRefreshService({
    apps: hubStore,
    chats: hubChats,
    routineStore: { get: async () => null },
    routineEdit: {
      save: async (input: RoutineInput) => (saved.push(input), { id: `r${saved.length}` }) as never,
      remove: async () => {}
    } as never,
    routineRunner: { run: async () => ({ id: 'run1' }) } as never,
    defaultTimeZone: async () => 'UTC',
    miniAppsChanged: () => void hubChanged++
  })
  const area = createMiniAppsHandlers({
    miniAppStore: hubStore,
    miniAppBridge: hubOwnBridge,
    miniAppRefresh: hubRefresh,
    miniAppsChanged: () => void hubChanged++,
    miniAppDataChanged: () => void hubChanged++
  })
  const hubApps = new HubMiniApps({
    store: hubStore,
    call: async (m, args) => area[m]!(...args),
    changed: () => void hubChanged++,
    online: (label) => label === 'laptop' && laptopOnline,
    wake: () => {},
    newId: () => `call${++ids}`
  })
  // The hub's own bridge, as wired there: a laptop-chat app's calls are relayed.
  const noHub = { appsOn: () => false } as never
  hubBridge = hubAppBridge(hubOwnBridge, {
    client: noHub,
    store: hubStore,
    chats: hubChats,
    relay: () => (peer, method, arg) => hubApps.relay(peer, method, arg)
  })
  const handler = createPeerHandler({
    store: hubPeers,
    registry: {} as never,
    bootId: 'boot-1',
    agents: async () => [agent('reviewer')],
    mode: 'vps',
    limiter: createLimiter({ now: Date.now }),
    hub: {
      owner: { info: (p: { label: string }) => ({ v: 1, modules: ['board', 'apps'], you: p.label }) } as never,
      files: {} as never,
      miniapps: hubApps
    }
  })
  rig = await startRig({ gate: allowGate(), peer: handler })
  const { code } = await hubPeers.invite('https://hub.test', { agents: ['reviewer'], auto: false, mine: true })
  const token = (await hubPeers.redeem(code.split('#')[1]!, { serverId: LAPTOP_SID, label: 'laptop' }))!.token
  // ---- The laptop
  laptopPeers = new PeerStore({ file: join(dir, 'laptop-peers.json'), vault: fakeVault(), random: random('l') })
  await laptopPeers.load()
  await laptopPeers.addOutbound({ serverId: HUB_SID, label: 'office', url: rig.base, token, agents: [], mine: true })
  const hubPeerId = (await laptopPeers.outbound())[0]!.id
  const client = new HubClient({
    retryMs: [1, 1, 1],
    store: {
      hub: () => ({ peerId: hubPeerId, modules }),
      outbound: () => laptopPeers.outbound(),
      tokenOf: (id) => laptopPeers.tokenOf(id),
      updateOutbound: (id, p) => laptopPeers.updateOutbound(id, p)
    }
  })
  laptopChats = new ChatStore(join(dir, 'laptop'))
  work = join(dir, 'work')
  await fs.mkdir(work, { recursive: true })
  await fs.writeFile(join(work, 'notes.txt'), 'from the laptop')
  laptopChat = (await laptopChats.create('coder', work)).id
  localStore = new MiniAppStore(join(dir, 'laptop'), Date.now, () => `local${++ids}`)
  store = hubAppStore(localStore, client)
  const localBridge = new MiniAppBridge({
    apps: store,
    chats: laptopChats,
    tasks: { submit: async () => 'sent' } as never,
    workflows: { list: async () => [] },
    workflowRunner: { run: async () => ({}), problems: async () => [] } as never,
    sideAsk: async () => ({ answer: 'yes, from the laptop', agent: 'coder' }),
    audit: noAudit,
    home: dir
  })
  calls = new HubAppCalls({ client, store, bridge: localBridge })
  copier = new HubAppCopier({ client, local: localStore, changed: () => {} })
  bridge = hubAppBridge(localBridge, { client, store, chats: laptopChats })
  const localRefresh = { setRefresh: async () => ({}), refreshNow: async () => ({}), cleanupForRemovedApp: async () => {} } as never
  refresh = hubAppRefresh(localRefresh, { client, store, chats: laptopChats })
  events = new HubAppEvents({ client, changed: () => {}, dataChanged: (p) => void pushed.push(p) })
})

afterEach(async () => {
  delete process.env['ZUMIBOT_TEST_PEER_HTTP']
  await rig.close()
  await hubPeers.flush()
  await laptopPeers.flush()
  await fs.rm(dir, { recursive: true, force: true })
})

const pin = (over: Partial<MiniAppPinInput> = {}): Promise<PinnedMiniApp> =>
  store.pin({
    title: 'Tracker',
    format: 'html',
    code: '<p>hi</p>',
    chatId: laptopChat,
    cwd: work,
    createdBy: { chatId: laptopChat, agent: 'coder' },
    ...over
  })

describe('hub apps from a laptop', () => {
  it("pins on the hub in the hub's names and reads back in the laptop's", async () => {
    const app = await pin()
    expect(app).toMatchObject({ chatId: laptopChat, createdBy: { agent: 'coder' } })
    expect(app.peer).toBeUndefined()
    expect(await hubStore.get(app.id)).toMatchObject({ peer: 'laptop', createdBy: { chatId: laptopChat, agent: 'coder@laptop' } })
    expect((await store.list()).map((a) => a.id)).toEqual([app.id])
    expect(hubChanged).toBeGreaterThan(0)
  })

  it('keeps the data feed and saved state on the hub, and pushes each changed feed once', async () => {
    const app = await pin()
    await store.setData(app.id, { n: 1 })
    await store.setState(app.id, { tab: 2 })
    expect((await hubStore.getData(app.id))!.value).toEqual({ n: 1 })
    expect(await store.getState(app.id)).toEqual({ tab: 2 })
    await events.changed()
    await events.changed()
    expect(pushed.map((p) => p.id)).toEqual([app.id])
    await store.setData(app.id, { n: 2 })
    await events.changed()
    expect(pushed).toHaveLength(2)
  })

  it("reads a file in the laptop's folder for an app whose chat is the laptop's, also from the hub", async () => {
    const app = await pin()
    expect(await bridge.readFile({ appId: app.id, path: 'notes.txt' })).toMatchObject({ ok: true, content: 'from the laptop' })
    // On the hub: held until the laptop's next pull takes it.
    const read = hubBridge.readFile({ appId: app.id, path: 'notes.txt' })
    await new Promise((r) => setTimeout(r, 10))
    await calls.pull()
    expect(await read).toMatchObject({ ok: true, content: 'from the laptop' })
  })

  it("asks the laptop's agent from the hub, after the user confirms there", async () => {
    const app = await pin()
    const confirm = hubBridge.confirmAsk({ appId: app.id, prompt: 'status?' })
    await new Promise((r) => setTimeout(r, 10))
    await calls.pull()
    const { token } = await confirm
    const ask = hubBridge.ask({ appId: app.id, prompt: 'status?', trusted: false, confirmToken: token })
    await new Promise((r) => setTimeout(r, 10))
    await calls.pull()
    expect(await ask).toEqual({ answer: 'yes, from the laptop' })
  })

  it('refuses at once while the laptop is not connected', async () => {
    const app = await pin()
    laptopOnline = false
    expect(await hubBridge.readFile({ appId: app.id, path: 'notes.txt' })).toEqual({ ok: false, error: RELAY_OFFLINE('laptop') })
    await expect(hubBridge.ask({ appId: app.id, prompt: 'hi', trusted: true })).rejects.toThrow(RELAY_OFFLINE('laptop'))
  })

  it("renames the laptop's agent on its apps on the hub", async () => {
    const app = await pin()
    await store.renameAgent('coder', 'builder')
    expect((await hubStore.get(app.id))!.createdBy!.agent).toBe('builder@laptop')
    expect((await store.get(app.id))!.createdBy!.agent).toBe('builder')
  })

  it("copies the laptop's own earlier apps to the hub once, under their ids", async () => {
    const own = await localStore.pin({
      title: 'Old',
      format: 'html',
      code: 'x',
      chatId: laptopChat,
      cwd: work,
      createdBy: { chatId: laptopChat, agent: 'coder' }
    })
    await localStore.setData(own.id, { n: 7 })
    await localStore.setState(own.id, { tab: 1 })
    await copier.run()
    expect(await hubStore.get(own.id)).toMatchObject({ title: 'Old', peer: 'laptop', createdBy: { agent: 'coder@laptop' } })
    expect((await hubStore.getData(own.id))!.value).toEqual({ n: 7 })
    expect(await hubStore.getState(own.id)).toEqual({ tab: 1 })
    // Removed on the hub: not copied again; the original stays on the laptop.
    await hubStore.remove(own.id)
    await copier.run()
    expect(await hubStore.get(own.id)).toBeNull()
    expect(await localStore.get(own.id)).not.toBeNull()
  })

  it("sends an app of the hub's chat to the hub, and refuses a third server's chat", async () => {
    const hubApp = await hubStore.pin({ title: 'Hub app', format: 'html', code: 'x', chatId: 'hub-chat', cwd: work })
    expect((await store.get(hubApp.id))!.peer).toBe('office')
    expect(await bridge.readFile({ appId: hubApp.id, path: 'notes.txt' })).toMatchObject({ ok: true, content: 'from the laptop' })
    await expect(pin({ chatId: 'c-x', peer: 'office', createdBy: { chatId: 'c-x', agent: 'helper@other' } })).rejects.toThrow(
      'helper@other is on another server.'
    )
  })

  it('refreshes through a hub routine that runs on the laptop, once its routines are on the hub too', async () => {
    const app = await pin()
    await expect(refresh.setRefresh(app.id, '1h')).rejects.toThrow(REFRESH_NEEDS_ROUTINES)
    modules = { ...modules, routines: true }
    const on = await refresh.setRefresh(app.id, '1h')
    expect(on.refresh).toEqual({ routineId: 'r1', every: '1h' })
    expect(saved[0]!.target).toEqual({ kind: 'chat', chatId: laptopChat, peer: 'laptop' })
  })

  it('only keeps the fields the hub lets a paired server change', async () => {
    const app = await pin()
    const next = await store.update(app.id, { title: 'Renamed', cwd: '/elsewhere', chatId: 'other' })
    expect(next).toMatchObject({ title: 'Renamed', cwd: work, chatId: laptopChat })
  })

  it('goes back to its own apps when the module is off', async () => {
    await pin()
    modules = { ...modules, apps: false }
    expect(await store.list()).toEqual([])
  })
})
