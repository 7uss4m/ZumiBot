import { describe, expect, it } from 'vitest'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import {
  agentDefaultCwd,
  emptyNewChatDraft,
  pickDraftAgent,
  groupBlockedReason,
  councilNoteFor,
  newChatTarget,
  newGroupTarget,
  parentPath,
  recentFolders,
  renameDraftAgent,
  runSettingsChanged,
  soleAgent,
  defaultAgent
} from '../src/state/newChat'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'

const agent = (name: string, extra: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath: `/agents/${name}.md`,
  name,
  description: '',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...extra
})

const chat = (id: string, agentName: string, cwd: string, updatedAt: number): ChatMeta => ({
  id,
  agentName,
  sessionId: null,
  cwd,
  title: '',
  createdAt: 0,
  updatedAt,
  inFlight: false
})

describe('recentFolders', () => {
  const agents = [agent('writer'), agent('reviewer'), agent('bot', { builtIn: true })]

  it('lists each folder once, most recently used first, across agents', () => {
    const chats = [chat('a', 'writer', '/w/site', 10), chat('b', 'reviewer', '/w/api', 30), chat('c', 'writer', '/w/site', 20)]
    expect(recentFolders(agents, chats)).toEqual(['/w/api', '/w/site'])
  })

  it('skips the fixed folder of built-in agents', () => {
    const chats = [chat('a', 'bot', '/agents', 50), chat('b', 'writer', '/w/site', 10)]
    expect(recentFolders(agents, chats)).toEqual(['/w/site'])
  })

  it('stops at the limit', () => {
    const chats = [chat('a', 'writer', '/1', 3), chat('b', 'writer', '/2', 2), chat('c', 'writer', '/3', 1)]
    expect(recentFolders(agents, chats, 2)).toEqual(['/1', '/2'])
  })

  it('never lists a worktree path', () => {
    const wt = { root: '/w/site-x', branch: 'zumibot/x', source: '/w/site', folder: '/w/site', links: [] }
    const chats = [{ ...chat('a', 'writer', '/w/site-x', 10), worktree: wt }]
    expect(recentFolders(agents, chats)).toEqual(['/w/site'])
  })
})

describe('newChatTarget', () => {
  const agents = [agent('writer'), agent('broken', { error: 'bad yaml' }), agent('bot', { builtIn: true })]

  it('is null until an agent is picked', () => {
    expect(newChatTarget({ ...emptyNewChatDraft, cwd: '/w/site' }, agents)).toBeNull()
  })

  it('needs no folder: with none picked the chat gets a scratch folder', () => {
    expect(newChatTarget({ ...emptyNewChatDraft, agentName: 'writer' }, agents)).toEqual({ agentName: 'writer', folder: 'none' })
  })

  it('targets the picked agent and folder', () => {
    expect(newChatTarget({ ...emptyNewChatDraft, agentName: 'writer', cwd: '/w/site' }, agents)).toEqual({
      agentName: 'writer',
      folder: { cwd: '/w/site' }
    })
  })

  it('is null when the picked agent is gone or has an error', () => {
    expect(newChatTarget({ ...emptyNewChatDraft, agentName: 'deleted', cwd: '/w/site' }, agents)).toBeNull()
    expect(newChatTarget({ ...emptyNewChatDraft, agentName: 'broken', cwd: '/w/site' }, agents)).toBeNull()
  })

  it('needs no folder for a built-in agent, whose folder is fixed', () => {
    expect(newChatTarget({ ...emptyNewChatDraft, agentName: 'bot', cwd: null }, agents)).toEqual({ agentName: 'bot', folder: 'last' })
    expect(newChatTarget({ ...emptyNewChatDraft, agentName: 'bot', cwd: '/w/site' }, agents)).toEqual({ agentName: 'bot', folder: 'last' })
  })
})

