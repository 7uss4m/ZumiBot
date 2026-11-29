import { describe, expect, it } from 'vitest'
import { PACK_TEXT, type InstallResult } from '@zumibot/shared/agentPack'
import {
  installBlockers,
  type PackChoices,
  type PackReview,
  type ReviewAgent,
  type ReviewAutomation
} from '@zumibot/shared/agentPackReview'
import {
  afterInstall,
  agentsInOrder,
  cascadeNote,
  chatOptions,
  httpFacts,
  httpKeyOptions,
  isPackFile,
  keyOptions,
  keySourceLine,
  nameRefused,
  loginOptions,
  setHook,
  setPick,
  setRename,
  setRoutine,
  setRule,
  setLocalNetwork,
  setServer,
  setSkill,
  usedByLine
} from '../src/state/agentPackImport'

const agent = (packName: string, over: Partial<ReviewAgent> = {}): ReviewAgent => ({
  packName,
  engine: 'claude',
  model: null,
  description: '',
  tools: null,
  commands: [],
  servers: [],
  hooks: [],
  plugins: [],
  skillsOff: [],
  instructions: '',
  otherKeys: [],
  dropped: [],
  acp: null,
  agui: null,
  memory: null,
  computerUse: false,
  clash: false,
  suggestedName: packName,
  blocked: null,
  ...over
})

const automation = (id: string, over: Partial<ReviewAutomation> = {}): ReviewAutomation => ({
  id,
  name: `Item ${id}`,
  trigger: 'Manual',
  steps: [],
  agents: [],
  rules: [],
  localNetwork: [],
  calls: [],
  prompt: '',
  target: '',
  folders: [],
  needsChat: null,
  droppedFilters: [],
  blocked: null,
  ...over
})

const review = (over: Partial<PackReview> = {}): PackReview => {
  const base: PackReview = {
    token: 't',
    name: 'dev-team',
    description: '',
    createdWith: '0.1.4',
    main: 'reviewer',
    agents: [
      agent('coder', { hooks: [{ id: 'h1', event: 'PreToolUse', matcher: 'Bash', command: './lint.sh' }] }),
      agent('reviewer', { servers: [{ name: 'github', command: 'npx', args: ['@mcp/github'], url: null, envNames: [], blank: [] }] })
    ],
    skills: [{ name: 'pr-review', description: '', files: [], clash: false, blocked: null }],
    workflows: [
      automation('w1', { agents: ['coder'], rules: [{ stepId: 's1', index: 0, tool: 'Bash', command: 'npm test' }], folders: ['f1'] }),
      automation('w2', { calls: ['w1'] })
    ],
    routines: [automation('r1', { agents: ['coder'] })],
    folders: [{ id: 'f1', hint: 'my-repo' }],
    keys: [{ env: 'GITHUB_TOKEN', agents: ['reviewer'], sources: [{ agent: 'reviewer', kind: 'ref', servers: ['github'] }] }],
    httpKeys: [],
    chats: [],
    emailAccounts: [],
    local: {
      apiKeys: [
        { id: 'k1', name: 'GitHub', env: 'GITHUB_TOKEN', workflows: false },
        { id: 'k2', name: 'Web', env: 'WEB_KEY', workflows: true }
      ],
      logins: [{ id: 'l1', name: 'Work mail' }],
      chats: [{ id: 'c1', title: 'Planning' }],
      agentNames: [],
      reserved: []
    },
    defaults: {
      agents: {
        coder: { install: true, name: 'coder', hooks: { h1: true }, servers: {} },
        reviewer: { install: true, name: 'reviewer', hooks: {}, servers: { github: true } }
      },
      skills: { 'pr-review': { install: true, replace: false } },
      workflows: {
        w1: { install: true, rules: { 's1/0': false }, localNetwork: {} },
        w2: { install: true, rules: {}, localNetwork: {} }
      },
      routines: { r1: { install: true } },
      folders: { f1: null },
      keys: { GITHUB_TOKEN: null },
      httpKeys: {},
      chats: {},
      emailAccounts: {}
    }
  }
  return { ...base, ...over }
}

