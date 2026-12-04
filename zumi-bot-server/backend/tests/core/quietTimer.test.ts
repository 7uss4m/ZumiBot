import { describe, expect, it } from 'vitest'
import { DEFAULT_QUIET_HOURS, type QuietHoursSettings } from '@zumibot/shared/notify'
import { QUIET_RECHECK_MS, QuietTimer } from '../../src/core/notify/quietTimer'

const H = 3_600_000
const at = (iso: string) => Date.parse(iso)
// 23:00 to 07:00 UTC every night.
const ON: QuietHoursSettings = { ...DEFAULT_QUIET_HOURS, enabled: true, updatedAt: at('2026-11-01T00:00:00Z') }
const NIGHT = { start: at('2026-12-03T23:00:00Z'), end: at('2026-12-04T07:00:00Z') }
const NEXT = { start: at('2026-12-04T23:00:00Z'), end: at('2026-12-05T07:00:00Z') }

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

/** One machine's clock and timers, and quiet-summary.json, which outlives a restart. */
function world(o: { now: number; settings?: QuietHoursSettings; lastSummaryAt?: number; tz?: string }) {
  let t = o.now
  let settings = o.settings ?? ON
  const disk = { lastSummaryAt: o.lastSummaryAt ?? 0 }
  const timers: { fn: () => void; at: number; cleared: boolean }[] = []
  const events: string[] = []
  const fired: { start: number; end: number }[] = []
  const logs: string[] = []
  let failStamp = false
  const make = () =>
    new QuietTimer({
      settings: async () => settings,
      timeZone: async () => o.tz ?? 'UTC',
      now: () => t,
      lastSummaryAt: async () => disk.lastSummaryAt,
      setLastSummaryAt: async (v) => {
        if (failStamp) throw Object.assign(new Error('write /data/quiet-summary.json failed'), { code: 'ENOSPC' })
        events.push(`stamp ${v}`)
        disk.lastSummaryAt = v
      },
      fire: (w) => {
        events.push(`fire ${w.end}`)
        fired.push(w)
      },
      setTimer: (fn, ms) => {
        const e = { fn, at: t + ms, cleared: false }
        timers.push(e)
        return { clear: () => void (e.cleared = true) }
      },
      log: (l) => logs.push(l)
    })
  const live = () => timers.filter((x) => !x.cleared)
  return {
    make,
    disk,
    events,
    fired,
    logs,
    live,
    setSettings: (s: QuietHoursSettings) => void (settings = s),
    failStamp: (v: boolean) => void (failStamp = v),
    now: () => t,
    // Runs each due timer at its own time, letting the async check it starts settle before the next.
    advanceTo: async (target: number) => {
      for (;;) {
        const due = live()
          .filter((x) => x.at <= target)
          .sort((a, b) => a.at - b.at)[0]
        if (!due) break
        t = Math.max(t, due.at)
        due.cleared = true
        due.fn()
        await flush()
      }
      t = target
    }
  }
}

