import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { capRefusal, type Engine } from '@zumibot/shared/engine'
import type { ChatMeta } from '@zumibot/shared/types'
import { DAY_MS, GOAL_QUESTION, type WatchThen } from '@zumibot/shared/watches'
import { REMEMBER_PER_CHAT, REMEMBER_TOTAL, checkTime, rememberedEnd, type LooseEnd } from '@zumibot/shared/remembering'
import { nextRun } from '@zumibot/shared/schedule'
import { PROBE_SANDBOXED } from '../../src/core/chat/chatService'
import { RoutineStore } from '../../src/core/routines/routineStore'
import { WatchService, endWatchOnGoal, removeWatchWorkflowsOf } from '../../src/core/routines/watchService'
import { WorkflowStore } from '../../src/core/workflows/workflowStore'

const NOW = Date.UTC(2026, 11, 5, 8, 0, 0)
let dir: string
let store: RoutineStore
let workflows: WorkflowStore
let problems: string[]
let metas: Record<string, Partial<ChatMeta>>
let engines: Record<string, Engine>
let isolation: Record<string, string>
let n: number
const rearm = vi.fn(async () => {})
const changed = vi.fn()
const workflowsChanged = vi.fn()
const rearmWorkflows = vi.fn(async () => {})
const replaced = vi.fn(async (_list: string, _from: string, _to: string) => {})

function service(zone = 'UTC', clock: () => number = () => NOW): WatchService {
  return new WatchService({
    store,
    workflows,
    problems: async () => problems,
    removeRoutine: async (id) => {
      await store.remove(id)
      await rearm()
      changed()
    },
    removeWorkflow: (id) => workflows.remove(id),
    rearmWorkflows,
    replaced,
    workflowsChanged,
    chats: { get: async (id: string) => (metas[id] as ChatMeta | undefined) ?? null },
    engineOf: async (agent) => engines[agent] ?? 'claude',
    isolationOf: (agent) => isolation[agent] ?? 'off',
    timeZone: async () => zone,
    now: clock,
    newId: () => `w${++n}`,
    rearm,
    changed
  })
}
const call = (
  over: Partial<{ name: string; prompt: string; time: string; days: number[]; endsInDays: number; then: WatchThen[] }> = {}
) => ({
  op: 'watch' as const,
  name: 'Release',
  prompt: 'Check the release page',
  time: '09:30',
  ...over
})

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'watch-'))
  store = new RoutineStore(dir)
  workflows = new WorkflowStore(dir)
  problems = []
  workflowsChanged.mockClear()
  rearmWorkflows.mockClear()
  replaced.mockClear()
  metas = { c1: { id: 'c1' }, c2: { id: 'c2' } }
  engines = {}
  isolation = {}
  n = 0
  rearm.mockClear()
  changed.mockClear()
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('WatchService.create', () => {
  it('stores a quiet daily routine bound to the chat and agent, then rearms and broadcasts', async () => {
    const text = await service().create('c1', 'ann', call({ days: [1, 3] }))
    const [r] = await store.list()
    expect(r).toMatchObject({
      id: 'w1',
      name: 'Release',
      enabled: true,
      timeZone: 'UTC',
      trigger: { kind: 'schedule', schedule: { freq: 'daily', time: '09:30', days: [1, 3] } },
      target: { kind: 'chat', chatId: 'c1' },
      prompt: 'Check the release page',
      quiet: true,
      endsAt: NOW + 14 * DAY_MS,
      watch: { agent: 'ann', chatId: 'c1', createdAt: NOW },
      missedPolicy: 'run-once',
      limitPolicy: 'skip',
      sessionPolicy: 'continue'
    })
    expect(r!.nextRunAt).toBeGreaterThan(NOW)
    expect(r!.nextRunAt).toBeLessThanOrEqual(r!.endsAt!)
    expect(rearm).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(text).toContain('Release')
    expect(text).toContain('w1')
    expect(text).toContain('9:30 AM')
    expect(text).toContain('Dec 19')
  })

  it('every day by default, and an explicit end', async () => {
    await service().create('c1', 'ann', call({ endsInDays: 3 }))
    const [r] = await store.list()
    expect(r!.trigger).toMatchObject({ schedule: { days: [0, 1, 2, 3, 4, 5, 6] } })
    expect(r!.endsAt).toBe(NOW + 3 * DAY_MS)
  })

  it('refuses a missing, archived or read-only chat', async () => {
    metas.arch = { id: 'arch', archivedAt: 5 }
    metas.ask = { id: 'ask', asked: { from: 'bob', chatId: 'x', fromTitle: 't' } as never }
    for (const id of ['nope', 'arch', 'ask'])
      await expect(service().create(id, 'ann', call())).rejects.toThrow("This chat can't have watches")
    expect(await store.list()).toEqual([])
    expect(rearm).not.toHaveBeenCalled()
  })

  it('creates a quiet watch for Codex and refuses remote agents', async () => {
    engines.cody = 'codex'
    await expect(service().create('c1', 'cody', call())).resolves.toBeDefined()
    engines.cody = 'ag-ui'
    await expect(service().create('c1', 'cody', call())).rejects.toThrow(capRefusal('ag-ui', 'btw'))
  })

  it('refuses a sandboxed agent with the probe sentence', async () => {
    isolation.ann = 'sandbox'
    await expect(service().create('c1', 'ann', call())).rejects.toThrow(PROBE_SANDBOXED)
  })

  it('refuses a bad time', async () => {
    await expect(service().create('c1', 'ann', call({ time: '25:00' }))).rejects.toThrow()
  })

  it('refuses the 6th in a chat and the 21st in total, counting only watches that are on', async () => {
    const s = service()
    for (let i = 0; i < 5; i++) await s.create('c1', 'ann', call({ name: `W${i}` }))
    await expect(s.create('c1', 'ann', call())).rejects.toThrow('This chat already has 5 watches on')
    // Another chat is not held back by it; the total stops at 20.
    for (const id of ['c2', 'c3', 'c4']) {
      metas[id] = { id }
      for (let i = 0; i < 5; i++) await s.create(id, 'ann', call({ name: `${id}-${i}` }))
    }
    metas.c5 = { id: 'c5' }
    await expect(s.create('c5', 'ann', call())).rejects.toThrow('You already have 20 watches on')
    // Stopping one frees a place.
    await s.stop('c1', 'w1')
    await expect(s.create('c5', 'ann', call())).resolves.toContain('Release')
  })

  it('creates at the cap one at a time even when called together', async () => {
    const s = service()
    const results = await Promise.allSettled(Array.from({ length: 7 }, () => s.create('c1', 'ann', call())))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5)
    expect((await store.list()).length).toBe(5)
  })
})

