import { askHandle, ASK_TOOL } from '@zumibot/shared/agentAsk'
import { parsePeerHandle, type PeerOutboundView, type PeerState } from '@zumibot/shared/peers'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { engineCaps, engineOfAgent, isUserOnlyAgent, type Engine, type EngineCaps } from '@zumibot/shared/engine'
import type { SideQuestion } from '@zumibot/shared/btw'
import type { AgentSummary, AskedFrom, ChatItem, ChatMeta, ChatPush } from '@zumibot/shared/types'
import { mentionLabel } from './agentNames'
import { chatTitle } from './sidebarTree'

type ToolItem = Extract<ChatItem, { type: 'tool' }>
type ApprovalItem = Extract<ChatItem, { type: 'approval' }>

/** The note over an asked chat: who talks, and the chat it began in (null once that chat is gone). */
export function askedBarText(
  asked: AskedFrom,
  agentName: string,
  sourceExists: boolean,
  agents: readonly { name: string }[]
): { lead: string; source: string | null } {
  return {
    lead: `Conversation between ${mentionLabel(asked.by)} and ${mentionLabel(agentName)}, started from`,
    source: sourceExists ? chatTitle({ title: asked.fromTitle }, agents) : null
  }
}

/** The chat that agent was asked in from that source chat, if one exists. */
export function askedChatOf(chats: readonly ChatMeta[], fromChatId: string, rawHandle: string): ChatMeta | null {
  const handle = askHandle(rawHandle)
  // A peer-asked chat's `from` is the other server's chat id (or empty): never one of ours.
  return chats.find((c) => c.asked?.from === fromChatId && !c.asked.peer && c.agentName.toLowerCase() === handle) ?? null
}

/** A chat id on another server, as an absolute link; null unless it stays on that server's own http(s) origin. */
export function peerChatUrl(base: string, chatId: string): string | null {
  try {
    const root = new URL(base)
    const url = new URL(`/chat/${encodeURIComponent(chatId)}`, root)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === root.origin ? url.href : null
  } catch {
    return null
  }
}

/**
 * The note over a chat an agent on another server asked in. A link to the asker's chat only when that server is marked
 * mine, sent its chat id and is also one of our own paired servers (the owner may not know its address).
 */
export function askedPeerBar(
  asked: AskedFrom,
  outbound: readonly PeerOutboundView[],
  agents: readonly { name: string }[]
): { lead: string; source: string | null; href: string | null } {
  const lead = `Asked by ${mentionLabel(asked.by)} on ${asked.peer?.label ?? ''}`
  const known = asked.peer?.mine === true && asked.from !== '' ? outbound.find((o) => o.mine && o.id === asked.peer?.id) : undefined
  const href = known ? peerChatUrl(known.url, asked.from) : null
  if (href === null) return { lead, source: null, href: null }
  return { lead: `${lead}, from`, source: chatTitle({ title: asked.fromTitle }, agents), href }
}

/** Who wrote a user message: the user, or the agent that asked. */
export function userAuthor(item: Extract<ChatItem, { type: 'user' }>): { kind: 'you' } | { kind: 'agent'; name: string } {
  return item.from === undefined ? { kind: 'you' } : { kind: 'agent', name: item.from }
}

export type AskStatus = 'working' | 'waiting' | 'done' | 'failed' | 'stopped'

export interface AskCardState {
  status: AskStatus
  /** The asked agent's handle, without the @. */
  target: string
  message: string
  reply: string | null
  /** The A to B chat; null before it exists (or once it is gone). */
  chatId: string | null
  /** A peer ask: the server (its label), the agent's name there, and the link to its chat (only for a server that is mine). */
  peer?: { label: string; name: string; url: string | null }
  /** Replaces the status word where the card says more than the status (a peer ask waiting on the owner); null = the word. */
  statusText: string | null
}

/** What a peer ask last said (a `peerAsk` push), per chat and lower-cased handle. */
export interface PeerLive {
  state: PeerState
  pending: number
  /** The A to B chat on the other server; kept across pushes, since a later push of the same ask may not repeat it. */
  peerChatId?: string
}
export type PeerLiveMap = Record<string, Record<string, PeerLive>>

