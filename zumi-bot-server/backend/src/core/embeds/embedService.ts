import { chatSource } from '@zumibot/shared/privateChat'
import { displayName } from '@zumibot/shared/agentName'
import { embedTones, resolveAccent } from '@zumibot/shared/embedLook'
import { EMBED_COPY, EMBED_DEFAULTS, isVisitorId, type Embed, type EmbedPublicConfig, type VisitorItem } from '@zumibot/shared/embeds'
import { dayOf } from '@zumibot/shared/spendCaps'
import type { ChatItem, ChatMeta, ChatPush } from '@zumibot/shared/types'
import type { ChatStore } from '../store/chatStore'
import { agentIconSvg } from './agentIcon'
import { EmbedChats } from './embedChats'
import { EmbedGate, EmbedLimits, TEXT_COPY, type LimitRefusal } from './embedLimits'
import type { EmbedStore } from './embedStore'
import { handBackContext, type TakenMessage } from './humanMode'
import { turnRunning, visitorItems } from './visitorView'

/** What a visitor's stream carries; the HTTP layer writes each as one SSE event. */
export type VisitorEvent = { type: 'item'; item: VisitorItem } | { type: 'typing' | 'idle' | 'closed' }

export interface EmbedServiceDeps {
  store: Pick<EmbedStore, 'byKey' | 'get' | 'onChange'>
  chatStore: Pick<ChatStore, 'create' | 'list' | 'get' | 'loadItems' | 'patchInPlace'>
  chats: {
    /**
     * ChatService.send for one message: resolves when its turn ends. The message is stored under `messageId`. `handBack`: what the
     * agent reads before it (the owner handed the chat back), kept off the bubble.
     */
    send(chatId: string, text: string, messageId: string, handBack?: string): Promise<void>
    /** ChatService.addUserItems: stored with no turn (the owner is answering, or a message that was waiting when they took over). */
    addUserItems(chatId: string, items: Extract<ChatItem, { type: 'user' }>[]): Promise<void>
    /** ChatService.stopForEmbedCap: the turn ends with an error item reading EMBED_COPY.cap. */
    stopForCap(chatId: string): void
  }
  usage: {
    /** What the chats cost since `from` (UsageService.chatsSpend): exact records, then log estimates. */
    spentSince(chatIds: ReadonlySet<string>, from: number): number
    /** A visitor's chat exists: left out of every agent's own spend and shown under its embed (UsageService.noteEmbedChat). */
    noteChat?(chatId: string, embedId: string): void
  }
  /** Every chat push (items, meta); returns the unsubscribe. Listened to only while a stream is open. */
  onPush(fn: (p: ChatPush) => void): () => void
  /** The vault scrub for text going out (`scrubOutbound` with the server's values). */
  scrub(text: string): string
  /** AppSettings.timeZone: the day the caps follow. Unset is UTC. */
  timeZone(): string | undefined
  now(): number
  newId(): string
  /** The agent's `color:` and `icon:` as its file says now, or null for an agent that is gone. Absent: every embed looks default. */
  agentLook?(name: string): Promise<AgentLook | null>
  /** A visitor asked for a person (Notifications); called at most once per chat per HUMAN_WINDOW_MS. */
  humanAsked?(embed: Embed, chat: ChatMeta): void
  /**
   * A visitor wrote while the owner is answering (human mode): the message is stored and no turn runs. Called for every such message;
   * the wiring marks the chat unread and Notifications decide how often to tell the owner. Never throws into the visitor's request.
   */
  humanMessage?(embed: Embed, chat: ChatMeta): void
  /** A visitor's first message made their chat (accepted, and its turn queued). Called once per chat. */
  chatStarted?(embed: Embed, chat: ChatMeta): void
  /**
   * The embed's day cap tripped it (`embed`), or a visitor reached their own limit (`visitor`). Called at most once per embed per
   * day per scope, from the crossing or the refusal that found it; not when a restart finds the cap already reached.
   */
  capHit?(embed: Embed, scope: 'embed' | 'visitor'): void
  /** One line, never a key, visitor id in full, or message text. */
  log?(line: string): void
  // Tests build their own; the app has exactly one of each, owned by its one service.
  gate?: EmbedGate
  limits?: EmbedLimits
}

/** What the widget takes from the agent's file. */
export interface AgentLook {
  color: string | null
  icon: string | null
}
/** How long an agent's look is reused: public calls must not each scan the agents folder. */
const LOOK_TTL_MS = 30_000

type Refusal = LimitRefusal
const NOT_FOUND: Refusal = { status: 404, copy: 'Not found' }
const BUSY: Refusal = { status: 429, copy: EMBED_COPY.busy }
const BAD_ID: Refusal = { status: 400, copy: 'Not found' }

/** A visitor asking for a person tells the owner once per chat in this window. */
export const HUMAN_WINDOW_MS = 10 * 60_000
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/
const DEDUPE_MAX = 2000

