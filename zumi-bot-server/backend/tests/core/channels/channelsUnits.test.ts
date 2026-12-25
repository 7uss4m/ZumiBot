import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_CHANNEL_TOGGLES } from '@zumibot/shared/notify'
import type { ShiftReportEntry } from '@zumibot/shared/inbox'
import type { ShiftLine } from '@zumibot/shared/nightShift'
import type { Reminder } from '@zumibot/shared/reminders'
import type { TodoItem } from '@zumibot/shared/todos'
import type { Button, ButtonPress, InboundMessage, OutText } from '../../../src/core/channels/adapter'
import { ChannelStateStore } from '../../../src/core/channels/channelState'
import { ChannelService, type ChannelServiceDeps } from '../../../src/core/channels/channelService'
import { Outbox } from '../../../src/core/channels/outbox'
import { parseReminderToken } from '@zumibot/shared/channelReminders'
import { Pairing } from '../../../src/core/channels/pairing'
import { ButtonTokens, BUTTON_TTL_MS } from '../../../src/core/channels/buttons'
import { CHANNEL_HIDDEN, scrubOutbound } from '../../../src/core/channels/channelScrub'
import { TelegramError, createTelegramApi, testChannelOrigin } from '../../../src/core/channels/telegramApi'
import { inboundOf } from '../../../src/core/channels/telegramAdapter'
import { PAIR_TRIES_PER_SENDER, PAIR_TTL_MS } from '@zumibot/shared/channels'

const clock = () => {
  let t = 1_000_000
  const sleeps: number[] = []
  return {
    now: () => t,
    sleep: async (ms: number) => {
      sleeps.push(ms)
      t += ms
    },
    advance: (ms: number) => (t += ms),
    sleeps
  }
}

describe('Outbox', () => {
  const retryOf = (e: unknown) => (e instanceof TelegramError ? { code: e.code, retryAfter: e.retryAfter } : null)

  it('keeps one call per gap in a conversation, and conversations apart', async () => {
    const c = clock()
    const box = new Outbox({ gapMs: 1000, now: c.now, sleep: c.sleep, retryOf })
    const order: string[] = []
    await Promise.all([
      box.send('a', async () => order.push('a1')),
      box.send('a', async () => order.push('a2')),
      box.send('b', async () => order.push('b1'))
    ])
    expect(order).toEqual(['a1', 'b1', 'a2'])
    expect(c.sleeps).toEqual([1000])
  })

  it('honours retry_after for a final message and never drops it', async () => {
    const c = clock()
    const box = new Outbox({ gapMs: 0, now: c.now, sleep: c.sleep, retryOf })
    let n = 0
    const out = await box.send('a', async () => {
      if (n++ === 0) throw new TelegramError('sendMessage', 429, 7, 'Too Many Requests')
      return 'ok'
    })
    expect(out).toBe('ok')
    expect(c.sleeps).toContain(7000)
  })

  it('rejects a final on an error that is not a rate limit or the network', async () => {
    const c = clock()
    const box = new Outbox({ gapMs: 0, now: c.now, sleep: c.sleep, retryOf })
    await expect(
      box.send('a', async () => {
        throw new TelegramError('sendMessage', 400, null, 'Bad Request')
      })
    ).rejects.toThrow('Telegram sendMessage failed (400)')
  })

  it('coalesces previews: a newer one replaces a queued one, and a failed preview resolves quietly', async () => {
    const c = clock()
    const box = new Outbox({ gapMs: 1000, now: c.now, sleep: c.sleep, retryOf })
    const ran: string[] = []
    const first = box.send('a', async () => ran.push('final'), { final: true })
    const p1 = box.send('a', async () => ran.push('d1'), { key: 'draft' })
    const p2 = box.send('a', async () => ran.push('d2'), { key: 'draft' })
    expect(await p1).toBeUndefined()
    await Promise.all([first, p2])
    expect(ran).toEqual(['final', 'd2'])
    expect(
      await box.send(
        'a',
        async () => {
          throw new TelegramError('x', 400, null, '')
        },
        { key: 'draft' }
      )
    ).toBeUndefined()
  })
})

