import type { AutopilotShiftLine } from '@zumibot/shared/inbox'
import {
  REPORT_GRACE_MS,
  START_NOW_MS,
  currentWindow,
  nextWindowStart,
  parseNightShiftSettings,
  queuedCards,
  shiftChatIds,
  shiftHold,
  shiftOutcome,
  shiftHeadline,
  shiftTitle,
  slotsNeeded,
  stayAwake,
  summarize,
  type NightShiftSettings,
  type NightShiftView,
  type ShiftCard,
  type ShiftRecord,
  type ShiftOutcome
} from '@zumibot/shared/nightShift'
import { STRIP_AFTER_MS, type ShiftReportCard, type ShiftReportEntry } from '@zumibot/shared/inbox'
import type { TurnEnd } from '@zumibot/shared/notify'
import { raisedLimit, reached } from '@zumibot/shared/spendCaps'
import { agentAssignee, attemptsRunning, statusOf, type TodoItem, type TodoShift } from '@zumibot/shared/todos'
import type { ChatMeta, ChatPr } from '@zumibot/shared/types'
import type { BoardWork } from '../../rpc/handlers'
import type { ShiftCapRef } from '../caps/spendCaps'
import type { PullRequests } from '../github/pullRequests'
import type { SubmitVia } from '../todos/taskCards'
import { MESSAGE_NOT_FOUND, TOO_LATE } from '../workflows/workflowMessages'
import type { NightShiftStore } from './nightShiftStore'
import { ShiftPrs, sentence } from './shiftPrs'

export interface NightShiftDeps {
  store: NightShiftStore
  /**
   * This server's board is its hub's (docs/architecture/hub.md): no shift opens here and an open one starts no card (its
   * own board is frozen); the hub runs the shifts. A shift already open still closes and files.
   */
  paused?(): boolean
  /** The board's live items. */
  items(): Promise<TodoItem[]>
  work(): BoardWork
  /** The card's shift mark (null clears it). */
  markShift(id: string, s: TodoShift | null): Promise<void>
  chat(id: string): Promise<ChatMeta | null>
  isRunning(chatId: string): boolean
  /** Pending approval cards by chat. */
  pending(): Record<string, number>
  /** Whether any chat waits on a usage limit. */
  anyLimitWait(): Promise<boolean>
  /** Which of these agents are past their daily cap today. */
  tripped(agents: readonly string[]): Promise<ReadonlySet<string>>
  givable(): Promise<ReadonlySet<string>>
  /** What the shift's chats cost (SpendCaps.shiftSpent). */
  spent(ref: ShiftCapRef): number
  resume(chatId: string): Promise<void>
  /** The PR steps of a shift card (shiftPrs.ts): only these four calls are ever made. */
  prs: Pick<PullRequests, 'draftPr' | 'createPr' | 'pushBranch' | 'sendCheck'>
  /** Arms the PR watcher (`PrWatcher.watch`). */
  watch(meta: ChatMeta, o: { graceMs: number }): void
  /** A message of the shift's own into a chat, through the queue. Resolves when its turn ends. */
  submit(chatId: string, text: string, via: SubmitVia): Promise<unknown>
  timeZone(): Promise<string>
  /** A report was filed. */
  filed(r: ShiftRecord): void
  /** A shift opened (its window, or Start now): Autopilot starts the runs queued for the night. */
  opened?(r: ShiftRecord): void
  /** The Autopilot runs a shift started, as its report lists them. */
  autopilotLines?(shiftId: string): AutopilotShiftLine[]
  /** Anything the panel shows changed. */
  changed(): void
  now(): number
  newId(): string
  setTimer(fn: () => void, ms: number): { clear(): void }
  log(what: string, e: unknown): void
}

const TICK_MS = 60_000
const MESSAGES_KEPT = 20
const TIMER_MAX = 2 ** 31 - 1
const RUNNING_STATUS = new Set(['todo', 'progress'])

// A shift counts when it recorded a card, a skipped one too: "couldn't start" is news. One that saw nothing leaves no report.
const chatsOf = (r: ShiftRecord): Set<string> => new Set(r.cards.flatMap((c) => c.chatIds))
const agentsOf = (i: TodoItem): string[] => (i.nightAttempts ? i.nightAttempts.agents : agentAssignee(i) ? [agentAssignee(i)!] : [])

