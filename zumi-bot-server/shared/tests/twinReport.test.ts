import { describe, expect, it } from 'vitest'
import type { TwinEntry } from '../src/twin'
import { TWIN_REPORT_DEFAULTS, parseTwinReport, twinReportSchedule, twinReportText, type TwinReportSettings } from '../src/twinReport'

const entry = (o: Partial<TwinEntry> = {}): TwinEntry => ({
  id: 'e1',
  at: 50,
  chatId: 'c1',
  agent: 'code-writer',
  where: 'card',
  questions: [{ text: 'Which runner?', options: ['Vitest', 'Jest'] }],
  answers: [['Vitest']],
  confidence: 0.9,
  why: '',
  outcome: 'answered',
  ...o
})

describe('the twin report schedule', () => {
  it('is every night at 21:00 by default', () => {
    expect(twinReportSchedule(TWIN_REPORT_DEFAULTS)).toEqual({ freq: 'daily', time: '21:00', days: [0, 1, 2, 3, 4, 5, 6] })
  })

  it('follows the chosen frequency, and off has none', () => {
    const s: TwinReportSettings = { freq: 'weekly', time: '08:30', weekday: 5, monthDay: 'last' }
    expect(twinReportSchedule(s)).toEqual({ freq: 'weekly', day: 5, time: '08:30' })
    expect(twinReportSchedule({ ...s, freq: 'monthly' })).toEqual({ freq: 'monthly', day: 'last', time: '08:30' })
    expect(twinReportSchedule({ ...s, freq: 'off' })).toBeNull()
  })

  it('refuses bad settings', () => {
    expect(parseTwinReport(TWIN_REPORT_DEFAULTS)).toEqual(TWIN_REPORT_DEFAULTS)
    for (const bad of [{ freq: 'yearly' }, { time: '24:00' }, { time: '9:00' }, { weekday: 7 }, { monthDay: 29 }, { monthDay: 0 }])
      expect(parseTwinReport({ ...TWIN_REPORT_DEFAULTS, ...bad })).toBeNull()
    expect(parseTwinReport(null)).toBeNull()
  })
})

describe('twinReportText', () => {
  it('is null when the twin answered nothing in the window', () => {
    const list = [
      entry({ at: 9 }),
      entry({ at: 100 }),
      entry({ outcome: 'passed', answers: null }),
      entry({ outcome: 'guarded', answers: null })
    ]
    expect(twinReportText('daily', list, 10, 100)).toBeNull()
  })

  it('lists what it answered, by agent, counting questions and not cards', () => {
    const two = entry({
      at: 10,
      questions: [
        { text: 'Runner?', options: [] },
        { text: 'One\n PR?', options: [] }
      ],
      answers: [['Vitest', 'Jest'], ['Yes']]
    })
    expect(twinReportText('weekly', [two, entry()], 10, 100)).toEqual({
      title: "Your twin's weekly report",
      body: 'Answered 3 questions for you.\nCode Writer: Runner? → Vitest, Jest\nCode Writer: One PR? → Yes\nCode Writer: Which runner? → Vitest'
    })
    expect(twinReportText('daily', [entry()], 10, 100)?.body).toMatch(/^Answered 1 question for you\.\n/)
  })

  it('stays short, and says how many more there are', () => {
    const many = Array.from({ length: 40 }, () =>
      entry({ questions: [{ text: 'x'.repeat(500), options: [] }], answers: [['y'.repeat(500)]] })
    )
    const body = twinReportText('monthly', many, 0, 100)!.body
    expect(body.length).toBeLessThanOrEqual(600)
    const shown = body.split('\n').length - 2
    expect(shown).toBeGreaterThan(1)
    expect(body.endsWith(`\nand ${40 - shown} more`)).toBe(true)
  })
})
