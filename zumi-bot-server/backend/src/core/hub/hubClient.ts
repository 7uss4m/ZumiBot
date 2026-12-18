import {
  HUB_CAPS,
  HUB_V,
  checkHubInfo,
  hubUnreachableText,
  type HubAgentAnswer,
  type HubAgentBody,
  type HubAssignee,
  type HubModule,
  type HubRoutineJobs,
  type HubRoutineTaken,
  type HubRunReport,
  type HubSetting,
  type HubState,
  type HubStepJobs,
  type HubStepReport,
  type HubStepTaken,
  type HubTaskReport,
  type HubTasksAnswer
} from '@zumibot/shared/hub'
import { PEER_V } from '@zumibot/shared/peers'
import type { Attachment } from '@zumibot/shared/types'
import type { AddressLookup } from '../addressGuard'
import { isFatal, peerRequest, type Raw } from '../peers/peerClient'
import type { PeerStore } from '../peers/peerStore'

// The calling side of the hub (docs/architecture/hub.md): every board call of this server, when its hub holds the board,
// goes to the hub's `/api/peer/` routes with the pairing's own token, through the peer client's pinned, no-redirect
// request. Nothing here logs, and no error text holds a token, a path or what the hub said beyond its own plain sentence.

const CALL_MS = 15_000
const HOOK_MS = 5_000
const FILE_MS = 60_000
// A short drop (a Wi-Fi that reconnects) heals by itself: three more tries before the hub reads unreachable.
const RETRY_MS: readonly number[] = [1_000, 2_000, 4_000]
// The calls that change nothing: safe to send again even when the answer was lost.
const READS = new Set(['board', 'list', 'get', 'getRun', 'getState', 'getData', 'history', 'version', 'reports', 'approvals'])

interface CallOpts {
  signal?: AbortSignal
  /** It changes nothing on the hub. A GET always is one. */
  read?: boolean
  /** No retries: a turn hook must not hold its turn. */
  once?: boolean
}

/** A refusal the user or the agent reads: a fixed sentence naming the hub, or the hub's own plain one. */
export class HubError extends Error {
  constructor(
    message: string,
    readonly state: HubState | null = null
  ) {
    super(message)
    this.name = 'HubError'
  }
}

export const hubText = {
  unreachable: hubUnreachableText,
  revoked: (l: string) => `Hub (${l}) removed this server. Pair with it again in Settings › Peers.`,
  version: (l: string) => `Hub (${l}) runs another ZumiBot version. Update both.`,
  notMine: (l: string) => `Hub (${l}) doesn't hold this server as yours. Mark it as yours there, in Settings › Peers.`,
  unsupported: (l: string) => `Hub (${l}) doesn't serve the board yet. Update it.`,
  busy: (l: string) => `Hub (${l}) is busy. Try again in a minute.`,
  off: 'No hub is set.'
}

export interface HubClientDeps {
  store: Pick<PeerStore, 'hub' | 'outbound' | 'tokenOf' | 'updateOutbound'>
  lookup?: AddressLookup
  /** The hub's state moved: Settings and the board's banner show it. */
  onState?(state: HubState): void
  /** The waits between tries; injected so tests don't wait. */
  retryMs?: readonly number[]
}

interface Target {
  peerId: string
  label: string
  url: string
  token: string
}

const parse = (body: string): unknown => {
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve()
    const done = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })

export class HubClient {
  private state: HubState = 'off'
  private you: string | null = null
  private servedList: HubModule[] = []

  constructor(private readonly d: HubClientDeps) {}

  /** The hub setting, or null when none is set. */
  setting(): HubSetting | null {
    return this.d.store.hub()
  }

  /** Whether this server's board lives on its hub. */
  boardOn(): boolean {
    return this.d.store.hub()?.modules.board === true
  }

  /** Whether this server's Night Shift is its hub's: it needs the board there too, since a shift runs the board's cards. */
  missionsOn(): boolean {
    const m = this.d.store.hub()?.modules
    return m?.missions === true && m.board === true
  }

  /** Whether this server's apps live on its hub (their chats stay where they are). */
  appsOn(): boolean {
    return this.d.store.hub()?.modules.apps === true
  }

  /** Whether this server's workflows live on its hub (its own watches' workflows stay here, as the watches do). */
  workflowsOn(): boolean {
    return this.d.store.hub()?.modules.workflows === true
  }

  /** Whether this server's routines live on its hub (its own watches stay here: they belong to its chats). */
  routinesOn(): boolean {
    return this.d.store.hub()?.modules.routines === true
  }

  /** What the hub said it serves at the last check (empty before one). */
  served(): readonly HubModule[] {
    return this.servedList
  }

  status(): { state: HubState; you: string | null } {
    return { state: this.d.store.hub() ? this.state : 'off', you: this.you }
  }

