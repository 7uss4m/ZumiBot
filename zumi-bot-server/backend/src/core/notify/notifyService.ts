import { isPrivateChat, PRIVATE_REMINDER_BODY } from '@zumibot/shared/privateChat'
import {
  buildPayload,
  slotTag,
  type ChannelNotifyToggles,
  type NotifyClear,
  type NotifyKind,
  type NotifyPayload,
  type NotifyState,
  type RoutineFailure,
  type TurnEnd
} from '@zumibot/shared/notify'
import { displayName } from '@zumibot/shared/agentName'
import { REMINDER_BODY_MAX, type Reminder } from '@zumibot/shared/reminders'
import type { ShiftReportEntry } from '@zumibot/shared/inbox'
import type { ShiftLine } from '@zumibot/shared/nightShift'
import type { RpcEvent } from '@zumibot/shared/rpc'
import type { Routine } from '@zumibot/shared/routines'
import type { ChatMeta, ChatPush, ServerMode } from '@zumibot/shared/types'
import { kindFor, quietBlocks, RateCap } from './decide'
import { buildQuietSummary, quietBody, type QuietChat, type QuietInput, type QuietSummary } from './quietSummary'
import type { DeviceRecord, NotifyStore } from './notifyStore'
import type { Presence } from './presence'
import type { PushOutcome, sendPush } from './pushSender'

/** A filed Night Shift report as a channel shows it: the entry, a line per card that needs the user, and the Inbox link (VPS only). */
export interface NotifyShiftReport {
  entry: ShiftReportEntry
  lines: ShiftLine[]
  url: string | null
}

export type NotifyEvent = Extract<RpcEvent, { event: 'notify:show' | 'notify:clear' }>

/**
 * A paired channel (Telegram, Slack) as one more place notifications go, beside the devices: its own toggles, and the same
 * presence holds, input drops and rate cap as a push.
 */
export interface NotifyTarget {
  id: string // 'channel:telegram': the rate cap's key
  label: string
  /** Its toggles, or null while it can't take one (not paired, or the bot does not run on this machine). */
  toggles(): Promise<ChannelNotifyToggles | null>
  /** A turn in this chat already talks to this channel: its reply, cards and notices went there, so it is not told again. */
  drives(chatId: string): boolean
  send(payload: NotifyPayload): Promise<boolean>
  /** The whole morning report (head, lines, buttons) instead of the title-only notice; a target without it gets the notice. */
  shiftReport?(r: NotifyShiftReport): Promise<boolean>
  /** The whole reminder (text, Late, buttons) instead of the title-only notice; a target without it gets the notice. */
  reminder?(r: Reminder): Promise<boolean>
  /** Whether quiet hours hold this channel's notices; absent = they do. */
  followsQuiet?(): Promise<boolean>
}

/** What the quiet-hours summary reads besides the service's own waiting state. Late: todos and Night Shift come after. */
export interface QuietSources {
  chats(): Promise<QuietChat[]>
  /** Task chats whose card has questions the user has not answered: after a restart `asking` is empty. */
  cardQuestions(): Promise<{ chatId: string; since: number }[]>
  /** Filed Night Shift reports from `since` on that are still new in the Inbox. */
  reports(since: number): Promise<{ id: string; at: number }[]>
  /** The chats of every shift whose report was filed from `since` on (deleted ones too): they stay out of the counts. */
  shiftChats(since: number): Promise<ReadonlySet<string>>
  /** The whole report for a channel that can show it, built as shiftReport's is; null if it can't be. */
  shiftReport(shiftId: string): Promise<NotifyShiftReport | null>
}

export interface NotifyServiceDeps {
  store: NotifyStore
  presence: Presence
  mode: ServerMode
  subject(): string
  chats: { get(id: string): Promise<ChatMeta | null> }
  routines: { get(id: string): Promise<Routine | null> }
  routineOfChat(chatId: string): string | null
  sessionValid(key: string): Promise<boolean>
  sendTo(connId: string, e: NotifyEvent): boolean
  broadcast(e: NotifyEvent): void
  send: (o: Omit<Parameters<typeof sendPush>[0], 'fetch' | 'now' | 'sleep'>) => Promise<{ outcome: PushOutcome; status: number | null }>
  now(): number
  log(line: string): void
  /** Paired channels; read per event, so pairing or a switch applies to the next one. */
  targets?(): NotifyTarget[]
  /** A chat of a Night Shift with no report yet: silent like a muted one. Late: the shift is built after this. */
  inShift?(chatId: string): boolean
  /** The quiet-hours window that is open now, or null (off, or outside it). Late: the zone comes from caps, built after this. */
  quietNow?(): Promise<{ start: number; end: number } | null>
  /** The summary's inputs; absent = no summary. */
  quiet?: QuietSources
}

// Whether quiet hours hold this event: read at most once, however many devices and channels it reaches.
type QuietCheck = () => Promise<boolean>
const neverQuiet: QuietCheck = async () => false

