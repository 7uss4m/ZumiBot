import { FLEET_CAPS, FLEET_V, jsonBytes, type FleetOpenTarget, type FleetReport, type FleetWaiting, type Json } from '@zumibot/shared/fleet'
import { ASK_REPLY_MAX } from '@zumibot/shared/agentAsk'
import { FEEDBACK_MAX_CHARS } from '@zumibot/shared/plans'
import type { AgentSummary, ApprovalDecision, ChatMeta } from '@zumibot/shared/types'
import type { InboxAnswer, WaitingEntry } from './inbox'

/** The page re-reports on every streamed token's state change; the trailing wait keeps that to a few a second. */
export const REPORT_DEBOUNCE_MS = 300

// A room carries only its members' names: its sessions, queued prompts and handoff text stay on its own server.
export type FleetChat = Pick<ChatMeta, 'id' | 'agentName' | 'title' | 'inFlight' | 'asked' | 'workflow'> & { group?: { members: string[] } }
// builtIn beyond the spec's list: the card's BotIcon reads it. Never filePath, prompts or commands.
export type FleetAgent = Pick<AgentSummary, 'name' | 'color' | 'icon' | 'builtIn' | 'provider'>

/** What a foreign entry's card reads from its own server: that server's chats and agents, filled to the full types. */
export interface ForeignOrigin {
  serverId: string
  label: string
  key: string
  chats: ChatMeta[]
  agents: AgentSummary[]
}
export interface ForeignLine {
  serverId: string
  label: string
  count: number
  reason: 'version' | 'size'
}
export interface MergedInbox {
  entries: WaitingEntry[]
  origins: ReadonlyMap<string, ForeignOrigin>
  lines: ForeignLine[]
}

const DECISIONS: readonly string[] = ['allow-once', 'allow-chat', 'allow-agent', 'allow-step', 'deny']

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const byAge = (a: { since: number; key: string }, b: { since: number; key: string }): number =>
  a.since - b.since || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/**
 * A JSON copy of v if the shell's validator would take it (plain, not too deep or wide, under `max` bytes), else null.
 * A cycle, or one entry the validator refuses, must cost that entry only, never the whole report.
 */
function copyUnder(v: unknown, max: number): Json | null {
  try {
    const text = JSON.stringify(v)
    // Bytes are never fewer than characters: the cheap test spares encoding a huge entry on every report.
    if (text === undefined || text.length > max) return null
    const copy = JSON.parse(text) as Json
    // Measured where it will sit (report -> waiting/chats/agents -> it), so its depth counts as the shell's walk counts
    // it; the wrapping adds exactly the 4 bytes of `[[` and `]]`.
    const n = jsonBytes([[copy]])
    return n === null || n - 4 > max ? null : copy
  } catch {
    return null
  }
}

