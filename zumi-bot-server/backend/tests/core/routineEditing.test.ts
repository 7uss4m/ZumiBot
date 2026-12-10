import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { RoutineInput } from '@zumibot/shared/routines'
import { RoutineStore } from '../../src/core/routines/routineStore'
import { routineEditing } from '../../src/core/routines/routineEditing'
import { HistoryStore } from '../../src/core/history/historyStore'
import type { RoutineDef } from '@zumibot/shared/definitionHistory'

let dir: string
let store: RoutineStore
let rearmed: number
let told: number
beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-routine-editing-'))
  store = new RoutineStore(dir)
  rearmed = 0
  told = 0
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const editing = () =>
  routineEditing({
    store,
    scheduler: {
      rearm: async () => {
        rearmed++
      }
    },
    changed: () => {
      told++
    },
    newSecret: () => 'a-secret-long-enough-1234'
  })
const input = (o: Partial<RoutineInput> = {}): RoutineInput => ({
  id: null,
  name: 'Daily',
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'schedule', schedule: { freq: 'daily', time: '09:00', days: [0, 1, 2, 3, 4, 5, 6] } },
  target: { kind: 'new-chat', agent: 'alpha', cwd: '/work' },
  prompt: 'Go',
  limitPolicy: 'wait',
  missedPolicy: 'run-once',
  sessionPolicy: 'continue',
  command: null,
  quiet: false,
  endsAt: null,
  ...o
})

describe('routineEditing', () => {
  it('puts a new schedule routine with its next run, rearms and broadcasts once', async () => {
    const r = await editing().save(input())
    expect(r.nextRunAt).toBeGreaterThan(Date.now() - 1)
    expect(await store.get(r.id)).toEqual(r)
    expect(rearmed).toBe(1)
    expect(told).toBe(1)
  })

  it('refuses a webhook routine with no test call by default', async () => {
    await expect(editing().save(input({ trigger: { kind: 'webhook', sample: null } }))).rejects.toThrow(
      'Webhook needs a test call before saving'
    )
    expect(await store.list()).toEqual([])
  })

  it('saves a webhook routine with sample null and makes its hook when asked to', async () => {
    const r = await editing().save(input({ trigger: { kind: 'webhook', sample: null } }), { webhookWithoutSample: true })
    expect(r.trigger).toEqual({ kind: 'webhook', sample: null })
    const hook = await store.hook(r.id)
    expect(hook).toMatchObject({ id: r.id, latest: null, draftAt: null })
    expect(hook?.secret).toBe('a-secret-long-enough-1234')
  })

  it('removes the routine, rearms and broadcasts', async () => {
    const r = await editing().save(input())
    await editing().remove(r.id)
    expect(await store.get(r.id)).toBeNull()
    expect(rearmed).toBe(2)
    expect(told).toBe(2)
  })
})

describe('routineEditing watches', () => {
  it('keeps the stored watch when the input (which never has one) saves an existing routine', async () => {
    const r = await editing().save(input({ target: { kind: 'chat', chatId: 'c1' } }))
    const watch = { agent: 'alpha', chatId: 'c1', createdAt: 5 }
    await store.update(r.id, (old) => ({ ...old, watch }))
    const saved = await editing().save(input({ id: r.id, target: { kind: 'chat', chatId: 'c1' }, prompt: 'Look again' }))
    expect(saved.watch).toEqual(watch)
    expect((await store.get(r.id))?.watch).toEqual(watch)
  })

  it('stores quiet only for a chat target', async () => {
    const chat = await editing().save(input({ quiet: true, target: { kind: 'chat', chatId: 'c1' } }))
    expect(chat.quiet).toBe(true)
    const fresh = await editing().save(input({ quiet: true }))
    expect(fresh).not.toHaveProperty('quiet')
  })

  it('clears quiet and the end when a save drops them', async () => {
    const end = Date.now() + 3_600_000
    const r = await editing().save(input({ quiet: true, endsAt: end, target: { kind: 'chat', chatId: 'c1' } }))
    expect(r.endsAt).toBe(end)
    const again = await editing().save(input({ id: r.id, target: { kind: 'chat', chatId: 'c1' } }))
    expect(again).not.toHaveProperty('quiet')
    expect(again).not.toHaveProperty('endsAt')
  })

  it('refuses a new end that has passed, and clamps the next run to a later one', async () => {
    await expect(editing().save(input({ endsAt: Date.now() - 1000 }))).rejects.toThrow('The end date has passed')
    expect(await store.list()).toEqual([])
    const end = Date.now() + 60_000
    const r = await editing().save(input({ endsAt: end }))
    expect(r.nextRunAt).toBeLessThanOrEqual(end)
    const once = await editing().save(
      input({ trigger: { kind: 'schedule', schedule: { freq: 'yearly', month: 1, day: 1, time: '09:00' } }, endsAt: end })
    )
    expect(once.nextRunAt).toBe(end)
  })

  it('lets an ended, switched-off watch be renamed, but not changed to another past end or switched on', async () => {
    const past = Date.now() - 1000
    const chat = { kind: 'chat', chatId: 'c1' } as const
    const r = await editing().save(input({ target: chat, enabled: false }))
    await store.update(r.id, (old) => ({ ...old, endsAt: past, nextRunAt: null }))
    const renamed = await editing().save(input({ id: r.id, target: chat, enabled: false, endsAt: past, name: 'Renamed' }))
    expect(renamed).toMatchObject({ name: 'Renamed', endsAt: past })
    await expect(editing().save(input({ id: r.id, target: chat, enabled: false, endsAt: past - 5 }))).rejects.toThrow(
      'The end date has passed'
    )
    await expect(editing().save(input({ id: r.id, target: chat, enabled: true, endsAt: past }))).rejects.toThrow('The end date has passed')
    expect(await store.get(r.id)).toMatchObject({ name: 'Renamed', enabled: false, endsAt: past })
  })
})