// An event before it becomes each device's payload: the kind a device gets depends on its own toggles.
interface Ev {
  kind: NotifyKind
  chatId: string | null
  agent?: string
  // Taken when the event fires: a held event must keep the slot of the run that raised it.
  routineId: string | null
  cause: RoutineFailure['cause'] | null
  at: number
  inbox?: true // a task card's questions, not an approval card: news while `asking` holds the chat
}

interface View {
  title: string
  agent?: string
  slotRoutine: string | null
  muted?: true
}

/** What a website embed tells the owner (website-embed.md): a visitor's first message, a request for a person, a message while the owner answers, a day cap. */
export type EmbedNotice = 'new' | 'human' | 'message' | 'cap' | 'visitorCap'

// Fixed words: the visitor's own text never goes to a lock screen or a channel. `count` > 1: that many since the last one sent.
const EMBED_NOTICE_TEXT: Record<EmbedNotice, { title: (name: string, count: number) => string; body: string }> = {
  new: {
    title: (n, c) => (c > 1 ? `${n}: ${c} new website chats` : `New website chat: ${n}`),
    body: 'The agent is answering. Open it to read along.'
  },
  human: {
    title: (n, c) => (c > 1 ? `${n}: ${c} visitors asked for a person` : `A visitor asked for a person: ${n}`),
    body: 'Open the chat to answer as the support team.'
  },
  message: { title: (n) => `${n}: new message from a visitor`, body: 'You are answering this chat, so the agent is not.' },
  cap: { title: (n) => `${n} reached its daily cap`, body: 'Visitors are told the assistant is unavailable until tomorrow.' },
  visitorCap: { title: (n) => `A visitor hit their daily limit: ${n}`, body: 'That visitor is held until tomorrow.' }
}
/** A chat the owner is answering tells them at most this often about a visitor's messages. */
export const EMBED_MESSAGE_WINDOW_MS = 120_000
/** New chats, and requests for a person, tell the owner at most this often per embed; the ones between are counted into the next. */
export const EMBED_COALESCE_MS = 300_000
const EMBED_GATES_KEEP = 500

type Slot = 'waiting' | 'chat'
const slotOf = (k: NotifyKind): Slot => (k === 'waiting' ? 'waiting' : 'chat')

const APP_TITLE = 'ZumiBot'
const QUIET_TITLE = 'While you were away'

const clear = (chatId: string, waitingOnly: boolean): NotifyEvent => ({ event: 'notify:clear', payload: { chatId, waitingOnly } })
const clearTag = (tag: string): NotifyEvent => ({
  event: 'notify:clear',
  payload: { chatId: null, waitingOnly: true, tag } satisfies NotifyClear
})

interface RunRef {
  workflowId: string
  runId: string
}

// An errno code is safe to log; a message could carry an endpoint or a title.
const codeOf = (err: unknown): string => {
  const code = (err as { code?: unknown } | null)?.code
  return typeof code === 'string' && /^E[A-Z]+$/.test(code) ? ` (${code})` : ''
}

/** Turns chat, turn, routine and session events into notifications per device. Nothing here throws back to its caller. */
export class NotifyService {
  private readonly pending = new Map<string, number>()
  // Task chats whose agent's last turn put questions on its card: waiting on the user until the chat's next turn starts.
  private readonly asking = new Set<string>()
  // When each chat in pending or asking began to wait: the summary's click opens the oldest.
  private readonly waitingSince = new Map<string, number>()
  // Events held back while someone looked at the chat: per chat and slot, latest only.
  private readonly held = new Map<string, Map<Slot, Ev>>()
  private readonly rate: RateCap
  // `notice:embed` (new, human) or `message:chat` -> when it last told the owner, and how many it held back since. Pruned when large.
  private readonly embedGates = new Map<string, { at: number; held: number }>()
  // Concurrent events for one expired session must send one paused push, not one each.
  private readonly pausing = new Set<string>()

  constructor(private readonly d: NotifyServiceDeps) {
    this.rate = new RateCap(() => d.now())
  }

  chatPush(p: ChatPush): void {
    this.run('approvals', async () => {
      // A task chat's next turn starts only once the user answered (or wrote back) from its card: no longer waiting.
      if (p.kind === 'meta' && p.meta.inFlight && this.asking.delete(p.chatId)) {
        this.settleSince(p.chatId)
        this.held.get(p.chatId)?.delete('waiting')
        if (!this.pending.has(p.chatId)) this.d.broadcast(clear(p.chatId, true))
        return
      }
      // An asked chat's approval card shows on the asking chat's row; the user is not told twice.
      if (p.kind !== 'approvals' || p.asked) return
      const { chatId, pending } = p
      const prev = this.pending.get(chatId) ?? 0
      if (pending > 0) this.pending.set(chatId, pending)
      else this.pending.delete(chatId)
      if (pending > 0) this.markSince(chatId)
      else this.settleSince(chatId)
      if (pending > prev) {
        const agent = p.agent
        await this.emit({ kind: 'waiting', chatId, agent, routineId: this.d.routineOfChat(chatId), cause: null })
      } else if (pending <= 0 && prev > 0) {
        this.held.get(chatId)?.delete('waiting')
        this.d.broadcast(clear(chatId, true))
      }
    })
  }