describe('WatchService.list and stop', () => {
  it("lists only this chat's watches that are on", async () => {
    const s = service()
    await s.create('c1', 'ann', call({ name: 'Mine' }))
    await s.create('c2', 'ann', call({ name: 'Theirs' }))
    await s.create('c1', 'ann', call({ name: 'Stopped' }))
    await s.stop('c1', 'w3')
    const text = await s.list('c1')
    expect(text).toContain('Mine')
    expect(text).toContain('w1')
    expect(text).not.toContain('Theirs')
    expect(text).not.toContain('Stopped')
    expect(await s.list('c9')).toBe('No watches in this chat')
  })

  it('shows the last verdict of a run when there is one', async () => {
    const s = service()
    await s.create('c1', 'ann', call())
    await store.addRun({
      id: 'run1',
      routineId: 'w1',
      via: 'schedule',
      status: 'done',
      late: false,
      chatId: 'c1',
      messageId: null,
      verdict: 'changed',
      summary: 'v2 is out',
      startedAt: NOW,
      endedAt: NOW
    })
    expect(await s.list('c1')).toContain('changed')
  })

  it("refuses to stop another chat's watch", async () => {
    const s = service()
    await s.create('c1', 'ann', call())
    await expect(s.stop('c2', 'w1')).rejects.toThrow('No such watch in this chat')
    await expect(s.stop('c1', 'zzz')).rejects.toThrow('No such watch in this chat')
    expect((await store.get('w1'))!.enabled).toBe(true)
  })

  it('stop deletes it', async () => {
    const s = service()
    await s.create('c1', 'ann', call())
    rearm.mockClear()
    changed.mockClear()
    expect(await s.stop('c1', 'w1')).toContain('Release')
    expect(await store.get('w1')).toBeNull()
    expect(rearm).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('does not stop a routine that is no watch, even by id', async () => {
    await store.put({
      id: 'plain',
      name: 'Plain',
      enabled: true,
      timeZone: 'UTC',
      trigger: { kind: 'manual' },
      target: { kind: 'chat', chatId: 'c1' },
      prompt: 'x',
      nextRunAt: null,
      createdAt: 1,
      updatedAt: 1
    })
    await expect(service().stop('c1', 'plain')).rejects.toThrow('No such watch in this chat')
  })
})

describe('WatchService.edit', () => {
  it('replaces the watch: the new one is on and the old one is deleted', async () => {
    const s = service()
    await s.create('c1', 'ann', call())
    const text = await s.edit('c1', 'ann', 'w1', call({ name: 'Release v2', time: '10:00' }))
    expect(text).toContain('is updated')
    expect(await store.get('w1')).toBeNull()
    expect(replaced.mock.calls).toEqual([['routines', 'w1', 'w2']])
    const all = await store.list()
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ name: 'Release v2', enabled: true })
  })

  it('works at the per-chat cap, since the replaced watch does not count', async () => {
    const s = service()
    for (let i = 0; i < 5; i++) await s.create('c1', 'ann', call({ name: `W${i}` }))
    await expect(s.edit('c1', 'ann', 'w1', call({ name: 'Changed' }))).resolves.toContain('Changed')
    expect(await store.list()).toHaveLength(5)
  })

  it("refuses another chat's watch and keeps it", async () => {
    const s = service()
    await s.create('c1', 'ann', call())
    await expect(s.edit('c2', 'ann', 'w1', call())).rejects.toThrow('No such watch in this chat')
    expect(await store.get('w1')).not.toBeNull()
  })

  it('turns a routine watch into a workflow watch when then steps are added', async () => {
    metas.c1 = { id: 'c1', cwd: '/repo' }
    const s = service()
    await s.create('c1', 'ann', call())
    await s.edit('c1', 'ann', 'w1', call({ then: [{ kind: 'agent', agent: 'coder', prompt: 'Merge master into develop' }] }))
    expect(await store.list()).toHaveLength(0)
    expect(await workflows.list()).toHaveLength(1)
  })
})

