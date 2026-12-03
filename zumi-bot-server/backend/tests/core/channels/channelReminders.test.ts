import { beforeEach, describe, expect, it } from 'vitest'
import { SLACK, TELEGRAM } from '@zumibot/shared/channelText'
import {
  REMINDER_GONE,
  REMINDER_OPEN_MAX,
  REMIND_ERRORS,
  type Reminder,
  type ReminderTarget,
  type SnoozePreset
} from '@zumibot/shared/reminders'
import { REMINDER_REPLY } from '@zumibot/shared/channelReminders'
import { ReminderService } from '../../../src/core/reminders/reminderService'
import type { Button, ButtonPress, ChannelAdapter, OutText } from '../../../src/core/channels/adapter'
import { ChannelReminders, type ChannelRemindersDeps } from '../../../src/core/channels/reminders'

const ID = '123e4567-e89b-12d3-a456-426614174000'
// Thursday 2026-12-03, 10:00 UTC.
const NOW = Date.UTC(2026, 11, 3, 10, 0)

const rem = (over: Partial<Reminder> = {}): Reminder => ({
  id: ID,
  text: 'check CI',
  at: NOW - 1000,
  target: { kind: 'none' },
  setBy: 'user',
  via: 'composer',
  createdAt: 0,
  firedAt: NOW - 1000,
  late: false,
  snoozes: 0,
  done: null,
  updatedAt: 0,
  ...over
})

interface Sent {
  conv: string
  text: OutText
  buttons?: Button[][]
}
let log: string[]
let sent: Sent[]
let stored: Map<string, Reminder>
let calls: string[]
let tz: string
let url: string | null
let snoozeTo: number | null
let throwOn: 'none' | 'gone' | 'other'
let adapter: ChannelAdapter | null
let appUrls: string[]
let cr: ChannelReminders
let addCalls: { rest: string; timeZone: string; target: ReminderTarget; via: string }[]
let addImpl: (o: { rest: string; target: ReminderTarget }) => Promise<Reminder>

const press = (over: Partial<ButtonPress> = {}): ButtonPress => ({
  pressId: 'p',
  conv: 'c',
  from: {} as never,
  direct: true,
  msg: 'm1',
  token: 't',
  ...over
})

const make = (over: Partial<ChannelRemindersDeps> = {}, dialect = TELEGRAM) =>
  new ChannelReminders({
    adapter: () => adapter,
    dialect,
    prefix: '/',
    reminders: {
      get: (id) => stored.get(id) ?? null,
      // Like the service: soonest first, ties by createdAt.
      list: () => [...stored.values()].sort((a, b) => a.at - b.at || a.createdAt - b.createdAt),
      add: async (o) => {
        addCalls.push(o)
        return addImpl(o)
      },
      snooze: async (id: string, how: SnoozePreset, z: string) => {
        calls.push(`snooze ${id} ${how} ${z}`)
        if (throwOn === 'gone') throw new Error(REMINDER_GONE)
        if (throwOn === 'other') throw new Error('disk full: check CI')
        return rem({ id, at: snoozeTo ?? (how === '20m' ? NOW + 20 * 60_000 : Date.UTC(2026, 11, 4, 9, 0)) })
      },
      done: async (id) => {
        calls.push(`done ${id}`)
        if (throwOn === 'gone') throw new Error(REMINDER_GONE)
        if (throwOn === 'other') throw new Error('disk full: check CI')
        stored.set(id, { ...stored.get(id)!, done: { at: NOW, how: 'done' } })
      },
      cancel: async (id) => {
        calls.push(`cancel ${id}`)
      }
    },
    timeZone: async () => tz,
    appUrl: (p) => (appUrls.push(p), url),
    scrub: (t) => t.replace(/SECRET/g, '[vault]'),
    now: () => NOW,
    log: (l) => log.push(l),
    ...over
  })