  /** This server's label on the hub (its agents are `name@you` there); asks the hub once when not known yet. */
  async youAre(): Promise<{ label: string; you: string }> {
    const t = await this.target()
    if (this.you === null) await this.check()
    if (this.you === null) throw new HubError(hubText.unreachable(t.label), 'unreachable')
    return { label: t.label, you: this.you }
  }

  /** Asks the hub what it serves and who we are there; the new state. */
  async check(peerId?: string): Promise<HubState> {
    let t: Target
    try {
      t = await this.target(peerId)
    } catch (e) {
      return e instanceof HubError && e.state ? this.mark(e.state) : 'off'
    }
    const r = await this.request(t, 'GET', `/api/peer/hub?v=${HUB_V}`, CALL_MS, undefined, undefined, undefined, { force: true })
    const state = this.stateOf(r)
    if (state !== 'ok' || !r.ok) return this.mark(state)
    const info = checkHubInfo(parse(r.body))
    if (!info || info.v !== HUB_V) return this.mark('unsupported')
    if (!info.modules.includes('board')) return this.mark('unsupported')
    this.you = info.you
    this.servedList = info.modules
    return this.mark('ok')
  }

  /** One of the hub's own `todos:*` methods. Throws the hub's sentence for a refusal. */
  async call(method: string, args: unknown[]): Promise<unknown> {
    const answer = (await this.json('POST', '/api/peer/todos/call', { v: HUB_V, method, args }, CALL_MS, { read: READS.has(method) })) as {
      result?: unknown
      error?: unknown
    }
    if (typeof answer.error === 'string') throw new Error(answer.error)
    return answer.result
  }

  async agent(body: Omit<HubAgentBody, 'v'>, timeoutMs = CALL_MS, once = false): Promise<HubAgentAnswer> {
    const answer = (await this.json('POST', '/api/peer/todos/agent', { v: HUB_V, ...body }, timeoutMs, {
      once
    })) as unknown as HubAgentAnswer & {
      error?: unknown
    }
    if (typeof answer.error === 'string') throw new Error(answer.error)
    return answer
  }

  /** A turn hook: short, and a failure is the caller's to swallow. */
  hook(body: Omit<HubAgentBody, 'v'>): Promise<HubAgentAnswer> {
    return this.agent(body, HOOK_MS, true)
  }

  async report(r: Omit<HubTaskReport, 'v'>): Promise<void> {
    await this.json('POST', '/api/peer/todos/tasks', { v: HUB_V, ...r }, CALL_MS)
  }

  async tasks(): Promise<HubTasksAnswer> {
    const a = (await this.json('GET', `/api/peer/todos/tasks?v=${HUB_V}`, undefined, CALL_MS)) as unknown as HubTasksAnswer
    if (!Array.isArray(a.cards) || !Array.isArray(a.outbox)) throw new HubError(hubText.unsupported(await this.label()), 'unsupported')
    return a
  }

  async ack(ids: string[]): Promise<void> {
    if (ids.length > 0) await this.json('POST', '/api/peer/todos/tasks/ack', { v: HUB_V, ids }, CALL_MS)
  }

  async assignees(): Promise<HubAssignee[]> {
    const a = (await this.json('GET', `/api/peer/todos/assignees?v=${HUB_V}`, undefined, CALL_MS)) as { agents?: unknown }
    return Array.isArray(a.agents) ? (a.agents as HubAssignee[]) : []
  }

  /** Held by the hub until its board changes (or `wait` seconds pass); the hub's change counter and boot id. */
  async changes(since: number, signal: AbortSignal): Promise<{ tick: number; bootId: string }> {
    const a = (await this.json(
      'GET',
      `/api/peer/todos/changes?v=${HUB_V}&since=${since}&wait=${HUB_CAPS.waitS}`,
      undefined,
      (HUB_CAPS.waitS + 10) * 1000,
      { signal }
    )) as { tick?: unknown; bootId?: unknown }
    if (typeof a.tick !== 'number' || typeof a.bootId !== 'string')
      throw new HubError(hubText.unsupported(await this.label()), 'unsupported')
    return { tick: a.tick, bootId: a.bootId }
  }

  /** One of the hub's own `routines:*` methods. Throws the hub's sentence for a refusal. */
  async routines(method: string, args: unknown[]): Promise<unknown> {
    const answer = (await this.json('POST', '/api/peer/routines/call', { v: HUB_V, method, args }, CALL_MS, {
      read: READS.has(method)
    })) as {
      result?: unknown
      error?: unknown
    }
    if (typeof answer.error === 'string') throw new Error(answer.error)
    return answer.result
  }

