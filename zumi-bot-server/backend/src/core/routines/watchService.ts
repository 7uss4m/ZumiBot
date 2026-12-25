import { capRefusal, engineCaps, type Engine } from '@zumibot/shared/engine'
import type { MissedPolicy, Routine, RoutineWatch, Schedule } from '@zumibot/shared/routines'
import { describeSchedule, wallClock } from '@zumibot/shared/schedule'
import type { SectionList } from '@zumibot/shared/sidebarLayout'
import { isArchived } from '@zumibot/shared/archive'
import type { Edge, Step, Workflow } from '@zumibot/shared/workflows'
import { REMEMBER_PER_CHAT, REMEMBER_TOTAL, checkTime, rememberedEnd, type LooseEnd, type Remembered } from '@zumibot/shared/remembering'
import {
  DAY_MS,
  GOAL_QUESTION,
  WATCH_DAYS_DEFAULT,
  WATCH_PER_CHAT,
  WATCH_TOTAL,
  checkStepPrompt,
  isTime,
  type WatchThen
} from '@zumibot/shared/watches'
import { PROBE_SANDBOXED } from '../chat/chatService'
import { nextFor } from '../nextFor'
import type { ChatStore } from '../store/chatStore'
import type { WorkflowStore } from '../workflows/workflowStore'
import type { RoutineStore } from './routineStore'

/** What a `watch` or `edit_watch` call carries once parsed (todoTools.ts). */
export interface WatchCall {
  name: string
  prompt: string
  time: string
  days?: number[]
  endsInDays?: number
  then?: WatchThen[]
}

export interface WatchDeps {
  store: Pick<RoutineStore, 'list' | 'put' | 'update' | 'runs'>
  workflows: Pick<WorkflowStore, 'list' | 'put' | 'runs'>
  chats: Pick<ChatStore, 'get'>
  engineOf(agent: string): Promise<Engine>
  // 'off' or a level: a sandboxed agent's probe would run outside its sandbox, so it gets no watch.
  isolationOf(agent: string): string
  /** What would stop the workflow from running (an unknown agent, a missing folder...); none = fine. */
  problems(w: Workflow): Promise<string[]>
  /** Deletes through the editing services, so history, runs and the schedulers follow. */
  removeRoutine(id: string): Promise<void>
  removeWorkflow(id: string): Promise<void>
  /** An edited watch is stored anew: its row keeps the old one's place in its column's sections. */
  replaced(list: SectionList, from: string, to: string): Promise<void>
  timeZone(): Promise<string>
  now(): number
  newId(): string
  rearm(): Promise<void>
  rearmWorkflows(): Promise<void>
  changed(): void
  workflowsChanged(): void
}

/** What the todo IPC needs of the service. */
export type TodoWatches = Pick<WatchService, 'create' | 'edit' | 'list' | 'stop'>

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]
// A remembered thread without the switch-off's mark.
const unpaused = ({ pausedBySwitch: _mark, ...rem }: Remembered): Remembered => rem

/** A watch just stored, and what the agent is told about it. */
type Made = { kind: Watch['kind']; id: string; said: string }

type Watch = { kind: 'routine'; r: Routine } | { kind: 'workflow'; w: Workflow }

/**
 * The agent's watches (docs/architecture/routines.md): quiet routines bound to the calling chat, or, for a watch with
 * follow-up steps, a workflow that checks on the schedule and runs them once the goal is met. Messages are the agent's to read.
 */
