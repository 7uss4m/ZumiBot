import { describe, expect, it } from 'vitest'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { LINGER_MS, type MissionTile } from '../src/state/missionControl'
import { officePlaces } from '../src/state/officePlaces'

const agent = (name: string, o: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/agents/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...o
})
const chat = (o: Partial<ChatMeta> = {}): ChatMeta => ({
  id: 'c1',
  agentName: 'a',
  sessionId: null,
  cwd: '/tmp',
  title: 'My chat',
  createdAt: 1,
  updatedAt: 1,
  inFlight: true,
  ...o
})
const room = (members: string[], o: Partial<ChatMeta> = {}, active: string[] = []): ChatMeta =>
  chat({
    id: 'r1',
    agentName: '',
    title: 'The room',
    group: {
      members,
      sessions: {},
      seen: {},
      role: '',
      active: active.map((m) => ({ agent: m, turn: `t-${m}`, since: 1 })),
      queue: []
    },
    ...o
  })
const tile = (o: Partial<MissionTile> = {}): MissionTile => {
  const t: MissionTile = {
    key: 'k',
    chatId: 'c1',
    agent: 'a',
    title: 'My chat',
    room: false,
    state: 'working',
    pausing: false,
    compacting: false,
    line: 'Working…',
    tool: null,
    startedAt: 10,
    usd: 0,
    ...o
  }
  return { ...t, key: o.key ?? `${t.chatId}:${t.agent}` }
}
const ended = (o: Partial<MissionTile> = {}): MissionTile => tile({ state: 'ended', end: 'done', endedAt: 100, ...o })
const spots = (o: Parameters<typeof officePlaces>[0]) => officePlaces(o).spots
const at = (o: Parameters<typeof officePlaces>[0], name: string) => spots(o).find((s) => s.agent === name)!
const base = { agents: [agent('a'), agent('b'), agent('c')], chats: [] as ChatMeta[], tiles: [] as MissionTile[], now: 100 }

describe('officePlaces and a website visitor chat', () => {
  it('neither wakes an agent nor is where its desk opens', () => {
    const v = chat({ id: 'visitor', agentName: 'a', updatedAt: 99, embed: { embedId: 'e', visitorId: 'v' } })
    const own = chat({ id: 'own', agentName: 'a', inFlight: false, updatedAt: 1 })
    expect(at({ ...base, chats: [v], tiles: [] }, 'a')).toMatchObject({ mood: 'asleep', openChatId: null })
    expect(at({ ...base, chats: [v, own], tiles: [] }, 'a').openChatId).toBe('own')
  })
})