interface Job {
  text: string
  messageId: string
  visitorId: string
  embedId: string
  at: number
  /** The `accepted` entry of its clientId, forgotten when the job is lost so the widget's resend is taken again. */
  dedupe: string | null
  /** The owner took the chat over (or stopped it) before this job's turn started: its message is stored, no turn runs. */
  dropped?: true
}
/** A chat's messages in order: one runs (inside the gate), up to `chatQueue` wait in memory. */
interface Lane {
  /** The job whose turn was launched (maybe still waiting for a gate slot); its message is stored once `send` runs. */
  current: Job | null
  waiting: Job[]
}
interface Sub {
  embedId: string
  key: string
  origin: string
  visitorId: string
  chatId: string | null
  send: (e: VisitorEvent) => void
  /** Ids already sent on this stream, so a push, a history read and the final read never repeat a line. */
  known: Set<string>
  /** Everything this stream does goes through here, in order, after its start-up read. */
  chain: Promise<void>
  dead: boolean
}

const visitorKey = (embedId: string, visitorId: string): string => `${embedId}:${visitorId}`

/**
 * A website visitor's side of an embed: turns a message into a turn of their chat, serves their history and live stream, and
 * holds the embed's and the visitor's day caps. No HTTP here (http/embed.ts). Every entry first resolves the key, and
 * answers 404 / null unless the embed is on and the page's origin is one of its origins.
 *
 * One turn per chat at a time: a message sent while it runs waits in memory (at most `chatQueue`), and takes a gate slot only
 * when its turn comes, so waiting never uses up the server-wide slots. A message is stored in the chat only when its turn
 * starts: until then `history` adds it from memory, and a restart loses the waiting messages (the owner never sees them).
 */
export class EmbedService {
  private readonly limits: EmbedLimits
  private readonly gate: EmbedGate
  private readonly embedChats: EmbedChats
  private readonly lanes = new Map<string, Lane>()
  /** Chats with a turn in flight (its `send` not settled), for the caps' stop. */
  private readonly active = new Map<string, { embedId: string; visitorId: string }>()
  /** Chat id -> its embed and visitor, for what arrives by chat id (pushes, spend). */
  private readonly refs = new Map<string, { embedId: string; visitorId: string }>()
  private readonly subs = new Map<string, Set<Sub>>() // by embed:visitor
  private readonly typing = new Set<string>() // chat ids the visitor's widget shows as typing
  private readonly inFlight = new Map<string, boolean>() // last meta push per chat
  private readonly seeded = new Map<string, Promise<void>>()
  private readonly accepted = new Map<string, string>() // embed:visitor:clientId -> message id, oldest first
  private readonly humanAt = new Map<string, number>()
  /** `embedId:scope` -> the day (in AppSettings.timeZone) the owner was told of that cap. */
  private readonly capTold = new Map<string, string>()
  /** Chat id -> human mode as the owner last set it in this process; it wins over a chat read from the store a moment earlier. */
  private readonly humans = new Map<string, boolean>()
  private unlisten: (() => void) | null = null
  private readonly unwatch: () => void

  constructor(private readonly d: EmbedServiceDeps) {
    this.limits = d.limits ?? new EmbedLimits({ timeZone: d.timeZone })
    this.gate = d.gate ?? new EmbedGate()
    this.embedChats = new EmbedChats({ store: d.chatStore, now: d.now })
    this.unwatch = d.store.onChange((e, id) => this.embedChanged(e, id))
  }

  /** The server is stopping: streams end, nothing is listened to. */
  close(): void {
    this.unwatch()
    for (const set of this.subs.values()) for (const sub of set) this.closeSub(sub)
    this.subs.clear()
    this.stopListening()
  }

  // ---- Entry points

  /** True when the key is an enabled embed's and the page's origin is one of its origins: the same check every entry makes first. */
  allows(key: string, origin: string): boolean {
    return this.resolve(key, origin) !== null
  }

  /** What the widget shows before the first message, or null (404) for a bad key or origin or a disabled embed. */
  async config(key: string, origin: string): Promise<EmbedPublicConfig | null> {
    const embed = this.resolve(key, origin)
    if (!embed) return null
    let open = true
    try {
      // Spend reached before a restart counts too; a failed read only leaves the widget looking open: `post` still refuses.
      await this.ensureSeeded(embed)
      open = !this.limits.tripped(embed.id, this.d.now())
    } catch (err) {
      this.log('embed config read failed', err)
    }
    const accent = resolveAccent(embed.color, (await this.look(embed.agent)).color)
    const { light, dark } = embedTones(accent)
    return {
      title: embed.title ?? displayName(embed.agent),
      ...(embed.greeting !== undefined ? { greeting: embed.greeting } : {}),
      accent,
      tint: light.tint,
      ink: light.ink,
      glyph: light.glyph,
      tintDark: dark.tint,
      inkDark: dark.ink,
      glyphDark: dark.glyph,
      open
    }
  }

