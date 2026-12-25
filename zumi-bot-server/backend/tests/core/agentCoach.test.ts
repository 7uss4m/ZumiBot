import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { COACH_DEDUPE_MS, COACH_PENDING_MAX, emptyCoachFile, type CoachProposal } from '@zumibot/shared/coach'
import { emptyRatingsFile, type RatingsFile, type ReplyRating } from '@zumibot/shared/ratings'
import type { AgentSummary, ChatItem, ChatMeta } from '@zumibot/shared/types'
import {
  AgentCoach,
  COACH_CHATS_PER_SWEEP,
  COACH_FIRST_SWEEP_MS,
  COACH_QUIET_MS,
  COACH_SWEEP_MS,
  type AgentCoachDeps
} from '../../src/core/coach/agentCoach'
import { CoachStore } from '../../src/core/coach/coachStore'
import type { CoachInput, CoachLesson } from '../../src/core/coach/coachCall'

const MIN = 60_000

let dir: string
let home: string
let repo: string
let store: CoachStore
let ratingsFile: RatingsFile
let now: number
let metas: Map<string, ChatMeta>
let itemsOf: Map<string, ChatItem[]>
let agentList: AgentSummary[]
let files: Record<string, string>
let memoryIndexes: Record<string, string | null>
let running: Set<string>
let changed: ReturnType<typeof vi.fn<() => void>>
let read: ReturnType<typeof vi.fn<(chatId: string, input: CoachInput, signal: AbortSignal) => Promise<CoachLesson[] | null>>>
let coaches: AgentCoach[]

const fileText = (name: string, extra = '', body = 'Be helpful.\n'): string => `---\nname: ${name}\ndescription: d\n${extra}---\n${body}`

function agent(name: string, o: Partial<AgentSummary> = {}, body?: string): AgentSummary {
  const a: AgentSummary = {
    filePath: `/agents/${name}.md`,
    name,
    description: '',
    color: null,
    icon: null,
    error: null,
    builtIn: false,
    ...o
  }
  files[a.filePath] = fileText(name, '', body)
  return a
}

const lesson = (o: Partial<CoachLesson> = {}): CoachLesson => ({
  agent: 'builder',
  quote: 'use pnpm',
  rule: 'Use pnpm.',
  target: 'project',
  replace: '',
  ...o
})

const U = (id: string, text: string, ts: number, extra: Partial<Extract<ChatItem, { type: 'user' }>> = {}): ChatItem => ({
  type: 'user',
  id,
  text,
  ts,
  ...extra
})
const A = (id: string, text: string, ts: number, agentName?: string): ChatItem => ({
  type: 'assistant',
  id,
  text,
  ts,
  ...(agentName ? { agent: agentName } : {})
})

// A chat quiet for `quiet` minutes whose last message corrects the agent.
function addChat(o: { id?: string; quiet?: number; meta?: Partial<ChatMeta>; items?: ChatItem[] } = {}): ChatMeta {
  const id = o.id ?? 'c1'
  const updatedAt = now - (o.quiet ?? 16) * MIN
  const t = updatedAt - 5000
  const meta: ChatMeta = {
    id,
    agentName: 'builder',
    sessionId: null,
    cwd: repo,
    title: 'Fix login',
    createdAt: 0,
    updatedAt,
    inFlight: false,
    ...o.meta
  }
  metas.set(id, meta)
  itemsOf.set(id, o.items ?? [U('u0', 'fix the login', t - 2), A('a1', 'Done, used npm.', t - 1), U('u2', 'no, use pnpm here', t)])
  return meta
}

const seed = (agents: Record<string, { on: boolean; since: number }>): Promise<unknown> => store.mutate((f) => ({ ...f, agents }))
const proposals = async (): Promise<CoachProposal[]> => (await store.read()).proposals
const pending = (n: number, o: Partial<CoachProposal> = {}): CoachProposal => ({
  id: `p${n}`,
  chatId: 'x',
  chatTitle: '',
  agent: 'builder',
  quote: 'q',
  rule: `Rule number ${n}.`,
  target: 'agent',
  scope: 'builder',
  createdAt: now - 1000,
  status: 'pending',
  updatedAt: now - 1000,
  ...o
})

function make(over: Partial<AgentCoachDeps> = {}): AgentCoach {
  const c = new AgentCoach({
    store,
    ratings: { read: async () => structuredClone(ratingsFile) },
    chats: {
      list: async () => [...metas.values()],
      get: async (id) => metas.get(id) ?? null,
      loadItems: async (id) => itemsOf.get(id) ?? [],
      // As ChatStore's: the patch is read against the meta as it is when the write runs, and updatedAt stays.
      patchInPlace: async (id, fn) => {
        const cur = metas.get(id)
        if (!cur) return null
        const patch = fn(cur)
        if (!patch) return null
        const next = { ...cur, ...patch, updatedAt: cur.updatedAt }
        metas.set(id, next)
        return next
      }
    },
    agents: async () => agentList,
    readAgent: async (p) => files[p],
    memoryIndex: async (name) => memoryIndexes[name] ?? null,
    running: (id) => running.has(id),
    read,
    changed,
    home,
    claudeDir: join(home, '.claude'),
    now: () => now,
    ...over
  })
  coaches.push(c)
  return c
}

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-agentcoach-'))
  home = join(dir, 'home')
  repo = join(dir, 'repo')
  await fs.mkdir(home, { recursive: true })
  await fs.mkdir(join(repo, '.git'), { recursive: true })
  now = 10_000_000
  store = new CoachStore(join(dir, 'coach.json'), () => now)
  ratingsFile = emptyRatingsFile()
  metas = new Map()
  itemsOf = new Map()
  files = {}
  memoryIndexes = {}
  running = new Set()
  agentList = [agent('builder')]
  changed = vi.fn()
  read = vi.fn(async () => [lesson()])
  coaches = []
  await seed({ builder: { on: true, since: 0 } })
})

afterEach(async () => {
  for (const c of coaches) c.close()
  vi.useRealTimers()
  await fs.rm(dir, { recursive: true, force: true })
})

test('checks a chat quiet for 15 minutes and stores a proposal', async () => {
  const meta = addChat()
  await make().sweep()
  expect(read).toHaveBeenCalledTimes(1)
  const input = read.mock.calls[0][1]
  expect(input.corrections).toEqual([{ agent: 'builder', speaker: 'Builder', reply: 'Done, used npm.', message: 'no, use pnpm here' }])
  expect(input.agents.map((a) => a.name)).toEqual(['builder'])
  expect(input.agents[0].instructions).toBe('Be helpful.\n')
  expect(input.agents[0].memoryIndex).toBeNull()
  const ps = await proposals()
  expect(ps).toHaveLength(1)
  expect(ps[0]).toMatchObject({
    chatId: 'c1',
    chatTitle: 'Fix login',
    agent: 'builder',
    quote: 'use pnpm',
    rule: 'Use pnpm.',
    target: 'project',
    scope: join(repo, 'CLAUDE.md'),
    projectPath: join(repo, 'CLAUDE.md'),
    status: 'pending',
    createdAt: now,
    updatedAt: now
  })
  expect(ps[0].replace).toBeUndefined()
  expect(typeof ps[0].id).toBe('string')
  expect(metas.get('c1')!.coach).toEqual({ after: 'u2', at: meta.updatedAt })
  expect(changed).toHaveBeenCalledTimes(1)
})

test('skips a chat quiet for 14 minutes', async () => {
  addChat({ quiet: 14 })
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
  expect(metas.get('c1')!.coach).toBeUndefined()
  expect(COACH_QUIET_MS).toBe(15 * MIN)
})