  /** The runs of hub routines waiting for this server. */
  async routineJobs(): Promise<HubRoutineJobs['jobs']> {
    const a = (await this.json('GET', `/api/peer/routines/jobs?v=${HUB_V}`, undefined, CALL_MS)) as { jobs?: unknown }
    if (!Array.isArray(a.jobs)) throw new HubError(hubText.unsupported(await this.label()), 'unsupported')
    return a.jobs as HubRoutineJobs['jobs']
  }

  /** Takes a waiting run; null when another take got it first or it is gone. */
  async takeRun(routineId: string, runId: string): Promise<HubRoutineTaken | null> {
    const a = (await this.json('POST', '/api/peer/routines/take', { v: HUB_V, routineId, runId }, CALL_MS)) as unknown as
      HubRoutineTaken | { error?: unknown }
    return 'routine' in a && 'run' in a ? a : null
  }

  async reportRun(r: Omit<HubRunReport, 'v'>): Promise<void> {
    await this.json('POST', '/api/peer/routines/report', { v: HUB_V, ...r }, CALL_MS)
  }

  /** One of the hub's Night Shift operations (`HUB_NIGHT_METHODS`). Throws the hub's sentence for a refusal. */
  async nightshift(method: string, args: unknown[]): Promise<unknown> {
    const answer = (await this.json('POST', '/api/peer/nightshift/call', { v: HUB_V, method, args }, CALL_MS, {
      read: READS.has(method)
    })) as {
      result?: unknown
      error?: unknown
    }
    if (typeof answer.error === 'string') throw new Error(answer.error)
    return answer.result
  }

  /** One of the hub's app operations (`HUB_MINIAPP_METHODS`). Throws the hub's sentence for a refusal. */
  async miniapps(method: string, args: unknown[], timeoutMs = CALL_MS): Promise<unknown> {
    const answer = (await this.json('POST', '/api/peer/miniapps/call', { v: HUB_V, method, args }, timeoutMs, {
      read: READS.has(method)
    })) as {
      result?: unknown
      error?: unknown
    }
    if (typeof answer.error === 'string') throw new Error(answer.error)
    return answer.result
  }

  /** One of the hub's own `workflows:*` methods. Throws the hub's sentence for a refusal. */
  async workflows(method: string, args: unknown[]): Promise<unknown> {
    const answer = (await this.json('POST', '/api/peer/workflows/call', { v: HUB_V, method, args }, CALL_MS, {
      read: READS.has(method)
    })) as {
      result?: unknown
      error?: unknown
    }
    if (typeof answer.error === 'string') throw new Error(answer.error)
    return answer.result
  }

  /** The hub workflows' step jobs for this server, and the steps it took that are still open there. */
  async stepJobs(): Promise<Omit<HubStepJobs, 'v'>> {
    const a = (await this.json('GET', `/api/peer/workflows/jobs?v=${HUB_V}`, undefined, CALL_MS)) as Partial<HubStepJobs>
    if (!Array.isArray(a.jobs) || !Array.isArray(a.running)) throw new HubError(hubText.unsupported(await this.label()), 'unsupported')
    return { jobs: a.jobs, running: a.running }
  }

  /** Takes a step job; null when another take got it first or it is gone. */
  async takeStep(runId: string, slotId: string): Promise<HubStepTaken['job'] | null> {
    const a = (await this.json('POST', '/api/peer/workflows/take', { v: HUB_V, runId, slotId }, CALL_MS)) as Partial<HubStepTaken>
    return a.job && typeof a.job === 'object' ? a.job : null
  }

  /** false: the hub has no such step of this server's any more (the run was removed). */
  async reportStep(r: Omit<HubStepReport, 'v'>): Promise<boolean> {
    const a = (await this.json('POST', '/api/peer/workflows/report', { v: HUB_V, ...r }, CALL_MS)) as { error?: unknown }
    return typeof a.error !== 'string'
  }

  /** A card's file on the hub, or null when it is gone. */
  async file(id: string): Promise<{ bytes: Buffer; type: string } | null> {
    const t = await this.target()
    const r = await this.request(
      t,
      'GET',
      `/api/peer/todos/files/${encodeURIComponent(id)}?v=${HUB_V}`,
      FILE_MS,
      undefined,
      undefined,
      30 * 1024 * 1024
    )
    if (r.ok && r.status === 404) return null
    this.throwFor(t, r)
    return r.ok ? { bytes: r.bytes, type: r.type } : null
  }

  /** Stages a file on the hub; the hub's attachment (its id goes into a `todos:edit` there). */
  async stage(name: string, bytes: Buffer): Promise<Attachment> {
    const t = await this.target()
    const r = await this.request(t, 'POST', `/api/peer/todos/stage?v=${HUB_V}`, FILE_MS, bytes, { 'X-File-Name': encodeURIComponent(name) })
    this.throwFor(t, r)
    const a = r.ok ? (parse(r.body) as { attachment?: Attachment } | null) : null
    if (!a?.attachment) throw new HubError(hubText.unreachable(t.label), 'unreachable')
    return a.attachment
  }

