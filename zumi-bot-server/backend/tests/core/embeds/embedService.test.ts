import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_COLOR_HEX, DEFAULT_ACCENT, embedTones } from '@zumibot/shared/embedLook'
import { EMBED_COPY, EMBED_DEFAULTS, type Embed, type VisitorItem } from '@zumibot/shared/embeds'
import type { ChatItem, ChatPush } from '@zumibot/shared/types'
import { EmbedGate, TEXT_COPY } from '../../../src/core/embeds/embedLimits'
import { EmbedService, type EmbedServiceDeps, type VisitorEvent } from '../../../src/core/embeds/embedService'
import { EmbedStore } from '../../../src/core/embeds/embedStore'
import { HAND_BACK_FRAMING, HAND_BACK_HEADER, HumanMode } from '../../../src/core/embeds/humanMode'
import { ChatStore } from '../../../src/core/store/chatStore'

const ORIGIN = 'https://example.com'
const V1 = 'abcdEFGHijklMNOPqrstuv'
const V2 = 'wxyzEFGHijklMNOPqrstuv'
const KEY = 'pk_aaaaaaaaaaaaaaaaaaaaaa'
const DAY = 86_400_000
const T0 = Date.UTC(2026, 11, 10, 12)

const baseInput = {
  name: 'Shop',
  agent: 'helper',
  folder: '/srv/docs',
  origins: [ORIGIN],
  enabled: true,
  dailyCapUsd: 5,
  visitorDailyCapUsd: 0.5,
  visitorDailyMessages: 30
}

interface Turn {
  chatId: string
  text: string
  messageId: string
  /** What the agent read before the text (a hand-back note), as ChatService.send was given it. */
  handBack?: string
  finish(text?: string): Promise<void>
  fail(): void
  /** Ends the turn as a Stop does: no answer, the chat idle again. */
  stop(): Promise<void>
}

let dir: string
let chatStore: ChatStore
let embeds: EmbedStore
let embed: Embed
let clock: number
let n: number
let turns: Turn[]
let stopped: string[]
let listeners: Set<(p: ChatPush) => void>
let spentBy: (ids: ReadonlySet<string>, from: number) => number
let noted: string[]
let asked: string[]
let services: EmbedService[]
let sendFails: boolean
let noticed: string[]
let started: string[]
let capHits: string[]

const emit = (p: ChatPush): void => listeners.forEach((l) => l(p))
// The fake turn and the store write files: give them time to settle, as a real turn has.
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 40))
/** Waits for a turn to start: one fixed flush is too short on a loaded CI runner. */
const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10))
}
/** Turn i, once it has started: a fixed flush can end before a slow runner starts it. */
const turn = async (i: number): Promise<Turn> => {
  await until(() => turns.length > i)
  return turns[i]!
}

// Like ChatService.addUserItems: stored in order with no turn, an id already there skipped, pushed.
const addUserItems: EmbedServiceDeps['chats']['addUserItems'] = async (chatId, add) => {
  const have = await chatStore.loadItems(chatId)
  const all = [...have, ...add.filter((i) => !have.some((h) => h.id === i.id))]
  await chatStore.saveItems(chatId, all)
  emit({ chatId, kind: 'items', items: all, clearStreaming: false })
}

