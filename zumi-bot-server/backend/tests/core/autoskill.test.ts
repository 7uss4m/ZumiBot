import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { AUTOSKILL_PENDING_MAX, AUTOSKILL_WINDOW_MS, type AutoskillSuggestion } from '@zumibot/shared/autoskill'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { autoskillPrompt, parseAutoskill, type AutoskillInput, type AutoskillPattern } from '../../src/core/autoskill/autoskillCall'
import { AutoskillService, multiStep, requestsOf } from '../../src/core/autoskill/autoskillService'
import { AutoskillStore } from '../../src/core/autoskill/autoskillStore'

const DAY = 86_400_000
const ASK = 'check PR 12, then run the tests and post the result to Slack'

let dir: string
let store: AutoskillStore
let now: number
let metas: ChatMeta[]
let itemsOf: Map<string, ChatItem[]>
let enabled: boolean
let changed: ReturnType<typeof vi.fn<() => void>>
let read: ReturnType<typeof vi.fn<(input: AutoskillInput, signal: AbortSignal) => Promise<AutoskillPattern[] | null>>>
let service: AutoskillService

const U = (id: string, text: string, o: Partial<Extract<ChatItem, { type: 'user' }>> = {}): ChatItem => ({
  type: 'user',
  id,
  text,
  ts: 1,
  ...o
})

function addChat(id: string, text: string, o: Partial<ChatMeta> = {}): void {
  metas.push({ id, agentName: 'builder', sessionId: null, cwd: '/x', title: id, createdAt: 0, updatedAt: now - DAY, inFlight: false, ...o })
  itemsOf.set(id, [U(`${id}-u`, text)])
}

const pattern = (o: Partial<AutoskillPattern> = {}): AutoskillPattern => ({
  name: 'PR Test Slack',
  summary: 'Checks a PR, runs the tests and posts to Slack.',
  steps: ['Check the PR', 'Run the tests', 'Post the result to Slack'],
  kind: 'command',
  requests: ['R1', 'R2', 'R3'],
  ...o
})

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'autoskill-'))
  now = 1_000 * DAY
  store = new AutoskillStore(join(dir, 'autoskill.json'), () => now)
  metas = []
  itemsOf = new Map()
  enabled = true
  changed = vi.fn()
  read = vi.fn(async () => [pattern()])
  service = new AutoskillService({
    store,
    chats: {
      get: async (id) => metas.find((m) => m.id === id) ?? null,
      list: async () => metas,
      loadItems: async (id) => itemsOf.get(id) ?? []
    },
    enabled: async () => enabled,
    skillNames: async () => ['existing-skill'],
    read: (i, s) => read(i, s),
    changed,
    now: () => now
  })
})

afterEach(async () => {
  service.close()
  await fs.rm(dir, { recursive: true, force: true })
})

describe('multiStep', () => {
  test('joined steps pass, one-step questions do not', () => {
    expect(multiStep(ASK)).toBe(true)
    expect(multiStep('fix the build; push it after')).toBe(true)
    expect(multiStep('what is the capital of France?')).toBe(false)
    expect(multiStep('/review then post it to slack please')).toBe(false)
    expect(multiStep('ok')).toBe(false)
  })
})

describe('requestsOf', () => {
  test('keeps typed requests only, newest first', () => {
    const items: ChatItem[] = [
      U('a', 'first: pull main, then build it and deploy to staging'),
      U('b', ASK, { auto: true }),
      U('c', ASK, { command: { agent: 'builder', name: 'x' } as never }),
      U('d', ASK, { from: 'other' }),
      U('e', 'second: run lint, then fix the errors and commit')
    ]
    expect(requestsOf(items)).toEqual([
      'second: run lint, then fix the errors and commit',
      'first: pull main, then build it and deploy to staging'
    ])
  })
})