test('skips a running chat', async () => {
  addChat()
  running.add('c1')
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('skips an in-flight or paused chat', async () => {
  addChat({ id: 'a', meta: { inFlight: true } })
  addChat({ id: 'b', meta: { pause: 'paused' as never } })
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test.each([
  ['asked', { asked: { agent: 'x', chatId: 'y' } }],
  ['workflow', { workflow: {} }],
  ['workflowTest', { workflowTest: 'wf' }],
  ['attempt', { attempt: {} }],
  // A website visitor's words are not the owner's: no lesson is drawn from them.
  ['embed', { embed: { embedId: 'e', visitorId: 'v' } }]
])('skips an %s chat', async (_n, meta) => {
  addChat({ meta: meta as Partial<ChatMeta> })
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('skips a chat whose updatedAt is not past its marker', async () => {
  const meta = addChat()
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt } })
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('makes no call when no message passes the gate, but moves the marker', async () => {
  const meta = addChat({ items: [U('u0', 'fix the login', 1), A('a1', 'Done.', 2), U('u2', 'thanks, looks good', 3)] })
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
  expect(metas.get('c1')!.coach).toEqual({ after: 'u2', at: meta.updatedAt })
})

test('a first message and routine, workflow, run and agent messages are never corrections', async () => {
  const t = now - 20 * MIN
  addChat({
    items: [
      U('u0', 'no, never do that', t),
      A('a1', 'ok', t + 1),
      U('u2', 'stop it', t + 2, { auto: true }),
      U('u3', 'stop it', t + 3, { from: 'other' }),
      U('u4', 'stop it', t + 4, { workflowSent: {} as never }),
      U('u5', 'stop it', t + 5, { run: {} as never })
    ]
  })
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('reads only the messages after the marker, all when the marker item is gone', async () => {
  const t = now - 20 * MIN
  const items = [
    U('u0', 'no, stop', t),
    A('a1', 'ok', t + 1),
    U('u2', 'never again', t + 2),
    A('a3', 'sorry', t + 3),
    U('u4', 'always use pnpm', t + 4)
  ]
  const meta = addChat({ items })
  metas.set('c1', { ...meta, updatedAt: now - 16 * MIN, coach: { after: 'u2', at: 1 } })
  await make().sweep()
  expect(read.mock.calls[0][1].corrections.map((c) => c.message)).toEqual(['always use pnpm'])
  expect(read.mock.calls[0][1].corrections[0].reply).toBe('sorry')
  read.mockClear()
  metas.set('c1', { ...metas.get('c1')!, coach: { after: 'gone', at: 1 } })
  await make().sweep()
  expect(read.mock.calls[0][1].corrections.map((c) => c.message)).toEqual(['never again', 'always use pnpm'])
})

test('a hidden marker item reads only the items newer than the marker time, never the whole chat again', async () => {
  const t = now - 60 * MIN
  const items = [
    U('u0', 'no, stop', t),
    A('a1', 'ok', t + 1),
    U('u2', 'never again', t + 2),
    A('a3', 'sorry', t + 3),
    U('u4', 'always use pnpm', t + 10),
    A('a5', 'ok', t + 11),
    U('u6', 'no, use yarn', t + 20)
  ]
  const meta = addChat({ items })
  metas.set('c1', { ...meta, coach: { after: 'hidden-by-an-edit', at: t + 5 } })
  await make().sweep()
  expect(read.mock.calls[0][1].corrections.map((c) => c.message)).toEqual(['always use pnpm', 'no, use yarn'])
  expect(metas.get('c1')!.coach?.after).toBe('u6')
  // Nothing newer than the marker time: no call at all.
  read.mockClear()
  metas.set('c1', { ...metas.get('c1')!, coach: { after: 'hidden-again', at: t + 30 }, updatedAt: now - 16 * MIN })
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('sends the newest 6 corrections, oldest first', async () => {
  const t = now - 60 * MIN
  const items: ChatItem[] = [A('a0', 'hi', t)]
  for (let i = 1; i <= 8; i++) items.push(U(`u${i}`, `never do ${i}`, t + i * 2), A(`a${i}`, `reply ${i}`, t + i * 2 + 1))
  addChat({ items })
  await make().sweep()
  expect(read.mock.calls[0][1].corrections.map((c) => c.message)).toEqual([3, 4, 5, 6, 7, 8].map((i) => `never do ${i}`))
})

test("ignores messages older than the agent's since", async () => {
  const meta = addChat()
  await seed({ builder: { on: true, since: meta.updatedAt + 1 } })
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('an agent switched back on starts from now', async () => {
  const meta = addChat()
  const t0 = now
  agentList = [agent('builder', { coach: false })]
  const c = make()
  await c.sweep() // off: nothing is read, the switch is recorded
  expect(read).not.toHaveBeenCalled()
  expect((await store.read()).agents.builder).toEqual({ on: false, since: 0 })
  agentList = [agent('builder')]
  await c.sweep() // on again: the old correction is before `since`
  expect(read).not.toHaveBeenCalled()
  expect((await store.read()).agents.builder).toEqual({ on: true, since: t0 })
  // A later correction counts, the old one still does not.
  now = t0 + 30 * MIN
  const items = itemsOf.get('c1')!
  items.push(A('a3', 'again npm', t0 + 3 * MIN), U('u4', 'never npm', t0 + 4 * MIN))
  metas.set('c1', { ...meta, updatedAt: t0 + 4 * MIN })
  await c.sweep()
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0][1].corrections.map((x) => x.message)).toEqual(['never npm'])
})

test('a new agent is recorded from now', async () => {
  agentList = [agent('builder'), agent('fresh')]
  await make().sweep()
  expect((await store.read()).agents.fresh).toEqual({ on: true, since: now })
})

test('makes no call when every agent in the chat has coaching off', async () => {
  agentList = [agent('builder', { coach: false })]
  addChat()
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('makes no call for a chat whose agents are not coached while another agent is', async () => {
  agentList = [agent('builder', { coach: false }), agent('other')]
  addChat()
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

function room(members: string[], items: ChatItem[]): void {
  addChat({
    meta: { agentName: '', group: { members, sessions: {}, seen: {}, role: '', active: [], queue: [] } as never },
    items
  })
}

test("in a room, reads only corrections after a coached member's reply and drops lessons for an off member", async () => {
  agentList = [agent('builder'), agent('tester', { coach: false })]
  const t = now - 30 * MIN
  room(
    ['builder', 'tester'],
    [
      U('u0', 'go', t),
      A('a1', 'tests pass', t + 1, 'tester'),
      U('u2', 'no, use pnpm', t + 2),
      A('a3', 'built it', t + 3, 'builder'),
      U('u4', 'stop adding comments', t + 4)
    ]
  )
  read.mockResolvedValue([
    lesson({ agent: 'tester', quote: 'use pnpm', target: 'agent' }),
    lesson({ agent: 'builder', quote: 'adding comments', rule: 'Add no comments.', target: 'agent' })
  ])
  await make().sweep()
  const input = read.mock.calls[0][1]
  expect(input.agents.map((a) => a.name)).toEqual(['builder'])
  expect(input.corrections).toEqual([{ agent: 'builder', speaker: 'Builder', reply: 'built it', message: 'stop adding comments' }])
  const ps = await proposals()
  expect(ps.map((p) => [p.agent, p.rule, p.scope])).toEqual([['builder', 'Add no comments.', 'builder']])
})

test('in a room, a lesson goes only to the member whose reply the message corrected', async () => {
  agentList = [agent('builder'), agent('tester')]
  await seed({ builder: { on: true, since: 0 }, tester: { on: true, since: 0 } })
  const t = now - 30 * MIN
  room(
    ['builder', 'tester'],
    [U('u0', 'go', t), A('a1', 'removed the old filter', t + 1, 'builder'), U('u2', 'do not remove a feature we have now', t + 2)]
  )
  read.mockResolvedValue([
    lesson({ agent: 'tester', quote: 'do not remove a feature', rule: 'Keep features.', target: 'agent' }),
    lesson({ agent: 'builder', quote: 'do not remove a feature', rule: 'Keep existing features.', target: 'agent' })
  ])
  await make().sweep()
  const ps = await proposals()
  expect(ps.map((p) => [p.agent, p.rule])).toEqual([['builder', 'Keep existing features.']])
})

test('a room with every member off is never read', async () => {
  agentList = [agent('builder', { coach: false }), agent('tester', { coach: false })]
  room(['builder', 'tester'], [U('u0', 'go', 1), A('a1', 'x', 2, 'builder'), U('u2', 'stop', 3)])
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('drops a lesson whose quote is not in a user message', async () => {
  addChat()
  read.mockResolvedValue([lesson({ quote: 'always use yarn' })])
  await make().sweep()
  expect(await proposals()).toEqual([])
  expect(changed).not.toHaveBeenCalled()
  expect(metas.get('c1')!.coach?.after).toBe('u2')
})

test('the stored quote is the collapsed one, cut at 300 characters with an ellipsis', async () => {
  const long = 'never ' + 'x'.repeat(400)
  addChat({ items: [U('u0', 'x', 1), A('a1', 'y', 2), U('u2', `no,  ${long.slice(0, 200)}\n${long.slice(200)}`, 3)] })
  read.mockResolvedValue([lesson({ quote: ` ${long.slice(0, 200)} ${long.slice(200)} `, target: 'agent' })])
  await make().sweep()
  const q = (await proposals())[0].quote
  expect([...q]).toHaveLength(301)
  expect(q.endsWith('…')).toBe(true)
  expect(q.startsWith('never xxx')).toBe(true)
  expect(q).not.toContain('\n')
})

test('a quote matches across whitespace differences, and an empty quote is dropped', async () => {
  addChat({ items: [U('u0', 'x', 1), A('a1', 'y', 2), U('u2', 'no,  use\npnpm here', 3)] })
  read.mockResolvedValue([lesson({ quote: 'use pnpm', target: 'agent' }), lesson({ quote: '  ', rule: 'Other rule.' })])
  await make().sweep()
  expect((await proposals()).map((p) => p.quote)).toEqual(['use pnpm'])
})

test('drops a duplicate of a proposal of the same scope within 90 days, not one of another scope or an older one', async () => {
  addChat()
  const scope = join(repo, 'CLAUDE.md')
  await store.mutate((f) => ({
    ...f,
    proposals: [
      pending(1, { rule: 'use PNPM', scope, status: 'dismissed', target: 'project', decidedAt: now - 1000 }),
      pending(2, { rule: 'Use bun', scope: 'everyone', status: 'dismissed', decidedAt: now - 1000 })
    ]
  }))
  read.mockResolvedValue([
    lesson({ rule: 'Use pnpm.' }), // same scope, same normalized rule
    lesson({ rule: 'Use bun!' }), // 'everyone' scope has it, the project scope does not
    lesson({ rule: 'Use pnpm', target: 'agent' }) // another scope (the agent)
  ])
  await make().sweep()
  const ps = (await proposals()).filter((p) => p.id.length > 3)
  expect(ps.map((p) => [p.rule, p.scope])).toEqual([
    ['Use bun!', scope],
    ['Use pnpm', 'builder']
  ])
})

test('a proposal older than 90 days does not block', async () => {
  addChat()
  const scope = join(repo, 'CLAUDE.md')
  now += COACH_DEDUPE_MS
  // The chat moved with the clock: still quiet, the correction still new for `since` 0.
  metas.set('c1', { ...metas.get('c1')!, updatedAt: now - 16 * MIN })
  itemsOf.set('c1', [U('u0', 'x', now - 20 * MIN), A('a1', 'y', now - 19 * MIN), U('u2', 'no, use pnpm', now - 18 * MIN)])
  await store.mutate((f) => ({
    ...f,
    proposals: [
      pending(1, {
        rule: 'Use pnpm.',
        scope,
        status: 'dismissed',
        createdAt: now - COACH_DEDUPE_MS - 1,
        decidedAt: now - COACH_DEDUPE_MS - 1
      })
    ]
  }))
  // pruneCoach already drops the old one on write; the sweep must not be blocked by it either way.
  await make().sweep()
  expect((await proposals()).some((p) => p.status === 'pending' && p.rule === 'Use pnpm.')).toBe(true)
})

test('the prompt lists rules already proposed for the scopes involved, newest 30', async () => {
  addChat()
  const scope = join(repo, 'CLAUDE.md')
  const mine = Array.from({ length: 35 }, (_, i) =>
    pending(i, { rule: `Rule ${i}.`, createdAt: now - 1000 - i, status: 'dismissed', decidedAt: now - 1000 })
  )
  await store.mutate((f) => ({
    ...f,
    proposals: [
      ...mine,
      pending(100, { rule: 'Project rule.', scope, status: 'applied', decidedAt: now - 5 }),
      pending(101, { rule: 'Everyone rule.', scope: 'everyone', status: 'dismissed', decidedAt: now - 6 }),
      pending(102, { rule: 'Other agent rule.', scope: 'someone-else', status: 'dismissed', decidedAt: now - 7 })
    ]
  }))
  read.mockResolvedValue([])
  await make().sweep()
  const proposed = read.mock.calls[0][1].proposed
  expect(proposed).toHaveLength(30)
  expect(proposed).toContain('project rule')
  expect(proposed).toContain('everyone rule')
  expect(proposed).not.toContain('other agent rule')
  expect(proposed).not.toContain('rule 34')
})

test('drops a lesson for Zumi Bot or an AG-UI agent', async () => {
  agentList = [agent('builder'), agent('zumi-bot', { builtIn: true }), agent('remote', { provider: 'ag-ui' })]
  const t = now - 30 * MIN
  room(['builder', 'zumi-bot', 'remote'], [U('u0', 'go', t), A('a1', 'x', t + 1, 'builder'), U('u2', 'always use pnpm', t + 2)])
  read.mockResolvedValue([
    lesson({ agent: 'zumi-bot', quote: 'use pnpm', target: 'agent' }),
    lesson({ agent: 'remote', quote: 'use pnpm', target: 'agent' })
  ])
  await make().sweep()
  expect(read.mock.calls[0][1].agents.map((a) => a.name)).toEqual(['builder'])
  expect(await proposals()).toEqual([])
})

test('drops a lesson for an agent that is not in the chat', async () => {
  agentList = [agent('builder'), agent('stranger')]
  addChat()
  read.mockResolvedValue([lesson({ agent: 'stranger' })])
  await make().sweep()
  expect(await proposals()).toEqual([])
})

test.each([['# Heading'], ['- bullet'], ['two\nlines'], ['x'.repeat(201)], ['  ']])('drops a rule with a problem: %j', async (rule) => {
  addChat()
  read.mockResolvedValue([lesson({ rule })])
  await make().sweep()
  expect(await proposals()).toEqual([])
})

test('stores the rule trimmed', async () => {
  addChat()
  read.mockResolvedValue([lesson({ rule: '  Use pnpm.  ' })])
  await make().sweep()
  expect((await proposals())[0].rule).toBe('Use pnpm.')
})

test('a Codex agent lesson for project becomes agent', async () => {
  agentList = [agent('coder', { provider: 'codex' })]
  addChat({ meta: { agentName: 'coder' } })
  await seed({ coder: { on: true, since: 0 } })
  read.mockResolvedValue([lesson({ agent: 'coder', target: 'project' })])
  await make().sweep()
  const [p] = await proposals()
  expect(p).toMatchObject({ agent: 'coder', target: 'agent', scope: 'coder', projectPath: join(repo, 'CLAUDE.md') })
  expect(read.mock.calls[0][1].agents[0].claude).toBe(false)
})

test('a memory target without memory: user becomes agent; with it, stays memory', async () => {
  addChat()
  read.mockResolvedValue([lesson({ target: 'memory' })])
  await make().sweep()
  expect(read.mock.calls[0][1].agents[0].memoryIndex).toBeNull()
  expect((await proposals())[0]).toMatchObject({ target: 'agent', scope: 'builder' })

  await store.mutate((f) => ({ ...f, proposals: [] }))
  agentList = [agent('builder', { memory: 'user' })]
  memoryIndexes = { builder: '- [a](a.md) one' }
  metas.set('c1', { ...metas.get('c1')!, coach: undefined })
  await make().sweep()
  expect(read.mock.calls[1][1].agents[0].memoryIndex).toBe('- [a](a.md) one')
  expect((await proposals())[0]).toMatchObject({ target: 'memory', scope: 'builder' })
})

test('a memory: user agent with no MEMORY.md gets an empty index, not null', async () => {
  agentList = [agent('builder', { memory: 'user' })]
  addChat()
  read.mockResolvedValue([])
  await make().sweep()
  expect(read.mock.calls[0][1].agents[0].memoryIndex).toBe('')
})

test('a project target for a chat in the home folder becomes agent', async () => {
  addChat({ meta: { cwd: home } })
  await make().sweep()
  const [p] = await proposals()
  expect(p).toMatchObject({ target: 'agent', scope: 'builder' })
  expect(p.projectPath).toBeUndefined()
  expect(read.mock.calls[0][1].projectClaudeMd).toBeNull()
})

test('an everyone target is kept, with scope everyone', async () => {
  addChat()
  read.mockResolvedValue([lesson({ target: 'everyone' })])
  await make().sweep()
  expect((await proposals())[0]).toMatchObject({ target: 'everyone', scope: 'everyone', projectPath: join(repo, 'CLAUDE.md') })
})

test('passes the project and user CLAUDE.md to the call', async () => {
  await fs.writeFile(join(repo, 'CLAUDE.md'), 'project text\n')
  await fs.mkdir(join(home, '.claude'), { recursive: true })
  await fs.writeFile(join(home, '.claude', 'CLAUDE.md'), 'user text\n')
  addChat()
  read.mockResolvedValue([])
  await make().sweep()
  expect(read.mock.calls[0][1]).toMatchObject({ projectClaudeMd: 'project text\n', userClaudeMd: 'user text\n' })
})

test('replace naming a frontmatter line becomes an add (replace cleared)', async () => {
  addChat()
  read.mockResolvedValue([lesson({ agent: 'builder', target: 'agent', replace: 'name: builder' })])
  await make().sweep()
  const [p] = await proposals()
  expect(p.target).toBe('agent')
  expect(p.replace).toBeUndefined()
})

test('replace naming one whole body line is kept, for the agent file and CLAUDE.md', async () => {
  agentList = [agent('builder', {}, 'Use npm for installs.\nBe kind.\n')]
  await fs.writeFile(join(repo, 'CLAUDE.md'), '# P\n\nRun npm install.\n')
  addChat()
  read.mockResolvedValue([
    lesson({ target: 'agent', rule: 'Use pnpm for installs.', replace: 'Use npm for installs.' }),
    lesson({ target: 'project', rule: 'Use pnpm.', replace: 'Run npm install.' }),
    lesson({ target: 'project', rule: 'Use pnpm always.', replace: 'No such line.' })
  ])
  await make().sweep()
  const ps = await proposals()
  expect(ps.map((p) => [p.target, p.replace])).toEqual([
    ['agent', 'Use npm for installs.'],
    ['project', 'Run npm install.'],
    ['project', undefined]
  ])
})

test('a replace for the user CLAUDE.md is checked against that file; memory never replaces', async () => {
  await fs.mkdir(join(home, '.claude'), { recursive: true })
  await fs.writeFile(join(home, '.claude', 'CLAUDE.md'), 'Add Co-Authored-By lines.\n')
  agentList = [agent('builder', { memory: 'user' })]
  addChat()
  read.mockResolvedValue([
    lesson({ target: 'everyone', rule: 'Never add Co-Authored-By lines.', replace: 'Add Co-Authored-By lines.' }),
    lesson({ target: 'memory', rule: 'Remember the staging URL.', replace: 'Add Co-Authored-By lines.' })
  ])
  await make().sweep()
  const ps = await proposals()
  expect(ps.map((p) => [p.target, p.replace])).toEqual([
    ['everyone', 'Add Co-Authored-By lines.'],
    ['memory', undefined]
  ])
})

test('agent gone during call', async () => {
  addChat()
  read.mockImplementation(async () => {
    agentList = []
    return [lesson()]
  })
  await make().sweep()
  expect(await proposals()).toEqual([])
  expect(changed).not.toHaveBeenCalled()
})

test('an agent switched off during the call gets no proposal', async () => {
  addChat()
  read.mockImplementation(async () => {
    agentList = [agent('builder', { coach: false })]
    return [lesson()]
  })
  await make().sweep()
  expect(await proposals()).toEqual([])
})

test('stops at 20 pending and leaves markers alone', async () => {
  addChat()
  await store.mutate((f) => ({ ...f, proposals: Array.from({ length: COACH_PENDING_MAX }, (_, i) => pending(i)) }))
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
  expect(metas.get('c1')!.coach).toBeUndefined()
})

test('adds no more than the room left under 20 pending', async () => {
  addChat()
  await store.mutate((f) => ({ ...f, proposals: Array.from({ length: COACH_PENDING_MAX - 1 }, (_, i) => pending(i)) }))
  read.mockResolvedValue([lesson({ target: 'agent', rule: 'One.' }), lesson({ target: 'agent', rule: 'Two.' })])
  await make().sweep()
  expect((await proposals()).filter((p) => p.status === 'pending')).toHaveLength(COACH_PENDING_MAX)
})

test('checks the oldest quiet chats first, at most 5 per sweep', async () => {
  read.mockResolvedValue([])
  for (let i = 0; i < 7; i++) addChat({ id: `c${i}`, quiet: 20 + i })
  await make().sweep()
  expect(read.mock.calls.map((c) => c[0])).toEqual(['c6', 'c5', 'c4', 'c3', 'c2'])
  expect(COACH_CHATS_PER_SWEEP).toBe(5)
})

test('stops a sweep once the pending cap is reached', async () => {
  for (let i = 0; i < 3; i++) addChat({ id: `c${i}`, quiet: 20 + i })
  await store.mutate((f) => ({ ...f, proposals: Array.from({ length: COACH_PENDING_MAX - 1 }, (_, i) => pending(i)) }))
  read.mockResolvedValue([lesson({ target: 'agent' })])
  await make().sweep()
  expect(read).toHaveBeenCalledTimes(1)
  expect(metas.get('c1')!.coach).toBeUndefined()
})

test('a null answer patches the marker; an aborted one does not', async () => {
  const meta = addChat()
  read.mockResolvedValue(null)
  await make().sweep()
  expect(metas.get('c1')!.coach).toEqual({ after: 'u2', at: meta.updatedAt })
  expect(await proposals()).toEqual([])

  metas.set('c1', meta)
  let started!: () => void
  const began = new Promise<void>((r) => (started = r))
  read.mockImplementation(
    (_id, _in, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve(null))
        started()
      })
  )
  const c = make()
  const p = c.sweep()
  await began
  c.close()
  await p
  expect(metas.get('c1')!.coach).toBeUndefined()
})

test('close aborts a running call and no proposal is stored', async () => {
  addChat()
  let started!: () => void
  const began = new Promise<void>((r) => (started = r))
  let aborted = false
  read.mockImplementation(
    (_id, _in, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          aborted = true
          resolve([lesson()]) // even a late answer is dropped
        })
        started()
      })
  )
  const c = make()
  const p = c.sweep()
  await began
  c.close()
  await p
  expect(aborted).toBe(true)
  expect(await proposals()).toEqual([])
  expect(changed).not.toHaveBeenCalled()
  expect(metas.get('c1')!.coach).toBeUndefined()
})

test('switching the only coached agent off aborts the running check', async () => {
  addChat()
  let started!: () => void
  const began = new Promise<void>((r) => (started = r))
  read.mockImplementation(
    (_id, _in, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve([lesson()]))
        started()
      })
  )
  const c = make()
  const p = c.sweep()
  await began
  await c.agentsChanged() // still coached: nothing happens
  agentList = [agent('builder', { coach: false })]
  await c.agentsChanged()
  await p
  expect(await proposals()).toEqual([])
  expect(metas.get('c1')!.coach).toBeUndefined()
})

test('one sweep at a time', async () => {
  addChat()
  const c = make()
  await Promise.all([c.sweep(), c.sweep()])
  expect(read).toHaveBeenCalledTimes(1)
})

test('a failure is logged with its code only and the sweep goes on', async () => {
  addChat({ id: 'a', quiet: 30 })
  addChat({ id: 'b', quiet: 20 })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  read.mockRejectedValueOnce(Object.assign(new Error('secret chat text'), { code: 'EIO' })).mockResolvedValue([])
  await make().sweep()
  expect(read).toHaveBeenCalledTimes(2)
  expect(log).toHaveBeenCalledWith('agent coach failed:', 'a', 'EIO')
  expect(JSON.stringify(log.mock.calls)).not.toContain('secret')
  // Marked too: a chat that fails is not paid for (or retried) every sweep.
  expect(metas.get('a')!.coach?.after).toBe('u2')
  expect(metas.get('b')!.coach).toBeDefined()
  log.mockRestore()
})

test('an empty chat is marked and does not block a real chat in the same sweep', async () => {
  for (let i = 0; i < COACH_CHATS_PER_SWEEP; i++) addChat({ id: `e${i}`, quiet: 100 + i, items: [] })
  addChat({ id: 'real', quiet: 16 })
  await make().sweep()
  for (let i = 0; i < COACH_CHATS_PER_SWEEP; i++)
    expect(metas.get(`e${i}`)!.coach).toEqual({ after: '', at: metas.get(`e${i}`)!.updatedAt })
  expect(read).not.toHaveBeenCalled()
  // The next sweep skips them (marked) and reaches the real chat.
  await make().sweep()
  expect(read.mock.calls.map((c) => c[0])).toEqual(['real'])
})

test('a chat whose only coached agent file fails to parse is marked, with no call', async () => {
  const meta = addChat()
  files[agentList[0].filePath] = 'not frontmatter at all'
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
  expect(metas.get('c1')!.coach).toEqual({ after: 'u2', at: meta.updatedAt })
})

test('a chat whose loadItems throws is marked and the next chat is still checked', async () => {
  addChat({ id: 'bad', quiet: 30 })
  addChat({ id: 'good', quiet: 20 })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  read.mockResolvedValue([])
  await make({
    chats: {
      list: async () => [...metas.values()],
      get: async (id) => metas.get(id) ?? null,
      loadItems: async (id) => {
        if (id === 'bad') throw Object.assign(new Error('boom'), { code: 'EIO' })
        return itemsOf.get(id) ?? []
      },
      patchInPlace: async (id, fn) => {
        const cur = metas.get(id)
        const patch = cur && fn(cur)
        if (!cur || !patch) return null
        metas.set(id, { ...cur, ...patch })
        return metas.get(id)!
      }
    }
  }).sweep()
  expect(log).toHaveBeenCalledWith('agent coach failed:', 'bad', 'EIO')
  expect(metas.get('bad')!.coach).toEqual({ after: '', at: metas.get('bad')!.updatedAt })
  expect(read.mock.calls.map((c) => c[0])).toEqual(['good'])
  log.mockRestore()
})

test('a loadItems throw keeps the marker after it had, and takes the new time', async () => {
  const meta = addChat({ meta: { coach: { after: 'old-item', at: 1 } } })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  await make({
    chats: {
      list: async () => [...metas.values()],
      get: async (id) => metas.get(id) ?? null,
      loadItems: async () => {
        throw Object.assign(new Error('boom'), { code: 'EIO' })
      },
      patchInPlace: async (id, fn) => {
        const cur = metas.get(id)
        const patch = cur && fn(cur)
        if (!cur || !patch) return null
        metas.set(id, { ...cur, ...patch })
        return metas.get(id)!
      }
    }
  }).sweep()
  expect(metas.get('c1')!.coach).toEqual({ after: 'old-item', at: meta.updatedAt })
  expect(read).not.toHaveBeenCalled()
  log.mockRestore()
})

test('close() during a pre-call await spawns no call', async () => {
  addChat()
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  let reached!: () => void
  const at = new Promise<void>((r) => (reached = r))
  const c = make({
    chats: {
      list: async () => [...metas.values()],
      get: async (id) => metas.get(id) ?? null,
      loadItems: async (id) => {
        reached()
        await gate
        return itemsOf.get(id) ?? []
      },
      patchInPlace: async () => null
    }
  })
  const p = c.sweep()
  await at
  c.close()
  release()
  await p
  expect(read).not.toHaveBeenCalled()
  expect(metas.get('c1')!.coach).toBeUndefined()
})

test('close() while proposals are being validated stores nothing, marks nothing, calls no changed()', async () => {
  addChat()
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  let calls = 0
  let reached!: () => void
  const at = new Promise<void>((r) => (reached = r))
  const c = make({
    // First call: the sweep's gate and the check's snapshot; the one after the answer is propose()'s.
    agents: async () => {
      calls++
      if (calls === 3) {
        reached()
        await gate
      }
      return agentList
    }
  })
  const p = c.sweep()
  await at
  c.close()
  release()
  await p
  expect(read).toHaveBeenCalledTimes(1)
  expect(await proposals()).toEqual([])
  expect(changed).not.toHaveBeenCalled()
  expect(metas.get('c1')!.coach).toBeUndefined()
})

test('start sweeps after the first delay, then every interval; close stops it', async () => {
  vi.useFakeTimers()
  const agents = vi.fn(async () => [] as AgentSummary[])
  // A stub store: real file reads would not finish under fake timers.
  const fake = { mutate: async () => emptyCoachFile(), read: async () => emptyCoachFile() } as unknown as CoachStore
  const c = make({ agents, store: fake })
  c.start()
  await vi.advanceTimersByTimeAsync(COACH_FIRST_SWEEP_MS - 1)
  expect(agents).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(agents).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(COACH_SWEEP_MS)
  expect(agents).toHaveBeenCalledTimes(2)
  c.close()
  await vi.advanceTimersByTimeAsync(COACH_SWEEP_MS * 3)
  expect(agents).toHaveBeenCalledTimes(2)
})

const rate = (o: Partial<ReplyRating> = {}): ReplyRating => ({
  chatId: 'c1',
  itemId: 'a1',
  agent: 'builder',
  rating: 'down',
  reply: 'Done, used npm.',
  createdAt: now - 16 * MIN,
  updatedAt: now - 16 * MIN,
  ...o
})

test('rating: thumbs down with note on already-read chat qualifies, stores lesson, updates ratedAt, and skips second sweep', async () => {
  const meta = addChat({ items: [U('u0', 'fix', now - 40 * MIN), A('a1', 'Done, used npm.', now - 39 * MIN)] })
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt } })
  const r = rate({ note: 'use pnpm instead of npm' })
  ratingsFile.ratings.push(r)
  read.mockResolvedValue([lesson({ quote: 'use pnpm instead', rule: 'Use pnpm.', target: 'agent' })])
  await make().sweep()
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0][1].corrections).toEqual([
    { agent: 'builder', speaker: 'Builder', reply: 'Done, used npm.', message: 'use pnpm instead of npm', rated: 'down', note: true }
  ])
  expect((await proposals()).map((p) => [p.quote, p.rule])).toEqual([['use pnpm instead', 'Use pnpm.']])
  expect(metas.get('c1')!.coach).toEqual({ after: 'a1', at: meta.updatedAt, ratedAt: r.updatedAt })
  read.mockClear()
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('rating: thumbs up with note gives a correction with rated up', async () => {
  const meta = addChat({ items: [U('u0', 'fix', now - 40 * MIN), A('a1', 'Short summary.', now - 39 * MIN)] })
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt } })
  ratingsFile.ratings.push(rate({ rating: 'up', note: 'keep summaries short' }))
  read.mockResolvedValue([])
  await make().sweep()
  expect(read.mock.calls[0][1].corrections).toEqual([
    { agent: 'builder', speaker: 'Builder', reply: 'Short summary.', message: 'keep summaries short', rated: 'up', note: true }
  ])
})

test('rating: bare thumbs down lets a following typed message past the gate in the item loop', async () => {
  const t = now - 30 * MIN
  addChat({ items: [U('u0', 'go', t), A('a1', 'long reply', t + 1), U('u2', 'try a shorter version', t + 2)] })
  ratingsFile.ratings.push(rate({ updatedAt: t + 3, createdAt: t + 3 }))
  read.mockResolvedValue([])
  await make().sweep()
  expect(read.mock.calls[0][1].corrections).toEqual([
    { agent: 'builder', speaker: 'Builder', reply: 'long reply', message: 'try a shorter version', rated: 'down' }
  ])
})

test('rating: bare thumbs down on an already-read message picks up the following typed message once', async () => {
  const t = now - 40 * MIN
  const meta = addChat({ items: [U('u0', 'go', t), A('a1', 'long reply', t + 1), U('u2', 'try a shorter version', t + 2)] })
  metas.set('c1', { ...meta, coach: { after: 'u2', at: meta.updatedAt } })
  ratingsFile.ratings.push(rate({ updatedAt: now - 16 * MIN }))
  read.mockResolvedValue([])
  await make().sweep()
  expect(read.mock.calls[0][1].corrections).toEqual([
    { agent: 'builder', speaker: 'Builder', reply: 'long reply', message: 'try a shorter version', rated: 'down' }
  ])
  read.mockClear()
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('rating: bare thumbs down with no later message makes no call and moves ratedAt', async () => {
  const meta = addChat({ items: [U('u0', 'go', now - 40 * MIN), A('a1', 'long reply', now - 39 * MIN)] })
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt } })
  const r = rate()
  ratingsFile.ratings.push(r)
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
  expect(metas.get('c1')!.coach?.ratedAt).toBe(r.updatedAt)
})

test('rating: unsettled rating is skipped until 15 minutes pass', async () => {
  const meta = addChat({ items: [U('u0', 'go', now - 40 * MIN), A('a1', 'reply', now - 39 * MIN)] })
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt } })
  ratingsFile.ratings.push(rate({ note: 'be brief', updatedAt: now - 5 * MIN, createdAt: now - 5 * MIN }))
  read.mockResolvedValue([])
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
  now += 11 * MIN
  await make().sweep()
  expect(read).toHaveBeenCalledTimes(1)
})

