// Pure "where is each agent" for the Mission Control office floor: first match wins (visit, meeting, own office, asleep).
import { isArchived } from '@zumibot/shared/archive'
import { isGroup, type AgentSummary, type ChatMeta } from '@zumibot/shared/types'
import { LINGER_MS, type MissionTile } from './missionControl'

export type Place = { kind: 'office' } | { kind: 'visit'; host: string } | { kind: 'meeting'; chatId: string }
export type Mood = 'asleep' | 'working' | 'approval' | 'asked' | 'ended'

export interface AgentSpot {
  agent: string
  place: Place
  mood: Mood
  tile: MissionTile | null // the turn the agent's own office shows; null while it is away or asleep
  more: number // other running tiles of its own beside `tile`
  usd: number // its running turns' cost; a lingering turn's final cost when none runs
  openChatId: string | null // what a click on the agent's office opens
  temp: boolean // not in `agents` (deleted or renamed) but named by a running chat
}

export interface OfficeRoom {
  chatId: string
  title: string
  members: string[]
  tile: MissionTile | null
  ended: boolean // lingering after its turn, drawn dimmed
}

const waiting = (t: MissionTile): boolean => t.state === 'approval' || t.state === 'asked'

/** Waiting on the user first, then the newest running. */
function mostUrgent(running: readonly MissionTile[]): MissionTile | null {
  let best: MissionTile | null = null
  for (const t of running) {
    if (!best || (waiting(t) && !waiting(best)) || (waiting(t) === waiting(best) && t.startedAt > best.startedAt)) best = t
  }
  return best
}

const newestEnded = (ended: readonly MissionTile[]): MissionTile | null =>
  ended.reduce<MissionTile | null>((best, t) => (!best || (t.endedAt ?? 0) > (best.endedAt ?? 0) ? t : best), null)

export function officePlaces(o: {
  agents: readonly AgentSummary[]
  chats: readonly ChatMeta[]
  tiles: readonly MissionTile[]
  now: number
}): { spots: AgentSpot[]; rooms: OfficeRoom[] } {
  // A website visitor's chat is neither work in progress nor an agent's latest chat.
  const chats = o.chats.filter((c) => !c.embed)
  const running = chats.filter((c) => c.inFlight && !isArchived(c))
  // Normally stepTiles has dropped them already; the check keeps a stale list from holding an office awake.
  const tiles = o.tiles.filter((t) => t.state !== 'ended' || o.now - (t.endedAt ?? o.now) <= LINGER_MS)
  const live = (t: MissionTile): boolean => t.state !== 'ended'

  // Rooms: first-seen order from the tiles (their order is stable), then running rooms with no tile yet.
  const runningRoomIds = new Set(running.filter(isGroup).map((c) => c.id))
  const roomIds: string[] = []
  for (const t of tiles) if (t.room && !roomIds.includes(t.chatId)) roomIds.push(t.chatId)
  // Those with no tile yet follow in a stable order, not the chat list's (which re-sorts on every update).
  const fresh = running
    .filter((c) => isGroup(c) && !roomIds.includes(c.id))
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const c of fresh) roomIds.push(c.id)
  const chatById = new Map(chats.map((c) => [c.id, c]))
  const rooms: OfficeRoom[] = []
  for (const id of roomIds) {
    const chat = chatById.get(id)
    if (!chat || !isGroup(chat) || isArchived(chat)) continue
    const mine = tiles.filter((t) => t.room && t.chatId === id)
    const isRunning = runningRoomIds.has(id)
    if (!isRunning && mine.length === 0) continue
    const liveMine = mine.filter(live)
    rooms.push({
      chatId: id,
      title: chat.title,
      members: chat.group.members,
      tile: mostUrgent(liveMine) ?? newestEnded(mine.filter((t) => !live(t))),
      // A room that runs again is awake at once, so a lingering tile of the earlier turn does not make it ended.
      ended: !isRunning
    })
  }
  const roomStart = (id: string): number =>
    Math.min(...tiles.filter((t) => t.room && t.chatId === id && live(t)).map((t) => t.startedAt), Infinity)

  const ownTiles = (name: string): MissionTile[] => tiles.filter((t) => !t.room && t.agent === name)
  // One pass over the chats: each agent's most recently updated own chat.
  const latest = new Map<string, ChatMeta>()
  for (const c of chats) {
    if (c.group || isArchived(c)) continue
    const best = latest.get(c.agentName)
    if (!best || c.updatedAt > best.updatedAt) latest.set(c.agentName, c)
  }
  const latestChat = (name: string): string | null => latest.get(name)?.id ?? null

  const spotOf = (name: string, temp: boolean): AgentSpot => {
    const own = ownTiles(name)
    const runningOwn = own.filter(live)
    const shown = mostUrgent(runningOwn) ?? newestEnded(own.filter((t) => !live(t)))
    const usd = runningOwn.length > 0 ? runningOwn.reduce((s, t) => s + t.usd, 0) : (shown?.usd ?? 0)
    const openChatId = shown?.chatId ?? latestChat(name)
    const away = { agent: name, tile: null, more: 0, usd, openChatId, temp }

    const host = running.find((c) => c.asked && !c.asked.peer && c.asked.by === name && c.agentName !== name)
    if (host) return { ...away, place: { kind: 'visit', host: host.agentName }, mood: 'working' }

    const inRooms = rooms.filter((r) => !r.ended && r.members.includes(name))
    if (inRooms.length > 0) {
      const activeIn = inRooms.filter((r) => chatById.get(r.chatId)?.group?.active.some((a) => a.agent === name))
      const pool = activeIn.length > 0 ? activeIn : inRooms
      const pick = pool.reduce((best, r) => (roomStart(r.chatId) < roomStart(best.chatId) ? r : best))
      // The room's own tile carries the waiting state; a member just sits awake.
      return { ...away, place: { kind: 'meeting', chatId: pick.chatId }, mood: 'working' }
    }

    if (!shown) return { ...away, place: { kind: 'office' }, mood: 'asleep' }
    return {
      agent: name,
      place: { kind: 'office' },
      mood: live(shown) ? (shown.state as Mood) : 'ended',
      tile: shown,
      more: runningOwn.length > 0 ? runningOwn.length - 1 : 0,
      usd,
      openChatId,
      temp
    }
  }

  const known = new Set(o.agents.map((a) => a.name))
  const spots = o.agents.map((a) => spotOf(a.name, false))
  // Named by a running chat but not in the list (deleted or renamed): a temporary office at the end while it runs.
  const stray: string[] = []
  const note = (name: string | undefined): void => {
    if (name && !known.has(name) && !stray.includes(name)) stray.push(name)
  }
  for (const c of running) {
    note(c.agentName)
    // A peer's asker is an agent on another server, not a local one that went missing.
    note(c.asked?.peer ? undefined : c.asked?.by)
    for (const m of c.group?.members ?? []) note(m)
  }
  for (const name of stray) spots.push(spotOf(name, true))
  return { spots, rooms }
}