  turnEnded(e: TurnEnd): void {
    this.run('turn end', async () => {
      // B's answer goes back to A; nobody is waiting on the asked chat itself.
      // An Agent step's reply goes to its workflow run, which reports for itself.
      // A council's member turn is a step of one round: roundEnded tells the user once, when the final answer is in.
      if (e.proof || e.outcome === 'stopped' || e.asked || e.workflow || e.council) return
      const routineId = this.d.routineOfChat(e.chatId)
      // A reply that ends on questions for the card is one waiting notice (its click opens the Inbox), not a reply.
      if (e.outcome === 'ok' && e.cardQuestions) {
        this.asking.add(e.chatId)
        this.markSince(e.chatId)
        await this.emit({ kind: 'waiting', chatId: e.chatId, agent: e.agent, routineId, cause: null, inbox: true })
        return
      }
      // A routine's errored turn is reported once, as the routine failure that follows.
      if (e.outcome === 'error' && routineId !== null) return
      await this.emit({ kind: e.outcome === 'ok' ? 'replied' : 'error', chatId: e.chatId, agent: e.agent, routineId, cause: null })
    })
  }

  /** A council round that ended with its final answer (ok) or an error; a Stop or Pause never reaches here. One per round. */
  roundEnded(e: { chatId: string; outcome: 'ok' | 'error' }): void {
    this.run('round end', async () => {
      await this.emit({ kind: e.outcome === 'ok' ? 'replied' : 'error', chatId: e.chatId, agent: 'council', routineId: null, cause: null })
    })
  }

  routineFailed(e: RoutineFailure): void {
    this.run('routine failure', async () => {
      if (e.cause === 'user' || e.cause === 'restart') return
      await this.emit({ kind: 'routine-failed', chatId: e.chatId, routineId: e.routineId, cause: e.cause })
    })
  }

  /**
   * A Night Shift filed its morning report: a device or channel with the `nightShift` toggle on gets its title and headline
   * (counts and cost, never card titles); a click opens the report in the Inbox. No chat to look at, so presence never holds it.
   * A channel that can show the whole report gets it instead (`report` builds it, only when one asks, and once); if it can't
   * be built, that channel gets the notice.
   */
  shiftReport(o: { shiftId: string; title: string; body: string; report?: () => Promise<NotifyShiftReport | null> }): void {
    this.run('shift report', async () => {
      const at = this.d.now()
      const make = (): NotifyPayload =>
        buildPayload({ kind: 'shift', tag: `shift:${o.shiftId}`, chatId: null, title: o.title, at, body: o.body, message: o.shiftId })
      const quiet = this.quietCheck()
      const devices = await this.d.store.devices()
      await Promise.all(
        devices.map(async (dev) => {
          if (!dev.toggles.nightShift) return
          await this.deliverTo(dev, make(), true, quiet).catch((err) => this.fail(dev, err))
        })
      )
      let built: Promise<NotifyShiftReport | null> | null = null
      const report = (): Promise<NotifyShiftReport | null> => (built ??= o.report ? o.report().catch(() => null) : Promise.resolve(null))
      await this.toTargets(
        'shift',
        () => make(),
        null,
        async (t, payload) => {
          const r = t.shiftReport ? await report() : null
          return r && t.shiftReport ? t.shiftReport(r) : t.send(payload)
        },
        quiet
      )
    })
  }

  /**
   * A reminder came due: a device or channel with the `reminders` toggle on gets its text (cut short), a click opens its chat
   * or card, else the Inbox. The user set it for this moment, so presence never holds it; the rate cap still applies.
   */
  reminder(r: Reminder): void {
    this.run('reminder', async () => {
      const at = this.d.now()
      const chatId = r.target.kind === 'chat' ? r.target.chatId : null
      const chat = chatId === null ? null : await this.d.chats.get(chatId)
      // The mark on the reminder outlives a deleted chat; the chat's own covers one that turned private later.
      const privateChat = r.private === true || isPrivateChat(chat)
      const card = r.target.kind === 'card' ? r.target.id : undefined
      const make = (): NotifyPayload =>
        buildPayload({
          kind: 'reminder',
          tag: `reminder:${r.id}`,
          chatId,
          title: r.late ? '⏰ Reminder (late)' : '⏰ Reminder',
          at,
          body: privateChat ? PRIVATE_REMINDER_BODY : r.text.slice(0, REMINDER_BODY_MAX),
          ...(card !== undefined ? { card } : chatId === null ? { inbox: true as const } : {})
        })
      const devices = await this.d.store.devices()
      await Promise.all(
        devices.map(async (dev) => {
          if (!dev.toggles.reminders) return
          await this.deliverTo(dev, make(), true, neverQuiet).catch((err) => this.fail(dev, err))
        })
      )
      await this.toTargets(
        'reminder',
        () => make(),
        null,
        (t, payload) => (!privateChat && t.reminder ? t.reminder(r) : t.send(payload)),
        neverQuiet
      )
    })
  }