describe('Pairing', () => {
  const bytes = (n: number) => new Uint8Array(n).fill(7)

  it('works once, for the right code only', () => {
    const c = clock()
    const p = new Pairing({ random: bytes, now: c.now })
    const { code } = p.start()
    expect(p.attempt('x', 'hello')).toBe('none') // not code-shaped: not even a try
    expect(p.attempt('x', 'ABCD-EFGH')).toBe('wrong')
    expect(p.attempt('y', code)).toBe('paired')
    expect(p.attempt('y', code)).toBe('none')
    expect(p.open()).toBeNull()
  })

  it('expires, limits each sender, and is voided by too many wrong tries', () => {
    const c = clock()
    const p = new Pairing({ random: bytes, now: c.now })
    const { code } = p.start()
    for (let i = 0; i < PAIR_TRIES_PER_SENDER; i++) expect(p.attempt('x', 'ABCD-EFGH')).toBe('wrong')
    expect(p.attempt('x', code)).toBe('limited')
    c.advance(PAIR_TTL_MS)
    expect(p.attempt('z', code)).toBe('none')

    const q = new Pairing({ random: bytes, now: c.now })
    const r = q.start()
    for (let i = 0; i < 20; i++) q.attempt(`s${i}`, 'ABCD-EFGH')
    expect(q.attempt('owner', r.code)).toBe('none')
  })
})

describe('ButtonTokens', () => {
  it('maps a token to its action once per group, in its own conversation only, until it expires', () => {
    const c = clock()
    let n = 0
    const b = new ButtonTokens({ random: () => `t${n++}`, now: c.now })
    const a = b.issue('conv', 'g', { kind: 'newChat', agent: 'a' }, true)
    const z = b.issue('conv', 'g', { kind: 'newChat', agent: 'z' }, true)
    expect(b.take('other', a)).toBeNull()
    expect(b.take('conv', a)).toEqual({ kind: 'newChat', agent: 'a' })
    expect(b.take('conv', z)).toBeNull() // burned with its group
    const f = b.issue('conv', 'files', { kind: 'openChat', chatId: 'c' }, false)
    expect(b.take('conv', f)).not.toBeNull()
    expect(b.take('conv', f)).not.toBeNull()
    c.advance(BUTTON_TTL_MS + 1)
    expect(b.take('conv', f)).toBeNull()
    expect(b.take('conv', 'forged')).toBeNull()
  })
})

describe('scrubOutbound', () => {
  it('hides every vault value and card number, however it is spaced', () => {
    const s = { values: ['hunter22', 'sk-abc', 'sk-abcdef'], cards: ['4242424242424242'] }
    expect(scrubOutbound('pw hunter22 key sk-abcdef', s)).toBe(`pw ${CHANNEL_HIDDEN} key ${CHANNEL_HIDDEN}`)
    expect(scrubOutbound('card 4242 4242-4242 4242 ok', s)).toBe(`card ${CHANNEL_HIDDEN} ok`)
    expect(scrubOutbound('order 14242424242424242 stays', s)).toBe('order 14242424242424242 stays')
  })
})

describe('Telegram API client', () => {
  const TOKEN = '42:' + 'S'.repeat(40)

  it('never puts the URL (which holds the token) into an error', async () => {
    const api = createTelegramApi({
      token: TOKEN,
      origin: 'http://127.0.0.1:1',
      fetch: async (u) => {
        throw new Error(`connect failed ${String(u)}`)
      }
    })
    const err = await api.call('getMe').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(TelegramError)
    expect(JSON.stringify({ m: (err as Error).message, d: (err as TelegramError).description, s: (err as Error).stack })).not.toContain(
      'SSSS'
    )
  })

  it('reads ok, error_code and retry_after', async () => {
    const reply = (body: unknown) => async () => new Response(JSON.stringify(body))
    expect(await createTelegramApi({ token: TOKEN, fetch: reply({ ok: true, result: 5 }) }).call('x')).toBe(5)
    const e = (await createTelegramApi({
      token: TOKEN,
      fetch: reply({ ok: false, error_code: 429, description: 'slow', parameters: { retry_after: 3 } })
    })
      .call('x')
      .catch((x: unknown) => x)) as TelegramError
    expect([e.code, e.retryAfter]).toEqual([429, 3])
  })

  it('refuses a download past its limit', async () => {
    const api = createTelegramApi({
      token: TOKEN,
      fetch: async () => new Response(new Uint8Array(100), { headers: { 'content-length': '100' } })
    })
    await expect(api.download('a/b.ogg', 10)).rejects.toThrow('(413)')
    await expect(api.download('../x', 10)).rejects.toThrow('(400)')
  })

  it('accepts only an http://127.0.0.1:<port> origin as the dev hook', () => {
    expect(testChannelOrigin('http://127.0.0.1:8123')).toBe('http://127.0.0.1:8123')
    for (const bad of [
      'https://127.0.0.1:8123',
      'http://localhost:8123',
      'http://127.0.0.1',
      'http://127.0.0.1:8123/x',
      'http://u:p@127.0.0.1:1',
      'nope',
      undefined
    ])
      expect(testChannelOrigin(bad)).toBeNull()
  })
})