test('rating: ignored when agent coaching is off', async () => {
  agentList = [agent('builder', { coach: false })]
  const meta = addChat({ items: [U('u0', 'go', now - 40 * MIN), A('a1', 'reply', now - 39 * MIN)] })
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt } })
  ratingsFile.ratings.push(rate({ note: 'be brief' }))
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('rating: ignored when updatedAt <= agent since', async () => {
  const meta = addChat({ items: [U('u0', 'go', now - 40 * MIN), A('a1', 'reply', now - 39 * MIN)] })
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt } })
  const r = rate({ note: 'be brief' })
  ratingsFile.ratings.push(r)
  await seed({ builder: { on: true, since: r.updatedAt } })
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

test('rating: edited note with later updatedAt is read again', async () => {
  const meta = addChat({ items: [U('u0', 'go', now - 60 * MIN), A('a1', 'reply', now - 59 * MIN)] })
  const r = rate({ note: 'first note', updatedAt: now - 40 * MIN })
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt, ratedAt: r.updatedAt } })
  r.note = 'updated note'
  r.updatedAt = now - 16 * MIN
  ratingsFile.ratings.push(r)
  read.mockResolvedValue([])
  await make().sweep()
  expect(read).toHaveBeenCalledTimes(1)
  expect(read.mock.calls[0][1].corrections[0].message).toBe('updated note')
  expect(metas.get('c1')!.coach?.ratedAt).toBe(r.updatedAt)
})