describe('a watch with then steps', () => {
  const then: WatchThen[] = [
    { kind: 'agent', agent: 'coder', prompt: 'Merge master into develop' },
    { kind: 'notify', title: 'Deploy the mobile app' }
  ]

  it('is a workflow: schedule, check as the agent, goal condition, then each step on the Yes path', async () => {
    metas.c1 = { id: 'c1', cwd: '/repo' }
    const text = await service().create('c1', 'ann', call({ then, endsInDays: 3 }))
    expect(text).toContain('runs 2 steps')
    expect(await store.list()).toHaveLength(0)
    const [w] = await workflows.list()
    expect(w).toMatchObject({
      name: 'Release',
      enabled: true,
      trigger: { kind: 'schedule', schedule: { freq: 'daily', time: '09:30' } },
      endsAt: NOW + 3 * DAY_MS,
      limitPolicy: 'skip',
      watch: { agent: 'ann', chatId: 'c1', createdAt: NOW }
    })
    expect(w.steps.map((x) => x.kind)).toEqual(['trigger', 'agent', 'condition', 'agent', 'notify'])
    const [, check, goal, coder] = w.steps
    expect(check).toMatchObject({ agent: 'ann', cwd: '/repo' })
    expect((check as { prompt: string }).prompt).toContain('Check the release page')
    expect(goal).toMatchObject({ question: GOAL_QUESTION })
    expect(coder).toMatchObject({ agent: 'coder', prompt: 'Merge master into develop', cwd: '/repo', keep: true })
    expect(w.watch!.goalStep).toBe(goal.id)
    expect(w.edges.map((e) => [e.from, e.port, e.to])).toEqual([
      [w.steps[0].id, 'out', w.steps[1].id],
      [w.steps[1].id, 'out', w.steps[2].id],
      [w.steps[2].id, 'yes', w.steps[3].id],
      [w.steps[3].id, 'out', w.steps[4].id]
    ])
    expect(rearmWorkflows).toHaveBeenCalledTimes(1)
    expect(workflowsChanged).toHaveBeenCalledTimes(1)
  })

  it('adds a last Notify when the agent listed none', async () => {
    await service().create('c1', 'ann', call({ then: [then[0]] }))
    const [w] = await workflows.list()
    expect(w.steps.at(-1)).toMatchObject({ kind: 'notify', title: 'Watch "Release" is done', body: '{{input}}' })
  })

  it('refuses one the workflow engine could not run', async () => {
    problems = ['Agent "ghost" not found']
    await expect(service().create('c1', 'ann', call({ then }))).rejects.toThrow('This watch can\'t run: Agent "ghost" not found')
    expect(await workflows.list()).toHaveLength(0)
  })

  it('counts toward the per-chat cap with the routine watches, is listed and stop deletes it', async () => {
    const s = service()
    for (let i = 0; i < 4; i++) await s.create('c1', 'ann', call({ name: `W${i}` }))
    await s.create('c1', 'ann', call({ name: 'Flow', then }))
    await expect(s.create('c1', 'ann', call())).rejects.toThrow('already has 5')
    const [w] = await workflows.list()
    expect(await s.list('c1')).toContain(`id ${w.id}: "Flow"`)
    await s.stop('c1', w.id)
    expect(await workflows.list()).toHaveLength(0)
  })

  it('is switched off when its goal step answers Yes, and only then', async () => {
    await service().create('c1', 'ann', call({ then }))
    const [w] = await workflows.list()
    const goal = w.watch!.goalStep
    expect(await endWatchOnGoal(workflows, w.id, { stepId: goal, port: 'no' }, NOW)).toBe(false)
    expect(await endWatchOnGoal(workflows, w.id, { stepId: w.steps[1].id, port: 'yes' }, NOW)).toBe(false)
    expect((await workflows.get(w.id))!.enabled).toBe(true)
    expect(await endWatchOnGoal(workflows, w.id, { stepId: goal, port: 'yes' }, NOW)).toBe(true)
    expect(await workflows.get(w.id)).toMatchObject({ enabled: false, nextRunAt: null })
  })

  it('goes when its chat is deleted', async () => {
    await service().create('c1', 'ann', call({ then }))
    await service().create('c2', 'ann', call({ then }))
    expect(await removeWatchWorkflowsOf(workflows, (id) => workflows.remove(id), 'c1')).toBe(1)
    expect((await workflows.list()).map((x) => x.watch!.chatId)).toEqual(['c2'])
  })
})