beforeEach(() => {
  log = []
  sent = []
  calls = []
  appUrls = []
  addCalls = []
  addImpl = async (o) => rem({ at: Date.UTC(2026, 11, 4, 9, 0), text: 'check CI', target: o.target, firedAt: null })
  stored = new Map([[ID, rem()]])
  tz = 'UTC'
  url = null
  throwOn = 'none'
  snoozeTo = null
  adapter = {
    send: async (conv: string, text: OutText, o?: { buttons?: Button[][] }) => {
      sent.push({ conv, text, buttons: o?.buttons })
      return 'm9'
    },
    ackPress: async (_p: ButtonPress, n?: string) => void log.push(`ack ${n ?? ''}`),
    clearButtons: async (_c: string, m: string) => void log.push(`clear ${m}`),
    remember: async () => void log.push('remember')
  } as unknown as ChannelAdapter
  cr = make()
})

const replies = () => sent.map((s) => s.text.plain)

describe('ChannelReminders.send', () => {
  it('one row Done, 20 min, 1 hour, Tomorrow with tokens r:<id>:done|20m|1h|tomorrow, text ⏰ …, and no remember call', async () => {
    expect(await cr.send('c', rem())).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.conv).toBe('c')
    expect(sent[0]!.text.plain).toBe('⏰ check CI')
    expect(sent[0]!.buttons).toEqual([
      [
        { label: 'Done', token: `r:${ID}:done` },
        { label: '20 min', token: `r:${ID}:20m` },
        { label: '1 hour', token: `r:${ID}:1h` },
        { label: 'Tomorrow', token: `r:${ID}:tomorrow` }
      ]
    ])
    expect(log).not.toContain('remember')
  })

  it('adds the Open link from appUrl for a chat, a card and no target, and none when appUrl returns null', async () => {
    url = 'https://z.example/x'
    const t = (target: ReminderTarget) => cr.send('c', rem({ target }))
    await t({ kind: 'chat', chatId: 'c 1', itemId: 'i' })
    await t({ kind: 'card', id: 'k1' })
    await t({ kind: 'none' })
    expect(appUrls).toEqual(['/chat/c%201', '/todos/k1', '/inbox'])
    expect(sent.every((s) => s.text.html === '⏰ check CI\n<a href="https://z.example/x">Open</a>')).toBe(true)
    sent = []
    url = null
    await t({ kind: 'none' })
    expect(sent[0]!.text.plain).toBe('⏰ check CI')
  })

  it('scrubs and escapes the text', async () => {
    await cr.send('c', rem({ text: 'use SECRET <b> & co' }))
    expect(sent[0]!.text.html).toBe('⏰ use [vault] &lt;b&gt; &amp; co')
    expect(JSON.stringify(sent)).not.toContain('SECRET')
  })

  it('with an id whose token does not fit sends the text and no buttons', async () => {
    await cr.send('c', rem({ id: 'x'.repeat(60) }))
    expect(sent).toHaveLength(1)
    expect(sent[0]!.buttons).toBeUndefined()
    expect(sent[0]!.text.plain).toBe('⏰ check CI')
  })

  it('returns false with no adapter', async () => {
    adapter = null
    expect(await cr.send('c', rem())).toBe(false)
    expect(sent).toHaveLength(0)
  })

  it('uses the Slack dialect for the link', async () => {
    url = 'https://z.example/x'
    await make({}, SLACK).send('c', rem())
    expect(sent[0]!.text.html).toBe('⏰ check CI\n<https://z.example/x|Open>')
  })
})