  /** The agent's icon as an SVG image, in the glyph color of the embed's tint (a darker one on a dark page); null (404) as `config` is. */
  async icon(key: string, origin: string): Promise<string | null> {
    const embed = this.resolve(key, origin)
    if (!embed) return null
    const look = await this.look(embed.agent)
    const { light, dark } = embedTones(resolveAccent(embed.color, look.color))
    return agentIconSvg(look.icon, light.glyph, dark.glyph)
  }

  async post(o: {
    key: string
    visitorId: string
    text: string
    clientId: string
    ip: string | null
    origin: string
  }): Promise<{ status: 202; messageId: string } | Refusal> {
    const embed = this.resolve(o.key, o.origin)
    if (!embed) return NOT_FOUND
    if (!isVisitorId(o.visitorId)) return BAD_ID
    if (typeof o.text !== 'string' || o.text.trim() === '') return { status: 400, copy: TEXT_COPY }
    // Only an id of the shape the widget makes is remembered (it is the visitor's own text otherwise, and could be large).
    const clientId = typeof o.clientId === 'string' && CLIENT_ID.test(o.clientId) ? o.clientId : null
    const dedupe = clientId === null ? null : `${visitorKey(embed.id, o.visitorId)}:${clientId}`
    const seen = dedupe === null ? undefined : this.accepted.get(dedupe)
    // A resend (the page retried, or the answer got lost) is the same message: no second turn, nothing counted again.
    if (seen !== undefined) return { status: 202, messageId: seen }

    await this.ensureSeeded(embed)
    const now = this.d.now()
    // `check` does not compare the embed's spend to its cap: a cap reached by turns that already ended trips here.
    if (this.limits.embedSpend(embed.id, now) >= embed.dailyCapUsd) this.tripEmbed(embed, now)
    const refused = this.limits.check({ embed, visitorId: o.visitorId, ip: o.ip, text: o.text, now })
    if (refused) {
      // The cap copy with the embed still open is the visitor's own limit (a tripped embed was told when it tripped).
      if (refused.copy === EMBED_COPY.cap && !this.limits.tripped(embed.id, now)) this.tellCap(embed, 'visitor', now)
      return refused
    }

    // A visitor with no chat yet is not given one just to be told "busy".
    if (this.gate.full() && !(await this.embedChats.existing(embed, o.visitorId))) return BUSY
    const { chat, created } = await this.embedChats.open(embed, o.visitorId)
    this.d.usage.noteChat?.(chat.id, embed.id)
    this.bind(chat.id, embed.id, o.visitorId)
    // Told as the chat is made: a first message the gate then turns away leaves a chat the retry finds, which would never be announced.
    if (created) this.notice('embed chat start notice failed', () => this.d.chatStarted?.(embed, chat))

    const messageId = clientId ?? this.d.newId()
    // The owner is answering: the message is kept for them and no turn runs. (Read here, not earlier: the check and the queue below are
    // one step, so a jump-in either comes first and is seen, or comes after and takes this job back out of the lane.)
    if (this.humans.get(chat.id) ?? chat.embed?.human !== undefined) return this.postToHuman(embed, chat, o, messageId, dedupe, now)
    const job: Job = { text: o.text, messageId, visitorId: o.visitorId, embedId: embed.id, at: now, dedupe }
    // From here to the end of the method nothing awaits: another message of this chat cannot slip in between the checks and the queue.
    // Remembered before the job can start: a turn that is lost at once (`lose`) must find the entry to forget, not leave one behind.
    this.remember(dedupe, messageId)
    const lane = this.lanes.get(chat.id)
    if (lane) {
      if (lane.waiting.length >= EMBED_DEFAULTS.chatQueue) return this.refuse(job)
      lane.waiting.push(job)
    } else {
      const fresh: Lane = { current: null, waiting: [] }
      if (this.launch(fresh, chat.id, job) === 'busy') return this.refuse(job)
    }
    this.limits.counted(embed.id, o.visitorId, now)
    this.setTyping(chat.id, true)
    return { status: 202, messageId }
  }

  /** BUSY for a message that was not taken: its clientId is free again for the widget's resend. */
  private refuse(job: Job): Refusal {
    this.lose(job)
    return BUSY
  }

  /** Tells the owner through a seam: a failing notice never fails the visitor's request. */
  private notice(what: string, fn: () => void): void {
    try {
      fn()
    } catch (err) {
      this.log(what, err)
    }
  }

  /** The embed is closed for the day; the owner is told once per day, and not when it was already closed (a restart found it so). */
  private tripEmbed(embed: Embed, now: number): void {
    const was = this.limits.tripped(embed.id, now)
    this.limits.trip(embed.id, now)
    if (!was) this.tellCap(embed, 'embed', now)
  }

