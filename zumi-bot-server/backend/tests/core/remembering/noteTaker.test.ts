import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Engine } from '@zumibot/shared/engine'
import type { TurnEnd } from '@zumibot/shared/notify'
import {
  REMEMBER_IDLE_MS,
  REMEMBER_INPUT_CHARS,
  REMEMBER_PER_CHAT,
  REMEMBER_SEED_WINDOW_MS,
  REMEMBER_TOTAL,
  type LooseEnd
} from '@zumibot/shared/remembering'
import type { Routine } from '@zumibot/shared/routines'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { DAY_MS } from '@zumibot/shared/watches'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { agentAllowKey } from '../../../src/core/chat/controlProtocol'
import {
  NoteTaker,
  buildNoteMessages,
  noteSkip,
  stretchAllFailedOrStopped,
  type NoteSkipContext
} from '../../../src/core/remembering/noteTaker'
import type { NoteInput } from '../../../src/core/remembering/noteTakerCall'
import { RememberingStore } from '../../../src/core/remembering/rememberingStore'
import type { RunCost } from '../../../src/core/usage/runCost'

const MIN_MS = 60_000
const HOUR_MS = 3_600_000

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-note-taker-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

interface FakeTimer {
  id: number
  fn: () => void
  fireAt: number
  ms: number
  cleared: boolean
}

function makeChat(id: string, over: Partial<ChatMeta> = {}): ChatMeta {
  return {
    id,
    agentName: 'scout',
    sessionId: 'sess-1',
    cwd: '/tmp',
    title: `Chat ${id}`,
    createdAt: Date.UTC(2026, 2, 1, 10, 0),
    updatedAt: Date.UTC(2026, 2, 1, 10, 0),
    inFlight: false,
    ...over
  }
}

function makeTurn(prefix: string, ts: number, userText: string, replyText: string): ChatItem[] {
  return [
    { type: 'user', id: `${prefix}-u`, text: userText, ts },
    { type: 'assistant', id: `${prefix}-a`, text: replyText, ts: ts + 5_000 }
  ]
}

function makeLooseEnd(over: Partial<LooseEnd> = {}): LooseEnd {
  return {
    subject: 'Missing journalist story',
    cared: 'whether any outlet published a follow-up',
    lastState: 'story went quiet in February',
    checkPrompt: 'Search for any new articles about the missing journalist story.',
    sourceItemId: 't1-u',
    ...over
  }
}

function makeRememberedRoutine(id: string, chatId: string, now: number, over: Partial<Routine> = {}): Routine {
  return {
    id,
    name: `Thread ${id}`,
    enabled: true,
    timeZone: 'UTC',
    trigger: { kind: 'schedule', schedule: { freq: 'weekly', day: 3, time: '12:00' } },
    target: { kind: 'chat', chatId },
    prompt: 'check',
    quiet: true,
    endsAt: now + 30 * DAY_MS,
    watch: {
      agent: 'scout',
      chatId,
      createdAt: now - DAY_MS,
      remembered: {
        subject: `Subject ${id}`,
        cared: 'cared',
        lastState: 'state',
        askedAt: now - DAY_MS,
        sourceItemId: 'u-0',
        seen: [],
        lastNewAt: now - DAY_MS
      }
    },
    nextRunAt: now + 7 * DAY_MS,
    createdAt: now - DAY_MS,
    updatedAt: now - DAY_MS,
    ...over
  }
}

const waitUntil = async (cond: () => boolean, timeoutMs = 2_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}

