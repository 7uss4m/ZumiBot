import {
  isOpen,
  parseRemind,
  REMINDER_GONE,
  REMINDER_LATE_MS,
  REMINDER_OPEN_MAX,
  REMINDER_SHUTDOWN,
  REMIND_ERRORS,
  reminderCapText,
  REMINDER_TEXT_MAX,
  snoozeAt,
  type Reminder,
  type ReminderDoneHow,
  type ReminderTarget,
  type ReminderVia,
  type SnoozePreset
} from '@zumibot/shared/reminders'
import { TICK_MAX_MS } from '../routines/scheduler'
import type { ReminderStore } from './reminderStore'

export interface ReminderServiceDeps {
  store: Pick<ReminderStore, 'list' | 'get' | 'put' | 'update'>
  /** NotifyService.reminder; fire-and-forget. */
  deliver(r: Reminder): void
  /** Whether this chat is private: its reminder is marked for good. Absent = none are. */
  isPrivate?(chatId: string): Promise<boolean>
  /** Broadcasts reminders:changed. */
  changed(): void
  now(): number
  newId(): string
  // A real timer when absent.
  setTimer?(fn: () => void, ms: number): { clear(): void }
  log?(line: string): void
}

/** A done reminder stays in the list this long, so the Inbox can show what just closed. */
const DONE_VISIBLE_MS = 24 * 3_600_000

const sameTarget = (a: ReminderTarget, b: ReminderTarget): boolean => {
  if (a.kind === 'card') return b.kind === 'card' && a.id === b.id
  if (a.kind === 'chat') return b.kind === 'chat' && a.chatId === b.chatId // whatever its itemId
  return false
}

/**
 * `/remind` (docs/architecture/reminders.md): one timer for all reminders, armed at the soonest open unfired `at` and never
 * longer than a tick. `firedAt` is written before the notification goes, so a crash between the two shows the reminder in the
 * Inbox but never notifies it twice. Every change goes through one promise chain, so a fire and a user action never interleave.
 */
export class ReminderService {
  private timer: { clear(): void } | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private stopped = false
  // No timer before recover(): the start-up pass comes first.
  private started = false

  constructor(private readonly d: ReminderServiceDeps) {}

  /** Open ones and those done within the last 24 h, soonest `at` first. */
  list(): Reminder[] {
    const cutoff = this.d.now() - DONE_VISIBLE_MS
    return this.d.store
      .list()
      .filter((r) => r.done === null || r.done.at > cutoff)
      .sort((a, b) => a.at - b.at || a.createdAt - b.createdAt)
  }

  /** One reminder, open or done; null when it was never stored or has been pruned. */
  get(id: string): Reminder | null {
    return this.d.store.get(id)
  }

  /**
   * `rest` is what follows `/remind`. With `when` (the menus' time words), `rest` is the text itself, kept verbatim: the
   * parser would otherwise read time words at the start of the text ("tomorrow standup" after "5pm") into the time.
   */
  add(o: { rest: string; when?: string; timeZone: string; target: ReminderTarget; via: ReminderVia; setBy?: string }): Promise<Reminder> {
    return this.serialize(async () => {
      if (this.stopped) throw new Error(REMINDER_SHUTDOWN)
      const now = this.d.now()
      let p: { at: number; text: string }
      if (o.when === undefined) {
        const parsed = parseRemind(o.rest, now, o.timeZone)
        if ('error' in parsed) throw new Error(parsed.error)
        p = parsed
      } else {
        const text = o.rest.trim()
        if (text === '') throw new Error(REMIND_ERRORS.noText)
        if (text.length > REMINDER_TEXT_MAX) throw new Error(REMIND_ERRORS.tooLong)
        p = { at: this.readWhen(o.when, now, o.timeZone), text }
      }
      if (this.d.store.list().filter(isOpen).length >= REMINDER_OPEN_MAX) {
        throw new Error(reminderCapText(REMINDER_OPEN_MAX))
      }
      const secret = o.target.kind === 'chat' && (await this.d.isPrivate?.(o.target.chatId)) === true
      const r: Reminder = {
        id: this.d.newId(),
        ...(secret ? { private: true as const } : {}),
        text: p.text,
        at: p.at,
        target: o.target,
        setBy: o.setBy ?? 'user',
        via: o.via,
        createdAt: now,
        firedAt: null,
        late: false,
        snoozes: 0,
        done: null,
        updatedAt: now
      }
      try {
        await this.d.store.put(r)
      } finally {
        // Memory has the reminder even when the file write failed: tell the tabs and arm either way.
        this.notifyChanged()
        this.arm()
      }
      return r
    })
  }