  private tellCap(embed: Embed, scope: 'embed' | 'visitor', now: number): void {
    const day = dayOf(now, this.d.timeZone() ?? 'UTC').day
    const key = `${embed.id}:${scope}`
    if (this.capTold.get(key) === day) return
    this.capTold.set(key, day)
    this.notice('embed cap notice failed', () => this.d.capHit?.(embed, scope))
  }

  /** A message in human mode: stored in the chat for the owner, counted as any message is, answered by nobody until the owner replies. */
  private async postToHuman(
    embed: Embed,
    chat: ChatMeta,
    o: { visitorId: string; text: string },
    messageId: string,
    dedupe: string | null,
    now: number
  ): Promise<{ status: 202; messageId: string } | Refusal> {
    try {
      await this.d.chats.addUserItems(chat.id, [{ type: 'user', id: messageId, text: o.text, ts: now }])
    } catch (err) {
      this.log('embed message not stored', err)
      return { status: 429, copy: EMBED_COPY.error }
    }
    this.limits.counted(embed.id, o.visitorId, now)
    this.remember(dedupe, messageId)
    this.notice('embed human message notice failed', () => this.d.humanMessage?.(embed, chat))
    return { status: 202, messageId }
  }

  private remember(dedupe: string | null, messageId: string): void {
    if (dedupe === null) return
    this.accepted.set(dedupe, messageId)
    if (this.accepted.size > DEDUPE_MAX) this.accepted.delete(this.accepted.keys().next().value as string)
  }

  /** The visitor's chat as they may read it (newest page), or null for 404. A visitor with no chat yet has an empty one. */
  async history(key: string, visitorId: string, origin: string): Promise<VisitorItem[] | null> {
    const embed = this.resolve(key, origin)
    if (!embed || !isVisitorId(visitorId)) return null
    const chat = await this.embedChats.existing(embed, visitorId)
    if (!chat) return []
    const items = await this.d.chatStore.loadItems(chat.id)
    const shown = visitorItems(items, this.d.scrub, this.lanes.has(chat.id) || turnRunning(chat))
    // Messages accepted but not yet stored (waiting in the chat's queue or for a gate slot), so a reload keeps the visitor's own lines.
    const lane = this.lanes.get(chat.id)
    const stored = new Set(items.map((i) => i.id))
    for (const j of [...(lane?.current ? [lane.current] : []), ...(lane?.waiting ?? [])]) {
      if (!stored.has(j.messageId)) shown.push({ id: j.messageId, role: 'visitor', text: j.text, at: j.at })
    }
    return shown.slice(-EMBED_DEFAULTS.historyPage)
  }

  /**
   * A live stream of the visitor's chat: `typing` while a turn runs, each new visitor-visible item (an agent answer only once its
   * turn ends), `idle` after, and `closed` when the embed goes away. Null for 404. Lines already in the chat are not sent: the page
   * reads them with `history`. Call the returned function when the connection ends.
   */
  subscribe(key: string, visitorId: string, origin: string, send: (e: VisitorEvent) => void): (() => void) | null {
    const embed = this.resolve(key, origin)
    if (!embed || !isVisitorId(visitorId)) return null
    const sub: Sub = {
      embedId: embed.id,
      key,
      origin,
      visitorId,
      chatId: null,
      send,
      known: new Set(),
      chain: Promise.resolve(),
      dead: false
    }
    const k = visitorKey(embed.id, visitorId)
    const set = this.subs.get(k) ?? new Set<Sub>()
    set.add(sub)
    this.subs.set(k, set)
    this.listen()
    sub.chain = this.start(sub, embed)
    return () => {
      sub.dead = true
      const mine = this.subs.get(k)
      mine?.delete(sub)
      if (mine?.size === 0) this.subs.delete(k)
      if (this.subs.size === 0) this.stopListening()
      if (sub.chatId !== null) this.forget(sub.chatId)
    }
  }

  /** The visitor's "Talk to a person". False (404) for a bad key or origin, or a visitor who has not written yet. */
  async askHuman(key: string, visitorId: string, origin: string): Promise<boolean> {
    const embed = this.resolve(key, origin)
    if (!embed || !isVisitorId(visitorId)) return false
    const chat = await this.embedChats.existing(embed, visitorId)
    if (!chat) return false
    const now = this.d.now()
    const last = this.humanAt.get(chat.id)
    // Asking again is answered the same, but the owner is told once.
    if (last === undefined || now - last >= HUMAN_WINDOW_MS) {
      this.humanAt.set(chat.id, now)
      if (this.humanAt.size > DEDUPE_MAX) this.humanAt.delete(this.humanAt.keys().next().value as string)
      this.notice('embed human ask failed', () => this.d.humanAsked?.(embed, chat))
    }
    return true
  }