  /**
   * What the twin answered since its last report: a device or channel with the `twinReport` toggle on gets it, a click opens
   * Settings › Your twin. The user picked the hour, so neither presence nor quiet hours hold it; the rate cap still applies.
   */
  twinReport(o: { title: string; body: string }): void {
    this.run('twin report', async () => {
      const at = this.d.now()
      const make = (): NotifyPayload =>
        buildPayload({ kind: 'twin-report', tag: `twin-report:${at}`, chatId: null, title: o.title, at, body: o.body })
      const devices = await this.d.store.devices()
      await Promise.all(
        devices.map(async (dev) => {
          if (!dev.toggles.twinReport) return
          await this.deliverTo(dev, make(), true, neverQuiet).catch((err) => this.fail(dev, err))
        })
      )
      await this.toTargets('twin-report', () => make())
    })
  }

  workflowWaiting(o: RunRef & { name: string }): void {
    this.run('workflow waiting', () => this.toRun('waiting', o, `${o.name} needs your approval`))
  }

  workflowWaitingCleared(runId: string): void {
    this.run('workflow clear', async () => {
      this.d.broadcast(clearTag(slotTag({ kind: 'waiting', chatId: null, routineId: null, runId })))
    })
  }

  workflowFailed(o: RunRef & { name: string }): void {
    this.run('workflow failure', () => this.toRun('routine-failed', o, o.name))
  }

  // The Notify step is the one place a notification carries content, so it ignores the toggles; the rate cap still holds.
  workflowMessage(o: RunRef & { title: string; body?: string; messageId?: string }): void {
    this.run('workflow message', () => this.toRun('workflow', o, o.title, o.body, o.messageId))
  }

  /**
   * A spend cap was reached and paused what it covers. Under the "needs you" toggle, since going on is the user's call; not
   * while someone has the chat on screen, where its notice already says so. Its body carries amounts only.
   */
  spendCap(o: { title: string; body: string; chatId: string | null; run?: RunRef; tag: string }): void {
    this.run('spend cap', async () => {
      if (o.chatId !== null && this.d.presence.lookingAt(o.chatId)) return
      const chat = o.chatId === null ? null : await this.d.chats.get(o.chatId)
      if (chat?.muted) return
      // The body holds amounts only; the title is the chat's own words.
      if (chat && isPrivateChat(chat)) o = { ...o, title: displayName(chat.agentName) }
      if (o.chatId !== null && this.d.inShift?.(o.chatId)) return // the shift's own notice has no chat and goes out
      const at = this.d.now()
      const quiet = this.quietCheck()
      const devices = await this.d.store.devices()
      await Promise.all(
        devices.map(async (dev) => {
          if (!dev.toggles.waiting) return
          const payload = buildPayload({
            kind: 'spend-cap',
            tag: o.tag,
            chatId: o.chatId,
            title: o.title,
            at,
            body: o.body,
            ...(o.run ? { run: o.run } : {})
          })
          await this.deliverTo(dev, payload, true, quiet).catch((err) => this.fail(dev, err))
        })
      )
      await this.toTargets(
        'waiting',
        (t) =>
          o.chatId !== null && t.drives(o.chatId)
            ? null
            : buildPayload({
                kind: 'spend-cap',
                tag: o.tag,
                chatId: o.chatId,
                title: o.title,
                at,
                body: o.body,
                ...(o.run ? { run: o.run } : {})
              }),
        null,
        undefined,
        quiet
      )
    })
  }

  /**
   * A shared Mini-App's links were paused because new data looked like a secret. Under the "needs you" toggle (going on is the
   * owner's call); no chat, so no presence check. Title and body are fixed text with the app's title, never the data.
   */
  miniAppShare(o: { title: string; body: string; tag: string }): void {
    this.run('mini-app share', async () => {
      const at = this.d.now()
      const quiet = this.quietCheck()
      const make = (): NotifyPayload => buildPayload({ kind: 'miniapp-share', tag: o.tag, chatId: null, title: o.title, at, body: o.body })
      const devices = await this.d.store.devices()
      await Promise.all(
        devices.map(async (dev) => {
          if (!dev.toggles.waiting) return
          await this.deliverTo(dev, make(), true, quiet).catch((err) => this.fail(dev, err))
        })
      )
      await this.toTargets('waiting', () => make(), null, undefined, quiet)
    })
  }