/** The map after a `peerAsk` push. Pure and bounded by chats and handles; a chat that is not loaded needs nothing. */
export function applyPeerAsk(map: PeerLiveMap, p: Extract<ChatPush, { kind: 'peerAsk' }>): PeerLiveMap {
  const handle = askHandle(p.agent)
  const before = map[p.chatId]?.[handle]
  const peerChatId = p.peerChatId ?? before?.peerChatId
  const next: PeerLive = { state: p.state, pending: p.pending, ...(peerChatId ? { peerChatId } : {}) }
  return { ...map, [p.chatId]: { ...map[p.chatId], [handle]: next } }
}

/**
 * The newest unfinished ask call to a handle in a running chat: the push carries no tool-use id, so this is the call a
 * peer push belongs to. Two such calls at once (rare) would show the same state; only this one takes it.
 */
export function liveAskCall(items: readonly ChatItem[], handle: string, sourceRunning: boolean): string | null {
  const want = askHandle(handle)
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]
    if (it.type !== 'tool' || it.name !== ASK_TOOL || (it.result !== null && it.result !== undefined)) continue
    const agent = (it.input as { agent?: unknown }).agent
    if (typeof agent === 'string' && askHandle(agent) === want) return askLive(items, it.id, sourceRunning) ? it.id : null
  }
  return null
}

/**
 * Whether a result-less ask call is still going: the asking chat runs and no user message came after the call. Stop kills
 * the CLI, so its ask never gets a result; a later send starts a new turn that must not bring the old card back to life.
 */
export function askLive(items: readonly ChatItem[], toolId: string, sourceRunning: boolean): boolean {
  if (!sourceRunning) return false
  const at = items.findIndex((i) => i.id === toolId)
  return at >= 0 && !items.slice(at + 1).some((i) => i.type === 'user')
}

/**
 * What an ask card shows. A call with no result that is not live (see askLive) ended without one (stopped, or the
 * server restarted), so it reads Stopped rather than working forever.
 */
export function askCardState(
  tool: ToolItem,
  asked: ChatMeta | null,
  pendingByChat: Record<string, number>,
  live: boolean,
  /** A peer ask's servers and its last poll (only for the call that `liveAskCall` picked). */
  peerCtx?: { peers: readonly PeerOutboundView[]; live: PeerLive | undefined }
): AskCardState {
  const input = tool.input as { agent?: unknown; message?: unknown }
  const target = askHandle(typeof input.agent === 'string' ? input.agent : '')
  const parsed = parsePeerHandle(target)
  const server = parsed.label === null ? undefined : (peerCtx?.peers.find((p) => p.label === parsed.label) ?? null)
  const peer =
    parsed.label === null
      ? undefined
      : {
          label: parsed.label,
          name: parsed.name,
          // The link only for a server of mine, once the poll named the chat, and only on that server's own origin.
          url: server?.mine && peerCtx?.live?.peerChatId ? peerChatUrl(server.url, peerCtx.live.peerChatId) : null
        }
  const base = {
    target,
    message: typeof input.message === 'string' ? input.message : '',
    chatId: asked?.id ?? null,
    statusText: null,
    ...(peer ? { peer } : {})
  }
  if (tool.result === null || tool.result === undefined) {
    if (!live) return { ...base, status: 'stopped', reply: null }
    if (peer) {
      // Only an unfinished state counts: the result is what ends the call.
      if (peerCtx?.live?.state === 'waiting')
        return { ...base, status: 'waiting', statusText: `Waiting for you on ${peer.label}`, reply: null }
      return { ...base, status: 'working', reply: null }
    }
    if (asked && (pendingByChat[asked.id] ?? 0) > 0) return { ...base, status: 'waiting', reply: null }
    return { ...base, status: 'working', reply: null }
  }
  return { ...base, status: tool.isError ? 'failed' : 'done', reply: tool.result }
}

export interface SideAskCardState {
  /** The asked agent's handle, without the @. */
  target: string
  question: string
  status: 'working' | 'done' | 'failed' | 'stopped'
  /** B's answer, or the refusal sentence when failed; null while there is no result. */
  answer: string | null
}

