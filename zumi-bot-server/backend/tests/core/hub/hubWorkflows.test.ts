import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HUB_MODULES_DEFAULT, peerAssignee, type HubModules } from '@zumibot/shared/hub'
import type { AgentSummary } from '@zumibot/shared/types'
import type { Step, Workflow, WorkflowRun, WorkflowRunSummary, WorkflowsSnapshot } from '@zumibot/shared/workflows'
import { NO_BROWSER_TEXT } from '@zumibot/shared/workflowGraph'
import { createLimiter } from '../../../src/auth/rateLimit'
import { HubClient } from '../../../src/core/hub/hubClient'
import { HubWorkflows } from '../../../src/core/hub/hubWorkflows'
import { HubSteps, HUB_RUN_FROM_CHAT, hubWorkflowHandlers } from '../../../src/core/hub/hubWorkflowsLocal'
import { PeerStore } from '../../../src/core/peers/peerStore'
import { ChatStore } from '../../../src/core/store/chatStore'
import { WorkflowRunner } from '../../../src/core/workflows/workflowRunner'
import { WorkflowStore } from '../../../src/core/workflows/workflowStore'
import { createPeerHandler } from '../../../src/http/peer'
import { createWorkflowsHandlers } from '../../../src/rpc/handlers/workflowsHandlers'
import { allowGate, startRig, type Rig } from '../../http/helpers'

// A real hub's workflows (the peer routes, its runner and store) and a laptop that uses them, over loopback HTTP.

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
const pos = (id: string, name: string) => ({ id, handle: id, name, x: 0, y: 0 })
const agentStep = (id: string, name: string, prompt = 'Do the thing'): Step => ({
  ...pos(id, id.toUpperCase()),
  kind: 'agent',
  agent: name,
  cwd: '',
  prompt
})
const input = (steps: Step[], over: Partial<Workflow> = {}) => ({
  id: null,
  name: 'Flow',
  enabled: false,
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  steps: [{ ...pos('t', 'Start'), kind: 'trigger' }, ...steps],
  edges: steps.map((s, i) => ({ id: `e${i}`, from: i === 0 ? 't' : steps[i - 1]!.id, port: 'out', to: s.id })),
  ...over
})
const waitFor = async (check: () => Promise<boolean> | boolean, what: string, ms = 5000) => {
  const end = Date.now() + ms
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 5))
  }
}

let dir: string
let rig: Rig
let hubPeers: PeerStore
let laptopPeers: PeerStore
let hubStore: WorkflowStore
let laptopStore: WorkflowStore
let laptopChats: ChatStore
let modules: HubModules
let routed: Record<string, (...args: unknown[]) => Promise<unknown>>
let steps: HubSteps
let stopped: string[]
let holdTurn: boolean
let release: (() => Promise<void>) | null
let hubRunner: WorkflowRunner