export class WatchService {
  // Creates and edits run one at a time, so two calls at the cap cannot both pass the count.
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: WatchDeps) {}

  create(chatId: string, agent: string, call: WatchCall): Promise<string> {
    return this.serial(async () => (await this.make(chatId, agent, call, null)).said)
  }

  /** Replaces one of this chat's watches with a new definition; the old one is deleted, never left switched off. */
  edit(chatId: string, agent: string, id: string, call: WatchCall): Promise<string> {
    return this.serial(async () => {
      const old = (await this.mine(chatId)).find((x) => idOf(x) === id)
      if (!old) throw new Error('No such watch in this chat')
      const made = await this.make(chatId, agent, call, id)
      // A watch that turned from a routine into a workflow, or back, changed columns: it has no place there yet.
      if (made.kind === old.kind) await this.d.replaced(old.kind === 'routine' ? 'routines' : 'workflows', id, made.id)
      await this.remove(old)
      return made.said.replace(/ is on:/, ' is updated:')
    })
  }

  /** Creates a weekly quiet remembered thread for a chat; returns null when ineligible or at a REMEMBER_* cap. */
  createRemembered(chatId: string, agent: string, end: LooseEnd, askedAt: number): Promise<Routine | null> {
    return this.serial(async () => {
      const { d } = this
      const meta = await d.chats.get(chatId)
      if (!meta || isArchived(meta) || meta.asked) return null
      // Remembered threads always run unattended `fresh: true` web probes requiring Claude's per-tool WebSearch/WebFetch allow rules.
      if ((await d.engineOf(agent)) !== 'claude') return null
      if (d.isolationOf(agent) !== 'off') return null
      const now = d.now()
      const on = (await this.rememberedOf()).filter((r) => isRoutineOn(r, now))
      if (on.filter((r) => r.watch!.chatId === chatId).length >= REMEMBER_PER_CHAT) return null
      if (on.length >= REMEMBER_TOTAL) return null
      const timeZone = await d.timeZone()
      const id = d.newId()
      const schedule: Schedule = { freq: 'weekly', day: weekdayIn(now, timeZone), time: checkTime(id) }
      const remembered: Remembered = {
        subject: end.subject,
        cared: end.cared,
        lastState: end.lastState,
        askedAt,
        sourceItemId: end.sourceItemId,
        seen: [],
        lastNewAt: now
      }
      return this.saveWatchRoutine({
        id,
        name: end.subject,
        prompt: end.checkPrompt,
        chatId,
        schedule,
        timeZone,
        missedPolicy: 'skip',
        endsAt: rememberedEnd(now, now),
        watch: { agent, chatId, createdAt: now, remembered },
        now
      })
    })
  }

  async rememberedOf(chatId?: string): Promise<Routine[]> {
    const routines = await this.d.store.list()
    return routines.filter((r) => r.watch?.remembered !== undefined && (chatId === undefined || r.watch.chatId === chatId))
  }

  /** Remembered subjects plus explicit watch names in this chat, so the note-taker does not duplicate them. */
  async subjectsOf(chatId: string): Promise<string[]> {
    const names = (await this.mine(chatId)).map((x) => (x.kind === 'routine' ? (x.r.watch?.remembered?.subject ?? x.r.name) : x.w.name))
    return [...new Set(names)]
  }

  /** Switches every remembered thread off (marked pausedBySwitch) while leaving explicit watches untouched. */
  pauseRemembered(): Promise<void> {
    return this.serial(async () => {
      const { d } = this
      const now = d.now()
      let any = false
      for (const r of await this.rememberedOf()) {
        if (!r.enabled) continue
        const updated = await d.store.update(r.id, (cur) =>
          cur.watch?.remembered && cur.enabled
            ? {
                ...cur,
                enabled: false,
                nextRunAt: null,
                updatedAt: now,
                watch: { ...cur.watch, remembered: { ...cur.watch.remembered, pausedBySwitch: true } }
              }
            : null
        )
        if (updated) any = true
      }
      if (!any) return
      await d.rearm()
      d.changed()
    })
  }

  /**
   * Turns back on the remembered threads the switch-off paused and whose end has not passed, recomputing nextRunAt as
   * routines:setEnabled does. A thread that ended, failed off or was switched off by hand stays off.
   */
  resumeRemembered(): Promise<void> {
    return this.serial(async () => {
      const { d } = this
      const now = d.now()
      let any = false
      for (const r of await this.rememberedOf()) {
        if (r.enabled || !r.watch?.remembered?.pausedBySwitch || (r.endsAt !== undefined && r.endsAt <= now)) continue
        const updated = await d.store.update(r.id, (cur) => {
          if (!cur.watch?.remembered?.pausedBySwitch || cur.enabled) return null
          if (cur.endsAt !== undefined && cur.endsAt <= now) return null
          return {
            ...cur,
            enabled: true,
            nextRunAt: nextFor(cur.trigger, true, cur.timeZone, now, cur.endsAt),
            updatedAt: now,
            watch: { ...cur.watch, remembered: unpaused(cur.watch.remembered) }
          }
        })
        if (updated) any = true
      }
      if (!any) return
      await d.rearm()
      d.changed()
    })
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  private async saveWatchRoutine(p: {
    id: string
    name: string
    prompt: string
    chatId: string
    schedule: Schedule
    timeZone: string
    missedPolicy: MissedPolicy
    endsAt: number
    watch: RoutineWatch
    now: number
  }): Promise<Routine> {
    const trigger = { kind: 'schedule' as const, schedule: p.schedule }
    const routine: Routine = {
      id: p.id,
      name: p.name,
      enabled: true,
      timeZone: p.timeZone,
      trigger,
      target: { kind: 'chat', chatId: p.chatId },
      prompt: p.prompt,
      limitPolicy: 'skip',
      missedPolicy: p.missedPolicy,
      sessionPolicy: 'continue',
      quiet: true,
      endsAt: p.endsAt,
      watch: p.watch,
      nextRunAt: nextFor(trigger, true, p.timeZone, p.now, p.endsAt),
      createdAt: p.now,
      updatedAt: p.now
    }
    await this.d.store.put(routine)
    await this.d.rearm()
    this.d.changed()
    return routine
  }

  private async make(chatId: string, agent: string, call: WatchCall, replacing: string | null): Promise<Made> {
    const { d } = this
    const meta = await d.chats.get(chatId)
    if (!meta || isArchived(meta) || meta.asked) throw new Error("This chat can't have watches")
    const engine = await d.engineOf(agent)
    if (!engineCaps(engine).btw) throw new Error(capRefusal(engine, 'btw'))
    if (!call.then && d.isolationOf(agent) !== 'off') throw new Error(PROBE_SANDBOXED)
    if (!isTime(call.time)) throw new Error('time must be HH:MM, for example 09:30')
    const now = d.now()
    // The watch being replaced does not count: an edit at the cap must still work. Remembered threads use their own caps.
    const on = (await this.all()).filter((x) => !isRemembered(x) && isOn(x, now) && idOf(x) !== replacing)
    if (on.filter((x) => chatOf(x) === chatId).length >= WATCH_PER_CHAT)
      throw new Error(`This chat already has ${WATCH_PER_CHAT} watches on`)
    if (on.length >= WATCH_TOTAL) throw new Error(`You already have ${WATCH_TOTAL} watches on`)
    const timeZone = await d.timeZone()
    const schedule: Schedule = {
      freq: 'daily',
      time: call.time,
      days: call.days ? [...call.days].sort((a, b) => a - b) : ALL_DAYS
    }
    const endsAt = now + (call.endsInDays ?? WATCH_DAYS_DEFAULT) * DAY_MS
    const nextRunAt = nextFor({ kind: 'schedule', schedule }, true, timeZone, now, endsAt)
    const said = (name: string, id: string): string =>
      `Watch "${name}" (id ${id}) is on: ${describeSchedule(schedule)}, first check ${when(nextRunAt, timeZone)}, ends ${day(endsAt, timeZone)}.`
    const then = call.then
    if (then) {
      const w = watchWorkflow({
        id: d.newId(),
        newId: d.newId,
        chatId,
        agent,
        cwd: meta.cwd,
        call: { ...call, then },
        schedule,
        timeZone,
        endsAt,
        nextRunAt,
        now
      })
      const problems = await d.problems(w)
      if (problems.length > 0) throw new Error(`This watch can't run: ${problems[0]}`)
      await d.workflows.put(w)
      await d.rearmWorkflows()
      d.workflowsChanged()
      const steps = then.length
      const text = `${said(w.name, w.id)} Once the goal is met it runs ${steps} step${steps === 1 ? '' : 's'} and switches off.`
      return { kind: 'workflow', id: w.id, said: text }
    }
    const routine = await this.saveWatchRoutine({
      id: d.newId(),
      name: call.name,
      prompt: call.prompt,
      chatId,
      schedule,
      timeZone,
      missedPolicy: 'run-once',
      endsAt,
      watch: { agent, chatId, createdAt: now },
      now
    })
    return { kind: 'routine', id: routine.id, said: said(routine.name, routine.id) }
  }

  async list(chatId: string): Promise<string> {
    const { d } = this
    const now = d.now()
    const mine = (await this.mine(chatId)).filter((x) => isOn(x, now))
    if (mine.length === 0) return 'No watches in this chat'
    const [runs, flowRuns] = await Promise.all([d.store.runs(), d.workflows.runs()])
    return mine
      .map((x) => {
        const it = x.kind === 'routine' ? x.r : x.w
        const schedule = it.trigger.kind === 'schedule' ? describeSchedule(it.trigger.schedule) : ''
        let last: string
        let then = ''
        if (x.kind === 'routine') {
          const run = (runs[x.r.id] ?? []).find((y) => y.verdict !== undefined)
          last = run ? `${run.verdict}${run.summary ? ` (${run.summary})` : ''}` : 'none yet'
        } else {
          const run = [...(flowRuns[x.w.id] ?? [])].sort((a, b) => b.startedAt - a.startedAt)[0]
          last = run ? run.status : 'none yet'
          then = `then ${x.w.steps.length - 3} step(s) once the goal is met`
        }
        return [
          `id ${it.id}: "${it.name}"`,
          isRemembered(x) ? 'remembered' : '',
          schedule,
          `next check ${when(it.nextRunAt, it.timeZone)}`,
          `ends ${it.endsAt === undefined ? 'never' : day(it.endsAt, it.timeZone)}`,
          then,
          `last result ${last}`
        ]
          .filter(Boolean)
          .join(', ')
      })
      .join('\n')
  }

  /** Deletes the watch: a stopped watch is gone, not kept switched off in Routines or Workflows. */
  async stop(chatId: string, id: string): Promise<string> {
    return this.serial(async () => {
      const found = (await this.mine(chatId)).find((x) => idOf(x) === id)
      if (!found) throw new Error('No such watch in this chat')
      await this.remove(found)
      return `Watch "${found.kind === 'routine' ? found.r.name : found.w.name}" is stopped and deleted.`
    })
  }

  private async remove(x: Watch): Promise<void> {
    if (x.kind === 'routine') await this.d.removeRoutine(x.r.id)
    else await this.d.removeWorkflow(x.w.id)
  }

  private async all(): Promise<Watch[]> {
    const [routines, workflows] = await Promise.all([this.d.store.list(), this.d.workflows.list()])
    return [
      ...routines.filter((r) => r.watch !== undefined).map((r): Watch => ({ kind: 'routine', r })),
      ...workflows.filter((w) => w.watch !== undefined).map((w): Watch => ({ kind: 'workflow', w }))
    ]
  }

  private async mine(chatId: string): Promise<Watch[]> {
    return (await this.all()).filter((x) => chatOf(x) === chatId)
  }
}

