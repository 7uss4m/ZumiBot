import { describe, expect, it } from 'vitest'
import type { ChatMeta, ChatItem } from '../src/types'
import { carriedMeta, isLocked, rewriteRoot, teleportRefusal, TELEPORT_TEXT, checkPackBody, CARRIED_KEYS } from '../src/teleport'

const meta: ChatMeta = { id: 'c', agentName: 'a', sessionId: 's', cwd: '/a/x', title: 't', createdAt: 1, updatedAt: 1, inFlight: false }
describe('teleport', () => {
  it.each(['group', 'asked', 'embed', 'channel', 'invite', 'autopilot', 'attempt', 'workflow', 'workflowTest', 'cardComments'] as const)(
    'refuses %s',
    (key) => {
      expect(teleportRefusal({ ...meta, [key]: {} })).toBe(TELEPORT_TEXT.owned)
    }
  )
  it('refuses busy, paused, waiting and goal chats', () => {
    for (const patch of [
      { inFlight: true },
      { compacting: true },
      { pause: {} },
      { tasks: [{}] },
      { steering: [{}] },
      { later: [{}] },
      { resume: {} },
      { goal: { status: 'working' } }
    ])
      expect(teleportRefusal({ ...meta, ...patch } as ChatMeta)).not.toBeNull()
    expect(teleportRefusal(meta)).toBeNull()
    expect(teleportRefusal({ ...meta, agentName: 'zumi-bot' })).toBe(TELEPORT_TEXT.builtIn)
  })
  it('carries only the allow-list and restarts other engines', () => {
    const value = carriedMeta({ ...meta, allowRules: ['secret'] }, false)
    expect(value).not.toHaveProperty('allowRules')
    expect(value).not.toHaveProperty('teleport')
    expect(value.sessionId).toBeNull()
    expect(value.next).toEqual({ seed: true })
    expect(isLocked({ teleport: { state: 'away' } } as ChatMeta)).toBe(true)
  })
  it('rewrites tool paths with boundaries, leaving messages alone', () => {
    const items = [
      { type: 'tool', input: ['/a/x', '/a/x/f', '/a/xy'] },
      { type: 'user', text: '/a/x/f' }
    ] as unknown as ChatItem[]
    expect(rewriteRoot(items, '/a/x', '/b')).toEqual([{ type: 'tool', input: ['/b', '/b/f', '/a/xy'] }, items[1]])
    expect(rewriteRoot([{ type: 'tool', input: 'C:\\a\\x\\f' }] as unknown as ChatItem[], 'C:\\a\\x', 'D:\\b')[0]).toMatchObject({
      input: 'D:\\b\\f'
    })
  })
  it('checks pack bodies strictly', () => {
    const body = { v: 1, id: 't1', chatId: 'c', haves: [], ignored: [] }
    expect(checkPackBody(body)).toEqual(body)
    for (const bad of [
      { ...body, extra: true },
      { ...body, id: '../x' },
      { ...body, ignored: ['../x'] },
      { ...body, ignored: ['/x'] },
      { ...body, haves: Array(1001).fill('a'.repeat(40)) }
    ])
      expect(checkPackBody(bad)).toBeNull()
  })
})

const policy: Record<keyof ChatMeta, 'carried' | 'local' | 'refused'> = {
  private: 'carried',
  teleport: 'local',
  teleportId: 'local',
  proofTurn: 'local',
  movedNote: 'local',
  id: 'local',
  agentName: 'carried',
  sessionId: 'carried',
  sessionEngine: 'carried',
  cwd: 'local',
  title: 'carried',
  createdAt: 'carried',
  updatedAt: 'carried',
  inFlight: 'refused',
  group: 'refused',
  reactions: 'carried',
  tasks: 'refused',
  steering: 'refused',
  next: 'carried',
  compact: 'carried',
  held: 'refused',
  pause: 'refused',
  pauseCap: 'refused',
  lost: 'local',
  context: 'carried',
  model: 'carried',
  modelByHand: 'carried',
  acpOffer: 'local',
  permissionMode: 'carried',
  effort: 'carried',
  compacting: 'refused',
  replyAt: 'carried',
  failedAt: 'carried',
  seenAt: 'carried',
  mark: 'local',
  archivedAt: 'local',
  unarchivedAt: 'local',
  muted: 'carried',
  asked: 'refused',
  workflow: 'refused',
  autopilot: 'refused',
  workflowRules: 'local',
  workflowTest: 'refused',
  voice: 'carried',
  channel: 'refused',
  resume: 'refused',
  later: 'refused',
  worktree: 'local',
  handoff: 'carried',
  engine: 'local',
  engineReturn: 'local',
  task: 'local',
  embed: 'refused',
  cardComments: 'refused',
  attempt: 'refused',
  pr: 'carried',
  allowRules: 'local',
  suggested: 'carried',
  titlePending: 'carried',
  coach: 'carried',
  check: 'carried',
  checkState: 'local',
  goal: 'refused',
  invite: 'refused',
  forkedFrom: 'carried'
}
it('makes an explicit choice for every meta field', () => {
  expect(
    Object.keys(policy)
      .filter((k) => policy[k as keyof ChatMeta] === 'carried')
      .sort()
  ).toEqual([...CARRIED_KEYS].sort())
})
it('checks every wire shape and rejects unknown keys', async () => {
  const { checkFacts, checkReport, checkCommitBody, checkOffers } = await import('../src/teleport')
  const facts = {
    agent: 'a',
    engine: 'claude',
    kind: 'repo',
    homeRel: 'project',
    roots: [],
    commits: [],
    branch: 'main',
    programs: [],
    vaultItems: [],
    mcpServers: [],
    skills: [],
    modules: false,
    lfs: false,
    submodules: [],
    nested: [],
    items: { count: 0, lastId: null },
    bytes: 0,
    history: false,
    processes: 0
  }
  const report = { blocks: [], warnings: [{ kind: 'modules' }], folder: null, bytes: 0 }
  const commit = { v: 1, sha256: 'a'.repeat(64), folder: null }
  const offers = { v: 1, offers: [{ chatId: 'c', at: 1, ignored: ['.env'] }] }
  expect(checkFacts(facts)).toEqual(facts)
  expect(checkReport(report)).toEqual(report)
  expect(checkCommitBody(commit)).toEqual(commit)
  expect(checkOffers(offers)).toEqual(offers.offers)
  expect(checkFacts({ ...facts, extra: true })).toBeNull()
  expect(checkReport({ ...report, extra: true })).toBeNull()
  expect(checkCommitBody({ ...commit, extra: true })).toBeNull()
  expect(checkOffers({ ...offers, extra: true })).toBeNull()
  expect(checkFacts({ ...facts, items: { count: 0, lastId: null, extra: true } })).toBeNull()
  expect(checkReport({ ...report, warnings: [{ kind: 'modules', extra: true }] })).toBeNull()
  expect(checkOffers({ ...offers, offers: [{ chatId: 'c', at: 1, ignored: ['C:\\secret'] }] })).toBeNull()
})
it('drops sessionEngine with a dropped session and converts moved path separators', () => {
  expect(carriedMeta({ ...meta, sessionEngine: 'codex' }, false)).not.toHaveProperty('sessionEngine')
  const tool = (path: string) => [{ type: 'tool', input: path }] as unknown as ChatItem[]
  expect(rewriteRoot(tool('C:\\old\\dir\\file'), 'C:\\old', '/new')[0]).toMatchObject({ input: '/new/dir/file' })
  expect(rewriteRoot(tool('/old/dir/file'), '/old', 'C:\\new')[0]).toMatchObject({ input: 'C:\\new\\dir\\file' })
})