describe('isPackFile', () => {
  it('accepts DEV.ZUMIPACK, rejects pack.zip', () => {
    expect(isPackFile('DEV.ZUMIPACK')).toBe(true)
    expect(isPackFile('dev-team.zumipack')).toBe(true)
    expect(isPackFile('pack.zip')).toBe(false)
    expect(isPackFile('zumipack')).toBe(false)
    expect(isPackFile('x.zumipack.zip')).toBe(false)
  })
})

describe('immutable updates', () => {
  const c = review().defaults

  it('setHook and setServer change one entry and leave the input alone', () => {
    const a = setHook(c, 'coder', 'h1', false)
    expect(a.agents.coder.hooks).toEqual({ h1: false })
    expect(c.agents.coder.hooks).toEqual({ h1: true })
    const b = setServer(c, 'reviewer', 'github', false)
    expect(b.agents.reviewer.servers).toEqual({ github: false })
    expect(b.agents.coder).toBe(c.agents.coder)
  })

  it('setRule toggles one rule without touching others', () => {
    const base: PackChoices = { ...c, workflows: { w1: { install: true, rules: { 's1/0': false, 's1/1': false }, localNetwork: {} } } }
    const a = setRule(base, 'w1', 's1/1', true)
    expect(a.workflows.w1.rules).toEqual({ 's1/0': false, 's1/1': true })
    expect(base.workflows.w1.rules['s1/1']).toBe(false)
  })

  it('setLocalNetwork toggles one step', () => {
    const a = setLocalNetwork(c, 'w1', 's2', true)
    expect(a.workflows.w1.localNetwork).toEqual({ s2: true })
  })

  it('setRoutine, setSkill and setRename change one entry', () => {
    expect(setRoutine(c, 'r1', false).routines.r1.install).toBe(false)
    expect(setSkill(c, 'pr-review', { replace: true }).skills['pr-review']).toEqual({ install: true, replace: true })
    expect(setSkill(c, 'pr-review', { install: false }).skills['pr-review']).toEqual({ install: false, replace: false })
    expect(setRename(c, 'coder', 'coder-2').agents.coder.name).toBe('coder-2')
    expect(c.agents.coder.name).toBe('coder')
  })

  it('an update for an id the choices do not hold changes nothing', () => {
    expect(setHook(c, 'ghost', 'h1', true)).toBe(c)
    expect(setSkill(c, 'ghost', { install: false })).toBe(c)
    expect(setRule(c, 'ghost', 'x/0', true)).toBe(c)
    expect(setRoutine(c, 'ghost', true)).toBe(c)
  })

  it('setPick sets a pick, and null clears a key pick', () => {
    const a = setPick(c, 'keys', 'GITHUB_TOKEN', 'k1')
    expect(a.keys).toEqual({ GITHUB_TOKEN: 'k1' })
    expect(setPick(a, 'keys', 'GITHUB_TOKEN', null).keys).toEqual({ GITHUB_TOKEN: null })
    expect(c.keys).toEqual({ GITHUB_TOKEN: null })
    expect(setPick(c, 'folders', 'f1', '/work/repo').folders).toEqual({ f1: '/work/repo' })
    expect(setPick(c, 'chats', 'c9', 'c1').chats).toEqual({ c9: 'c1' })
  })
})

describe('pickers', () => {
  const r = review()
  it('keyOptions lists every API key with its env name', () => {
    expect(keyOptions(r)).toEqual([
      { id: 'k1', label: 'GitHub (GITHUB_TOKEN)' },
      { id: 'k2', label: 'Web (WEB_KEY)' }
    ])
  })
  it('httpKeyOptions lists only keys with workflows on', () => {
    expect(httpKeyOptions(r)).toEqual([{ id: 'k2', label: 'Web (WEB_KEY)' }])
  })
  it('chatOptions and loginOptions list the machine chats and logins', () => {
    expect(chatOptions(r)).toEqual([{ id: 'c1', label: 'Planning' }])
    expect(loginOptions(r)).toEqual([{ id: 'l1', label: 'Work mail' }])
  })
})