const idOf = (x: Watch): string => (x.kind === 'routine' ? x.r.id : x.w.id)
const chatOf = (x: Watch): string | undefined => (x.kind === 'routine' ? x.r.watch?.chatId : x.w.watch?.chatId)
const isRemembered = (x: Watch): boolean => x.kind === 'routine' && x.r.watch?.remembered !== undefined
// A watch past its end is over even if the scheduler has not switched it off yet.
const isRoutineOn = (r: Pick<Routine, 'enabled' | 'endsAt'>, now: number): boolean =>
  r.enabled && (r.endsAt === undefined || r.endsAt > now)
const isOn = (x: Watch, now: number): boolean => isRoutineOn(x.kind === 'routine' ? x.r : x.w, now)

function weekdayIn(ts: number, timeZone: string): number {
  const { year, month, day } = wallClock(ts, timeZone)
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay()
}

interface WorkflowParts {
  id: string
  newId(): string
  chatId: string
  agent: string
  cwd: string
  call: WatchCall & { then: WatchThen[] }
  schedule: Schedule
  timeZone: string
  endsAt: number
  nextRunAt: number | null
  now: number
}

const STEP_GAP = 240

/**
 * A watch with follow-up steps as a workflow: Schedule → Check (the agent) → Goal met? (Condition) → Yes → each step in
 * order. The Condition's Yes switches the workflow off (`endWatchOnGoal`), so the steps run once.
 */