describe('inboundOf', () => {
  it('reads a private message, its reply, files and voice; drops bots', () => {
    const u = {
      update_id: 9,
      message: {
        message_id: 3,
        from: { id: 7, first_name: 'A' },
        chat: { id: 7, type: 'private' },
        caption: 'see',
        reply_to_message: { message_id: 2 },
        document: { file_id: 'f', file_name: '../evil/name.txt', file_size: 4 },
        voice: { file_id: 'v' }
      }
    }
    const r = inboundOf(u) as {
      message: { direct: boolean; text: string; replyTo: string; files: { name: string }[]; voice: { ref: string } }
    }
    expect(r.message.direct).toBe(true)
    expect(r.message.text).toBe('see')
    expect(r.message.replyTo).toBe('2')
    expect(r.message.files[0].name).toBe(`.._evil_name.txt`)
    expect(r.message.voice.ref).toBe('v')
    expect(
      inboundOf({ update_id: 1, message: { message_id: 1, from: { id: 1, is_bot: true }, chat: { id: 1, type: 'private' }, text: 'x' } })
    ).toBeNull()
    const g = inboundOf({ update_id: 2, message: { message_id: 1, from: { id: 1 }, chat: { id: -5, type: 'group' }, text: 'x' } }) as {
      message: { direct: boolean }
    }
    expect(g.message.direct).toBe(false)
  })
})

// ---------- the Night Shift report on a channel ----------

