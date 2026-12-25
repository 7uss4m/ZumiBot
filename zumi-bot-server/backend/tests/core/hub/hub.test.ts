import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HUB_MODULES_DEFAULT } from '@zumibot/shared/hub'
import { statusOf, type TodoBoard, type TodoItem } from '@zumibot/shared/todos'
import type { AgentSummary } from '@zumibot/shared/types'
import { createLimiter } from '../../../src/auth/rateLimit'
import { AttachmentStore } from '../../../src/core/attachments/attachmentStore'
import { hubRoutedHandlers, RoutedTodos } from '../../../src/core/hub/hubBoard'
import { HubClient, hubText } from '../../../src/core/hub/hubClient'
import { HubOwner, PeerChatLinks } from '../../../src/core/hub/hubOwner'
import { HubWorker } from '../../../src/core/hub/hubWorker'
import { PeerStore } from '../../../src/core/peers/peerStore'
import { ChatStore } from '../../../src/core/store/chatStore'
import { TaskCards } from '../../../src/core/todos/taskCards'
import { TodoService } from '../../../src/core/todos/todoService'
import { scrubbedTodos } from '../../../src/core/vault/scrubBridges'
import { createPeerHandler } from '../../../src/http/peer'
import { createTodosHandlers } from '../../../src/rpc/handlers/todosHandlers'
import { allowGate, startRig, type Rig } from '../../http/helpers'

// A real hub (the peer routes, its board and its cards) and a laptop that uses it, over loopback HTTP.

const HUB_SID = 'a'.repeat(16)
const LAPTOP_SID = 'b'.repeat(16)
const OTHER_SID = 'c'.repeat(16)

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

let dir: string
let rig: Rig
let hubPeers: PeerStore
let laptopPeers: PeerStore
let hubTodos: TodoService
let owner: HubOwner
let client: HubClient
let laptopChats: ChatStore
let laptopFiles: AttachmentStore
let hubSent: [string, string][]
let laptopSent: [string, string, string[]][]
let laptopStopped: string[]
let laptopRunning: Set<string>
let localCalls: string[]
let routed: Record<string, (...args: unknown[]) => Promise<unknown>>
let laptopTodos: RoutedTodos
let worker: HubWorker
let laptopToken: string

async function pairInbound(sid: string, label: string, mine: boolean): Promise<string> {
  const { code } = await hubPeers.invite('https://hub.test', { agents: ['reviewer'], auto: false, mine })
  return (await hubPeers.redeem(code.split('#')[1]!, { serverId: sid, label }))!.token
}