describe('routineEditing watch target', () => {
  const watch = { agent: 'alpha', chatId: 'c1', createdAt: 5 }
  const withChats = (rooms: string[]) =>
    routineEditing({
      store,
      scheduler: { rearm: async () => {} },
      changed: () => {},
      newSecret: () => 'a-secret-long-enough-1234',
      chats: {
        get: async (id) =>
          id === 'gone'
            ? null
            : ({ id, agentName: 'alpha', ...(rooms.includes(id) ? { group: { members: ['alpha', 'beta'] } } : {}) } as never)
      }
    })

  it('refuses a quiet routine in a room when no agent is named for it', async () => {
    await expect(withChats(['room']).save(input({ quiet: true, target: { kind: 'chat', chatId: 'room' } }))).rejects.toThrow(
      'A quiet routine in a room needs an agent'
    )
    // A single chat, a chat that is gone, and a visible routine in a room all save.
    await withChats(['room']).save(input({ quiet: true, target: { kind: 'chat', chatId: 'single' } }))
    await withChats(['room']).save(input({ quiet: true, target: { kind: 'chat', chatId: 'gone' } }))
    await withChats(['room']).save(input({ quiet: false, target: { kind: 'chat', chatId: 'room' } }))
  })

  it("refuses a website visitor's chat as the target, quiet or not, and saves nothing", async () => {
    const e = routineEditing({
      store,
      scheduler: { rearm: async () => {} },
      changed: () => {},
      newSecret: () => 'a-secret-long-enough-1234',
      chats: {
        get: async (id) => ({ id, agentName: 'alpha', ...(id === 'site' ? { embed: { embedId: 'e1', visitorId: 'v' } } : {}) }) as never
      }
    })
    const before = (await store.list()).length
    for (const quiet of [false, true])
      await expect(e.save(input({ quiet, target: { kind: 'chat', chatId: 'site' } }))).rejects.toThrow(
        "A website visitor's chat can't be a routine's target"
      )
    expect(await store.list()).toHaveLength(before)
    await e.save(input({ target: { kind: 'chat', chatId: 'plain' } }))
  })

  it('lets a watch made for a room stay quiet there', async () => {
    const e = withChats(['c1'])
    const r = await e.save(input({ target: { kind: 'chat', chatId: 'c1' } }))
    await store.update(r.id, (old) => ({ ...old, watch }))
    const saved = await e.save(input({ id: r.id, quiet: true, target: { kind: 'chat', chatId: 'c1' } }))
    expect(saved).toMatchObject({ quiet: true, watch })
  })

  it('drops the watch when the routine is retargeted, so it no longer probes the old chat as the old agent', async () => {
    const e = editing()
    const r = await e.save(input({ quiet: true, target: { kind: 'chat', chatId: 'c1' } }))
    await store.update(r.id, (old) => ({ ...old, watch }))
    expect((await e.save(input({ id: r.id, quiet: true, name: 'again', target: { kind: 'chat', chatId: 'c1' } }))).watch).toEqual(watch)
    const moved = await e.save(input({ id: r.id, quiet: true, target: { kind: 'chat', chatId: 'c2' } }))
    expect(moved).not.toHaveProperty('watch')
    expect(await store.get(r.id)).not.toHaveProperty('watch')
    await store.update(r.id, (old) => ({ ...old, watch }))
    const fresh = await e.save(input({ id: r.id, target: { kind: 'new-chat', agent: 'alpha', cwd: '/w' } }))
    expect(fresh).not.toHaveProperty('watch')
  })
})

describe('routineEditing keeps history', () => {
  it('records each save that changed the routine and drops the history with it', async () => {
    let n = 0
    const h = new HistoryStore<RoutineDef>(join(dir, 'history', 'routines'), { newId: () => `v${++n}`, now: () => 5, label: 'routines' })
    const e = routineEditing({
      store,
      scheduler: { rearm: async () => {} },
      changed: () => {},
      newSecret: () => 'a-secret-long-enough-1234',
      history: h
    })
    const r = await e.save(input())
    await e.save(input({ id: r.id, prompt: 'Go faster' }), { source: 'zumi-bot' })
    await e.save(input({ id: r.id, prompt: 'Go faster', enabled: false }))
    expect((await h.list(r.id)).map((v) => [v.source, v.def.prompt])).toEqual([
      ['zumi-bot', 'Go faster'],
      ['editor', 'Go']
    ])
    await e.remove(r.id)
    expect(await h.list(r.id)).toEqual([])
  })
})