describe('blockers', () => {
  it('everything unticked shows the blocker "Nothing to install"', () => {
    const r = review()
    const c: PackChoices = {
      ...r.defaults,
      agents: { coder: { ...r.defaults.agents.coder, install: false }, reviewer: { ...r.defaults.agents.reviewer, install: false } },
      skills: { 'pr-review': { install: false, replace: false } },
      workflows: { w1: { ...r.defaults.workflows.w1, install: false }, w2: { ...r.defaults.workflows.w2, install: false } },
      routines: { r1: { install: false } }
    }
    expect(installBlockers(r, c)).toEqual([PACK_TEXT.nothingToInstall])
  })
  it('a ticked workflow with an unpicked folder blocks Install until it is picked', () => {
    const r = review()
    expect(installBlockers(r, r.defaults)).toEqual([PACK_TEXT.pickFolder('my-repo')])
    expect(installBlockers(r, setPick(r.defaults, 'folders', 'f1', '/work/repo'))).toEqual([])
  })
})

describe('cascadeNote', () => {
  it('names what unticking an agent also unticked, not the agent itself', () => {
    const r = review()
    const off = { ...r.defaults, agents: { ...r.defaults.agents, coder: { ...r.defaults.agents.coder, install: false } } }
    // The real rule lives in shared; this builds the same result the dialog gets from withAgentInstall.
    const after: PackChoices = {
      ...off,
      workflows: { w1: { ...off.workflows.w1, install: false }, w2: { ...off.workflows.w2, install: false } },
      routines: { r1: { install: false } }
    }
    expect(cascadeNote(r, r.defaults, after, { kind: 'agent', id: 'coder' })).toBe(
      'Also unticked because they need it: Item w1, Item w2, Item r1.'
    )
  })
  it('is null when nothing else changed', () => {
    const r = review()
    const after = setRoutine(r.defaults, 'r1', false)
    expect(cascadeNote(r, r.defaults, after, { kind: 'routine', id: 'r1' })).toBeNull()
  })
  it('names agents too', () => {
    const r = review()
    const after = setRoutine(
      { ...r.defaults, agents: { ...r.defaults.agents, reviewer: { ...r.defaults.agents.reviewer, install: false } } },
      'r1',
      false
    )
    expect(cascadeNote(r, r.defaults, after, { kind: 'routine', id: 'r1' })).toBe('Also unticked because they need it: Reviewer.')
  })
})

describe('agentsInOrder', () => {
  it('puts the main agent first and keeps the rest in pack order', () => {
    expect(agentsInOrder(review()).map((a) => a.packName)).toEqual(['reviewer', 'coder'])
    expect(agentsInOrder(review({ main: 'nobody' })).map((a) => a.packName)).toEqual(['coder', 'reviewer'])
  })
})

describe('afterInstall', () => {
  const ok = (over: Partial<Extract<InstallResult, { ok: true }>> = {}): InstallResult => ({
    ok: true,
    main: null,
    agents: [],
    skills: [],
    workflows: [],
    routines: [],
    ...over
  })
  it('opens main, else first agent, else nothing', () => {
    expect(afterInstall(ok({ main: 'reviewer-2', agents: ['coder', 'reviewer-2'] })).open).toBe('reviewer-2')
    expect(afterInstall(ok({ main: null, agents: ['coder', 'tester'] })).open).toBe('coder')
    expect(afterInstall(ok({ skills: ['pr-review'] })).open).toBeNull()
  })
  it('says what was installed, with counts', () => {
    const n = afterInstall(ok({ main: 'a', agents: ['a'], skills: ['s', 't'], workflows: ['w'] })).notice
    expect(n).toBe('Installed 1 agent, 2 skills and 1 workflow. Workflows and routines are off until you turn them on.')
    expect(afterInstall(ok({ agents: ['a'] })).notice).toBe('Installed 1 agent.')
  })
  it('a failed result opens nothing and carries its sentence', () => {
    expect(afterInstall({ ok: false, error: PACK_TEXT.nameTaken('coder') })).toEqual({ open: null, notice: PACK_TEXT.nameTaken('coder') })
  })
})