describe('soleAgent', () => {
  it('picks the only loadable agent, so a first run with Zumi Bot alone can send at once', () => {
    expect(soleAgent([agent(ZUMI_BOT_NAME, { builtIn: true })])).toBe(ZUMI_BOT_NAME)
  })
  it('skips agents whose file has an error', () => {
    expect(soleAgent([agent(ZUMI_BOT_NAME, { builtIn: true }), agent('broken', { error: 'bad frontmatter' })])).toBe(ZUMI_BOT_NAME)
  })
  it('leaves the pick to the user when there are several, or none', () => {
    expect(soleAgent([agent(ZUMI_BOT_NAME, { builtIn: true }), agent('reviewer')])).toBeNull()
    expect(soleAgent([])).toBeNull()
  })
})

describe('defaultAgent', () => {
  const zumi = agent(ZUMI_BOT_NAME, { builtIn: true })
  it('picks Zumi Bot on a first run even when the user has agents of their own', () => {
    expect(defaultAgent([zumi, agent('reviewer')], true)).toBe(ZUMI_BOT_NAME)
  })
  it('leaves the pick to the user once a chat was used', () => {
    expect(defaultAgent([zumi, agent('reviewer')], false)).toBeNull()
  })
  it('still picks the only agent at any time', () => {
    expect(defaultAgent([agent('reviewer')], false)).toBe('reviewer')
  })
})

describe('runSettingsChanged', () => {
  it('is false until model, mode or effort is set, so the screen shows one Options chip', () => {
    expect(runSettingsChanged(emptyNewChatDraft)).toBe(false)
    expect(runSettingsChanged({ ...emptyNewChatDraft, model: 'haiku' })).toBe(true)
    expect(runSettingsChanged({ ...emptyNewChatDraft, permissionMode: 'plan' })).toBe(true)
    expect(runSettingsChanged({ ...emptyNewChatDraft, effort: 'max' })).toBe(true)
  })
})

describe('renameDraftAgent', () => {
  it('follows a rename of the picked agent', () => {
    const draft = { ...emptyNewChatDraft, agentName: 'writer', cwd: '/w', text: 'hi' }
    expect(renameDraftAgent(draft, [{ from: 'writer', to: 'author' }])).toEqual({ ...draft, agentName: 'author' })
  })

  it('keeps the same draft when another agent is renamed', () => {
    const draft = { ...emptyNewChatDraft, agentName: 'writer', cwd: '/w', text: 'hi' }
    expect(renameDraftAgent(draft, [{ from: 'reviewer', to: 'critic' }])).toBe(draft)
  })
})

describe('parentPath', () => {
  it('drops the last segment', () => {
    expect(parentPath('/home/me/app')).toBe('/home/me')
    expect(parentPath('/home/me/app/')).toBe('/home/me')
  })
  it('stops at the root', () => {
    expect(parentPath('/app')).toBe('/')
  })
})