test('rating: lesson with invented quote not in note is dropped', async () => {
  const meta = addChat({ items: [U('u0', 'go', now - 40 * MIN), A('a1', 'reply', now - 39 * MIN)] })
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt } })
  ratingsFile.ratings.push(rate({ note: 'be concise' }))
  read.mockResolvedValue([lesson({ quote: 'not in the note', rule: 'Be concise.', target: 'agent' })])
  await make().sweep()
  expect(await proposals()).toEqual([])
})

test('rating: tombstone after read rating makes no call and moves marker', async () => {
  const meta = addChat({ items: [U('u0', 'go', now - 60 * MIN), A('a1', 'reply', now - 59 * MIN)] })
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt, ratedAt: now - 40 * MIN } })
  const tomb = rate({ rating: null, reply: '', updatedAt: now - 16 * MIN })
  ratingsFile.ratings.push(tomb)
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
  expect(metas.get('c1')!.coach?.ratedAt).toBe(tomb.updatedAt)
})

test('rating: hidden item missing from items uses stored r.reply', async () => {
  const meta = addChat({ items: [U('u0', 'go', now - 40 * MIN), A('a2', 'regenerated', now - 38 * MIN)] })
  metas.set('c1', { ...meta, coach: { after: 'a2', at: meta.updatedAt } })
  ratingsFile.ratings.push(rate({ itemId: 'hidden-a1', reply: 'original hidden reply', note: 'stay on topic' }))
  read.mockResolvedValue([])
  await make().sweep()
  expect(read.mock.calls[0][1].corrections).toEqual([
    { agent: 'builder', speaker: 'Builder', reply: 'original hidden reply', message: 'stay on topic', rated: 'down', note: true }
  ])
})