beforeEach(async () => {
  process.env['ZUMIBOT_TEST_PEER_HTTP'] = '1'
  dir = await fs.mkdtemp(join(tmpdir(), 'zumibot-hub-workflows-'))
  modules = { ...HUB_MODULES_DEFAULT, workflows: true }
  stopped = []
  holdTurn = false
  release = null
  let ids = 0
  // ---- The hub
  hubStore = new WorkflowStore(join(dir, 'hub'))
  hubPeers = new PeerStore({ file: join(dir, 'hub-peers.json'), vault: fakeVault(), random: random('h') })
  await hubPeers.load()
  const hubChats = new ChatStore(join(dir, 'hub'))
  hubRunner = new WorkflowRunner({
    store: hubStore,
    bare: { llm: async () => ({ text: '' }), condition: async () => ({ text: '' }), stopAll: () => {} } as never,
    chats: hubChats,
    tasks: { submit: async () => 'sent', drop: async () => false } as never,
    stopChat: () => {},
    isRunning: () => false,
    pushMeta: () => {},
    agents: async () => [agent('reviewer')],
    zumiBot: 'zumi-bot',
    builtInCwd: () => null,
    dirExists: async () => true,
    notify: { waiting: () => {}, cleared: () => {}, failed: () => {}, message: () => {} },
    messages: { add: async () => undefined, has: async () => false } as never,
    inboxChanged: () => {},
    recordCost: () => {},
    changed: () => {},
    now: () => Date.now(),
    newId: () => `id${++ids}`,
    vaultKey: () => null,
    mailAccount: () => null,
    rooms: { copy: async () => ({ error: 'no rooms here' }) },
    peerOf: (a) => peerAssignee(a)?.label ?? null,
    peerAgents: async () => ['coder@laptop']
  })
  const area = createWorkflowsHandlers(
    {
      chats: hubChats,
      workflowStore: hubStore,
      workflowRunner: hubRunner,
      workflowScheduler: { rearm: async () => {} },
      workflowsChanged: () => {},
      hookUrl: (id: string) => `https://hub.test/hooks/${id}`
    } as never,
    { capEngineCheck: undefined } as never
  )
  const hubWorkflows = new HubWorkflows({
    store: hubStore,
    runner: hubRunner,
    call: async (m, args) => area[m]!(...args),
    // The laptop offered `coder` only.
    peerAgentError: (_p, a) => (a === 'coder@laptop' ? null : `laptop has no agent named ${a.split('@')[0]} that can take a card.`)
  })
  const handler = createPeerHandler({
    store: hubPeers,
    registry: {} as never,
    bootId: 'boot-1',
    agents: async () => [agent('reviewer')],
    mode: 'vps',
    limiter: createLimiter({ now: Date.now }),
    hub: {
      owner: { info: (p: { label: string }) => ({ v: 1, modules: ['board', 'routines', 'workflows'], you: p.label }) } as never,
      files: {} as never,
      workflows: hubWorkflows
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
  laptopStore = new WorkflowStore(join(dir, 'laptop'))
  laptopChats = new ChatStore(join(dir, 'laptop'))
  const localArea = createWorkflowsHandlers(
    {
      chats: laptopChats,
      workflowStore: laptopStore,
      workflowRunner: { problems: async () => [], stopAllOf: async () => {} } as never,
      workflowScheduler: { rearm: async () => {} },
      workflowsChanged: () => {},
      hookUrl: (id: string) => `http://laptop/hooks/${id}`
    } as never,
    { capEngineCheck: undefined } as never
  )
  routed = hubWorkflowHandlers(localArea as never, { client, store: laptopStore })
  const running = new Set<string>()
  steps = new HubSteps({
    client,
    chats: laptopChats,
    // The agent's turn, faked: the message and a reply, stored as a real turn would be.
    submit: async (chatId, text, messageId) => {
      const items = await laptopChats.loadItems(chatId)
      await laptopChats.saveItems(chatId, [...items, { type: 'user', id: messageId, text, ts: 1 }])
      running.add(chatId)
      const finish = async () => {
        running.delete(chatId)
        await laptopChats.saveItems(chatId, [
          ...(await laptopChats.loadItems(chatId)),
          { type: 'assistant', id: `a-${messageId}`, text: `did: ${text}`, ts: 2 }
        ])
      }
      if (!holdTurn) return finish()
      await new Promise<void>((resolve) => {
        release = async () => {
          await finish()
          resolve()
        }
      })
    },
    running: (id) => running.has(id),
    stop: (id) => void stopped.push(id),
    freshFolder: async () => join(dir, 'fresh'),
    newId: () => `m${++ids}`,
    sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10)))
  })
})

afterEach(async () => {
  delete process.env['ZUMIBOT_TEST_PEER_HTTP']
  await rig.close()
  await hubPeers.flush()
  await laptopPeers.flush()
  await fs.rm(dir, { recursive: true, force: true })
})

const save = async (s: Step[], over: Partial<Workflow> = {}): Promise<Workflow> =>
  (await routed['workflows:save']!(input(s, over), {})) as Workflow
const hubRun = async (id: string): Promise<WorkflowRun> => (await hubStore.getRun(id))!

