import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { TwinEntry } from '@zumibot/shared/twin'
import type { TwinReportSettings, TwinReportText } from '@zumibot/shared/twinReport'
import { TWIN_REPORT_RECHECK_MS, TwinReporter } from '../../src/core/twin/twinReporter'
import { TwinStore } from '../../src/core/twin/twinStore'

const at = (iso: string) => Date.parse(iso)
let dir: string
let store: TwinStore
let t: number
let tz: string
let sent: TwinReportText[]
let logs: string[]
let timers: { fn: () => void; ms: number; cleared: boolean }[]

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-twin-report-'))
  store = new TwinStore(join(dir, 'twin.json'))
  t = at('2026-12-24T12:00:00Z')
  tz = 'UTC'
  sent = []
  logs = []
  timers = []
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const make = () =>
  new TwinReporter({
    store,
    timeZone: async () => tz,
    now: () => t,
    send: (r) => void sent.push(r),
    setTimer: (fn, ms) => {
      const e = { fn, ms, cleared: false }
      timers.push(e)
      return { clear: () => void (e.cleared = true) }
    },
    log: (l) => void logs.push(l)
  })

const answer = (when: string, text = 'Runner?') =>
  store.mutate((f) => {
    const e: TwinEntry = {
      id: when,
      at: at(when),
      chatId: 'c',
      agent: 'coder',
      where: 'card',
      questions: [{ text, options: [] }],
      answers: [['Vitest']],
      confidence: 0.9,
      why: '',
      outcome: 'answered'
    }
    return { ...f, entries: [...f.entries, e] }
  })
const schedule = (report: Partial<TwinReportSettings>) =>
  store.mutate((f) => ({ ...f, settings: { ...f.settings, report: { ...f.settings.report, ...report } } }))

describe('TwinReporter', () => {
  it('sends the day’s answers at 21:00 once, a restart included', async () => {
    const r = make()
    await r.start()
    expect(sent).toEqual([])
    await answer('2026-12-24T15:00:00Z')
    t = at('2026-12-24T21:00:00Z')
    await r.changed()
    expect(sent.map((x) => x.body)).toEqual(['Answered 1 question for you.\nCoder: Runner? → Vitest'])
    await r.changed()
    r.stop()
    await make().start()
    expect(sent).toHaveLength(1)
  })

  it('sends nothing when nothing was answered, and later reports only what is new', async () => {
    const r = make()
    await r.start()
    t = at('2026-12-24T21:00:01Z')
    await r.changed()
    expect(sent).toEqual([])
    await answer('2026-12-24T22:00:00Z', 'Late one?')
    t = at('2026-12-25T21:00:01Z')
    await r.changed()
    expect(sent.map((x) => x.body)).toEqual(['Answered 1 question for you.\nCoder: Late one? → Vitest'])
    t = at('2026-12-26T21:00:01Z')
    await r.changed()
    expect(sent).toHaveLength(1)
  })

  it('sends one report after the server was off for days, with everything since the last', async () => {
    const r = make()
    await r.start()
    await answer('2026-12-24T15:00:00Z', 'First?')
    await answer('2026-12-24T16:00:00Z', 'Second?')
    r.stop()
    t = at('2026-12-27T08:00:00Z')
    await make().start()
    expect(sent.map((x) => x.body)).toEqual(['Answered 2 questions for you.\nCoder: First? → Vitest\nCoder: Second? → Vitest'])
  })

  it('off sends nothing, and turning it on again leaves out what is older than one period', async () => {
    await schedule({ freq: 'off' })
    await answer('2026-12-20T15:00:00Z', 'Old?')
    const r = make()
    await r.start()
    expect(timers.filter((x) => !x.cleared)).toEqual([])
    await answer('2026-12-24T11:00:00Z', 'Today?')
    await schedule({ freq: 'daily' })
    await r.changed()
    t = at('2026-12-24T21:00:00Z')
    await r.changed()
    expect(sent.map((x) => x.body)).toEqual(['Answered 1 question for you.\nCoder: Today? → Vitest'])
  })

  it('a changed time moves the next report, without sending one now', async () => {
    const r = make()
    await r.start()
    await answer('2026-12-24T11:00:00Z')
    await schedule({ time: '11:30' })
    await r.changed()
    t = at('2026-12-24T21:00:00Z')
    await r.changed()
    expect(sent).toEqual([])
    t = at('2026-12-25T11:30:00Z')
    await r.changed()
    expect(sent).toHaveLength(1)
  })

  it('weekly and monthly go out on their day only', async () => {
    await schedule({ freq: 'weekly', weekday: 6 })
    const r = make()
    await r.start()
    await answer('2026-12-24T13:00:00Z')
    t = at('2026-12-25T21:00:00Z')
    await r.changed()
    expect(sent).toEqual([])
    t = at('2026-12-26T21:00:00Z') // a Saturday
    await r.changed()
    expect(sent.map((x) => x.title)).toEqual(["Your twin's weekly report"])
    await schedule({ freq: 'monthly', monthDay: 'last' })
    await r.changed()
    await answer('2026-12-27T13:00:00Z')
    t = at('2026-12-30T21:00:00Z')
    await r.changed()
    expect(sent).toHaveLength(1)
    t = at('2026-12-31T21:00:00Z')
    await r.changed()
    expect(sent.map((x) => x.title)).toEqual(["Your twin's weekly report", "Your twin's monthly report"])
  })

  it('counts the hour in the user’s time zone', async () => {
    tz = 'Asia/Baghdad' // UTC+3: 21:00 there is 18:00 UTC
    const r = make()
    await r.start()
    await answer('2026-12-24T13:00:00Z')
    t = at('2026-12-24T17:59:00Z')
    await r.changed()
    expect(sent).toEqual([])
    t = at('2026-12-24T18:00:00Z')
    await r.changed()
    expect(sent).toHaveLength(1)
  })

  it('wakes at the report’s time, never sleeping past an hour, and stops', async () => {
    t = at('2026-12-24T20:30:00Z')
    const r = make()
    await r.start()
    const live = () => timers.filter((x) => !x.cleared)
    expect(live().map((x) => x.ms)).toEqual([30 * 60_000 + 1000])
    t = at('2026-12-24T12:00:00Z')
    await r.changed()
    expect(live().map((x) => x.ms)).toEqual([TWIN_REPORT_RECHECK_MS])
    r.stop()
    expect(live()).toEqual([])
    await r.changed()
    expect(live()).toEqual([])
  })

  it('a failed read is logged by its code and tried again later', async () => {
    await fs.mkdir(join(dir, 'twin.json'))
    const r = make()
    await r.start()
    expect(logs).toEqual(['twin report: check failed (EISDIR)'])
    expect(timers.filter((x) => !x.cleared).map((x) => x.ms)).toEqual([TWIN_REPORT_RECHECK_MS])
  })
})