describe('the Night Shift report on a channel', () => {
  let dir: string | null = null
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
    dir = null
  })

  const entry: ShiftReportEntry = {
    kind: 'shift',
    id: 's1',
    at: 1,
    title: 'Night Shift · Fri 28 Nov',
    headline: '1 ready · 1 failed · 1 blocked on questions · 1 attempts to compare · $3.40',
    summary: {
      review: 1,
      done: 0,
      blocked: 1,
      approval: 0,
      failed: 1,
      running: 0,
      attempts: 1,
      skipped: 0,
      notStarted: 0,
      paused: 0,
      waiting: 0
    },
    costUsd: 3.4,
    cards: []
  }
  const line = (todoId: string, outcome: ShiftLine['outcome'], title = `Card ${todoId}`): ShiftLine => ({
    todoId,
    title,
    agent: 'tester',
    changes: null,
    prUrl: null,
    ci: null,
    outcome
  })
  const lines = [line('r', 'review'), line('f', 'failed'), line('b', 'blocked'), line('a', 'attempts')]
  const URL_OF_REPORT = 'https://z.example/inbox/s1'

  const todo = (id: string, o: Partial<TodoItem> = {}): TodoItem =>
    ({
      id,
      text: `Card ${id}`,
      group: null,
      from: { kind: 'user' },
      addedBy: 'user',
      done: null,
      removed: null,
      last: { action: 'added', by: 'user', at: 1 },
      rev: 1,
      updatedAt: 1,
      status: 'review',
      assignee: 'tester',
      task: { agent: 'tester', chatId: 'chat-1', at: 1, review: null },
      ...o
    }) as unknown as TodoItem

  type Cards = ChannelServiceDeps['cards']

  async function setup(o: { nightShift?: boolean; cards?: Record<string, TodoItem | null>; retry?: Cards['retry'] } = {}) {
    const logs: string[] = []
    const rcalls: string[] = []
    const rgets: string[] = []
    const rems = new Map<string, Reminder>()
    dir = await mkdtemp(join(tmpdir(), 'cb-shift-chan-'))
    const state = new ChannelStateStore(dir).view('telegram')
    const sent: { conv: string; id: string; text: OutText; buttons?: Button[][] }[] = []
    const edits: { msg: string; text: string; buttons: Button[][] | null }[] = []
    const clears: string[] = []
    const acks: (string | undefined)[] = []
    let n = 0
    const adapter = {
      platform: 'telegram',
      sharedConvs: false,
      isShared: () => false,
      limits: { text: 4096, uploadBytes: 1, downloadBytes: 1 },
      botId: () => '1',
      send: async (conv: string, text: OutText, x?: { buttons?: Button[][] }) => {
        const id = String(++n)
        sent.push({ conv, id, text, ...(x?.buttons ? { buttons: x.buttons } : {}) })
        return id
      },
      edit: async (_c: string, msg: string, text: OutText, buttons: Button[][] | null) =>
        void edits.push({ msg, text: text.plain, buttons }),
      clearButtons: async (_c: string, msg: string) => void clears.push(msg),
      ackPress: async (_p: ButtonPress, notice?: string) => void acks.push(notice)
    }
    const calls: string[] = []
    const cardMap = new Map<string, TodoItem | null>(Object.entries(o.cards ?? { r: todo('r'), f: todo('f', { status: 'new' }) }))
    const settings = {
      run: true,
      paired: { userId: '7', chatId: '7', name: 'Me' } as { userId: string; chatId: string; name: string } | null,
      agents: [],
      sharedCards: false,
      notify: { ...DEFAULT_CHANNEL_TOGGLES, nightShift: o.nightShift ?? true },
      quietHours: true
    }
    let rnd = 0
    const svc = new ChannelService({
      platform: 'telegram',
      store: { platform: async () => settings },
      state,
      cards: {
        card: async (id: string) => cardMap.get(id) ?? null,
        approve: async (id: string) => void calls.push(`approve ${id}`),
        retry:
          o.retry ??
          (async (id: string) => {
            calls.push(`retry ${id}`)
          }),
        reply: async (id: string, text: string) => {
          if (text.trim() === '') throw new Error('Message is empty')
          if (id === 'nochat') throw new Error('No agent has worked on this to-do yet.')
          calls.push(`reply ${id} ${text}`)
        }
      },
      agents: async () => [],
      random: (len: number) => new Uint8Array(len).fill(++rnd % 250),
      reminders: {
        get: (id: string) => (rgets.push(id), rems.get(id) ?? null),
        list: () => [...rems.values()],
        add: async () => {
          throw new Error('not used')
        },
        snooze: async (id: string, how: string) => {
          rcalls.push(`snooze ${id} ${how}`)
          return { ...rems.get(id)!, at: 2_000_000 }
        },
        done: async (id: string) => void rcalls.push(`done ${id}`),
        cancel: async (id: string) => void rcalls.push(`cancel ${id}`)
      },
      timeZone: async () => 'UTC',
      appUrl: () => null,
      now: () => 1,
      scrub: (t: string) => t,
      changed: () => undefined,
      chatUrl: () => null,
      log: (l: string) => void logs.push(l)
    } as unknown as ChannelServiceDeps)
    ;(svc as unknown as { adapter: unknown }).adapter = adapter
    const sink = (
      svc as unknown as { sink(a: unknown): { press(p: ButtonPress): Promise<void>; message(m: InboundMessage): Promise<void> } }
    ).sink(adapter)
    const press = (msg: string, label: string): ButtonPress => {
      const m = sent.find((x) => x.id === msg)!
      const b = m.buttons!.flat().find((x) => x.label === label)!
      return { pressId: 'p', conv: '7', from: { id: '7', name: 'Me' }, direct: true, msg, token: b.token }
    }
    const reply = (text: string, replyTo: string): InboundMessage => ({
      updateId: `u${++n}`,
      conv: '7',
      from: { id: '7', name: 'Me' },
      direct: true,
      mentioned: false,
      text,
      replyTo,
      files: [],
      voice: null
    })
    return { svc, state, sent, edits, clears, acks, calls, cardMap, sink, press, reply, settings, adapter, logs, rcalls, rgets, rems }
  }
  type Harness = Awaited<ReturnType<typeof setup>>
  const send = (h: Harness, l: ShiftLine[] = lines) => h.svc.notifyTarget().shiftReport!({ entry, lines: l, url: URL_OF_REPORT })
  const labels = (m: { buttons?: Button[][] }) => (m.buttons ?? []).flat().map((b) => b.label)
  const firstLine = (m: { text: OutText }) => m.text.plain.split('\n')[0]

  it('the report sends a head and one line per actionable card with the right buttons', async () => {
    const h = await setup()
    expect(await send(h)).toBe(true)
    expect(h.sent.map(firstLine)).toEqual(['Night Shift · Fri 28 Nov', 'Card r', 'Card f', 'Card b', 'Card a'])
    expect(h.sent[0].text.plain).toContain(URL_OF_REPORT)
    expect(h.sent.slice(1).map(labels)).toEqual([['Approve', 'Retry'], ['Retry'], [], []])
    expect(h.sent[3].text.plain).toContain('Answer in the app')
    expect(h.sent[4].text.plain).toContain('Compare in the app')
    // Each line is remembered with its card, so a reply to it finds the card.
    expect(await h.state.todoOfMessage('7', h.sent[1].id)).toBe('r')
    expect(await h.state.todoOfMessage('7', h.sent[3].id)).toBe('b')
    expect(await h.state.todoOfMessage('7', h.sent[0].id)).toBeNull()
    expect(await h.state.chatOfMessage('7', h.sent[1].id)).toBeNull()
  })

  it('a quiet summary is not remembered for reply routing, a chat notice is', async () => {
    const h = await setup({})
    const base = { tag: 't', title: 'While you were away', chatId: 'chat-9', message: '1 waiting' }
    expect(await h.svc.notifyTarget().send({ ...base, kind: 'quiet' } as never)).toBe(true)
    expect(await h.svc.notifyTarget().send({ ...base, kind: 'replied' } as never)).toBe(true)
    expect(await h.state.chatOfMessage('7', h.sent[0].id)).toBeNull()
    expect(await h.state.chatOfMessage('7', h.sent[1].id)).toBe('chat-9')
  })

  it("the target's followsQuiet reads the channel's own quiet-hours switch", async () => {
    const h = await setup({})
    expect(await h.svc.notifyTarget().followsQuiet!()).toBe(true)
    h.settings.quietHours = false
    expect(await h.svc.notifyTarget().followsQuiet!()).toBe(false)
  })

  it("nothing is sent while unpaired, and the toggle is the target's own", async () => {
    const h = await setup({ nightShift: false })
    expect(await h.svc.notifyTarget().toggles()).toMatchObject({ nightShift: false })
    h.settings.paired = null
    expect(await send(h)).toBe(false)
    expect(h.sent).toEqual([])
  })

  it('a long report is cut to the first lines and says how many are left', async () => {
    const h = await setup()
    await send(
      h,
      Array.from({ length: 25 }, (_, i) => line(`m${i}`, 'failed'))
    )
    expect(h.sent).toHaveLength(1 + 15 + 1)
    expect(h.sent.at(-1)!.text.plain).toBe(`10 more cards in the report. ${URL_OF_REPORT}`)
  })

  it('a line that will not send does not stop the next ones', async () => {
    const h = await setup()
    const real = (h.svc as unknown as { adapter: { send: (...a: unknown[]) => Promise<string> } }).adapter
    const inner = real.send
    let n = 0
    real.send = async (...a: unknown[]) => {
      if (++n === 2) throw new Error('boom')
      return inner(...a)
    }
    await send(h)
    expect(h.sent.map(firstLine)).toEqual(['Night Shift · Fri 28 Nov', 'Card f', 'Card b', 'Card a'])
  })

  it('Approve marks the card done and edits the line', async () => {
    const h = await setup()
    await send(h)
    await h.sink.press(h.press(h.sent[1].id, 'Approve'))
    expect(h.calls).toEqual(['approve r'])
    expect(h.acks).toEqual([undefined])
    expect(h.edits).toHaveLength(1)
    expect(h.edits[0]).toMatchObject({ msg: h.sent[1].id, buttons: null })
    expect(h.edits[0].text).toContain('Card r')
    expect(h.edits[0].text.endsWith('✓ Approved')).toBe(true)
  })

  it('Retry restarts it, once per message', async () => {
    const h = await setup()
    await send(h)
    const retry = h.press(h.sent[2].id, 'Retry')
    await h.sink.press(retry)
    expect(h.calls).toEqual(['retry f'])
    expect(h.edits[0].text.endsWith('↻ Retrying')).toBe(true)
    await h.sink.press(retry)
    expect(h.calls).toEqual(['retry f'])
    expect(h.acks.at(-1)).toBe('This button expired. Open the report in the app.')
  })

  it('a press on a removed card answers Card removed and nothing throws', async () => {
    // A tombstone, and a card the board no longer holds at all.
    for (const gone of [todo('r', { removed: { at: 5, by: 'user' } } as Partial<TodoItem>), null]) {
      const h = await setup({ cards: { r: gone } })
      await send(h)
      await expect(h.sink.press(h.press(h.sent[1].id, 'Approve'))).resolves.toBeUndefined()
      expect(h.acks).toEqual(['Card removed'])
      expect(h.calls).toEqual([])
      expect(h.edits).toEqual([])
      expect(h.clears).toEqual([h.sent[1].id])
    }
  })

  it('a press on a done card answers Already done', async () => {
    const h = await setup({ cards: { r: todo('r', { status: 'done', done: { at: 5, by: 'user' } } as Partial<TodoItem>) } })
    await send(h)
    await h.sink.press(h.press(h.sent[1].id, 'Retry'))
    expect(h.acks).toEqual(['Already done'])
    expect(h.calls).toEqual([])
  })

  it('a card that moved since the report answers that it changed', async () => {
    const h = await setup({ cards: { r: todo('r', { status: 'progress' }) } })
    await send(h)
    await h.sink.press(h.press(h.sent[1].id, 'Approve'))
    expect(h.acks).toEqual(['The card changed since the report'])
    expect(h.calls).toEqual([])
  })

  it('a refused Retry tells why in a message and leaves the line as it was', async () => {
    const h = await setup({
      cards: { f: todo('f', { status: 'new' }) },
      retry: async () => {
        throw new Error('Still running')
      }
    })
    await send(h, [line('f', 'failed')])
    await h.sink.press(h.press(h.sent[1].id, 'Retry'))
    expect(h.edits).toEqual([])
    expect(h.sent.at(-1)!.text.plain).toBe('Still running')
  })

  it('an expired token answers the expiry sentence for a shift line, and the old one for anything else', async () => {
    const h = await setup()
    await send(h)
    const stale = { ...h.press(h.sent[1].id, 'Approve'), token: 'forged' }
    await h.sink.press(stale)
    expect(h.acks).toEqual(['This button expired. Open the report in the app.'])
    await h.sink.press({ ...stale, msg: '999' })
    expect(h.acks.at(-1)).toBe('That button is no longer active.')
  })

  it("a reply to a shift line goes to that card's agent and answers Sent to @agent", async () => {
    const h = await setup()
    await send(h)
    await h.sink.message(h.reply('please also add tests', h.sent[1].id))
    expect(h.calls).toEqual(['reply r please also add tests'])
    expect(h.sent.at(-1)!.text.plain).toBe('Sent to @Tester')
  })

  it('a refused reply answers its sentence', async () => {
    const h = await setup({ cards: { nochat: todo('nochat') } })
    await send(h, [line('nochat', 'review')])
    await h.sink.message(h.reply('hello', h.sent[1].id))
    expect(h.sent.at(-1)!.text.plain).toBe('No agent has worked on this to-do yet.')
    await h.sink.message(h.reply('  ', h.sent[1].id))
    expect(h.sent.at(-1)!.text.plain).toBe('Message is empty')
  })

  describe('a fired reminder on a channel', () => {
    const rem = (id = '11111111-1111-4111-8111-111111111111', o: Partial<Reminder> = {}): Reminder => ({
      id,
      text: 'check CI',
      at: 1,
      target: { kind: 'none' },
      setBy: 'user',
      via: 'composer',
      createdAt: 1,
      firedAt: 1,
      late: false,
      snoozes: 0,
      done: null,
      updatedAt: 1,
      ...o
    })
    const rpress = (token: string, from = '7'): ButtonPress => ({
      pressId: 'p',
      conv: '7',
      from: { id: from, name: 'Me' },
      direct: true,
      msg: '50',
      token
    })

    it('notifyTarget().reminder sends nothing while unpaired, and returns false', async () => {
      const h = await setup()
      h.settings.paired = null
      expect(await h.svc.notifyTarget().reminder!(rem())).toBe(false)
      expect(h.sent).toEqual([])
    })

    it('notifyTarget().reminder sends the message with four buttons to the paired chat', async () => {
      const h = await setup()
      expect(await h.svc.notifyTarget().reminder!(rem())).toBe(true)
      expect(h.sent).toHaveLength(1)
      expect(h.sent[0].conv).toBe('7')
      expect(h.sent[0].text.plain).toBe('⏰ check CI')
      expect(labels(h.sent[0])).toEqual(['Done', '20 min', '1 hour', 'Tomorrow'])
    })

    it('an r: press works on a fresh ChannelService with no tokens issued', async () => {
      const h = await setup()
      const r = rem()
      h.rems.set(r.id, r)
      await h.sink.press(rpress(`r:${r.id}:done`))
      expect(h.rcalls).toEqual([`done ${r.id}`])
      expect(h.sent.at(-1)!.text.plain).toBe('Done')
    })

    it("a stranger's r: press changes nothing and answers with an empty acknowledgement", async () => {
      const h = await setup()
      const r = rem()
      h.rems.set(r.id, r)
      await h.sink.press(rpress(`r:${r.id}:done`, '99'))
      expect(h.rcalls).toEqual([])
      expect(h.sent).toEqual([])
      expect(h.acks).toEqual([undefined])
    })

    it('a fired reminder goes out through the send queue: held behind an earlier send until it is released', async () => {
      const h = await setup()
      const real = (h.svc as unknown as { adapter: { send: (...a: unknown[]) => Promise<string> } }).adapter
      const inner = real.send
      let release!: () => void
      const gate = new Promise<void>((r) => (release = r))
      let n = 0
      real.send = async (...a: unknown[]) => {
        if (++n === 1) await gate
        return inner(...a)
      }
      const report = send(h)
      const fired = h.svc.notifyTarget().reminder!(rem())
      for (let i = 0; i < 20; i++) await Promise.resolve()
      // Only the held first send has started; the reminder has not been handed to the adapter.
      expect(n).toBe(1)
      expect(h.sent).toEqual([])
      release()
      await Promise.all([report, fired])
      expect(h.sent.map(firstLine)).toEqual(['Night Shift · Fri 28 Nov', 'Card r', 'Card f', 'Card b', 'Card a', '⏰ check CI'])
    })

    it("a stranger's r: press on an open reminder never reads or changes it (the ours gate comes first)", async () => {
      const h = await setup()
      const r = rem()
      h.rems.set(r.id, r)
      for (const act of ['done', 'cancel', '20m', 'tomorrow']) await h.sink.press(rpress(`r:${r.id}:${act}`, '99'))
      // Another chat of the paired user is not ours either: only the paired direct chat counts.
      await h.sink.press({ ...rpress(`r:${r.id}:done`), conv: '8' })
      expect(h.rgets).toEqual([])
      expect(h.rcalls).toEqual([])
      expect(h.rems.get(r.id)!.done).toBeNull()
    })

    it('an r: press is read before the in-memory table: it never reaches ButtonTokens', async () => {
      const h = await setup()
      const r = rem()
      h.rems.set(r.id, r)
      const buttons = (h.svc as unknown as { buttons: { take: (...a: unknown[]) => unknown } }).buttons
      let taken = 0
      const take = buttons.take.bind(buttons)
      buttons.take = (...a) => (taken++, take(...a))
      await h.sink.press(rpress(`r:${r.id}:20m`))
      expect(taken).toBe(0)
      expect(h.rcalls).toEqual([`snooze ${r.id} 20m`])
    })

    it('a ButtonTokens token is never an r: token, and an r: token is not a ButtonTokens one', async () => {
      const h = await setup()
      const buttons = (h.svc as unknown as { buttons: ButtonTokens }).buttons
      for (let i = 0; i < 50; i++) {
        const t = buttons.issue('7', `g${i}`, { kind: 'openChat', chatId: 'c' }, false)
        expect(parseReminderToken(t)).toBeNull()
        expect(t).not.toContain(':')
      }
      // An r: string was never issued, so the table cannot answer it.
      expect(buttons.take('7', 'r:11111111-1111-4111-8111-111111111111:done')).toBeNull()
    })

    it('a press whose reply cannot be sent resolves and logs only the id', async () => {
      const h = await setup()
      const r = rem()
      h.rems.set(r.id, r)
      h.adapter.send = async () => {
        throw new Error('secret text check CI')
      }
      await expect(h.sink.press(rpress(`r:${r.id}:done`))).resolves.toBeUndefined()
      expect(h.rcalls).toEqual([`done ${r.id}`])
      expect(h.logs).toEqual([`channels: reminder press failed for ${r.id}`])
    })

    it('an acknowledgement that throws (a stale callback) does not crash the press', async () => {
      const h = await setup()
      const r = rem()
      h.rems.set(r.id, r)
      h.adapter.ackPress = async () => {
        throw new Error('query is too old')
      }
      await expect(h.sink.press(rpress(`r:${r.id}:done`))).resolves.toBeUndefined()
      expect(h.logs).toEqual([`channels: reminder press failed for ${r.id}`])
    })
  })

  it('msgs entries of length 3 still read, and a shift line carries its card as a fourth', async () => {
    dir = await mkdtemp(join(tmpdir(), 'cb-shift-state-'))
    await writeFile(
      join(dir, 'channel-state.json'),
      JSON.stringify({
        v: 1,
        telegram: {
          msgs: [
            ['7', '10', 'chat-a'],
            ['7', '11', 'chat-b', 'todo-1'],
            ['7', '12'],
            ['7', '13', 'c', 5]
          ]
        }
      })
    )
    const view = new ChannelStateStore(dir).view('telegram')
    expect((await view.get()).msgs).toEqual([
      ['7', '10', 'chat-a'],
      ['7', '11', 'chat-b', 'todo-1']
    ])
    expect(await view.chatOfMessage('7', '10')).toBe('chat-a')
    expect(await view.chatOfMessage('7', '11')).toBeNull() // a shift line names a card, not a chat
    expect(await view.todoOfMessage('7', '11')).toBe('todo-1')
    expect(await view.todoOfMessage('7', '10')).toBeNull()
  })
})