async function setup(initialNow = Date.UTC(2026, 5, 15, 14, 0)) {
  let now = initialNow
  let nextTimerId = 1
  const timers = new Map<number, FakeTimer>()
  const chats = new Map<string, ChatMeta>()
  const chatItems = new Map<string, ChatItem[]>()
  const rules = new Map<string, Set<string>>()
  const engines = new Map<string, Engine>()
  const isolations = new Map<string, string>()
  let rememberedList: Routine[] = []
  const subjectsByChat = new Map<string, string[]>()
  const created: Array<{ chatId: string; agent: string; end: LooseEnd; askedAt: number }> = []
  const recordedCosts: Array<{ chatId: string; cost: RunCost; id: string | null; at: number }> = []
  const calls: Array<{ chatId: string; input: NoteInput; signal: AbortSignal }> = []

  const allowWeb = (agent: string) => {
    const set = rules.get(agent) ?? new Set<string>()
    set.add(agentAllowKey('WebSearch', {}))
    set.add(agentAllowKey('WebFetch', {}))
    rules.set(agent, set)
  }
  allowWeb('scout')

  const store = new RememberingStore(dir, () => now)
  await store.load()
  await store.setSettings({ enabled: true, weeklyBudgetUsd: 2 })

  let callImpl: (o: {
    chatId: string
    input: NoteInput
    signal: AbortSignal
    onCost(cost: RunCost, id: string | null): void
  }) => Promise<LooseEnd | null> = async () => null

  const nt = new NoteTaker({
    store,
    chats: {
      list: async () => [...chats.values()],
      get: async (id) => chats.get(id) ?? null,
      loadItems: async (id) => chatItems.get(id) ?? []
    },
    approvals: {
      has: (agent, key) => rules.get(agent)?.has(key) ?? false
    },
    watches: {
      createRemembered: async (chatId, agent, end, askedAt) => {
        created.push({ chatId, agent, end, askedAt })
        return makeRememberedRoutine(`rt-${created.length}`, chatId, now)
      },
      rememberedOf: async (chatId) => (chatId === undefined ? rememberedList : rememberedList.filter((r) => r.watch?.chatId === chatId)),
      subjectsOf: async (chatId) => subjectsByChat.get(chatId) ?? []
    },
    usage: {
      recordModerator: (chatId, cost, id, at) => {
        recordedCosts.push({ chatId, cost, id, at })
      }
    },
    engineOf: async (agent) => engines.get(agent) ?? 'claude',
    isolationOf: (agent) => isolations.get(agent) ?? 'off',
    timeZone: async () => 'UTC',
    call: (o) => {
      calls.push({ chatId: o.chatId, input: o.input, signal: o.signal })
      return callImpl(o)
    },
    now: () => now,
    setTimer: (fn, ms) => {
      const id = nextTimerId++
      timers.set(id, { id, fn, fireAt: now + ms, ms, cleared: false })
      return id
    },
    clearTimer: (t) => {
      const entry = timers.get(t as number)
      if (entry) {
        entry.cleared = true
        timers.delete(t as number)
      }
    }
  })

  const advanceBy = async (ms: number): Promise<void> => {
    const target = now + ms
    while (true) {
      const ready = [...timers.values()].filter((t) => t.fireAt <= target).sort((a, b) => a.fireAt - b.fireAt)
      if (ready.length === 0) break
      const next = ready[0]!
      timers.delete(next.id)
      now = next.fireAt
      next.fn()
      await nt.idle()
    }
    now = target
    await nt.idle()
  }

  return {
    nt,
    store,
    chats,
    chatItems,
    rules,
    engines,
    isolations,
    subjectsByChat,
    created,
    recordedCosts,
    calls,
    allowWeb,
    setRemembered: (list: Routine[]) => {
      rememberedList = list
    },
    setCallImpl: (fn: typeof callImpl) => {
      callImpl = fn
    },
    getNow: () => now,
    setNow: (ms: number) => {
      now = ms
    },
    activeTimers: () => [...timers.values()],
    advanceBy
  }
}