const make = (extra: Partial<EmbedServiceDeps> = {}): EmbedService => {
  const s = new EmbedService({
    store: embeds,
    chatStore,
    chats: {
      // Like ChatService.send: stores the message, runs until the turn ends, stores the answer.
      send: async (chatId, text, messageId, handBack) => {
        if (sendFails) throw new Error('Chat is already running')
        const user: ChatItem = { type: 'user', id: messageId, text, ts: clock, ...(handBack ? { handBack } : {}) }
        await chatStore.saveItems(chatId, [...(await chatStore.loadItems(chatId)), user])
        await chatStore.update(chatId, { inFlight: true })
        emit({ chatId, kind: 'meta', meta: (await chatStore.get(chatId))! })
        emit({ chatId, kind: 'items', items: await chatStore.loadItems(chatId), clearStreaming: false })
        await new Promise<void>((resolve, reject) => {
          turns.push({
            chatId,
            text,
            messageId,
            handBack,
            fail: () => reject(new Error('boom')),
            stop: async () => {
              await chatStore.update(chatId, { inFlight: false })
              emit({ chatId, kind: 'meta', meta: (await chatStore.get(chatId))! })
              resolve()
            },
            finish: async (answer = 'The answer.') => {
              await chatStore.saveItems(chatId, [
                ...(await chatStore.loadItems(chatId)),
                { type: 'assistant', id: `a-${messageId}`, text: answer, ts: clock }
              ])
              emit({ chatId, kind: 'items', items: await chatStore.loadItems(chatId), clearStreaming: true })
              await chatStore.update(chatId, { inFlight: false })
              emit({ chatId, kind: 'meta', meta: (await chatStore.get(chatId))! })
              resolve()
            }
          })
        })
      },
      addUserItems,
      stopForCap: (id) => stopped.push(id)
    },
    usage: { spentSince: (ids, from) => spentBy(ids, from), noteChat: (id) => noted.push(id) },
    onPush: (fn) => {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    scrub: (t) => t.replaceAll('hunter2', '[hidden]'),
    timeZone: () => 'UTC',
    now: () => clock,
    newId: () => `id${++n}`,
    humanAsked: (_e, chat) => asked.push(chat.id),
    humanMessage: (_e, chat) => noticed.push(chat.id),
    chatStarted: (e, chat) => started.push(`${e.id}:${chat.id}`),
    capHit: (e, scope) => capHits.push(`${e.id}:${scope}`),
    log: () => undefined,
    ...extra
  })
  services.push(s)
  return s
}

const post = (s: EmbedService, o: Partial<Parameters<EmbedService['post']>[0]> = {}) =>
  s.post({ key: KEY, visitorId: V1, text: 'hello', clientId: `c${++n}xxxxxxxx`, ip: '1.2.3.4', origin: ORIGIN, ...o })

const listen = (s: EmbedService, visitorId = V1): { events: VisitorEvent[]; off: () => void } => {
  const events: VisitorEvent[] = []
  const off = s.subscribe(KEY, visitorId, ORIGIN, (e) => events.push(e))
  if (!off) throw new Error('no subscription')
  return { events, off }
}
const items = (events: VisitorEvent[]): VisitorItem[] => events.flatMap((e) => (e.type === 'item' ? [e.item] : []))

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'embed-service-'))
  clock = T0
  n = 0
  turns = []
  stopped = []
  listeners = new Set()
  spentBy = () => 0
  noted = []
  asked = []
  noticed = []
  started = []
  capHits = []
  services = []
  sendFails = false
  chatStore = new ChatStore(join(dir, 'chats'), () => clock)
  let ids = 0
  let keys = 0
  embeds = new EmbedStore({
    file: join(dir, 'embeds.json'),
    now: () => clock,
    newId: () => `e${++ids}`,
    randomKey: () => (keys++ === 0 ? KEY : `pk_${String(keys).padStart(22, 'b')}`)
  })
  await embeds.load()
  embed = await embeds.create(baseInput)
})
afterEach(async () => {
  services.forEach((s) => s.close())
  await flush() // a fake turn still writing its files
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

describe('EmbedService.post', () => {
  it('stores the message and starts the turn: 202 with the id the client chose', async () => {
    const s = make()
    const r = await post(s, { clientId: 'client-msg-0001', text: 'where is pricing?' })
    expect(r).toEqual({ status: 202, messageId: 'client-msg-0001' })
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    expect(turns[0]).toMatchObject({ text: 'where is pricing?', messageId: 'client-msg-0001' })
    const chat = (await chatStore.list())[0]!
    expect(chat.embed).toEqual({ embedId: 'e1', visitorId: V1 })
    expect((await turn(0)).chatId).toBe(chat.id)
    expect(noted).toContain(chat.id)
    expect((await chatStore.loadItems(chat.id))[0]).toMatchObject({ type: 'user', id: 'client-msg-0001', text: 'where is pricing?' })
  })

  it('makes its own message id when the client sends none that is safe', async () => {
    const r = await post(make(), { clientId: '<script>' })
    expect(r).toMatchObject({ status: 202 })
    expect((r as { messageId: string }).messageId).toMatch(/^id\d+$/)
  })

  it('a resend of the same clientId is one message', async () => {
    const s = make()
    const a = await post(s, { clientId: 'client-msg-0001' })
    const b = await post(s, { clientId: 'client-msg-0001' })
    await until(() => turns.length > 0)
    await flush()
    expect(b).toEqual(a)
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
  })

  it('runs the turn inside the gate: a full gate answers busy and sends nothing', async () => {
    const s = make({ gate: new EmbedGate(1, 0) })
    expect(await post(s, { visitorId: V1 })).toMatchObject({ status: 202 })
    const r = await post(s, { visitorId: V2 })
    expect(r).toEqual({ status: 429, copy: EMBED_COPY.busy })
    await until(() => turns.length > 0)
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    // The refused visitor was not counted, and no chat was left behind for it.
    expect((await chatStore.list()).map((c) => c.embed?.visitorId)).toEqual([V1])
  })

  it('frees the gate slot when the turn ends, fails, or is refused', async () => {
    const s = make({ gate: new EmbedGate(1, 0) })
    await post(s)
    await until(() => turns.length > 0)
    await (await turn(0)).finish()
    await flush()
    expect(await post(s, { visitorId: V2 })).toMatchObject({ status: 202 })
    await until(() => turns.length > 1)
    await turn(1).then((t) => t.fail()) // the send rejects
    await flush()
    expect(await post(s)).toMatchObject({ status: 202 })
    await until(() => turns.length > 2)
    await (await turn(2)).finish()
    await flush()
    sendFails = true
    expect(await post(s, { visitorId: V2 })).toMatchObject({ status: 202 }) // refused by the chat service itself
    await flush()
    sendFails = false
    expect(await post(s)).toMatchObject({ status: 202 })
  })

  it('refuses a fourth queued message', async () => {
    const s = make()
    for (const t of ['one', 'two', 'three', 'four']) expect(await post(s, { text: t })).toMatchObject({ status: 202 })
    expect(await post(s, { text: 'five' })).toEqual({ status: 429, copy: EMBED_COPY.busy })
    await flush()
    // Only the first runs; the rest wait their turn, in order.
    await until(() => turns.length >= 1)
    expect(turns.map((t) => t.text)).toEqual(['one'])
    await (await turn(0)).finish()
    await flush()
    await until(() => turns.length >= 2)
    expect(turns.map((t) => t.text)).toEqual(['one', 'two'])
    await (await turn(1)).finish()
    await flush()
    await (await turn(2)).finish()
    await flush()
    await (await turn(3)).finish()
    await flush()
    await until(() => turns.length >= 4)
    expect(turns.map((t) => t.text)).toEqual(['one', 'two', 'three', 'four'])
    // A slot freed up.
    expect(await post(s, { text: 'six' })).toMatchObject({ status: 202 })
  })

  it("a message refused as busy is not remembered: the widget's resend with the same id is taken once there is room", async () => {
    const s = make()
    for (const t of ['one', 'two', 'three', 'four']) await post(s, { text: t })
    const refused = await post(s, { text: 'five', clientId: 'client-msg-0005' })
    expect(refused).toEqual({ status: 429, copy: EMBED_COPY.busy })
    await flush()
    await (await turn(0)).finish()
    await flush()
    // Not answered 202 from memory with nothing behind it: it is a new message and joins the queue.
    expect(await post(s, { text: 'five', clientId: 'client-msg-0005' })).toEqual({ status: 202, messageId: 'client-msg-0005' })
    for (let i = 1; i < 5; i++) {
      await (await turn(i)).finish()
      await flush()
    }
    await until(() => turns.length >= 5)
    expect(turns.map((t) => t.text)).toEqual(['one', 'two', 'three', 'four', 'five'])
  })

  it('a queued message does not use the gate while it waits', async () => {
    const s = make({ gate: new EmbedGate(1, 0) })
    await post(s, { visitorId: V1, text: 'one' })
    await post(s, { visitorId: V1, text: 'two' }) // queued behind its own chat's turn, not in the gate
    await flush()
    await (await turn(0)).finish()
    await flush()
    await until(() => turns.length >= 2)
    expect(turns.map((t) => t.text)).toEqual(['one', 'two'])
  })

  it('a queued message the full gate cannot take gets the busy copy', async () => {
    // Full only when the queued message asks for its turn.
    class FlakyGate extends EmbedGate {
      calls = 0
      override run<T>(fn: () => Promise<T>): Promise<T> | 'busy' {
        return ++this.calls === 2 ? 'busy' : super.run(fn)
      }
    }
    const s = make({ gate: new FlakyGate() })
    const { events } = listen(s)
    await post(s, { text: 'one' })
    await post(s, { text: 'two' })
    await flush()
    await (await turn(0)).finish()
    await flush()
    expect(items(events).some((i) => i.role === 'agent' && i.text === EMBED_COPY.busy)).toBe(true)
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
  })

  it("a message still waiting is in the history as the visitor's own line, once, until it is stored", async () => {
    const s = make()
    await post(s, { text: 'one', clientId: 'client-msg-0001' })
    await post(s, { text: 'two', clientId: 'client-msg-0002' })
    await post(s, { text: 'three', clientId: 'client-msg-0003' })
    await flush()
    const ids = async () => (await s.history(KEY, V1, ORIGIN))?.map((i) => `${i.id}:${i.text}`)
    // 'one' is stored (its turn runs), the other two wait in memory.
    expect(await ids()).toEqual(['client-msg-0001:one', 'client-msg-0002:two', 'client-msg-0003:three'])
    await (await turn(0)).finish('First answer.')
    await flush()
    // 'two' has started: stored now, not shown twice; 'three' still waits, after the stored lines.
    expect(await ids()).toEqual(['client-msg-0001:one', 'a-client-msg-0001:First answer.', 'client-msg-0002:two', 'client-msg-0003:three'])
  })

  it('a first message still waiting for a gate slot is in the history', async () => {
    const s = make({ gate: new EmbedGate(1, 5) })
    await post(s, { visitorId: V1, text: 'running' })
    await flush()
    await post(s, { visitorId: V2, text: 'waits for a slot', clientId: 'client-msg-0009' })
    await flush()
    expect(await s.history(KEY, V2, ORIGIN)).toEqual([{ id: 'client-msg-0009', role: 'visitor', text: 'waits for a slot', at: T0 }])
  })

  it('a message lost before it was stored can be sent again with the same clientId', async () => {
    // Dropped because the gate was full when its turn came.
    class FlakyGate extends EmbedGate {
      calls = 0
      override run<T>(fn: () => Promise<T>): Promise<T> | 'busy' {
        return ++this.calls === 2 ? 'busy' : super.run(fn)
      }
    }
    const s = make({ gate: new FlakyGate() })
    await post(s, { text: 'one' })
    await post(s, { text: 'two', clientId: 'client-msg-0002' })
    await flush()
    await (await turn(0)).finish()
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    expect(await s.history(KEY, V1, ORIGIN).then((h) => h?.some((i) => i.text === 'two'))).toBe(false)
    expect(await post(s, { text: 'two', clientId: 'client-msg-0002' })).toEqual({ status: 202, messageId: 'client-msg-0002' })
    await flush()
    await until(() => turns.length >= 2)
    expect(turns.map((t) => t.text)).toEqual(['one', 'two']) // sent again, not swallowed as a duplicate
  })

  it('a message dropped at its turn by a cap, or lost to a failed send, is takeable again', async () => {
    const s = make()
    await post(s, { text: 'one' })
    await post(s, { text: 'two', clientId: 'client-msg-0002' })
    await flush()
    await s.onSpend((await turn(0)).chatId, 0.6) // the visitor's cap
    await (await turn(0)).finish()
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    clock += DAY // tomorrow
    expect(await post(s, { text: 'two', clientId: 'client-msg-0002' })).toMatchObject({ status: 202 })
    await flush()
    await until(() => turns.length >= 2)
    expect(turns.map((t) => t.text)).toEqual(['one', 'two'])
    sendFails = true
    await post(s, { text: 'three', clientId: 'client-msg-0003' })
    await (await turn(1)).finish()
    await flush()
    sendFails = false
    expect(await post(s, { text: 'three', clientId: 'client-msg-0003' })).toMatchObject({ status: 202 })
    await flush()
    await until(() => turns.length >= 3)
    expect(turns.map((t) => t.text)).toEqual(['one', 'two', 'three'])
  })

  it('a queue that throws while handing on still ends the lane: the visitor is not busy for good', async () => {
    class FlakyGate extends EmbedGate {
      calls = 0
      override run<T>(fn: () => Promise<T>): Promise<T> | 'busy' {
        return ++this.calls === 2 ? 'busy' : super.run(fn)
      }
    }
    let boom = false
    const logs: string[] = []
    const s = make({
      gate: new FlakyGate(),
      newId: () => {
        if (boom) throw new Error('newId broke')
        return `id${++n}`
      },
      log: (l) => logs.push(l)
    })
    await post(s, { text: 'one' })
    await post(s, { text: 'two' })
    await post(s, { text: 'three' })
    await flush()
    boom = true // the busy line for 'two' throws
    await (await turn(0)).finish()
    await flush()
    boom = false
    expect(logs.some((l) => l.includes('embed queue failed'))).toBe(true)
    // The lane is gone, 'three' with it; the visitor can write again.
    expect(await post(s, { text: 'four' })).toMatchObject({ status: 202 })
    // Until the turn starts, not a fixed pause a loaded macOS runner overruns.
    await vi.waitFor(() => expect(turns.map((t) => t.text)).toEqual(['one', 'four']), { timeout: 5000 })
  })

  it('answers 404 for a wrong origin, a disabled embed, an unknown or rotated key', async () => {
    const s = make()
    expect(await post(s, { origin: 'https://evil.example' })).toMatchObject({ status: 404 })
    expect(await post(s, { key: 'pk_bbbbbbbbbbbbbbbbbbbbbb' })).toMatchObject({ status: 404 })
    await embeds.update(embed.id, { ...baseInput, enabled: false })
    expect(await post(s)).toMatchObject({ status: 404 })
    await embeds.update(embed.id, { ...baseInput, enabled: true })
    expect(await post(s)).toMatchObject({ status: 202 })
    expect(await s.history(KEY, V1, 'https://evil.example')).toBeNull()
    expect(s.subscribe(KEY, V1, 'https://evil.example', () => undefined)).toBeNull()
    expect(await s.askHuman(KEY, V1, 'https://evil.example')).toBe(false)
  })

  it('refuses a bad visitor id and text that is not 1..2000 characters', async () => {
    const s = make()
    expect(await post(s, { visitorId: 'short' })).toMatchObject({ status: 400 })
    expect(await post(s, { text: '' })).toMatchObject({ status: 400 })
    expect(await post(s, { text: '   \n' })).toEqual({ status: 400, copy: TEXT_COPY })
    expect(await post(s, { text: 'x'.repeat(EMBED_DEFAULTS.textMax + 1) })).toMatchObject({ status: 400 })
    expect(await post(s, { text: 42 as unknown as string })).toMatchObject({ status: 400 })
    expect(await chatStore.list()).toEqual([])
  })

  it('applies the visitor message cap and counts only accepted messages', async () => {
    await embeds.update(embed.id, { ...baseInput, visitorDailyMessages: 2 })
    const s = make()
    expect(await post(s, { text: 'a' })).toMatchObject({ status: 202 })
    await flush()
    await (await turn(0)).finish()
    await flush()
    expect(await post(s, { text: 'b' })).toMatchObject({ status: 202 })
    await flush()
    await (await turn(1)).finish()
    await flush()
    expect(await post(s, { text: 'c' })).toMatchObject({ status: 429, copy: EMBED_COPY.cap })
    expect(await post(s, { text: 'c', visitorId: V2 })).toMatchObject({ status: 202 })
  })

  it('a turn that starts after its embed is off sends nothing', async () => {
    const s = make({ gate: new EmbedGate(1, 5) })
    await post(s, { visitorId: V1 })
    await flush()
    await post(s, { visitorId: V2 }) // waits in the gate
    await embeds.update(embed.id, { ...baseInput, enabled: false })
    await (await turn(0)).finish()
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
  })
})

describe('EmbedService.subscribe', () => {
  it('typing at turn start, one item with the final text at the end, idle after', async () => {
    const s = make()
    const { events } = listen(s)
    await flush()
    await post(s, { clientId: 'client-msg-0001', text: 'question' })
    await flush()
    expect(events.map((e) => e.type)).toEqual(['typing', 'item'])
    expect(items(events)).toEqual([{ id: 'client-msg-0001', role: 'visitor', text: 'question', at: T0 }])
    await (await turn(0)).finish('It costs nothing.')
    await flush()
    expect(events.map((e) => e.type)).toEqual(['typing', 'item', 'item', 'idle'])
    expect(items(events).at(-1)).toMatchObject({ role: 'agent', text: 'It costs nothing.' })
  })

  it('never sends a vault value in an item', async () => {
    const s = make()
    const { events } = listen(s)
    await post(s)
    await flush()
    await (await turn(0)).finish('The password is hunter2.')
    await flush()
    expect(JSON.stringify(events)).not.toContain('hunter2')
    expect(items(events).at(-1)?.text).toBe('The password is [hidden].')
  })

  it('hides narration and tool rows while the turn runs', async () => {
    const s = make()
    const { events } = listen(s)
    await post(s)
    await flush()
    const chatId = (await turn(0)).chatId
    const base = await chatStore.loadItems(chatId)
    const mid: ChatItem[] = [
      ...base,
      { type: 'assistant', id: 'n1', text: 'Let me search...', ts: clock },
      {
        type: 'tool',
        id: 't1',
        name: 'Read',
        input: { file_path: '/srv/docs/a.md' },
        result: 'file text',
        isError: false,
        blocked: false,
        ts: clock
      } as ChatItem,
      { type: 'assistant', id: 'n2', text: 'Half an answer', ts: clock }
    ]
    await chatStore.saveItems(chatId, mid)
    emit({ chatId, kind: 'items', items: mid, clearStreaming: false })
    await flush()
    expect(items(events).map((i) => i.role)).toEqual(['visitor'])
    await (await turn(0)).finish('Done.')
    await flush()
    // The narration before the last tool call never shows; the text after it is the answer.
    expect(items(events).map((i) => i.text)).toEqual(['hello', 'Half an answer', 'Done.'])
  })

  it('a visitor sees only their own chat', async () => {
    const s = make()
    const mine = listen(s, V1)
    const other = listen(s, V2)
    await post(s, { visitorId: V1 })
    await flush()
    await (await turn(0)).finish('For you.')
    await flush()
    expect(items(mine.events).map((i) => i.text)).toEqual(['hello', 'For you.'])
    expect(other.events).toEqual([])
  })

  it('a stream opened mid-turn starts with typing and sends only what is new; a late one sends nothing old', async () => {
    const s = make()
    await post(s, { text: 'first' })
    await flush()
    const mid = listen(s)
    await flush()
    expect(mid.events.map((e) => e.type)).toEqual(['typing'])
    await (await turn(0)).finish('Answer one.')
    await flush()
    expect(items(mid.events).map((i) => i.text)).toEqual(['Answer one.'])
    const late = listen(s)
    await flush()
    expect(late.events).toEqual([])
  })

  it("shows support replies in place, and an error item as the agent's line", async () => {
    const s = make()
    const { events } = listen(s)
    await post(s)
    await flush()
    const chatId = (await turn(0)).chatId
    const list = [
      ...(await chatStore.loadItems(chatId)),
      { type: 'user', id: 'sup1', text: 'A person here.', ts: clock, by: 'support' } as ChatItem,
      { type: 'error', id: 'err1', text: 'ENOENT /home/owner/secret', ts: clock } as ChatItem
    ]
    await chatStore.saveItems(chatId, list)
    emit({ chatId, kind: 'items', items: list, clearStreaming: false })
    await flush()
    expect(items(events).map((i) => [i.role, i.text])).toEqual([
      ['visitor', 'hello'],
      ['support', 'A person here.']
    ])
    await (await turn(0)).finish('Back to you.')
    await flush()
    const texts = items(events).map((i) => i.text)
    expect(texts).toContain(EMBED_COPY.error)
    expect(JSON.stringify(events)).not.toContain('/home/owner')
  })

  it('a failed send tells the visitor, once, with the error copy', async () => {
    const s = make()
    const { events } = listen(s)
    await post(s)
    await flush()
    await turn(0).then((t) => t.fail())
    await flush()
    expect(items(events).filter((i) => i.text === EMBED_COPY.error)).toHaveLength(1)
    expect(events.at(-1)).toEqual({ type: 'idle' })
  })

  it('ends every stream of the embed with closed when it is turned off', async () => {
    const s = make()
    const a = listen(s)
    const b = listen(s, V2)
    await flush()
    await embeds.update(embed.id, { ...baseInput, enabled: false })
    expect(a.events).toEqual([{ type: 'closed' }])
    expect(b.events).toEqual([{ type: 'closed' }])
    // Closed streams are gone: nothing more reaches them.
    await embeds.update(embed.id, { ...baseInput, enabled: true })
    await embeds.update(embed.id, { ...baseInput, enabled: false })
    expect(a.events).toHaveLength(1)
  })

  it('ends a stream with closed when the key is rotated or its origin removed, and leaves other embeds alone', async () => {
    const other = await embeds.create({ ...baseInput, name: 'Other' })
    const s = make()
    const rotated = listen(s)
    const moved = s.subscribe(embeds.get(other.id)!.publicKey, V1, ORIGIN, () => undefined)
    const events: VisitorEvent[] = []
    const kept = s.subscribe(embeds.get(other.id)!.publicKey, V2, ORIGIN, (e) => events.push(e))
    await flush()
    await embeds.rotateKey(embed.id)
    expect(rotated.events).toEqual([{ type: 'closed' }])
    expect(events).toEqual([])
    await embeds.update(other.id, { ...baseInput, name: 'Other', origins: ['https://elsewhere.example'] })
    expect(events).toEqual([{ type: 'closed' }])
    moved?.()
    kept?.()
  })

  it('stops listening once the last stream is gone', async () => {
    const s = make()
    expect(listeners.size).toBe(0)
    const a = listen(s)
    const b = listen(s, V2)
    expect(listeners.size).toBe(1)
    a.off()
    expect(listeners.size).toBe(1)
    b.off()
    expect(listeners.size).toBe(0)
  })
})

describe('EmbedService.history', () => {
  it('is empty for a visitor with no chat, never creating one', async () => {
    expect(await make().history(KEY, V1, ORIGIN)).toEqual([])
    expect(await chatStore.list()).toEqual([])
  })

  it('returns the visitor-visible items, scrubbed, hiding the running turn, newest 50', async () => {
    const s = make()
    await post(s, { text: 'first', clientId: 'client-msg-0001' })
    await flush()
    // Running: the visitor's line only.
    expect((await s.history(KEY, V1, ORIGIN))?.map((i) => i.role)).toEqual(['visitor'])
    await (await turn(0)).finish('Has hunter2 in it.')
    await flush()
    expect((await s.history(KEY, V1, ORIGIN))?.map((i) => i.text)).toEqual(['first', 'Has [hidden] in it.'])
    const chat = (await chatStore.list())[0]!
    const many: ChatItem[] = Array.from({ length: 80 }, (_, i) => ({ type: 'user', id: `u${i}`, text: `m${i}`, ts: i }))
    await chatStore.saveItems(chat.id, many)
    const page = (await s.history(KEY, V1, ORIGIN))!
    expect(page).toHaveLength(EMBED_DEFAULTS.historyPage)
    expect(page.at(-1)?.text).toBe('m79')
  })

  it("never returns another visitor's chat", async () => {
    const s = make()
    await post(s, { visitorId: V1 })
    await flush()
    await (await turn(0)).finish('Secret answer.')
    await flush()
    expect(await s.history(KEY, V2, ORIGIN)).toEqual([])
  })

  it('is 404 (null) for a bad visitor id', async () => {
    expect(await make().history(KEY, 'nope', ORIGIN)).toBeNull()
  })
})

describe('EmbedService.onSpend and the caps', () => {
  it('crossing dailyCapUsd stops every running turn of the embed and trips it until tomorrow', async () => {
    await embeds.update(embed.id, { ...baseInput, dailyCapUsd: 1, visitorDailyCapUsd: 10 })
    const s = make()
    await post(s, { visitorId: V1 })
    await post(s, { visitorId: V2 })
    const [a, b] = [(await turn(0)).chatId, (await turn(1)).chatId]
    await s.onSpend(a!, 0.6)
    expect(stopped).toEqual([])
    await s.onSpend(b!, 0.4)
    expect(stopped.sort()).toEqual([a, b].sort())
    await (await turn(0)).finish('x')
    await (await turn(1)).finish('y')
    await flush()
    expect(await post(s)).toMatchObject({ status: 429, copy: EMBED_COPY.cap })
    clock += DAY
    expect(await post(s)).toMatchObject({ status: 202 })
  })

  it("a visitor's own cap stops that visitor's turn only, and refuses their next message", async () => {
    const s = make()
    await post(s, { visitorId: V1 })
    await post(s, { visitorId: V2 })
    const [a, b] = [(await turn(0)).chatId, (await turn(1)).chatId]
    await s.onSpend(a!, 0.3)
    await s.onSpend(a!, 0.3)
    expect(stopped).toEqual([a])
    await s.onSpend(b!, 0.1)
    expect(stopped).toEqual([a])
    await (await turn(0)).finish('x')
    await flush()
    expect(await post(s, { visitorId: V1 })).toMatchObject({ status: 429, copy: EMBED_COPY.cap })
    expect(await post(s, { visitorId: V2 })).toMatchObject({ status: 202 })
  })

  it('a queued message of a capped visitor is dropped with the cap copy, not run', async () => {
    const s = make()
    const { events } = listen(s)
    await post(s, { text: 'one' })
    await post(s, { text: 'two' })
    await flush()
    await s.onSpend((await turn(0)).chatId, 0.6)
    await (await turn(0)).finish('x')
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    expect(items(events).some((i) => i.text === EMBED_COPY.cap)).toBe(true)
    expect(events.at(-1)).toEqual({ type: 'idle' })
  })

  it('ignores spend of a chat that is not a visitor chat, and non-positive spend', async () => {
    const s = make()
    const plain = await chatStore.create('helper', '/w')
    await s.onSpend(plain.id, 100)
    await s.onSpend('missing', 100)
    await post(s)
    await flush()
    await s.onSpend((await turn(0)).chatId, 0)
    await s.onSpend((await turn(0)).chatId, -1)
    expect(stopped).toEqual([])
    expect(await post(s, { visitorId: V2 })).toMatchObject({ status: 202 })
  })

  it('a day that rolls over starts the counters again', async () => {
    const s = make()
    await post(s)
    await flush()
    await s.onSpend((await turn(0)).chatId, 0.6)
    await (await turn(0)).finish('x')
    await flush()
    expect(await post(s)).toMatchObject({ status: 429 })
    clock += DAY
    expect(await post(s)).toMatchObject({ status: 202 })
  })

  describe('after a restart (seeded from Usage records)', () => {
    // Chats of two visitors (and of another embed) exist from before the restart; `spend` is what Usage holds for each.
    const restarted = async (spend: { v1?: number; v2?: number }) => {
      const c1 = await chatStore.create('helper', '/srv/docs', { embed: { embedId: 'e1', visitorId: V1 } })
      const c2 = await chatStore.create('helper', '/srv/docs', { embed: { embedId: 'e1', visitorId: V2 } })
      const other = await chatStore.create('helper', '/srv/docs', { embed: { embedId: 'other', visitorId: V1 } })
      spentBy = (ids, from) => {
        expect(from).toBe(Date.UTC(2026, 11, 10)) // today's start in the settings' zone
        return (ids.has(c1.id) ? (spend.v1 ?? 0) : 0) + (ids.has(c2.id) ? (spend.v2 ?? 0) : 0) + (ids.has(other.id) ? 99 : 0)
      }
    }
    const NEW = 'newvisitor0123456789ab'

    it("a day's spend already at the embed cap refuses at once", async () => {
      await restarted({ v1: 3, v2: 2.5 })
      expect(await post(make(), { visitorId: NEW })).toMatchObject({ status: 429, copy: EMBED_COPY.cap })
    })

    it("a visitor's spend that day carries over too", async () => {
      await restarted({ v1: 0.6 })
      const s = make()
      expect(await post(s, { visitorId: V1 })).toMatchObject({ status: 429, copy: EMBED_COPY.cap })
      expect(await post(s, { visitorId: V2 })).toMatchObject({ status: 202 })
    })

    it('live spend adds to what the records had, so the embed cap still stops the turn', async () => {
      await restarted({ v1: 2, v2: 2 })
      await embeds.update(embed.id, { ...baseInput, visitorDailyCapUsd: 10 })
      const s = make()
      await post(s, { visitorId: NEW })
      await flush()
      await s.onSpend((await turn(0)).chatId, 0.9) // 4.9
      expect(stopped).toEqual([])
      await s.onSpend((await turn(0)).chatId, 0.2) // 5.1
      expect(stopped).toEqual([(await turn(0)).chatId])
    })

    it('reads Usage once per embed, not on every message', async () => {
      await restarted({})
      let reads = 0
      const read = spentBy
      spentBy = (ids, from) => {
        reads++
        return read(ids, from)
      }
      const s = make()
      await post(s, { visitorId: NEW })
      await post(s, { visitorId: V2 })
      expect(reads).toBe(2) // one per visitor with a chat of that embed, in the first read only
    })

    it('a failed read refuses the post instead of letting it through, and the next one tries again', async () => {
      await restarted({})
      let fail = true
      const real = chatStore.list.bind(chatStore)
      chatStore.list = async () => {
        if (fail) throw new Error('disk')
        return real()
      }
      const s = make()
      await expect(post(s)).rejects.toThrow('disk')
      fail = false
      expect(await post(s)).toMatchObject({ status: 202 })
    })
  })
})

describe('EmbedService notices', () => {
  it("a visitor's first message starts one notice, a second message of theirs none, another visitor one more", async () => {
    const s = make()
    await post(s, { visitorId: V1 })
    await until(() => turns.length > 0)
    const first = (await chatStore.list())[0]!
    expect(started).toEqual([`e1:${first.id}`])
    await (await turn(0)).finish('x')
    await flush()
    await post(s, { visitorId: V1, text: 'again' })
    await post(s, { visitorId: V1, text: 'and again' })
    await flush()
    expect(started).toHaveLength(1)
    await post(s, { visitorId: V2 })
    expect(started).toHaveLength(2)
  })

  it('a message that is refused, or a resend, starts no notice', async () => {
    const s = make()
    await post(s, { text: '   ' })
    await post(s, { clientId: 'client-msg-0001' })
    await post(s, { clientId: 'client-msg-0001' })
    await post(s, { visitorId: 'short' })
    await post(s, { origin: 'https://evil.example', visitorId: V2 })
    expect(started).toHaveLength(1)
  })

  it('a chat the busy gate refused is not announced', async () => {
    const s = make({ gate: new EmbedGate(1, 0) })
    await post(s, { visitorId: V1 })
    expect(started).toHaveLength(1)
    expect(await post(s, { visitorId: V2 })).toMatchObject({ status: 429, copy: EMBED_COPY.busy })
    expect(started).toHaveLength(1)
  })

  it('a first message the gate then turns away still announces its chat, once', async () => {
    const full = { full: () => false, run: () => 'busy' } as unknown as EmbedGate
    const s = make({ gate: full })
    expect(await post(s)).toMatchObject({ status: 429, copy: EMBED_COPY.busy })
    expect(started).toHaveLength(1)
    expect(await post(s)).toMatchObject({ status: 429, copy: EMBED_COPY.busy })
    expect(started).toHaveLength(1) // the retry finds the chat
  })

  it("a notice that throws never fails the visitor's message", async () => {
    const s = make({
      chatStarted: () => {
        throw new Error('boom')
      },
      capHit: () => {
        throw new Error('boom')
      }
    })
    expect(await post(s)).toMatchObject({ status: 202 })
    await flush()
    await s.onSpend((await turn(0)).chatId, 6)
    expect(stopped).toHaveLength(1)
  })

  it('the embed day cap tells the owner once per embed per day, at the crossing', async () => {
    await embeds.update(embed.id, { ...baseInput, dailyCapUsd: 1, visitorDailyCapUsd: 10 })
    const s = make()
    await post(s, { visitorId: V1 })
    await post(s, { visitorId: V2 })
    await until(() => turns.length > 1)
    await s.onSpend((await turn(0)).chatId, 0.6)
    expect(capHits).toEqual([])
    await s.onSpend((await turn(1)).chatId, 0.5)
    expect(capHits).toEqual(['e1:embed'])
    await s.onSpend((await turn(0)).chatId, 0.5) // still over: not again
    await (await turn(0)).finish('x')
    await (await turn(1)).finish('y')
    await flush()
    await post(s) // a refused message: not again
    await post(s, { visitorId: V2 })
    expect(capHits).toEqual(['e1:embed'])
    clock += DAY
    await post(s)
    await until(() => turns.length > 2)
    await s.onSpend(turns.at(-1)!.chatId, 1.5)
    expect(capHits).toEqual(['e1:embed', 'e1:embed'])
  })

  it('a day cap already reached by turns that ended tells at the next message', async () => {
    await embeds.update(embed.id, { ...baseInput, dailyCapUsd: 1, visitorDailyCapUsd: 10 })
    const s = make()
    await post(s)
    await flush()
    spentBy = () => 0
    // The spend is counted without crossing (a restart left the records, the cap is lowered): the next post trips and tells.
    await embeds.update(embed.id, { ...baseInput, dailyCapUsd: 0.5, visitorDailyCapUsd: 10 })
    await s.onSpend((await turn(0)).chatId, 0.4)
    expect(capHits).toEqual([])
    await embeds.update(embed.id, { ...baseInput, dailyCapUsd: 0.3, visitorDailyCapUsd: 10 })
    await (await turn(0)).finish('x')
    await flush()
    expect(await post(s, { visitorId: V2 })).toMatchObject({ status: 429, copy: EMBED_COPY.cap })
    expect(capHits).toEqual(['e1:embed'])
  })

  it("a visitor's own cap tells once per embed per day, however many visitors reach it", async () => {
    const s = make()
    await post(s, { visitorId: V1 })
    await post(s, { visitorId: V2 })
    await until(() => turns.length > 1)
    await s.onSpend((await turn(0)).chatId, 0.6)
    expect(capHits).toEqual(['e1:visitor'])
    await s.onSpend((await turn(1)).chatId, 0.6)
    await (await turn(0)).finish('x')
    await (await turn(1)).finish('y')
    await flush()
    expect(await post(s, { visitorId: V1 })).toMatchObject({ status: 429, copy: EMBED_COPY.cap })
    expect(await post(s, { visitorId: V2 })).toMatchObject({ status: 429, copy: EMBED_COPY.cap })
    expect(capHits).toEqual(['e1:visitor'])
  })

  it("a visitor's message limit tells too, when their next message is refused", async () => {
    await embeds.update(embed.id, { ...baseInput, visitorDailyMessages: 1 })
    const s = make()
    await post(s)
    await flush()
    await (await turn(0)).finish('x')
    await flush()
    expect(await post(s)).toMatchObject({ status: 429, copy: EMBED_COPY.cap })
    expect(capHits).toEqual(['e1:visitor'])
  })

  it('a rate limit or a busy answer is no cap notice', async () => {
    const s = make()
    for (let i = 0; i <= EMBED_DEFAULTS.ipMax; i++) await post(s, { visitorId: V1, text: `m${i}` })
    expect(capHits).toEqual([])
  })

  it('a cap found at a restart (spend from the records) is not told again', async () => {
    const c1 = await chatStore.create('helper', '/srv/docs', { embed: { embedId: 'e1', visitorId: V1 } })
    spentBy = (ids) => (ids.has(c1.id) ? 9 : 0)
    const s = make()
    expect(await post(s, { visitorId: V2 })).toMatchObject({ status: 429, copy: EMBED_COPY.cap })
    expect(capHits).toEqual([])
  })
})

describe('EmbedService.askHuman', () => {
  it('notifies once per window for a visitor with a chat; false without one or from a wrong origin', async () => {
    const s = make()
    expect(await s.askHuman(KEY, V1, ORIGIN)).toBe(false)
    await post(s)
    await flush()
    expect(await s.askHuman(KEY, V1, ORIGIN)).toBe(true)
    expect(await s.askHuman(KEY, V1, ORIGIN)).toBe(true)
    expect(asked).toHaveLength(1)
    clock += 11 * 60_000
    expect(await s.askHuman(KEY, V1, ORIGIN)).toBe(true)
    expect(asked).toHaveLength(2)
    expect(await s.askHuman(KEY, V2, ORIGIN)).toBe(false)
    expect(await s.askHuman(KEY, V1, 'https://evil.example')).toBe(false)
  })
})

const tonesOf = (accent: string) => {
  const { light, dark } = embedTones(accent)
  return { tint: light.tint, ink: light.ink, glyph: light.glyph, tintDark: dark.tint, inkDark: dark.ink, glyphDark: dark.glyph }
}

describe('EmbedService.config', () => {
  it('gives the widget its look and whether it is open; null for a bad key, origin or a disabled embed', async () => {
    const s = make()
    expect(await s.config(KEY, ORIGIN)).toEqual({ title: 'Helper', accent: DEFAULT_ACCENT, ...tonesOf(DEFAULT_ACCENT), open: true })
    await embeds.update(embed.id, { ...baseInput, title: 'Ask us', greeting: 'Hi!', color: '#112233' })
    expect(await s.config(KEY, ORIGIN)).toEqual({ title: 'Ask us', greeting: 'Hi!', accent: '#112233', ...tonesOf('#112233'), open: true })
    expect(await s.config(KEY, 'https://evil.example')).toBeNull()
    expect(await s.config('pk_bbbbbbbbbbbbbbbbbbbbbb', ORIGIN)).toBeNull()
    await embeds.update(embed.id, { ...baseInput, enabled: false })
    expect(await s.config(KEY, ORIGIN)).toBeNull()
  })

  it('is closed while the embed is tripped by its day cap, and open again the next day', async () => {
    await embeds.update(embed.id, { ...baseInput, dailyCapUsd: 1, visitorDailyCapUsd: 10 })
    const s = make()
    await post(s)
    await flush()
    await s.onSpend((await turn(0)).chatId, 1.2)
    expect((await s.config(KEY, ORIGIN))?.open).toBe(false)
    clock += DAY
    expect((await s.config(KEY, ORIGIN))?.open).toBe(true)
  })
})

describe('EmbedService accent and icon', () => {
  const look = (color: string | null, icon: string | null) => ({
    agentLook: async (name: string) => (name === 'helper' ? { color, icon } : null)
  })

  it("takes the agent's color when the embed has none, and the embed's own over it", async () => {
    const s = make(look('purple', 'cat'))
    expect((await s.config(KEY, ORIGIN))?.accent).toBe(AGENT_COLOR_HEX.purple)
    await embeds.update(embed.id, { ...baseInput, color: '#112233' })
    expect((await s.config(KEY, ORIGIN))?.accent).toBe('#112233')
  })

  it('keeps the default when neither has a color, or the agent is unknown', async () => {
    expect((await make(look(null, null)).config(KEY, ORIGIN))?.accent).toBe(DEFAULT_ACCENT)
    expect((await make({ agentLook: async () => null }).config(KEY, ORIGIN))?.accent).toBe(DEFAULT_ACCENT)
    expect((await make().config(KEY, ORIGIN))?.accent).toBe(DEFAULT_ACCENT)
  })

  it('serves the agent shape in the glyph color of its tint, a lighter one for a dark page; null for a bad key, origin or a disabled embed', async () => {
    const s = make(look('yellow', 'cat'))
    const y = embedTones(AGENT_COLOR_HEX.yellow)
    const svg = await s.icon(KEY, ORIGIN)
    expect(svg).toContain(`fill="${y.light.glyph}"`)
    expect(svg).toContain(`fill:${y.dark.glyph}`)
    await embeds.update(embed.id, { ...baseInput, color: '#1d4ed8' })
    expect(await s.icon(KEY, ORIGIN)).toContain(`fill="${embedTones('#1d4ed8').light.glyph}"`)
    await embeds.update(embed.id, { ...baseInput, color: undefined })
    expect(await make().icon(KEY, ORIGIN)).toContain(`fill="${embedTones(DEFAULT_ACCENT).light.glyph}"`) // default look
    expect(await s.icon(KEY, 'https://evil.example')).toBeNull()
    expect(await s.icon('pk_bbbbbbbbbbbbbbbbbbbbbb', ORIGIN)).toBeNull()
    await embeds.update(embed.id, { ...baseInput, enabled: false })
    expect(await s.icon(KEY, ORIGIN)).toBeNull()
  })

  it("reads the agent once in a while, not on every visitor's call", async () => {
    let reads = 0
    const s = make({
      agentLook: async () => {
        reads++
        return { color: 'blue', icon: null }
      }
    })
    await s.config(KEY, ORIGIN)
    await s.icon(KEY, ORIGIN)
    await s.config(KEY, ORIGIN)
    expect(reads).toBe(1)
    clock += 60_000
    await s.config(KEY, ORIGIN)
    expect(reads).toBe(2)
  })

  it('does not keep the default look after a failed read', async () => {
    let fail = true
    const s = make({
      agentLook: async () => {
        if (fail) throw new Error('disk')
        return { color: 'blue', icon: null }
      }
    })
    expect((await s.config(KEY, ORIGIN))?.accent).toBe(DEFAULT_ACCENT)
    fail = false
    expect((await s.config(KEY, ORIGIN))?.accent).toBe(AGENT_COLOR_HEX.blue)
  })

  it('still answers when reading the agent fails', async () => {
    const s = make({
      agentLook: async () => {
        throw new Error('disk')
      }
    })
    expect((await s.config(KEY, ORIGIN))?.accent).toBe(DEFAULT_ACCENT)
  })
})

describe('EmbedService.config title', () => {
  it('defaults to how the UI names the agent, not its file name', async () => {
    await embeds.update(embed.id, { ...baseInput, agent: 'docs-helper' })
    const s = make()
    expect((await s.config(KEY, ORIGIN))?.title).toBe('Docs Helper')
  })
})

describe('EmbedService.today', () => {
  it('tells the owner what an embed spent today and whether its day cap stopped it', async () => {
    await embeds.update(embed.id, { ...baseInput, dailyCapUsd: 1, visitorDailyCapUsd: 10 })
    const s = make()
    expect(await s.today(embed.id)).toEqual({ spentUsd: 0, tripped: false })
    await post(s)
    await flush()
    await s.onSpend((await turn(0)).chatId, 1.2)
    expect(await s.today(embed.id)).toEqual({ spentUsd: 1.2, tripped: true })
    clock += DAY
    expect(await s.today(embed.id)).toEqual({ spentUsd: 0, tripped: false })
  })

  it('counts spend from before a restart', async () => {
    const first = make()
    await post(first)
    await flush()
    spentBy = () => 0.4
    expect((await make().today(embed.id)).spentUsd).toBe(0.4)
  })

  it('is zero for an embed that is gone', async () => {
    expect(await make().today('nope')).toEqual({ spentUsd: 0, tripped: false })
  })
})

// The owner's side, wired the way the app does: HumanMode drives the service's lane, and its stop ends the fake running turn.
const humanFor = (s: EmbedService): HumanMode =>
  new HumanMode({
    store: chatStore,
    chats: { stop: (id) => void turns.filter((t) => t.chatId === id).forEach((t) => void t.stop()), addUserItems },
    lane: s,
    push: emit,
    now: () => clock,
    newId: () => `id${++n}`,
    log: () => undefined
  })
const theChat = async () => (await chatStore.list())[0]!

describe('EmbedService with the owner jumping in', () => {
  it('stops the running turn, and a message that was waiting is stored with no turn of its own', async () => {
    const s = make()
    await post(s, { clientId: 'client-msg-0001', text: 'first' })
    await flush()
    await post(s, { clientId: 'client-msg-0002', text: 'second' })
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    clock += 100
    await humanFor(s).ownerSend((await theChat()).id, 'A person here.')
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1) // the second one never ran
    const chat = await theChat()
    const stored = await chatStore.loadItems(chat.id)
    expect(stored.map((i) => [i.type === 'user' ? (i.by ?? 'visitor') : i.type, i.type === 'user' ? i.text : ''])).toEqual([
      ['visitor', 'first'],
      ['visitor', 'second'],
      ['support', 'A person here.']
    ])
    expect(chat.embed?.human).toEqual({ since: T0 })
    expect(chat.inFlight).toBe(false)
  })

  it('a visitor message in human mode is stored and noticed, and starts no turn or typing', async () => {
    const s = make()
    await post(s, { text: 'hi' })
    await flush()
    await (await turn(0)).finish('Hello!')
    await flush()
    const chat = await theChat()
    await humanFor(s).ownerSend(chat.id, 'I am taking this.')
    const { events, off } = listen(s)
    await flush()
    const r = await post(s, { clientId: 'client-msg-0009', text: 'thanks, one more thing' })
    await flush()
    expect(r).toEqual({ status: 202, messageId: 'client-msg-0009' })
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    expect(noticed).toEqual([chat.id])
    expect((await chatStore.loadItems(chat.id)).at(-1)).toMatchObject({
      type: 'user',
      id: 'client-msg-0009',
      text: 'thanks, one more thing'
    })
    expect(events.some((e) => e.type === 'typing')).toBe(false)
    expect(items(events).map((i) => [i.role, i.text])).toEqual([['visitor', 'thanks, one more thing']])
    off()
  })

  it('a visitor message that races the jump-in never starts a turn', async () => {
    const s = make()
    await post(s, { text: 'hi' })
    await flush()
    await (await turn(0)).finish()
    await flush()
    const chat = await theChat()
    // The owner's call has begun (the lane is taken over) but has stored nothing yet.
    s.takeOver(chat.id)
    await post(s, { text: 'quick one' })
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    expect((await chatStore.loadItems(chat.id)).at(-1)).toMatchObject({ text: 'quick one' })
  })

  it('shows the owner reply to the visitor as Support team, live and in their history', async () => {
    const s = make()
    await post(s, { text: 'hi' })
    await flush()
    const { events, off } = listen(s)
    await flush()
    await humanFor(s).ownerSend((await theChat()).id, 'Hello, I am a person. sk-hunter2 is fine')
    await flush()
    // The owner wrote it, so it is not scrubbed.
    expect(
      items(events)
        .filter((i) => i.role === 'support')
        .map((i) => i.text)
    ).toEqual(['Hello, I am a person. sk-hunter2 is fine'])
    expect(events.at(-1)?.type).toBe('idle')
    off()
    const hist = await s.history(KEY, V1, ORIGIN)
    expect(hist!.at(-1)).toMatchObject({ role: 'support', text: 'Hello, I am a person. sk-hunter2 is fine' })
  })

  it('after hand back the next turn reads what the support team said, once', async () => {
    const s = make()
    await post(s, { text: 'hi' })
    await flush()
    await (await turn(0)).finish('Hello!')
    await flush()
    const h = humanFor(s)
    const chat = await theChat()
    clock += 10
    await h.ownerSend(chat.id, 'The refund is done.')
    clock += 10
    await post(s, { text: 'Great, thanks' })
    clock += 10
    await h.handBack(chat.id)
    clock += 10
    await post(s, { text: 'one more question', clientId: 'client-msg-0003' })
    await vi.waitFor(() => expect(turns).toHaveLength(2), { timeout: 5000 })
    expect((await turn(1)).text).toBe('one more question')
    expect((await turn(1)).handBack).toBe(
      `${HAND_BACK_HEADER}\n${HAND_BACK_FRAMING}\nSupport team: "The refund is done."\nVisitor: "Great, thanks"`
    )
    expect((await chatStore.get(chat.id))!.embed!.handedBack).toBeDefined() // kept until the turn ended
    await (await turn(1)).finish('Anything else?')
    await flush()
    expect((await chatStore.get(chat.id))!.embed!.handedBack).toBeUndefined()
    // The visitor's own line stays as they wrote it.
    expect((await chatStore.loadItems(chat.id)).find((i) => i.id === 'client-msg-0003')).toMatchObject({ text: 'one more question' })
    await post(s, { text: 'and that is all' })
    await flush()
    expect((await turn(2)).handBack).toBeUndefined()
  })

  it('a restart between hand back and the next message loses nothing', async () => {
    const first = make()
    await post(first, { text: 'hi' })
    await flush()
    await (await turn(0)).finish()
    await flush()
    const chat = await theChat()
    clock += 10
    await humanFor(first).ownerSend(chat.id, 'Person here.')
    clock += 10
    await humanFor(first).handBack(chat.id)
    expect((await chatStore.get(chat.id))!.embed!.handedBack).toBeDefined()
    first.close()
    const second = make()
    clock += 10
    await post(second, { text: 'back again' })
    await flush()
    expect((await turn(1)).handBack).toBe(`${HAND_BACK_HEADER}\n${HAND_BACK_FRAMING}\nSupport team: "Person here."`)
  })

  it('a restart in human mode keeps the agent quiet', async () => {
    const first = make()
    await post(first, { text: 'hi' })
    await flush()
    await (await turn(0)).finish()
    await flush()
    await humanFor(first).ownerSend((await theChat()).id, 'Person here.')
    first.close()
    await post(make(), { text: 'still there?' })
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
  })

  it('a message waiting for a gate slot when the owner takes over is stored, and its turn never starts', async () => {
    const s = make({ gate: new EmbedGate(1, 5) })
    await post(s, { visitorId: V1, text: 'v1 asks' })
    await flush()
    await post(s, { visitorId: V2, text: 'v2 asks', clientId: 'client-msg-0002' })
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1) // v2 waits for the slot
    const v2 = (await chatStore.list()).find((c) => c.embed?.visitorId === V2)!
    await humanFor(s).ownerSend(v2.id, 'A person for v2')
    await (await turn(0)).finish()
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    expect((await chatStore.loadItems(v2.id)).map((i) => (i.type === 'user' ? i.text : ''))).toEqual(['v2 asks', 'A person for v2'])
  })
})

