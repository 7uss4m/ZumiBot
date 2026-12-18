import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HUB_MODULES_DEFAULT, routinePeer, type HubModules } from '@zumibot/shared/hub'
import type { Routine, RoutineInput, RoutineRun, RoutinesSnapshot } from '@zumibot/shared/routines'
import type { AgentSummary } from '@zumibot/shared/types'
import { createLimiter } from '../../../src/auth/rateLimit'
import { HubClient } from '../../../src/core/hub/hubClient'
import { HubRoutines } from '../../../src/core/hub/hubRoutines'
import { hubRoutineHandlers, HubRuns, staysHere } from '../../../src/core/hub/hubRoutinesLocal'
import { PeerStore } from '../../../src/core/peers/peerStore'
import { RoutineRunner } from '../../../src/core/routines/routineRunner'
import { RoutineStore } from '../../../src/core/routines/routineStore'
import { ChatStore } from '../../../src/core/store/chatStore'
import { createPeerHandler } from '../../../src/http/peer'
import { createRoutinesHandlers } from '../../../src/rpc/handlers/routinesHandlers'
import { allowGate, startRig, type Rig } from '../../http/helpers'

// A real hub's routines (the peer routes, its runner and store) and a laptop that uses them, over loopback HTTP.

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
const input = (target: RoutineInput['target'], over: Partial<RoutineInput> = {}): RoutineInput => ({
  id: null,
  name: 'Daily',
  enabled: false,
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  target,
  prompt: 'Do the thing',
  limitPolicy: 'wait',
  missedPolicy: 'run-once',
  sessionPolicy: 'continue',
  command: null,
  quiet: false,
  endsAt: null,
  ...over
})

let dir: string
let rig: Rig
let hubPeers: PeerStore
let laptopPeers: PeerStore
let hubStore: RoutineStore
let laptopStore: RoutineStore
let laptopChats: ChatStore
let laptopSubmits: [string, string][]
let modules: HubModules
let routed: Record<string, (...args: unknown[]) => Promise<unknown>>
let runs: HubRuns
let laptopRunner: RoutineRunner
let hubChanged: number