/**
 * Night Shift (see docs/architecture/night-shift.md): opens a shift in the window, starts the prioritised cards within the
 * slots, budget and limits, closes it at the end and files the record. Everything runs on one promise queue, so a tick, a
 * save and a Stop never interleave. Its timer wakes at the next window start, else every minute while a shift runs or
 * waits to be filed.
 */
export class NightShift {
  private queue: Promise<unknown> = Promise.resolve()
  private timer: { clear(): void } | null = null
  private stopped = false
  // Message ids of the shift's sends by shift id, set the moment each is made: SpendCaps asks `isShiftMessage` at the turn's
  // start, before the start call that made the message has returned and the ShiftCard is stored.
  private readonly sent = new Map<string, string>()
  // The chat each shift message reached, by chat id: known when SpendCaps asks at the turn's start, so `inShift` covers a
  // chat before its ShiftCard stores it. Memory only: a restart ends the turn, and the stored card has the chat by then.
  private readonly sentTo = new Map<string, string>()

  private readonly prs: ShiftPrs

  constructor(private readonly d: NightShiftDeps) {
    this.prs = new ShiftPrs({
      store: d.store,
      items: () => d.items(),
      chat: (id) => d.chat(id),
      prs: d.prs,
      watch: (meta, o) => d.watch(meta, o),
      submit: (chatId, text, via) => d.submit(chatId, text, via),
      via: (shiftId, ids) => this.sendOf(shiftId, ids),
      changed: () => d.changed(),
      log: (what, e) => d.log(what, e)
    })
  }

  /** Recovers a shift left open by the last run: past its end it is closed and filed, else it goes on with the same id. */
  async start(): Promise<void> {
    this.stopped = false
    await this.run(() => this.step())
  }

  stop(): void {
    this.stopped = true
    this.timer?.clear()
    this.timer = null
  }

  tick(): Promise<void> {
    return this.run(() => this.step())
  }

  async view(): Promise<NightShiftView> {
    const { d } = this
    const s = d.store.settings()
    const open = d.store.open()
    const queue = await this.queued(await d.items(), new Set(open?.cards.map((c) => c.todoId)))
    return {
      settings: s,
      active: open,
      queue: queue.map((i) => i.id),
      spentUsd: open ? d.spent(this.ref(open)) : null,
      nextStart: s.enabled && !open ? nextWindowStart(s, await d.timeZone(), d.now()) : null
    }
  }

  /**
   * Saves the switches. An open shift keeps its end and budget; the new at-once and PR switches apply from now. Turning Night
   * Shift off closes the open shift (a Start now shift, with Night Shift off already, is left alone).
   */
  save(next: NightShiftSettings): Promise<NightShiftSettings> {
    return this.run(async () => {
      const parsed = parseNightShiftSettings(next)
      if (typeof parsed === 'string') throw new Error(parsed)
      const was = this.d.store.settings().enabled
      await this.d.store.saveSettings(parsed)
      const open = this.d.store.open()
      if (open && was && !parsed.enabled) await this.close(open, this.d.now())
      await this.step()
      this.d.changed()
      return parsed
    })
  }

  /** A shift from now to the end of the current or next window (Night Shift on), else for START_NOW_MS. */
  startNow(): Promise<ShiftRecord> {
    return this.run(async () => {
      if (this.d.store.open()) throw new Error('A shift is already running.')
      const rec = await this.openShift(await this.nowEnd(), 'now')
      await this.fill(rec)
      await this.settle()
      return this.d.store.get(rec.id) ?? rec
    })
  }

  /** Closes the open shift and files its report at once; what runs finishes its turn. */
  stopShift(): Promise<void> {
    return this.run(async () => {
      const open = this.d.store.open()
      if (!open) return
      const closed = await this.close(open, this.d.now())
      if (this.startedAny(closed)) await this.file(closed)
    })
  }

  /** The user's go-ahead past the budget: one more budget's worth, and the chats the shift's cap paused go on. */
  allowMore(): Promise<void> {
    return this.run(async () => {
      const open = this.d.store.open()
      if (!open) throw new Error('No shift is running.')
      await this.lift(open.id, raisedLimit(this.d.spent(this.ref(open)), open.budgetUsd))
      for (const id of chatsOf(open)) {
        const c = await this.d.chat(id)
        const cap = c?.pauseCap?.scope
        // Only what this shift's cap paused: another cap's pause is left to its own Resume. Not awaited: a Resume ends with its turn.
        if (c?.pause === 'paused' && cap?.kind === 'shift' && cap.shiftId === open.id) {
          void this.d.resume(id).catch((e) => this.d.log('resuming a shift chat failed:', e))
        }
      }
      await this.step()
    })
  }