describe('EmbedService keeps no human-mode flag it no longer needs', () => {
  const size = (s: EmbedService): number => (s as unknown as { humans: Map<string, boolean> }).humans.size

  it('forgets a chat once the owner handed it back and nothing runs or listens', async () => {
    const s = make()
    await post(s, { text: 'hi' })
    await flush()
    await (await turn(0)).finish()
    await flush()
    const chat = await theChat()
    const h = humanFor(s)
    await h.ownerSend(chat.id, 'Person here.')
    expect(size(s)).toBe(1) // in human mode: kept
    await h.handBack(chat.id)
    expect(size(s)).toBe(0)
    await post(s, { text: 'back again' })
    await flush()
    await until(() => turns.length >= 2)
    expect(turns).toHaveLength(2) // and the agent answers, as the stored meta says
  })

  it('keeps the hand-back flag while a stream listens, then drops it when the stream ends', async () => {
    const s = make()
    await post(s, { text: 'hi' })
    await flush()
    await (await turn(0)).finish()
    await flush()
    const chat = await theChat()
    const { off } = listen(s)
    await flush()
    const h = humanFor(s)
    await h.ownerSend(chat.id, 'Person here.')
    await h.handBack(chat.id)
    expect(size(s)).toBe(1)
    off()
    expect(size(s)).toBe(0)
  })

  it('drops the flag of a chat that is deleted', async () => {
    const s = make()
    await post(s, { text: 'hi' })
    await flush()
    await (await turn(0)).finish()
    await flush()
    const chat = await theChat()
    await humanFor(s).ownerSend(chat.id, 'Person here.')
    await s.dropQueued(chat.id, false)
    expect(size(s)).toBe(0)
  })
})