  /** Text only keeps a fired reminder fired; a new time re-arms it (without counting a snooze). */
  edit(id: string, o: { text?: string; when?: string; timeZone: string }): Promise<Reminder> {
    return this.serialize(async () => {
      const now = this.d.now()
      let text: string | undefined
      if (o.text !== undefined) {
        text = o.text.trim()
        if (text === '') throw new Error(REMIND_ERRORS.noText)
        if (text.length > REMINDER_TEXT_MAX) throw new Error(REMIND_ERRORS.tooLong)
      }
      const at = o.when === undefined ? undefined : this.readWhen(o.when, now, o.timeZone)
      const next = await this.persist(id, (r) => {
        if (!isOpen(r)) return null
        const u: Reminder = { ...r, updatedAt: now }
        if (text !== undefined) u.text = text
        if (at !== undefined) {
          u.at = at
          u.firedAt = null
          u.late = false
        }
        return u
      })
      return this.settle(next)
    })
  }

  /** A reminder that had not fired just moves; one that had counts a snooze. Either way it is unfired again. */
  snooze(id: string, how: SnoozePreset | { when: string }, timeZone: string): Promise<Reminder> {
    return this.serialize(async () => {
      const now = this.d.now()
      const at = typeof how === 'string' ? snoozeAt(how, now, timeZone) : this.readWhen(how.when, now, timeZone)
      const next = await this.persist(id, (r) =>
        isOpen(r) ? { ...r, at, firedAt: null, late: false, snoozes: r.snoozes + (r.firedAt !== null ? 1 : 0), updatedAt: now } : null
      )
      return this.settle(next)
    })
  }

  async done(id: string): Promise<void> {
    await this.close(id, 'done')
  }

  async cancel(id: string): Promise<void> {
    await this.close(id, 'cancelled')
  }

  /** Marks every open reminder pointing at `t` done (`target-closed`); returns how many. */
  closeTarget(t: ReminderTarget): Promise<number> {
    return this.serialize(async () => {
      let n = 0
      try {
        for (const r of this.d.store.list()) {
          if (!isOpen(r) || !sameTarget(r.target, t)) continue
          const now = this.d.now()
          const upd = await this.d.store.update(r.id, (cur) =>
            isOpen(cur) ? { ...cur, done: { at: now, how: 'target-closed' }, updatedAt: now } : null
          )
          if (upd) n++
        }
        return n
      } finally {
        // Also when a write fails midway: the ones already closed in memory must reach the tabs.
        if (n > 0) this.notifyChanged()
        this.arm()
      }
    })
  }

  /**
   * Marks every open reminder on a card that is not in the open set done (`target-closed`); returns how many. The caller says
   * which cards are open (the board's own test), so a card that is done, removed or gone all close the same way. The set is
   * read here, inside the queue: one read before it could miss a card made, with a reminder added, while this waited its turn.
   */
  closeCardsNotIn(readOpen: () => ReadonlySet<string> | Promise<ReadonlySet<string>>): Promise<number> {
    return this.serialize(async () => {
      let n = 0
      try {
        const open = await readOpen()
        for (const r of this.d.store.list()) {
          if (!isOpen(r) || r.target.kind !== 'card' || open.has(r.target.id)) continue
          const now = this.d.now()
          const upd = await this.d.store.update(r.id, (cur) =>
            isOpen(cur) ? { ...cur, done: { at: now, how: 'target-closed' }, updatedAt: now } : null
          )
          if (upd) n++
        }
        return n
      } finally {
        // Also when a write fails midway: the ones already closed in memory must reach the tabs.
        if (n > 0) this.notifyChanged()
        this.arm()
      }
    })
  }

