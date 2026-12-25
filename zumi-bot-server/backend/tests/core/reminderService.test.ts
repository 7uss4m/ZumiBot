import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REMINDER_GONE, REMINDER_OPEN_MAX, REMIND_ERRORS, type Reminder, type ReminderTarget } from '@zumibot/shared/reminders'
import { ReminderService } from '../../src/core/reminders/reminderService'

const TZ = 'UTC'
const MIN = 60_000
const TICK = 60_000
const DAY = 86_400_000
const NONE: ReminderTarget = { kind: 'none' }

let now: number
let n: number
let timers: { fn: () => void; ms: number; cleared: boolean }[]
let events: string[]
let delivered: Reminder[]
let changes: number
let logs: string[]
let items: Map<string, Reminder>
let hook: ((id: string) => Promise<void>) | null
let svc: ReminderService
let throwOnDeliver: boolean
let failWrite: boolean

// An in-memory store with the ReminderStore contract (copies out, update's null writes nothing).
const store = {
  list: () => [...items.values()].map((r) => structuredClone(r)),
  get: (id: string) => (items.has(id) ? structuredClone(items.get(id)!) : null),
  put: async (r: Reminder) => {
    items.set(r.id, structuredClone(r))
  },
  update: async (id: string, fn: (r: Reminder) => Reminder | null) => {
    events.push(`update:${id}`)
    if (hook) await hook(id)
    const cur = items.get(id)
    if (!cur) return null
    const next = fn(structuredClone(cur))
    if (next === null) return null
    items.set(id, structuredClone(next))
    // Like the real store: memory changed, then the file write fails.
    if (failWrite) throw new Error('disk full')
    return structuredClone(next)
  }
}

const make = () =>
  new ReminderService({
    store,
    deliver: (r) => {
      events.push(`deliver:${r.id}`)
      delivered.push(r)
      if (throwOnDeliver) throw new Error('boom secret text')
    },
    isPrivate: async (id) => id === 'secret',
    changed: () => void changes++,
    now: () => now,
    newId: () => `r${++n}`,
    setTimer: (fn, ms) => {
      // A timer that ran is spent, like a cleared one.
      const t = {
        fn: () => {
          t.cleared = true
          fn()
        },
        ms,
        cleared: false
      }
      timers.push(t)
      return { clear: () => (t.cleared = true) }
    },
    log: (l) => logs.push(l)
  })

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
}
const live = () => timers.filter((t) => !t.cleared)
const fireAll = async () => {
  for (const t of live()) t.fn()
  await flush()
}
const seed = (o: Partial<Reminder> & { id: string }): Reminder => {
  const r: Reminder = {
    text: 'seeded',
    at: now + 10 * MIN,
    target: NONE,
    setBy: 'user',
    via: 'composer',
    createdAt: now,
    firedAt: null,
    late: false,
    snoozes: 0,
    done: null,
    updatedAt: now,
    ...o
  }
  items.set(r.id, r)
  return r
}
const addIn = (rest: string, target: ReminderTarget = NONE) => svc.add({ rest, timeZone: TZ, target, via: 'composer' })

beforeEach(() => {
  now = Date.UTC(2026, 11, 3, 12, 0, 0)
  n = 0
  timers = []
  events = []
  delivered = []
  changes = 0
  logs = []
  items = new Map()
  hook = null
  throwOnDeliver = false
  failWrite = false
  svc = make()
})
afterEach(() => svc.stop())

describe('ReminderService.get', () => {
  it('returns an open one, a done one, and null for an unknown id', () => {
    seed({ id: 'open' })
    seed({ id: 'closed', done: { at: now, how: 'done' } })
    expect(svc.get('open')).toMatchObject({ id: 'open', done: null })
    expect(svc.get('closed')).toMatchObject({ id: 'closed', done: { how: 'done' } })
    expect(svc.get('nope')).toBeNull()
  })
})