describe('WatchService remembered threads', () => {
  const looseEnd = (over: Partial<LooseEnd> = {}): LooseEnd => ({
    subject: 'Missing journalist story',
    cared: 'Whether the follow-up investigation gets published',
    lastState: 'Editor said the draft was under legal review',
    checkPrompt: 'Search for any new publication or update on the investigation.',
    sourceItemId: 'item-1',
    ...over
  })
  const ASKED_AT = NOW - 2 * DAY_MS

  it('creates a weekly quiet remembered routine with the exact shape and weekday in the user zone', async () => {
    // NOW is 2026-12-05T08:00:00Z: Saturday (6) in UTC, Friday (5) in Pacific/Honolulu (UTC-10).
    const r = await service('Pacific/Honolulu').createRemembered('c1', 'ann', looseEnd(), ASKED_AT)
    expect(r).not.toBeNull()
    const [stored] = await store.list()
    expect(stored).toEqual(r)
    expect(r).toMatchObject({
      id: 'w1',
      name: 'Missing journalist story',
      enabled: true,
      timeZone: 'Pacific/Honolulu',
      trigger: { kind: 'schedule', schedule: { freq: 'weekly', day: 5, time: checkTime('w1') } },
      target: { kind: 'chat', chatId: 'c1' },
      prompt: 'Search for any new publication or update on the investigation.',
      quiet: true,
      missedPolicy: 'skip',
      limitPolicy: 'skip',
      endsAt: rememberedEnd(NOW, NOW),
      watch: {
        agent: 'ann',
        chatId: 'c1',
        createdAt: NOW,
        remembered: {
          subject: 'Missing journalist story',
          cared: 'Whether the follow-up investigation gets published',
          lastState: 'Editor said the draft was under legal review',
          askedAt: ASKED_AT,
          sourceItemId: 'item-1',
          seen: [],
          lastNewAt: NOW
        }
      },
      createdAt: NOW,
      updatedAt: NOW
    })
    expect('checkPrompt' in (r!.watch!.remembered as unknown as Record<string, unknown>)).toBe(false)
    expect(r!.nextRunAt).toBe(nextRun({ freq: 'weekly', day: 5, time: checkTime('w1') }, 'Pacific/Honolulu', NOW))
    expect(rearm).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('returns null at REMEMBER_PER_CHAT (3rd in one chat) and REMEMBER_TOTAL (31st overall)', async () => {
    const s = service()
    expect(await s.createRemembered('c1', 'ann', looseEnd({ subject: 'One' }), ASKED_AT)).not.toBeNull()
    expect(await s.createRemembered('c1', 'ann', looseEnd({ subject: 'Two' }), ASKED_AT)).not.toBeNull()
    rearm.mockClear()
    changed.mockClear()
    expect(await s.createRemembered('c1', 'ann', looseEnd({ subject: 'Three' }), ASKED_AT)).toBeNull()
    expect(rearm).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()

    // Fill up to REMEMBER_TOTAL (30) across chats (2 per chat across 15 chats).
    for (let c = 2; c <= REMEMBER_TOTAL / REMEMBER_PER_CHAT; c++) {
      const chatId = `c${c}`
      metas[chatId] = { id: chatId }
      for (let i = 0; i < REMEMBER_PER_CHAT; i++) {
        expect(await s.createRemembered(chatId, 'ann', looseEnd({ subject: `${chatId}-${i}` }), ASKED_AT)).not.toBeNull()
      }
    }
    expect(await s.rememberedOf()).toHaveLength(REMEMBER_TOTAL)
    metas.c16 = { id: 'c16' }
    expect(await s.createRemembered('c16', 'ann', looseEnd({ subject: '31st' }), ASKED_AT)).toBeNull()

    // Stopping one frees a place.
    await s.stop('c1', 'w1')
    expect(await s.createRemembered('c16', 'ann', looseEnd({ subject: 'Fits now' }), ASKED_AT)).not.toBeNull()
  })

  it('enforces REMEMBER_PER_CHAT under concurrent calls', async () => {
    const s = service()
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, i) => s.createRemembered('c1', 'ann', looseEnd({ subject: `S${i}` }), ASKED_AT))
    )
    expect(results.filter((r) => r !== null)).toHaveLength(REMEMBER_PER_CHAT)
    expect(await s.rememberedOf('c1')).toHaveLength(REMEMBER_PER_CHAT)
  })

  it('keeps explicit watch caps and remembered caps completely separate', async () => {
    const s = service()
    // 5 explicit watches in c1 do not block creating a remembered thread in c1.
    for (let i = 0; i < 5; i++) await s.create('c1', 'ann', call({ name: `Explicit ${i}` }))
    expect(await s.createRemembered('c1', 'ann', looseEnd({ subject: 'Rem 1' }), ASKED_AT)).not.toBeNull()
    expect(await s.createRemembered('c1', 'ann', looseEnd({ subject: 'Rem 2' }), ASKED_AT)).not.toBeNull()

    // 2 remembered threads in c2 do not block creating 5 explicit watches in c2.
    expect(await s.createRemembered('c2', 'ann', looseEnd({ subject: 'C2 Rem 1' }), ASKED_AT)).not.toBeNull()
    expect(await s.createRemembered('c2', 'ann', looseEnd({ subject: 'C2 Rem 2' }), ASKED_AT)).not.toBeNull()
    for (let i = 0; i < 5; i++) {
      await expect(s.create('c2', 'ann', call({ name: `C2 Explicit ${i}` }))).resolves.toContain(`C2 Explicit ${i}`)
    }
    await expect(s.create('c2', 'ann', call({ name: 'C2 Explicit 6th' }))).rejects.toThrow('This chat already has 5 watches on')
  })

  it('marks remembered threads in list() output without changing explicit watches, and stop() deletes them', async () => {
    const s = service()
    await s.create('c1', 'ann', call({ name: 'Release' }))
    const rem = await s.createRemembered('c1', 'ann', looseEnd({ subject: 'Journalist story' }), ASKED_AT)
    const lines = (await s.list('c1')).split('\n')
    expect(lines).toHaveLength(2)
    const explicitLine = lines.find((l) => l.includes('"Release"'))!
    const remLine = lines.find((l) => l.includes('"Journalist story"'))!
    expect(explicitLine).not.toContain('remembered')
    expect(remLine).toContain(`id ${rem!.id}: "Journalist story"`)
    expect(remLine).toContain('remembered')

    await s.stop('c1', rem!.id)
    expect(await store.get(rem!.id)).toBeNull()
  })

  it('rememberedOf() filters by chatId and subjectsOf() returns remembered subjects plus explicit watch names', async () => {
    metas.c1 = { id: 'c1', cwd: '/repo' }
    const s = service()
    await s.create('c1', 'ann', call({ name: 'Price check' }))
    await s.create('c1', 'ann', call({ name: 'Deploy flow', then: [{ kind: 'notify', title: 'Done' }] }))
    await s.createRemembered('c1', 'ann', looseEnd({ subject: 'Journalist story' }), ASKED_AT)
    await s.createRemembered('c2', 'ann', looseEnd({ subject: 'Other chat topic' }), ASKED_AT)

    expect((await s.rememberedOf()).map((r) => r.watch!.remembered!.subject)).toEqual(['Journalist story', 'Other chat topic'])
    expect((await s.rememberedOf('c1')).map((r) => r.watch!.remembered!.subject)).toEqual(['Journalist story'])
    expect(await s.subjectsOf('c1')).toEqual(expect.arrayContaining(['Price check', 'Deploy flow', 'Journalist story']))
    expect(await s.subjectsOf('c1')).toHaveLength(3)
    expect(await s.subjectsOf('c2')).toEqual(['Other chat topic'])
  })

  it('pauseRemembered switches all remembered off while leaving explicit watches on', async () => {
    const s = service()
    await s.create('c1', 'ann', call({ name: 'Explicit' }))
    const r1 = await s.createRemembered('c1', 'ann', looseEnd({ subject: 'Rem 1' }), ASKED_AT)
    const r2 = await s.createRemembered('c2', 'ann', looseEnd({ subject: 'Rem 2' }), ASKED_AT)
    rearm.mockClear()
    changed.mockClear()

    await s.pauseRemembered()

    expect(await store.get('w1')).toMatchObject({ enabled: true })
    expect(await store.get(r1!.id)).toMatchObject({ enabled: false, nextRunAt: null })
    expect(await store.get(r2!.id)).toMatchObject({ enabled: false, nextRunAt: null })
    expect(rearm).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('resumeRemembered turns back on only remembered threads with endsAt > now and recomputes nextRunAt', async () => {
    let clock = NOW
    const s = service('UTC', () => clock)
    await s.create('c1', 'ann', call({ name: 'Explicit Off' }))
    await store.update('w1', (r) => ({ ...r, enabled: false, nextRunAt: null }))
    const stillFuture = await s.createRemembered('c1', 'ann', looseEnd({ subject: 'Future' }), ASKED_AT)
    const willExpire = await s.createRemembered('c2', 'ann', looseEnd({ subject: 'Expired' }), ASKED_AT)
    // Shorten the second thread's endsAt so it expires while paused.
    await store.update(willExpire!.id, (r) => ({ ...r, endsAt: NOW + 10 * DAY_MS }))

    await s.pauseRemembered()
    rearm.mockClear()
    changed.mockClear()

    // Advance clock past willExpire's endsAt, but well before stillFuture's endsAt.
    clock = NOW + 15 * DAY_MS
    await s.resumeRemembered()

    const resumed = await store.get(stillFuture!.id)
    expect(resumed).toMatchObject({ enabled: true })
    const expectedNext = nextRun(
      resumed!.trigger.kind === 'schedule' ? resumed!.trigger.schedule : { freq: 'weekly', day: 0, time: '10:00' },
      'UTC',
      clock
    )
    expect(resumed!.nextRunAt).toBe(expectedNext)
    expect(resumed!.nextRunAt).toBeGreaterThan(clock)

    // Expired remembered thread stays off, and an already-off explicit watch stays off.
    expect(await store.get(willExpire!.id)).toMatchObject({ enabled: false, nextRunAt: null })
    expect(await store.get('w1')).toMatchObject({ enabled: false, nextRunAt: null })
    expect(rearm).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)

    // Calling resumeRemembered again when nothing changes is a no-op; exact endsAt === now also stays off.
    rearm.mockClear()
    changed.mockClear()
    await store.update(willExpire!.id, (r) => ({ ...r, endsAt: clock }))
    await s.resumeRemembered()
    expect(await store.get(willExpire!.id)).toMatchObject({ enabled: false, nextRunAt: null })
    expect(rearm).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()
  })

  it('resumeRemembered turns on only threads the switch paused: done, failed-off and hand-switched threads stay off', async () => {
    const s = service()
    const paused = await s.createRemembered('c1', 'ann', looseEnd({ subject: 'Paused by switch' }), ASKED_AT)
    const done = await s.createRemembered('c1', 'ann', looseEnd({ subject: 'Done' }), ASKED_AT)
    const failed = await s.createRemembered('c2', 'ann', looseEnd({ subject: 'Failed off' }), ASKED_AT)
    const byHand = await s.createRemembered('c2', 'ann', looseEnd({ subject: 'By hand' }), ASKED_AT)
    // WATCH: done moves endsAt ahead and switches off; 3 unclear checks and the user's toggle just switch off.
    await store.update(done!.id, (r) => ({ ...r, enabled: false, nextRunAt: null, endsAt: NOW + 180 * DAY_MS }))
    await store.update(failed!.id, (r) => ({ ...r, enabled: false, nextRunAt: null }))
    await store.update(byHand!.id, (r) => ({ ...r, enabled: false, nextRunAt: null }))

    await s.pauseRemembered()
    expect((await store.get(paused!.id))?.watch?.remembered?.pausedBySwitch).toBe(true)
    expect((await store.get(done!.id))?.watch?.remembered?.pausedBySwitch).toBeUndefined()
    await s.resumeRemembered()

    const back = await store.get(paused!.id)
    expect(back).toMatchObject({ enabled: true })
    expect(back?.watch?.remembered?.pausedBySwitch).toBeUndefined()
    for (const r of [done, failed, byHand]) expect(await store.get(r!.id)).toMatchObject({ enabled: false, nextRunAt: null })
  })

  it('createRemembered returns null for ineligible chats or agents', async () => {
    metas.arch = { id: 'arch', archivedAt: 5 }
    metas.ask = { id: 'ask', asked: { from: 'bob', chatId: 'x', fromTitle: 't' } as never }
    engines.cody = 'codex'
    isolation.boxed = 'sandbox'
    const s = service()
    for (const [chatId, agent] of [
      ['nope', 'ann'],
      ['arch', 'ann'],
      ['ask', 'ann'],
      ['c1', 'cody'],
      ['c1', 'boxed']
    ]) {
      expect(await s.createRemembered(chatId, agent, looseEnd(), ASKED_AT)).toBeNull()
    }
    expect(await store.list()).toEqual([])
  })
})
