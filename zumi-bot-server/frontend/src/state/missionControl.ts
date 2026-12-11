// Pure tile logic for Mission Control: one tile per running turn, finished ones linger dimmed, then drop.
import { isArchived } from '@zumibot/shared/archive'
import { PASS_MARKER, type ChatItem, type ChatMeta } from '@zumibot/shared/types'
import { turnKey, type TurnCost } from '@zumibot/shared/missionControl'
import { visibleText } from '@zumibot/shared/visibleText'
import { isAgentItem, isPassPrefix, liveState, liveTurns, pausedAtEnd, type LiveState } from './groupChat'
import type { AgentItem } from './messageGroups'
import { toolLabel } from './toolLabel'
import { formatUsd } from './usageReport'

export const LINGER_MS = 30_000

export type TileEnd = 'done' | 'stopped' | 'error' | 'paused' | 'cap' | 'limit' | 'hopcap'

export interface MissionTile {
  key: string
  chatId: string
  agent: string
  title: string
  room: boolean
  state: LiveState | 'ended'
  pausing: boolean
  compacting: boolean
  line: string // plain, escaped, at most 2 lines
  tool: { title: string; detail: string | null; running: boolean } | null
  startedAt: number
  usd: number
  end?: TileEnd
  endedAt?: number
  resumesAt?: number
}

/** The fields of a chat view the tiles read, so App can pass its chat views as they are. */
export interface ChatLive {
  items: readonly ChatItem[]
  streaming: string
  streamingBy: Record<string, string>
}

type Views = Record<string, ChatLive | undefined>

/** The items after the chat's last user message: what the running turn wrote. */
function afterLastUser(items: readonly ChatItem[]): ChatItem[] {
  for (let i = items.length - 1; i >= 0; i--) if (items[i]!.type === 'user') return items.slice(i + 1)
  return [...items]
}

/** The last two non-empty lines, whitespace collapsed, hidden characters escaped: the agent wrote it, and it is never markdown. */
function lastLines(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l !== '')
    .slice(-2)
    .map(visibleText)
    .join('\n')
}

function latestLine(items: readonly AgentItem[], streamed: string): string {
  const live = isPassPrefix(streamed) ? '' : lastLines(streamed)
  if (live !== '') return live
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!
    if (it.type === 'thinking') return 'Thinking…'
    // A pass is never posted, so it is not a line either.
    if (it.type === 'assistant' && it.text.trim() !== PASS_MARKER) {
      const text = lastLines(it.text)
      if (text !== '') return text
    }
  }
  return 'Working…'
}

function currentTool(items: readonly AgentItem[]): MissionTile['tool'] {
  const tools = items.filter((i): i is Extract<AgentItem, { type: 'tool' }> => i.type === 'tool')
  const running = [...tools].reverse().find((t) => t.result === null)
  const tool = running ?? tools[tools.length - 1]
  if (!tool) return null
  const { title, detail } = toolLabel(tool.name, tool.input)
  return { title, detail, running: running !== undefined }
}

export function runningTiles(o: {
  chats: readonly ChatMeta[]
  views: Views
  costs: ReadonlyMap<string, TurnCost>
  now: number
}): MissionTile[] {
  const tiles: MissionTile[] = []
  const make = (chat: ChatMeta, agent: string, room: boolean, items: readonly AgentItem[], streamed: string, compacting: boolean): void => {
    const key = turnKey(chat.id, agent)
    const cost = o.costs.get(key)
    tiles.push({
      key,
      chatId: chat.id,
      agent,
      title: chat.title,
      room,
      state: liveState(items),
      pausing: chat.pause === 'pausing',
      compacting,
      line: latestLine(items, streamed),
      tool: currentTool(items),
      startedAt: cost?.startedAt ?? o.now,
      usd: cost?.usd ?? 0
    })
  }
  for (const chat of o.chats) {
    // A website visitor's turn is not the owner's work (and has no desk in the office).
    if (!chat.inFlight || isArchived(chat) || chat.embed) continue
    const view = o.views[chat.id]
    if (chat.group) {
      for (const t of liveTurns(chat.group, true, view?.items ?? []).filter((t) => t.active)) {
        make(chat, t.agent, true, t.items, view?.streamingBy[t.agent] ?? '', t.compacting)
      }
    } else {
      make(
        chat,
        chat.agentName,
        false,
        afterLastUser(view?.items ?? []).filter(isAgentItem),
        view?.streaming ?? '',
        chat.compacting === true
      )
    }
  }
  return tiles
}