beforeEach(async () => {
  process.env['ZUMIBOT_TEST_PEER_HTTP'] = '1'
  dir = await fs.mkdtemp(join(tmpdir(), 'zumibot-hub-routines-'))
  laptopSubmits = []
  hubChanged = 0
  modules = { ...HUB_MODULES_DEFAULT, routines: true }
  let ids = 0
  // ---- The hub
  hubStore = new RoutineStore(join(dir, 'hub'))
  hubPeers = new PeerStore({ file: join(dir, 'hub-peers.json'), vault: fakeVault(), random: random('h') })
  await hubPeers.load()
  const hubChats = new ChatStore(join(dir, 'hub'))
  const hubRunner = new RoutineRunner({
    store: hubStore,
    chats: hubChats,
    tasks: { submit: async () => undefined } as never,
    agents: async () => [agent('reviewer')],
    isRunning: () => false,
    builtInCwd: () => null,
    changed: () => void hubChanged++,
    now: () => Date.now(),
    newId: () => `run${++ids}`,
    peerOf: (r) => routinePeer(r)
  })
  const area = createRoutinesHandlers(
    {
      routineStore: hubStore,
      runner: hubRunner,
      scheduler: { rearm: async () => {} },
      routinesChanged: () => void hubChanged++,
      hookUrl: (id: string) => `https://hub.test/hooks/${id}`
    } as never,
    { capEngineCheck: undefined } as never
  )
  const hubRoutines = new HubRoutines({
    store: hubStore,
    call: async (m, args) => area[m]!(...args),
    // The laptop offered `coder` only.
    peerAgentError: (_p, a) => (a === 'coder@laptop' ? null : `laptop has no agent named ${a.split('@')[0]} that can take a card.`),
    changed: () => void hubChanged++
  })
  const handler = createPeerHandler({
    store: hubPeers,
    registry: {} as never,
    bootId: 'boot-1',
    agents: async () => [agent('reviewer')],
    mode: 'vps',
    limiter: createLimiter({ now: Date.now }),
    hub: {
      owner: { info: (p: { label: string }) => ({ v: 1, modules: ['board', 'routines'], you: p.label }) } as never,
      files: {} as never,
      routines: hubRoutines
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
  laptopStore = new RoutineStore(join(dir, 'laptop'))
  laptopChats = new ChatStore(join(dir, 'laptop'))
  await fs.mkdir(join(dir, 'work'), { recursive: true })
  laptopRunner = new RoutineRunner({
    store: laptopStore,
    chats: laptopChats,
    tasks: { submit: async (chatId: string, text: string) => void laptopSubmits.push([chatId, text]) } as never,
    agents: async () => [agent('coder')],
    isRunning: () => false,
    builtInCwd: () => null,
    changed: () => runs.sync(),
    now: () => Date.now(),
    newId: () => `local${++ids}`
  })
  const localArea = createRoutinesHandlers(
    {
      routineStore: laptopStore,
      runner: laptopRunner,
      scheduler: { rearm: async () => {} },
      routinesChanged: () => {},
      hookUrl: (id: string) => `http://laptop/hooks/${id}`
    } as never,
    { capEngineCheck: undefined } as never
  )
  routed = hubRoutineHandlers(localArea as never, { client, store: laptopStore })
  runs = new HubRuns({ client, store: laptopStore, runner: laptopRunner })
})

afterEach(async () => {
  delete process.env['ZUMIBOT_TEST_PEER_HTTP']
  await rig.close()
  await hubPeers.flush()
  await laptopPeers.flush()
  await fs.rm(dir, { recursive: true, force: true })
})

const hubRun = async (routineId: string, runId: string): Promise<RoutineRun | null> => hubStore.getRun(routineId, runId)
const settle = async (): Promise<void> => {
  runs.sync()
  await new Promise((r) => setTimeout(r, 50))
}

describe('hub routines from a laptop', () => {
  it("saves on the hub in the hub's names and lists in the laptop's", async () => {
    const saved = (await routed['routines:save']!(input({ kind: 'new-chat', agent: 'coder', cwd: join(dir, 'work') }), {})) as Routine
    expect(saved.target).toMatchObject({ kind: 'new-chat', agent: 'coder' })
    expect((await hubStore.get(saved.id))!.target).toMatchObject({ agent: 'coder@laptop' })
    expect(await laptopStore.get(saved.id)).toBeNull()
    const list = (await routed['routines:list']!()) as RoutinesSnapshot
    expect(list.routines.map((r) => r.target)).toEqual([expect.objectContaining({ agent: 'coder' })])
    // A hub agent reads with the hub's label; a laptop chat target is the laptop's own (no peer) here, `peer: laptop` there.
    const hubAgent = (await routed['routines:save']!(
      input({ kind: 'new-chat', agent: 'reviewer@office', cwd: '/hub/work' }),
      {}
    )) as Routine
    expect((await hubStore.get(hubAgent.id))!.target).toMatchObject({ agent: 'reviewer' })
    const chat = (await routed['routines:save']!(input({ kind: 'chat', chatId: 'c-1' }), {})) as Routine
    expect((await hubStore.get(chat.id))!.target).toEqual({ kind: 'chat', chatId: 'c-1', peer: 'laptop' })
    expect(chat.target).toEqual({ kind: 'chat', chatId: 'c-1' })
  })

  it("refuses an agent the laptop didn't offer and a room with another server's agent", async () => {
    await expect(routed['routines:save']!(input({ kind: 'new-chat', agent: 'secret', cwd: '/w' }), {})).rejects.toThrow(
      'laptop has no agent named secret'
    )
    await expect(
      routed['routines:save']!(input({ kind: 'new-group', members: ['coder', 'reviewer@office'], role: '', cwd: '/w' }), {})
    ).rejects.toThrow("A room can only have this server's agents")
    // A hub agent not shared with the laptop in the pairing.
    await expect(routed['routines:save']!(input({ kind: 'new-chat', agent: 'secret@office', cwd: '/w' }), {})).rejects.toThrow(
      'secret is not shared with this server.'
    )
  })

  it('waits on the hub, is taken and run by the laptop under the same id, and reports back', async () => {
    const saved = (await routed['routines:save']!(input({ kind: 'new-chat', agent: 'coder', cwd: join(dir, 'work') }), {})) as Routine
    const run = (await routed['routines:runNow']!(saved.id)) as RoutineRun
    expect(run.status).toBe('waiting')
    expect(run.peer).toBeUndefined() // this laptop's own run
    expect((await hubRun(saved.id, run.id))!.peer).toBe('laptop')
    // One waiting run at a time: a laptop that was off runs once on its return.
    const again = (await routed['routines:runNow']!(saved.id)) as RoutineRun
    expect(again).toMatchObject({ status: 'skipped', skipReason: 'missed', error: 'The last run is still waiting for laptop' })

    await runs.pull()
    expect(laptopSubmits).toHaveLength(1)
    expect(laptopSubmits[0]![1]).toBe('Do the thing')
    const local = await laptopStore.getRun(saved.id, run.id)
    expect(local).toMatchObject({ id: run.id, status: 'running' })
    // The copy runs here but is never listed or scheduled.
    expect((await laptopStore.get(saved.id))!.fromHub).toBe(true)
    expect((await laptopStore.snapshot()).routines).toEqual([])
    await settle()
    expect(await hubRun(saved.id, run.id)).toMatchObject({ status: 'running', chatId: local!.chatId, peer: 'laptop' })
    expect((await hubRun(saved.id, run.id))!.call).toBeUndefined()
    // A second pull finds nothing left to take.
    await runs.pull()
    expect(laptopSubmits).toHaveLength(1)

    await laptopStore.updateRun(saved.id, run.id, { status: 'done', endedAt: 123 })
    await settle()
    expect(await hubRun(saved.id, run.id)).toMatchObject({ status: 'done', endedAt: 123 })
  })

  it("keeps the laptop's own watches here, beside the hub's routines", async () => {
    const watch: Routine = {
      id: 'w-1',
      name: 'Watch',
      enabled: true,
      timeZone: 'UTC',
      trigger: { kind: 'schedule', schedule: { freq: 'daily', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] } },
      target: { kind: 'chat', chatId: 'c-9' },
      prompt: 'Check',
      quiet: true,
      watch: { agent: 'coder', chatId: 'c-9', createdAt: 1 },
      nextRunAt: null,
      createdAt: 1,
      updatedAt: 1
    }
    await laptopStore.put(watch)
    expect(staysHere(watch)).toBe(true)
    const list = (await routed['routines:list']!()) as RoutinesSnapshot
    expect(list.routines.map((r) => r.id)).toEqual(['w-1'])
    await routed['routines:setEnabled']!('w-1', false)
    expect((await laptopStore.get('w-1'))!.enabled).toBe(false)
    expect(await hubStore.get('w-1')).toBeNull()
  })

  it('goes back to its own routines when the module is off', async () => {
    await laptopStore.put({
      id: 'mine',
      name: 'Mine',
      enabled: false,
      timeZone: 'UTC',
      trigger: { kind: 'manual' },
      target: { kind: 'chat', chatId: 'c-1' },
      prompt: 'p',
      nextRunAt: null,
      createdAt: 1,
      updatedAt: 1
    })
    expect(((await routed['routines:list']!()) as RoutinesSnapshot).routines).toEqual([])
    modules = { ...modules, routines: false }
    expect(((await routed['routines:list']!()) as RoutinesSnapshot).routines.map((r) => r.id)).toEqual(['mine'])
  })

  it('answers 404 on the routines routes to a peer not marked mine', async () => {
    await hubPeers.updateInbound((await hubPeers.inboundList())[0]!.id, { mine: false })
    const token = await laptopPeers.tokenOf((await laptopPeers.outbound())[0]!.id)
    const r = await fetch(`${rig.base}/api/peer/routines/jobs?v=1`, { headers: { Authorization: `Bearer ${token}`, 'X-Peer-V': '1' } })
    expect(r.status).toBe(404)
  })
})