  /** The report's Retry: a task card starts over in a fresh chat, an attempt card runs its picks again. No slot, `shift` kept. */
  retry(todoId: string): Promise<void> {
    return this.run(async () => {
      const { d } = this
      const item = (await d.items()).find((i) => i.id === todoId)
      if (!item) throw new Error('Card not found')
      const ids: string[] = []
      const via = (): SubmitVia => this.sendOf(item.shift?.id ?? '', ids)
      // A paused or waiting chat is not a failure: it goes on by itself or by Resume, and a retry would run the card twice.
      const hold = shiftHold(await Promise.all(shiftChatIds(item, { chatIds: [] }).map((id) => d.chat(id))))
      if (hold.paused || hold.waiting) throw new Error('Waiting to resume')
      const set = item.attempts
      if (set && set.winner === undefined) {
        if (set.attempts.some((a) => d.isRunning(a.chatId))) throw new Error('Still running')
        const picks = item.nightAttempts?.agents ?? set.attempts.map((a) => a.agent)
        await d.work().attemptSets.cancel(todoId)
        await d.work().attemptSets.start(
          todoId,
          picks.map((agent) => ({ agent })),
          item.nightAttempts?.folder ?? set.folder,
          // Only a card the shift took sends its messages as the shift's.
          item.shift ? { viaFor: via } : undefined
        )
      } else {
        if (item.task && d.isRunning(item.task.chatId)) throw new Error('Still running')
        await d.work().taskCards.restart(todoId, item.shift ? { via: via() } : {})
      }
      const rec = item.shift ? d.store.get(item.shift.id) : null
      const sc = rec?.cards.find((c) => c.todoId === todoId)
      if (!rec || !sc) return
      const chatIds = await this.chatIdsOf(todoId)
      await d.store.update(rec.id, (r) => ({
        ...r,
        cards: r.cards.map((c) =>
          c === sc
            ? {
                ...c,
                chatIds: [...new Set([...c.chatIds, ...chatIds])],
                messageIds: [...c.messageIds, ...ids].slice(-MESSAGES_KEPT)
              }
            : c
        )
      }))
      d.changed()
    })
  }

  /**
   * A turn of a shift chat ended: a slot may be free, or the report ready, so look now instead of at the next tick. A card
   * In review gets its PR (shiftPrs.ts) even after the shift closed (a morning Reply's fix). Resolves when that step is done
   * and never rejects.
   */
  turnEnded(e: TurnEnd): Promise<void> {
    const shifts = this.d.store.shifts()
    if (shifts.some((r) => (r.endedAt === null || r.reportAt === null) && chatsOf(r).has(e.chatId))) {
      void this.tick().catch((err) => this.d.log('night shift tick failed:', err))
    }
    // Attempt chats end here too: their card has no task chat before Keep, so the PR step finds nothing.
    return shifts.some((r) => chatsOf(r).has(e.chatId)) ? this.prs.turnEnded(e.chatId) : Promise.resolve()
  }

  /** The PR watcher read new checks (wired to `PrWatcher`'s onChange). */
  prChanged(chatId: string, pr: ChatPr): void {
    void this.prs.prChanged(chatId, pr)
  }

  /** The user kept an attempt (`attempts:keep`): the winner's PR opens now, when the card has a shift. */
  kept(todoId: string, chatId: string): Promise<void> {
    return this.prs.kept(todoId, chatId)
  }

  /** Whether the machine must stay awake: a shift runs or waits for its report, or a window is near. */
  async awake(): Promise<boolean> {
    const { d } = this
    const waiting = d.store.open() !== null || this.unfiled().length > 0
    // Paused for the hub: only what is still open here keeps it awake, never a window of its own.
    if (d.paused?.() === true) return waiting
    return stayAwake(d.store.settings(), await d.timeZone(), d.now(), waiting)
  }

  // ---- The report as an Inbox message. Same rules as WorkflowMessages (workflowMessages.ts).

