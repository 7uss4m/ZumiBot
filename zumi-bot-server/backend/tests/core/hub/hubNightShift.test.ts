import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HUB_MODULES_DEFAULT, type HubModules } from '@zumibot/shared/hub'
import type { InboxMessages, ShiftReportEntry } from '@zumibot/shared/inbox'
import type { NightShiftView } from '@zumibot/shared/nightShift'
import { createLimiter } from '../../../src/auth/rateLimit'
import { HubClient } from '../../../src/core/hub/hubClient'
import { HubNightShift } from '../../../src/core/hub/hubNightShift'
import { hubNightHandlers } from '../../../src/core/hub/hubNightShiftLocal'
import { PeerStore } from '../../../src/core/peers/peerStore'
import { MESSAGE_NOT_FOUND } from '../../../src/core/workflows/workflowMessages'
import { createPeerHandler } from '../../../src/http/peer'
import { allowGate, startRig, type Rig } from '../../http/helpers'

// A hub's Night Shift and a laptop whose Missions are the hub's, over loopback HTTP.

const LAPTOP_SID = 'b'.repeat(16)
const HUB_SID = 'a'.repeat(16)

const fakeVault = () => ({
  sealExtra: async (id: string, at: number, body: unknown) => `s:${id}:${at}:${Buffer.from(JSON.stringify(body)).toString('base64')}`,
  openExtra: (id: string, at: number, sealed: string): unknown => {
    const prefix = `s:${id}:${at}:`
    return sealed.startsWith(prefix) ? JSON.parse(Buffer.from(sealed.slice(prefix.length), 'base64').toString()) : null
  }
})
const random = (tag: string) => {
  let n = 0
  return (k: number) => createHash('sha256').update(`${tag}${++n}`).digest().subarray(0, k)
}

const view = (over: Partial<NightShiftView> = {}): NightShiftView => ({
  settings: {
    enabled: true,
    start: '01:00',
    end: '07:00',
    nights: [0, 1, 2, 3, 4, 5, 6],
    maxAtOnce: 2,
    budgetUsd: 20,
    openPrs: true,
    sendFailingChecks: true
  },
  active: null,
  queue: [],
  spentUsd: null,
  nextStart: null,
  ...over
})
const report = (id: string, at: number): ShiftReportEntry => ({
  kind: 'shift',
  id,
  at,
  title: 'Night Shift · Sun 29 Nov',
  headline: '1 ready · $1.00',
  summary: {
    done: 0,
    review: 1,
    blocked: 0,
    failed: 0,
    attempts: 0,
    running: 0,
    approval: 0,
    skipped: 0,
    paused: 0,
    waiting: 0,
    notStarted: 0
  },
  costUsd: 1,
  cards: [
    { todoId: 't1', chatIds: ['hub-chat'], attempts: false, ciSends: 0, nudged: false, messageIds: [], startedAt: at, outcome: 'review' }
  ]
})

let dir: string
let rig: Rig
let hubPeers: PeerStore
let laptopPeers: PeerStore
let modules: HubModules
let hubCalls: string[]
let liveAsked: boolean[]
let archived: string[]
let inboxChanges: number
let handlers: ReturnType<typeof hubNightHandlers>

beforeEach(async () => {
  process.env['ZUMIBOT_TEST_PEER_HTTP'] = '1'
  dir = await fs.mkdtemp(join(tmpdir(), 'zumibot-hub-night-'))
  modules = { ...HUB_MODULES_DEFAULT, missions: true }
  hubCalls = []
  liveAsked = []
  archived = []
  inboxChanges = 0
  // ---- The hub
  const night = new HubNightShift({
    night: () => ({
      reports: async (o?: { live?: boolean }) => (liveAsked.push(o?.live === true), [report('shift-hub', 200)]),
      setArchived: async (id: string, on: boolean) => void archived.push(`${id}:${on}`),
      remove: async () => {},
      restore: async () => {}
    }),
    call: async (m, args) => {
      hubCalls.push(`${m} ${JSON.stringify(args)}`)
      if (m === 'nightShift:get') return view({ queue: ['t1'] })
      if (m === 'nightShift:retry') throw new Error('Still running')
      return undefined
    },
    inboxChanged: () => void inboxChanges++
  })
  hubPeers = new PeerStore({ file: join(dir, 'hub-peers.json'), vault: fakeVault(), random: random('h') })
  await hubPeers.load()
  const handler = createPeerHandler({
    store: hubPeers,
    registry: {} as never,
    bootId: 'boot-1',
    agents: async () => [],
    mode: 'vps',
    limiter: createLimiter({ now: Date.now }),
    hub: {
      owner: { info: (p: { label: string }) => ({ v: 1, modules: ['board', 'missions'], you: p.label }) } as never,
      files: {} as never,
      nightshift: night
    }
  })
  rig = await startRig({ gate: allowGate(), peer: handler })
  const { code } = await hubPeers.invite('https://hub.test', { agents: [], auto: false, mine: true })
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
  const local: Record<string, (...a: unknown[]) => Promise<unknown>> = {
    'nightShift:get': async () => view({ queue: ['local'] }),
    'nightShift:startNow': async () => 'local start',
    'inbox:messages': async () => ({ messages: [], seenAt: 0, reports: [report('shift-local', 100)] }) satisfies InboxMessages,
    'inbox:archive': async (id) => {
      if (id !== 'shift-local') throw new Error(MESSAGE_NOT_FOUND)
      archived.push('local')
    }
  }
  handlers = hubNightHandlers(local, { client })
})

afterEach(async () => {
  delete process.env['ZUMIBOT_TEST_PEER_HTTP']
  await rig.close()
  await hubPeers.flush()
  await laptopPeers.flush()
  await fs.rm(dir, { recursive: true, force: true })
})

describe("a laptop's Night Shift on its hub", () => {
  it("shows and drives the hub's shift, marked with the hub's label", async () => {
    expect(await handlers['nightShift:get']!()).toEqual(view({ queue: ['t1'], hub: 'office' }))
    await handlers['nightShift:startNow']!()
    expect(hubCalls).toEqual(['nightShift:get []', 'nightShift:startNow []'])
    await expect(handlers['nightShift:retry']!('t1')).rejects.toThrow('Still running')
  })

  it("lists the hub's reports, read live there, beside this server's own, newest first", async () => {
    const list = (await handlers['inbox:messages']!()) as InboxMessages
    expect(list.reports!.map((r) => [r.id, r.hub])).toEqual([
      ['shift-hub', 'office'],
      ['shift-local', undefined]
    ])
    expect(list.reports![0]!.cards[0]!.outcome).toBe('review')
    expect(liveAsked).toEqual([true])
  })

  it("archives a report here when it is this server's, else on the hub", async () => {
    await handlers['inbox:archive']!('shift-local', true)
    await handlers['inbox:archive']!('shift-hub', true)
    expect(archived).toEqual(['local', 'shift-hub:true'])
    expect(inboxChanges).toBe(1)
  })

  it('stays on this server while Missions or the Board is off', async () => {
    modules = { ...modules, board: false }
    expect(((await handlers['nightShift:get']!()) as NightShiftView).queue).toEqual(['local'])
    modules = { ...modules, board: true, missions: false }
    expect(await handlers['nightShift:startNow']!()).toBe('local start')
    expect(((await handlers['inbox:messages']!()) as InboxMessages).reports!.map((r) => r.id)).toEqual(['shift-local'])
    expect(hubCalls).toEqual([])
  })
})