  /**
   * A website visitor's chat needs the owner. Under the "needs you" toggle (a visitor waiting for an answer is the same kind of
   * news), with the embed's name and a fixed line: never the visitor's words. A click opens the chat; a day cap has none. Not for a
   * chat someone has on screen, a muted one or a gone one. A visitor's message in a chat the owner answers tells once per
   * EMBED_MESSAGE_WINDOW_MS per chat, and a muted or watched chat does not start the window.
   */
  embedNotice(o: { notice: EmbedNotice; embedId: string; embedName: string; chatId: string | null }): void {
    this.run('website notice', async () => {
      const { chatId } = o
      if (chatId !== null) {
        if (this.d.presence.lookingAt(chatId)) return
        const chat = await this.d.chats.get(chatId)
        if (!chat || chat.muted) return
        if (this.d.inShift?.(chatId)) return
      }
      const now = this.d.now()
      // New chats and person requests coalesce per embed, a visitor's messages per chat; a cap has its own daily gate (EmbedService).
      const capNotice = o.notice === 'cap' || o.notice === 'visitorCap'
      const gateKey = capNotice
        ? null
        : o.notice === 'message'
          ? chatId !== null
            ? `message:${chatId}`
            : null
          : `${o.notice}:${o.embedId}`
      const windowMs = o.notice === 'message' ? EMBED_MESSAGE_WINDOW_MS : EMBED_COALESCE_MS
      const prev = gateKey === null ? undefined : this.embedGates.get(gateKey)
      let count = 1
      if (gateKey !== null) {
        if (prev && now - prev.at < windowMs) {
          prev.held++
          return
        }
        count += prev?.held ?? 0
        // Taken now, so two notices at once make one push; given back below if nothing went out.
        this.embedGates.set(gateKey, { at: now, held: 0 })
        if (this.embedGates.size > EMBED_GATES_KEEP) {
          for (const [k, g] of this.embedGates) if (now - g.at >= EMBED_COALESCE_MS) this.embedGates.delete(k)
        }
      }
      const text = EMBED_NOTICE_TEXT[o.notice]
      // A chat's own slot, so the notices of one chat replace each other; a cap is the embed's.
      const tag = chatId !== null ? slotTag({ kind: 'embed', chatId, routineId: null }) : `embed:${o.embedId}:${o.notice}`
      const make = (): NotifyPayload =>
        buildPayload({ kind: 'embed', tag, chatId, title: text.title(o.embedName, count), at: now, body: text.body })
      let told = false
      try {
        const quiet = this.quietCheck()
        const devices = await this.d.store.devices()
        await Promise.all(
          devices.map(async (dev) => {
            if (!dev.toggles.waiting) return
            if (await this.deliverTo(dev, make(), true, quiet).catch((err) => (this.fail(dev, err), false))) told = true
          })
        )
        await this.toTargets(
          'waiting',
          () => make(),
          null,
          async (t, payload) => {
            const ok = await t.send(payload)
            if (ok) told = true
            return ok
          },
          quiet
        )
      } finally {
        // A throw (the device list, a send) gives the window back too, as nothing going out does: this one still counts.
        if (!told && gateKey !== null)
          this.embedGates.set(gateKey, { at: Number.NEGATIVE_INFINITY, held: count + (this.embedGates.get(gateKey)?.held ?? 0) })
      }
    })
  }

  /**
   * Quiet hours ended: one summary of what is still unhandled to each device and channel that follows them, counts only
   * (each zeroed where that one's toggle is off), never held by quiet hours. A channel that can show the whole shift report
   * gets it, built live, then the other counts. The caller stamps the window first, so this runs once per window.
   */
  /** Chats waiting on the user now (approvals and card questions held in memory), each with when it began; `fallback` when unknown. */
  waitingNow(fallback: number): { chatId: string; since: number }[] {
    return [...new Set([...this.pending.keys(), ...this.asking])].map((chatId) => ({
      chatId,
      since: this.waitingSince.get(chatId) ?? fallback
    }))
  }

  quietEnded(window: { start: number; end: number }): void {
    this.run('quiet summary', async () => {
      const src = this.d.quiet
      if (!src) return
      const at = this.d.now()
      const live = this.waitingNow(window.start)
      const [chats, cards, reports, filedShiftChats] = await Promise.all([
        src.chats(),
        src.cardQuestions(),
        src.reports(window.start),
        src.shiftChats(window.start)
      ])
      const base: Omit<QuietInput, 'toggles'> = {
        window,
        waiting: [...live, ...cards],
        chats,
        inShift: (id) => this.d.inShift?.(id) ?? false,
        filedShiftChats,
        reports
      }
      const make = (s: QuietSummary): NotifyPayload =>
        buildPayload({
          kind: 'quiet',
          tag: `quiet:${window.end}`,
          chatId: s.target && 'chatId' in s.target ? s.target.chatId : null,
          title: QUIET_TITLE,
          at,
          body: quietBody(s),
          ...(s.target && 'report' in s.target ? { message: s.target.report } : {})
        })
      const devices = await this.d.store.devices()
      await Promise.all(
        devices.map(async (dev) => {
          // A device that does not follow quiet hours was told everything as it happened.
          if (dev.quietHours === false) return
          const s = buildQuietSummary({ ...base, toggles: dev.toggles })
          if (!s) return
          await this.deliverTo(dev, make(s), true, neverQuiet).catch((err) => this.fail(dev, err))
        })
      )
      let built: Promise<NotifyShiftReport | null> | null = null
      const report = (id: string): Promise<NotifyShiftReport | null> => (built ??= src.shiftReport(id).catch(() => null))
      await Promise.all(
        (this.d.targets?.() ?? []).map(async (t) => {
          try {
            const toggles = await t.toggles()
            if (!toggles || !(await (t.followsQuiet?.() ?? true))) return
            const s = buildQuietSummary({ ...base, toggles })
            if (!s) return
            if (!this.rate.allow(t.id, 'quiet')) return void this.safeLog(`notify: rate cap dropped a quiet notification for "${t.label}"`)
            const full = s.report !== null && t.shiftReport ? await report(s.report) : null
            if (!full || !t.shiftReport) return void (await t.send(make(s)))
            await t.shiftReport(full)
            // The rest of the summary, without the report line the full report replaced.
            const rest = buildQuietSummary({ ...base, toggles: { ...toggles, nightShift: false } })
            if (rest) await t.send(make(rest))
          } catch (err) {
            this.safeLog(`notify: "${t.label}" failed${codeOf(err)}`)
          }
        })
      )
    })
  }