  private async label(): Promise<string> {
    return (await this.target().catch(() => null))?.label ?? 'hub'
  }

  private async target(peerId?: string): Promise<Target> {
    const id = peerId ?? this.d.store.hub()?.peerId
    if (!id) throw new HubError(hubText.off, 'off')
    const peer = (await this.d.store.outbound()).find((p) => p.id === id)
    const token = peer ? await this.d.store.tokenOf(id) : null
    if (!peer || !token) throw new HubError(hubText.revoked(peer?.label ?? 'hub'), 'revoked')
    return { peerId: id, label: peer.label, url: peer.url, token }
  }

  private async request(
    t: Target,
    method: 'GET' | 'POST',
    path: string,
    timeoutMs: number,
    body?: string | Buffer,
    headers?: Record<string, string>,
    maxBytes: number = HUB_CAPS.answerBytes,
    o: CallOpts & { force?: boolean } = {}
  ): Promise<Raw> {
    const send = () => this.send(t, method, path, timeoutMs, body, headers, maxBytes, o.signal)
    let r = await send()
    // A hub known to be away fails at once (the worker's loop keeps looking), unless it is asked on purpose.
    if (o.once || (this.state === 'unreachable' && !o.force)) return r
    for (const ms of this.d.retryMs ?? RETRY_MS) {
      // A change goes again only when the hub never saw it, so nothing is done twice.
      if (r.ok || isFatal(r) || o.signal?.aborted) return r
      if (!r.unsent && !((o.read || method === 'GET') && r.code !== 'ETIMEDOUT' && r.code !== 'TOOBIG')) return r
      await sleep(ms, o.signal)
      if (o.signal?.aborted) return r
      r = await send()
    }
    return r
  }

  private send(
    t: Target,
    method: 'GET' | 'POST',
    path: string,
    timeoutMs: number,
    body: string | Buffer | undefined,
    headers: Record<string, string> | undefined,
    maxBytes: number,
    signal: AbortSignal | undefined
  ): Promise<Raw> {
    return peerRequest({
      url: new URL(path, t.url),
      method,
      token: t.token,
      ...(body !== undefined ? { body } : {}),
      ...(Buffer.isBuffer(body) ? { contentType: 'application/octet-stream' } : {}),
      ...(headers ? { headers } : {}),
      maxBytes,
      timeoutMs,
      ...(signal ? { signal } : {}),
      ...(this.d.lookup ? { lookup: this.d.lookup } : {})
    })
  }

  private async json(
    method: 'GET' | 'POST',
    path: string,
    body: object | undefined,
    timeoutMs: number,
    o: CallOpts = {}
  ): Promise<Record<string, unknown>> {
    const t = await this.target()
    const r = await this.request(
      t,
      method,
      path,
      timeoutMs,
      body === undefined ? undefined : JSON.stringify(body),
      undefined,
      HUB_CAPS.answerBytes,
      o
    )
    this.throwFor(t, r)
    const out = r.ok ? parse(r.body) : null
    if (!out || typeof out !== 'object' || Array.isArray(out)) throw new HubError(hubText.unreachable(t.label), this.mark('unreachable'))
    return out as Record<string, unknown>
  }

  private stateOf(r: Raw): HubState {
    if (!r.ok) return 'unreachable'
    if (r.status === 401) return 'revoked'
    if (r.status === 404) return 'notMine'
    if (r.status === 409) return 'unsupported'
    if (r.status >= 200 && r.status < 300) return 'ok'
    return 'unreachable'
  }

  // A good answer marks the hub ok; anything else throws its fixed sentence and marks the state.
  private throwFor(t: Target, r: Raw): void {
    if (r.ok && r.status === 429) throw new HubError(hubText.busy(t.label))
    if (r.ok && r.status === 400) throw new HubError('The hub refused that request.')
    const state = this.stateOf(r)
    if (state === 'ok') {
      this.mark('ok')
      return
    }
    // A 404 from the peer API: a hub not marked mine, or one with no hub routes (an older version).
    const text = !r.ok && isFatal(r) ? hubText.unreachable(t.label) : hubText[state === 'off' ? 'unreachable' : state](t.label)
    this.mark(state)
    if (state === 'revoked') void this.d.store.updateOutbound(t.peerId, { state: 'revoked' }).catch(() => undefined)
    throw new HubError(text, state)
  }

  private mark(state: HubState): HubState {
    if (state !== this.state) {
      this.state = state
      try {
        this.d.onState?.(state)
      } catch {
        // A listener never breaks a call.
      }
    }
    return state
  }
}

/** The peer API version a hub call carries with its token (the routes check `HUB_V` beside it). */
export const HUB_PEER_V = PEER_V