describe('ChannelReminders.press', () => {
  const p = (act: 'done' | 'cancel' | '20m' | '1h' | 'tomorrow', over: Partial<ButtonPress> = {}) => cr.press(press(over), { id: ID, act })

  it('Done: service.done called, the buttons cleared, reply Done', async () => {
    await p('done')
    expect(calls).toEqual([`done ${ID}`])
    expect(log[0]).toBe('ack ')
    expect(log).toContain('clear m1')
    expect(replies()).toEqual(['Done'])
  })

  it('Cancel: reply Cancelled', async () => {
    await p('cancel')
    expect(calls).toEqual([`cancel ${ID}`])
    expect(replies()).toEqual(['Cancelled'])
  })

  it("20m: snooze(id, '20m', tz) called, reply Snoozed until today at HH:MM", async () => {
    tz = 'Europe/Berlin'
    await p('20m')
    expect(calls).toEqual([`snooze ${ID} 20m Europe/Berlin`])
    expect(replies()).toEqual(['Snoozed until today at 11:20'])
    expect(log).toContain('clear m1')
  })

  it('tomorrow in Asia/Tokyo at 23:30 local: reply Snoozed until tomorrow at 09:00', async () => {
    tz = 'Asia/Tokyo'
    // 23:30 Tokyo on Dec 3 is 14:30 UTC; the service's answer is 09:00 Dec 4 Tokyo.
    const now = Date.UTC(2026, 11, 3, 14, 30)
    snoozeTo = Date.UTC(2026, 11, 4, 0, 0)
    const c = make({ now: () => now })
    await c.press(press(), { id: ID, act: 'tomorrow' })
    expect(replies()).toEqual(['Snoozed until tomorrow at 09:00'])
  })

  it('snoozing an unfired reminder moves it', async () => {
    stored.set(ID, rem({ firedAt: null, at: NOW + 3_600_000 }))
    await p('1h')
    expect(calls).toEqual([`snooze ${ID} 1h UTC`])
    expect(replies()[0]).toMatch(/^Snoozed until /)
  })

  it('a second Done answers Already done and does not call the service', async () => {
    await p('done')
    calls = []
    sent = []
    await p('done')
    expect(calls).toEqual([])
    expect(replies()).toEqual(['Already done'])
  })

  it('a cancelled reminder answers Already cancelled; a target-closed one answers Already done; an unknown id answers That reminder is gone; buttons cleared in all three', async () => {
    const check = async (r: Reminder | null, want: string) => {
      log = []
      sent = []
      stored = new Map(r ? [[ID, r]] : [])
      await p('done')
      expect(replies()).toEqual([want])
      expect(log).toContain('clear m1')
      expect(calls).toEqual([])
    }
    await check(rem({ done: { at: 1, how: 'cancelled' } }), 'Already cancelled')
    await check(rem({ done: { at: 1, how: 'target-closed' } }), 'Already done')
    await check(null, 'That reminder is gone')
  })

  it('a REMINDER_GONE thrown after get reads as Already done', async () => {
    throwOn = 'gone'
    await p('done')
    expect(replies()).toEqual(['Already done'])
    expect(log).toContain('clear m1')
  })

  it('any other failure answers That did not work., keeps the buttons and logs the id only', async () => {
    throwOn = 'other'
    await p('done')
    expect(replies()).toEqual(['That did not work.'])
    expect(log.some((l) => l.startsWith('clear'))).toBe(false)
    const lines = log.filter((l) => !l.startsWith('ack'))
    expect(lines).toEqual([`channels: reminder press failed for ${ID}`])
    expect(log.join('\n')).not.toContain('check CI')
    expect(log.join('\n')).not.toContain('disk full')
  })

  it('every act acknowledges before it acts', async () => {
    for (const act of ['done', 'cancel', '20m', '1h', 'tomorrow'] as const) {
      log = []
      calls = []
      const order: string[] = []
      adapter!.ackPress = (async () => void order.push('ack')) as never
      const c = make({
        reminders: {
          ...cr['d'].reminders,
          done: async () => void order.push('act'),
          cancel: async () => void order.push('act'),
          snooze: async () => (order.push('act'), rem({ at: NOW + 60_000 }))
        }
      })
      await c.press(press(), { id: ID, act })
      expect(order, act).toEqual(['ack', 'act'])
    }
  })

  it('a snooze that finds the reminder closed (REMINDER_GONE) answers Already done and clears the buttons', async () => {
    throwOn = 'gone'
    await p('1h')
    expect(replies()).toEqual(['Already done'])
    expect(log).toContain('clear m1')
  })

  it('a time zone that cannot be read on a snooze answers That did not work., keeps the buttons and does not snooze', async () => {
    const c = make({
      timeZone: async () => {
        throw new Error('no zone /etc/localtime')
      }
    })
    await c.press(press(), { id: ID, act: 'tomorrow' })
    expect(replies()).toEqual([REMINDER_REPLY.failed])
    expect(log.some((l) => l.startsWith('clear'))).toBe(false)
    expect(calls).toEqual([])
    expect(log.join('\n')).not.toContain('localtime')
  })

  it('a press outside the direct chat is refused and calls nothing', async () => {
    await p('done', { direct: false })
    expect(calls).toEqual([])
    expect(sent).toHaveLength(0)
    expect(log).toEqual(['ack That button is no longer active.'])
  })

  it('without a message id nothing is cleared but the reply still goes', async () => {
    await p('done', { msg: null })
    expect(log.some((l) => l.startsWith('clear'))).toBe(false)
    expect(replies()).toEqual(['Done'])
  })
})

