import { hubToLocalName, hubWorkflowRunToLocal, hubWorkflowToLocal, hubWorkflowsToLocal, localWorkflowToHub } from '@zumibot/shared/hub'
import { NO_WORKFLOW_NAMED } from '@zumibot/shared/runWorkflow'
import { turnOutcome } from '@zumibot/shared/turnReply'
import { OUTPUT_MAX, type PeerStepJob, type Workflow, type WorkflowRun, type WorkflowsSnapshot } from '@zumibot/shared/workflows'
import type { WorkflowApproval } from '@zumibot/shared/inbox'
import type { ChatStore } from '../store/chatStore'
import { WORKFLOW_NOT_FOUND } from '../workflows/workflowEditing'
import type { WorkflowStore } from '../workflows/workflowStore'
import type { HubClient } from './hubClient'

type HandlerMap = Record<string, (...args: unknown[]) => Promise<unknown>>

// This server's workflows when they live on its hub (docs/architecture/hub.md): the Workflows view reads and edits the
// hub's, beside this server's own watch workflows (a watch belongs to its chat, so it stays and runs here). A hub
// workflow's Agent or For each step that names one of this server's agents runs its turn here (`HubSteps`).

type Client = Pick<HubClient, 'workflowsOn' | 'workflows' | 'youAre' | 'stepJobs' | 'takeStep' | 'reportStep'>
type Store = Pick<WorkflowStore, 'get' | 'getRun' | 'snapshot' | 'waitingApprovals'>

/** A workflow that stays here while the hub has the rest: a watch's, made for one of this server's chats. */
export const workflowStaysHere = (w: Pick<Workflow, 'watch'>): boolean => w.watch !== undefined

// A name that isn't one of this server's own may be a hub workflow's: said plainly, since the list shows both.
export const HUB_RUN_FROM_CHAT = 'No workflow here has that name. Workflows on your hub run from the Workflows view.'

const BY_WORKFLOW = ['remove', 'history', 'version', 'duplicate', 'setEnabled', 'run', 'webhook', 'newSecret', 'dropDraft'] as const
const BY_RUN = ['getRun', 'stop', 'continueCap', 'retry', 'approve'] as const

/** `workflows:*` while the Workflows module is on: the hub's workflows in this server's names, plus its own watches'. */
export function hubWorkflowHandlers(handlers: HandlerMap, d: { client: Client; store: Store }): HandlerMap {
  const { client, store } = d
  const local = (m: string) => handlers[`workflows:${m}`]!
  const out: HandlerMap = { ...handlers }
  const onHub = async (m: string, a: unknown[]): Promise<unknown> => {
    const { label, you } = await client.youAre()
    const result = await client.workflows(m, a)
    if (m === 'duplicate' || m === 'setEnabled') return hubWorkflowToLocal(result as Workflow, label, you)
    if (m === 'getRun') return result ? hubWorkflowRunToLocal(result as WorkflowRun, label, you) : result
    // A saved version is a definition: only its steps name agents.
    if (m === 'version') return hubWorkflowToLocal(result as Workflow, label, you)
    return result
  }

  out['workflows:list'] = async (...a) => (client.workflowsOn() ? mergedWorkflows(client, store) : local('list')(...a))

  out['workflows:save'] = async (raw, meta) => {
    if (!client.workflowsOn()) return local('save')(raw, meta)
    const id = (raw as { id?: unknown } | null)?.id
    const mine = typeof id === 'string' ? await store.get(id) : null
    if (mine && workflowStaysHere(mine)) return local('save')(raw, meta)
    const { label, you } = await client.youAre()
    const saved = await client.workflows('save', [localWorkflowToHub(raw as Workflow, label, you), meta])
    return hubWorkflowToLocal(saved as Workflow, label, you)
  }

  for (const m of ['draftWebhook', 'checkMail', 'approvals'] as const) {
    out[`workflows:${m}`] = async (...a) => {
      if (!client.workflowsOn()) return local(m)(...a)
      if (m !== 'approvals') return client.workflows(m, a)
      // The hub's waiting approvals, then the ones of this server's own watch workflows.
      const own = await store.waitingApprovals()
      const ownIds = new Set((await store.snapshot()).workflows.filter(workflowStaysHere).map((w) => w.id))
      return [...((await client.workflows('approvals', [])) as WorkflowApproval[]), ...own.filter((x) => ownIds.has(x.workflowId))]
    }
  }

  for (const m of BY_WORKFLOW) {
    out[`workflows:${m}`] = async (...a) => {
      if (!client.workflowsOn()) return local(m)(...a)
      const mine = typeof a[0] === 'string' ? await store.get(a[0]) : null
      if (mine && workflowStaysHere(mine)) return local(m)(...a)
      return onHub(m, a)
    }
  }

  for (const m of BY_RUN) {
    out[`workflows:${m}`] = async (...a) => {
      if (!client.workflowsOn()) return local(m)(...a)
      // A run stored here is one of this server's own watch workflows'.
      if (typeof a[0] === 'string' && (await store.getRun(a[0]))) return local(m)(...a)
      return onHub(m, a)
    }
  }

  // A step test of this server's agent runs here; one of the hub's agents on the hub.
  out['workflows:testStep'] = async (draft, stepId, input) => {
    if (!client.workflowsOn()) return local('testStep')(draft, stepId, input)
    const step = (draft as Partial<Workflow> | null)?.steps?.find((s) => s.id === stepId)
    const agent = step && 'agent' in step ? step.agent : undefined
    if (typeof agent === 'string' && !agent.includes('@')) return local('testStep')(draft, stepId, input)
    const { label, you } = await client.youAre()
    return client.workflows('testStep', [localWorkflowToHub(draft as Workflow, label, you), stepId, input])
  }

  // `/run-workflow` in a chat here runs only this server's own workflows: a hub one has no chat of its own here to read.
  out['workflows:runFromChat'] = async (...a) => {
    if (!client.workflowsOn()) return local('runFromChat')(...a)
    try {
      return await local('runFromChat')(...a)
    } catch (e) {
      if (e instanceof Error && (e.message === WORKFLOW_NOT_FOUND || e.message === NO_WORKFLOW_NAMED)) throw new Error(HUB_RUN_FROM_CHAT)
      throw e
    }
  }
  return out
}