/** Why the turn ended, read from the chat as it stands at that moment. */
function endReason(chat: ChatMeta, items: readonly ChatItem[]): Pick<MissionTile, 'end' | 'resumesAt'> {
  // The limit's own error item is also an error: the wait on the meta tells the two apart (as limitNotice does).
  if (chat.resume && chat.pause === undefined) return { end: 'limit', resumesAt: chat.resume.at }
  const turn = afterLastUser(items)
  for (let i = turn.length - 1; i >= 0; i--) {
    const it = turn[i]!
    if (it.type === 'error') return { end: 'error' }
    if (it.type === 'notice' && it.kind === 'stopped') return { end: 'stopped' }
  }
  if (chat.pauseCap) return { end: 'cap' }
  // The meta that ends the turn lands first; a user Pause is still 'pausing' until finishPause sets 'paused'.
  if (chat.pause === 'paused' || chat.pause === 'pausing') return { end: 'paused' }
  if (pausedAtEnd(items)) return { end: 'hopcap' }
  return { end: 'done' }
}

// The exact cost can land just after the turn's end: an ended tile takes its own turn's final figure.
function withFinalCost(t: MissionTile, costs: ReadonlyMap<string, TurnCost> | undefined): MissionTile {
  const c = costs?.get(t.key)
  return c && c.endedAt !== undefined && c.startedAt === t.startedAt && c.usd !== t.usd ? { ...t, usd: c.usd } : t
}

/**
 * The next tile list: previous order kept, a running key replaces its tile in place (a lingering one revived), new keys
 * go at the end, a tile whose turn just ended freezes its line and tool and keeps re-reading its end reason while it lingers, ended ones drop after LINGER_MS, and tiles of
 * chats that are gone or archived drop at once.
 */
export function stepTiles(
  prev: readonly MissionTile[],
  running: readonly MissionTile[],
  chats: readonly ChatMeta[],
  now: number,
  views: Views,
  costs?: ReadonlyMap<string, TurnCost>
): MissionTile[] {
  const chatById = new Map(chats.map((c) => [c.id, c]))
  const runningByKey = new Map(running.map((t) => [t.key, t]))
  const out: MissionTile[] = []
  const placed = new Set<string>()
  for (const p of prev) {
    const chat = chatById.get(p.chatId)
    if (!chat || isArchived(chat)) continue
    const r = runningByKey.get(p.key)
    if (r) {
      out.push(r)
      placed.add(p.key)
    } else if (p.state === 'ended') {
      // The reason is read again while it lingers: the pause, the limit wait and a pre-start error land after inFlight clears.
      if (now - (p.endedAt ?? now) <= LINGER_MS) {
        const { end, resumesAt, ...rest } = p
        out.push(withFinalCost({ ...rest, ...endReason(chat, views[p.chatId]?.items ?? []) }, costs))
      }
    } else {
      const ended: MissionTile = {
        ...p,
        state: 'ended',
        pausing: false,
        compacting: false,
        tool: p.tool && { ...p.tool, running: false },
        endedAt: now,
        ...endReason(chat, views[p.chatId]?.items ?? [])
      }
      out.push(withFinalCost(ended, costs))
    }
  }
  for (const r of running) if (!placed.has(r.key)) out.push(r)
  return out
}

/** The tile's end in words; the final cost goes with a clean finish. */
export function endLabel(t: MissionTile, formatTime: (ms: number) => string): string {
  switch (t.end) {
    case 'stopped':
      return 'Stopped'
    case 'error':
      return 'Error'
    case 'paused':
      return 'Paused'
    case 'cap':
      return 'Paused at spend cap'
    case 'limit':
      return t.resumesAt === undefined ? 'Usage limit' : `Usage limit · resumes ${formatTime(t.resumesAt)}`
    case 'hopcap':
      return 'Waiting for Continue'
    default:
      return t.usd > 0 ? `Done · ${formatUsd(t.usd)}` : 'Done'
  }
}

/** `—` until the turn has a priced request. */
export const costText = (usd: number): string => (usd > 0 ? formatUsd(usd) : '—')

/** Running tiles waiting on the user: a permission, browser or vault card, or a question or plan card. */
export const waitingCount = (tiles: readonly MissionTile[]): number =>
  tiles.filter((t) => t.state === 'approval' || t.state === 'asked').length

export const totalUsd = (tiles: readonly MissionTile[]): number => tiles.reduce((s, t) => s + t.usd, 0)