export function watchWorkflow(p: WorkflowParts): Workflow {
  const at = (i: number): { x: number; y: number } => ({ x: i * STEP_GAP, y: 0 })
  const trigger: Step = { id: p.newId(), handle: 'trigger', name: 'Schedule', kind: 'trigger', ...at(0) }
  const check: Step = {
    id: p.newId(),
    handle: 'check',
    name: 'Check',
    kind: 'agent',
    agent: p.agent,
    prompt: checkStepPrompt(p.call.prompt),
    cwd: p.cwd,
    ...at(1)
  }
  const goal: Step = {
    id: p.newId(),
    handle: 'goal',
    name: 'Goal met?',
    kind: 'condition',
    question: GOAL_QUESTION,
    model: 'haiku',
    ...at(2)
  }
  // The user always hears the watch finished: a last Notify with the last step's output when the agent listed none.
  const steps: WatchThen[] = p.call.then.some((s) => s.kind === 'notify')
    ? p.call.then
    : [...p.call.then, { kind: 'notify', title: `Watch "${p.call.name}" is done`, body: '{{input}}' }]
  const then: Step[] = steps.map((s, i): Step => {
    const base = { id: p.newId(), handle: `step${i + 1}`, ...at(3 + i) }
    return s.kind === 'agent'
      ? {
          ...base,
          kind: 'agent',
          name: `Ask ${s.agent}`,
          agent: s.agent,
          prompt: s.prompt,
          cwd: p.cwd,
          keep: true,
          title: `${p.call.name}: ${s.agent}`
        }
      : { ...base, kind: 'notify', name: 'Notify', title: s.title, ...(s.body ? { body: s.body } : {}) }
  })
  const chain: Step[] = [trigger, check, goal, ...then]
  const edges: Edge[] = chain
    .slice(1)
    .map((to, i) => ({ id: p.newId(), from: chain[i].id, port: chain[i] === goal ? 'yes' : 'out', to: to.id }))
  return {
    id: p.id,
    name: p.call.name,
    enabled: true,
    timeZone: p.timeZone,
    trigger: { kind: 'schedule', schedule: p.schedule },
    steps: chain,
    edges,
    notes: [],
    groups: [],
    // A run stopped by the usage limit is skipped: the next scheduled check tries again.
    limitPolicy: 'skip',
    endsAt: p.endsAt,
    watch: { agent: p.agent, chatId: p.chatId, createdAt: p.now, goalStep: goal.id },
    nextRunAt: p.nextRunAt,
    createdAt: p.now,
    updatedAt: p.now
  }
}