/** The hub's workflows in this server's names, then this server's own watch workflows with their runs. */
export async function mergedWorkflows(
  client: Pick<Client, 'workflows' | 'youAre'>,
  store: Pick<Store, 'snapshot'>
): Promise<WorkflowsSnapshot> {
  const { label, you } = await client.youAre()
  const hub = hubWorkflowsToLocal((await client.workflows('list', [])) as WorkflowsSnapshot, label, you)
  const own = await store.snapshot()
  const watches = own.workflows.filter(workflowStaysHere)
  const runs = { ...hub.runs }
  for (const w of watches) runs[w.id] = own.runs[w.id] ?? []
  return { ...hub, workflows: [...hub.workflows, ...watches], runs }
}

export interface HubStepsDeps {
  client: Client
  chats: Pick<ChatStore, 'get' | 'create' | 'update' | 'loadItems'>
  /** Sends the message under messageId; resolves once its turn has ended. */
  submit(chatId: string, text: string, messageId: string): Promise<unknown>
  running(chatId: string): boolean
  stop(chatId: string): void
  /** The folder a step with none saved runs in. */
  freshFolder(): Promise<string>
  newId(): string
  sleep?(ms: number): Promise<void>
}

const RESTART_TEXT = 'Interrupted by a restart'
const TURN_FAILED = 'The agent’s turn failed'
const CHECK_MS = 5_000

interface Active {
  runId: string
  slotId: string
  chatId: string | null
  messageId: string | null
}

const keyOf = (runId: string, slotId: string): string => `${runId}/${slotId}`

/**
 * Runs the hub workflows' step jobs for this server's agents: each is taken (so no second take runs it), its turn sent
 * in a chat here (made with the step's title, folder and model, or the step's earlier chat when it is still here), and
 * its chat, cost and end reported back. A slot the hub no longer lists as running was stopped there: its turn stops.
 */
export class HubSteps {
  private readonly active = new Map<string, Active>()
  private pulling: Promise<void> | null = null

  constructor(private readonly d: HubStepsDeps) {}

  pull(): Promise<void> {
    if (!this.d.client.workflowsOn()) return Promise.resolve()
    this.pulling ??= this.pullOnce().finally(() => {
      this.pulling = null
    })
    return this.pulling
  }

  /** A turn's cost here: told to the hub for the slot whose chat it is, so the run shows what it cost. */
  chatCost(chatId: string, usd: number): void {
    if (!(usd > 0)) return
    for (const a of this.active.values()) {
      if (a.chatId === chatId) void this.d.client.reportStep({ runId: a.runId, slotId: a.slotId, costUsd: usd }).catch(() => undefined)
    }
  }