describe('EmbedService.putBack', () => {
  it('messages taken for a jump-in that failed run as turns again, in order, after the running turn', async () => {
    const s = make()
    await post(s, { text: 'first' })
    await flush()
    await post(s, { text: 'second', clientId: 'client-msg-0002' })
    await post(s, { text: 'third', clientId: 'client-msg-0003' })
    const chat = await theChat()
    const taken = s.takeOver(chat.id)
    expect(taken.map((m) => m.text)).toEqual(['second', 'third'])
    s.giveBack(chat.id)
    s.putBack(chat.id, { embedId: embed.id, visitorId: V1 }, taken)
    await (await turn(0)).finish()
    await flush()
    await until(() => turns.length >= 2)
    expect(turns.map((t) => t.text)).toEqual(['first', 'second'])
    await (await turn(1)).finish()
    await flush()
    await until(() => turns.length >= 3)
    expect(turns.map((t) => t.text)).toEqual(['first', 'second', 'third'])
  })

  it('with the lane already over, the first starts at once and the rest follow', async () => {
    const s = make()
    await post(s, { text: 'first' })
    await flush()
    await post(s, { text: 'second', clientId: 'client-msg-0002' })
    const chat = await theChat()
    const taken = s.takeOver(chat.id)
    await (await turn(0)).stop() // the jump-in's stop ends the turn; with nothing waiting the lane is over
    await flush()
    s.giveBack(chat.id)
    s.putBack(chat.id, { embedId: embed.id, visitorId: V1 }, taken)
    await until(() => turns.length >= 2)
    expect(turns.map((t) => t.text)).toEqual(['first', 'second'])
  })

  it('does nothing for an empty list', () => {
    const s = make()
    expect(() => s.putBack('nope', { embedId: embed.id, visitorId: V1 }, [])).not.toThrow()
  })
})