  chatRemoved(chatId: string): void {
    this.run('chat removal', async () => {
      this.pending.delete(chatId)
      this.asking.delete(chatId)
      this.waitingSince.delete(chatId)
      this.held.delete(chatId)
      this.d.broadcast(clear(chatId, false))
    })
  }

  sessionEnded(key: string | 'all'): void {
    this.run('session end', async () => {
      if (this.d.mode !== 'vps') return
      const bound = (await this.d.store.devices()).filter((r) => r.push && !r.push.paused && (key === 'all' || r.push.sessionKey === key))
      await Promise.all(bound.map((r) => this.pause(r, r.push!).catch((err) => this.fail(r, err))))
    })
  }

  started(chatId: string): void {
    this.run('look start', async () => {
      this.held.delete(chatId)
      this.d.broadcast(clear(chatId, false))
    })
  }

  stopped(chatId: string): void {
    this.run('held events', async () => {
      const slots = this.held.get(chatId)
      if (!slots) return
      this.held.delete(chatId)
      // Input after the event means the user saw it on screen.
      const due = [...slots.values()].filter((ev) => !this.d.presence.inputSince(chatId, ev.at))
      // Stamped now: the chat's lookedAt was just stamped too, and an older at would read as already seen.
      const at = this.d.now()
      await Promise.all(due.map((ev) => this.deliver({ ...ev, at })))
    })
  }

  async test(deviceId: string): Promise<'sent' | 'none'> {
    try {
      const dev = await this.d.store.get(deviceId)
      if (!dev) return 'none'
      const payload = buildPayload({
        kind: 'test',
        tag: slotTag({ kind: 'test', chatId: null, routineId: null }),
        chatId: null,
        title: APP_TITLE,
        at: this.d.now()
      })
      return (await this.deliverTo(dev, payload, false, neverQuiet)) ? 'sent' : 'none'
    } catch (err) {
      this.safeLog(`notify: test failed${codeOf(err)}`)
      return 'none'
    }
  }

  state(): NotifyState {
    // A card's questions keep its notification as an approval card would: a page load must not close it as settled.
    const pending = Object.fromEntries(this.pending)
    for (const chatId of this.asking) pending[chatId] = Math.max(pending[chatId] ?? 0, 1)
    try {
      return { pending, lookedAt: this.d.presence.lookedAt() }
    } catch {
      return { pending, lookedAt: {} }
    }
  }

  private markSince(chatId: string): void {
    if (!this.waitingSince.has(chatId)) this.waitingSince.set(chatId, this.d.now())
  }

  private settleSince(chatId: string): void {
    if (!this.pending.has(chatId) && !this.asking.has(chatId)) this.waitingSince.delete(chatId)
  }

  private run(what: string, work: () => Promise<void>): void {
    // The sync part of work (counts, held events) runs now; only the awaits come later.
    void (async () => work())().catch((err) => this.safeLog(`notify: ${what} failed${codeOf(err)}`))
  }

  private safeLog(line: string): void {
    try {
      this.d.log(line)
    } catch {
      // A broken logger must not turn into an unhandled rejection.
    }
  }

  private fail(dev: DeviceRecord, err: unknown): void {
    this.safeLog(
      dev.channel === 'push' ? `push to "${dev.label}" failed: error${codeOf(err)}` : `notify: "${dev.label}" failed${codeOf(err)}`
    )
  }

  // A run has no chat to look at, so presence never holds these.
  private async toRun(kind: NotifyKind | 'workflow', o: RunRef, title: string, body?: string, messageId?: string): Promise<void> {
    const at = this.d.now()
    const quiet = this.quietCheck()
    const devices = await this.d.store.devices()
    await Promise.all(
      devices.map(async (dev) => {
        const k = kind === 'workflow' ? kind : kindFor(dev.toggles, kind, null)
        if (!k) return
        const tag = slotTag({ kind: k, chatId: null, routineId: null, runId: o.runId })
        const payload = buildPayload({
          kind: k,
          tag,
          chatId: null,
          title,
          at,
          run: { workflowId: o.workflowId, runId: o.runId },
          ...(body !== undefined ? { body } : {}),
          ...(messageId !== undefined ? { message: messageId } : {})
        })
        await this.deliverTo(dev, payload, true, quiet).catch((err) => this.fail(dev, err))
      })
    )
    // A run has no chat that talks to a channel, so a channel is never skipped here; a Notify step obeys its own toggle there.
    await this.toTargets(
      kind === 'workflow' ? 'workflow' : kind,
      (_t, k) => {
        const tag = slotTag({ kind: k, chatId: null, routineId: null, runId: o.runId })
        return buildPayload({
          kind: k,
          tag,
          chatId: null,
          title,
          at,
          run: { workflowId: o.workflowId, runId: o.runId },
          ...(body !== undefined ? { body } : {}),
          ...(messageId !== undefined ? { message: messageId } : {})
        })
      },
      null,
      undefined,
      quiet
    )
  }