describe('QuietTimer', () => {
  it('sends a missed summary once after a restart', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z') })
    await w.make().start()
    expect(w.fired).toEqual([NIGHT])
    expect(w.disk.lastSummaryAt).toBe(NIGHT.end)
  })

  it('stamps the window before it sends', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z') })
    await w.make().start()
    expect(w.events).toEqual([`stamp ${NIGHT.end}`, `fire ${NIGHT.end}`])
  })

  it('does not send twice across two restarts', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z') })
    const first = w.make()
    await first.start()
    first.stop()
    await w.advanceTo(at('2026-12-04T09:00:00Z'))
    const second = w.make()
    await second.start()
    second.stop()
    expect(w.fired).toEqual([NIGHT])
  })

  it('disabled: no timer', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z'), settings: { ...ON, enabled: false } })
    await w.make().start()
    expect(w.fired).toEqual([])
    expect(w.live()).toEqual([])
  })

  it('sends at the window end, once per window', async () => {
    const w = world({ now: at('2026-12-04T03:00:00Z'), lastSummaryAt: at('2026-12-03T07:00:00Z') })
    await w.make().start()
    expect(w.fired).toEqual([]) // inside the window; last night's summary went already
    await w.advanceTo(at('2026-12-04T06:59:00Z'))
    expect(w.fired).toEqual([])
    await w.advanceTo(at('2026-12-04T07:00:10Z'))
    expect(w.fired).toEqual([NIGHT])
    await w.advanceTo(at('2026-12-05T08:00:00Z'))
    expect(w.fired).toEqual([NIGHT, NEXT])
    expect(w.live()).toHaveLength(1) // one timer armed, never a pile
  })

  it('never arms a timer longer than the recheck, so a zone change or a sleep is caught', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z') })
    await w.make().start()
    const [timer] = w.live()
    expect(timer.at - w.now()).toBeLessThanOrEqual(QUIET_RECHECK_MS)
    expect(QUIET_RECHECK_MS).toBeLessThanOrEqual(H)
  })

  it('a window that ended before the schedule was saved is stamped, not summarised', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z'), settings: { ...ON, updatedAt: at('2026-12-04T07:30:00Z') } })
    await w.make().start()
    expect(w.fired).toEqual([])
    expect(w.disk.lastSummaryAt).toBe(NIGHT.end)
  })

  it('re-arms on change: turning it on arms a timer, turning it off clears it', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z'), settings: { ...ON, enabled: false }, lastSummaryAt: NIGHT.end })
    const timer = w.make()
    await timer.start()
    expect(w.live()).toHaveLength(0)
    w.setSettings({ ...ON, updatedAt: w.now() })
    await timer.changed()
    expect(w.live()).toHaveLength(1)
    w.setSettings({ ...ON, enabled: false, updatedAt: w.now() })
    await timer.changed()
    expect(w.live()).toHaveLength(0)
    expect(w.fired).toEqual([])
  })

  it('turning it on in the morning does not summarise last night', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z'), settings: { ...ON, enabled: false } })
    const timer = w.make()
    await timer.start()
    w.setSettings({ ...ON, updatedAt: w.now() })
    await timer.changed()
    expect(w.fired).toEqual([])
  })

  it('a change and a timer at the same moment send one summary', async () => {
    const w = world({ now: at('2026-12-04T06:59:59Z'), lastSummaryAt: at('2026-12-03T07:00:00Z') })
    const timer = w.make()
    await timer.start()
    await w.advanceTo(at('2026-12-04T07:00:05Z'))
    await Promise.all([timer.changed(), timer.changed()])
    expect(w.fired).toEqual([NIGHT])
  })

  it('a failed stamp sends nothing (missed rather than doubled) and logs only the code', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z') })
    w.failStamp(true)
    await w.make().start()
    expect(w.fired).toEqual([])
    expect(w.logs.join('\n')).toContain('ENOSPC')
    expect(w.logs.join('\n')).not.toContain('/data')
    expect(w.live()).toHaveLength(1) // still armed for the next window
  })

  it('stop clears the timer and a late check arms nothing', async () => {
    const w = world({ now: at('2026-12-04T03:00:00Z'), lastSummaryAt: at('2026-12-03T07:00:00Z') })
    const timer = w.make()
    await timer.start()
    timer.stop()
    expect(w.live()).toHaveLength(0)
    await timer.changed()
    expect(w.live()).toHaveLength(0)
    await w.advanceTo(at('2026-12-04T08:00:00Z'))
    expect(w.fired).toEqual([])
  })

  it('a save before start checks nothing: the zone slot may not be filled yet', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z') })
    const timer = w.make()
    await timer.changed()
    expect(w.fired).toEqual([])
    expect(w.live()).toHaveLength(0)
    await timer.start()
    expect(w.fired).toEqual([NIGHT])
  })

  it('moving the end later after the morning summary does not send a second one for the same night', async () => {
    const w = world({ now: at('2026-12-04T03:00:00Z'), lastSummaryAt: at('2026-12-03T07:00:00Z') })
    const timer = w.make()
    await timer.start()
    await w.advanceTo(at('2026-12-04T08:00:00Z'))
    expect(w.fired).toEqual([NIGHT])
    // At 08:00 the user sets the end to 09:00: tonight's window now reads 23:00 to 09:00.
    w.setSettings({ ...ON, end: '09:00', updatedAt: at('2026-12-04T08:00:00Z') })
    await timer.changed()
    await w.advanceTo(at('2026-12-04T10:00:00Z'))
    expect(w.fired).toEqual([NIGHT])
    expect(w.disk.lastSummaryAt).toBe(at('2026-12-04T09:00:00Z')) // stamped, so a restart does not send it either
    await w.advanceTo(at('2026-12-05T09:30:00Z'))
    expect(w.fired.map((x) => x.end)).toEqual([NIGHT.end, at('2026-12-05T09:00:00Z')]) // the next night still sends
  })

  it('back-to-back 24 h windows (23:00 to 23:00) send at each end', async () => {
    const DAY = { ...ON, start: '23:00', end: '23:00' }
    const w = world({ now: at('2026-12-04T22:00:00Z'), settings: DAY, lastSummaryAt: at('2026-12-03T23:00:00Z') })
    await w.make().start()
    expect(w.fired).toEqual([]) // the window ending 2026-12-03T23:00 was told already
    await w.advanceTo(at('2026-12-06T00:00:00Z'))
    expect(w.fired).toEqual([
      { start: at('2026-12-03T23:00:00Z'), end: at('2026-12-04T23:00:00Z') },
      { start: at('2026-12-04T23:00:00Z'), end: at('2026-12-05T23:00:00Z') }
    ])
  })

  it('a bad zone sends nothing', async () => {
    const w = world({ now: at('2026-12-04T08:00:00Z'), tz: 'Not/AZone' })
    await w.make().start()
    expect(w.fired).toEqual([])
  })
})
