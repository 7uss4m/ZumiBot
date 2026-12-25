import type { IncomingMessage, ServerResponse } from 'node:http'
import { isUserOnlyAgent } from '@zumibot/shared/engine'
import {
  PEER_CAPS,
  PEER_V,
  checkPeerAskBody,
  checkPeerPairBody,
  checkPeerSideBody,
  type PeerAgent,
  type PeerPairAnswer,
  type PeerPoll
} from '@zumibot/shared/peers'
import type { AgentSummary } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { ATTACH_MAX_BYTES } from '@zumibot/shared/attachments'
import { MINIAPP_FILE_MAX } from '@zumibot/shared/miniApps'
import {
  HUB_MINIAPP_METHODS,
  HUB_NIGHT_METHODS,
  HUB_ROUTINE_METHODS,
  HUB_V,
  HUB_WORKFLOW_METHODS,
  checkHubAgentBody,
  checkHubCallBody,
  checkHubRunReport,
  checkHubRunRef,
  checkHubStepRef,
  checkHubStepReport,
  checkHubTaskReport
} from '@zumibot/shared/hub'
import { clientIp } from '../auth/guard'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import type { HubOwner } from '../core/hub/hubOwner'
import type { HubRoutines } from '../core/hub/hubRoutines'
import type { HubWorkflows } from '../core/hub/hubWorkflows'
import type { HubMiniApps } from '../core/hub/hubMiniApps'
import type { HubNightShift } from '../core/hub/hubNightShift'
import { serveAttachment } from './attachments'
import type { Limiter } from '../auth/rateLimit'
import { PeerLimitError, type PeerAskRegistry } from '../core/peers/peerAsks'
import type { InboundPeer, PeerStore } from '../core/peers/peerStore'
import type { createPeerTeleport } from './peerTeleport'
import { readBody } from './body'
import { sendJson } from './headers'

export interface PeerHandlerDeps {
  store: Pick<PeerStore, 'redeem' | 'inboundByToken' | 'serverId'>
  registry: Pick<PeerAskRegistry, 'start' | 'poll' | 'stop' | 'startSide' | 'pollSide' | 'stopSide'>
  /** The registry's own boot id: an unknown id answers with it, so the asker sees the restart. */
  bootId: string
  agents(): Promise<AgentSummary[]>
  /** Only a server with a public address is an owner: every route is a plain 404 in Local mode. */
  mode: 'vps' | 'local'
  /** Its own instance, never the login one. */
  limiter: Limiter
  /** Moving chats between two of the user's servers (docs/architecture/teleport.md); absent: those routes are 404. */
  teleport?: ReturnType<typeof createPeerTeleport>
  now?: () => number
  /** The hub's board for paired servers marked mine (docs/architecture/hub.md); absent: those routes are a 404. */
  hub?: {
    owner: Pick<HubOwner, 'info' | 'call' | 'agent' | 'tasks' | 'report' | 'ack' | 'changes' | 'assignees'>
    files: Pick<AttachmentStore, 'stageBytes' | 'chatFile' | 'stagedFile'>
    /** The hub's routines (absent: those routes are a 404). */
    routines?: Pick<HubRoutines, 'call' | 'jobs' | 'take' | 'report'>
    /** The hub's workflows (absent: those routes are a 404). */
    workflows?: Pick<HubWorkflows, 'call' | 'jobs' | 'take' | 'report'>
    /** The hub's apps (absent: that route is a 404). */
    miniapps?: Pick<HubMiniApps, 'call'>
    nightshift?: Pick<HubNightShift, 'call'>
  }
}

// A hub call carries a card edit or an agent's add of 50 items with their notes, so it gets the to-do bridge's own limit.
const HUB_BODY_BYTES = 1024 * 1024
const APP_BODY_BYTES = 2 * MINIAPP_FILE_MAX + 64 * 1024

// Every error body is one of these, so nothing a caller sent or a store said can leak through an answer.
const ERR = {
  unauthorized: { error: 'Unauthorized' },
  badRequest: { error: 'Bad request' },
  tooLarge: { error: 'Too large' },
  tooMany: { error: 'Too many' },
  notFound: { error: 'Not found' },
  server: { error: 'Server error' }
} as const