  /** What the owner sees in Settings: the embed's spend today (restarts included) and whether its day cap has stopped it. */
  async today(embedId: string): Promise<{ spentUsd: number; tripped: boolean }> {
    const embed = this.d.store.get(embedId)
    if (!embed) return { spentUsd: 0, tripped: false }
    try {
      await this.ensureSeeded(embed)
    } catch (err) {
      // A failed read shows what this process saw; `post` still refuses on its own check.
      this.log('embed spend read failed', err)
    }
    const now = this.d.now()
    return { spentUsd: this.limits.embedSpend(embed.id, now), tripped: this.limits.tripped(embed.id, now) }
  }

  /**
   * A visitor turn's price growth (SpendCaps, from ChatService). Adds to the visitor's and the embed's day; at the embed's cap it
   * trips the embed and stops every running turn of it, at a visitor's cap that visitor's turn. A stopped turn's error item reads
   * EMBED_COPY.cap (ChatService.stopForEmbedCap).
   */
  async onSpend(chatId: string, usd: number): Promise<void> {
    if (!(usd > 0)) return
    const ref = await this.refOf(chatId)
    if (!ref) return
    const embed = this.d.store.get(ref.embedId)
    if (!embed) return
    await this.ensureSeeded(embed)
    const now = this.d.now()
    this.limits.spent(embed.id, ref.visitorId, usd, now)
    if (this.limits.embedSpend(embed.id, now) >= embed.dailyCapUsd) {
      this.tripEmbed(embed, now)
      this.stopWhere((a) => a.embedId === embed.id)
    } else if (this.limits.visitorSpend(embed.id, ref.visitorId, now) >= embed.visitorDailyCapUsd) {
      this.tellCap(embed, 'visitor', now)
      this.stopWhere((a) => a.embedId === embed.id && a.visitorId === ref.visitorId)
    }
  }

  // ---- The owner's jump-in (HumanMode drives these)

  /**
   * The owner is taking the chat over: from now a visitor's message is stored for them and starts no turn. Takes back every message
   * that has not reached the agent (waiting in the lane, or its turn not yet started) and returns them, so the owner's reply can be
   * stored after them. A turn already running is left to its caller (HumanMode stops it). Synchronous on purpose.
   */
  takeOver(chatId: string): TakenMessage[] {
    this.humans.set(chatId, true)
    return this.takeQueued(chatId)
  }

  /**
   * The owner's reply could not be stored, so the chat is not theirs after all: the messages `takeOver` took off the lane go back to
   * the front of it, in order, and run as turns again.
   */
  putBack(chatId: string, ref: { embedId: string; visitorId: string }, taken: readonly TakenMessage[]): void {
    if (taken.length === 0) return
    // The ref is the chat's own (the caller read it): this process may have forgotten the chat once its lane was over.
    this.bind(chatId, ref.embedId, ref.visitorId)
    const jobs: Job[] = taken.map((m) => ({
      text: m.text,
      messageId: m.messageId,
      visitorId: ref.visitorId,
      embedId: ref.embedId,
      at: m.at,
      dedupe: null
    }))
    const lane = this.lanes.get(chatId)
    // The running turn (stopped by the jump-in) hands on to them as it ends.
    if (lane) return void lane.waiting.unshift(...jobs)
    const [first, ...rest] = jobs
    // The gate has no room: they stay unsent; the visitor's widget still shows them and may send again.
    this.launch({ current: null, waiting: rest }, chatId, first)
  }

  /** The agent answers visitors again. */
  giveBack(chatId: string): void {
    this.humans.set(chatId, false)
    // The entry only outranks a meta read a moment old: once nothing of the chat is running or listened to, the stored meta says it.
    this.forget(chatId)
  }

  /**
   * The owner stopped, archived or removed the chat: no queued message starts a turn on it. `keep`: they stay in the chat as the
   * visitor's lines (stop, archive); not for a chat that is going away. Never rejects.
   */
  async dropQueued(chatId: string, keep: boolean): Promise<void> {
    const taken = this.takeQueued(chatId)
    if (!keep) this.humans.delete(chatId) // the chat is going away
    if (!keep || taken.length === 0) return
    try {
      await this.d.chats.addUserItems(
        chatId,
        taken.map((m) => ({ type: 'user', id: m.messageId, text: m.text, ts: m.at }))
      )
    } catch (err) {
      this.log('embed queued messages not stored', err)
    }
  }

  private takeQueued(chatId: string): TakenMessage[] {
    const lane = this.lanes.get(chatId)
    if (!lane) return []
    const jobs = lane.waiting.splice(0)
    // The job at the front whose turn has not begun (it waits for a gate slot) is not in the chat yet either; its turn is dropped.
    if (lane.current && !this.active.has(chatId) && !lane.current.dropped) {
      lane.current.dropped = true
      jobs.unshift(lane.current)
    }
    return jobs.map((j) => ({ messageId: j.messageId, text: j.text, at: j.at }))
  }

