import type { Engine } from '@zumibot/shared/engine'
import type { Routine, Schedule } from '@zumibot/shared/routines'
import { describeSchedule, nextRun } from '@zumibot/shared/schedule'
import { isArchived } from '@zumibot/shared/archive'
import type { Edge, Step, Workflow } from '@zumibot/shared/workflows'
import {
  DAY_MS,
  GOAL_QUESTION,
  WATCH_DAYS_DEFAULT,
  WATCH_PER_CHAT,
  WATCH_TOTAL,
  checkStepPrompt,
  clampToEnd,
  isTime,
  type WatchThen
} from '@zumibot/shared/watches'
import { PROBE_SANDBOXED } from '../chat/chatService'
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
  store: Pick<RoutineStore, 'list' | 'put' | 'runs'>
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
    return this.serial(() => this.make(chatId, agent, call, null))
  }

  /** Replaces one of this chat's watches with a new definition; the old one is deleted, never left switched off. */
  edit(chatId: string, agent: string, id: string, call: WatchCall): Promise<string> {
    return this.serial(async () => {
      const old = (await this.mine(chatId)).find((x) => idOf(x) === id)
      if (!old) throw new Error('No such watch in this chat')
      const made = await this.make(chatId, agent, call, id)
      await this.remove(old)
      return made.replace(/ is on:/, ' is updated:')
    })
  }

  private serial(fn: () => Promise<string>): Promise<string> {
    const run = this.queue.then(fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  private async make(chatId: string, agent: string, call: WatchCall, replacing: string | null): Promise<string> {
    const { d } = this
    const meta = await d.chats.get(chatId)
    if (!meta || isArchived(meta) || meta.asked) throw new Error("This chat can't have watches")
    if ((await d.engineOf(agent)) !== 'claude') throw new Error('Watches run on Claude agents only')
    if (!call.then && d.isolationOf(agent) !== 'off') throw new Error(PROBE_SANDBOXED)
    if (!isTime(call.time)) throw new Error('time must be HH:MM, for example 09:30')
    const now = d.now()
    // The watch being replaced does not count: an edit at the cap must still work.
    const on = (await this.all()).filter((x) => isOn(x, now) && idOf(x) !== replacing)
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
    const nextRunAt = clampToEnd(nextRun(schedule, timeZone, now), endsAt)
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
      return `${said(w.name, w.id)} Once the goal is met it runs ${steps} step${steps === 1 ? '' : 's'} and switches off.`
    }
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
    return said(routine.name, routine.id)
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
// A watch past its end is over even if the scheduler has not switched it off yet.
const isOn = (x: Watch, now: number): boolean => {
  const it = x.kind === 'routine' ? x.r : x.w
  return it.enabled && (it.endsAt === undefined || it.endsAt > now)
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