const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/
const ID = /^[A-Za-z0-9_-]{1,64}$/
const MAX_JSON_DEPTH = 32
const NAME_MAX = 100
// One authenticated peer may make this many requests a minute; a long-poll counts as one.
const BUDGET_PER_MIN = 300
const BUDGET_WINDOW_MS = 60_000

function reply(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  sendJson(res, status, body, { 'Cache-Control': 'no-store', ...extra })
}

// Scans the raw text, so deep nesting never reaches JSON.parse.
function tooDeep(text: string): boolean {
  let depth = 0
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      if (c === '\\') i++
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '[' || c === '{') {
      if (++depth > MAX_JSON_DEPTH) return true
    } else if (c === ']' || c === '}') depth--
  }
  return false
}

type HubKind =
  | 'hubInfo'
  | 'todosCall'
  | 'todosAgent'
  | 'todosReport'
  | 'todosTasks'
  | 'todosAck'
  | 'todosChanges'
  | 'todosAssignees'
  | 'todosStage'
  | 'routinesCall'
  | 'routinesJobs'
  | 'routinesTake'
  | 'routinesReport'
  | 'workflowsCall'
  | 'workflowsJobs'
  | 'workflowsTake'
  | 'workflowsReport'
  | 'miniappsCall'
  | 'nightshiftCall'
type Route =
  | { kind: 'pair' | 'agents' | 'asks' | 'side' }
  | { kind: 'teleport'; rest: string }
  | { kind: 'ask' | 'sideOne'; id: string }
  | { kind: HubKind }
  | { kind: 'todosFile'; id: string }

// The hub's routes (docs/architecture/hub.md): `hub` and `todos/...`, for a peer marked mine only.
function hubRouteOf(method: string, parts: string[]): Route | null {
  const p = parts.join('/')
  if (p === 'hub' && method === 'GET') return { kind: 'hubInfo' }
  if (method === 'POST') {
    if (p === 'todos/call') return { kind: 'todosCall' }
    if (p === 'todos/agent') return { kind: 'todosAgent' }
    if (p === 'todos/tasks') return { kind: 'todosReport' }
    if (p === 'todos/tasks/ack') return { kind: 'todosAck' }
    if (p === 'todos/stage') return { kind: 'todosStage' }
    if (p === 'routines/call') return { kind: 'routinesCall' }
    if (p === 'routines/take') return { kind: 'routinesTake' }
    if (p === 'routines/report') return { kind: 'routinesReport' }
    if (p === 'workflows/call') return { kind: 'workflowsCall' }
    if (p === 'workflows/take') return { kind: 'workflowsTake' }
    if (p === 'workflows/report') return { kind: 'workflowsReport' }
    if (p === 'miniapps/call') return { kind: 'miniappsCall' }
    if (p === 'nightshift/call') return { kind: 'nightshiftCall' }
  }
  if (method === 'GET') {
    if (p === 'todos/tasks') return { kind: 'todosTasks' }
    if (p === 'todos/changes') return { kind: 'todosChanges' }
    if (p === 'todos/assignees') return { kind: 'todosAssignees' }
    if (p === 'routines/jobs') return { kind: 'routinesJobs' }
    if (p === 'workflows/jobs') return { kind: 'workflowsJobs' }
    if (parts.length === 3 && parts[0] === 'todos' && parts[1] === 'files') return { kind: 'todosFile', id: parts[2]! }
  }
  return null
}

const HUB_KINDS = new Set<string>([
  'hubInfo',
  'todosCall',
  'todosAgent',
  'todosReport',
  'todosTasks',
  'todosAck',
  'todosChanges',
  'todosAssignees',
  'todosStage',
  'todosFile',
  'routinesCall',
  'routinesJobs',
  'routinesTake',
  'routinesReport',
  'workflowsCall',
  'workflowsJobs',
  'workflowsTake',
  'workflowsReport',
  'miniappsCall',
  'nightshiftCall'
])

