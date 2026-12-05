import type { Engine } from '@zumibot/shared/engine'
import type { Routine } from '@zumibot/shared/routines'
import { describeSchedule, nextRun } from '@zumibot/shared/schedule'
import { isArchived } from '@zumibot/shared/archive'
import { DAY_MS, WATCH_DAYS_DEFAULT, WATCH_PER_CHAT, WATCH_TOTAL, clampToEnd, isTime } from '@zumibot/shared/watches'
import { PROBE_SANDBOXED } from '../chat/chatService'
import type { ChatStore } from '../store/chatStore'
import type { RoutineStore } from './routineStore'

/** What a `watch` call carries once parsed (todoTools.ts). */
export interface WatchCall {
  name: string
  prompt: string
  time: string
  days?: number[]
  endsInDays?: number
}

export interface WatchDeps {
  store: Pick<RoutineStore, 'list' | 'put' | 'update' | 'runs'>
  chats: Pick<ChatStore, 'get'>
  engineOf(agent: string): Promise<Engine>
  // 'off' or a level: a sandboxed agent's probe would run outside its sandbox, so it gets no watch.
  isolationOf(agent: string): string
  timeZone(): Promise<string>
  now(): number
  newId(): string
  rearm(): Promise<void>
  changed(): void
}

/** What the todo IPC needs of the service. */
export type TodoWatches = Pick<WatchService, 'create' | 'list' | 'stop'>

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]

/** The agent's watches (docs/architecture/routines.md): quiet routines bound to the calling chat. Messages are the agent's to read. */
export class WatchService {
  // Creates run one at a time, so two calls at the cap cannot both pass the count.
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: WatchDeps) {}

  create(chatId: string, agent: string, call: WatchCall): Promise<string> {
    const run = this.queue.then(() => this.make(chatId, agent, call))
    this.queue = run.catch(() => undefined)
    return run
  }

  private async make(chatId: string, agent: string, call: WatchCall): Promise<string> {
    const { d } = this
    const meta = await d.chats.get(chatId)
    if (!meta || isArchived(meta) || meta.asked) throw new Error("This chat can't have watches")
    if ((await d.engineOf(agent)) !== 'claude') throw new Error('Watches run on Claude agents only')
    if (d.isolationOf(agent) !== 'off') throw new Error(PROBE_SANDBOXED)
    if (!isTime(call.time)) throw new Error('time must be HH:MM, for example 09:30')
    const now = d.now()
    const on = (await d.store.list()).filter((r) => isOn(r, now))
    if (on.filter((r) => r.watch?.chatId === chatId).length >= WATCH_PER_CHAT)
      throw new Error(`This chat already has ${WATCH_PER_CHAT} watches on`)
    if (on.length >= WATCH_TOTAL) throw new Error(`You already have ${WATCH_TOTAL} watches on`)
    const timeZone = await d.timeZone()
    const schedule = { freq: 'daily' as const, time: call.time, days: call.days ? [...call.days].sort((a, b) => a - b) : ALL_DAYS }
    const endsAt = now + (call.endsInDays ?? WATCH_DAYS_DEFAULT) * DAY_MS
    const nextRunAt = clampToEnd(nextRun(schedule, timeZone, now), endsAt)
    const routine: Routine = {
      id: d.newId(),
      name: call.name,
      enabled: true,
      timeZone,
      trigger: { kind: 'schedule', schedule },
      target: { kind: 'chat', chatId },
      prompt: call.prompt,
      limitPolicy: 'skip',
      missedPolicy: 'run-once',
      sessionPolicy: 'continue',
      quiet: true,
      endsAt,
      watch: { agent, chatId, createdAt: now },
      nextRunAt,
      createdAt: now,
      updatedAt: now
    }
    await d.store.put(routine)
    await d.rearm()
    d.changed()
    return `Watch "${routine.name}" (id ${routine.id}) is on: ${describeSchedule(schedule)}, first check ${when(nextRunAt, timeZone)}, ends ${day(endsAt, timeZone)}.`
  }

  async list(chatId: string): Promise<string> {
    const { d } = this
    const now = d.now()
    const mine = (await d.store.list()).filter((r) => isOn(r, now) && r.watch?.chatId === chatId)
    if (mine.length === 0) return 'No watches in this chat'
    const runs = await d.store.runs()
    return mine
      .map((r) => {
        const last = (runs[r.id] ?? []).find((x) => x.verdict !== undefined)
        const schedule = r.trigger.kind === 'schedule' ? describeSchedule(r.trigger.schedule) : ''
        return [
          `id ${r.id}: "${r.name}"`,
          schedule,
          `next check ${when(r.nextRunAt, r.timeZone)}`,
          `ends ${r.endsAt === undefined ? 'never' : day(r.endsAt, r.timeZone)}`,
          `last result ${last ? `${last.verdict}${last.summary ? ` (${last.summary})` : ''}` : 'none yet'}`
        ]
          .filter(Boolean)
          .join(', ')
      })
      .join('\n')
  }

  async stop(chatId: string, id: string): Promise<string> {
    const { d } = this
    const now = d.now()
    const found = await d.store.update(id, (r) =>
      r.watch?.chatId === chatId ? { ...r, enabled: false, nextRunAt: null, updatedAt: now } : null
    )
    if (!found) throw new Error('No such watch in this chat')
    await d.rearm()
    d.changed()
    return `Watch "${found.name}" is off.`
  }
}

// A watch past its end is over even if the scheduler has not switched it off yet.
const isOn = (r: Routine, now: number): boolean => r.enabled && r.watch !== undefined && (r.endsAt === undefined || r.endsAt > now)

const fmt = (timeZone: string, o: Intl.DateTimeFormatOptions, at: number): string =>
  new Intl.DateTimeFormat('en-US', { ...o, timeZone }).format(at)
const day = (at: number, tz: string): string => fmt(tz, { month: 'short', day: 'numeric' }, at)
const when = (at: number | null, tz: string): string =>
  at === null ? 'none' : fmt(tz, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, at)