  private async pullOnce(): Promise<void> {
    const { jobs, running } = await this.d.client.stepJobs()
    const open = new Set(running.map((r) => keyOf(r.runId, r.slotId)))
    // Stopped (or ended) on the hub: the turn here stops too.
    for (const [key, a] of this.active) {
      if (open.has(key) || jobs.some((j) => keyOf(j.runId, j.slotId) === key)) continue
      this.active.delete(key)
      if (a.chatId && this.d.running(a.chatId)) this.d.stop(a.chatId)
    }
    // Taken before a restart here: settled from the chat, or failed when it never got one.
    for (const r of running) {
      const key = keyOf(r.runId, r.slotId)
      if (this.active.has(key)) continue
      this.active.set(key, { ...r })
      void this.settleLater(r).catch(() => undefined)
    }
    if (jobs.length === 0) return
    const { label, you } = await this.d.client.youAre()
    for (const j of jobs) {
      const key = keyOf(j.runId, j.slotId)
      if (this.active.has(key)) continue
      const job = await this.d.client.takeStep(j.runId, j.slotId).catch(() => null)
      if (!job) continue
      const a: Active = { runId: j.runId, slotId: j.slotId, chatId: null, messageId: null }
      this.active.set(key, a)
      void this.runJob(a, { ...job, agent: hubToLocalName(job.agent, label, you) }).catch(() => undefined)
    }
  }

  private async runJob(a: Active, job: PeerStepJob): Promise<void> {
    let chatId: string
    try {
      chatId = await this.chatFor(job)
    } catch (e) {
      return this.end(a, { status: 'failed', error: e instanceof Error ? e.message : 'The step could not start its chat' })
    }
    const messageId = this.d.newId()
    a.chatId = chatId
    a.messageId = messageId
    // Told first, so a restart here finds the turn to settle.
    await this.d.client.reportStep({ runId: a.runId, slotId: a.slotId, chatId, messageId })
    try {
      await this.d.submit(chatId, job.prompt, messageId)
    } catch (e) {
      return this.end(a, { status: 'failed', error: e instanceof Error ? e.message : TURN_FAILED })
    }
    await this.settle(a)
  }

  private async chatFor(job: PeerStepJob): Promise<string> {
    if (job.earlierChat && (await this.d.chats.get(job.earlierChat))) return job.earlierChat
    const chat = await this.d.chats.create(job.agent, job.cwd || (await this.d.freshFolder()))
    await this.d.chats.update(chat.id, { title: job.title, ...(job.model ? { model: job.model } : {}) })
    return chat.id
  }

  // After a restart: the turn is followed until it ends (a queued message is sent by the start-up pump).
  private async settleLater(r: Active): Promise<void> {
    if (!r.chatId || !r.messageId) return this.end(r, { status: 'failed', error: RESTART_TEXT })
    const chat = await this.d.chats.get(r.chatId)
    if (!chat) return this.end(r, { status: 'failed', error: 'Chat was deleted' })
    const sleep = this.d.sleep ?? ((ms: number) => new Promise<void>((res) => setTimeout(res, ms)))
    while (this.active.has(keyOf(r.runId, r.slotId))) {
      const now = await this.d.chats.get(r.chatId)
      if (!now?.tasks?.some((t) => t.id === r.messageId) && !this.d.running(r.chatId)) break
      await sleep(CHECK_MS)
    }
    await this.settle(r)
  }

  private async settle(a: Active): Promise<void> {
    if (!a.chatId || !a.messageId) return
    const turn = turnOutcome(await this.d.chats.loadItems(a.chatId), a.messageId)
    if (!turn) return this.end(a, { status: 'failed', error: 'Replaced by an edit or resend' })
    if (turn.kind === 'ok') return this.end(a, { status: 'done', output: (turn.reply ?? '').slice(0, OUTPUT_MAX) })
    const error =
      turn.kind === 'paused'
        ? 'Paused by you'
        : turn.kind === 'stopped'
          ? 'Stopped'
          : turn.kind === 'interrupted'
            ? RESTART_TEXT
            : (turn.error ?? TURN_FAILED)
    return this.end(a, { status: 'failed', error })
  }

  private async end(a: Active, end: { status: 'done'; output: string } | { status: 'failed'; error: string }): Promise<void> {
    const key = keyOf(a.runId, a.slotId)
    if (!this.active.has(key)) return // stopped on the hub: nothing to tell
    this.active.delete(key)
    await this.d.client.reportStep({ runId: a.runId, slotId: a.slotId, end }).catch(() => undefined)
  }
}