  // ---- The key, the origin

  private readonly looks = new Map<string, { at: number; look: AgentLook }>()

  /** The agent's look, reused for LOOK_TTL_MS; an unreadable or missing agent looks default (never an error to a visitor). */
  private async look(agent: string): Promise<AgentLook> {
    const now = this.d.now()
    const hit = this.looks.get(agent)
    if (hit && now - hit.at < LOOK_TTL_MS) return hit.look
    let look: AgentLook = { color: null, icon: null }
    try {
      look = (await this.d.agentLook?.(agent)) ?? look
    } catch (err) {
      // Not cached: one failed read must not leave the default look up for the whole TTL.
      this.log('embed agent look read failed', err)
      return look
    }
    this.looks.set(agent, { at: now, look })
    return look
  }

  private resolve(key: string, origin: string): Embed | null {
    const e = typeof key === 'string' ? this.d.store.byKey(key) : null
    return e && e.enabled && typeof origin === 'string' && e.origins.includes(origin) ? e : null
  }

  // ---- Turns: one at a time per chat, each inside the gate

  /** Starts the lane's next turn in the gate; 'busy' when the gate has no room at all (nothing was started). */
  private launch(lane: Lane, chatId: string, job: Job): 'started' | 'busy' {
    const run = this.gate.run(() => this.runJob(chatId, job))
    if (run === 'busy') return 'busy'
    lane.current = job
    this.lanes.set(chatId, lane)
    // The gate frees its slot before this runs. A rejection is the turn's own failure, already told to the visitor.
    void run.then(
      () => this.afterTurn(chatId, lane),
      () => this.afterTurn(chatId, lane)
    )
    return 'started'
  }

  private async runJob(chatId: string, job: Job): Promise<void> {
    // The owner took the chat over first: HumanMode stores this message, no turn runs.
    if (job.dropped) return
    if (chatSource(await this.d.chatStore.get(chatId)) === 'private') return this.lose(job)
    const embed = this.d.store.get(job.embedId)
    // Turned off or deleted while it waited: its streams were closed by embedChanged.
    if (!embed || !embed.enabled) return this.lose(job)
    if (this.capped(embed, job.visitorId)) {
      this.lose(job)
      return this.say(chatId, EMBED_COPY.cap)
    }
    const back = await this.handedBack(chatId)
    // The last await: from the check to `send`'s claim of the chat nothing yields, so a jump-in either marked this job or stops its turn.
    if (job.dropped) return
    if (chatSource(await this.d.chatStore.get(chatId)) === 'private') return this.lose(job)
    this.active.set(chatId, { embedId: embed.id, visitorId: job.visitorId })
    try {
      await this.d.chats.send(chatId, job.text, job.messageId, back?.note ?? undefined)
      // Said once: it is in this turn's message now. (A turn that never ran, below, leaves it for the next.)
      if (back) await this.clearHandedBack(chatId)
    } catch (err) {
      // ChatService stores a turn's own errors; a rejection means the turn never ran (busy chat, chat gone, store failure).
      this.log('embed turn failed', err)
      this.lose(job)
      this.say(chatId, EMBED_COPY.error)
    } finally {
      this.active.delete(chatId)
    }
  }

  /** What the owner handed back with, as the next turn's note: the exchange since the point (the stored items, so it survives a restart). */
  private async handedBack(chatId: string): Promise<{ note: string | null } | null> {
    try {
      const meta = await this.d.chatStore.get(chatId)
      if (chatSource(meta) === 'private') return null
      const since = meta?.embed?.handedBack?.since
      if (since === undefined) return null
      return { note: handBackContext(await this.d.chatStore.loadItems(chatId), since) }
    } catch (err) {
      // The turn goes ahead without the note rather than not at all.
      this.log('embed hand-back note failed', err)
      return null
    }
  }

  private async clearHandedBack(chatId: string): Promise<void> {
    try {
      await this.d.chatStore.patchInPlace(chatId, (cur) =>
        cur.embed?.handedBack
          ? {
              embed: { embedId: cur.embed.embedId, visitorId: cur.embed.visitorId, ...(cur.embed.human ? { human: cur.embed.human } : {}) }
            }
          : null
      )
    } catch (err) {
      this.log('embed hand-back mark not cleared', err)
    }
  }

  /** The message never reached the chat: its clientId is free again, so the widget's resend is not answered 202 and dropped. */
  private lose(job: Job): void {
    if (job.dedupe !== null) this.accepted.delete(job.dedupe)
  }