/** What a side_question card shows: no result is working while live, else stopped (it ended without one). */
export function sideAskCardState(tool: ToolItem, live: boolean): SideAskCardState {
  const input = tool.input as { agent?: unknown; question?: unknown }
  const base = {
    target: askHandle(typeof input.agent === 'string' ? input.agent : ''),
    question: typeof input.question === 'string' ? input.question : ''
  }
  if (tool.result === null || tool.result === undefined) return { ...base, status: live ? 'working' : 'stopped', answer: null }
  return { ...base, status: tool.isError ? 'failed' : 'done', answer: tool.result }
}

// A side entry is made just after the call starts; the grace covers a clock a little behind the item's.
const SIDE_MATCH_GRACE_MS = 5000

/** B's side entry for a call: the newest one A asked with exactly that question, at or just before the call's time. */
export function findSideEntry(list: readonly SideQuestion[], from: string, question: string, after: number): SideQuestion | null {
  // The server stores the question trimmed (askFrom), the tool input is as the agent wrote it.
  const wanted = question.trim()
  let best: SideQuestion | null = null
  for (const e of list) {
    if (e.from !== from || e.question !== wanted || e.askedAt < after - SIDE_MATCH_GRACE_MS) continue
    if (best === null || e.askedAt > best.askedAt) best = e
  }
  return best
}

/**
 * The agents a single chat's `@` menu offers: loadable ones, not the chat's own agent nor Zumi Bot nor a remote agent (the
 * ask would send its message and chat off this machine), in name order. None while
 * the chat's own agent can't ask: Zumi Bot never gets the ask tool, and an engine without `bridges` has none (it may still be asked, as a target).
 */
export function askableAgents(
  agents: readonly AgentSummary[],
  self: string,
  peers: readonly PeerOutboundView[] = [],
  caps: (e: Engine) => EngineCaps = engineCaps
): PeerAskable[] {
  if (self === ZUMI_BOT_NAME) return []
  const asker = agents.find((a) => a.name === self)
  if (asker && !caps(engineOfAgent(asker)).bridges) return []
  const local = agents
    .filter((a) => a.error === null && a.name !== self && a.name !== ZUMI_BOT_NAME && !isUserOnlyAgent(a, caps))
    .sort((a, b) => a.name.localeCompare(b.name))
  return [...local, ...peerAgentSummaries(peers).sort((a, b) => a.name.localeCompare(b.name))]
}

/** The agents on paired servers as `name@label` entries (a revoked server, or one on another protocol version, would only refuse: none). */
export function peerAgentSummaries(peers: readonly PeerOutboundView[]): PeerAskable[] {
  return peers
    .filter((p) => p.state === 'ok' || p.state === 'unreachable')
    .flatMap((p) =>
      p.agents.map((a): PeerAskable => ({
        filePath: `peer:${p.id}:${a.name}`,
        name: `${a.name}@${p.label}`,
        description: a.description,
        color: a.color,
        icon: a.icon,
        error: null,
        builtIn: false,
        peerLabel: p.label
      }))
    )
}

/** A `@` menu entry: a local agent, or an agent on a paired server (`name@label`), which carries that server's label for a chip. */
export type PeerAskable = AgentSummary & { peerLabel?: string }
export const peerLabelOf = (a: AgentSummary): string | null => (a as PeerAskable).peerLabel ?? null

/**
 * The handles a chat's messages draw as mention chips: a room's members, or in a single chat every other agent but
 * Zumi Bot, and the agents on paired servers (`name@label`, so `@name@label` is not read as a chip for a local `name`).
 * None in a Zumi Bot single chat (it cannot ask other agents). Broken agents stay in, so an ask written before the file
 * broke still reads as a (greyed) chip.
 */
export function mentionHandles(
  agents: readonly AgentSummary[],
  self: string,
  members: readonly string[] | null,
  peers: readonly PeerOutboundView[] = []
): string[] {
  if (members) return [...members]
  if (self === ZUMI_BOT_NAME) return []
  return [
    ...agents.filter((a) => a.name !== self && a.name !== ZUMI_BOT_NAME).map((a) => a.name),
    ...peerAgentSummaries(peers).map((a) => a.name)
  ]
}

/** The approval, question and plan cards still waiting in an asked chat's items. */
export function pendingAsked(items: readonly ChatItem[] | undefined): ApprovalItem[] {
  return (items ?? []).filter((i): i is ApprovalItem => i.type === 'approval' && i.status === 'pending')
}