/** This page's report: the oldest 100 entries (one over 256 KB as a stub), and only the chats and agents they name. */
export function buildReport(o: {
  entries: readonly WaitingEntry[]
  chats: readonly ChatMeta[]
  agents: readonly AgentSummary[]
  unread: boolean
  running: boolean
  newMessages: boolean
}): FleetReport {
  const sent: WaitingEntry[] = []
  const waiting: Json[] = []
  // A Coach suggestion carries whole agent, memory and CLAUDE.md files and their paths: it stays on its own server, and
  // home shows it only inside the counted-but-not-sent line ("<n> waiting on <label>"). A reminder is local to the server
  // that holds it (a sync can copy the file, and both would fire it): it is neither sent nor counted.
  // A website visitor's chat raises no card, but nothing about it may leave this server's home if one ever did.
  const embedIds = new Set(o.chats.filter((c) => c.embed).map((c) => c.id))
  // An Autoskill offer quotes the user's own requests from many chats: it stays here too, neither sent nor counted.
  const own = o.entries.filter((e) => e.kind !== 'reminder' && e.kind !== 'autoskill' && !('chatId' in e && embedIds.has(e.chatId)))
  const relayable = own.filter((e) => e.kind !== 'coach')
  for (const e of [...relayable].sort(byAge).slice(0, FLEET_CAPS.entries)) {
    const copy = copyUnder(e, FLEET_CAPS.entryBytes)
    if (copy !== null) {
      sent.push(e)
      waiting.push(copy)
    } else {
      waiting.push({ stub: true, key: e.key, since: e.since })
    }
  }

  const chatIds = new Set<string>()
  for (const e of sent) if (e.kind === 'card' || e.kind === 'handoff' || e.kind === 'peerReply') chatIds.add(e.chatId)
  const chats = o.chats.filter((c) => chatIds.has(c.id))

  // Who a card names: the asking agent, the chat's agent, a room's members, the agent that asked an A to B chat.
  const names = new Set<string>()
  for (const e of sent) {
    if (e.kind === 'card' || e.kind === 'handoff' || e.kind === 'peerReply') {
      if (e.item.agent) names.add(e.item.agent)
    } else if (e.kind === 'todo' && e.item.task?.agent) names.add(e.item.task.agent)
  }
  for (const c of chats) {
    if (c.agentName) names.add(c.agentName)
    for (const m of c.group?.members ?? []) names.add(m)
    if (c.asked && !c.asked.peer) names.add(c.asked.by)
  }

  return {
    v: FLEET_V,
    counts: { waiting: own.length, unread: o.unread, running: o.running, newMessages: o.newMessages },
    waiting,
    chats: chats.flatMap((c) => {
      // Typed, so a field added to FleetChat is a deliberate choice here.
      const f: FleetChat = {
        id: c.id,
        agentName: c.agentName,
        title: c.title,
        inFlight: c.inFlight,
        asked: c.asked,
        workflow: c.workflow,
        ...(c.group ? { group: { members: [...c.group.members] } } : {})
      }
      const copy = copyUnder(f, FLEET_CAPS.entryBytes)
      return copy === null ? [] : [copy]
    }),
    agents: o.agents
      .filter((a) => names.has(a.name))
      .flatMap((a) => {
        const f: FleetAgent = { name: a.name, color: a.color, icon: a.icon, builtIn: a.builtIn, provider: a.provider }
        const copy = copyUnder(f, FLEET_CAPS.entryBytes)
        return copy === null ? [] : [copy]
      })
  }
}

const exact = (o: Record<string, unknown>, required: string[], optional: string[] = []): boolean =>
  required.every((k) => k in o) && Object.keys(o).every((k) => required.includes(k) || optional.includes(k))
const optionalString = (v: unknown): v is string | undefined => v === undefined || typeof v === 'string'