  /** The filed, not deleted reports, newest first. A card removed since the shift is only an id here, so nothing throws. */
  /**
   * The filed, not deleted reports, newest first. `live` (for a paired server's Inbox, which has none of these chats):
   * each card also carries its outcome now, read here.
   */
  async reports(o: { live?: boolean } = {}): Promise<ShiftReportEntry[]> {
    const tz = await this.d.timeZone()
    // Live items include Done cards, not tombstones: a card missing from them was removed. Unknown if the read fails.
    const byId = await this.d.items().then(
      (list) => new Map(list.map((i) => [i.id, i] as const)),
      () => null
    )
    const annotate = (c: ShiftCard): ShiftReportCard => {
      if (byId === null) return c
      const i = byId.get(c.todoId)
      if (!i || i.removed !== null) return { ...c, removed: true }
      return { ...c, title: i.text, ...(i.done !== null ? { done: true as const } : {}) }
    }
    const pending = o.live ? this.d.pending() : {}
    const withOutcome = async (c: ShiftReportCard): Promise<ShiftReportCard> =>
      o.live && byId !== null && !c.removed ? { ...c, outcome: await this.outcomeOf(c, byId.get(c.todoId), pending) } : c
    const list = this.d.store
      .shifts()
      .filter((r) => r.reportAt !== null && r.deletedAt === undefined && r.summary !== null)
      .map((r): ShiftReportEntry => {
        const cost = r.costUsd ?? 0
        return {
          kind: 'shift',
          id: r.id,
          at: r.reportAt!,
          title: shiftTitle(r.startedAt, tz),
          headline: shiftHeadline(r.summary!, cost),
          summary: r.summary!,
          costUsd: cost,
          cards: r.cards.map(annotate),
          ...(() => {
            const lines = this.d.autopilotLines?.(r.id) ?? []
            return lines.length > 0 ? { autopilot: lines } : {}
          })(),
          ...(r.archivedAt !== undefined ? { archivedAt: r.archivedAt } : {})
        }
      })
      .sort((a, b) => b.at - a.at)
    if (!o.live) return list
    return Promise.all(list.map(async (e) => ({ ...e, cards: await Promise.all(e.cards.map(withOutcome)) })))
  }

  /** Reports filed at or after `at`, not deleted, for the quiet-hours summary: cheap (no zone, no board read). */
  reportsFiledSince(at: number): { id: string; at: number; archivedAt?: number }[] {
    return this.d.store
      .shifts()
      .filter((r) => r.reportAt !== null && r.reportAt >= at && r.deletedAt === undefined && r.summary !== null)
      .map((r) => ({ id: r.id, at: r.reportAt!, ...(r.archivedAt !== undefined ? { archivedAt: r.archivedAt } : {}) }))
  }

  /**
   * The chats of every shift filed at or after `at`, deleted reports too: `inShift` ends at filing, but the quiet-hours
   * summary must still leave them out, since the report is the one thing the shift tells.
   */
  chatsOfShiftsFiledSince(at: number): Set<string> {
    const out = new Set<string>()
    for (const r of this.d.store.shifts()) {
      if (r.reportAt === null || r.reportAt < at) continue
      for (const id of chatsOf(r)) out.add(id)
      for (const [chatId, shiftId] of this.sentTo) if (shiftId === r.id) out.add(chatId)
    }
    return out
  }

  /** A deleted report counts as missing, as a deleted message does. */
  setArchived(id: string, on: boolean): Promise<void> {
    return this.change(id, (r, now) => {
      if (r.deletedAt !== undefined) throw new Error(MESSAGE_NOT_FOUND)
      const { archivedAt: _a, ...rest } = r
      return on ? { ...rest, archivedAt: now } : rest
    })
  }

  remove(id: string): Promise<void> {
    return this.change(id, (r, now) => (r.deletedAt !== undefined ? r : { ...r, deletedAt: now }))
  }

  restore(id: string): Promise<void> {
    return this.change(id, (r, now) => {
      if (r.deletedAt === undefined) return r
      // Stripping happens at the next change, so the window is judged by time as well as by what is left.
      if (now - r.deletedAt > STRIP_AFTER_MS || r.summary === null) throw new Error(TOO_LATE)
      const { deletedAt: _d, ...rest } = r
      return rest
    })
  }

  private change(id: string, edit: (r: ShiftRecord, now: number) => ShiftRecord): Promise<void> {
    return this.run(async () => {
      await this.strip()
      const r = this.d.store.get(id)
      if (!r || r.reportAt === null) throw new Error(MESSAGE_NOT_FOUND)
      const next = edit(r, this.d.now())
      if (next !== r) await this.d.store.put(next)
    })
  }