  private afterTurn(chatId: string, lane: Lane): void {
    lane.current = null
    let handedOn = false
    try {
      for (;;) {
        const next = lane.waiting.shift()
        if (!next) break
        if (this.launch(lane, chatId, next) === 'started') return void (handedOn = true)
        this.lose(next)
        this.say(chatId, EMBED_COPY.busy)
      }
    } catch (err) {
      this.log('embed queue failed', err)
    } finally {
      // Whatever went wrong, the chat's lane ends here, or its visitor would be told "busy" for good.
      if (!handedOn) {
        for (const j of lane.waiting.splice(0)) this.lose(j)
        this.lanes.delete(chatId)
        void this.finish(chatId)
      }
    }
  }

  /** The chat's turns are all over: the visitor gets what they ended with, then `idle`. */
  private async finish(chatId: string): Promise<void> {
    try {
      if (chatSource(await this.d.chatStore.get(chatId)) === 'private') return
      const items = await this.d.chatStore.loadItems(chatId)
      // Another message came in meanwhile: its own end will say it.
      if (this.lanes.has(chatId)) return
      this.emitItems(chatId, items, false)
    } catch (err) {
      this.log('embed final read failed', err)
    }
    if (!this.lanes.has(chatId)) this.setTyping(chatId, false)
    this.forget(chatId)
  }

  /** Drops what is kept per chat once nothing is running or listening, so a long-lived server does not grow with every visitor. */
  private forget(chatId: string): void {
    if (this.lanes.has(chatId) || this.active.has(chatId) || this.subsOf(chatId).size > 0) return
    if (this.humans.get(chatId) === false) this.humans.delete(chatId)
    this.refs.delete(chatId)
    this.inFlight.delete(chatId)
  }

  private capped(embed: Embed, visitorId: string): boolean {
    const now = this.d.now()
    return (
      this.limits.tripped(embed.id, now) ||
      this.limits.embedSpend(embed.id, now) >= embed.dailyCapUsd ||
      this.limits.visitorSpend(embed.id, visitorId, now) >= embed.visitorDailyCapUsd
    )
  }

  private stopWhere(pred: (a: { embedId: string; visitorId: string }) => boolean): void {
    for (const [chatId, a] of this.active) {
      if (!pred(a)) continue
      try {
        this.d.chats.stopForCap(chatId)
      } catch (err) {
        this.log('embed cap stop failed', err)
      }
    }
  }

  // ---- Spend that survives a restart

  /**
   * Today's spend of the embed's chats, read once from Usage the first time the embed is used in this process, so a restart
   * cannot hand a visitor or the embed a fresh day. Per visitor (a visitor's chat is theirs alone), so the embed's total is
   * their sum. Only spend is restored: the visitors' message counts and the per-IP window start again. A failed read is not
   * cached (the next call tries again) and fails the caller, never lets a message through uncounted.
   */
  private ensureSeeded(embed: Embed): Promise<void> {
    let p = this.seeded.get(embed.id)
    if (!p) {
      p = this.seed(embed)
      this.seeded.set(embed.id, p)
      p.catch(() => {
        if (this.seeded.get(embed.id) === p) this.seeded.delete(embed.id)
      })
    }
    return p
  }

  private async seed(embed: Embed): Promise<void> {
    const now = this.d.now()
    const { start } = dayOf(now, this.d.timeZone() ?? 'UTC')
    const byVisitor = new Map<string, Set<string>>()
    for (const c of await this.d.chatStore.list()) {
      if (c.embed?.embedId !== embed.id) continue
      this.d.usage.noteChat?.(c.id, embed.id)
      const ids = byVisitor.get(c.embed.visitorId) ?? new Set<string>()
      ids.add(c.id)
      byVisitor.set(c.embed.visitorId, ids)
    }
    for (const [visitorId, ids] of byVisitor) {
      const usd = this.d.usage.spentSince(ids, start)
      if (usd > 0) this.limits.spent(embed.id, visitorId, usd, now)
    }
    if (this.limits.embedSpend(embed.id, now) >= embed.dailyCapUsd) this.limits.trip(embed.id, now)
  }

  // ---- Streams

  private async start(sub: Sub, embed: Embed): Promise<void> {
    try {
      const chat = await this.embedChats.existing(embed, sub.visitorId)
      if (sub.dead || !chat) return
      this.bind(chat.id, embed.id, sub.visitorId)
      const items = await this.d.chatStore.loadItems(chat.id)
      const running = this.lanes.has(chat.id) || turnRunning(chat)
      for (const it of visitorItems(items, this.d.scrub, running)) sub.known.add(it.id)
      if (!sub.dead && (this.lanes.has(chat.id) || turnRunning(chat))) this.tell(sub, { type: 'typing' })
    } catch (err) {
      this.log('embed stream start failed', err)
    }
  }

  /** The chat is this embed and visitor's: pushes and spend that name it find their way back, and its streams know their chat. */
  private bind(chatId: string, embedId: string, visitorId: string): void {
    this.refs.set(chatId, { embedId, visitorId })
    for (const sub of this.subs.get(visitorKey(embedId, visitorId)) ?? []) sub.chatId ??= chatId
  }