describe('ChannelReminders.add', () => {
  it('bare remind answers the usage line with the platform prefix (/ and !)', async () => {
    await cr.add('c', '', { kind: 'none' })
    expect(replies()).toEqual(['Say when, then what: /remind tomorrow 9am check the PR'])
    sent = []
    await make({ prefix: '!' }, SLACK).add('c', '', { kind: 'none' })
    expect(replies()).toEqual(['Say when, then what: !remind tomorrow 9am check the PR'])
    expect(addCalls).toEqual([])
  })

  it('success answers Reminding you tomorrow at 09:00: check CI and calls add with via channel and the resolved zone', async () => {
    tz = 'Asia/Tokyo'
    // 09:00 Tokyo on Dec 4 is 00:00 UTC.
    addImpl = async (o) => rem({ at: Date.UTC(2026, 11, 4, 0, 0), target: o.target, firedAt: null })
    await cr.add('c', 'tomorrow 9am check CI', { kind: 'none' })
    expect(addCalls).toEqual([{ rest: 'tomorrow 9am check CI', timeZone: 'Asia/Tokyo', target: { kind: 'none' }, via: 'channel' }])
    expect(replies()).toEqual(['Reminding you tomorrow at 09:00: check CI'])
  })

  it('scrubs and escapes the text in the confirmation', async () => {
    addImpl = async () => rem({ at: Date.UTC(2026, 11, 4, 9, 0), text: 'use SECRET <b>' })
    await cr.add('c', 'x', { kind: 'none' })
    expect(sent[0]!.text.plain).toBe('Reminding you tomorrow at 09:00: use [vault] <b>')
    expect(sent[0]!.text.html).toBe('Reminding you tomorrow at 09:00: use [vault] &lt;b&gt;')
  })

  it('a store write that fails with a path in its message answers That did not work., and the path reaches no text and no log', async () => {
    const PATH = '/home/me/.local/share/zumibot/reminders.json'
    const svc = new ReminderService({
      store: {
        list: () => [],
        get: () => null,
        put: async () => {
          throw new Error(`ENOSPC: no space left on device, write '${PATH}'`)
        },
        update: async () => null
      },
      deliver: () => undefined,
      changed: () => undefined,
      now: () => NOW,
      newId: () => ID,
      setTimer: () => ({ clear: () => undefined })
    })
    const c = make({ reminders: { ...cr['d'].reminders, add: (o) => svc.add(o) } })
    await c.add('c', 'in 1h check CI', { kind: 'none' })
    expect(replies()).toEqual([REMINDER_REPLY.failed])
    expect(JSON.stringify(sent)).not.toContain('home')
    expect(log.join('\n')).not.toContain('home')
  })

  it('the service sentences still reach the user: a parse error, the open cap and the shutdown text', async () => {
    const say = async (m: string) => {
      sent = []
      addImpl = async () => {
        throw new Error(m)
      }
      await cr.add('c', 'x', { kind: 'none' })
      return replies()
    }
    for (const m of Object.values(REMIND_ERRORS)) expect(await say(m)).toEqual([m])
    const cap = `You can have at most ${REMINDER_OPEN_MAX} open reminders`
    expect(await say(cap)).toEqual([cap])
    expect(await say('Server is shutting down')).toEqual(['Server is shutting down'])
    expect(await say('boom')).toEqual([REMINDER_REPLY.failed])
  })

  it('the target is passed through unchanged', async () => {
    const t: ReminderTarget = { kind: 'chat', chatId: 'abc' }
    await cr.add('c', 'in 1h x', t)
    expect(addCalls[0]!.target).toBe(t)
  })

  it('does nothing with no adapter', async () => {
    adapter = null
    await cr.add('c', 'in 1h x', { kind: 'none' })
    expect(addCalls).toEqual([])
  })
})