  /** At start: one pass fires what came due while the server was down (marked late), then the timer is armed. */
  recover(): Promise<void> {
    return this.serialize(async () => {
      this.started = true
      await this.firePass()
    })
  }

  /** At shutdown. The reminders stay stored; recover() arms them at the next start. */
  stop(): void {
    this.stopped = true
    this.timer?.clear()
    this.timer = null
  }

  private async close(id: string, how: ReminderDoneHow): Promise<void> {
    await this.serialize(async () => {
      const now = this.d.now()
      const next = await this.persist(id, (r) => (isOpen(r) ? { ...r, done: { at: now, how }, updatedAt: now } : null))
      this.settle(next)
    })
  }

  private readWhen(when: string, now: number, timeZone: string): number {
    // A filler word stands for the text, so parseRemind reads `when` as the time alone.
    const p = parseRemind(`${when} x`, now, timeZone)
    if ('error' in p) throw new Error(p.error)
    return p.at
  }

  // A store write that rejects has already changed memory (the store writes in memory first): the tabs are told and the timer
  // re-armed even then, and the error still reaches the caller.
  private async persist(id: string, fn: (r: Reminder) => Reminder | null): Promise<Reminder | null> {
    try {
      return await this.d.store.update(id, fn)
    } catch (err) {
      this.notifyChanged()
      this.arm()
      throw err
    }
  }

  // After a mutation: a missing result means it was gone (or done) already.
  private settle(next: Reminder | null): Reminder {
    if (!next) throw new Error(REMINDER_GONE)
    this.notifyChanged()
    this.arm()
    return next
  }

  private async firePass(): Promise<void> {
    const due = this.d.store
      .list()
      .filter((r) => isOpen(r) && r.firedAt === null && r.at <= this.d.now())
      .sort((a, b) => a.at - b.at || a.createdAt - b.createdAt)
    let fired = false
    for (const r of due) {
      if (this.stopped) return
      const now = this.d.now()
      let upd: Reminder | null = null
      try {
        // Re-checked here: it may have been closed since the list above was read.
        upd = await this.d.store.update(r.id, (cur) =>
          isOpen(cur) && cur.firedAt === null ? { ...cur, firedAt: now, late: now - cur.at > REMINDER_LATE_MS, updatedAt: now } : null
        )
      } catch {
        this.log(`reminder ${r.id}: could not save it as fired`)
        continue
      }
      if (!upd) continue
      fired = true
      // Only now, with firedAt stored. Never let a notify failure stop the timer.
      try {
        this.d.deliver(upd)
      } catch {
        this.log(`reminder ${r.id}: delivery failed`)
      }
    }
    if (fired) this.notifyChanged()
    this.arm()
  }

  private arm(): void {
    this.timer?.clear()
    this.timer = null
    if (this.stopped || !this.started) return
    let soonest: number | null = null
    for (const r of this.d.store.list()) {
      if (isOpen(r) && r.firedAt === null && (soonest === null || r.at < soonest)) soonest = r.at
    }
    if (soonest === null) return
    const ms = Math.min(TICK_MAX_MS, Math.max(0, soonest - this.d.now()))
    const set =
      this.d.setTimer ??
      ((fn: () => void, delay: number) => {
        const t = setTimeout(fn, delay)
        t.unref()
        return { clear: () => clearTimeout(t) }
      })
    const entry = set(() => {
      if (this.timer !== entry) return
      this.timer = null
      this.serialize(() => this.firePass()).catch(() => this.log('reminders: a pass failed'))
    }, ms)
    this.timer = entry
  }

  // One step at a time. Rejects with the step's own error; the chain goes on either way.
  private serialize<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op)
    this.queue = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  private notifyChanged(): void {
    try {
      this.d.changed()
    } catch {
      this.log('reminders: the change broadcast failed')
    }
  }

  private log(line: string): void {
    try {
      ;(this.d.log ?? ((l: string) => console.error(l)))(line)
    } catch {
      /* logging must never fail a reminder */
    }
  }
}
