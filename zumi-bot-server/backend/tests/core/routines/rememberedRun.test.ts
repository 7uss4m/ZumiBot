import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { AgentSummary } from '@zumibot/shared/types'
import type { Routine, RoutineRun } from '@zumibot/shared/routines'
import { REMEMBER_FAIL_OFF, rememberedEnd, type HeldFinding, type Remembered } from '@zumibot/shared/remembering'
import { DAY_MS } from '@zumibot/shared/watches'
import { ChatStore } from '../../../src/core/store/chatStore'
import { RoutineStore } from '../../../src/core/routines/routineStore'
import { RoutineRunner } from '../../../src/core/routines/routineRunner'
import type { ProbeEnd } from '../../../src/core/btw/sideQuestions'

const CREATED = Date.parse('2026-10-01T10:00:00Z')
const NOW = Date.parse('2026-10-27T12:00:00Z')

const agent: AgentSummary = {
  filePath: '/agents/alpha.md',
  name: 'alpha',
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false
}

const answer = (text: string, o: Partial<ProbeEnd> = {}): ProbeEnd => ({
  ok: true,
  answer: text,
  error: null,
  needsApproval: false,
  costUsd: 0,
  ...o
})

const waitFor = async (check: () => Promise<boolean>) => {
  for (let i = 0; i < 100; i++) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('Timed out waiting for routine run update')
}