  // A deleted report loses its cards and headline once the Undo window has passed; the record stays, since the shift still
  // counts as the window's one. The store's SHIFTS_KEPT cap bounds how long it stays.
  private async strip(): Promise<void> {
    const now = this.d.now()
    for (const r of this.d.store.shifts()) {
      if (r.deletedAt !== undefined && now - r.deletedAt > STRIP_AFTER_MS && (r.summary !== null || r.cards.length > 0)) {
        await this.d.store.put({ ...r, cards: [], summary: null, costUsd: null })
      }
    }
  }

  // ---- What SpendCaps asks (all synchronous reads, or queued writes).

  /** The open shift as the caps see it, for its own chats; null once it is closed. */
  refOf(chatId: string): ShiftCapRef | null {
    const open = this.d.store.open()
    return open && chatsOf(open).has(chatId) ? this.ref(open) : null
  }

  isShiftMessage(chatId: string, messageId: string): boolean {
    const sentBy = this.sent.get(messageId)
    if (sentBy !== undefined) this.sentTo.set(chatId, sentBy)
    const open = this.d.store.open()
    if (!open) return false
    return this.sent.get(messageId) === open.id || open.cards.some((c) => c.chatIds.includes(chatId) && c.messageIds.includes(messageId))
  }

  /**
   * A chat of a shift that has no report yet (open, or ended and waiting to be filed, "Start now" ones too): its pushes and
   * notices stay silent. Ends the moment the report is filed.
   */
  inShift(chatId: string): boolean {
    return this.d.store.shifts().some((r) => r.reportAt === null && (chatsOf(r).has(chatId) || this.sentTo.get(chatId) === r.id))
  }

  /** The budget was reached: no new starts until it is raised. */
  capHit(shiftId: string, _spentUsd: number): Promise<void> {
    return this.run(async () => {
      const open = this.d.store.open()
      if (!open || open.id !== shiftId) return
      await this.d.store.update(shiftId, (r) => ({ ...r, capHitAt: this.d.now() }))
      this.d.changed()
    })
  }

  /** Resume on a capped chat raised the limit. */
  raise(shiftId: string, limitUsd: number): Promise<void> {
    return this.run(() => this.lift(shiftId, limitUsd))
  }