test('rating: in a room, rating for coached member b produces correction for b while member a is off', async () => {
  agentList = [agent('a', { coach: false }), agent('b')]
  await seed({ a: { on: false, since: 0 }, b: { on: true, since: 0 } })
  const t = now - 40 * MIN
  room(['a', 'b'], [U('u0', 'go', t), A('a1', 'from a', t + 1, 'a'), A('a2', 'from b', t + 2, 'b')])
  const meta = metas.get('c1')!
  metas.set('c1', { ...meta, coach: { after: 'a2', at: meta.updatedAt } })
  ratingsFile.ratings.push(rate({ itemId: 'a1', agent: 'a', note: 'note for a' }), rate({ itemId: 'a2', agent: 'b', note: 'note for b' }))
  read.mockResolvedValue([])
  await make().sweep()
  expect(read.mock.calls[0][1].corrections).toEqual([
    { agent: 'b', speaker: 'B', reply: 'from b', message: 'note for b', rated: 'down', note: true }
  ])
})

test('rating: a renamed agent (updatedAt bumped, ratedAt kept) is not read again', async () => {
  const meta = addChat({ items: [U('u0', 'go', now - 60 * MIN), A('a1', 'reply', now - 59 * MIN)] })
  const ratedAt = now - 40 * MIN
  metas.set('c1', { ...meta, coach: { after: 'a1', at: meta.updatedAt, ratedAt } })
  // What RatingStore.renameAgent leaves: a new updatedAt for sync, the user's ratedAt unchanged.
  ratingsFile.ratings.push(rate({ note: 'be brief', ratedAt, updatedAt: now - 16 * MIN }))
  await make().sweep()
  expect(read).not.toHaveBeenCalled()
})