describe('EmbedService.dropQueued', () => {
  it('stop or archive: queued messages stay in the chat as the visitor lines, no turn runs for them', async () => {
    const s = make()
    await post(s, { text: 'first' })
    await flush()
    await post(s, { text: 'second', clientId: 'client-msg-0002' })
    await post(s, { text: 'third', clientId: 'client-msg-0003' })
    const chat = await theChat()
    const drop = s.dropQueued(chat.id, true)
    await (await turn(0)).stop()
    await drop
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    expect((await chatStore.loadItems(chat.id)).filter((i) => i.type === 'user').map((i) => (i.type === 'user' ? i.text : ''))).toEqual([
      'first',
      'second',
      'third'
    ])
  })

  it('a removed chat: they are dropped, nothing is written to it', async () => {
    const s = make()
    await post(s, { text: 'first' })
    await flush()
    await post(s, { text: 'second', clientId: 'client-msg-0002' })
    const chat = await theChat()
    await s.dropQueued(chat.id, false)
    await (await turn(0)).stop()
    await flush()
    await until(() => turns.length >= 1)
    expect(turns).toHaveLength(1)
    expect((await chatStore.loadItems(chat.id)).filter((i) => i.type === 'user')).toHaveLength(1)
  })

  it('does nothing for a chat with no queue', async () => {
    await expect(make().dropQueued('nope', true)).resolves.toBeUndefined()
  })
})

it('private embed history omits private replies and retains ordinary replies', async () => {
  const s = make()
  await post(s)
  await until(() => turns.length === 1)
  await turns[0].finish('private-embed-secret')
  const meta = (await chatStore.list())[0]
  await chatStore.update(meta.id, { private: true })
  expect(JSON.stringify(await s.history(KEY, V1, ORIGIN))).not.toContain('private-embed-secret')
  await post(s, { visitorId: V2 })
  await until(() => turns.length === 2)
  await turns[1].finish('ordinary-embed-text')
  expect(JSON.stringify(await s.history(KEY, V2, ORIGIN))).toContain('ordinary-embed-text')
})