function parseReply(r: unknown): (InboxAnswer & { kind: 'card' }) | null {
  if (typeof r === 'string') return DECISIONS.includes(r) ? { kind: 'card', reply: r as ApprovalDecision } : null
  if (!isObject(r)) return null
  if (exact(r, ['answers'])) {
    if (r.answers === null) return { kind: 'card', reply: { answers: null } }
    if (!isObject(r.answers)) return null
    const entries = Object.entries(r.answers)
    const ok = entries.every(([, v]) => typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string')))
    // fromEntries, not an indexed copy: a key named __proto__ stays a plain key.
    return ok ? { kind: 'card', reply: { answers: Object.fromEntries(entries) as Record<string, string | string[]> } } : null
  }
  if (exact(r, ['plan']) && isObject(r.plan) && exact(r.plan, ['approve'], ['feedback'])) {
    const { approve, feedback } = r.plan
    if (typeof approve !== 'boolean' || !optionalString(feedback) || (feedback ?? '').length > FEEDBACK_MAX_CHARS) return null
    return { kind: 'card', reply: { plan: feedback === undefined ? { approve } : { approve, feedback } } }
  }
  return null
}

/** What an owning page accepts from another server's page: exactly the shapes the Inbox itself sends, nothing more. */
export function parseInboxAnswer(raw: unknown): InboxAnswer | null {
  if (!isObject(raw)) return null
  switch (raw.kind) {
    case 'card':
      return exact(raw, ['kind', 'reply']) ? parseReply(raw.reply) : null
    case 'handoff':
      return exact(raw, ['kind', 'decision']) && (raw.decision === 'done' || raw.decision === 'cancel')
        ? { kind: 'handoff', decision: raw.decision }
        : null
    case 'peerReply': {
      // Send (with an edit, maybe) or Decline: never both, and an edit holds something and fits the reply cap.
      if (exact(raw, ['kind', 'decline'])) return raw.decline === true ? { kind: 'peerReply', decline: true } : null
      if (!exact(raw, ['kind', 'send'], ['text']) || raw.send !== true) return null
      if (raw.text === undefined) return { kind: 'peerReply', send: true }
      if (typeof raw.text !== 'string' || raw.text.trim() === '' || raw.text.length > ASK_REPLY_MAX) return null
      return { kind: 'peerReply', send: true, text: raw.text }
    }
    case 'workflow': {
      if (!exact(raw, ['kind', 'ok'], ['text', 'note']) || typeof raw.ok !== 'boolean') return null
      if (!optionalString(raw.text) || !optionalString(raw.note)) return null
      return {
        kind: 'workflow',
        ok: raw.ok,
        ...(raw.text === undefined ? {} : { text: raw.text }),
        ...(raw.note === undefined ? {} : { note: raw.note })
      }
    }
    case 'todo': {
      if (!exact(raw, ['kind', 'answers']) || !Array.isArray(raw.answers)) return null
      const answers: { id: string; text: string }[] = []
      for (const a of raw.answers) {
        if (!isObject(a) || !exact(a, ['id', 'text']) || typeof a.id !== 'string' || typeof a.text !== 'string') return null
        answers.push({ id: a.id, text: a.text })
      }
      return { kind: 'todo', answers }
    }
    default:
      return null
  }
}

/**
 * An answer from another server's page, checked against this page's own current entries: the key must still be here
 * (the user may have answered on this server a second ago) and the answer must fit that entry's kind.
 */
export function ownerAnswer(
  entries: readonly WaitingEntry[],
  key: string,
  raw: unknown
): { entry: WaitingEntry; answer: InboxAnswer } | { error: string } {
  const entry = entries.find((e) => e.key === key)
  if (!entry) return { error: 'Already answered or gone' }
  // Defence in depth: a reminder is never relayed, so no other server has a key for one.
  if (entry.kind === 'reminder' || entry.kind === 'autoskill') return { error: 'This answer does not fit its card' }
  const answer = parseInboxAnswer(raw)
  if (!answer || answer.kind !== entry.kind) return { error: 'This answer does not fit its card' }
  return { entry, answer }
}

const isStub = (e: unknown): boolean => isObject(e) && e.stub === true
const str = (v: unknown): boolean => typeof v === 'string'
const obj = (v: unknown): v is Record<string, unknown> => isObject(v)

/**
 * The fields home's Inbox dereferences for each kind: an entry without them would throw on every render, and the shell
 * resends a stored report whenever home's page loads. Same version, so past these the rest is trusted as a WaitingEntry.
 */
function isEntry(e: unknown): e is WaitingEntry {
  if (!isObject(e) || typeof e.key !== 'string' || typeof e.since !== 'number') return false
  switch (e.kind) {
    case 'card':
      return str(e.chatId) && obj(e.item) && e.item.type === 'approval' && str(e.item.id) && str(e.item.toolName)
    case 'handoff':
      return str(e.chatId) && obj(e.item) && str(e.item.id) && obj(e.item.handoff) && str(e.item.handoff.reason)
    case 'peerReply':
      return (
        str(e.chatId) &&
        obj(e.item) &&
        e.item.type === 'peerReply' &&
        str(e.item.id) &&
        str(e.item.to) &&
        str(e.item.text) &&
        (e.item.state === 'pending' || e.item.state === 'sent' || e.item.state === 'declined')
      )
    case 'workflow': {
      const a = e.approval
      return (
        obj(a) &&
        str(a.workflowId) &&
        str(a.workflowName) &&
        str(a.runId) &&
        obj(a.visit) &&
        str(a.visit.id) &&
        str(a.visit.input) &&
        obj(a.step) &&
        str(a.step.name) &&
        str(a.step.question) &&
        typeof a.step.editable === 'boolean'
      )
    }
    case 'todo':
      return (
        obj(e.item) &&
        str(e.item.id) &&
        str(e.item.text) &&
        (e.item.questions === undefined ||
          (Array.isArray(e.item.questions) &&
            e.item.questions.every((q) => obj(q) && str(q.id) && str(q.text) && typeof q.at === 'number')))
      )
    default:
      return false
  }
}

// Fills what a card does not read, and always overrides what is this server's own, whatever the sender put there.
function foreignChat(c: Record<string, unknown>): ChatMeta {
  const { group, ...rest } = c
  const members = isObject(group) && Array.isArray(group.members) ? group.members.filter((m): m is string => typeof m === 'string') : null
  return {
    ...(rest as object),
    sessionId: null,
    cwd: '',
    createdAt: 0,
    updatedAt: 0,
    ...(members ? { group: { members, sessions: {}, seen: {}, role: '', active: [], queue: [] } } : {})
  } as unknown as ChatMeta
}

/** Own entries and every other server's, oldest first. A server whose report cannot be shown whole becomes one line. */
export function mergeForeign(own: readonly WaitingEntry[], others: readonly FleetWaiting[], v: number = FLEET_V): MergedInbox {
  const entries = [...own]
  const origins = new Map<string, ForeignOrigin>()
  const lines: ForeignLine[] = []
  for (const s of others) {
    const line = (count: number, reason: ForeignLine['reason']): void => {
      if (count > 0) lines.push({ serverId: s.serverId, label: s.label, count, reason })
    }
    if (s.v !== v) {
      line(s.count, 'version')
      continue
    }
    if ('unusable' in s) {
      line(s.count, 'size')
      continue
    }
    // Never taken from the sender: these are the fields a card does not read, or that are this server's own.
    const chats = s.chats.filter((c) => isObject(c) && typeof c.id === 'string').map((c) => foreignChat(c as Record<string, unknown>))
    const agents = s.agents
      .filter((a) => isObject(a) && typeof a.name === 'string')
      .map((a) => ({ ...(a as object), filePath: '', description: '', error: null }) as unknown as AgentSummary)
    let hidden = 0
    const seen = new Set<string>()
    for (const raw of s.entries) {
      const e: unknown = raw
      // Before the shape check: a stub has no kind.
      if (isStub(e)) {
        hidden++
      } else if (isEntry(e)) {
        const key = `${s.serverId}/${e.key}`
        // Two entries under one key would share a React key and an origin: the first stays.
        if (seen.has(key)) continue
        seen.add(key)
        entries.push({ ...e, key } as WaitingEntry)
        origins.set(key, { serverId: s.serverId, label: s.label, key: e.key, chats, agents })
      }
    }
    // A malformed entry is dropped with no line; what the sender counted but did not send (past its cap) is hidden too.
    line(hidden + Math.max(0, s.count - s.entries.length), 'size')
  }
  return { entries: entries.sort(byAge), origins, lines }
}

export function fleetLineText(l: ForeignLine): { text: string; button: string } {
  return { text: `${l.count} waiting on ${l.label}`, button: `Open on ${l.label} →` }
}

/** The rail's number: waiting items, and a line stands for all it hides. */
export function inboxCount(m: MergedInbox): number {
  return m.entries.length + m.lines.reduce((n, l) => n + l.count, 0)
}

/** null: render as plain text (a relative or same-origin link, or not http(s)); else the absolute external URL. */
export function foreignHref(href: string | undefined, origin: string): string | null {
  if (!href) return null
  try {
    // No base: a relative URL would resolve against this server, which is not the one that wrote it.
    const u = new URL(href)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    return u.origin === new URL(origin).origin ? null : u.href
  } catch {
    return null
  }
}

/** How a foreign card was opened: its Open link, Show on desktop, or a handoff's Open Desktop/Browser. */
export type ForeignOpen = { via: 'open' } | { via: 'desktop'; agent: string; point: { x: number; y: number } | null } | { via: 'live' }

/**
 * What the owning page opens for a foreign card, shaped as the island's open request (the shell parses it with exact
 * keys); the entry's ids are the owner's own, since only its key is namespaced. null: the card has no such view.
 */
export function foreignOpenTarget(e: WaitingEntry, how: ForeignOpen): FleetOpenTarget | null {
  if (how.via === 'open') {
    if (e.kind === 'workflow') return { kind: 'run', workflowId: e.approval.workflowId, runId: e.approval.runId }
    if (e.kind === 'todo') return { kind: 'todo', todoId: e.item.id }
    if (e.kind === 'coach') return { kind: 'chat', target: { chatId: e.entry.proposal.chatId, live: null } }
    if (e.kind === 'reminder' || e.kind === 'autoskill') return null
    return { kind: 'chat', target: { chatId: e.chatId, live: null } }
  }
  if (e.kind !== 'card' && e.kind !== 'handoff') return null
  if (how.via === 'desktop') {
    const point = how.point === null ? null : { x: how.point.x, y: how.point.y }
    return { kind: 'chat', target: { chatId: e.chatId, live: { kind: 'desktop', agent: how.agent, point } } }
  }
  if (e.kind !== 'handoff') return null
  const { agent, surface, handoff } = e.item
  const live = {
    kind: 'handoff',
    surface: surface === 'desktop' ? 'desktop' : 'browser',
    target: { agent, chatId: handoff.chatId, requestId: handoff.id }
  } as const
  return { kind: 'chat', target: { chatId: e.chatId, live } }
}

/** A JSON copy of an Inbox answer: the shell refuses an `undefined` field (an unedited text, say), JSON drops it. */
export function answerPayload(a: InboxAnswer): Json {
  return JSON.parse(JSON.stringify(a)) as Json
}