describe('officePlaces', () => {
  it('asleep by default', () => {
    const { spots, rooms } = officePlaces(base)
    expect(spots.map((s) => s.agent)).toEqual(['a', 'b', 'c'])
    expect(spots[0]).toEqual({
      agent: 'a',
      place: { kind: 'office' },
      mood: 'asleep',
      tile: null,
      more: 0,
      usd: 0,
      openChatId: null,
      temp: false
    })
    expect(rooms).toEqual([])
  })

  it('a chat a peer agent asked in never sends a same-named local agent visiting', () => {
    const asked = chat({
      id: 'ask',
      agentName: 'b',
      asked: { by: 'a', from: '', fromTitle: '', chain: [], peer: { id: 'p', label: 'mac', mine: false } }
    })
    expect(at({ ...base, chats: [asked], tiles: [tile({ chatId: 'ask', agent: 'b' })] }, 'a').place).toEqual({ kind: 'office' })
  })

  it('working from own running chat', () => {
    const t = tile({ usd: 0.5 })
    const s = at({ ...base, chats: [chat()], tiles: [t] }, 'a')
    expect(s).toMatchObject({ place: { kind: 'office' }, mood: 'working', tile: t, more: 0, usd: 0.5, openChatId: 'c1', temp: false })
    expect(at({ ...base, chats: [chat()], tiles: [t] }, 'b').mood).toBe('asleep')
  })

  it('visit beats meeting beats own chat', () => {
    const own = chat({ id: 'own', agentName: 'a' })
    const asked = chat({ id: 'ask', agentName: 'b', asked: { by: 'a', from: 'own', fromTitle: 'x', chain: [] } })
    const rm = room(['a', 'c'], {}, ['c'])
    const tiles = [tile({ chatId: 'own' }), tile({ chatId: 'ask', agent: 'b' }), tile({ chatId: 'r1', agent: 'c', room: true })]
    const all = { ...base, chats: [own, asked, rm], tiles }
    expect(at(all, 'a').place).toEqual({ kind: 'visit', host: 'b' })
    // The asked chat ends: the visitor goes to the meeting it is a member of.
    expect(at({ ...all, chats: [own, { ...asked, inFlight: false }, rm] }, 'a').place).toEqual({ kind: 'meeting', chatId: 'r1' })
    // No room either: its own chat.
    expect(at({ ...all, chats: [own, { ...asked, inFlight: false }] }, 'a').place).toEqual({ kind: 'office' })
    // The host stays in its own office while the visitor stands there.
    expect(at(all, 'b').place).toEqual({ kind: 'office' })
    // A meeting member sits awake even when it is not its turn.
    expect(at(all, 'a').mood).toBe('working')
  })

  it('two rooms: active one wins', () => {
    const r1 = room(['a', 'b'], { id: 'r1' }, ['b'])
    const r2 = room(['a', 'b'], { id: 'r2' }, ['a'])
    const tiles = [
      tile({ chatId: 'r1', agent: 'b', room: true, startedAt: 1 }),
      tile({ chatId: 'r2', agent: 'a', room: true, startedAt: 5 })
    ]
    const o = { ...base, chats: [r1, r2], tiles }
    expect(at(o, 'a').place).toEqual({ kind: 'meeting', chatId: 'r2' })
    // Not active in either: the room whose turn started first.
    const quiet = [r1, r2].map((r) => ({ ...r, group: { ...r.group!, active: [] } }))
    expect(at({ ...o, chats: quiet }, 'a').place).toEqual({ kind: 'meeting', chatId: 'r1' })
  })

  it('several chats: approval shown first, more = 2, usd summed', () => {
    const chats = [chat({ id: 'x' }), chat({ id: 'y' }), chat({ id: 'z' }), chat({ id: 'w' })]
    const tiles = [
      tile({ chatId: 'x', startedAt: 10, usd: 1 }),
      tile({ chatId: 'y', startedAt: 20, usd: 2 }),
      tile({ chatId: 'z', startedAt: 30, usd: 4, state: 'approval' }),
      tile({ chatId: 'w', startedAt: 5, usd: 8, state: 'asked' })
    ]
    const s = at({ ...base, chats, tiles }, 'a')
    // Waiting ones first (z and w), the newest of those on top.
    expect(s.tile?.chatId).toBe('z')
    expect(s).toMatchObject({ mood: 'approval', more: 3, usd: 15, openChatId: 'z' })
    const calm = tiles.slice(0, 3).map((t) => ({ ...t, state: 'working' as const }))
    const c = at({ ...base, chats: chats.slice(0, 3), tiles: calm }, 'a')
    expect(c).toMatchObject({ mood: 'working', more: 2, usd: 7, openChatId: 'z' })
    expect(c.tile?.chatId).toBe('z')
  })

  it('ended tile → mood ended within LINGER_MS', () => {
    const t = ended({ usd: 0.42, endedAt: 100 })
    const o = { ...base, chats: [chat({ inFlight: false })], tiles: [t], now: 100 + LINGER_MS }
    expect(at(o, 'a')).toMatchObject({ mood: 'ended', tile: t, more: 0, usd: 0.42, openChatId: 'c1' })
    // Past the linger stepTiles has dropped the tile: asleep, but the chat is still the click target.
    expect(at({ ...o, tiles: [] }, 'a')).toMatchObject({ mood: 'asleep', tile: null, openChatId: 'c1' })
    // A stale list is not trusted either.
    expect(at({ ...o, now: 100 + LINGER_MS + 1 }, 'a')).toMatchObject({ mood: 'asleep', tile: null })
  })

  it('a running tile beats a lingering one', () => {
    const run = tile({ chatId: 'n', usd: 1 })
    const old = ended({ chatId: 'c1', usd: 9 })
    const s = at({ ...base, chats: [chat({ inFlight: false }), chat({ id: 'n' })], tiles: [old, run] }, 'a')
    expect(s).toMatchObject({ mood: 'working', tile: run, more: 0, usd: 1 })
  })

  it('deleted agent gets temp spot', () => {
    const o = { ...base, chats: [chat({ id: 'g', agentName: 'ghost' })], tiles: [tile({ chatId: 'g', agent: 'ghost', usd: 1 })] }
    const s = spots(o)
    expect(s.map((x) => x.agent)).toEqual(['a', 'b', 'c', 'ghost'])
    expect(s[3]).toMatchObject({ temp: true, mood: 'working', place: { kind: 'office' }, openChatId: 'g' })
    expect(s.slice(0, 3).every((x) => !x.temp)).toBe(true)
    // Not running: no temp spot.
    expect(spots({ ...o, chats: [chat({ id: 'g', agentName: 'ghost', inFlight: false })], tiles: [] })).toHaveLength(3)
  })

  it('Zumi Bot (builtIn) gets an office', () => {
    const o = {
      ...base,
      agents: [agent('Zumi Bot', { builtIn: true }), agent('a')],
      chats: [chat({ agentName: 'Zumi Bot' })],
      tiles: [tile({ agent: 'Zumi Bot' })]
    }
    expect(spots(o)[0]).toMatchObject({ agent: 'Zumi Bot', mood: 'working', temp: false })
  })

  it('room lingers as ended after its turn', () => {
    const rm = room(['a', 'b'], {}, ['a'])
    const live = tile({ chatId: 'r1', agent: 'a', room: true, usd: 1 })
    const running = officePlaces({ ...base, chats: [rm], tiles: [live] })
    expect(running.rooms).toEqual([{ chatId: 'r1', title: 'The room', members: ['a', 'b'], tile: live, ended: false }])
    expect(running.spots.map((s) => s.place.kind)).toEqual(['meeting', 'meeting', 'office'])
    const done = ended({ chatId: 'r1', agent: 'a', room: true })
    const after = officePlaces({ ...base, chats: [{ ...rm, inFlight: false }], tiles: [done] })
    expect(after.rooms).toEqual([{ chatId: 'r1', title: 'The room', members: ['a', 'b'], tile: done, ended: true }])
    // Its members are back in their offices, and a room tile is no office tile.
    expect(after.spots.map((s) => [s.place.kind, s.mood])).toEqual([
      ['office', 'asleep'],
      ['office', 'asleep'],
      ['office', 'asleep']
    ])
    expect(officePlaces({ ...base, chats: [{ ...rm, inFlight: false }], tiles: [] }).rooms).toEqual([])
  })

  it('rooms keep first-seen order while they exist', () => {
    const r1 = room(['a'], { id: 'r1' })
    const r2 = room(['a'], { id: 'r2' })
    const tiles = [tile({ chatId: 'r2', agent: 'a', room: true }), tile({ chatId: 'r1', agent: 'a', room: true })]
    expect(officePlaces({ ...base, chats: [r1, r2], tiles }).rooms.map((r) => r.chatId)).toEqual(['r2', 'r1'])
  })

  it('rooms with no tile yet come in createdAt then id order, whatever the chat list order', () => {
    const r1 = room(['a'], { id: 'r1', createdAt: 5 })
    const r2 = room(['a'], { id: 'r2', createdAt: 3 })
    const r3 = room(['a'], { id: 'r0', createdAt: 5 })
    const ids = (chats: ChatMeta[]): string[] => officePlaces({ ...base, chats, tiles: [] }).rooms.map((r) => r.chatId)
    expect(ids([r1, r2, r3])).toEqual(['r2', 'r0', 'r1'])
    expect(ids([r3, r1, r2])).toEqual(['r2', 'r0', 'r1'])
  })

  it('openChatId falls back to latest chat', () => {
    const chats = [
      chat({ id: 'old', updatedAt: 5, inFlight: false }),
      chat({ id: 'new', updatedAt: 9, inFlight: false }),
      chat({ id: 'b1', agentName: 'b', updatedAt: 50, inFlight: false })
    ]
    expect(at({ ...base, chats }, 'a')).toMatchObject({ mood: 'asleep', openChatId: 'new' })
    expect(at({ ...base, chats }, 'c').openChatId).toBeNull()
    // Rooms are nobody's own chat.
    expect(at({ ...base, chats: [room(['c'], { inFlight: false })] }, 'c').openChatId).toBeNull()
  })
})