describe('group drafts', () => {
  const agents = [agent('writer'), agent('reviewer'), agent(ZUMI_BOT_NAME, { builtIn: true })]
  const draft = (extra: Partial<typeof emptyNewChatDraft>) => ({ ...emptyNewChatDraft, mode: 'group' as const, ...extra })

  it('starts as a single-agent draft with no members', () => {
    expect(emptyNewChatDraft.mode).toBe('single')
    expect(emptyNewChatDraft.members).toEqual([])
  })

  it('newGroupTarget carries the role', () => {
    expect(emptyNewChatDraft.role).toBe('')
    expect(newGroupTarget(draft({ members: ['writer', 'reviewer'], cwd: '/w', role: 'Be brief' }), agents)?.role).toBe('Be brief')
  })

  it('newGroupTarget needs two members, no Zumi Bot and existing agents; a folder is optional', () => {
    expect(newGroupTarget(draft({ members: ['writer', 'reviewer'], cwd: '/w' }), agents)).toEqual({
      members: ['writer', 'reviewer'],
      cwd: '/w',
      role: ''
    })
    expect(newGroupTarget(draft({ members: ['writer'], cwd: '/w' }), agents)).toBeNull()
    expect(newGroupTarget(draft({ members: ['writer', 'writer'], cwd: '/w' }), agents)).toBeNull()
    expect(newGroupTarget(draft({ members: ['writer', 'reviewer'], cwd: null }), agents)).toEqual({
      members: ['writer', 'reviewer'],
      cwd: null,
      role: ''
    })
    expect(newGroupTarget(draft({ members: ['writer', ZUMI_BOT_NAME], cwd: '/w' }), agents)).toBeNull()
    expect(newGroupTarget(draft({ members: ['writer', 'ghost'], cwd: '/w' }), agents)).toBeNull()
    expect(newGroupTarget({ ...draft({ members: ['writer', 'reviewer'], cwd: '/w' }), mode: 'single' }, agents)).toBeNull()
  })

  it('groupBlockedReason names what is missing', () => {
    expect(groupBlockedReason(draft({}), agents)).toBe('Pick at least 2 agents first')
    expect(groupBlockedReason(draft({ members: ['writer'], cwd: '/w' }), agents)).toBe('Pick at least 2 agents first')
    expect(groupBlockedReason(draft({ members: ['writer', 'reviewer'] }), agents)).toBeNull()
    expect(groupBlockedReason(draft({ members: ['writer', 'reviewer'], cwd: '/w' }), agents)).toBeNull()
  })

  it('renameDraftAgent renames members too', () => {
    const out = renameDraftAgent(draft({ members: ['writer', 'reviewer'] }), [{ from: 'writer', to: 'author' }])
    expect(out.members).toEqual(['author', 'reviewer'])
  })
})

describe('council drafts', () => {
  const claude = (name: string) => agent(name)
  const codex = (name: string) => agent(name, { provider: 'codex' } as Partial<AgentSummary>)
  const agents = [claude('a'), claude('b'), claude('c'), claude('d'), claude('e'), codex('x')]
  const draft = (extra: Partial<typeof emptyNewChatDraft>) => ({ ...emptyNewChatDraft, mode: 'group' as const, cwd: '/w', ...extra })

  it('starts with the council switch off', () => {
    expect(emptyNewChatDraft.council).toBe(false)
  })

  it('a council draft starts a council room', () => {
    expect(newGroupTarget(draft({ members: ['a', 'b'], council: true }), agents)).toEqual({
      members: ['a', 'b'],
      cwd: '/w',
      role: '',
      mode: 'council'
    })
  })

  it('a plain draft has no mode key at all', () => {
    expect('mode' in (newGroupTarget(draft({ members: ['a', 'b'] }), agents) ?? {})).toBe(false)
  })

  it('refuses a council of more than four members, and says why', () => {
    const d = draft({ members: ['a', 'b', 'c', 'd', 'e'], council: true })
    expect(newGroupTarget(d, agents)).toBeNull()
    expect(groupBlockedReason(d, agents)).toBe('A council room needs 2 to 4 members.')
    // The same members form a plain room.
    expect(newGroupTarget({ ...d, council: false }, agents)).not.toBeNull()
  })

  it('keeps the old reason below two members', () => {
    expect(groupBlockedReason(draft({ members: ['a'], council: true }), agents)).toBe('Pick at least 2 agents first')
  })

  it('a council of two good members is not blocked, and a mixed-engine one passes too', () => {
    expect(groupBlockedReason(draft({ members: ['a', 'x'], council: true }), agents)).toBeNull()
  })
})