beforeEach(async () => {
  process.env['ZUMIBOT_TEST_PEER_HTTP'] = '1'
  dir = await fs.mkdtemp(join(tmpdir(), 'zumibot-hub-'))
  hubSent = []
  laptopSent = []
  laptopRunning = new Set()
  laptopStopped = []
  localCalls = []
  let ids = 0
  // ---- The hub
  const hubChats = new ChatStore(join(dir, 'hub'))
  const hubFiles = new AttachmentStore(join(dir, 'hub', 'attachments'), randomUUID)
  const links = new PeerChatLinks()
  hubPeers = new PeerStore({ file: join(dir, 'hub-peers.json'), vault: fakeVault(), random: random('h') })
  await hubPeers.load()
  hubTodos = new TodoService({
    store: {
      get: async (id) => (await hubChats.get(id)) ?? links.meta(id),
      loadBoard: () => hubChats.loadBoard(),
      updateBoard: (fn) => hubChats.updateBoard(fn)
    },
    files: hubFiles,
    now: () => Date.now(),
    newId: () => `h${++ids}`,
    onChanged: () => owner?.changed()
  })
  const cards = new TaskCards({
    store: hubChats,
    todos: hubTodos,
    files: hubFiles,
    submit: async (chatId, text) => void hubSent.push([chatId, text]),
    running: () => false,
    stop: () => {},
    agents: async () => [agent('reviewer')],
    isFolder: async () => true,
    isolatedTop: async () => null,
    place: async (_a, cwd) => ({ cwd }),
    rememberFolder: async () => {},
    push: () => {},
    now: () => Date.now(),
    peerAgent: async (a) => owner.peerAgent(await hubPeers.inboundList(), a)
  })
  // As rpc/handlers/context.ts wires it: the agents' assign and move are the board's own.
  hubTodos.setAgentCards({
    assign: (id, assignee, folder) => cards.assign(id, assignee, folder),
    move: (id, status) => cards.move(id, status),
    folderOf: async (a) =>
      a.includes('@') ? (owner.offeredBy(await hubPeers.inboundList()).find((x) => x.name === a)?.folder ?? null) : '/hub/work',
    handles: async () => ['reviewer', ...owner.offeredBy(await hubPeers.inboundList()).map((x) => x.name)]
  })
  const area = createTodosHandlers({ todos: hubTodos } as never, { taskCards: cards, commentAsks: {} as never, attemptSets: {} as never })
  owner = new HubOwner(
    {
      todos: hubTodos,
      call: async (m, args) => area[m]!(...args),
      agents: async () => [agent('reviewer'), agent('secret')],
      folderOf: async () => '/hub/work',
      links
    },
    'boot-1'
  )
  const handler = createPeerHandler({
    store: hubPeers,
    registry: {} as never,
    bootId: 'boot-1',
    agents: async () => [agent('reviewer')],
    mode: 'vps',
    limiter: createLimiter({ now: Date.now }),
    hub: { owner, files: hubFiles }
  })
  rig = await startRig({ gate: allowGate(true), peer: handler })
  laptopToken = await pairInbound(LAPTOP_SID, 'laptop', true)
  // ---- The laptop
  laptopPeers = new PeerStore({ file: join(dir, 'laptop-peers.json'), vault: fakeVault(), random: random('l'), ownerAllowed: false })
  await laptopPeers.load()
  await laptopPeers.addOutbound({ serverId: HUB_SID, label: 'office', url: rig.base, token: laptopToken, agents: [], mine: true })
  await laptopPeers.setHub({ peerId: HUB_SID, modules: { ...HUB_MODULES_DEFAULT } })
  client = new HubClient({ store: laptopPeers, retryMs: [1, 1, 1] })
  laptopChats = new ChatStore(join(dir, 'laptop'))
  laptopFiles = new AttachmentStore(join(dir, 'laptop', 'attachments'), randomUUID)
  const local = new Proxy({} as Record<string, (...args: unknown[]) => Promise<unknown>>, {
    get: (_t, k: string) => async () => void localCalls.push(k)
  })
  routed = hubRoutedHandlers({ ...Object.fromEntries(Object.keys(area).map((k) => [k, local[k]!])) }, { client, files: laptopFiles })
  const laptopLocal = new TodoService({
    store: laptopChats,
    now: () => Date.now(),
    newId: () => `l${++ids}`,
    onChanged: () => {}
  })
  laptopTodos = new RoutedTodos({
    local: laptopLocal,
    client,
    chat: (id) => laptopChats.get(id),
    files: laptopFiles,
    getFiles: (c, i, f, item) => laptopLocal.agentGetFiles(c, i, f, item)
  })
  worker = new HubWorker({
    client,
    chats: laptopChats,
    agents: async () => [agent('coder')],
    folderOf: async () => '/laptop/work',
    isFolder: async () => true,
    place: async (_a, cwd) => ({ cwd }),
    submit: async (chatId, text, staged) => void laptopSent.push([chatId, text, staged]),
    running: (id) => laptopRunning.has(id),
    stop: (id) => void laptopStopped.push(id),
    push: () => {},
    files: laptopFiles,
    changed: () => {},
    now: () => Date.now()
  })
})

afterEach(async () => {
  worker.close()
  delete process.env['ZUMIBOT_TEST_PEER_HTTP']
  await rig.close()
  await hubPeers.flush()
  await laptopPeers.flush()
  await fs.rm(dir, { recursive: true, force: true })
})

const hubCard = async (id: string): Promise<TodoItem> => hubTodos.card(id)
const firstOpen = async (): Promise<TodoItem> => (await hubTodos.board()).open[0]!

