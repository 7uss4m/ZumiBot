import { describe, expect, it } from 'vitest'
import { assemblePack, type Pack } from '@zumibot/shared/agentPack'
import { parsePackChoices } from '@zumibot/shared/agentPackChoices'
import { reviewOf, type PackLocal } from '@zumibot/shared/agentPackReview'

const enc = new TextEncoder()
const noLocal: PackLocal = { agentNames: [], reserved: [], skillNames: [], apiKeys: [], logins: [], chats: [] }

const agent =
  '---\nname: coder\ndescription: d\nmcpServers:\n  - github:\n      command: npx\n      env:\n        T: ${vault:T}\nhooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: ./x.sh\n---\nB\n'
const flow = {
  packId: 'w1',
  name: 'F',
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  steps: [
    { x: 0, y: 0, id: 't', handle: 't', name: 'S', kind: 'trigger' },
    {
      x: 0,
      y: 0,
      id: 'r',
      handle: 'r',
      name: 'R',
      kind: 'room',
      room: '',
      prompt: 'p',
      members: ['coder'],
      rules: [{ tool: 'Bash', command: 'ls' }]
    }
  ],
  edges: []
}

const packOf = (): Pack => {
  const manifest = {
    format: 'zumibot-pack',
    version: 1,
    name: 'p',
    description: '',
    createdWith: '1',
    createdAt: 'x',
    main: 'coder',
    agents: [{ name: 'coder', file: 'agents/coder.md' }],
    skills: [{ name: 's1', dir: 'skills/s1', files: ['SKILL.md'], exec: [] }],
    workflows: [{ id: 'w1', file: 'workflows/w1.json' }],
    routines: [],
    folders: [{ id: 'f1', hint: 'x' }],
    keys: [{ env: '__proto__', agents: ['coder'] }],
    httpKeys: [],
    chats: [],
    emailAccounts: []
  }
  const r = assemblePack(
    new Map([
      ['manifest.json', enc.encode(JSON.stringify(manifest))],
      ['agents/coder.md', enc.encode(agent)],
      ['skills/s1/SKILL.md', enc.encode('---\nname: s1\n---\n')],
      ['workflows/w1.json', enc.encode(JSON.stringify(flow))]
    ])
  )
  if ('error' in r) throw new Error(r.error)
  return r
}

const review = () => reviewOf(packOf(), noLocal, 't')

describe('parsePackChoices', () => {
  it('rebuilds the review’s own defaults unchanged', () => {
    const r = review()
    expect(parsePackChoices(structuredClone(r.defaults), r)).toEqual(r.defaults)
    // Hook, server and rule ids are the ones the review lists.
    expect(Object.keys(r.defaults.agents['coder']!.hooks)).toEqual(['Stop/0/0'])
    expect(Object.keys(r.defaults.workflows['w1']!.rules)).toEqual(['r/0'])
  })

  it('drops extra values inside an entry only by refusing: unknown keys anywhere are a bad shape', () => {
    const r = review()
    const d = structuredClone(r.defaults) as unknown as Record<string, unknown>
    expect(parsePackChoices({ ...d, extra: 1 }, r)).toBeNull()
    const a = structuredClone(r.defaults)
    expect(parsePackChoices({ ...a, agents: { coder: { ...a.agents['coder'], extra: 1 } } }, r)).toBeNull()
  })

  it('refuses anything that is not an object of the nine records', () => {
    const r = review()
    for (const v of [null, undefined, 'x', 1, [], {}]) expect(parsePackChoices(v, r)).toBeNull()
    const d = structuredClone(r.defaults) as unknown as Record<string, unknown>
    for (const k of Object.keys(d))
      for (const bad of [null, 'x', [], 1]) expect(parsePackChoices({ ...d, [k]: bad }, r), `${k}=${bad}`).toBeNull()
  })

  it('refuses an id the pack does not have, in every record', () => {
    const r = review()
    const d = structuredClone(r.defaults)
    const tries: Record<string, unknown> = {
      agents: { ...d.agents, ghost: d.agents['coder'] },
      skills: { ...d.skills, ghost: { install: true, replace: false } },
      workflows: { ...d.workflows, ghost: d.workflows['w1'] },
      routines: { ghost: { install: true } },
      folders: { ...d.folders, ghost: null },
      keys: { ...d.keys, ghost: null },
      httpKeys: { ghost: null },
      chats: { ghost: null },
      emailAccounts: { ghost: null }
    }
    for (const [k, v] of Object.entries(tries)) expect(parsePackChoices({ ...d, [k]: v }, r), k).toBeNull()
    const hook = { ...d.agents['coder']!, hooks: { 'Stop/0/1': true } }
    expect(parsePackChoices({ ...d, agents: { coder: hook } }, r)).toBeNull()
    const server = { ...d.agents['coder']!, servers: { other: true } }
    expect(parsePackChoices({ ...d, agents: { coder: server } }, r)).toBeNull()
    const rule = { ...d.workflows['w1']!, rules: { 'r/1': false } }
    expect(parsePackChoices({ ...d, workflows: { w1: rule } }, r)).toBeNull()
    const net = { ...d.workflows['w1']!, localNetwork: { nope: false } }
    expect(parsePackChoices({ ...d, workflows: { w1: net } }, r)).toBeNull()
  })

  it('refuses values that are not booleans, strings or null, and strings over their cap', () => {
    const r = review()
    const d = structuredClone(r.defaults)
    const ag = d.agents['coder']!
    const bad: unknown[] = [
      { ...d, agents: { coder: { ...ag, install: 'yes' } } },
      { ...d, agents: { coder: { ...ag, name: 5 } } },
      { ...d, agents: { coder: { ...ag, name: 'x'.repeat(201) } } },
      { ...d, agents: { coder: { ...ag, hooks: { 'Stop/0/0': 1 } } } },
      { ...d, agents: { coder: { ...ag, servers: { github: {} } } } },
      { ...d, skills: { s1: { install: true, replace: 'no' } } },
      { ...d, workflows: { w1: { ...d.workflows['w1'], rules: { 'r/0': null } } } },
      { ...d, folders: { f1: 7 } },
      { ...d, folders: { f1: 'x'.repeat(4097) } },
      { ...d, keys: JSON.parse('{"__proto__": {"a": 1}}') }
    ]
    for (const b of bad) expect(parsePackChoices(b, r), JSON.stringify(b)).toBeNull()
    expect(parsePackChoices({ ...d, folders: { f1: 'x'.repeat(4096) } }, r)).not.toBeNull()
  })

  it('reads an id like __proto__ as data: a key name the manifest holds, as an own key only', () => {
    const r = review()
    const raw = JSON.parse(JSON.stringify(r.defaults).replace('"keys":{"__proto__":null}', '"keys":{"__proto__":"item-1"}'))
    expect(Object.keys(raw.keys)).toEqual(['__proto__'])
    const out = parsePackChoices(raw, r)!
    expect(Object.keys(out.keys)).toEqual(['__proto__'])
    expect(Object.getPrototypeOf(out.keys)).toBe(Object.prototype)
    expect(Object.getOwnPropertyDescriptor(out.keys, '__proto__')?.value).toBe('item-1')
  })

  it('an entry the client left out is simply not ticked', () => {
    const r = review()
    const d = structuredClone(r.defaults)
    const out = parsePackChoices({ ...d, agents: {}, skills: {}, workflows: {}, routines: {} }, r)!
    expect(out.agents).toEqual({})
    expect(out.folders).toEqual({ f1: null })
  })
})