describe('councilNoteFor', () => {
  const agents = [agent('a'), agent('b'), agent('c'), agent('d'), agent('e'), agent('x', { provider: 'codex' } as Partial<AgentSummary>)]

  it('says nothing with the switch off or nobody picked', () => {
    expect(councilNoteFor(false, ['a', 'b', 'c', 'd', 'e'], agents)).toBeNull()
    expect(councilNoteFor(true, [], agents)).toBeNull()
  })
  it('is an error for a refusal', () => {
    expect(councilNoteFor(true, ['a', 'b', 'c', 'd', 'e'], agents)).toEqual({ kind: 'error', text: 'A council room needs 2 to 4 members.' })
    expect(councilNoteFor(true, ['x'], [agent('x', { provider: 'ag-ui' } as Partial<AgentSummary>)])?.kind).toBe('error')
  })
  it('leaves the count to Send below two members: one pick is not an error', () => {
    expect(councilNoteFor(true, ['a'], agents)).toBeNull()
  })
  it('is a soft warning when every member shares one engine', () => {
    expect(councilNoteFor(true, ['a', 'b'], agents)).toEqual({
      kind: 'warning',
      text: 'All members run on Claude — a council works best across engines.'
    })
  })
  it('is silent across engines', () => {
    expect(councilNoteFor(true, ['a', 'x'], agents)).toBeNull()
  })
})

describe('agent default folder', () => {
  const agents = [
    agent('coder', { defaultFolder: '/home/u/work' }),
    agent('writer', { defaultFolder: '/home/u/docs' }),
    agent('plain'),
    agent('broken', { defaultFolder: '/x', error: 'bad' }),
    agent(ZUMI_BOT_NAME, { builtIn: true, defaultFolder: '/x' })
  ]
  const draft = (agentName: string | null, cwd: string | null) => ({ ...emptyNewChatDraft, agentName, cwd })

  it('agentDefaultCwd: the loadable agent\'s default; none for a plain, broken, built-in or unknown agent', () => {
    expect(agentDefaultCwd(agents, 'coder')).toBe('/home/u/work')
    expect(agentDefaultCwd(agents, 'plain')).toBeNull()
    expect(agentDefaultCwd(agents, 'broken')).toBeNull()
    expect(agentDefaultCwd(agents, ZUMI_BOT_NAME)).toBeNull()
    expect(agentDefaultCwd(agents, 'gone')).toBeNull()
    expect(agentDefaultCwd(agents, null)).toBeNull()
  })

  it('pickDraftAgent fills an empty folder with the agent\'s default', () => {
    expect(pickDraftAgent(draft(null, null), 'coder', agents).cwd).toBe('/home/u/work')
    expect(pickDraftAgent(draft(null, null), 'plain', agents).cwd).toBeNull()
  })

  it('pickDraftAgent swaps the last agent\'s default for the new one\'s, or clears it', () => {
    expect(pickDraftAgent(draft('coder', '/home/u/work'), 'writer', agents)).toMatchObject({ agentName: 'writer', cwd: '/home/u/docs' })
    expect(pickDraftAgent(draft('coder', '/home/u/work'), 'plain', agents)).toMatchObject({ agentName: 'plain', cwd: null })
  })

  it('pickDraftAgent keeps a folder picked by hand', () => {
    expect(pickDraftAgent(draft('coder', '/srv/mine'), 'writer', agents).cwd).toBe('/srv/mine')
    expect(pickDraftAgent(draft(null, '/srv/mine'), 'writer', agents).cwd).toBe('/srv/mine')
  })

  it('pickDraftAgent leaves the draft alone for the same agent, so a cleared folder stays cleared', () => {
    const d = draft('coder', null)
    expect(pickDraftAgent(d, 'coder', agents)).toBe(d)
  })

  it('newChatTarget starts in the prefilled folder, and in a scratch one once it is cleared', () => {
    expect(newChatTarget(pickDraftAgent(draft(null, null), 'coder', agents), agents)).toEqual({
      agentName: 'coder',
      folder: { cwd: '/home/u/work' }
    })
    expect(newChatTarget(draft('coder', null), agents)).toEqual({ agentName: 'coder', folder: 'none' })
  })
})