describe('noteSkip (table test)', () => {
  const baseCtx = (): NoteSkipContext => ({
    enabled: true,
    engine: 'claude',
    isolation: 'off',
    hasWebSearch: true,
    hasWebFetch: true,
    chatCount: 0,
    totalCount: 0,
    overBudget: false
  })

  it('returns null when every condition passes', () => {
    expect(noteSkip(makeChat('c1'), 'scout', baseCtx())).toBeNull()
  })

  const cases: Array<{ name: string; meta?: Partial<ChatMeta>; agent?: string; ctx?: Partial<NoteSkipContext> }> = [
    { name: 'switch off', ctx: { enabled: false } },
    {
      name: 'room (group chat)',
      meta: {
        agentName: '',
        group: { members: ['scout', 'writer'], sessions: {}, seen: {}, role: '', active: [], queue: [] }
      },
      agent: ''
    },
    { name: 'archived chat', meta: { archivedAt: Date.UTC(2026, 5, 1) } },
    { name: 'asked chat', meta: { asked: { by: 'other', from: 'c0', fromTitle: 'Other', chain: ['other'] } } },
    { name: 'embed chat', meta: { embed: { embedId: 'e1', visitorId: 'v1' } } },
    { name: 'task chat', meta: { task: { todoId: 'td1' } } },
    { name: 'cardComments chat', meta: { cardComments: { todoId: 'td1' } } },
    { name: 'attempt chat', meta: { attempt: { todoId: 'td1', setId: 's1', n: 1 } } },
    { name: 'workflow chat', meta: { workflow: { workflowId: 'w1', runId: 'r1', stepId: 'st1', name: 'Flow' } } },
    { name: 'workflowTest chat', meta: { workflowTest: 'Flow' } },
    { name: 'routine-created chat', ctx: { routineChat: true } },
    { name: 'Night Shift chat', ctx: { nightShift: true } },
    { name: 'Autopilot chat', meta: { autopilot: { runId: 'ap1', key: 'k1' } } },
    { name: 'agent zumi-bot', meta: { agentName: ZUMI_BOT_NAME }, agent: ZUMI_BOT_NAME },
    { name: 'engine != claude', ctx: { engine: 'codex' } },
    { name: 'isolation != off', ctx: { isolation: 'container' } },
    { name: 'missing WebSearch approval', ctx: { hasWebSearch: false } },
    { name: 'missing WebFetch approval', ctx: { hasWebFetch: false } },
    { name: 'chat at REMEMBER_PER_CHAT', ctx: { chatCount: REMEMBER_PER_CHAT } },
    { name: 'total at REMEMBER_TOTAL', ctx: { totalCount: REMEMBER_TOTAL } },
    { name: 'over weekly budget', ctx: { overBudget: true } },
    { name: 'every turn stopped or failed', ctx: { allFailedOrStopped: true } }
  ]

  for (const c of cases) {
    it(`skips: ${c.name}`, () => {
      const meta = makeChat('c1', c.meta)
      const reason = noteSkip(meta, c.agent ?? meta.agentName, { ...baseCtx(), ...c.ctx })
      expect(reason).not.toBeNull()
    })
  }
})

