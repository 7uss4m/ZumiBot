import {
  HUB_V,
  peerAssignee,
  type HubCallBody,
  type HubStepJobs,
  type HubStepReport,
  type HubStepTaken,
  type HubWorkflowMethod
} from '@zumibot/shared/hub'
import type { Step, Workflow } from '@zumibot/shared/workflows'
import type { InboundPeer } from '../peers/peerStore'
import type { PeerSlots } from '../workflows/workflowRunner'
import type { WorkflowStore } from '../workflows/workflowStore'
import { hubErrorText } from './hubOwner'

// The hub's side of the workflows for paired servers marked mine (docs/architecture/hub.md). Names are the hub's own: a
// paired server's agent is `name@<label>`. An Agent or For each slot naming one waits here as a job until that server
// takes it, runs the turn in its own chat and reports its end.

export interface HubWorkflowsDeps {
  store: Pick<WorkflowStore, 'get'>
  runner: {
    peerSlots(label: string): Promise<PeerSlots>
    takePeerSlot(label: string, runId: string, slotId: string): Promise<HubStepTaken['job'] | null>
    reportPeerSlot(label: string, rep: Omit<HubStepReport, 'v'>): Promise<boolean>
  }
  /** One of this server's own `workflows:*` RPC methods, with its own validators (late: built after this). */
  call(method: string, args: unknown[]): Promise<unknown>
  /** Error text when `name@label` is not an agent the caller offered; null when it is. */
  peerAgentError(peer: InboundPeer, agent: string): string | null
}

const NO_JOB = 'No such step.'

// Every agent a step names: its own, or a room's members.
function stepAgents(s: Partial<Step> & { kind?: unknown }): string[] {
  const o = s as Record<string, unknown>
  const out: string[] = []
  if ((s.kind === 'agent' || s.kind === 'foreach' || s.kind === 'browser') && typeof o.agent === 'string') out.push(o.agent)
  if (s.kind === 'room' && Array.isArray(o.members)) for (const m of o.members) if (typeof m === 'string') out.push(m)
  return out
}

export class HubWorkflows {
  constructor(private readonly d: HubWorkflowsDeps) {}

  async call(peer: InboundPeer, body: HubCallBody<HubWorkflowMethod>): Promise<{ v: number; result?: unknown; error?: string }> {
    try {
      if (body.method === 'save') await this.checkSave(peer, body.args[0])
      const result = await this.d.call(`workflows:${body.method}`, body.args)
      return { v: HUB_V, ...(result === undefined ? {} : { result }) }
    } catch (e) {
      return { v: HUB_V, error: hubErrorText(e) }
    }
  }

  /**
   * A workflow the caller saves may name its own offered agents, never a third server's, and of this server's agents only
   * the ones exposed to it in the pairing (as for the board), unless the workflow already had that agent.
   */
  private async checkSave(peer: InboundPeer, raw: unknown): Promise<void> {
    const input = raw as Partial<Workflow> | null
    if (!input || !Array.isArray(input.steps)) return
    const before = typeof input.id === 'string' ? await this.d.store.get(input.id) : null
    const had = new Set(before?.steps.flatMap(stepAgents) ?? [])
    for (const step of input.steps) {
      if (!step || typeof step !== 'object') continue
      for (const name of stepAgents(step)) {
        const p = peerAssignee(name)
        if (!p) {
          if (!had.has(name) && !peer.agents.includes(name)) throw new Error(`${name} is not shared with this server.`)
          continue
        }
        if (p.label !== peer.label) throw new Error(`${name} is on another server.`)
        const err = this.d.peerAgentError(peer, name)
        if (err) throw new Error(err)
      }
    }
  }

  /** The caller's jobs to take, and its taken slots still open (so it can settle them after a restart). */
  async jobs(peer: InboundPeer): Promise<HubStepJobs> {
    const slots = await this.d.runner.peerSlots(peer.label)
    return { v: HUB_V, ...slots }
  }

  async take(peer: InboundPeer, runId: string, slotId: string): Promise<HubStepTaken | { v: number; error: string }> {
    const job = await this.d.runner.takePeerSlot(peer.label, runId, slotId)
    return job ? { v: HUB_V, job } : { v: HUB_V, error: NO_JOB }
  }

  async report(peer: InboundPeer, r: HubStepReport): Promise<{ v: number; error?: string }> {
    const { v: _v, ...rep } = r
    return (await this.d.runner.reportPeerSlot(peer.label, rep)) ? { v: HUB_V } : { v: HUB_V, error: NO_JOB }
  }
}