describe('ChannelReminders.list', () => {
  const many = (n: number, over: (i: number) => Partial<Reminder> = () => ({})) =>
    new Map(
      Array.from({ length: n }, (_, i) => {
        const id = `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`
        return [id, rem({ id, text: `item ${i}`, at: NOW + (i + 1) * 60_000, firedAt: null, createdAt: i, ...over(i) })] as const
      })
    )

  it('none answers No open reminders.', async () => {
    stored = new Map()
    await cr.list('c')
    expect(replies()).toEqual(['No open reminders.'])
  })

  it('soonest first, a fired one reads Due since, each row has Done and Cancel with r:<id>:done and r:<id>:cancel', async () => {
    const A = '00000000-0000-0000-0000-00000000000a'
    stored = new Map([
      [ID, rem({ id: ID, text: 'later', at: NOW + 3_600_000, firedAt: null })],
      [A, rem({ id: A, text: 'fired one', at: NOW - 600_000, firedAt: NOW - 600_000 })]
    ])
    await cr.list('c')
    expect(replies()[0]).toBe('You have 2 open reminders:')
    expect(replies()[1]).toBe('Due since 09:50\nfired one')
    expect(replies()[2]).toBe('Today at 11:00\nlater')
    expect(sent[1]!.buttons).toEqual([
      [
        { label: 'Done', token: `r:${A}:done` },
        { label: 'Cancel', token: `r:${A}:cancel` }
      ]
    ])
    expect(sent[2]!.buttons![0]![0]!.token).toBe(`r:${ID}:done`)
    expect(sent).toHaveLength(3)
    expect(sent[0]!.buttons).toBeUndefined()
  })

  it('one open reminder reads You have 1 open reminder:', async () => {
    await cr.list('c')
    expect(replies()[0]).toBe('You have 1 open reminder:')
  })

  it('14 open send the head, 10 rows and 4 more in the Inbox., with the link only when appUrl gives one', async () => {
    stored = many(14)
    await cr.list('c')
    expect(replies()[0]).toBe('You have 14 open reminders, the next 10:')
    expect(sent).toHaveLength(12)
    expect(replies()[1]).toMatch(/item 0$/)
    expect(replies()[10]).toMatch(/item 9$/)
    expect(replies()[11]).toBe('4 more in the Inbox.')
    expect(appUrls).toEqual(['/inbox'])
    sent = []
    url = 'https://z.example/inbox'
    await cr.list('c')
    expect(replies()[11]).toBe('4 more in the Inbox.\nOpen: https://z.example/inbox')
  })

  it('a time zone that cannot be read sends no head line and no rows, only That did not work., and does not reject', async () => {
    stored = many(3)
    const c = make({
      timeZone: async () => {
        throw new Error('no zone')
      }
    })
    await expect(c.list('c')).resolves.toBeUndefined()
    expect(replies()).toEqual([REMINDER_REPLY.failed])
  })

  it('exactly 10 open send no tail', async () => {
    stored = many(10)
    await cr.list('c')
    expect(sent).toHaveLength(11)
  })

  it('a done reminder is not listed', async () => {
    stored = new Map([[ID, rem({ done: { at: 1, how: 'done' } })], ...many(1)])
    await cr.list('c')
    expect(replies()).toHaveLength(2)
    expect(replies()[0]).toBe('You have 1 open reminder:')
    expect(replies().join('\n')).not.toContain('check CI')
  })

  it('scrubs and escapes the row text', async () => {
    stored = new Map([[ID, rem({ text: 'SECRET <i>', firedAt: null, at: NOW + 60_000 })]])
    await cr.list('c')
    expect(sent[1]!.text.html).toContain('[vault] &lt;i&gt;')
    expect(JSON.stringify(sent)).not.toContain('SECRET')
  })

  it('a row that fails to send is logged by id and the next still goes', async () => {
    stored = many(3)
    const base = adapter!.send
    let n = 0
    adapter!.send = (async (...a: Parameters<typeof base>) => {
      n++
      if (n === 2) throw new Error('boom item 0')
      return base.apply(adapter, a)
    }) as typeof base
    await cr.list('c')
    expect(log).toEqual(['channels: reminder row not sent 00000000-0000-0000-0000-000000000000'])
    expect(replies().some((t) => t.endsWith('item 1'))).toBe(true)
    expect(replies().some((t) => t.endsWith('item 2'))).toBe(true)
    expect(replies().some((t) => t.endsWith('item 0'))).toBe(false)
  })
})