describe('buildNoteMessages & stretchAllFailedOrStopped', () => {
  it('keeps oldest-first user messages and tails of replies within REMEMBER_INPUT_CHARS, keeping newest', () => {
    const t0 = Date.UTC(2026, 5, 15, 10, 0)
    const items: ChatItem[] = [
      ...makeTurn('t1', t0, 'old-question ' + 'a'.repeat(2500), 'old-reply-head ' + 'b'.repeat(2500) + ' OLD-TAIL'),
      ...makeTurn('t2', t0 + MIN_MS, 'mid-question ' + 'c'.repeat(2500), 'mid-reply-head ' + 'd'.repeat(2500) + ' MID-TAIL'),
      ...makeTurn('t3', t0 + 2 * MIN_MS, 'new-question', 'new-reply-head ' + 'e'.repeat(2500) + ' NEW-TAIL')
    ]
    const msgs = buildNoteMessages(items)
    const total = msgs.reduce((n, m) => n + [...m.text].length, 0)
    expect(total).toBeLessThanOrEqual(REMEMBER_INPUT_CHARS)
    expect(msgs.at(-1)?.role).toBe('assistant')
    expect(msgs.at(-1)?.text).toContain('NEW-TAIL')
    expect(msgs.some((m) => m.role === 'user' && m.text === 'new-question')).toBe(true)
  })

  it('detects when every turn in a stretch was stopped or failed', () => {
    const t0 = Date.UTC(2026, 5, 15, 10, 0)
    expect(
      stretchAllFailedOrStopped([
        { type: 'user', id: 'u1', text: 'hi', ts: t0 },
        { type: 'error', id: 'e1', text: 'boom', ts: t0 + 1 }
      ])
    ).toBe(true)
    expect(
      stretchAllFailedOrStopped([
        { type: 'user', id: 'u1', text: 'hi', ts: t0 },
        { type: 'assistant', id: 'a1', text: 'partial', ts: t0 + 1 },
        { type: 'notice', id: 'n1', kind: 'stopped', text: 'Stopped', ts: t0 + 2 }
      ])
    ).toBe(true)
    expect(
      stretchAllFailedOrStopped([
        { type: 'user', id: 'u1', text: 'hi', ts: t0 },
        { type: 'assistant', id: 'a1', text: 'Good answer', ts: t0 + 1 },
        { type: 'user', id: 'u2', text: 'next', ts: t0 + 2 },
        { type: 'error', id: 'e2', text: 'boom', ts: t0 + 3 }
      ])
    ).toBe(false)
  })
})