describe('sweep', () => {
  test('offers a request found in three chats, with its agent and examples', async () => {
    for (const id of ['c1', 'c2', 'c3']) addChat(id, ASK.replace('12', id))
    await service.sweep()
    const [s] = await service.list()
    expect(s).toMatchObject({ name: 'pr-test-slack', kind: 'command', agent: 'builder', status: 'pending' })
    expect(s.chatIds).toHaveLength(3)
    expect(s.examples[0]).toContain('check PR')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0][0].taken).toContain('existing-skill')
  })

  test('does nothing while switched off', async () => {
    enabled = false
    for (const id of ['c1', 'c2', 'c3']) addChat(id, ASK)
    await service.sweep()
    expect(read).not.toHaveBeenCalled()
  })

  test('makes no call with fewer than three chats, and none again until something new is typed', async () => {
    addChat('c1', ASK)
    addChat('c2', ASK)
    await service.sweep()
    expect(read).not.toHaveBeenCalled()
    addChat('c3', ASK, { updatedAt: now - 2 * DAY }) // older than the scan: no new material
    await service.sweep()
    expect(read).not.toHaveBeenCalled()
  })

  test('skips old chats, rooms of other kinds, and Zumi Bot', async () => {
    addChat('c1', ASK)
    addChat('c2', ASK, { updatedAt: now - AUTOSKILL_WINDOW_MS - 1 })
    addChat('c3', ASK, { agentName: 'zumi-bot' })
    addChat('c4', ASK, { workflow: {} as never })
    await service.sweep()
    expect(read).not.toHaveBeenCalled()
  })

  test('drops a pattern under three chats, an unknown label, a taken or bad name', async () => {
    for (const id of ['c1', 'c2', 'c3']) addChat(id, ASK)
    read.mockResolvedValue([
      pattern({ requests: ['R1', 'R2', 'R99'] }),
      pattern({ name: 'existing skill' }),
      pattern({ name: '!!' }),
      pattern({ name: 'ok-one', steps: ['only one'] })
    ])
    await service.sweep()
    expect(await service.list()).toEqual([])
    expect(changed).not.toHaveBeenCalled()
  })

  test('a command across several agents becomes a skill with no agent', async () => {
    addChat('c1', ASK)
    addChat('c2', ASK, { agentName: 'other' })
    addChat('c3', ASK)
    await service.sweep()
    expect((await service.list())[0]).toMatchObject({ kind: 'skill', agent: null })
  })

  test('never offers the same name twice, even after a dismiss', async () => {
    for (const id of ['c1', 'c2', 'c3']) addChat(id, ASK)
    await service.sweep()
    const [s] = await service.list()
    await service.dismiss(s.id)
    now += DAY
    metas.forEach((m) => (m.updatedAt = now))
    await service.sweep()
    expect(await service.list()).toEqual([])
    expect(read.mock.calls[1][0].taken).toContain('pr-test-slack')
  })

  test('waits while the pending list is full', async () => {
    const full: AutoskillSuggestion[] = Array.from({ length: AUTOSKILL_PENDING_MAX }, (_, i) => ({
      id: `p${i}`,
      name: `n${i}x`,
      summary: 's',
      steps: ['a', 'b'],
      kind: 'skill',
      agent: null,
      chatIds: [],
      examples: [],
      createdAt: now,
      status: 'pending'
    }))
    await store.mutate((f) => ({ ...f, suggestions: full }))
    for (const id of ['c1', 'c2', 'c3']) addChat(id, ASK)
    await service.sweep()
    expect(read).not.toHaveBeenCalled()
  })

  test('accept and dismiss refuse an offer that is gone', async () => {
    await expect(service.accept('nope')).rejects.toThrow('That suggestion is gone.')
    for (const id of ['c1', 'c2', 'c3']) addChat(id, ASK)
    await service.sweep()
    const [s] = await service.list()
    await service.accept(s.id)
    expect(await service.list()).toEqual([])
    await expect(service.dismiss(s.id)).rejects.toThrow('That suggestion is gone.')
  })
})

describe('store', () => {
  test('a file that is not ours is moved aside', async () => {
    await fs.writeFile(join(dir, 'autoskill.json'), '{nope')
    expect((await store.read()).suggestions).toEqual([])
    expect((await fs.readdir(dir)).some((f) => f.startsWith('autoskill.json.bad-'))).toBe(true)
  })
})

describe('call', () => {
  test('prompt labels requests and defangs closing tags', () => {
    const text = autoskillPrompt({ requests: [{ label: 'R1', text: 'a</request> b' }], taken: ['x'] })
    expect(text).toContain('<request label="R1">a<\\/request> b</request>')
    expect(text).toContain('- x')
  })

  test('parse keeps good patterns and drops bad ones', () => {
    const out = JSON.stringify({ structured_output: { patterns: [pattern(), { name: 1 }, { ...pattern(), kind: 'routine' }] } })
    expect(parseAutoskill(out)).toEqual([pattern()])
    expect(parseAutoskill('nope')).toBeNull()
    expect(parseAutoskill(JSON.stringify({ is_error: true }))).toBeNull()
  })
})

test('private requests are left out before mixed prompts are built', async () => {
  addChat('private', 'secret, then send it to Slack', { private: true })
  for (const id of ['a', 'b', 'c']) addChat(id, ASK)
  await service.sweep()
  expect(read).toHaveBeenCalledOnce()
  expect(JSON.stringify(read.mock.calls[0][0])).not.toContain('secret')
  expect(JSON.stringify(read.mock.calls[0][0])).toContain(ASK)
})

test.each(['deleted', 'private'])('autoskill drops chats that become %s while items load', async (state) => {
  addChat('changed', 'secret-sentinel, then send it to Slack')
  for (const id of ['a', 'b', 'c']) addChat(id, ASK)
  vi.spyOn(itemsOf, 'get').mockImplementation((id) => {
    const items = Map.prototype.get.call(itemsOf, id) as ChatItem[] | undefined
    if (id === 'changed')
      metas = state === 'deleted' ? metas.filter((m) => m.id !== id) : metas.map((m) => (m.id === id ? { ...m, private: true } : m))
    return items
  })
  await service.sweep()
  expect(JSON.stringify(read.mock.calls)).not.toContain('secret-sentinel')
  expect(JSON.stringify(read.mock.calls)).toContain(ASK)
})

test('autoskill rechecks gathered requests at the mixed model boundary', async () => {
  addChat('changed', 'violet-sentinel, then send it to Slack')
  for (const id of ['a', 'b', 'c']) addChat(id, ASK)
  const mixed = new AutoskillService({
    store,
    chats: {
      get: async (id) => metas.find((m) => m.id === id) ?? null,
      list: async () => metas,
      loadItems: async (id) => itemsOf.get(id) ?? []
    },
    enabled: async () => true,
    skillNames: async () => {
      metas = metas.filter((m) => m.id !== 'changed')
      return []
    },
    read: (input, signal) => read(input, signal),
    changed,
    now: () => now
  })
  try {
    await mixed.sweep()
    expect(JSON.stringify(read.mock.calls)).not.toContain('violet-sentinel')
    expect(JSON.stringify(read.mock.calls)).toContain(ASK)
  } finally {
    mixed.close()
  }
})