  // ---- The loop. These run on the queue.

  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(async () => {
      try {
        return await fn()
      } finally {
        await this.arm()
      }
    })
    this.queue = p.catch(() => undefined)
    return p
  }

  // One timer: the next window start while idle, a minute while a shift runs or waits to be filed.
  private async arm(): Promise<void> {
    this.timer?.clear()
    this.timer = null
    if (this.stopped) return
    try {
      const { d } = this
      const s = d.store.settings()
      let ms: number | null = null
      const open = d.store.open()
      // Not past the end: the shift closes then, not up to a minute later.
      // Floor of 1 s: a close that keeps failing past endsAt must not spin.
      if (open) ms = Math.min(TICK_MS, Math.max(1000, open.endsAt - d.now()))
      else if (this.unfiled().length > 0) ms = TICK_MS
      else if (s.enabled) {
        const next = nextWindowStart(s, await d.timeZone(), d.now())
        if (next !== null) ms = Math.min(TIMER_MAX, Math.max(0, next - d.now()))
      }
      if (ms !== null) this.timer = d.setTimer(() => void this.tick().catch((e) => d.log('night shift tick failed:', e)), ms)
    } catch (e) {
      this.d.log('arming the night shift timer failed:', e)
    }
  }

  private async step(): Promise<void> {
    const { d } = this
    const now = d.now()
    let open = d.store.open()
    if (open && now >= open.endsAt) {
      await this.close(open, open.endsAt)
      open = null
    }
    const s = d.store.settings()
    const paused = d.paused?.() === true
    if (!open && s.enabled && !paused) {
      const win = currentWindow(s, await d.timeZone(), now)
      // One shift per window: Stop shift, or turning it off, ends the night.
      if (win && !d.store.shifts().some((r) => r.startedAt >= win.start)) open = await this.openShift(win.end, 'window')
    }
    // A failed read must not hold back the close or the report.
    if (open && !paused) await this.fill(open).catch((e) => d.log('night shift starts failed:', e))
    await this.settle()
  }

  private async openShift(endsAt: number, startedBy: NonNullable<ShiftRecord['startedBy']>): Promise<ShiftRecord> {
    const { d } = this
    const budget = d.store.settings().budgetUsd
    const rec: ShiftRecord = {
      id: d.newId(),
      startedAt: d.now(),
      endsAt,
      endedAt: null,
      budgetUsd: budget,
      limitUsd: budget,
      cards: [],
      capHitAt: null,
      reportAt: null,
      summary: null,
      costUsd: null,
      startedBy
    }
    await d.store.put(rec)
    d.changed()
    d.opened?.(rec)
    return rec
  }

  private async nowEnd(): Promise<number> {
    const { d } = this
    const s = d.store.settings()
    const now = d.now()
    if (s.enabled) {
      const tz = await d.timeZone()
      const win = currentWindow(s, tz, now)
      if (win) return win.end
      const next = nextWindowStart(s, tz, now)
      const upcoming = next === null ? null : currentWindow(s, tz, next)
      if (upcoming) return upcoming.end
    }
    return now + START_NOW_MS
  }

  private async close(rec: ShiftRecord, endedAt: number): Promise<ShiftRecord> {
    const closed = (await this.d.store.update(rec.id, (r) => ({ ...r, endedAt })))!
    for (const [id, shift] of this.sent) if (shift === rec.id) this.sent.delete(id)
    this.d.changed()
    return closed
  }

  private async lift(shiftId: string, limitUsd: number): Promise<void> {
    // Clearing the cap mark lets the next crossing notify again.
    const r = await this.d.store.update(shiftId, (x) => ({ ...x, limitUsd: Math.max(x.limitUsd, limitUsd), capHitAt: null }))
    if (r) this.d.changed()
  }

  private ref(r: ShiftRecord): ShiftCapRef {
    return {
      shiftId: r.id,
      startedAt: r.startedAt,
      chatIds: chatsOf(r),
      budgetUsd: r.budgetUsd,
      limitUsd: r.limitUsd,
      capped: r.capHitAt !== null
    }
  }

  private async queued(items: readonly TodoItem[], inShift: ReadonlySet<string>): Promise<TodoItem[]> {
    const tripped = await this.d.tripped([...new Set(items.flatMap(agentsOf))])
    return queuedCards(items, { inShift, tripped, givable: await this.d.givable() })
  }

  // Slots the shift's chats hold: a running chat, or the card's current chat while its card is To do / In progress (it is
  // queued or about to run). A chat with an approval waiting is the user's to unblock and holds none. An attempt set's card
  // stays In progress until the user keeps one, so only its running chats count.
  private occupied(items: readonly TodoItem[], rec: ShiftRecord): number {
    const pending = this.d.pending()
    let n = 0
    for (const c of rec.cards) {
      const item = items.find((i) => i.id === c.todoId)
      const queuedStatus = !!item && !c.attempts && RUNNING_STATUS.has(statusOf(item))
      for (const id of c.chatIds) {
        if ((pending[id] ?? 0) > 0) continue
        if (this.d.isRunning(id) || (queuedStatus && item!.task?.chatId === id)) n++
      }
    }
    return n
  }

  /** Starts cards in priority order while the shift is open, under budget and limits, and a slot is free. */
  private async fill(first: ShiftRecord): Promise<void> {
    const { d } = this
    let rec = first
    if (rec.capHitAt !== null || reached(d.spent(this.ref(rec)), rec.limitUsd)) return
    if (await d.anyLimitWait()) return
    const items = await d.items()
    const max = d.store.settings().maxAtOnce
    let used = this.occupied(items, rec)
    for (const item of await this.queued(items, new Set(rec.cards.map((c) => c.todoId)))) {
      const need = slotsNeeded(item)
      // Strict order: a card that does not fit yet holds the line, so a big set is not starved by small cards behind it.
      // A set bigger than the whole shift can only go when nothing else runs.
      if (!(need <= max - used || (need > max && used === 0))) break
      const sc = await this.startCard(rec, item)
      if (sc === null) continue
      rec = (await d.store.update(rec.id, (r) => ({ ...r, cards: [...r.cards, sc] })))!
      d.changed()
      if (sc.skipped === undefined) used += need
    }
  }

  private async startCard(rec: ShiftRecord, item: TodoItem): Promise<ShiftCard | null> {
    const { d } = this
    // The queue was read some awaits ago: the user may have moved or ticked the card since, and a start would take it over.
    const live = (await d.items()).find((i) => i.id === item.id)
    if (!live || live.removed !== null || live.done !== null || statusOf(live) !== 'new') return null
    const startedAt = d.now()
    const ids: string[] = []
    const via = (): SubmitVia => this.sendOf(rec.id, ids)
    const mark: TodoShift = { id: rec.id, at: startedAt }
    const attempts = item.nightAttempts !== undefined
    try {
      if (item.nightAttempts) {
        const { agents, folder } = item.nightAttempts
        await d.work().attemptSets.start(
          item.id,
          agents.map((agent) => ({ agent })),
          folder,
          { viaFor: via }
        )
        await d.markShift(item.id, mark)
      } else {
        await d.work().taskCards.move(item.id, 'todo', { shift: { shift: mark, via } })
      }
    } catch (e) {
      // TaskCards.move marks the card before it starts: the mark of a start that failed goes again.
      await d.markShift(item.id, null).catch((err) => d.log('clearing a shift mark failed:', err))
      return { todoId: item.id, startedAt, chatIds: [], attempts, ciSends: 0, nudged: false, messageIds: [], skipped: sentence(e) }
    }
    return {
      todoId: item.id,
      startedAt,
      chatIds: await this.chatIdsOf(item.id),
      attempts,
      ciSends: 0,
      nudged: false,
      messageIds: ids.slice(-MESSAGES_KEPT)
    }
  }

  private sendOf(shiftId: string, ids: string[]): SubmitVia {
    const messageId = this.d.newId()
    ids.push(messageId)
    this.sent.set(messageId, shiftId)
    return { from: 'shift', messageId }
  }

  // The chats the card works in now: its attempts, else its task chat.
  private async chatIdsOf(todoId: string): Promise<string[]> {
    const item = (await this.d.items()).find((i) => i.id === todoId)
    if (item?.attempts && item.attempts.winner === undefined) return item.attempts.attempts.map((a) => a.chatId)
    return item?.task ? [item.task.chatId] : []
  }

  // ---- The report

  // A shift that started a card, or an Autopilot night run, gets a report.
  private startedAny(r: ShiftRecord): boolean {
    return r.cards.length > 0 || (this.d.autopilotLines?.(r.id).length ?? 0) > 0
  }

  private unfiled(): ShiftRecord[] {
    return this.d.store.shifts().filter((r) => r.endedAt !== null && r.reportAt === null && this.startedAny(r))
  }

  // Filed when every chat of the shift is idle or waits only on approvals, or the grace after the end has passed.
  private async settle(): Promise<void> {
    const { d } = this
    for (const r of this.unfiled()) {
      const pending = d.pending()
      const quiet = [...chatsOf(r)].every((id) => !d.isRunning(id) || (pending[id] ?? 0) > 0)
      if (quiet || d.now() >= r.endedAt! + REPORT_GRACE_MS) await this.file(r).catch((e) => d.log('filing a night shift report failed:', e))
    }
  }

  /** Where a shift's card stands now, read from its chats here. */
  private async outcomeOf(c: ShiftCard, item: TodoItem | undefined, pending: Record<string, number>): Promise<ShiftOutcome> {
    const { d } = this
    const running = c.chatIds.some((id) => d.isRunning(id))
    const hold = item
      ? shiftHold(await Promise.all(shiftChatIds(item, c).map((id) => d.chat(id).catch(() => null))))
      : { paused: false, waiting: false }
    return shiftOutcome(item, {
      running,
      approvals: c.chatIds.reduce((n, id) => n + (pending[id] ?? 0), 0),
      skipped: c.skipped !== undefined,
      attemptsOpen: c.attempts && !running && !!item && attemptsRunning(item),
      ...hold
    })
  }

  private async file(rec: ShiftRecord): Promise<void> {
    const { d } = this
    const items = await d.items()
    const pending = d.pending()
    const outcomes = await Promise.all(
      rec.cards.map((c) =>
        this.outcomeOf(
          c,
          items.find((i) => i.id === c.todoId),
          pending
        )
      )
    )
    const notStarted = (await this.queued(items, new Set(rec.cards.map((c) => c.todoId)))).length
    const filed = await d.store.update(rec.id, (r) => ({
      ...r,
      reportAt: d.now(),
      summary: summarize(outcomes, notStarted),
      costUsd: d.spent(this.ref(r))
    }))
    if (!filed) return
    // Stored already: a listener that throws must not undo or repeat the filing.
    try {
      d.filed(filed)
    } catch (e) {
      d.log('night shift report listener failed:', e)
    }
    d.changed()
  }
}
