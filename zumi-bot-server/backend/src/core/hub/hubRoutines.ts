import {
  HUB_V,
  peerAssignee,
  routinePeer,
  type HubCallBody,
  type HubRoutineJobs,
  type HubRoutineMethod,
  type HubRoutineTaken,
  type HubRunReport
} from '@zumibot/shared/hub'
import type { RoutineInput } from '@zumibot/shared/routines'
import type { InboundPeer } from '../peers/peerStore'
import type { RoutineStore } from '../routines/routineStore'
import { hubErrorText } from './hubOwner'

// The hub's side of the routines for paired servers marked mine (docs/architecture/hub.md). Names are the hub's own: a
// paired server's agent is `name@<label>`, its chat `{chatId, peer: <label>}`. A run of such a routine waits here until
// that server takes it, runs it in its own chat and reports back.

export interface HubRoutinesDeps {
  store: Pick<RoutineStore, 'get' | 'runs' | 'changeRun'>
  /** One of this server's own `routines:*` RPC methods, with its own validators (late: built after this). */
  call(method: string, args: unknown[]): Promise<unknown>
  /** Error text when `name@label` is not an agent the caller offered; null when it is. */
  peerAgentError(peer: InboundPeer, agent: string): string | null
  /** The routines list changed here (every tab, and the paired servers' long-polls). */
  changed(): void
}

export class HubRoutines {
  constructor(private readonly d: HubRoutinesDeps) {}

  async call(peer: InboundPeer, body: HubCallBody<HubRoutineMethod>): Promise<{ v: number; result?: unknown; error?: string }> {
    try {
      if (body.method === 'save') await this.checkSave(peer, body.args[0])
      const result = await this.d.call(`routines:${body.method}`, body.args)
      return { v: HUB_V, ...(result === undefined ? {} : { result }) }
    } catch (e) {
      return { v: HUB_V, error: hubErrorText(e) }
    }
  }

  /**
   * A routine the caller saves may name its own agents and chats, never a third server's, and of this server's agents only
   * the ones exposed to it in the pairing (as for the board), unless the routine already had that agent.
   */
  private async checkSave(peer: InboundPeer, raw: unknown): Promise<void> {
    const input = raw as Partial<RoutineInput> | null
    const t = input?.target
    if (!t || typeof t !== 'object') return
    const before = typeof input?.id === 'string' ? await this.d.store.get(input.id) : null
    const had = new Set(
      before?.target.kind === 'new-chat' ? [before.target.agent] : before?.target.kind === 'new-group' ? before.target.members : []
    )
    const exposed = (name: string): void => {
      if (!name.includes('@') && !had.has(name) && !peer.agents.includes(name)) throw new Error(`${name} is not shared with this server.`)
    }
    if (t.kind === 'new-chat' && typeof t.agent === 'string') exposed(t.agent)
    if (t.kind === 'new-group' && Array.isArray(t.members)) for (const m of t.members) if (typeof m === 'string') exposed(m)
    if (t.kind === 'new-chat' && typeof t.agent === 'string') {
      const p = peerAssignee(t.agent)
      if (p && p.label !== peer.label) throw new Error(`${t.agent} is on another server.`)
      if (p) {
        const err = this.d.peerAgentError(peer, t.agent)
        if (err) throw new Error(err)
      }
    }
    if (t.kind === 'chat' && t.peer !== undefined && t.peer !== peer.label) throw new Error('That chat is on another server.')
  }

  /** The runs waiting for the caller, oldest first. */
  async jobs(peer: InboundPeer): Promise<HubRoutineJobs> {
    const all = await this.d.store.runs()
    const jobs = Object.values(all)
      .flat()
      .filter((r) => r.peer === peer.label && r.status === 'waiting')
      .sort((a, b) => a.startedAt - b.startedAt)
      .map((r) => ({ routineId: r.routineId, runId: r.id }))
    return { v: HUB_V, jobs }
  }

  /** The caller takes a waiting run: it is running from now on, and only that caller may report on it. */
  async take(peer: InboundPeer, routineId: string, runId: string): Promise<HubRoutineTaken | { v: number; error: string }> {
    const routine = await this.d.store.get(routineId)
    if (!routine || routinePeer(routine) !== peer.label) return { v: HUB_V, error: 'No such run.' }
    let call: HubRoutineTaken['call'] = null
    const run = await this.d.store.changeRun(routineId, runId, (r) => {
      if (r.peer !== peer.label || r.status !== 'waiting') return null
      call = r.call ?? null
      return { status: 'running', call: undefined }
    })
    if (!run) return { v: HUB_V, error: 'No such run.' }
    this.d.changed()
    return { v: HUB_V, routine, run, call }
  }

  /** What the caller's run did: kept on the hub's record of it. */
  async report(peer: InboundPeer, r: HubRunReport): Promise<void> {
    const changed = await this.d.store.changeRun(r.routineId, r.runId, (run) =>
      run.peer === peer.label && run.status !== 'waiting' ? r.patch : null
    )
    if (changed) this.d.changed()
  }
}