describe('hub workflows from a laptop', () => {
  it("saves on the hub in the hub's names and lists in the laptop's", async () => {
    const w = await save([agentStep('a', 'coder'), agentStep('b', 'reviewer@office')])
    expect(w.steps.map((s) => ('agent' in s ? s.agent : null))).toEqual([null, 'coder', 'reviewer@office'])
    const there = (await hubStore.get(w.id))!
    expect(there.steps.map((s) => ('agent' in s ? s.agent : null))).toEqual([null, 'coder@laptop', 'reviewer'])
    expect(await laptopStore.get(w.id)).toBeNull()
    const list = (await routed['workflows:list']!()) as WorkflowsSnapshot
    expect(list.workflows.map((x) => x.id)).toEqual([w.id])
  })

  it("refuses an agent the laptop didn't offer and a hub agent not shared with it", async () => {
    await expect(save([agentStep('a', 'secret')])).rejects.toThrow('laptop has no agent named secret')
    await expect(save([agentStep('a', 'secret@office')])).rejects.toThrow('secret is not shared with this server.')
  })

  it('checks a remote agent as offered, but never in a room or a Browser step', async () => {
    const w = await save([agentStep('a', 'coder')])
    expect(await routed['workflows:setEnabled']!(w.id, true)).toMatchObject({ enabled: true })
    const there = (await hubStore.get(w.id))!
    const room = { ...pos('r', 'R'), kind: 'room', members: ['coder@laptop', 'reviewer'], role: '', cwd: '', prompt: 'p' } as Step
    const browser = { ...pos('b', 'B'), kind: 'browser', agent: 'coder@laptop', actions: [] } as Step
    const problems = await hubRunner.problems({ ...there, steps: [...there.steps, room, browser] })
    expect(problems).toContainEqual({ stepId: 'r', text: "A room can only have this server's agents" })
    expect(problems.filter((p) => p.stepId === 'b').map((p) => p.text)).toContain(NO_BROWSER_TEXT)
    expect(problems.filter((p) => p.stepId === 'a')).toEqual([])
  })

  it('runs an Agent step of a laptop agent on the laptop and hands its reply on', async () => {
    const w = await save([agentStep('a', 'coder', 'first'), agentStep('b', 'coder', 'second: {{a.output}}')])
    const run = (await routed['workflows:run']!(w.id)) as WorkflowRunSummary
    await waitFor(async () => (await hubRun(run.id)).visits.some((v) => v.job), 'the job')
    const waiting = (await hubRun(run.id)).visits.find((v) => v.stepId === 'a')!
    expect(waiting).toMatchObject({ status: 'running', peer: 'laptop', job: { agent: 'coder@laptop', prompt: 'first' } })

    await steps.pull()
    await waitFor(async () => (await hubRun(run.id)).visits.some((v) => v.stepId === 'b' && v.job), 'the second job')
    const a = (await hubRun(run.id)).visits.find((v) => v.stepId === 'a')!
    expect(a).toMatchObject({ status: 'done', output: 'did: first', peer: 'laptop' })
    expect(a.job).toBeUndefined()
    // Its chat is the laptop's: the laptop reads it as its own, the hub as the laptop's.
    expect(await laptopChats.get(a.chatId!)).not.toBeNull()
    const seen = (await routed['workflows:getRun']!(run.id)) as WorkflowRun
    expect(seen.visits.find((v) => v.stepId === 'a')).toMatchObject({ chatId: a.chatId })
    expect(seen.visits.find((v) => v.stepId === 'a')!.peer).toBeUndefined()

    await steps.pull()
    await waitFor(async () => (await hubRun(run.id)).status === 'done', 'the run to end')
    const b = (await hubRun(run.id)).visits.find((v) => v.stepId === 'b')!
    expect(b.output).toMatch(/^did: second: /)
    expect(b.output).toContain('did: first')
  })

  it('stops the laptop turn when the run is stopped on the hub', async () => {
    holdTurn = true
    const w = await save([agentStep('a', 'coder')])
    const run = (await routed['workflows:run']!(w.id)) as WorkflowRunSummary
    await waitFor(async () => (await hubRun(run.id)).visits.some((v) => v.job), 'the job')
    await steps.pull()
    await waitFor(async () => !!(await hubRun(run.id)).visits[1]?.chatId, 'the chat to be reported')
    await waitFor(() => release !== null, 'the turn')
    await routed['workflows:stop']!(run.id)
    expect((await hubRun(run.id)).status).toBe('stopped')
    await steps.pull()
    expect(stopped).toEqual([(await hubRun(run.id)).visits[1]!.chatId])
    await release!()
  })

  it('fails a step it took but never started, after a restart', async () => {
    const w = await save([agentStep('a', 'coder')])
    const run = (await routed['workflows:run']!(w.id)) as WorkflowRunSummary
    await waitFor(async () => (await hubRun(run.id)).visits.some((v) => v.job), 'the job')
    // Taken by an earlier process that went down before it made the chat.
    const slot = (await hubRun(run.id)).visits.find((v) => v.job)!
    const res = await fetch(`${rig.base}/api/peer/workflows/take`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${await laptopPeers.tokenOf((await laptopPeers.outbound())[0]!.id)}`,
        'X-Peer-V': '1',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ v: 1, runId: run.id, slotId: slot.id })
    })
    expect(res.status).toBe(200)
    await steps.pull()
    await waitFor(async () => (await hubRun(run.id)).status === 'failed', 'the run to fail')
    expect((await hubRun(run.id)).visits.find((v) => v.id === slot.id)).toMatchObject({ error: 'Interrupted by a restart' })
  })

  it("keeps the laptop's own watch workflows here, and refuses /run-workflow for a hub one", async () => {
    const watch = {
      ...input([agentStep('a', 'coder')]),
      id: 'watch-1',
      enabled: false,
      nextRunAt: null,
      createdAt: 1,
      updatedAt: 1,
      watch: { agent: 'coder', chatId: 'c-9', createdAt: 1 }
    } as unknown as Workflow
    await laptopStore.put(watch)
    const list = (await routed['workflows:list']!()) as WorkflowsSnapshot
    expect(list.workflows.map((x) => x.id)).toEqual(['watch-1'])
    await routed['workflows:remove']!('watch-1')
    expect(await laptopStore.get('watch-1')).toBeNull()
    const chat = await laptopChats.create('coder', dir)
    await expect(routed['workflows:runFromChat']!(chat.id, 'Flow')).rejects.toThrow(HUB_RUN_FROM_CHAT)
  })

  it('goes back to its own workflows when the module is off', async () => {
    await save([agentStep('a', 'coder')])
    modules = { ...modules, workflows: false }
    expect(((await routed['workflows:list']!()) as WorkflowsSnapshot).workflows).toEqual([])
  })
})