describe('NoteTaker', () => {
  it('turn end then 30 min -> one call; records cost to usage and store', async () => {
    const h = await setup()
    const t0 = h.getNow()
    h.chats.set('c1', makeChat('c1', { replyAt: t0 }))
    h.chatItems.set('c1', makeTurn('t1', t0 - 10_000, 'Any update on the Mars probe?', 'No news since January.'))
    h.subjectsByChat.set('c1', ['Existing watch'])

    const cost: RunCost = { totalUsd: 0.012, models: {} }
    h.setCallImpl(async ({ onCost }) => {
      onCost(cost, 'run-uuid-1')
      return null
    })

    h.nt.turnEnded({ chatId: 'c1', agent: 'scout', outcome: 'ok' })

    // At 29 min: not called yet.
    await h.advanceBy(29 * MIN_MS)
    expect(h.calls).toHaveLength(0)

    // At 30 min: called once.
    await h.advanceBy(1 * MIN_MS)
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]!.chatId).toBe('c1')
    expect(h.calls[0]!.input.known).toEqual(['Existing watch'])
    expect(h.calls[0]!.input.messages).toEqual([
      { role: 'user', id: 't1-u', text: 'Any update on the Mars probe?' },
      { role: 'assistant', text: 'No news since January.' }
    ])
    expect(h.recordedCosts).toEqual([{ chatId: 'c1', cost, id: 'run-uuid-1', at: h.getNow() }])
    expect(h.store.spend(h.getNow())).toBeCloseTo(0.012)
  })

  it('a read point whose item is gone reads only the newest turn, never the whole chat again', async () => {
    const h = await setup()
    const t0 = h.getNow()
    h.chats.set('c1', makeChat('c1', { replyAt: t0 }))
    h.chatItems.set('c1', [
      ...makeTurn('t1', t0 - 2 * DAY_MS, 'Long ago', 'Old reply'),
      ...makeTurn('t2', t0 - 10_000, 'Latest question', 'Latest reply')
    ])
    await h.store.setReadPoint('c1', 'deleted-item')
    h.nt.turnEnded({ chatId: 'c1', agent: 'scout', outcome: 'ok' })
    await h.advanceBy(REMEMBER_IDLE_MS)
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]!.input.messages.map((m) => m.text)).toEqual(['Latest question', 'Latest reply'])
    expect(h.store.readPoint('c1')).toBe('t2-a')
  })

  it('turns at 0, 25, 50 min -> one call at 80 min covering all three (Review Focus 1)', async () => {
    const h = await setup()
    const t0 = h.getNow()
    const items: ChatItem[] = [...makeTurn('t1', t0, 'Question 1', 'Reply 1')]
    h.chats.set('c1', makeChat('c1', { replyAt: t0 }))
    h.chatItems.set('c1', items)

    // t = 0 min
    h.nt.turnEnded({ chatId: 'c1', agent: 'scout', outcome: 'ok' })

    // t = 25 min: second turn ends -> resets timer
    await h.advanceBy(25 * MIN_MS)
    items.push(...makeTurn('t2', h.getNow(), 'Question 2', 'Reply 2'))
    h.nt.turnEnded({ chatId: 'c1', agent: 'scout', outcome: 'ok' })
    expect(h.calls).toHaveLength(0)

    // t = 50 min: third turn ends -> resets timer again
    await h.advanceBy(25 * MIN_MS)
    items.push(...makeTurn('t3', h.getNow(), 'Question 3', 'Reply 3'))
    h.nt.turnEnded({ chatId: 'c1', agent: 'scout', outcome: 'ok' })
    expect(h.calls).toHaveLength(0)

    // t = 79 min: still no call
    await h.advanceBy(29 * MIN_MS)
    expect(h.calls).toHaveLength(0)

    // t = 80 min: exactly one call covering all three turns!
    await h.advanceBy(1 * MIN_MS)
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]!.input.messages.map((m) => m.text)).toEqual([
      'Question 1',
      'Reply 1',
      'Question 2',
      'Reply 2',
      'Question 3',
      'Reply 3'
    ])
    expect(h.store.readPoint('c1')).toBe('t3-a')
  })

  it('skips TurnEnd immediately for non-ok outcome, asked, workflow, or council', async () => {
    const h = await setup()
    const t0 = h.getNow()
    h.chats.set('c1', makeChat('c1', { replyAt: t0 }))
    h.chatItems.set('c1', makeTurn('t1', t0, 'Hi', 'Hello'))

    const skipped: TurnEnd[] = [
      { chatId: 'c1', agent: 'scout', outcome: 'error' },
      { chatId: 'c1', agent: 'scout', outcome: 'stopped' },
      { chatId: 'c1', agent: 'scout', outcome: 'ok', asked: true },
      { chatId: 'c1', agent: 'scout', outcome: 'ok', workflow: true },
      { chatId: 'c1', agent: 'scout', outcome: 'ok', council: true }
    ]
    for (const e of skipped) h.nt.turnEnded(e)

    expect(h.activeTimers()).toEqual([])
    await h.advanceBy(REMEMBER_IDLE_MS + MIN_MS)
    expect(h.calls).toHaveLength(0)
  })

  it('switch off -> no call', async () => {
    const h = await setup()
    await h.store.setSettings({ enabled: false, weeklyBudgetUsd: 2 })
    const t0 = h.getNow()
    h.chats.set('c1', makeChat('c1', { replyAt: t0 }))
    h.chatItems.set('c1', makeTurn('t1', t0, 'Hi', 'Hello'))

    h.nt.turnEnded({ chatId: 'c1', agent: 'scout', outcome: 'ok' })
    await h.advanceBy(REMEMBER_IDLE_MS + MIN_MS)
    expect(h.calls).toHaveLength(0)
  })

  it('read point advances after a null result and after a thrown call', async () => {
    const h = await setup()
    const t0 = h.getNow()
    h.chats.set('c1', makeChat('c1', { replyAt: t0 }))
    h.chatItems.set('c1', makeTurn('t1', t0, 'First', 'Answer 1'))
    h.chats.set('c2', makeChat('c2', { replyAt: t0 }))
    h.chatItems.set('c2', makeTurn('t2', t0, 'Second', 'Answer 2'))

    h.setCallImpl(async ({ chatId }) => {
      if (chatId === 'c2') throw new Error('boom')
      return null
    })

    h.nt.turnEnded({ chatId: 'c1', agent: 'scout', outcome: 'ok' })
    h.nt.turnEnded({ chatId: 'c2', agent: 'scout', outcome: 'ok' })
    await h.advanceBy(REMEMBER_IDLE_MS)

    expect(h.calls).toHaveLength(2)
    expect(h.store.readPoint('c1')).toBe('t1-a')
    expect(h.store.readPoint('c2')).toBe('t2-a')
    expect(h.created).toEqual([])
  })

  it('creates a remembered thread with askedAt = source item ts (and falls back to now if id not found)', async () => {
    const h = await setup()
    const t0 = h.getNow()
    const askedTs = t0 - 5 * MIN_MS
    h.chats.set('c1', makeChat('c1', { replyAt: t0 }))
    h.chatItems.set('c1', makeTurn('t1', askedTs, 'What happened to that journalist?', 'No updates yet.'))
    h.chats.set('c2', makeChat('c2', { replyAt: t0 }))
    h.chatItems.set('c2', makeTurn('t2', askedTs, 'Will the bridge open?', 'Still under repair.'))

    const end1 = makeLooseEnd({ sourceItemId: 't1-u' })
    const end2 = makeLooseEnd({ subject: 'Bridge opening', sourceItemId: 'unknown-id' })
    h.setCallImpl(async ({ chatId }) => (chatId === 'c1' ? end1 : end2))

    h.nt.turnEnded({ chatId: 'c1', agent: 'scout', outcome: 'ok' })
    h.nt.turnEnded({ chatId: 'c2', agent: 'scout', outcome: 'ok' })
    await h.advanceBy(REMEMBER_IDLE_MS)

    expect(h.created).toHaveLength(2)
    expect(h.created.find((c) => c.chatId === 'c1')).toEqual({
      chatId: 'c1',
      agent: 'scout',
      end: end1,
      askedAt: askedTs
    })
    expect(h.created.find((c) => c.chatId === 'c2')).toEqual({
      chatId: 'c2',
      agent: 'scout',
      end: end2,
      askedAt: t0 + REMEMBER_IDLE_MS
    })
  })

  it('seeding: chat idle 2 h with no read point -> queued with that day turns; idle 3 days -> read point set, no call', async () => {
    const h = await setup()
    const now = h.getNow()

    // Chat idle 2 h with old turn (5 days ago) + today's turn (2 h ago), no read point.
    const recentTs = now - 2 * HOUR_MS
    h.chats.set('c-recent', makeChat('c-recent', { replyAt: recentTs }))
    h.chatItems.set('c-recent', [
      ...makeTurn('old', now - 5 * DAY_MS, 'Five days ago', 'Old reply'),
      ...makeTurn('today', recentTs - 10_000, 'Two hours ago', 'Recent reply')
    ])

    // Chat idle 3 days, no read point.
    const oldTs = now - 3 * DAY_MS
    h.chats.set('c-old', makeChat('c-old', { replyAt: oldTs }))
    h.chatItems.set('c-old', makeTurn('ancient', oldTs - 10_000, 'Three days ago', 'Ancient reply'))

    // Chat with read point and newer item idle 45 min -> queued with items after read point.
    const newerTs = now - 45 * MIN_MS
    h.chats.set('c-rp', makeChat('c-rp', { replyAt: newerTs }))
    h.chatItems.set('c-rp', [
      ...makeTurn('prev', now - 4 * DAY_MS, 'Already read', 'Old answer'),
      ...makeTurn('fresh', newerTs - 10_000, 'New question', 'New answer')
    ])
    await h.store.setReadPoint('c-rp', 'prev-a')

    await h.nt.start()
    await h.nt.idle()

    // c-old gets read point set immediately, never called.
    expect(h.store.readPoint('c-old')).toBe('ancient-a')
    expect(h.calls.map((c) => c.chatId).sort()).toEqual(['c-recent', 'c-rp'])

    const recentCall = h.calls.find((c) => c.chatId === 'c-recent')!
    expect(recentCall.input.messages.map((m) => m.text)).toEqual(['Two hours ago', 'Recent reply'])
    expect(h.store.readPoint('c-recent')).toBe('today-a')

    const rpCall = h.calls.find((c) => c.chatId === 'c-rp')!
    expect(rpCall.input.messages.map((m) => m.text)).toEqual(['New question', 'New answer'])
    expect(h.store.readPoint('c-rp')).toBe('fresh-a')
  })

  it('seeding marks every older chat in one store write', async () => {
    const h = await setup()
    const now = h.getNow()
    for (let i = 0; i < 5; i++) {
      const ts = now - (3 + i) * DAY_MS
      h.chats.set(`c${i}`, makeChat(`c${i}`, { replyAt: ts }))
      h.chatItems.set(`c${i}`, makeTurn(`t${i}`, ts - 10_000, 'Old', 'Reply'))
    }
    const one = vi.spyOn(h.store, 'setReadPoint')
    const many = vi.spyOn(h.store, 'setReadPoints')
    await h.nt.start()
    expect(one).not.toHaveBeenCalled()
    expect(many).toHaveBeenCalledTimes(1)
    expect([0, 1, 2, 3, 4].map((i) => h.store.readPoint(`c${i}`))).toEqual(['t0-a', 't1-a', 't2-a', 't3-a', 't4-a'])
    expect(h.calls).toEqual([])
  })

  it('runs at most REMEMBER_PARALLEL (2) queued chats in flight at once across 5 queued chats', async () => {
    const h = await setup()
    const now = h.getNow()
    const recentTs = now - 2 * HOUR_MS
    for (let i = 1; i <= 5; i++) {
      const id = `c${i}`
      h.chats.set(id, makeChat(id, { replyAt: recentTs }))
      h.chatItems.set(id, makeTurn(`t${i}`, recentTs - 10_000, `Question ${i}`, `Reply ${i}`))
    }

    let inFlight = 0
    let maxInFlight = 0
    const resolvers: Array<() => void> = []
    h.setCallImpl(
      () =>
        new Promise<LooseEnd | null>((resolve) => {
          inFlight++
          if (inFlight > maxInFlight) maxInFlight = inFlight
          resolvers.push(() => {
            inFlight--
            resolve(null)
          })
        })
    )

    await h.nt.start()
    await waitUntil(() => h.calls.length === 2)

    expect(inFlight).toBe(2)
    expect(maxInFlight).toBe(2)
    expect(h.calls).toHaveLength(2)

    // Release calls one by one; concurrency stays <= 2 until all 5 complete.
    let released = 0
    while (released < 5) {
      await waitUntil(() => resolvers.length > 0)
      const next = resolvers.shift()!
      released++
      next()
      if (released <= 3) {
        const expectedTotal = Math.min(5, 2 + released)
        await waitUntil(() => h.calls.length === expectedTotal)
      }
      expect(maxInFlight).toBeLessThanOrEqual(2)
    }
    await h.nt.idle()

    expect(inFlight).toBe(0)
    expect(h.calls).toHaveLength(5)
    for (let i = 1; i <= 5; i++) {
      expect(h.store.readPoint(`c${i}`)).toBe(`t${i}-a`)
    }
  })

  it('respects skip rules in NoteTaker (no WebSearch/WebFetch, cap reached, over budget) and does not call', async () => {
    const h = await setup()
    const t0 = h.getNow()
    // Agent without WebFetch
    const onlySearch = new Set([agentAllowKey('WebSearch', {})])
    h.rules.set('half-web', onlySearch)
    h.chats.set('c-noweb', makeChat('c-noweb', { agentName: 'half-web', replyAt: t0 }))
    h.chatItems.set('c-noweb', makeTurn('tw', t0, 'Question', 'Answer'))

    // Chat at per-chat cap
    h.chats.set('c-capped', makeChat('c-capped', { replyAt: t0 }))
    h.chatItems.set('c-capped', makeTurn('tc', t0, 'Question', 'Answer'))
    h.setRemembered([makeRememberedRoutine('r1', 'c-capped', t0), makeRememberedRoutine('r2', 'c-capped', t0)])

    h.nt.turnEnded({ chatId: 'c-noweb', agent: 'half-web', outcome: 'ok' })
    h.nt.turnEnded({ chatId: 'c-capped', agent: 'scout', outcome: 'ok' })
    await h.advanceBy(REMEMBER_IDLE_MS)
    expect(h.calls).toHaveLength(0)

    // Over budget skips eligible chat too.
    h.setRemembered([])
    await h.store.addSpend(2, t0)
    h.chats.set('c-budget', makeChat('c-budget', { replyAt: t0 }))
    h.chatItems.set('c-budget', makeTurn('tb', t0, 'Question', 'Answer'))
    h.nt.turnEnded({ chatId: 'c-budget', agent: 'scout', outcome: 'ok' })
    await h.advanceBy(REMEMBER_IDLE_MS)
    expect(h.calls).toHaveLength(0)
  })

  it('stop() clears timers, aborts in-flight calls, and does not advance read point', async () => {
    const h = await setup()
    const t0 = h.getNow()
    h.chats.set('c1', makeChat('c1', { replyAt: t0 - 2 * HOUR_MS }))
    h.chatItems.set('c1', makeTurn('t1', t0 - 2 * HOUR_MS - 10_000, 'Question', 'Answer'))

    let aborted = false
    let release!: () => void
    h.setCallImpl(
      ({ signal }) =>
        new Promise<LooseEnd | null>((resolve) => {
          signal.addEventListener('abort', () => {
            aborted = true
            resolve(null)
          })
          release = () => resolve(makeLooseEnd())
        })
    )

    await h.nt.start()
    await waitUntil(() => h.calls.length === 1)
    expect(h.calls).toHaveLength(1)

    h.nt.stop()
    release()
    await h.nt.idle()

    expect(aborted).toBe(true)
    expect(h.store.readPoint('c1')).toBeNull()
    expect(h.created).toEqual([])
  })

  it('start() is a no-op while switch is off and seeds once switched on', async () => {
    const h = await setup()
    const now = h.getNow()
    await h.store.setSettings({ enabled: false, weeklyBudgetUsd: 2 })
    h.chats.set('c-recent', makeChat('c-recent', { replyAt: now - 2 * HOUR_MS }))
    h.chatItems.set('c-recent', makeTurn('tr', now - 2 * HOUR_MS - 10_000, 'Recent', 'Reply'))
    h.chats.set('c-old', makeChat('c-old', { replyAt: now - 3 * DAY_MS }))
    h.chatItems.set('c-old', makeTurn('to', now - 3 * DAY_MS - 10_000, 'Old', 'Reply'))

    await h.nt.start()
    await h.nt.idle()
    expect(h.calls).toHaveLength(0)
    expect(h.store.readPoint('c-old')).toBeNull()

    await h.store.setSettings({ enabled: true, weeklyBudgetUsd: 2 })
    await h.nt.start()
    await h.nt.idle()
    expect(h.calls.map((c) => c.chatId)).toEqual(['c-recent'])
    expect(h.store.readPoint('c-old')).toBe('to-a')
  })
})

it('private remembering sends only ordinary chat text', async () => {
  const h = await setup()
  const t = h.getNow()
  for (const id of ['private', 'ordinary']) {
    h.chats.set(id, makeChat(id, { replyAt: t, ...(id === 'private' ? { private: true } : {}) }))
    h.chatItems.set(id, makeTurn(id, t - 10000, id + '-sentinel', 'reply'))
    h.nt.turnEnded({ chatId: id, agent: 'scout', outcome: 'ok' })
  }
  await h.advanceBy(30 * MIN_MS)
  expect(JSON.stringify(h.calls)).not.toContain('private-sentinel')
  expect(JSON.stringify(h.calls)).toContain('ordinary-sentinel')
  h.nt.stop()
})
