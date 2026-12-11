import { describe, expect, it } from 'vitest'
import { turnKey, type TurnCost } from '@zumibot/shared/missionControl'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import {
  LINGER_MS,
  costText,
  endLabel,
  runningTiles,
  stepTiles,
  totalUsd,
  waitingCount,
  type ChatLive,
  type MissionTile
} from '../src/state/missionControl'
import { formatUsd } from '../src/state/usageReport'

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
const room = (members: string[], o: Partial<ChatMeta> = {}): ChatMeta =>
  chat({
    id: 'r1',
    agentName: '',
    title: 'The room',
    group: {
      members,
      sessions: {},
      seen: {},
      role: '',
      active: members.map((m) => ({ agent: m, turn: `t-${m}`, since: 1 })),
      queue: []
    },
    ...o
  })
const view = (items: ChatItem[] = [], streaming = '', streamingBy: Record<string, string> = {}): ChatLive => ({
  items,
  streaming,
  streamingBy
})
const user: ChatItem = { type: 'user', id: 'u', text: 'go', ts: 1 }
const say = (id: string, text: string, extra: object = {}): ChatItem => ({ type: 'assistant', id, text, ts: 2, ...extra }) as ChatItem
const tool = (id: string, result: string | null, input: unknown = { command: 'ls', description: 'List files' }): ChatItem => ({
  type: 'tool',
  id,
  name: 'Bash',
  input,
  result,
  isError: false,
  blocked: false,
  ts: 3
})
const approval = (id: string, toolName: string): ChatItem =>
  ({ type: 'approval', id, ts: 4, toolName, input: {}, status: 'pending' }) as unknown as ChatItem
const noCosts = new Map<string, TurnCost>()
const run = (chats: ChatMeta[], views: Record<string, ChatLive | undefined> = {}, costs = noCosts, now = 100) =>
  runningTiles({ chats, views, costs, now })

describe('runningTiles and a website visitor chat', () => {
  it('shows no tile for it', () => {
    expect(run([chat({ id: 'visitor', embed: { embedId: 'e', visitorId: 'v' } })])).toEqual([])
  })
})

describe('runningTiles', () => {
  it('single running chat makes one tile', () => {
    const [t, ...rest] = run([chat(), chat({ id: 'idle', inFlight: false })])
    expect(rest).toEqual([])
    expect(t).toMatchObject({
      key: turnKey('c1', 'a'),
      title: 'My chat',
      agent: 'a',
      room: false,
      state: 'working',
      line: 'Working…',
      tool: null,
      pausing: false,
      compacting: false,
      startedAt: 100,
      usd: 0
    })
  })

  it('room makes one tile per active member', () => {
    const tiles = run([room(['x', 'y'])])
    expect(tiles.map((t) => [t.agent, t.room, t.title])).toEqual([
      ['x', true, 'The room'],
      ['y', true, 'The room']
    ])
  })

  it('skips an archived running chat', () => {
    expect(run([chat({ archivedAt: 5 })])).toEqual([])
  })

  it('line prefers streamed text, then assistant text, then Thinking…', () => {
    const items = [user, say('a1', 'earlier reply')]
    expect(run([chat()], { c1: view(items, 'streaming now') })[0]!.line).toBe('streaming now')
    expect(run([chat()], { c1: view(items) })[0]!.line).toBe('earlier reply')
    const thinking: ChatItem = { type: 'thinking', id: 'th', text: 'hm', ts: 5 }
    expect(run([chat()], { c1: view([...items, thinking]) })[0]!.line).toBe('Thinking…')
    // Text from before the last user message is not this turn's.
    expect(run([chat()], { c1: view([say('old', 'old reply'), user]) })[0]!.line).toBe('Working…')
  })

  it('keeps the last 2 lines, collapsed, with hidden characters escaped', () => {
    const t = run([chat()], { c1: view([user], 'one\n\ntwo   words\n  three‮  ') })[0]!
    expect(t.line).toBe('two words\nthree\\u{202e}')
  })

  it('a room member reads its own streamed text', () => {
    const tiles = run([room(['x', 'y'])], { r1: view([], '', { x: 'from x' }) })
    expect(tiles.map((t) => t.line)).toEqual(['from x', 'Working…'])
  })

  it('hides a streamed pass marker', () => {
    expect(run([room(['x'])], { r1: view([], '', { x: '[[PA' }) })[0]!.line).toBe('Working…')
  })

  it('tool shows running tool, else last tool dimmed', () => {
    const items = [user, tool('t1', 'out', { command: 'ls', description: 'List files' })]
    expect(run([chat()], { c1: view(items) })[0]!.tool).toEqual({ title: 'List files', detail: 'ls', running: false })
    const more = [...items, tool('t2', null, { command: 'npm test', description: 'Run tests' })]
    expect(run([chat()], { c1: view(more) })[0]!.tool).toEqual({ title: 'Run tests', detail: 'npm test', running: true })
  })

  it('pausing and compacting come from the chat while it runs', () => {
    expect(run([chat({ pause: 'pausing', compacting: true })])[0]).toMatchObject({ pausing: true, compacting: true })
  })

  it('approval and asked states', () => {
    const tiles = run([chat({ id: 'p' }), chat({ id: 'q', agentName: 'b' })], {
      p: view([user, approval('ap', 'Bash')]),
      q: view([user, approval('aq', 'AskUserQuestion')])
    })
    expect(tiles.map((t) => t.state)).toEqual(['approval', 'asked'])
    expect(waitingCount(tiles)).toBe(2)
    expect(waitingCount(run([chat()]))).toBe(0)
  })

  it('cost from turn costs by key', () => {
    const costs = new Map([[turnKey('c1', 'a'), { chatId: 'c1', agent: 'a', usd: 0.4213, startedAt: 42 }]])
    const tiles = run([chat()], {}, costs)
    expect(tiles[0]).toMatchObject({ usd: 0.4213, startedAt: 42 })
    expect(totalUsd([...tiles, { ...tiles[0]!, usd: 1 }])).toBeCloseTo(1.4213)
    expect(costText(0)).toBe('—')
    expect(costText(0.4213)).toBe(formatUsd(0.4213))
  })
})