describe('RoutineRunner remembered quiet runs', () => {
  let dir: string
  let chats: ChatStore
  let store: RoutineStore
  let runner: RoutineRunner
  let sent: unknown[][]
  let probed: { chatId: string; agent: string; message: string; fresh?: true }[]
  let ends: ProbeEnd[]
  let budgetSpent: number[]
  let findings: HeldFinding[]
  let isOverBudget: boolean
  let isEnabled: boolean
  let probeGate: Promise<void> | null
  let changed: () => void
  let nextId: number
  let now: number

  const build = (): RoutineRunner =>
    new RoutineRunner({
      store,
      chats,
      tasks: {
        submit: async (...args) => {
          sent.push(args)
          return 'sent'
        }
      },
      agents: async () => [agent],
      isRunning: () => false,
      builtInCwd: () => null,
      changed,
      now: () => now,
      newId: () => `id-${++nextId}`,
      probe: async (chatId, agentName, message, o) => {
        probed.push({ chatId, agent: agentName, message, ...(o.fresh ? { fresh: o.fresh } : {}) })
        if (probeGate) await probeGate
        if (o.signal.aborted) return answer('', { ok: false, error: 'aborted' })
        return ends.shift() ?? answer('Nothing new.\nWATCH: same')
      },
      remembered: {
        enabled: () => isEnabled,
        overBudget: async () => isOverBudget,
        spent: (usd) => budgetSpent.push(usd),
        found: async (f) => {
          findings.push(f)
        }
      }
    })

  const makeRemembered = async (o: Partial<Routine> = {}, rem: Partial<Remembered> = {}): Promise<{ r: Routine; chatId: string }> => {
    const chat = (await chats.list())[0] ?? (await chats.create('alpha', '/work'))
    const r: Routine = {
      id: 'rem-1',
      name: 'Remember: Rust 2.0 release',
      enabled: true,
      timeZone: 'UTC',
      trigger: { kind: 'schedule', schedule: { freq: 'weekly', day: 2, time: '12:00' } },
      target: { kind: 'chat', chatId: chat.id },
      prompt: 'Check the Rust blog for a 2.0 announcement.',
      quiet: true,
      endsAt: rememberedEnd(CREATED, CREATED),
      watch: {
        agent: 'alpha',
        chatId: chat.id,
        createdAt: CREATED,
        remembered: {
          subject: 'Rust 2.0 release',
          cared: 'whether a release date was announced',
          lastState: 'No release date announced yet',
          askedAt: CREATED,
          sourceItemId: 'u-1',
          seen: [],
          lastNewAt: CREATED,
          ...rem
        }
      },
      nextRunAt: NOW + 7 * DAY_MS,
      createdAt: CREATED,
      updatedAt: CREATED,
      ...o
    }
    await store.put(r)
    return { r, chatId: chat.id }
  }

  const runsOf = async (id = 'rem-1'): Promise<RoutineRun[]> => (await store.runs())[id] ?? []
  const settled = async (id = 'rem-1') => waitFor(async () => (await runsOf(id)).length > 0 && (await runsOf(id))[0].status !== 'running')

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-remembered-run-'))
    let clock = CREATED
    nextId = 0
    now = NOW
    chats = new ChatStore(
      dir,
      () => ++clock,
      () => `chat-${++nextId}`
    )
    store = new RoutineStore(dir)
    sent = []
    probed = []
    ends = []
    budgetSpent = []
    findings = []
    isOverBudget = false
    isEnabled = true
    probeGate = null
    changed = vi.fn()
    runner = build()
  })

  afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

  it('budget skip: skips with skipReason budget and makes no probe call', async () => {
    isOverBudget = true
    const { r } = await makeRemembered()
    await runner.run(r, 'schedule')
    await settled()
    expect((await runsOf())[0]).toMatchObject({ status: 'skipped', skipReason: 'budget', endedAt: NOW })
    expect(probed).toEqual([])
    expect(sent).toEqual([])
    expect(findings).toEqual([])
    expect(budgetSpent).toEqual([])
  })

  it('switch off: a scheduled or Run now run skips with skipReason off, no probe and no spend', async () => {
    isEnabled = false
    const { r } = await makeRemembered()
    await runner.run(r, 'manual')
    await settled()
    expect((await runsOf())[0]).toMatchObject({ status: 'skipped', skipReason: 'off', endedAt: NOW })
    expect(probed).toEqual([])
    expect(budgetSpent).toEqual([])
    expect(findings).toEqual([])
    expect((await store.get(r.id))?.watch?.remembered?.seen).toEqual([])
  })

  it('switch off mid-probe: abortRemembered aborts it, the run is skipped, seen is not merged and nothing is held', async () => {
    let release!: () => void
    probeGate = new Promise((resolve) => (release = resolve))
    const { r } = await makeRemembered()
    ends = [answer('News!\nSEEN: https://example.com/x | X\nWATCH: changed', { costUsd: 0.02 })]
    await runner.run(r, 'schedule')
    await waitFor(async () => probed.length === 1)
    isEnabled = false
    runner.abortRemembered()
    release()
    await settled()
    expect((await runsOf())[0]).toMatchObject({ status: 'skipped', skipReason: 'off' })
    expect(findings).toEqual([])
    const cur = await store.get(r.id)
    expect(cur?.watch?.remembered?.seen).toEqual([])
    expect(cur?.watch?.remembered?.lastNewAt).toBe(CREATED)
  })

  it('switch off after the probe answered: the finding is neither merged nor held', async () => {
    let release!: () => void
    probeGate = new Promise((resolve) => (release = resolve))
    const { r } = await makeRemembered()
    ends = [answer('News!\nSEEN: https://example.com/x | X\nWATCH: changed', { costUsd: 0.02 })]
    await runner.run(r, 'schedule')
    await waitFor(async () => probed.length === 1)
    isEnabled = false
    release()
    await settled()
    expect((await runsOf())[0]).toMatchObject({ status: 'skipped', skipReason: 'off' })
    expect(findings).toEqual([])
    expect((await store.get(r.id))?.watch?.remembered?.seen).toEqual([])
    expect(budgetSpent).toEqual([0.02])
  })

  it('fresh probe: calls probe with fresh: true and rememberedProbeMessage, and records spent', async () => {
    const { r, chatId } = await makeRemembered()
    ends = [answer('Still no announcement.\nWATCH: same', { costUsd: 0.04 })]
    await runner.run(r, 'schedule')
    await settled()
    expect(probed).toHaveLength(1)
    expect(probed[0]).toMatchObject({ chatId, agent: 'alpha', fresh: true })
    expect(probed[0].message).toContain('Rust 2.0 release')
    expect(probed[0].message).toContain('whether a release date was announced')
    expect(probed[0].message).toContain('Check the Rust blog for a 2.0 announcement.')
    expect(budgetSpent).toEqual([0.04])
  })

  it('same merges seen: merges SEEN lines into watch.remembered.seen with no chat item', async () => {
    const { r } = await makeRemembered()
    ends = [
      answer(
        [
          'Checked blog, nothing new.',
          'SEEN: https://blog.rust-lang.org/post-1 | Weekly update',
          'SEEN: https://blog.rust-lang.org/post-2 | Compiler notes',
          'WATCH: same'
        ].join('\n')
      )
    ]
    await runner.run(r, 'schedule')
    await settled()
    const stored = await store.get(r.id)
    expect(stored?.watch?.remembered?.seen).toEqual([
      { url: 'https://blog.rust-lang.org/post-1', title: 'Weekly update', at: NOW },
      { url: 'https://blog.rust-lang.org/post-2', title: 'Compiler notes', at: NOW }
    ])
    expect((await runsOf())[0]).toMatchObject({ status: 'done', verdict: 'same', summary: 'Checked blog, nothing new.' })
    expect(sent).toEqual([])
    expect(findings).toEqual([])
  })

  it('unclear merges seen and counts: switches off at REMEMBER_FAIL_OFF in a row with no chat item', async () => {
    const { r } = await makeRemembered()
    for (let i = 1; i <= REMEMBER_FAIL_OFF; i++) {
      const fresh = (await store.get(r.id))!
      ends = [answer(`Looked around.\nSEEN: https://example.com/u${i} | Item ${i}`)]
      const before = (await runsOf()).length
      await runner.run(fresh, 'schedule')
      await waitFor(async () => (await runsOf()).length === before + 1 && (await runsOf())[0].status !== 'running')
      const cur = await store.get(r.id)
      expect(cur?.watch?.remembered?.seen.map((s) => s.url)).toContain(`https://example.com/u${i}`)
      expect((await runsOf())[0]).toMatchObject({ status: 'failed', verdict: 'unclear' })
      expect(sent).toEqual([])
      expect(cur?.enabled).toBe(i < REMEMBER_FAIL_OFF)
      if (i === REMEMBER_FAIL_OFF) expect(cur?.nextRunAt).toBeNull()
    }
    expect(findings).toEqual([])
  })

  it('approval is silent: verdict unclear, no chat turn posted', async () => {
    const { r } = await makeRemembered()
    ends = [answer('', { ok: false, needsApproval: true, error: 'Needs your approval in the chat' })]
    await runner.run(r, 'schedule')
    await settled()
    expect((await runsOf())[0]).toMatchObject({ status: 'failed', verdict: 'unclear' })
    expect(sent).toEqual([])
    expect(findings).toEqual([])
  })

  it('changed is held: no submit, found called with body minus SEEN lines, held: true, endsAt moved', async () => {
    const { r, chatId } = await makeRemembered()
    ends = [
      answer(
        [
          'Rust 2.0 release date announced for June 2027: https://blog.rust-lang.org/2-0',
          'SEEN: https://blog.rust-lang.org/2-0 | Rust 2.0 Announcement',
          'WATCH: changed'
        ].join('\n'),
        { costUsd: 0.05 }
      )
    ]
    const run = await runner.run(r, 'schedule')
    await settled()
    expect(sent).toEqual([])
    expect(findings).toEqual([
      {
        routineId: r.id,
        runId: run.id,
        chatId,
        body: 'Rust 2.0 release date announced for June 2027: https://blog.rust-lang.org/2-0',
        foundAt: NOW
      }
    ])
    expect((await runsOf())[0]).toMatchObject({
      status: 'done',
      verdict: 'changed',
      held: true,
      summary: 'Rust 2.0 release date announced for June 2027: https://blog.rust-lang.org/2-0',
      costUsd: 0.05
    })
    const updated = await store.get(r.id)
    expect(updated?.enabled).toBe(true)
    expect(updated?.watch?.remembered?.lastNewAt).toBe(NOW)
    expect(updated?.endsAt).toBe(rememberedEnd(CREATED, NOW))
    expect(updated?.watch?.remembered?.seen).toEqual([{ url: 'https://blog.rust-lang.org/2-0', title: 'Rust 2.0 Announcement', at: NOW }])
  })

  it('done holds and switches off', async () => {
    const { r, chatId } = await makeRemembered()
    ends = [answer(['Rust 2.0 shipped today.\nSEEN: https://blog.rust-lang.org/shipped | Rust 2.0 Shipped\nWATCH: done'].join('\n'))]
    const run = await runner.run(r, 'schedule')
    await settled()
    expect(sent).toEqual([])
    expect(findings).toEqual([
      {
        routineId: r.id,
        runId: run.id,
        chatId,
        body: 'Rust 2.0 shipped today.',
        foundAt: NOW
      }
    ])
    expect((await runsOf())[0]).toMatchObject({ status: 'done', verdict: 'done', held: true })
    const updated = await store.get(r.id)
    expect(updated).toMatchObject({ enabled: false, nextRunAt: null, endsAt: rememberedEnd(CREATED, NOW) })
    expect(updated?.watch?.remembered?.lastNewAt).toBe(NOW)
  })

  it('ended is silent: switches off only with no endedTurn and no run record', async () => {
    const { r } = await makeRemembered()
    await runner.ended(r)
    expect(sent).toEqual([])
    expect(await runsOf()).toEqual([])
    expect(await store.get(r.id)).toMatchObject({ enabled: false, nextRunAt: null })
  })

  it('postHeld posts via tasks.submit with kind routine and clears held', async () => {
    const { r, chatId } = await makeRemembered()
    ends = [answer('Big news.\nWATCH: changed')]
    const run = await runner.run(r, 'schedule')
    await settled()
    expect((await runsOf())[0].held).toBe(true)

    const ok = await runner.postHeld(r.id, run.id, 'Remembered delivery text')
    expect(ok).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0][0]).toBe(chatId)
    expect(sent[0][1]).toBe('Remembered delivery text')
    expect(sent[0][7]).toBe('routine')
    // The instruction is the agent's alone: the chat shows only its reply (hidden as a Run result is).
    expect(sent[0][9]).toEqual({ run: { processId: r.id, remembered: true } })
    const running = (await runsOf())[0]
    expect(running).toMatchObject({ status: 'running', chatId, messageId: sent[0][4] })
    expect(running.held).toBeUndefined()

    await chats.saveItems(chatId, [
      { type: 'user', id: running.messageId!, text: 'Remembered delivery text', ts: 1 },
      { type: 'assistant', id: 'a1', text: 'Shared with user', ts: 2 }
    ])
    runner.chatIdle(chatId)
    await waitFor(async () => (await runsOf())[0].status === 'done')
    expect((await runsOf())[0]).toMatchObject({ status: 'done', verdict: 'changed' })
  })

  it('postHeld on deleted chat, missing routine, or missing run returns false', async () => {
    const { r, chatId } = await makeRemembered()
    ends = [answer('Big news.\nWATCH: changed')]
    const run = await runner.run(r, 'schedule')
    await settled()

    expect(await runner.postHeld('missing-routine', run.id, 'hi')).toBe(false)
    expect(await runner.postHeld(r.id, 'missing-run', 'hi')).toBe(false)
    await chats.remove(chatId)
    expect(await runner.postHeld(r.id, run.id, 'hi')).toBe(false)
    expect(sent).toEqual([])
  })

  it('delivery cost is spent: settling a postHeld run reports its delivery cost once', async () => {
    const { r, chatId } = await makeRemembered()
    ends = [answer('Big news.\nWATCH: changed', { costUsd: 0 })]
    const run = await runner.run(r, 'schedule')
    await settled()
    expect(budgetSpent).toEqual([])

    expect(await runner.postHeld(r.id, run.id, 'Delivery text')).toBe(true)
    const posted = (await runsOf())[0]
    await chats.saveItems(chatId, [{ type: 'user', id: posted.messageId!, text: 'Delivery text', ts: 1 }])
    runner.chatCost(chatId, 0.3)
    await waitFor(async () => (await store.getRun(r.id, run.id))?.costUsd === 0.3)

    await chats.saveItems(chatId, [
      { type: 'user', id: posted.messageId!, text: 'Delivery text', ts: 1 },
      { type: 'assistant', id: 'a1', text: 'Told', ts: 2 }
    ])
    runner.chatIdle(chatId)
    await waitFor(async () => (await runsOf())[0].status === 'done')
    expect(budgetSpent).toEqual([0.3])
  })

  it('delivery cost does not double-count earlier probe cost', async () => {
    const { r, chatId } = await makeRemembered()
    ends = [answer('Big news.\nWATCH: changed', { costUsd: 0.05 })]
    const run = await runner.run(r, 'schedule')
    await settled()
    expect(budgetSpent).toEqual([0.05])

    expect(await runner.postHeld(r.id, run.id, 'Delivery text')).toBe(true)
    const posted = (await runsOf())[0]
    await chats.saveItems(chatId, [{ type: 'user', id: posted.messageId!, text: 'Delivery text', ts: 1 }])
    runner.chatCost(chatId, 0.3)
    await waitFor(async () => ((await store.getRun(r.id, run.id))?.costUsd ?? 0) > 0.3)

    await chats.saveItems(chatId, [
      { type: 'user', id: posted.messageId!, text: 'Delivery text', ts: 1 },
      { type: 'assistant', id: 'a1', text: 'Told', ts: 2 }
    ])
    runner.chatIdle(chatId)
    await waitFor(async () => (await runsOf())[0].status === 'done')
    expect(budgetSpent).toEqual([0.05, 0.3])
  })

  it('explicit watch unchanged: ignores remembered budget, probes without fresh, posts changedTurn directly', async () => {
    isOverBudget = true
    const chat = await chats.create('alpha', '/work')
    const explicit: Routine = {
      id: 'exp-1',
      name: 'PR watch',
      enabled: true,
      timeZone: 'UTC',
      trigger: { kind: 'schedule', schedule: { freq: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] } },
      target: { kind: 'chat', chatId: chat.id },
      prompt: 'Check PR',
      quiet: true,
      watch: { agent: 'alpha', chatId: chat.id, createdAt: CREATED },
      nextRunAt: NOW + DAY_MS,
      createdAt: CREATED,
      updatedAt: CREATED
    }
    await store.put(explicit)
    ends = [answer('CI failed.\nWATCH: changed', { costUsd: 0.07 })]
    await runner.run(explicit, 'schedule')
    await waitFor(async () => sent.length === 1)
    expect(probed).toHaveLength(1)
    expect(probed[0].fresh).toBeUndefined()
    expect(sent[0][1]).toContain('CI failed.')
    expect(sent[0][9]).toBeUndefined()
    expect(findings).toEqual([])
    expect(budgetSpent).toEqual([])
  })
})