/** A visit ended done: when it is a watch workflow's goal step answering Yes, the watch is over and is switched off. */
export async function endWatchOnGoal(
  store: Pick<WorkflowStore, 'update'>,
  workflowId: string,
  visit: { stepId: string; port?: string },
  now: number
): Promise<boolean> {
  if (visit.port !== 'yes') return false
  const done = await store.update(workflowId, (w) =>
    w.watch?.goalStep === visit.stepId && w.enabled ? { ...w, enabled: false, nextRunAt: null, updatedAt: now } : null
  )
  return done !== null
}

/** Deleting a chat deletes the watch workflows made in it (its watch routines are switched off by `switchOffForChat`). */
export async function removeWatchWorkflowsOf(
  store: Pick<WorkflowStore, 'list'>,
  remove: (id: string) => Promise<void>,
  chatId: string
): Promise<number> {
  const gone = (await store.list()).filter((w) => w.watch?.chatId === chatId)
  for (const w of gone) await remove(w.id)
  return gone.length
}

const fmt = (timeZone: string, o: Intl.DateTimeFormatOptions, at: number): string =>
  new Intl.DateTimeFormat('en-US', { ...o, timeZone }).format(at)
const day = (at: number, tz: string): string => fmt(tz, { month: 'short', day: 'numeric' }, at)
const when = (at: number | null, tz: string): string =>
  at === null ? 'none' : fmt(tz, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, at)