  /**
   * Each paired channel whose toggle allows `kind`: `make` builds its payload, or null to skip it. Never throws; a failed send
   * is logged with the channel's name only.
   */
  private async toTargets(
    kind: NotifyKind | 'workflow' | 'shift' | 'reminder' | 'twin-report',
    make: (t: NotifyTarget, k: NotifyPayload['kind']) => NotifyPayload | null,
    cause: RoutineFailure['cause'] | null = null,
    deliver: (t: NotifyTarget, payload: NotifyPayload) => Promise<boolean> = (t, payload) => t.send(payload),
    quiet: QuietCheck = neverQuiet
  ): Promise<void> {
    const targets = this.d.targets?.() ?? []
    await Promise.all(
      targets.map(async (t) => {
        try {
          const toggles = await t.toggles()
          if (!toggles) return
          const k =
            kind === 'workflow'
              ? toggles.workflow
                ? 'workflow'
                : null
              : kind === 'shift'
                ? toggles.nightShift
                  ? 'shift'
                  : null
                : kind === 'reminder'
                  ? toggles.reminders
                    ? 'reminder'
                    : null
                  : kind === 'twin-report'
                    ? toggles.twinReport
                      ? 'twin-report'
                      : null
                    : kindFor(toggles, kind, cause)
          if (!k) return
          const payload = make(t, k)
          if (!payload) return
          // Before the rate cap, so a held notice does not use up the channel's budget.
          if (quietBlocks(payload.kind) && (await (t.followsQuiet?.() ?? true)) && (await quiet())) return
          if (!this.rate.allow(t.id, payload.kind))
            return void this.safeLog(`notify: rate cap dropped a ${payload.kind} notification for "${t.label}"`)
          await deliver(t, payload)
        } catch (err) {
          this.safeLog(`notify: "${t.label}" failed${codeOf(err)}`)
        }
      })
    )
  }

  private async emit(e: Omit<Ev, 'at'>): Promise<void> {
    const ev: Ev = { ...e, at: this.d.now() }
    // Dropped at raise time: held for a viewer, the event could be released after the shift's report was filed.
    if (ev.chatId !== null && this.d.inShift?.(ev.chatId)) return
    // Someone has the chat on screen: no device buzzes now; held until they look away.
    if (ev.chatId !== null && this.d.presence.lookingAt(ev.chatId)) {
      const slots = this.held.get(ev.chatId) ?? new Map<Slot, Ev>()
      slots.set(slotOf(ev.kind), ev)
      this.held.set(ev.chatId, slots)
      return
    }
    await this.deliver(ev)
  }

  private async deliver(ev: Ev): Promise<void> {
    const view = await this.view(ev)
    if (!view) return
    // Muted: delivery only. pending/asking and the in-app signals are untouched, so unmuting re-sends nothing.
    if (view.muted) return
    if (ev.chatId !== null && this.d.inShift?.(ev.chatId)) return // a Night Shift chat is silent the same way
    // Answered while the title was built (or while held): no longer news.
    if (ev.kind === 'waiting' && ev.chatId !== null && !(ev.inbox ? this.asking.has(ev.chatId) : this.pending.has(ev.chatId))) return
    const quiet = this.quietCheck()
    const devices = await this.d.store.devices()
    await Promise.all(devices.map((dev) => this.toDevice(dev, ev, view, quiet).catch((err) => this.fail(dev, err))))
    // A chat whose turn talks to a channel already told it (the reply, the card, the error): not told twice.
    await this.toTargets(
      ev.kind,
      (t, k) => {
        if (ev.chatId !== null && t.drives(ev.chatId)) return null
        const tag = slotTag({ kind: k, chatId: ev.chatId, routineId: view.slotRoutine })
        return buildPayload({
          kind: k,
          tag,
          chatId: ev.chatId,
          title: view.title,
          agent: view.agent,
          at: ev.at,
          ...(ev.inbox ? { inbox: true as const } : {})
        })
      },
      ev.cause,
      undefined,
      quiet
    )
  }

  // Null drops the event: its chat (or, with no chat, its routine) is gone.
  private async view(ev: Ev): Promise<View | null> {
    const routine = ev.routineId !== null ? await this.d.routines.get(ev.routineId) : null
    if (ev.chatId === null) return routine ? { title: routine.name, slotRoutine: routine.id } : null
    const chat = await this.d.chats.get(ev.chatId)
    if (!chat) return null
    // A website visitor's replies and errors are not news: public traffic must not fill the owner's lock screen. embedNotice says what is.
    if (chat.embed) return null
    const agent = ev.agent || chat.agentName || undefined
    // A routine that opens a new chat per run owns the slot; one that runs in an existing chat does not.
    const perRun = routine !== null && (routine.target.kind === 'new-chat' || routine.target.kind === 'new-group')
    return {
      title: isPrivateChat(chat)
        ? (agent && displayName(agent)) || APP_TITLE
        : chat.title || (agent && displayName(agent)) || routine?.name || APP_TITLE,
      agent,
      slotRoutine: perRun ? routine.id : null,
      ...(chat.muted ? { muted: true as const } : {})
    }
  }