function routeOf(method: string, path: string): Route | null {
  const parts = path.split('/')
  if (
    parts[0] === 'hub' ||
    parts[0] === 'todos' ||
    parts[0] === 'routines' ||
    parts[0] === 'workflows' ||
    parts[0] === 'miniapps' ||
    parts[0] === 'nightshift'
  )
    return hubRouteOf(method, parts)
  const [head, raw] = parts
  if (head === 'teleport' && parts.length > 1) return { kind: 'teleport', rest: parts.slice(1).join('/') }
  if (parts.length === 1) {
    if (head === 'pair' && method === 'POST') return { kind: 'pair' }
    if (head === 'agents' && method === 'GET') return { kind: 'agents' }
    if (head === 'asks' && method === 'POST') return { kind: 'asks' }
    if (head === 'side' && method === 'POST') return { kind: 'side' }
    return null
  }
  if (parts.length === 2 && (head === 'asks' || head === 'side') && (method === 'GET' || method === 'DELETE')) {
    let id = ''
    try {
      id = decodeURIComponent(raw!)
    } catch {
      // Fails the id check below.
    }
    return { kind: head === 'asks' ? 'ask' : 'sideOne', id }
  }
  return null
}

// One clean line: cut at CR or LF, and any other control character (tab aside) becomes a space, since the asker refuses the list over one.
const firstLine = (s: string): string =>
  s
    .split(/[\r\n]/)
    .find((l) => l.trim() !== '')
    ?.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 500) ?? ''
const shortOrNull = (v: string | null): string | null => (v !== null && v.length <= NAME_MAX && !/[\u0000-\u001f\u007f]/.test(v) ? v : null)

/** The agents this peer may ask: on its list, loadable, never Zumi Bot, never a remote agent (its message would leave this machine again). */
function agentsFor(peer: InboundPeer, all: readonly AgentSummary[]): PeerAgent[] {
  // Exact names: two files may differ only in case, and only the exposed one is listed (and may run).
  const exposed = new Set(peer.agents)
  return all
    .filter(
      (a) =>
        a.error === null &&
        a.name.toLowerCase() !== ZUMI_BOT_NAME &&
        a.name.length <= NAME_MAX &&
        exposed.has(a.name) &&
        !isUserOnlyAgent(a)
    )
    .map((a) => ({ name: a.name, description: firstLine(a.description), color: shortOrNull(a.color), icon: shortOrNull(a.icon) }))
}