describe('ReminderService', () => {
  it('add parses, stores, re-arms and calls changed', async () => {
    await svc.recover()
    const r = await addIn('in 20m call Ali', { kind: 'card', id: 'c1' })
    expect(r).toMatchObject({
      id: 'r1',
      text: 'call Ali',
      at: now + 20 * MIN,
      target: { kind: 'card', id: 'c1' },
      setBy: 'user',
      via: 'composer',
      firedAt: null,
      late: false,
      snoozes: 0,
      done: null,
      createdAt: now,
      updatedAt: now
    })
    expect(items.get('r1')).toEqual(r)
    expect(changes).toBe(1)
    expect(live().map((t) => t.ms)).toEqual([TICK]) // 20 min out, one tick at a time
  })

  it('add marks a reminder on a private chat, and only that one', async () => {
    const secret = await addIn('in 20m look', { kind: 'chat', chatId: 'secret' })
    const open = await addIn('in 20m look', { kind: 'chat', chatId: 'open' })
    expect(items.get(secret.id)!.private).toBe(true)
    expect(items.get(open.id)).not.toHaveProperty('private')
  })

  it('add turns a parse error into an Error and stores nothing', async () => {
    await expect(addIn('call Ali')).rejects.toThrow(REMIND_ERRORS.noTime)
    expect(items.size).toBe(0)
    expect(changes).toBe(0)
  })

  it('add with when uses text verbatim: the time words never swallow the text', async () => {
    // 12:00 UTC on Thursday 2026-12-03.
    const r = await svc.add({ rest: 'tomorrow standup', when: '5pm', timeZone: TZ, target: NONE, via: 'message' })
    expect(r.text).toBe('tomorrow standup')
    expect(r.at).toBe(Date.UTC(2026, 11, 3, 17, 0))
    expect(r.via).toBe('message')
    const r2 = await svc.add({ rest: '  3pm review  ', when: 'fri', timeZone: TZ, target: NONE, via: 'message' })
    expect(r2.text).toBe('3pm review')
    expect(r2.at).toBe(Date.UTC(2026, 11, 4, 9, 0))
  })

  it('add with when reads a time phrase with extra words as the time', async () => {
    const r = await svc.add({ rest: 'x', when: '5pm tomorrow', timeZone: TZ, target: NONE, via: 'message' })
    expect(r.at).toBe(Date.UTC(2026, 11, 4, 17, 0))
    expect(r.text).toBe('x')
  })

  it('add with when and empty or long text refuses', async () => {
    await expect(svc.add({ rest: '   ', when: '5pm', timeZone: TZ, target: NONE, via: 'message' })).rejects.toThrow(REMIND_ERRORS.noText)
    await expect(svc.add({ rest: 'x'.repeat(301), when: '5pm', timeZone: TZ, target: NONE, via: 'message' })).rejects.toThrow(
      REMIND_ERRORS.tooLong
    )
    expect(items.size).toBe(0)
  })

  it('add with when that does not read refuses', async () => {
    await expect(svc.add({ rest: 'x', when: 'blah', timeZone: TZ, target: NONE, via: 'message' })).rejects.toThrow(REMIND_ERRORS.noTime)
    expect(items.size).toBe(0)
  })

  it('arms no timer before recover', async () => {
    await addIn('in 20m call Ali')
    expect(timers).toHaveLength(0)
    await svc.recover()
    expect(live().map((t) => t.ms)).toEqual([TICK])
  })

  it('fires once at its time: firedAt set before deliver', async () => {
    await svc.recover()
    await addIn('in 5m call Ali')
    events.length = 0
    now += 5 * MIN
    await fireAll()
    expect(events).toEqual(['update:r1', 'deliver:r1'])
    expect(delivered).toHaveLength(1)
    // The stored copy already has firedAt, and the delivered one is that stored copy.
    expect(items.get('r1')!.firedAt).toBe(now)
    expect(delivered[0]).toEqual(items.get('r1'))
    expect(delivered[0]!.late).toBe(false)
    expect(live()).toHaveLength(0)
    await fireAll()
    expect(delivered).toHaveLength(1)
  })

  it('calls changed once for a batch of fires', async () => {
    seed({ id: 'a', at: now - MIN })
    seed({ id: 'b', at: now - 2 * MIN })
    await svc.recover()
    expect(delivered.map((r) => r.id)).toEqual(['b', 'a'])
    expect(changes).toBe(1)
  })

  it('recover fires a missed reminder once, late', async () => {
    seed({ id: 'm', at: now - 10 * MIN })
    await svc.recover()
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toMatchObject({ id: 'm', late: true, firedAt: now })
    await fireAll()
    expect(delivered).toHaveLength(1)
  })

  it('recover does not re-notify a fired reminder', async () => {
    seed({ id: 'f', at: now - 10 * MIN, firedAt: now - 9 * MIN })
    await svc.recover()
    expect(delivered).toHaveLength(0)
    expect(events).toEqual([])
    expect(live()).toHaveLength(0)
  })

  it('a long wait ticks at most 60 s and still fires on time', async () => {
    await svc.recover()
    const r = await addIn('in 3 days check CI')
    const at = r.at
    let steps = 0
    while (now < at + 60_000 && delivered.length === 0) {
      const t = live()
      expect(t).toHaveLength(1)
      expect(t[0]!.ms).toBeLessThanOrEqual(60_000)
      now += t[0]!.ms
      t[0]!.fn()
      await new Promise((res) => setImmediate(res))
      steps++
    }
    expect(delivered).toHaveLength(1)
    expect(delivered[0]!.late).toBe(false)
    expect(now).toBe(at)
    expect(steps).toBe(3 * 24 * 60)
  })

  it('a reminder closed while its fire was queued is never delivered', async () => {
    seed({ id: 'a', at: now - MIN })
    seed({ id: 'b', at: now - MIN, createdAt: now + 1 })
    hook = async (id) => {
      // While the first update is held, the second is closed behind the service's back.
      if (id === 'a') items.get('b')!.done = { at: now, how: 'cancelled' }
    }
    await svc.recover()
    expect(delivered.map((r) => r.id)).toEqual(['a'])
  })

  it('a delivery that throws is logged by id and never breaks the timer', async () => {
    throwOnDeliver = true
    seed({ id: 'a', at: now - MIN })
    seed({ id: 'b', at: now + MIN })
    await svc.recover()
    expect(delivered).toHaveLength(1)
    expect(logs).toContain('reminder a: delivery failed')
    expect(logs.join('\n')).not.toContain('secret')
    expect(live().map((t) => t.ms)).toEqual([MIN])
  })

  it('two fire passes queued together deliver a due reminder once', async () => {
    seed({ id: 'a', at: now - MIN })
    // Both passes read the list before either update lands; only the re-check inside the update fn stops the second.
    hook = () => new Promise((r) => setImmediate(r))
    const other = make()
    await Promise.all([svc.recover(), other.recover()])
    other.stop()
    expect(delivered.map((r) => r.id)).toEqual(['a'])
  })

  it('a store write that rejects on a snooze still re-arms and notifies, and the call rejects', async () => {
    seed({ id: 'f', at: now - 10 * MIN, firedAt: now - 9 * MIN, late: true })
    await svc.recover()
    expect(live()).toHaveLength(0)
    changes = 0
    failWrite = true
    await expect(svc.snooze('f', '20m', TZ)).rejects.toThrow('disk full')
    expect(changes).toBe(1)
    expect(live().map((t) => t.ms)).toEqual([TICK])
  })

  it('snooze 20m clears firedAt and late, sets at, counts the snooze', async () => {
    seed({ id: 'f', at: now - 10 * MIN, firedAt: now - 9 * MIN, late: true })
    await svc.recover()
    changes = 0
    const r = await svc.snooze('f', '20m', TZ)
    expect(r).toMatchObject({ id: 'f', at: now + 20 * MIN, firedAt: null, late: false, snoozes: 1 })
    expect(items.get('f')).toEqual(r)
    expect(changes).toBe(1)
    expect(live().map((t) => t.ms)).toEqual([TICK])
  })

  it('snooze of an unfired reminder moves it and does not count', async () => {
    seed({ id: 'u', at: now + 5 * MIN })
    const r = await svc.snooze('u', { when: 'in 2h' }, TZ)
    expect(r).toMatchObject({ at: now + 120 * MIN, firedAt: null, late: false, snoozes: 0 })
  })

  it('snooze with a bad time throws its error and leaves the reminder', async () => {
    seed({ id: 'u', at: now + 5 * MIN })
    await expect(svc.snooze('u', { when: 'whenever' }, TZ)).rejects.toThrow(REMIND_ERRORS.noTime)
    expect(items.get('u')!.at).toBe(now + 5 * MIN)
  })

  it('edit text keeps a fired reminder fired; a new time resets it without counting a snooze', async () => {
    seed({ id: 'f', at: now - MIN, firedAt: now - 30_000, late: true, snoozes: 2 })
    const t = await svc.edit('f', { text: '  new words ', timeZone: TZ })
    expect(t).toMatchObject({ text: 'new words', firedAt: now - 30_000, late: true, snoozes: 2 })
    const w = await svc.edit('f', { when: 'in 1h', timeZone: TZ })
    expect(w).toMatchObject({ text: 'new words', at: now + 60 * MIN, firedAt: null, late: false, snoozes: 2 })
  })

  it('edit refuses an empty or over-long text and a missing or closed reminder', async () => {
    seed({ id: 'u' })
    await expect(svc.edit('u', { text: '   ', timeZone: TZ })).rejects.toThrow(REMIND_ERRORS.noText)
    await expect(svc.edit('u', { text: 'x'.repeat(301), timeZone: TZ })).rejects.toThrow(REMIND_ERRORS.tooLong)
    await expect(svc.edit('nope', { text: 'hi', timeZone: TZ })).rejects.toThrow(REMINDER_GONE)
    await svc.cancel('u')
    await expect(svc.edit('u', { text: 'hi', timeZone: TZ })).rejects.toThrow(REMINDER_GONE)
    await expect(svc.snooze('u', '1h', TZ)).rejects.toThrow(REMINDER_GONE)
  })

  it('done and cancel tombstone it; a second done throws REMINDER_GONE', async () => {
    seed({ id: 'a' })
    seed({ id: 'b' })
    await svc.recover()
    await svc.done('a')
    await svc.cancel('b')
    expect(items.get('a')!.done).toEqual({ at: now, how: 'done' })
    expect(items.get('b')!.done).toEqual({ at: now, how: 'cancelled' })
    await expect(svc.done('a')).rejects.toThrow(REMINDER_GONE)
    await expect(svc.cancel('a')).rejects.toThrow(REMINDER_GONE)
    expect(live()).toHaveLength(0)
  })

  it('cancelling the soonest re-arms at the next one', async () => {
    seed({ id: 'a', at: now + 20_000 })
    seed({ id: 'b', at: now + 45_000 })
    await svc.recover()
    expect(live().map((t) => t.ms)).toEqual([20_000])
    await svc.cancel('a')
    expect(live().map((t) => t.ms)).toEqual([45_000])
  })

  it("closeTarget closes a chat target's open reminders only", async () => {
    seed({ id: 'a', target: { kind: 'chat', chatId: 'c1' } })
    seed({ id: 'b', target: { kind: 'chat', chatId: 'c1', itemId: 'i9' } })
    seed({ id: 'c', target: { kind: 'chat', chatId: 'c2' } })
    seed({ id: 'd', target: { kind: 'card', id: 'c1' } })
    seed({ id: 'e', target: { kind: 'chat', chatId: 'c1' }, done: { at: now - 1, how: 'done' } })
    await svc.recover()
    changes = 0
    expect(await svc.closeTarget({ kind: 'chat', chatId: 'c1' })).toBe(2)
    expect(items.get('a')!.done).toEqual({ at: now, how: 'target-closed' })
    expect(items.get('b')!.done).toEqual({ at: now, how: 'target-closed' })
    expect(items.get('c')!.done).toBeNull()
    expect(items.get('d')!.done).toBeNull()
    expect(items.get('e')!.done).toEqual({ at: now - 1, how: 'done' })
    expect(changes).toBe(1)
    expect(await svc.closeTarget({ kind: 'card', id: 'c1' })).toBe(1)
    expect(await svc.closeTarget({ kind: 'none' })).toBe(0)
  })

  it('closeCardsNotIn closes only card reminders whose card is missing; chat and none untouched; changed once', async () => {
    seed({ id: 'a', target: { kind: 'card', id: 'gone' } })
    seed({ id: 'b', target: { kind: 'card', id: 'gone2' } })
    seed({ id: 'c', target: { kind: 'card', id: 'open' } })
    seed({ id: 'd', target: { kind: 'chat', chatId: 'gone' } })
    seed({ id: 'e', target: NONE })
    seed({ id: 'f', target: { kind: 'card', id: 'gone' }, done: { at: now - 1, how: 'done' } })
    await svc.recover()
    changes = 0
    expect(await svc.closeCardsNotIn(() => new Set(['open']))).toBe(2)
    expect(items.get('a')!.done).toEqual({ at: now, how: 'target-closed' })
    expect(items.get('b')!.done).toEqual({ at: now, how: 'target-closed' })
    for (const id of ['c', 'd', 'e']) expect(items.get(id)!.done).toBeNull()
    expect(items.get('f')!.done).toEqual({ at: now - 1, how: 'done' })
    expect(changes).toBe(1)
    changes = 0
    expect(await svc.closeCardsNotIn(() => new Set(['open']))).toBe(0)
    expect(changes).toBe(0)
  })

  it('closeCardsNotIn reads the open set inside the queue: a reminder added before it, on a card made after the sweep was asked for, stays open', async () => {
    await svc.recover()
    let open = new Set<string>()
    const added = addIn('in 1h call', { kind: 'card', id: 'fresh' })
    const closing = svc.closeCardsNotIn(() => open)
    // The card appears after the sweep was requested but before it runs: a snapshot taken at request time would miss it.
    open = new Set(['fresh'])
    await added
    expect(await closing).toBe(0)
    expect(items.get('r1')!.done).toBeNull()
  })

  it('closeCardsNotIn accepts an async reader', async () => {
    seed({ id: 'a', target: { kind: 'card', id: 'gone' } })
    await svc.recover()
    expect(await svc.closeCardsNotIn(async () => new Set<string>())).toBe(1)
  })

  it('the 201st open reminder is refused', async () => {
    for (let i = 0; i < REMINDER_OPEN_MAX; i++) seed({ id: `s${i}` })
    seed({ id: 'old', done: { at: now - 1, how: 'done' } }) // a tombstone does not count
    await expect(addIn('in 1h one more')).rejects.toThrow(`You can have at most ${REMINDER_OPEN_MAX} open reminders`)
    await svc.cancel('s0')
    await expect(addIn('in 1h one more')).resolves.toMatchObject({ text: 'one more' })
  })

  it('list hides tombstones older than 24 h, sorts by at', async () => {
    seed({ id: 'late', at: now + 3 * MIN })
    seed({ id: 'soon', at: now + MIN })
    seed({ id: 'fresh', at: now - 5 * MIN, done: { at: now - 23 * 60 * MIN, how: 'done' } })
    seed({ id: 'stale', at: now - 3 * DAY, done: { at: now - 25 * 60 * MIN, how: 'done' } })
    expect(svc.list().map((r) => r.id)).toEqual(['fresh', 'soon', 'late'])
  })

  it('after stop no timer fires and add throws', async () => {
    await svc.recover()
    await addIn('in 5m call Ali')
    const pending = live()
    expect(pending).toHaveLength(1)
    svc.stop()
    expect(live()).toHaveLength(0)
    now += 10 * MIN
    for (const t of pending) t.fn()
    await flush()
    expect(delivered).toHaveLength(0)
    await expect(addIn('in 5m again')).rejects.toThrow('Server is shutting down')
  })
})