describe('ChannelService and a website visitor chat', () => {
  // Telegram and Slack speak as the owner: a visitor's chat is read-only there, not listed and not linkable.
  const meta = { id: 'v1', agentName: 'alpha', title: 'Visitor', updatedAt: 1, embed: { embedId: 'e', visitorId: 'v' } }
  const make = () =>
    new ChannelService({
      platform: 'telegram',
      store: { platform: async () => ({ run: true, paired: { userId: '7', chatId: '7', name: 'Me' }, agents: ['alpha'] }) },
      chats: { get: async () => meta, list: async () => [meta, { ...meta, id: 'p1', embed: undefined }] },
      agents: async () => [{ name: 'alpha', error: null }]
    } as unknown as ChannelServiceDeps)

  it('refuses to continue it in the channel', async () => {
    await expect(make().link('v1')).rejects.toThrow('That chat is read-only.')
  })

  it('does not list it among the chats to pick', async () => {
    const svc = make() as unknown as { eligibleChats(s: unknown): Promise<{ id: string }[]> }
    const s = { run: true, paired: { userId: '7', chatId: '7', name: 'Me' }, agents: ['alpha'] }
    expect((await svc.eligibleChats(s)).map((c) => c.id)).toEqual(['p1'])
  })
})

it('private channel choices omit private titles and retain ordinary titles', async () => {
  const metas = [
    { id: 'p', agentName: 'alpha', title: 'private-channel-secret', private: true },
    { id: 'o', agentName: 'alpha', title: 'ordinary-channel-title' }
  ]
  const svc = new ChannelService({
    platform: 'telegram',
    chats: { get: async (id: string) => metas.find((m) => m.id === id), list: async () => metas },
    agents: async () => [{ name: 'alpha', error: null }]
  } as unknown as ChannelServiceDeps) as unknown as { eligibleChats(s: unknown): Promise<unknown[]> }
  const listed = await svc.eligibleChats({ agents: ['alpha'] })
  expect(JSON.stringify(listed)).not.toContain('private-channel-secret')
  expect(JSON.stringify(listed)).toContain('ordinary-channel-title')
})