describe('stepTiles', () => {
  const step = (
    prev: MissionTile[],
    chats: ChatMeta[],
    now: number,
    views: Record<string, ChatLive | undefined> = {},
    costs?: Map<string, TurnCost>
  ) => stepTiles(prev, run(chats, views, costs ?? noCosts, now), chats, now, views, costs)

  it('ended tile lingers then drops', () => {
    const t0 = step([], [chat()], 1000)
    const stopped = chat({ inFlight: false })
    const t1 = step(t0, [stopped], 1001)
    expect(t1[0]).toMatchObject({ state: 'ended', end: 'done', endedAt: 1001 })
    expect(step(t1, [stopped], 1001 + LINGER_MS)).toHaveLength(1)
    expect(step(t1, [stopped], 1001 + LINGER_MS + 1)).toHaveLength(0)
  })

  it('freezes line and tool, dims the tool at the end', () => {
    const v = { c1: view([user, say('a', 'last words'), tool('t', null)]) }
    const t0 = step([], [chat()], 1, v)
    const ended = step(t0, [chat({ inFlight: false })], 2, v)[0]!
    expect(ended.line).toBe('last words')
    expect(ended.tool?.running).toBe(false)
    expect(ended).toMatchObject({ pausing: false, compacting: false })
  })

  const endOf = (c: Partial<ChatMeta>, items: ChatItem[] = []) => {
    const t0 = step([], [chat()], 1)
    return step(t0, [chat({ inFlight: false, ...c })], 2, { c1: view(items) })[0]!
  }
  const fmt = () => '3:40 PM'

  it('end reasons', () => {
    const err: ChatItem = { type: 'error', id: 'e', text: 'boom', ts: 3 }
    expect(endOf({}, [user, err]).end).toBe('error')
    const stopNotice: ChatItem = { type: 'notice', id: 'n', kind: 'stopped', text: 'Stopped.', ts: 3 }
    expect(endOf({}, [user, stopNotice]).end).toBe('stopped')
    // An error from an earlier turn is not this one's.
    expect(endOf({}, [err, user]).end).toBe('done')
    expect(endOf({ pause: 'paused' }).end).toBe('paused')
    const cap = endOf({ pause: 'paused', pauseCap: { scope: { kind: 'agent' }, label: 'a', spentUsd: 2, limitUsd: 1, capUsd: 1 } as never })
    expect(cap.end).toBe('cap')
    expect(endLabel(cap, fmt)).toBe('Paused at spend cap')
    const hop: ChatItem = { type: 'notice', id: 'h', kind: 'paused', text: 'Agents paused', ts: 3 }
    expect(endLabel(endOf({}, [user, hop]), fmt)).toBe('Waiting for Continue')
    const limit = endOf({ resume: { at: 5000, after: 'u', waits: 1 } }, [user, { type: 'error', id: 'e', text: 'limit', ts: 3 }])
    expect(limit).toMatchObject({ end: 'limit', resumesAt: 5000 })
    expect(endLabel(limit, fmt)).toBe('Usage limit · resumes 3:40 PM')
  })

  it('a lingering tile re-reads its end reason as the late meta and items land', () => {
    const t0 = step([], [chat()], 1)
    const early = step(t0, [chat({ inFlight: false, pause: 'pausing' })], 2, { c1: view([user]) })
    expect(early[0]).toMatchObject({ end: 'paused', endedAt: 2 })
    const landed = step(early, [chat({ inFlight: false, pause: 'paused' })], 3, { c1: view([user]) })
    expect(landed[0]).toMatchObject({ end: 'paused', endedAt: 2 })

    // Limit: the error item is there, the wait is not yet.
    const limitErr: ChatItem = { type: 'error', id: 'e', text: 'limit', ts: 3 }
    const noWait = step(t0, [chat({ inFlight: false })], 2, { c1: view([user, limitErr]) })
    expect(noWait[0]).toMatchObject({ end: 'error' })
    const wait = chat({ inFlight: false, resume: { at: 5000, after: 'u', waits: 1 } })
    const limit = step(noWait, [wait], 3, { c1: view([user, limitErr]) })[0]!
    expect(limit).toMatchObject({ end: 'limit', resumesAt: 5000, endedAt: 2 })
    expect(endLabel(limit, () => '3:40 PM')).toBe('Usage limit · resumes 3:40 PM')

    // A failure before the turn starts: its error item follows the meta.
    const bare = step(t0, [chat({ inFlight: false })], 2, {})
    expect(bare[0]).toMatchObject({ end: 'done' })
    const err: ChatItem = { type: 'error', id: 'e2', text: 'boom', ts: 3 }
    expect(step(bare, [chat({ inFlight: false })], 3, { c1: view([user, err]) })[0]).toMatchObject({ end: 'error', endedAt: 2 })
  })

  it('end labels', () => {
    const base = step([], [chat()], 1)[0]!
    expect(endLabel({ ...base, end: 'stopped' }, fmt)).toBe('Stopped')
    expect(endLabel({ ...base, end: 'error' }, fmt)).toBe('Error')
    expect(endLabel({ ...base, end: 'paused' }, fmt)).toBe('Paused')
    expect(endLabel({ ...base, end: 'done', usd: 0.42 }, fmt)).toBe('Done · $0.42')
    expect(endLabel({ ...base, end: 'done' }, fmt)).toBe('Done')
  })

  it("an ended tile takes its own turn's final cost, not a later turn's", () => {
    const k = turnKey('c1', 'a')
    const t0 = step([], [chat()], 1, {}, new Map([[k, { chatId: 'c1', agent: 'a', usd: 0.1, startedAt: 1 }]]))
    const done = chat({ inFlight: false })
    const fin = new Map([[k, { chatId: 'c1', agent: 'a', usd: 0.42, startedAt: 1, endedAt: 5 }]])
    expect(step(t0, [done], 6, {}, fin)[0]!.usd).toBe(0.42)
    const other = new Map([[k, { chatId: 'c1', agent: 'a', usd: 9, startedAt: 7, endedAt: 8 }]])
    expect(step(t0, [done], 6, {}, other)[0]!.usd).toBe(0.1)
  })

  it('new turn takes over lingering tile in place', () => {
    const chats = [chat({ id: 'A', agentName: 'a' }), chat({ id: 'B', agentName: 'b' })]
    let tiles = step([], chats, 1)
    expect(tiles.map((t) => t.chatId)).toEqual(['A', 'B'])
    const aDone = [chat({ id: 'A', agentName: 'a', inFlight: false }), chats[1]!]
    tiles = step(tiles, aDone, 2)
    expect(tiles.map((t) => [t.chatId, t.state])).toEqual([
      ['A', 'ended'],
      ['B', 'working']
    ])
    const withC = [...aDone, chat({ id: 'C', agentName: 'c' })]
    tiles = step(tiles, withC, 3)
    expect(tiles.map((t) => t.chatId)).toEqual(['A', 'B', 'C'])
    const again = [chat({ id: 'A', agentName: 'a' }), chats[1]!, withC[2]!]
    const costs = new Map([[turnKey('A', 'a'), { chatId: 'A', agent: 'a', usd: 0.05, startedAt: 4 }]])
    tiles = step(tiles, again, 4, {}, costs)
    expect(tiles.map((t) => t.chatId)).toEqual(['A', 'B', 'C'])
    expect(tiles[0]).toMatchObject({ state: 'working', usd: 0.05, startedAt: 4 })
    expect(tiles[0]!.end).toBeUndefined()
  })

  it('removed or archived chat drops tile at once', () => {
    const tiles = step([], [chat(), chat({ id: 'z', agentName: 'z' })], 1)
    expect(step(tiles, [chat()], 2).map((t) => t.chatId)).toEqual(['c1'])
    expect(step(tiles, [chat({ archivedAt: 5 }), chat({ id: 'z', agentName: 'z' })], 2).map((t) => t.chatId)).toEqual(['z'])
    const ended = step(tiles, [chat({ inFlight: false }), chat({ id: 'z', agentName: 'z' })], 2)
    expect(step(ended, [chat({ id: 'z', agentName: 'z' })], 3).map((t) => t.chatId)).toEqual(['z'])
  })

  it('a room member leaving ends only its tile', () => {
    const r = room(['x', 'y'])
    const tiles = step([], [r], 1)
    const after = room(['x', 'y'])
    after.group!.active = [after.group!.active[0]!]
    const next = step(tiles, [after], 2)
    expect(next.map((t) => [t.agent, t.state])).toEqual([
      ['x', 'working'],
      ['y', 'ended']
    ])
  })
})
