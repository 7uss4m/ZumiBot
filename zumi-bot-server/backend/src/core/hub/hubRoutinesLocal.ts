import {
  HUB_RUN_FIELDS,
  hubRoutineToLocal,
  hubRoutinesToLocal,
  hubRunToLocal,
  localRoutineToHub,
  type HubRunPatch
} from '@zumibot/shared/hub'
import type { Routine, RoutineRun, RoutinesSnapshot } from '@zumibot/shared/routines'
type HandlerMap = Record<string, (...args: unknown[]) => Promise<unknown>>
import type { RoutineRunner } from '../routines/routineRunner'
import type { RoutineStore } from '../routines/routineStore'
import type { HubClient } from './hubClient'

// This server's routines when they live on its hub (docs/architecture/hub.md): the Routines view reads and edits the
// hub's, beside this server's own watches (a watch belongs to its chat, so it stays and runs here); the hub's runs for
// this server's agents and chats are taken, run here under the hub's run id and reported back.

type Client = Pick<HubClient, 'routinesOn' | 'routines' | 'youAre' | 'routineJobs' | 'takeRun' | 'reportRun'>
type Store = Pick<RoutineStore, 'get' | 'put' | 'list' | 'runs' | 'snapshot'>

/** A routine that stays here while the hub has the rest: an agent's watch, made for one of this server's chats. */
export const staysHere = (r: Routine): boolean => r.watch !== undefined && r.fromHub === undefined

/** The methods that take a routine id first: a local watch's go to this server, the rest to the hub. */
const BY_ID = ['remove', 'history', 'version', 'duplicate', 'setEnabled', 'runNow', 'webhook', 'newSecret', 'dropDraft'] as const

/** `routines:*` while the Routines module is on: the hub's routines in this server's names, plus its own watches. */
export function hubRoutineHandlers(handlers: HandlerMap, d: { client: Client; store: Store }): HandlerMap {
  const { client, store } = d
  const local =
    (m: string): ((...a: unknown[]) => Promise<unknown>) =>
    async (...a) =>
      handlers[`routines:${m}`]!(...a)
  const names = () => client.youAre()
  const out: HandlerMap = { ...handlers }

  out['routines:list'] = async (...a) => {
    if (!client.routinesOn()) return handlers['routines:list']!(...a)
    return mergedRoutines(client, store)
  }

  out['routines:save'] = async (raw, meta) => {
    if (!client.routinesOn()) return handlers['routines:save']!(raw, meta)
    const id = (raw as { id?: unknown } | null)?.id
    const mine = typeof id === 'string' ? await store.get(id) : null
    if (mine && staysHere(mine)) return local('save')(raw, meta)
    const { label, you } = await names()
    const input = localRoutineToHub(raw as Routine, label, you)
    return hubRoutineToLocal((await client.routines('save', [input, meta])) as Routine, label, you)
  }

  out['routines:draftWebhook'] = async (...a) =>
    client.routinesOn() ? client.routines('draftWebhook', []) : handlers['routines:draftWebhook']!(...a)

  for (const m of BY_ID) {
    out[`routines:${m}`] = async (...a) => {
      if (!client.routinesOn()) return local(m)(...a)
      const id = a[0]
      const mine = typeof id === 'string' ? await store.get(id) : null
      if (mine && staysHere(mine)) return local(m)(...a)
      const { label, you } = await names()
      const result = await client.routines(m, a)
      if (m === 'duplicate' || m === 'setEnabled') return hubRoutineToLocal(result as Routine, label, you)
      if (m === 'runNow') return hubRunToLocal(result as RoutineRun, label, you)
      return result
    }
  }
  return out
}

/** The hub's routines in this server's names, then this server's own watches with their runs. */
export async function mergedRoutines(
  client: Pick<Client, 'routines' | 'youAre'>,
  store: Pick<Store, 'snapshot'>
): Promise<RoutinesSnapshot> {
  const { label, you } = await client.youAre()
  const hub = hubRoutinesToLocal((await client.routines('list', [])) as RoutinesSnapshot, label, you)
  const own = await store.snapshot()
  const watches = own.routines.filter(staysHere)
  const runs = { ...hub.runs }
  for (const w of watches) runs[w.id] = own.runs[w.id] ?? []
  return { routines: [...hub.routines, ...watches], runs }
}

export interface HubRunsDeps {
  client: Client
  store: Store
  runner: Pick<RoutineRunner, 'run'>
}

/** What a run here tells the hub: the fields it may report, as they are now. */
function patchOf(run: RoutineRun): HubRunPatch {
  const out: Record<string, unknown> = {}
  for (const k of HUB_RUN_FIELDS) if (run[k] !== undefined) out[k] = run[k]
  return out as HubRunPatch
}

/**
 * Runs the hub's routine runs that wait for this server. Each is taken (so no second take runs it), its routine kept here
 * as a `fromHub` copy (never scheduled or listed), and run by this server's own runner under the hub's run id; every
 * change to the run is then reported back (`sync`).
 */
export class HubRuns {
  // What was last told to the hub, by run id; empty after a restart, so the first sync reports every run once more.
  private readonly sent = new Map<string, string>()
  private syncing: Promise<void> = Promise.resolve()
  private pulling: Promise<void> | null = null

  constructor(private readonly d: HubRunsDeps) {}

  pull(): Promise<void> {
    if (!this.d.client.routinesOn()) return Promise.resolve()
    this.pulling ??= this.pullOnce().finally(() => {
      this.pulling = null
    })
    return this.pulling
  }

  private async pullOnce(): Promise<void> {
    const jobs = await this.d.client.routineJobs()
    if (jobs.length === 0) return
    const { label, you } = await this.d.client.youAre()
    for (const job of jobs) {
      const taken = await this.d.client.takeRun(job.routineId, job.runId).catch(() => null)
      if (!taken) continue
      const routine: Routine = { ...hubRoutineToLocal(taken.routine, label, you), fromHub: true, enabled: false, nextRunAt: null }
      await this.d.store.put(routine)
      // Its record and every change after go through `changed`, which syncs; a throw here is the run's own failure.
      await this.d.runner
        .run(routine, taken.run.via, {
          ...(taken.call ? { call: taken.call } : {}),
          taken: { runId: taken.run.id, startedAt: taken.run.startedAt }
        })
        .catch(() => undefined)
    }
    this.sync()
  }

  /** Reports the runs of hub routines that changed since last told. One at a time; a failure is retried at the next. */
  sync(): void {
    this.syncing = this.syncing.then(() => this.syncOnce()).catch(() => undefined)
  }

  private async syncOnce(): Promise<void> {
    if (!this.d.client.routinesOn()) return
    const [routines, runs] = await Promise.all([this.d.store.list(), this.d.store.runs()])
    for (const r of routines.filter((x) => x.fromHub)) {
      for (const run of runs[r.id] ?? []) {
        // A run here never waits for anyone: the hub refuses a report that says so.
        if (run.status === 'waiting') continue
        const patch = patchOf(run)
        const key = JSON.stringify(patch)
        if (this.sent.get(run.id) === key) continue
        await this.d.client.reportRun({ routineId: r.id, runId: run.id, patch })
        this.sent.set(run.id, key)
      }
    }
  }
}