describe('the hub API', () => {
  it('tells a mine peer what it serves and the label it holds it under', async () => {
    expect(await client.check()).toBe('ok')
    expect(await client.youAre()).toEqual({ label: 'office', you: 'laptop' })
  })

  it('does not exist for a peer not marked mine', async () => {
    await hubPeers.updateInbound(LAPTOP_SID, { mine: false })
    expect(await client.check()).toBe('notMine')
    await expect(client.call('board', [])).rejects.toThrow(hubText.notMine('office'))
    expect(client.status().state).toBe('notMine')
  })

  it('reads revoked once the hub removed this server', async () => {
    await hubPeers.removeInbound(LAPTOP_SID)
    await expect(client.call('board', [])).rejects.toThrow(hubText.revoked('office'))
    expect(client.status().state).toBe('revoked')
    expect((await laptopPeers.outbound())[0]!.state).toBe('revoked')
  })

  it('refuses a method off the allowlist and passes the hub refusal sentence back', async () => {
    await expect(client.call('setNightAttempts', ['x', null, null])).rejects.toThrow('The hub refused that request.')
    await routed['todos:add']!('Buy milk', null)
    const id = (await firstOpen()).id
    await expect(client.call('move', [id, 'todo'])).rejects.toThrow('Assign it to you or an agent first.')
  })

  it('wakes a held long-poll on a board change', async () => {
    const first = await client.changes(-1, new AbortController().signal)
    const held = client.changes(first.tick, new AbortController().signal)
    await hubTodos.userAdd('Something new')
    const next = await held
    expect(next.tick).toBeGreaterThan(first.tick)
    expect(next.bootId).toBe('boot-1')
  })
})

describe("the laptop's board on the hub", () => {
  it('sends the board methods to the hub and maps names, never touching the local board', async () => {
    await routed['todos:add']!('Buy milk', null)
    const board = (await routed['todos:board']!()) as TodoBoard
    expect(board.open.map((i) => i.text)).toEqual(['Buy milk'])
    expect(localCalls).toEqual([])
  })

  it('goes back to the local board when the hub is cleared, and refuses what only runs on the hub', async () => {
    await expect(routed['attempts:start']!('x', [], null)).rejects.toThrow('runs on the hub (office)')
    await laptopPeers.setHub(null)
    await routed['todos:board']!()
    expect(localCalls).toEqual(['todos:board'])
  })

  it('gives a card to a hub agent, which starts on the hub', async () => {
    await routed['todos:add']!('Review the PR', null)
    const id = (await firstOpen()).id
    await routed['todos:assign']!(id, 'reviewer@office', '/hub/work')
    expect((await hubCard(id)).assignee).toBe('reviewer')
    await routed['todos:move']!(id, 'todo')
    expect(hubSent).toHaveLength(1)
    expect(hubSent[0]![1]).toContain('Task: Review the PR')
    const board = (await routed['todos:board']!()) as TodoBoard
    expect(board.open[0]!.assignee).toBe('reviewer@office')
  })

  it('lists only the hub agents exposed to this server, with their folder', async () => {
    expect(await client.assignees()).toEqual([{ name: 'reviewer', color: 'blue', icon: null, folder: '/hub/work' }])
  })

  it('stages a file on the hub, attaches it and reads it back', async () => {
    await routed['todos:add']!('With a picture', null)
    const id = (await firstOpen()).id
    const staged = await laptopFiles.stageBytes('shot.txt', Buffer.from('hello'))
    if (!staged.ok) throw new Error('stage failed')
    await routed['todos:edit']!(id, { addFiles: [staged.attachment.id] })
    const f = (await hubCard(id)).files![0]!
    expect(f.name).toBe('shot.txt')
    expect((await client.file(f.id))!.bytes.toString()).toBe('hello')
  })
})

describe("the laptop's agents on the hub board", () => {
  it("adds as `name@laptop` from the laptop chat, and the turn's touch comes back", async () => {
    const out = await laptopTodos.agentAdd('chat-1', 'coder', 'turn-1', 'Plan', [{ text: 'Write tests' }])
    expect(out).toContain('Write tests')
    const i = await firstOpen()
    expect(i).toMatchObject({ addedBy: 'coder@laptop', from: { chatId: 'chat-1' } })
    expect(laptopTodos.touch('turn-1')).toMatchObject({ added: 1 })
    // The chat's own panel reads it back through the hub.
    expect(((await routed['todos:list']!('chat-1')) as { items: TodoItem[] }).items.map((x) => x.addedBy)).toEqual(['coder'])
    laptopTodos.endTurn('turn-1')
    expect(laptopTodos.touch('turn-1')).toBeNull()
  })

  it('sets priority on the hub board through the laptop wiring (vault scrub, routing, hub re-parse)', async () => {
    // The laptop's bridge is the scrubbed wrapper around RoutedTodos, as in wiring/todos.ts.
    const bridge = scrubbedTodos(laptopTodos, () => new Map([['SECRET-1', '[vault: K]']]))
    await bridge.agentAdd('chat-1', 'coder', 'turn-1', 'Plan', [{ text: 'Ship it', priority: 'high' }])
    const i = await firstOpen()
    expect(i.priority).toBe('high')
    await bridge.agentEdit('chat-1', 'coder', 'turn-2', [{ id: i.id, text: 'Ship it SECRET-1', priority: 'urgent' }])
    expect(await firstOpen()).toMatchObject({ text: 'Ship it [vault: K]', priority: 'urgent' })
    expect(await bridge.agentList('chat-1', 'coder')).toContain('Ship it [vault: K] (priority urgent; by coder@laptop;')
    await bridge.agentEdit('chat-1', 'coder', 'turn-3', [{ id: i.id, priority: null }])
    expect((await firstOpen()).priority).toBeUndefined()
  })

  it('reads the note from the hub, and a hub that does not answer only costs the note', async () => {
    await hubTodos.userAdd('On the hub')
    expect((await laptopTodos.note('chat-1', 'coder', { force: true, asked: false })).text).toContain('On the hub')
    await rig.close()
    expect(await laptopTodos.note('chat-1', 'coder', { force: true, asked: false })).toEqual({ text: null, rev: -1 })
    rig = await startRig({ gate: allowGate(true) })
  })
})