describe('reviewDownThisWeek and weekDownCount', () => {
  const DAY = 86_400_000
  beforeEach(async () => {
    now = 100 * DAY
    await seed({ builder: { on: true, since: now - 10 * DAY } })
  })

  test('weekDownCount counts only settled, reviewable 👎 ratings past since from the last 7 days', async () => {
    agentList = [agent('builder'), agent('muted', { coach: false })]
    await seed({ builder: { on: true, since: now - 3 * DAY }, muted: { on: false, since: 0 } })
    addChat({ items: [U('u0', 'write tests', now - 2 * DAY), A('a1', 'reply', now - 2 * DAY + 1)] })
    // Skipped embed chat: ignored
    addChat({ id: 'c-embed', meta: { embed: { id: 'e1' } } as unknown as Partial<ChatMeta>, items: [A('e1', 'reply', now - DAY)] })
    ratingsFile.ratings.push(
      rate({ chatId: 'c1', itemId: 'a1', agent: 'builder', rating: 'down', note: 'valid note', ratedAt: now - 2 * DAY }),
      // Unsettled (< 15 min old): ignored
      rate({ chatId: 'c1', itemId: 'a1b', agent: 'builder', rating: 'down', note: 'still typing', ratedAt: now - 5 * MIN }),
      // Before since[builder]: ignored
      rate({ chatId: 'c1', itemId: 'a1c', agent: 'builder', rating: 'down', note: 'before coach on', ratedAt: now - 4 * DAY }),
      // Embed chat: ignored
      rate({ chatId: 'c-embed', itemId: 'e1', agent: 'builder', rating: 'down', prompt: 'visitor text', ratedAt: now - DAY }),
      // Deleted chat bare 👎 (no note): ignored so visitor prompts cannot leak
      rate({ chatId: 'gone', itemId: 'g1', agent: 'builder', rating: 'down', prompt: 'maybe visitor', ratedAt: now - DAY }),
      // Deleted chat with owner note: counted
      rate({ chatId: 'gone', itemId: 'g2', agent: 'builder', rating: 'down', note: 'owner note', ratedAt: now - DAY }),
      rate({ chatId: 'c1', itemId: 'a2', agent: 'builder', rating: 'up', note: 'good', ratedAt: now - DAY }),
      rate({ chatId: 'c1', itemId: 'a3', agent: 'builder', rating: 'down', note: 'too old', ratedAt: now - 8 * DAY }),
      rate({ chatId: 'c1', itemId: 'a4', agent: 'builder', rating: null, ratedAt: now - DAY }),
      rate({ chatId: 'c1', itemId: 'a5', agent: 'muted', rating: 'down', note: 'muted', ratedAt: now - DAY })
    )
    expect(await make().weekDownCount()).toBe(2)
  })

  test('reviewDownThisWeek reviews noted and bare 👎 ratings, advances ratedAt, and skips repeat clicks', async () => {
    addChat({ items: [U('u0', 'write tests', now - 2 * DAY), A('a1', 'skipped tests', now - 2 * DAY + 1)] })
    ratingsFile.ratings.push(
      // Bare 👎 with prompt in a live chat
      rate({ chatId: 'c1', itemId: 'a1', rating: 'down', prompt: 'always write unit tests', reply: 'skipped tests', ratedAt: now - DAY }),
      // Deleted chat with owner note (allowed) and bare 👎 (skipped)
      rate({ chatId: 'deleted-chat', itemId: 'd1', rating: 'down', note: 'never use npm here', reply: 'ran npm', ratedAt: now - 2 * DAY }),
      rate({ chatId: 'deleted-chat', itemId: 'd2', rating: 'down', prompt: 'raw prompt', reply: 'bad', ratedAt: now - 2 * DAY }),
      // Older than 7 days: ignored
      rate({ chatId: 'old-chat', itemId: 'o1', rating: 'down', note: 'too old', reply: 'old', ratedAt: now - 9 * DAY })
    )
    read
      .mockResolvedValueOnce([lesson({ quote: 'always write unit tests', rule: 'Always write unit tests.', target: 'agent' })])
      .mockResolvedValueOnce([lesson({ quote: 'never use npm here', rule: 'Use pnpm instead of npm.', target: 'agent' })])

    const coach = make()
    const res = await coach.reviewDownThisWeek()
    expect(res).toEqual({ reviewed: 2, proposed: 2, capped: false })
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls[0][1].corrections[0]).toMatchObject({ bareDown: true, rated: 'down', message: 'always write unit tests' })
    expect(read.mock.calls[1][1].corrections[0]).toMatchObject({ note: true, rated: 'down', message: 'never use npm here' })
    const saved = await proposals()
    expect(saved).toHaveLength(2)
    expect(saved.every((p) => p.rated === 'down')).toBe(true)
    expect(metas.get('c1')!.coach?.ratedAt).toBe(now - DAY)

    // Repeat click without changes (even after a fresh AgentCoach instance / restart) does not re-call the model
    const afterRestart = make()
    expect(await afterRestart.weekDownCount()).toBe(0)
    expect(await afterRestart.reviewDownThisWeek()).toEqual({ reviewed: 0, proposed: 0, capped: false })
    expect(read).toHaveBeenCalledTimes(2)
  })

  test('reviewDownThisWeek does not hide unswept typed corrections or earlier unsent 👍 notes from sweep', async () => {
    const t = now - 2 * DAY
    addChat({
      items: [U('u0', 'go', t), A('a1', 'bad', t + 1), U('u2', 'no, always use pnpm here', t + 2), A('a2', 'good', t + 3)]
    })
    ratingsFile.ratings.push(
      // Earlier 👍 note at t + 1000, later 👎 note at t + 2000
      rate({ chatId: 'c1', itemId: 'a2', rating: 'up', note: 'keep short summaries', ratedAt: t + 1000 }),
      rate({ chatId: 'c1', itemId: 'a1', rating: 'down', note: 'never use npm', ratedAt: t + 2000 })
    )
    read.mockResolvedValue([])
    const coach = make()
    expect(await coach.reviewDownThisWeek()).toEqual({ reviewed: 1, proposed: 0, capped: false })
    // Because an earlier unsent 👍 note exists, ratedAt must not leap past it; and `at` stays unset/0 so typed corrections are not hidden.
    expect(metas.get('c1')!.coach?.ratedAt).toBeUndefined()
    await coach.sweep()
    expect(read).toHaveBeenCalledTimes(2)
    const sweepMessages = read.mock.calls[1][1].corrections.map((c) => c.message)
    expect(sweepMessages).toContain('no, always use pnpm here')
    expect(sweepMessages).toContain('keep short summaries')
  })

  test('reviewDownThisWeek caps per-chat corrections and reviewed count together at COACH_CORRECTIONS_MAX', async () => {
    addChat({ items: [U('u0', 'go', now - 2 * DAY), A('a1', 'reply', now - 2 * DAY + 1)] })
    for (let i = 1; i <= 8; i++) {
      ratingsFile.ratings.push(rate({ chatId: 'c1', itemId: `item-${i}`, note: `issue ${i}`, ratedAt: now - (9 - i) * 60 * MIN }))
    }
    read.mockResolvedValue([])
    const coach = make()
    expect(await coach.weekDownCount()).toBe(6)
    expect(await coach.reviewDownThisWeek()).toEqual({ reviewed: 6, proposed: 0, capped: false })
    expect(read.mock.calls[0][1].corrections).toHaveLength(6)
    // The 2 oldest that were not sent remain reviewable on a follow-up call
    expect(await coach.weekDownCount()).toBe(2)
    expect(await coach.reviewDownThisWeek()).toEqual({ reviewed: 2, proposed: 0, capped: false })
    expect(await coach.weekDownCount()).toBe(0)
  })

  test('reviewDownThisWeek skips ratings whose agent is not in the chat', async () => {
    agentList = [agent('builder'), agent('stranger')]
    await seed({ builder: { on: true, since: now - 10 * DAY }, stranger: { on: true, since: now - 10 * DAY } })
    addChat({ items: [U('u0', 'go', now - 2 * DAY), A('a1', 'reply', now - 2 * DAY + 1)] })
    ratingsFile.ratings.push(rate({ chatId: 'c1', itemId: 'a1', agent: 'stranger', note: 'not in chat', ratedAt: now - DAY }))
    expect(await make().weekDownCount()).toBe(0)
    expect(await make().reviewDownThisWeek()).toEqual({ reviewed: 0, proposed: 0, capped: false })
    expect(read).not.toHaveBeenCalled()
  })

  test('sweep marks handled 👎 ratings reviewed so reviewDownThisWeek does not re-send them', async () => {
    addChat({ items: [U('u0', 'go', now - 2 * DAY), A('a1', 'bad reply', now - 2 * DAY + 1)] })
    ratingsFile.ratings.push(rate({ chatId: 'c1', itemId: 'a1', rating: 'down', note: 'always use pnpm', ratedAt: now - DAY }))
    read.mockResolvedValue([lesson({ quote: 'always use pnpm', rule: 'Always use pnpm.', target: 'agent' })])
    const coach = make()
    await coach.sweep()
    expect(read).toHaveBeenCalledTimes(1)
    expect(await coach.weekDownCount()).toBe(0)
    expect(await coach.reviewDownThisWeek()).toEqual({ reviewed: 0, proposed: 0, capped: false })
    expect(read).toHaveBeenCalledTimes(1)
  })

  test('reviewDownThisWeek paired follow-up is not re-sent by sweep, while separate typed corrections still are', async () => {
    const t = now - 2 * DAY
    addChat({
      items: [
        U('u0', 'go', t),
        A('a1', 'bad 1', t + 1),
        U('u1', 'that was too verbose', t + 2),
        A('a2', 'bad 2', t + 3),
        U('u2', 'no, always use pnpm here', t + 4)
      ]
    })
    ratingsFile.ratings.push(rate({ chatId: 'c1', itemId: 'a1', rating: 'down', ratedAt: t + 100 }))
    read.mockResolvedValue([])
    const coach = make()
    expect(await coach.reviewDownThisWeek()).toEqual({ reviewed: 1, proposed: 0, capped: false })
    expect(read.mock.calls[0][1].corrections.map((c) => c.message)).toEqual(['that was too verbose'])

    await coach.sweep()
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls[1][1].corrections.map((c) => c.message)).toEqual(['no, always use pnpm here'])
  })

  test('reviewDownThisWeek shares one run across concurrent calls', async () => {
    addChat({ items: [U('u0', 'go', now - 2 * DAY), A('a1', 'reply', now - 2 * DAY + 1)] })
    ratingsFile.ratings.push(rate({ chatId: 'c1', itemId: 'a1', note: 'be concise', ratedAt: now - DAY }))
    let release!: (v: CoachLesson[]) => void
    read.mockImplementationOnce(() => new Promise((r) => (release = r)))
    const coach = make()
    const p1 = coach.reviewDownThisWeek()
    const p2 = coach.reviewDownThisWeek()
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
    release([lesson({ quote: 'be concise', rule: 'Be concise.', target: 'agent' })])
    expect(await Promise.all([p1, p2])).toEqual([
      { reviewed: 1, proposed: 1, capped: false },
      { reviewed: 1, proposed: 1, capped: false }
    ])
    expect(read).toHaveBeenCalledTimes(1)
  })

  test('close() aborts an in-flight reviewDownThisWeek and writes nothing', async () => {
    addChat({ items: [U('u0', 'go', now - 2 * DAY), A('a1', 'reply', now - 2 * DAY + 1)] })
    ratingsFile.ratings.push(rate({ chatId: 'c1', itemId: 'a1', note: 'be concise', ratedAt: now - DAY }))
    let seenSignal: AbortSignal | null = null
    read.mockImplementationOnce(
      (_chatId, _input, signal) =>
        new Promise((resolve) => {
          seenSignal = signal
          signal.addEventListener('abort', () => resolve([lesson({ quote: 'be concise', rule: 'Be concise.', target: 'agent' })]))
        })
    )
    const coach = make()
    const p = coach.reviewDownThisWeek()
    await vi.waitFor(() => expect(seenSignal).not.toBeNull())
    coach.close()
    expect(seenSignal!.aborted).toBe(true)
    expect(await p).toEqual({ reviewed: 0, proposed: 0, capped: false })
    expect(await proposals()).toEqual([])
  })

  test('reviewDownThisWeek returns capped when Inbox already has 20 pending proposals', async () => {
    addChat({ items: [U('u0', 'go', now - 2 * DAY), A('a1', 'reply', now - 2 * DAY + 1)] })
    ratingsFile.ratings.push(rate({ chatId: 'c1', itemId: 'a1', note: 'be concise', ratedAt: now - DAY }))
    await store.mutate((f) => ({
      ...f,
      proposals: Array.from({ length: 20 }, (_, i) => pending(i))
    }))
    const res = await make().reviewDownThisWeek()
    expect(res).toEqual({ reviewed: 0, proposed: 0, capped: true })
    expect(read).not.toHaveBeenCalled()
  })

  test('sweep sending a follow-up while a noted 👎 is still unsettled does not lose the note on the next sweep', async () => {
    const t = now - 30 * MIN
    addChat({ items: [U('u0', 'go', t), A('a1', 'bad', t + 1), U('u1', 'no, use pnpm', t + 2)] })
    // Noted 👎 is only 5 min old (unsettled) when the first sweep runs.
    ratingsFile.ratings.push(rate({ chatId: 'c1', itemId: 'a1', rating: 'down', note: 'never run npm', ratedAt: now - 5 * MIN }))
    read.mockResolvedValue([])
    const coach = make()
    await coach.sweep()
    expect(read).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0][1].corrections.map((c) => c.message)).toEqual(['no, use pnpm'])

    // Advance clock past COACH_QUIET_MS so the noted 👎 settles: second sweep must send the note.
    now += 20 * MIN
    await coach.sweep()
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls[1][1].corrections.map((c) => c.message)).toEqual(['never run npm'])
  })

  test('a typed correction added after a bareDown prompt review is still picked up by sweep', async () => {
    const t = now - 2 * DAY
    addChat({ items: [U('u0', 'write tests', t), A('a1', 'skipped tests', t + 1)] })
    ratingsFile.ratings.push(rate({ chatId: 'c1', itemId: 'a1', rating: 'down', prompt: 'write tests', ratedAt: now - DAY }))
    read.mockResolvedValue([])
    const coach = make()
    expect(await coach.reviewDownThisWeek()).toEqual({ reviewed: 1, proposed: 0, capped: false })
    expect(read).toHaveBeenCalledTimes(1)

    // User later types a correction after that reply and goes quiet.
    itemsOf.get('c1')!.push(U('u2', 'that broke the build', now - 20 * MIN))
    metas.get('c1')!.updatedAt = now - 20 * MIN
    await coach.sweep()
    expect(read).toHaveBeenCalledTimes(2)
    expect(read.mock.calls[1][1].corrections[0]).toMatchObject({ message: 'that broke the build', rated: 'down' })
  })

  test('reviewDownThisWeek logs and skips a failing chat while continuing the rest', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    agentList = [agent('broken'), agent('builder')]
    await seed({ broken: { on: true, since: now - 10 * DAY }, builder: { on: true, since: now - 10 * DAY } })
    addChat({ id: 'c-bad', meta: { agentName: 'broken' }, items: [A('a1', 'bad', now - DAY)] })
    addChat({ id: 'c-ok', meta: { agentName: 'builder' }, items: [A('a2', 'bad', now - 2 * DAY)] })
    ratingsFile.ratings.push(
      rate({ chatId: 'c-bad', itemId: 'a1', agent: 'broken', rating: 'down', note: 'bad note', ratedAt: now - DAY }),
      rate({ chatId: 'c-ok', itemId: 'a2', agent: 'builder', rating: 'down', note: 'always use pnpm', ratedAt: now - 2 * DAY })
    )
    read.mockResolvedValue([lesson({ agent: 'builder', quote: 'always use pnpm', rule: 'Always use pnpm.', target: 'agent' })])
    try {
      const coach = make({
        readAgent: async (fp) => {
          if (fp.includes('broken')) throw Object.assign(new Error('ENOENT: /secret/path'), { code: 'ENOENT' })
          return files[fp]
        }
      })
      const res = await coach.reviewDownThisWeek()
      expect(res).toEqual({ reviewed: 1, proposed: 1, capped: false })
      expect(changed).toHaveBeenCalled()
      expect(errSpy).toHaveBeenCalledWith('agent coach failed:', 'c-bad', 'ENOENT')
    } finally {
      errSpy.mockRestore()
    }
  })
})

test('private coach corrections never reach the model alongside ordinary chats', async () => {
  addChat({ id: 'private', meta: { private: true }, items: [A('a', 'secret-reply', 1), U('u', 'no, secret-sentinel', 2)] })
  addChat({ id: 'ordinary' })
  await make().sweep()
  const sent = JSON.stringify(read.mock.calls)
  expect(sent).not.toContain('secret-sentinel')
  expect(sent).toContain('no, use pnpm here')
})

test('private deleted rating notes never reach coach weekly review', async () => {
  ratingsFile.ratings.push(
    rate({ chatId: 'gone-private', private: true, note: 'secret-sentinel' }),
    rate({ chatId: 'gone-ordinary', note: 'ordinary-sentinel' })
  )
  await make().reviewDownThisWeek()
  const sent = JSON.stringify(read.mock.calls)
  expect(sent).not.toContain('secret-sentinel')
  expect(sent).toContain('ordinary-sentinel')
})