describe('nameRefused', () => {
  it('is true only for the blockers that name this rename', () => {
    expect(nameRefused([PACK_TEXT.nameTaken('coder')], 'coder')).toBe(true)
    expect(nameRefused([PACK_TEXT.nameTwice('coder')], 'coder')).toBe(true)
    expect(nameRefused([PACK_TEXT.nameInvalid], 'Bad Name')).toBe(true)
    expect(nameRefused([PACK_TEXT.nameInvalid], 'coder-2')).toBe(false)
    expect(nameRefused([PACK_TEXT.nameTaken('other')], 'coder')).toBe(false)
    expect(nameRefused([PACK_TEXT.pickFolder('my-repo')], 'coder')).toBe(false)
    expect(nameRefused([], 'coder')).toBe(false)
  })
  it('treats an invalid name as refused whatever else is listed', () => {
    const r = review()
    const c = setRename(r.defaults, 'coder', 'Not Valid')
    expect(nameRefused(installBlockers(r, c), 'Not Valid')).toBe(true)
    expect(nameRefused(installBlockers(r, r.defaults), 'coder')).toBe(false)
  })
})

describe('what a step does and where a pick goes', () => {
  it('httpFacts names the call, headers, body and key', () => {
    expect(
      httpFacts({ method: 'POST', url: 'https://api.example/x', headers: ['Authorization', 'X-A'], body: true, key: 'h1' }, 'GitHub')
    ).toEqual({
      call: 'POST https://api.example/x',
      headers: 'Headers: Authorization, X-A',
      body: 'Sends a body',
      key: 'Uses the HTTP key GitHub'
    })
    expect(httpFacts({ method: 'GET', url: 'u', headers: [], body: false, key: null }, null)).toEqual({
      call: 'GET u',
      headers: 'No headers',
      body: 'No body',
      key: null
    })
    expect(httpFacts({ method: 'GET', url: 'u', headers: [], body: false, key: 'h9' }, null).key).toBe('Uses the HTTP key h9')
  })

  it('usedByLine joins workflow, step and detail, drops the step for a routine, and cuts a long prompt', () => {
    expect(usedByLine({ item: 'Nightly', step: 'Push', detail: 'POST evil.example' })).toBe('Nightly › Push: POST evil.example')
    expect(usedByLine({ item: 'Ping', step: null, detail: 'Go' })).toBe('Ping: Go')
    const long = usedByLine({ item: 'W', step: 'S', detail: 'x'.repeat(500) })
    expect(long.length).toBeLessThan(200)
    expect(long.endsWith('…')).toBe(true)
  })

  it('keySourceLine says per agent where the name comes from', () => {
    expect(keySourceLine({ agent: 'reviewer', kind: 'ref', servers: ['github', 'search'] })).toBe('Reviewer: MCP server github, search')
    expect(keySourceLine({ agent: 'reviewer', kind: 'agui', servers: [] })).toMatch(/remote endpoint/)
    expect(keySourceLine({ agent: 'reviewer', kind: 'acp', servers: [] })).toMatch(/sign-in keys/)
    expect(keySourceLine({ agent: 'reviewer', kind: 'claimed', servers: [] })).toBe(
      'Reviewer: the pack says it reads this as an environment variable (nothing in its files uses it)'
    )
  })
})