describe("the laptop's agents assign and move hub cards (vault scrub, routing, hub re-parse)", () => {
  const bridge = () => scrubbedTodos(laptopTodos, () => new Map([['SECRET-1', '[vault: K]']]))

  it('adds a card for a laptop agent, moves it to To do, and the laptop starts it on its next pull', async () => {
    await worker.offer()
    const out = await bridge().agentAdd('chat-1', 'lead', 't1', 'Plan', [{ text: 'Fix the build', assignee: 'coder@laptop' }])
    expect(out).toContain('Added 1 to-do.')
    const id = (await firstOpen()).id
    // The laptop agent's own folder, as it offered it.
    expect(await hubCard(id)).toMatchObject({ assignee: 'coder@laptop', folder: '/laptop/work' })
    expect(statusOf(await hubCard(id))).toBe('new')
    expect(await bridge().agentEdit('chat-1', 'lead', 't2', [{ id, status: 'todo' }])).toContain('Edited 1 to-do.')
    expect((await hubCard(id)).status).toBe('todo')
    expect(hubSent).toEqual([])
    await worker.pull()
    expect(laptopSent).toHaveLength(1)
    expect(laptopSent[0]![1]).toContain('Fix the build')
    expect(await bridge().agentList('chat-1', 'lead')).toContain('(by lead@laptop; for coder@laptop; To do)')
  })

  it('gives a card to a hub agent named as the laptop names it, and To do starts it on the hub at once', async () => {
    await hubTodos.userAdd('Review it')
    const id = (await firstOpen()).id
    const out = await bridge().agentEdit('chat-1', 'lead', 't1', [{ id, assignee: 'reviewer@office', status: 'todo', priority: 'high' }])
    expect(out).toContain('Edited 1 to-do.')
    expect(await hubCard(id)).toMatchObject({ assignee: 'reviewer', folder: '/hub/work', priority: 'high' })
    expect(hubSent).toHaveLength(1)
    // A second To do while the agent already started sends nothing more.
    await bridge().agentEdit('chat-1', 'lead', 't2', [{ id, status: 'todo' }])
    expect(hubSent).toHaveLength(1)
    // Back to nobody, then New.
    await bridge().agentEdit('chat-1', 'lead', 't3', [{ id, assignee: null, status: 'new' }])
    expect((await hubCard(id)).assignee).toBeUndefined()
  })

  it('refuses an unknown handle with the valid ones, and To do without an assignee', async () => {
    await worker.offer()
    await hubTodos.userAdd('Who does it')
    const id = (await firstOpen()).id
    const out = await bridge().agentEdit('chat-1', 'lead', 't1', [{ id, assignee: 'ghost' }])
    expect(out).toContain('Edited nothing.')
    expect(out).toContain('No agent named ghost. Valid assignees: user, reviewer, coder@laptop')
    expect(await bridge().agentEdit('chat-1', 'lead', 't2', [{ id, status: 'todo' }])).toContain('Assign it to you or an agent first.')
    const add = await bridge().agentAdd('chat-1', 'lead', 't3', 'Plan', [{ text: 'Nobody', assignee: 'ghost@laptop' }])
    expect(add).toContain('Added but not assigned: Nobody (laptop has no agent named ghost')
  })
})