  private async toDevice(dev: DeviceRecord, ev: Ev, view: View, quiet: QuietCheck): Promise<void> {
    const kind = kindFor(dev.toggles, ev.kind, ev.cause)
    if (!kind) return
    const tag = slotTag({ kind, chatId: ev.chatId, routineId: view.slotRoutine })
    await this.deliverTo(
      dev,
      buildPayload({
        kind,
        tag,
        chatId: ev.chatId,
        title: view.title,
        agent: view.agent,
        at: ev.at,
        ...(ev.inbox ? { inbox: true as const } : {})
      }),
      true,
      quiet
    )
  }

  // True only when the shell's socket or the push service took it.
  private async deliverTo(dev: DeviceRecord, payload: NotifyPayload, capped: boolean, quiet: QuietCheck): Promise<boolean> {
    // First: a held notice must not use the rate cap's budget or wake an expired session's pause.
    if (quietBlocks(payload.kind) && dev.quietHours !== false && (await quiet())) return false
    if (dev.channel === 'desktop') {
      const conns = this.d.presence.connsOf(dev.id)
      const newest = conns[conns.length - 1]
      // One notify:show per device: during a reconnect overlap the newest socket is the live one.
      if (newest === undefined || (capped && !this.allow(dev, payload))) return false
      return this.d.sendTo(newest, { event: 'notify:show', payload })
    }
    const push = dev.push
    if (this.d.mode !== 'vps' || !push || push.paused || this.pausing.has(dev.id)) return false
    // Expiry is noticed here, at the device's next event.
    if (!(await this.d.sessionValid(push.sessionKey))) {
      await this.pause(dev, push)
      return false
    }
    if (capped && !this.allow(dev, payload)) return false
    return (await this.push(dev, payload)) === 'sent'
  }

  // Memoized per event. A failed read is "not quiet": a notice may arrive late at night, but is never lost to a bad file.
  private quietCheck(): QuietCheck {
    let p: Promise<boolean> | null = null
    return () => (p ??= this.inQuiet())
  }

  private async inQuiet(): Promise<boolean> {
    if (!this.d.quietNow) return false
    try {
      return (await this.d.quietNow()) !== null
    } catch (err) {
      this.safeLog(`notify: quiet hours read failed${codeOf(err)}`)
      return false
    }
  }

  private allow(dev: DeviceRecord, payload: NotifyPayload): boolean {
    if (this.rate.allow(dev.id, payload.kind)) return true
    this.safeLog(`notify: rate cap dropped a ${payload.kind} notification for "${dev.label}"`)
    return false
  }

  // One last push with no chat and no title, then nothing more until the device signs in again.
  // `was` is the binding whose session ended: a device signed in again meanwhile is left alone.
  private async pause(dev: DeviceRecord, was: { sessionKey: string; endpoint: string }): Promise<void> {
    if (this.d.mode !== 'vps' || this.pausing.has(dev.id)) return
    this.pausing.add(dev.id)
    const same = (p: DeviceRecord['push']): boolean => !!p && p.sessionKey === was.sessionKey && p.endpoint === was.endpoint
    try {
      // Re-read: another event may have paused or rebound it since this one listed the devices.
      const cur = await this.d.store.get(dev.id)
      if (!cur?.push || cur.push.paused || !same(cur.push)) return
      const at = this.d.now()
      await this.push(
        cur,
        buildPayload({
          kind: 'paused',
          tag: slotTag({ kind: 'paused', chatId: null, routineId: null }),
          chatId: null,
          title: APP_TITLE,
          at
        })
      )
      await this.d.store.patch(dev.id, (r) => (r.push && same(r.push) ? { ...r, push: { ...r.push, paused: true } } : r))
    } finally {
      this.pausing.delete(dev.id)
    }
  }

  private async push(dev: DeviceRecord, payload: NotifyPayload): Promise<PushOutcome> {
    const binding = dev.push
    if (!binding) return 'failed'
    const vapid = await this.d.store.vapid()
    const target = { endpoint: binding.endpoint, p256dh: binding.p256dh, auth: binding.auth }
    const { outcome, status } = await this.d.send({ target, payload, vapid, subject: this.d.subject() })
    if (outcome === 'sent') return outcome
    this.safeLog(`push to "${dev.label}" failed: ${status ?? 'error'}`)
    if (outcome !== 'gone') return outcome
    // Only the subscription that failed: the device may have subscribed again meanwhile.
    await this.d.store.patch(dev.id, (r) => {
      if (r.push?.endpoint !== binding.endpoint) return r
      const { push: _gone, ...rest } = r
      return rest
    })
    return outcome
  }
}