/** The routes under `/api/peer/`, called before the gate: auth is the bearer token alone, with no cookie and no Origin check. */
export function createPeerHandler(d: PeerHandlerDeps): (req: IncomingMessage, res: ServerResponse, path: string) => Promise<void> {
  const restarted = (): PeerPoll => ({ v: PEER_V, bootId: d.bootId, state: 'failed', pending: 0, chatId: '', refusal: 'restarted' })

  // Null: the answer was sent (the body was too large or not an object).
  async function readJson(
    req: IncomingMessage,
    res: ServerResponse,
    max: number = PEER_CAPS.bodyBytes
  ): Promise<Record<string, unknown> | null> {
    const declared = Number(req.headers['content-length'])
    // Connection: close, so an oversized body is not read; the socket goes down after the answer.
    if (Number.isFinite(declared) && declared > max) {
      reply(res, 413, ERR.tooLarge, { Connection: 'close' })
      return null
    }
    const raw = await readBody(req, max)
    if (raw === null) {
      reply(res, 413, ERR.tooLarge)
      return null
    }
    const text = raw.toString('utf8')
    let parsed: unknown = null
    if (!tooDeep(text)) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = null
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      reply(res, 400, ERR.badRequest)
      return null
    }
    return parsed as Record<string, unknown>
  }

  const versionOk = (v: unknown): boolean => v === PEER_V

  // A fixed window per inbound peer id. Its own count: it never touches the IP limiter.
  const now = d.now ?? Date.now
  const budget = new Map<string, { start: number; count: number }>()
  function overBudget(id: string): boolean {
    const t = now()
    let b = budget.get(id)
    if (!b || t - b.start >= BUDGET_WINDOW_MS) {
      // Entries of peers that went quiet (or were removed) go with the next new window.
      for (const [k, v] of budget) if (t - v.start >= BUDGET_WINDOW_MS) budget.delete(k)
      b = { start: t, count: 0 }
      budget.set(id, b)
    }
    return ++b.count > BUDGET_PER_MIN
  }

  async function pair(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
    const body = await readJson(req, res)
    if (!body) return
    if (!versionOk(body.v)) return reply(res, 409, { v: PEER_V })
    const checked = checkPeerPairBody(body)
    // No honest client sends a bad body, so it counts like a wrong code.
    if (!checked) {
      d.limiter.fail(ip)
      return reply(res, 400, ERR.badRequest)
    }
    const out = await d.store.redeem(checked.code, { serverId: checked.serverId, label: checked.label })
    if (!out) {
      d.limiter.fail(ip)
      return reply(res, 401, ERR.unauthorized)
    }
    // The new peer's own list: what it was invited to, not everything exposed to anyone.
    const peer = await d.store.inboundByToken(out.token)
    const answer: PeerPairAnswer = {
      v: PEER_V,
      serverId: await d.store.serverId(),
      token: out.token,
      agents: peer ? agentsFor(peer, await d.agents()) : []
    }
    reply(res, 200, answer)
  }

  async function start(req: IncomingMessage, res: ServerResponse, peer: InboundPeer, kind: 'asks' | 'side'): Promise<void> {
    const body = await readJson(req, res)
    if (!body) return
    if (!versionOk(body.v)) return reply(res, 409, { v: PEER_V })
    if (kind === 'asks') {
      const ask = checkPeerAskBody(body)
      if (!ask) return reply(res, 400, ERR.badRequest)
      // Only a server the user marked as their own may learn the source chat's id and title.
      if (!peer.mine) {
        delete ask.from.chatId
        delete ask.from.chatTitle
      }
      return begin(res, () => d.registry.start(peer, ask))
    }
    const side = checkPeerSideBody(body)
    if (!side) return reply(res, 400, ERR.badRequest)
    return begin(res, () => d.registry.startSide(peer, side))
  }

  // The audit row is written by the run itself, once the ask passed the owner's checks (wiring/peers.ts), not here.
  function begin(res: ServerResponse, startRun: () => PeerPoll): void {
    try {
      reply(res, 202, startRun())
    } catch (err) {
      if (!(err instanceof PeerLimitError)) throw err
      reply(res, 429, ERR.tooMany)
    }
  }

  /**
   * The hub's routes. Only a peer the user marked as their own may use them, and to any other they do not exist (404,
   * as for a server with no hub). Versions: `PEER_V` passed with the token; `HUB_V` rides in the query or the body.
   */
  async function hubRoute(req: IncomingMessage, res: ServerResponse, peer: InboundPeer, route: Route, url: URL): Promise<void> {
    const hub = d.hub
    if (!hub || !peer.mine) return reply(res, 404, ERR.notFound)
    const hubV = (v: unknown): boolean => v === HUB_V
    const json = async (max = HUB_BODY_BYTES): Promise<Record<string, unknown> | null> => {
      const body = await readJson(req, res, max)
      if (body && !hubV(body.v)) {
        reply(res, 409, { v: HUB_V })
        return null
      }
      return body
    }
    if (req.method === 'GET' && !hubV(Number(url.searchParams.get('v') || NaN))) return reply(res, 409, { v: HUB_V })
    switch (route.kind) {
      case 'hubInfo':
        return reply(res, 200, hub.owner.info(peer))
      case 'todosCall': {
        const body = await json()
        if (!body) return
        const call = checkHubCallBody(body)
        if (!call) return reply(res, 400, ERR.badRequest)
        return reply(res, 200, await hub.owner.call(call))
      }
      case 'todosAgent': {
        const body = await json()
        if (!body) return
        const call = checkHubAgentBody(body)
        if (!call) return reply(res, 400, ERR.badRequest)
        return reply(res, 200, await hub.owner.agent(peer, call))
      }
      case 'todosReport': {
        const body = await json()
        if (!body) return
        const r = checkHubTaskReport(body)
        if (!r) return reply(res, 400, ERR.badRequest)
        await hub.owner.report(peer, r)
        return reply(res, 200, { v: HUB_V })
      }
      case 'todosAck': {
        const body = await json()
        if (!body) return
        const ids = body.ids
        if (
          !Array.isArray(ids) ||
          ids.length > 500 ||
          !ids.every((x) => typeof x === 'string' && ID.test(x)) ||
          Object.keys(body).length !== 2
        )
          return reply(res, 400, ERR.badRequest)
        await hub.owner.ack(peer, ids as string[])
        return reply(res, 200, { v: HUB_V })
      }
      case 'todosTasks':
        return reply(res, 200, await hub.owner.tasks(peer))
      case 'todosAssignees':
        return reply(res, 200, { v: HUB_V, agents: await hub.owner.assignees(peer) })
      case 'todosChanges': {
        const since = Number(url.searchParams.get('since') ?? NaN)
        const wait = Number(url.searchParams.get('wait') ?? 0)
        // The poll ends with the socket: a client that hung up holds nothing.
        const gone = new AbortController()
        res.on('close', () => gone.abort())
        return reply(res, 200, await hub.owner.changes(Number.isFinite(since) ? since : -1, wait, gone.signal, peer.label))
      }
      case 'todosStage': {
        const raw = (req.headers['x-file-name'] ?? '') as string
        let name = ''
        try {
          name = decodeURIComponent(raw)
        } catch {
          name = ''
        }
        if (name === '' || name.length > 255 || /[\u0000-\u001f\u007f]/.test(name)) return reply(res, 400, ERR.badRequest)
        const declared = Number(req.headers['content-length'])
        if (Number.isFinite(declared) && declared > ATTACH_MAX_BYTES) return reply(res, 413, ERR.tooLarge, { Connection: 'close' })
        const bytes = await readBody(req, ATTACH_MAX_BYTES)
        if (!bytes) return reply(res, 413, ERR.tooLarge)
        const r = await hub.files.stageBytes(name, bytes)
        if (!r.ok) return reply(res, 400, ERR.badRequest)
        return reply(res, 200, { v: HUB_V, attachment: r.attachment })
      }
      case 'routinesCall':
      case 'routinesJobs':
      case 'routinesTake':
      case 'routinesReport':
        return routinesRoute(req, res, peer, route.kind, json)
      case 'workflowsCall':
      case 'workflowsJobs':
      case 'workflowsTake':
      case 'workflowsReport':
        return workflowsRoute(res, peer, route.kind, json)
      case 'miniappsCall': {
        const apps = d.hub?.miniapps
        if (!apps) return reply(res, 404, ERR.notFound)
        // A relayed file read's answer carries the file (JSON-escaped, so up to twice its size).
        const body = await json(APP_BODY_BYTES)
        if (!body) return
        const call = checkHubCallBody(body, HUB_MINIAPP_METHODS)
        if (!call) return reply(res, 400, ERR.badRequest)
        return reply(res, 200, await apps.call(peer, call))
      }
      case 'nightshiftCall': {
        const night = d.hub?.nightshift
        if (!night) return reply(res, 404, ERR.notFound)
        const body = await json()
        if (!body) return
        const call = checkHubCallBody(body, HUB_NIGHT_METHODS)
        if (!call) return reply(res, 400, ERR.badRequest)
        return reply(res, 200, await night.call(peer, call))
      }
      case 'todosFile': {
        const id = (route as { id: string }).id
        if (!ID.test(id)) return reply(res, 400, ERR.badRequest)
        return serveAttachment(req, res, hub.files as AttachmentStore, { chatId: 'todos', id }, false)
      }
    }
    return reply(res, 404, ERR.notFound)
  }

  async function routinesRoute(
    _req: IncomingMessage,
    res: ServerResponse,
    peer: InboundPeer,
    kind: 'routinesCall' | 'routinesJobs' | 'routinesTake' | 'routinesReport',
    json: () => Promise<Record<string, unknown> | null>
  ): Promise<void> {
    const routines = d.hub?.routines
    if (!routines) return reply(res, 404, ERR.notFound)
    if (kind === 'routinesJobs') return reply(res, 200, await routines.jobs(peer))
    const body = await json()
    if (!body) return
    if (kind === 'routinesCall') {
      const call = checkHubCallBody(body, HUB_ROUTINE_METHODS)
      if (!call) return reply(res, 400, ERR.badRequest)
      return reply(res, 200, await routines.call(peer, call))
    }
    if (kind === 'routinesTake') {
      const ref = checkHubRunRef(body)
      if (!ref) return reply(res, 400, ERR.badRequest)
      return reply(res, 200, await routines.take(peer, ref.routineId, ref.runId))
    }
    const report = checkHubRunReport(body)
    if (!report) return reply(res, 400, ERR.badRequest)
    await routines.report(peer, report)
    return reply(res, 200, { v: HUB_V })
  }

  async function workflowsRoute(
    res: ServerResponse,
    peer: InboundPeer,
    kind: 'workflowsCall' | 'workflowsJobs' | 'workflowsTake' | 'workflowsReport',
    json: () => Promise<Record<string, unknown> | null>
  ): Promise<void> {
    const workflows = d.hub?.workflows
    if (!workflows) return reply(res, 404, ERR.notFound)
    if (kind === 'workflowsJobs') return reply(res, 200, await workflows.jobs(peer))
    const body = await json()
    if (!body) return
    if (kind === 'workflowsCall') {
      const call = checkHubCallBody(body, HUB_WORKFLOW_METHODS)
      if (!call) return reply(res, 400, ERR.badRequest)
      return reply(res, 200, await workflows.call(peer, call))
    }
    if (kind === 'workflowsTake') {
      const ref = checkHubStepRef(body)
      if (!ref) return reply(res, 400, ERR.badRequest)
      return reply(res, 200, await workflows.take(peer, ref.runId, ref.slotId))
    }
    const report = checkHubStepReport(body)
    if (!report) return reply(res, 400, ERR.badRequest)
    return reply(res, 200, await workflows.report(peer, report))
  }

  async function handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    if (d.mode !== 'vps') return reply(res, 404, ERR.notFound)
    const ip = clientIp(req)
    const gate = d.limiter.check(ip)
    if (!gate.allowed) return reply(res, 429, ERR.tooMany, { 'Retry-After': String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))) })
    const method = (req.method ?? 'GET').toUpperCase()
    const route = routeOf(method, path)
    if (!route) return reply(res, 404, ERR.notFound)
    if (route.kind === 'pair') return pair(req, res, ip)

    const m = BEARER.exec(typeof req.headers.authorization === 'string' ? req.headers.authorization : '')
    const peer = m ? await d.store.inboundByToken(m[1]!) : null
    // A missing, malformed, wrong or revoked token all answer alike; each counts against the IP.
    if (!peer) {
      d.limiter.fail(ip)
      return reply(res, 401, ERR.unauthorized)
    }
    if (overBudget(peer.id)) return reply(res, 429, ERR.tooMany)

    // It has a version of its own, so an older server answers 404 and pairing stays as it is.
    if (route.kind === 'teleport')
      return d.teleport ? d.teleport(req, res, peer, route.rest, (status, body) => reply(res, status, body)) : reply(res, 404, ERR.notFound)

    const url = new URL(req.url ?? '/', 'http://localhost')
    if (HUB_KINDS.has(route.kind)) return hubRoute(req, res, peer, route, url)
    // A body carries `v`; a call without one carries it in the query.
    if (route.kind !== 'asks' && route.kind !== 'side' && !versionOk(Number(url.searchParams.get('v') || NaN)))
      return reply(res, 409, { v: PEER_V })

    switch (route.kind) {
      case 'agents':
        return reply(res, 200, { v: PEER_V, serverId: await d.store.serverId(), agents: agentsFor(peer, await d.agents()) })
      case 'asks':
      case 'side':
        return start(req, res, peer, route.kind)
      case 'ask':
      case 'sideOne': {
        if (!ID.test(route.id)) return reply(res, 400, ERR.badRequest)
        const side = route.kind === 'sideOne'
        if (method === 'DELETE') {
          if (side) d.registry.stopSide(peer.id, route.id)
          else d.registry.stop(peer.id, route.id)
          res.writeHead(204, { 'Cache-Control': 'no-store' })
          res.end()
          return
        }
        const wait = Number(url.searchParams.get('wait') ?? 0)
        const poll = side ? await d.registry.pollSide(peer.id, route.id, wait) : await d.registry.poll(peer.id, route.id, wait)
        if (poll) return reply(res, 200, poll)
        // Woken by a removal while it was held: the token is gone, which is not a restart.
        if (!(await d.store.inboundByToken(m![1]!))) return reply(res, 401, ERR.unauthorized)
        // Unknown to this peer: never started, forgotten, another peer's, or the server restarted. Not told apart.
        return reply(res, 200, restarted())
      }
    }
  }

  return async (req, res, path) => {
    try {
      await handle(req, res, path)
    } catch (err) {
      // The name only: a message could echo a header or a body.
      console.error('peer request failed:', err instanceof Error ? err.name : 'error')
      if (!res.headersSent) reply(res, 500, ERR.server)
      else res.destroy()
    }
  }
}