describe('a card given to a laptop agent', () => {
  async function laptopCard(): Promise<string> {
    await worker.offer()
    await routed['todos:add']!('Fix the build', null)
    const id = (await firstOpen()).id
    await routed['todos:assign']!(id, 'coder', '/laptop/work')
    return id
  }

  it('is refused until the laptop offered that agent', async () => {
    await routed['todos:add']!('Fix the build', null)
    const id = (await firstOpen()).id
    await expect(routed['todos:assign']!(id, 'coder', '/laptop/work')).rejects.toThrow('has not said which agents it offers')
  })

  it('waits in To do on the hub, and the laptop starts it on its next pull', async () => {
    const id = await laptopCard()
    expect((await hubCard(id)).assignee).toBe('coder@laptop')
    await routed['todos:move']!(id, 'todo')
    expect(hubSent).toEqual([])
    expect((await hubCard(id)).status).toBe('todo')
    await worker.pull()
    const card = await hubCard(id)
    expect(card.task).toMatchObject({ agent: 'coder@laptop', peer: LAPTOP_SID })
    const chat = await laptopChats.get(card.task!.chatId)
    expect(chat).toMatchObject({ agentName: 'coder', cwd: '/laptop/work', task: { todoId: id } })
    expect(laptopSent).toHaveLength(1)
    expect(laptopSent[0]![1]).toContain('Task: Fix the build')
    // A second pull starts nothing more.
    await worker.pull()
    expect(laptopSent).toHaveLength(1)
  })

  it("moves with the laptop chat's turns, asks through the card, and takes the answer back", async () => {
    const id = await laptopCard()
    await routed['todos:move']!(id, 'todo')
    await worker.pull()
    const chatId = (await hubCard(id)).task!.chatId
    const inFlight = { ...(await laptopChats.get(chatId))!, inFlight: true }
    laptopRunning.add(chatId)
    worker.chatPush({ chatId, kind: 'meta', meta: inFlight })
    await expect.poll(async () => (await hubCard(id)).status).toBe('progress')
    laptopRunning.delete(chatId)
    // ask_user from the task chat finds its card through the link the laptop sends.
    await laptopTodos.agentAskUser(chatId, 'coder', 'turn-9', [{ text: 'Which branch?' }])
    const asked = await hubCard(id)
    expect(asked.status).toBe('blocked')
    expect(asked.questions![0]).toMatchObject({ text: 'Which branch?', by: 'coder@laptop' })
    worker.turnEnded({ chatId, outcome: 'ok' })
    // The answer on the hub is held for the laptop, which takes it into the chat and acks it.
    await routed['todos:answer']!(id, [{ id: asked.questions![0]!.id, text: 'main' }])
    expect((await hubCard(id)).outbox).toHaveLength(1)
    await worker.pull()
    expect(laptopSent.at(-1)![1]).toContain('main')
    expect((await hubCard(id)).outbox).toBeUndefined()
    worker.turnEnded({ chatId, outcome: 'ok' })
    await expect.poll(async () => (await hubCard(id)).status).toBe('review')
    // A meta snapshot pushed after the turn ended does not pull the card back to In progress.
    worker.chatPush({ chatId, kind: 'meta', meta: inFlight })
    await new Promise((r) => setTimeout(r, 100))
    expect((await hubCard(id)).status).toBe('review')
  })

  it('stops its chat when moved back to New on the hub', async () => {
    const id = await laptopCard()
    await routed['todos:move']!(id, 'todo')
    await worker.pull()
    const chatId = (await hubCard(id)).task!.chatId
    const running = new HubWorker({ ...(worker as unknown as { d: ConstructorParameters<typeof HubWorker>[0] }).d, running: () => true })
    await routed['todos:move']!(id, 'new')
    await running.pull()
    expect(laptopStopped).toEqual([chatId])
  })

  it("never lets another server move the laptop's card", async () => {
    const id = await laptopCard()
    await routed['todos:move']!(id, 'todo')
    await worker.pull()
    const chatId = (await hubCard(id)).task!.chatId
    const otherToken = await pairInbound(OTHER_SID, 'other', true)
    const r = await fetch(`${rig.base}/api/peer/todos/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherToken}` },
      body: JSON.stringify({ v: 1, event: 'ended', todoId: id, chatId, outcome: 'ok' })
    })
    expect(r.status).toBe(200)
    expect((await hubCard(id)).status).toBe('todo')
  })
})