  private subsOf(chatId: string): Set<Sub> {
    const ref = this.refs.get(chatId)
    return (ref && this.subs.get(visitorKey(ref.embedId, ref.visitorId))) || new Set()
  }

  private tell(sub: Sub, e: VisitorEvent): void {
    sub.chain = sub.chain.then(() => {
      if (sub.dead) return
      try {
        sub.send(e)
      } catch {
        // A connection that cannot be written to is gone; its owner unsubscribes.
        sub.dead = true
      }
    })
  }

  private emitItems(chatId: string, items: readonly ChatItem[], running: boolean = this.running(chatId)): void {
    const subs = this.subsOf(chatId)
    if (subs.size === 0) return
    const visible = visitorItems([...items], this.d.scrub, running)
    for (const sub of subs) {
      for (const item of visible) {
        if (sub.known.has(item.id)) continue
        sub.known.add(item.id)
        this.tell(sub, { type: 'item', item })
      }
    }
  }

  /** A line the server says itself (busy, cap, error), seen on the live streams only: it is not in the chat. */
  private say(chatId: string, text: string): void {
    const item: VisitorItem = { id: this.d.newId(), role: 'agent', text, at: this.d.now() }
    for (const sub of this.subsOf(chatId)) this.tell(sub, { type: 'item', item })
  }

  private running(chatId: string): boolean {
    return this.lanes.has(chatId) || this.inFlight.get(chatId) === true
  }

  private setTyping(chatId: string, on: boolean): void {
    if (this.typing.has(chatId) === on) return
    if (on) this.typing.add(chatId)
    else this.typing.delete(chatId)
    for (const sub of this.subsOf(chatId)) this.tell(sub, { type: on ? 'typing' : 'idle' })
  }

  private onPush(p: ChatPush): void {
    // Before the look-up below: every chat's every push comes through here.
    if (p.kind !== 'items' && p.kind !== 'meta') return
    if (!this.refs.has(p.chatId) || this.subsOf(p.chatId).size === 0) return
    void this.shownPush(p).catch((err: unknown) => this.log('embed push failed', err))
  }

  private async shownPush(p: Extract<ChatPush, { kind: 'items' | 'meta' }>): Promise<void> {
    if (chatSource(await this.d.chatStore.get(p.chatId)) === 'private') return
    if (p.kind === 'items') return this.emitItems(p.chatId, p.items)
    const was = this.inFlight.get(p.chatId) === true
    this.inFlight.set(p.chatId, p.meta.inFlight)
    // A turn the service did not start (the owner's, later) is shown the same way; its own turns are told by their lane.
    if (this.lanes.has(p.chatId) || was === p.meta.inFlight) return
    if (p.meta.inFlight) this.setTyping(p.chatId, true)
    else void this.finish(p.chatId)
  }

  private listen(): void {
    this.unlisten ??= this.d.onPush((p) => {
      try {
        this.onPush(p)
      } catch (err) {
        this.log('embed push failed', err)
      }
    })
  }

  private stopListening(): void {
    this.unlisten?.()
    this.unlisten = null
  }

  /** An embed was saved or removed: a stream whose key, origin or switch no longer holds ends. */
  private embedChanged(e: Embed | null, id: string): void {
    for (const [k, set] of this.subs) {
      for (const sub of set) {
        if (sub.embedId !== id) continue
        if (e && e.enabled && e.publicKey === sub.key && e.origins.includes(sub.origin)) continue
        this.closeSub(sub)
        set.delete(sub)
      }
      if (set.size === 0) this.subs.delete(k)
    }
    if (this.subs.size === 0) this.stopListening()
  }

  private closeSub(sub: Sub): void {
    this.tell(sub, { type: 'closed' })
    // Sends nothing after `closed`, though the chain still has to deliver it.
    sub.chain = sub.chain.then(() => void (sub.dead = true))
  }

  // ---- A chat id's embed

  private async refOf(chatId: string): Promise<{ embedId: string; visitorId: string } | null> {
    const known = this.refs.get(chatId)
    if (known) return known
    const meta = await this.d.chatStore.get(chatId)
    if (!meta?.embed) return null
    const ref = { embedId: meta.embed.embedId, visitorId: meta.embed.visitorId }
    this.refs.set(chatId, ref)
    return ref
  }

  private log(what: string, err: unknown): void {
    // Only the code or the error's kind: an fs error names the data folder, and nothing here may carry a key, id or text.
    const code = (err as { code?: unknown } | null)?.code
    ;(this.d.log ?? ((l: string) => console.error(l)))(
      `${what}: ${typeof code === 'string' ? code : err instanceof Error ? err.name : 'error'}`
    )
  }
}
