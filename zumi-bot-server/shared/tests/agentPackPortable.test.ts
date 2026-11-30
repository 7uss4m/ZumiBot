import { describe, expect, it } from 'vitest'
import {
  PortableBuilder,
  agentsNamedByRoutine,
  agentsNamedByWorkflow,
  childWorkflowsOf,
  fromPortableRoutine,
  fromPortableWorkflow,
  parsePortableRoutine,
  parsePortableWorkflow,
  renameMentions,
  type PortableFill,
  type PortableLookup,
  type PortableWorkflow
} from '@zumibot/shared/agentPackPortable'
import { PACK_TEXT } from '@zumibot/shared/agentPack'
import type { Routine } from '@zumibot/shared/routines'
import type { Step, Workflow, WorkflowTrigger } from '@zumibot/shared/workflows'

const lookup: PortableLookup = {
  rooms: { room1: { members: ['coder', 'tester'], role: 'Review together', cwd: '/home/alice/src/team-repo' }, gone: null },
  chatTitle: { chat1: 'Team standup room', chat2: 'Other' },
  keyEnv: { key1: 'GITHUB_TOKEN' },
  loginName: { login1: 'work inbox' },
  workflowPackId: { child1: 'wf2' }
}

const base = { x: 0, y: 0, name: 'S', handle: 's' }
const agentStep = (over: Partial<Extract<Step, { kind: 'agent' }>> = {}): Step => ({
  ...base,
  id: 's1',
  kind: 'agent',
  agent: 'coder',
  prompt: 'Do it',
  cwd: '/home/alice/src/my-repo',
  ...over
})
const wf = (steps: Step[] = [agentStep()], over: Partial<Workflow> = {}): Workflow => ({
  id: 'real-id-1',
  name: 'Review',
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  steps: [{ ...base, id: 't', handle: 't', kind: 'trigger' }, ...steps],
  edges: [],
  nextRunAt: 123,
  createdAt: 1,
  updatedAt: 2,
  ...over
})
const withTrigger = (trigger: WorkflowTrigger) => wf([], { trigger })
const build = (w: Workflow, packId = 'wf1', home = '/home/alice') => {
  const b = new PortableBuilder(home, lookup)
  return { b, p: b.workflow(w, packId) as PortableWorkflow }
}
const stepOf = (w: { steps: Step[] }, id: string) => w.steps.find((s) => s.id === id)!

const fill = (over: Partial<PortableFill> = {}): PortableFill => ({
  folders: {},
  httpKeys: {},
  chats: {},
  emailAccounts: {},
  workflowIds: {},
  renames: {},
  keepRule: () => true,
  keepLocalNetwork: () => true,
  ...over
})

describe('PortableBuilder.workflow', () => {
  it('replaces folders with placeholders and keeps only the last segment', () => {
    const { b, p } = build(wf([agentStep({ cwd: '/home/alice/src/my-repo' })]))
    expect(JSON.stringify(p)).not.toContain('/home/alice')
    expect(stepOf(p, 's1')).toMatchObject({ cwd: '{{pack:folder:f1}}' })
    expect(b.refs().folders).toEqual([{ id: 'f1', hint: 'my-repo' }])
  })
  it('gives one id per distinct path, in first-seen order', () => {
    const b = new PortableBuilder('/home/alice', lookup)
    const p = b.workflow(
      wf([agentStep({ cwd: '/srv/a' }), agentStep({ id: 's2', cwd: '/srv/b' }), agentStep({ id: 's3', cwd: '/srv/a' })]),
      'wf1'
    ) as PortableWorkflow
    expect(['s1', 's2', 's3'].map((i) => (stepOf(p, i) as { cwd: string }).cwd)).toEqual([
      '{{pack:folder:f1}}',
      '{{pack:folder:f2}}',
      '{{pack:folder:f1}}'
    ])
    expect(b.refs().folders).toEqual([
      { id: 'f1', hint: 'a' },
      { id: 'f2', hint: 'b' }
    ])
  })
  it('gives the home folder, and anything above it, the hint "home"', () => {
    const b = new PortableBuilder('/home/alice', lookup)
    b.workflow(
      wf([agentStep({ cwd: '/home/alice' }), agentStep({ id: 's2', cwd: '/home/alice/' }), agentStep({ id: 's3', cwd: '/home' })]),
      'wf1'
    )
    expect(b.refs().folders.map((f) => f.hint)).toEqual(['home', 'home'])
    expect(JSON.stringify(b.refs())).not.toContain('alice')
  })
  it('keeps an empty folder empty', () => {
    const { b, p } = build(wf([agentStep({ cwd: '' })]))
    expect((stepOf(p, 's1') as { cwd: string }).cwd).toBe('')
    expect(b.refs().folders).toEqual([])
  })
  it('converts a template room step to members form, dropping the section', () => {
    const room: Step = {
      ...base,
      id: 'r1',
      kind: 'room',
      room: 'room1',
      prompt: 'Go',
      keep: true,
      section: 'sec1',
      rules: [{ tool: 'Read' }]
    }
    const { b, p } = build(wf([room]))
    expect(stepOf(p, 'r1')).toEqual({
      ...base,
      id: 'r1',
      kind: 'room',
      room: '',
      prompt: 'Go',
      keep: true,
      rules: [{ tool: 'Read' }],
      members: ['coder', 'tester'],
      role: 'Review together',
      cwd: '{{pack:folder:f1}}'
    })
    expect(b.refs().folders).toEqual([{ id: 'f1', hint: 'team-repo' }])
  })
  it('drops the section of a members-form room too', () => {
    const room: Step = {
      ...base,
      id: 'r1',
      kind: 'room',
      room: '',
      prompt: 'Go',
      keep: true,
      section: 'sec1',
      members: ['a', 'b'],
      role: '',
      cwd: ''
    }
    expect(stepOf(build(wf([room])).p, 'r1')).not.toHaveProperty('section')
  })
  it('errors when the template room is gone', () => {
    for (const roomId of ['gone', 'missing']) {
      const room: Step = { ...base, id: 'r1', kind: 'room', room: roomId, prompt: 'Go' }
      expect(new PortableBuilder('/home/alice', lookup).workflow(wf([room]), 'wf1')).toEqual({ error: PACK_TEXT.roomGone })
    }
  })
  it('errors when a sub-workflow is not in the pack', () => {
    const sub: Step = { ...base, id: 'w1', kind: 'workflow', workflow: 'nope', input: '' }
    expect(new PortableBuilder('/h', lookup).workflow(wf([sub]), 'wf1')).toEqual({ error: PACK_TEXT.workflowGone })
  })
  it('maps a sub-workflow to the child pack id', () => {
    const sub: Step = { ...base, id: 'w1', kind: 'workflow', workflow: 'child1', input: 'x' }
    expect(stepOf(build(wf([sub])).p, 'w1')).toMatchObject({ workflow: 'wf2' })
  })
  it('maps HTTP key, chat and email account ids to placeholders with labels', () => {
    const http: Step = {
      ...base,
      id: 'h1',
      kind: 'http',
      method: 'GET',
      url: 'https://x.test',
      headers: [],
      bodyType: 'json',
      key: 'key1'
    }
    const chat: Step = { ...base, id: 'c1', kind: 'chat', chat: 'chat1', prompt: 'hi' }
    const w = wf([http, chat], { trigger: { kind: 'email', account: 'login1', host: 'imap.x', port: 993, folder: 'INBOX', filters: [] } })
    const { b, p } = build(w)
    expect(stepOf(p, 'h1')).toMatchObject({ key: '{{pack:httpKey:k1}}' })
    expect(stepOf(p, 'c1')).toMatchObject({ chat: '{{pack:chat:c1}}' })
    expect(p.trigger).toMatchObject({ kind: 'email', account: '{{pack:email:e1}}' })
    const refs = b.refs()
    expect(refs.httpKeys).toEqual([{ id: 'k1', label: 'GITHUB_TOKEN' }])
    expect(refs.chats).toEqual([{ id: 'c1', label: 'Team standup room' }])
    expect(refs.emailAccounts).toEqual([{ id: 'e1', label: 'work inbox' }])
    expect(JSON.stringify(p)).not.toMatch(/key1|chat1|login1/)
  })
  it('sends a Browser step with its vault picks cleared, and names its agent', () => {
    const t = { role: 'textbox', name: 'Email', nth: 0 }
    const browser: Step = {
      ...base,
      id: 'b1',
      kind: 'browser',
      agent: 'coder',
      actions: [
        { op: 'open', url: 'https://shop.example.com/login' },
        { op: 'fill', target: t, item: 'vault-item-1', field: 'username' }
      ]
    }
    const w = wf([browser])
    const { p } = build(w)
    expect(stepOf(p, 'b1')).toMatchObject({ agent: 'coder', actions: [{ op: 'open' }, { op: 'fill', item: null, field: 'username' }] })
    expect(JSON.stringify(p)).not.toContain('vault-item-1')
    expect(agentsNamedByWorkflow(w)).toContain('coder')
    const input = fromPortableWorkflow(p, fill({ renames: { coder: 'coder-2' } }))
    expect(stepOf(input, 'b1')).toMatchObject({ agent: 'coder-2' })
  })
  it('turns a file trigger path into a folder placeholder', () => {
    const { b, p } = build(withTrigger({ kind: 'file', path: '/home/alice/in', pattern: '*.pdf', changes: ['added'], filters: [] }))
    expect(p.trigger).toMatchObject({ kind: 'file', path: '{{pack:folder:f1}}' })
    expect(b.refs().folders).toEqual([{ id: 'f1', hint: 'in' }])
  })
  it('blanks Authorization: Bearer abc, keeps Authorization: Bearer {{key}} and Content-Type', () => {
    const http: Step = {
      ...base,
      id: 'h1',
      kind: 'http',
      method: 'POST',
      url: 'https://x.test',
      bodyType: 'json',
      allowLocalNetwork: true,
      headers: [
        { name: 'Authorization', value: 'Bearer abc' },
        { name: 'X-Api-Key', value: 'Bearer {{key}}' },
        { name: 'Content-Type', value: 'application/json' },
        { name: 'X-Trace', value: 'plain' },
        { name: 'Cookie', value: 'a=b' }
      ]
    }
    const p = build(wf([http])).p
    expect((stepOf(p, 'h1') as Extract<Step, { kind: 'http' }>).headers).toEqual([
      { name: 'Authorization', value: '' },
      { name: 'X-Api-Key', value: 'Bearer {{key}}' },
      { name: 'Content-Type', value: 'application/json' },
      { name: 'X-Trace', value: 'plain' },
      { name: 'Cookie', value: '' }
    ])
    expect(stepOf(p, 'h1')).toMatchObject({ allowLocalNetwork: true })
  })
  it('nulls a webhook sample', () => {
    const t: WorkflowTrigger = { kind: 'webhook', sample: { method: 'POST', query: {}, body: { secret: 1 }, receivedAt: 1 }, filters: [] }
    expect(build(withTrigger(t)).p.trigger).toEqual({ kind: 'webhook', sample: null, filters: [] })
  })
  it('drops chat.id, chat.folder and workflow.id filters into droppedFilters and keeps agent filters', () => {
    const t: WorkflowTrigger = {
      kind: 'reply',
      filters: [
        { field: 'body.chat.id', equals: 'chat1' },
        { field: 'body.agent', equals: 'coder' },
        { field: 'chat.folder', equals: '/home/alice/x' },
        { field: 'body.workflow.id', equals: 'w' },
        { field: 'body.outcome', equals: 'ok' }
      ]
    }
    const { b, p } = build(withTrigger(t))
    expect(p.trigger).toEqual({
      kind: 'reply',
      filters: [
        { field: 'body.agent', equals: 'coder' },
        { field: 'body.outcome', equals: 'ok' }
      ]
    })
    expect(b.refs().droppedFilters).toEqual([
      { workflow: 'wf1', field: 'body.chat.id' },
      { workflow: 'wf1', field: 'chat.folder' },
      { workflow: 'wf1', field: 'body.workflow.id' }
    ])
    expect(JSON.stringify(p)).not.toContain('/home/alice')
  })
  it('drops folder and path filters of a file trigger and lists them', () => {
    const t: WorkflowTrigger = {
      kind: 'file',
      path: '/home/alice/in',
      pattern: '',
      changes: ['added'],
      filters: [
        { field: 'body.folder', equals: '/home/alice/in' },
        { field: 'body.files.0.path', equals: '/home/alice/in/a.pdf' },
        { field: 'body.files', equals: '[]' },
        { field: 'body.count', equals: '1' }
      ]
    }
    const { b, p } = build(withTrigger(t))
    expect(JSON.stringify(p)).not.toContain('/home/alice')
    expect((p.trigger as { filters: unknown[] }).filters).toEqual([{ field: 'body.count', equals: '1' }])
    expect(b.refs().droppedFilters).toEqual([
      { workflow: 'wf1', field: 'body.folder' },
      { workflow: 'wf1', field: 'body.files.0.path' },
      { workflow: 'wf1', field: 'body.files' }
    ])
  })
  it('leaves webhook filters alone', () => {
    const t: WorkflowTrigger = { kind: 'webhook', sample: null, filters: [{ field: 'body.chat.id', equals: 'x' }] }
    const { b, p } = build(withTrigger(t))
    expect((p.trigger as { filters: unknown[] }).filters).toHaveLength(1)
    expect(b.refs().droppedFilters).toEqual([])
  })
  it('drops ids, timestamps and run data', () => {
    const p = build(wf()).p
    expect(p).toMatchObject({ packId: 'wf1', name: 'Review', timeZone: 'UTC' })
    for (const k of ['id', 'enabled', 'nextRunAt', 'createdAt', 'updatedAt']) expect(p).not.toHaveProperty(k)
  })
  it('keeps the optional policies and cap', () => {
    const p = build(wf([agentStep()], { spendCap: 2, limitPolicy: 'skip', missedPolicy: 'skip' })).p
    expect(p).toMatchObject({ spendCap: 2, limitPolicy: 'skip', missedPolicy: 'skip' })
  })
})

describe('PortableBuilder.routine', () => {
  const routine = (target: Routine['target'], over: Partial<Routine> = {}): Routine => ({
    id: 'rid',
    name: 'Daily',
    enabled: true,
    timeZone: 'UTC',
    trigger: { kind: 'webhook', sample: { method: 'POST', query: {}, body: 1, receivedAt: 1 } },
    target,
    prompt: 'Report',
    nextRunAt: 5,
    createdAt: 1,
    updatedAt: 2,
    ...over
  })
  it('placeholders folder and chat, drops section, nulls the sample, fills defaults', () => {
    const b = new PortableBuilder('/home/alice', lookup)
    const g = b.routine(routine({ kind: 'new-group', members: ['a', 'b'], role: 'r', cwd: '/home/alice/proj', section: 'sec' }), 'rt1')
    expect(g).toEqual({
      packId: 'rt1',
      name: 'Daily',
      timeZone: 'UTC',
      trigger: { kind: 'webhook', sample: null },
      target: { kind: 'new-group', members: ['a', 'b'], role: 'r', cwd: '{{pack:folder:f1}}' },
      prompt: 'Report',
      limitPolicy: 'wait',
      missedPolicy: 'run-once',
      sessionPolicy: 'continue',
      command: null
    })
    const c = b.routine(routine({ kind: 'chat', chatId: 'chat2' }), 'rt2')
    expect(c).toMatchObject({ target: { kind: 'chat', chatId: '{{pack:chat:c1}}' } })
    expect(b.refs().chats).toEqual([{ id: 'c1', label: 'Other' }])
  })
  it('keeps a new-chat title', () => {
    const r = new PortableBuilder('/h', lookup).routine(routine({ kind: 'new-chat', agent: 'coder', cwd: '/x', title: 'T' }), 'rt1')
    expect(r).toMatchObject({ target: { kind: 'new-chat', agent: 'coder', cwd: '{{pack:folder:f1}}', title: 'T' } })
  })
})

describe('named references', () => {
  it('agentsNamedByWorkflow covers steps, members, rules, command picks and agent filters', () => {
    const steps: Step[] = [
      agentStep({ agent: 'a1' }),
      { ...base, id: 'f', kind: 'foreach', agent: 'a2', prompt: 'p', cwd: '' },
      {
        ...base,
        id: 'r',
        kind: 'room',
        room: '',
        prompt: '/x',
        members: ['a3', 'a1'],
        role: '',
        cwd: '',
        rules: [{ tool: 'Read', agent: 'a4' }]
      },
      { ...base, id: 'c', kind: 'chat', chat: 'x', prompt: '/go', command: { agent: 'a5', name: 'go' } }
    ]
    const w = wf(steps, {
      trigger: {
        kind: 'reply',
        filters: [
          { field: 'body.agent', equals: 'a6' },
          { field: 'body.outcome', equals: 'ok' }
        ]
      }
    })
    expect(agentsNamedByWorkflow(w).sort()).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'])
  })
  it('ignores an agent-looking filter on a webhook', () => {
    expect(
      agentsNamedByWorkflow(wf([], { trigger: { kind: 'webhook', sample: null, filters: [{ field: 'body.agent', equals: 'zz' }] } }))
    ).toEqual([])
  })
  it('works on a portable workflow too', () => {
    const { p } = build(wf([{ ...base, id: 'r1', kind: 'room', room: 'room1', prompt: 'Go' }]))
    expect(agentsNamedByWorkflow(p).sort()).toEqual(['coder', 'tester'])
  })
  it('agentsNamedByRoutine covers agent, members and command pick', () => {
    const r = (target: Routine['target'], command?: Routine['command']): Routine => ({
      id: 'r',
      name: 'n',
      enabled: false,
      timeZone: 'UTC',
      trigger: { kind: 'manual' },
      target,
      prompt: '/x',
      command,
      nextRunAt: null,
      createdAt: 0,
      updatedAt: 0
    })
    expect(agentsNamedByRoutine(r({ kind: 'new-chat', agent: 'a', cwd: '' }, { agent: 'b', name: 'x' })).sort()).toEqual(['a', 'b'])
    expect(agentsNamedByRoutine(r({ kind: 'new-group', members: ['a', 'c'], role: '', cwd: '' })).sort()).toEqual(['a', 'c'])
    expect(agentsNamedByRoutine(r({ kind: 'chat', chatId: 'x' }))).toEqual([])
  })
  it('childWorkflowsOf lists Sub-workflow targets', () => {
    const steps: Step[] = [
      { ...base, id: 'w1', kind: 'workflow', workflow: 'a', input: '' },
      { ...base, id: 'w2', kind: 'workflow', workflow: '', input: '' },
      { ...base, id: 'w3', kind: 'workflow', workflow: 'b', input: '' },
      agentStep()
    ]
    expect(childWorkflowsOf(wf(steps))).toEqual(['a', 'b'])
  })
})

describe('fromPortableWorkflow', () => {
  const full = () => {
    const http: Step = {
      ...base,
      id: 'h1',
      kind: 'http',
      method: 'GET',
      url: 'https://x.test',
      headers: [],
      bodyType: 'json',
      key: 'key1',
      allowLocalNetwork: true
    }
    const room: Step = {
      ...base,
      id: 'r1',
      kind: 'room',
      room: 'room1',
      prompt: 'Go',
      rules: [{ tool: 'Bash', command: 'ls', agent: 'coder' }, { tool: 'Read' }]
    }
    const chat: Step = { ...base, id: 'c1', kind: 'chat', chat: 'chat1', prompt: 'hi', command: { agent: 'coder', name: 'go' } }
    const sub: Step = { ...base, id: 'w1', kind: 'workflow', workflow: 'child1', input: '' }
    return build(
      wf([agentStep({ agent: 'coder' }), http, room, chat, sub], {
        trigger: { kind: 'reply', filters: [{ field: 'body.agent', equals: 'coder' }] }
      })
    ).p
  }
  it('lands off with no id, fills placeholders, applies renames everywhere, drops unkept rules and allowLocalNetwork', () => {
    const p = full()
    const input = fromPortableWorkflow(
      p,
      fill({
        folders: { f1: '/data/mine', f2: '/data/team' },
        httpKeys: { k1: 'vault-item-9' },
        chats: { c1: 'chat-77' },
        workflowIds: { wf2: 'new-child' },
        renames: { coder: 'coder-2' },
        keepRule: () => false,
        keepLocalNetwork: () => false
      })
    )
    expect(input.enabled).toBe(false)
    expect(input.id).toBeNull()
    expect(input).not.toHaveProperty('packId')
    expect(JSON.stringify(input)).not.toContain('"coder"')
    expect(JSON.stringify(input)).not.toContain('{{pack:')
    expect(stepOf(input, 's1')).toMatchObject({ agent: 'coder-2', cwd: '/data/mine' })
    expect(stepOf(input, 'h1')).toMatchObject({ key: 'vault-item-9' })
    expect(stepOf(input, 'h1')).not.toHaveProperty('allowLocalNetwork')
    expect(stepOf(input, 'r1')).toMatchObject({ members: ['coder-2', 'tester'], cwd: '/data/team' })
    expect(stepOf(input, 'r1')).not.toHaveProperty('rules')
    expect(stepOf(input, 'c1')).toMatchObject({ chat: 'chat-77', command: { agent: 'coder-2', name: 'go' } })
    expect(stepOf(input, 'w1')).toMatchObject({ workflow: 'new-child' })
    expect(input.trigger).toEqual({ kind: 'reply', filters: [{ field: 'body.agent', equals: 'coder-2' }] })
  })
  it('keeps the rules and local network opt-ins the user ticked, with renamed agents', () => {
    const input = fromPortableWorkflow(
      full(),
      fill({ renames: { coder: 'coder-2' }, keepRule: (id, i) => id === 'r1' && i === 0, keepLocalNetwork: (id) => id === 'h1' })
    )
    expect((stepOf(input, 'r1') as Extract<Step, { kind: 'room' }>).rules).toEqual([{ tool: 'Bash', command: 'ls', agent: 'coder-2' }])
    expect(stepOf(input, 'h1')).toMatchObject({ allowLocalNetwork: true })
  })
  it('fills null and missing picks with an empty string', () => {
    const input = fromPortableWorkflow(full(), fill({ folders: { f1: null }, httpKeys: {} }))
    expect(stepOf(input, 's1')).toMatchObject({ cwd: '' })
    expect(stepOf(input, 'h1')).toMatchObject({ key: '' })
    expect(stepOf(input, 'w1')).toMatchObject({ workflow: '' })
  })
  it('blanks a literal value where a placeholder belongs', () => {
    const p = full()
    ;(stepOf(p, 's1') as { cwd: string }).cwd = '/etc'
    expect(stepOf(fromPortableWorkflow(p, fill()), 's1')).toMatchObject({ cwd: '' })
  })
  it('forces a Room step to the members form and drops its section, whatever the pack says', () => {
    const room: Step = {
      ...base,
      id: 'r1',
      kind: 'room',
      room: 'someone-elses-chat',
      prompt: 'Go',
      keep: true,
      section: 'sec9',
      members: ['a', 'b'],
      role: '',
      cwd: ''
    }
    const p = build(wf([room])).p
    // As a hand-edited pack would carry it: the exporter itself never writes either value.
    const hand = {
      ...p,
      steps: p.steps.map((s) => (s.id === 'r1' ? { ...s, room: 'someone-elses-chat', section: 'sec9' } : s))
    } as PortableWorkflow
    const out = stepOf(fromPortableWorkflow(hand, fill()), 'r1')
    expect(out).toMatchObject({ kind: 'room', room: '', members: ['a', 'b'], keep: true })
    expect(out).not.toHaveProperty('section')
    const noMembers = { ...p, steps: [{ ...room, members: undefined }] } as unknown as PortableWorkflow
    expect(stepOf(fromPortableWorkflow(noMembers, fill()), 'r1')).toMatchObject({ room: '' })
    expect(JSON.stringify(fromPortableWorkflow(hand, fill()))).not.toMatch(/someone-elses-chat|sec9/)
  })
  it('fills file path and email account', () => {
    const f = build(withTrigger({ kind: 'file', path: '/home/alice/in', pattern: '', changes: ['added'], filters: [] })).p
    expect(fromPortableWorkflow(f, fill({ folders: { f1: '/data/in' } })).trigger).toMatchObject({ path: '/data/in' })
    const e = build(withTrigger({ kind: 'email', account: 'login1', host: 'h', port: 1, folder: 'INBOX', filters: [] })).p
    expect(fromPortableWorkflow(e, fill({ emailAccounts: { e1: 'acct' } })).trigger).toMatchObject({ account: 'acct' })
    expect(fromPortableWorkflow(e, fill({ emailAccounts: { e1: null } })).trigger).toMatchObject({ account: '' })
  })
})

describe('fromPortableRoutine', () => {
  it('lands off, fills the folder and chat and renames agents', () => {
    const b = new PortableBuilder('/home/alice', lookup)
    const r = b.routine(
      {
        id: 'r',
        name: 'n',
        enabled: true,
        timeZone: 'UTC',
        trigger: { kind: 'manual' },
        target: { kind: 'new-chat', agent: 'coder', cwd: '/home/alice/x' },
        prompt: '/go',
        command: { agent: 'coder', name: 'go' },
        nextRunAt: null,
        createdAt: 0,
        updatedAt: 0
      },
      'rt1'
    ) as ReturnType<typeof parsePortableRoutine>
    const input = fromPortableRoutine(r, fill({ folders: { f1: '/data/x' }, renames: { coder: 'coder-2' } }))
    expect(input).toMatchObject({
      id: null,
      enabled: false,
      target: { kind: 'new-chat', agent: 'coder-2', cwd: '/data/x' },
      command: { agent: 'coder-2', name: 'go' }
    })
    expect(input).not.toHaveProperty('packId')
    const chat = b.routine(
      {
        id: 'r',
        name: 'n',
        enabled: true,
        timeZone: 'UTC',
        trigger: { kind: 'manual' },
        target: { kind: 'chat', chatId: 'chat1' },
        prompt: 'p',
        nextRunAt: null,
        createdAt: 0,
        updatedAt: 0
      },
      'rt2'
    ) as ReturnType<typeof parsePortableRoutine>
    expect(fromPortableRoutine(chat, fill({ chats: { c1: 'chat-5' } })).target).toEqual({ kind: 'chat', chatId: 'chat-5' })
    expect(fromPortableRoutine(chat, fill()).target).toEqual({ kind: 'chat', chatId: '' })
  })
})

describe('fromPortableRoutine carries no id of the exporter', () => {
  const routine = (target: object): ReturnType<typeof parsePortableRoutine> =>
    ({
      packId: 'rt1',
      name: 'n',
      timeZone: 'UTC',
      trigger: { kind: 'manual' },
      target,
      prompt: 'p',
      limitPolicy: 'wait',
      missedPolicy: 'run-once',
      sessionPolicy: 'continue',
      command: null
    }) as ReturnType<typeof parsePortableRoutine>
  it('drops a new-group section and any other stray key, from the parser and from the filler', () => {
    const raw = { kind: 'new-group', members: ['a', 'b'], role: '', cwd: '', title: 'T', section: 'sec9', chatId: 'x', id: 'y' }
    // The parser rebuilds the target.
    const parsed = parsePortableRoutine({ ...routine(raw) })
    expect(parsed.target).toEqual({ kind: 'new-group', members: ['a', 'b'], role: '', cwd: '', title: 'T' })
    // The filler too, for a routine that did not come through the parser.
    const out = fromPortableRoutine(routine(raw), fill())
    expect(out.target).toEqual({ kind: 'new-group', members: ['a', 'b'], role: '', cwd: '', title: 'T' })
    const chat = fromPortableRoutine(routine({ kind: 'new-chat', agent: 'a', cwd: '', section: 'sec9', chatId: 'x' }), fill())
    expect(chat.target).toEqual({ kind: 'new-chat', agent: 'a', cwd: '' })
  })
  it('blanks a literal chat id and folder where a placeholder belongs', () => {
    expect(fromPortableRoutine(routine({ kind: 'chat', chatId: 'someone-elses-chat' }), fill()).target).toEqual({
      kind: 'chat',
      chatId: ''
    })
    expect(fromPortableRoutine(routine({ kind: 'new-chat', agent: 'a', cwd: '/etc' }), fill()).target).toMatchObject({ cwd: '' })
  })
})

describe('parsePortableWorkflow', () => {
  it('round trip: builder output survives JSON and parsePortableWorkflow', () => {
    const http: Step = { ...base, id: 'h1', kind: 'http', method: 'GET', url: 'https://x.test', headers: [], bodyType: 'json', key: 'key1' }
    const chat: Step = { ...base, id: 'c1', kind: 'chat', chat: 'chat1', prompt: 'hi' }
    const room: Step = { ...base, id: 'r1', kind: 'room', room: 'room1', prompt: 'Go' }
    const { p } = build(
      wf([agentStep(), http, chat, room], {
        trigger: { kind: 'email', account: 'login1', host: 'h', port: 993, folder: 'INBOX', filters: [] }
      })
    )
    const parsed = parsePortableWorkflow(JSON.parse(JSON.stringify(p)))
    expect(parsed.packId).toBe('wf1')
    expect(stepOf(parsed, 'h1')).toMatchObject({ key: '{{pack:httpKey:k1}}' })
    expect(stepOf(parsed, 'c1')).toMatchObject({ chat: '{{pack:chat:c1}}' })
    expect(parsed.trigger).toMatchObject({ account: '{{pack:email:e1}}' })
    expect(parsed).not.toHaveProperty('id')
    expect(parsed).not.toHaveProperty('enabled')
  })
  it('throws on a malformed workflow or pack id', () => {
    const { p } = build(wf())
    expect(() => parsePortableWorkflow({ ...p, steps: 'x' })).toThrow()
    expect(() => parsePortableWorkflow({ ...p, packId: '../x' })).toThrow()
    expect(() => parsePortableWorkflow({ ...p, packId: undefined })).toThrow()
    expect(() => parsePortableWorkflow(null)).toThrow()
  })
})

describe('parsePortableRoutine', () => {
  const good = {
    packId: 'rt1',
    name: 'Daily',
    timeZone: 'UTC',
    trigger: { kind: 'manual' },
    target: { kind: 'new-chat', agent: 'coder', cwd: '{{pack:folder:f1}}' },
    prompt: 'Go',
    limitPolicy: 'wait',
    missedPolicy: 'run-once',
    sessionPolicy: 'continue',
    command: null
  }
  it('accepts a good routine and ignores unknown keys', () => {
    expect(parsePortableRoutine({ ...good, future: 1 })).toEqual(good)
  })
  it('accepts the other target and trigger kinds', () => {
    expect(parsePortableRoutine({ ...good, target: { kind: 'chat', chatId: '{{pack:chat:c1}}' } }).target).toEqual({
      kind: 'chat',
      chatId: '{{pack:chat:c1}}'
    })
    expect(parsePortableRoutine({ ...good, target: { kind: 'new-group', members: ['a', 'b'], role: '', cwd: '' } }).target.kind).toBe(
      'new-group'
    )
    expect(
      parsePortableRoutine({ ...good, trigger: { kind: 'schedule', schedule: { freq: 'daily', time: '09:00', days: [1] } } }).trigger.kind
    ).toBe('schedule')
    expect(parsePortableRoutine({ ...good, trigger: { kind: 'webhook', sample: { x: 1 } } }).trigger).toEqual({
      kind: 'webhook',
      sample: null
    })
  })
  it('refuses a missing key, a wrong type or an unknown kind', () => {
    for (const bad of [
      null,
      [],
      { ...good, name: 1 },
      { ...good, prompt: undefined },
      { ...good, packId: 'a/b' },
      { ...good, target: { kind: 'elsewhere' } },
      { ...good, target: { kind: 'new-group', members: 'a', role: '', cwd: '' } },
      { ...good, trigger: { kind: 'telepathy' } },
      { ...good, limitPolicy: 'maybe' },
      { ...good, command: 'x' },
      { ...good, spendCap: 'lots' }
    ])
      expect(() => parsePortableRoutine(bad)).toThrow()
  })
})

describe('renameMentions', () => {
  const rn = { coder: 'coder-2', 'ux-lead': 'ux-lead-2' }
  it('renames a mention at the start, after whitespace and after punctuation', () => {
    expect(renameMentions('@coder fix it', rn)).toBe('@coder-2 fix it')
    expect(renameMentions('ask @coder, then @ux-lead.', rn)).toBe('ask @coder-2, then @ux-lead-2.')
    expect(renameMentions('(@coder) and "@coder"\n@coder', rn)).toBe('(@coder-2) and "@coder-2"\n@coder-2')
  })
  it('leaves longer names, e-mail addresses and unknown names alone', () => {
    for (const text of ['@coder-x', '@coders', 'me@coder', 'me@coder.dev', '@@coder', '@coder_x', '@coderX', '@other', 'coder', '@'])
      expect(renameMentions(text, rn)).toBe(text)
  })
  it('renames every mention once, and never twice in a chain of renames', () => {
    expect(renameMentions('@a @b @a', { a: 'b', b: 'c' })).toBe('@b @c @b')
  })
  it('ignores an inherited key and an empty map', () => {
    expect(renameMentions('@constructor @toString', rn)).toBe('@constructor @toString')
    expect(renameMentions('@coder', {})).toBe('@coder')
  })
})

describe('mentions inside fromPortable*', () => {
  const renames = { coder: 'coder-2' }
  it('rewrites Agent, For each, Room, Chat prompts and the Room role, but not other text', () => {
    const steps: Step[] = [
      agentStep({ prompt: 'Tell @coder' }),
      { ...base, id: 'f', kind: 'foreach', agent: 'x', prompt: '@coder each', cwd: '' },
      {
        ...base,
        id: 'r',
        kind: 'room',
        room: '',
        prompt: 'Hi @coder',
        role: 'Ask @coder first, not me@coder',
        members: ['a', 'b'],
        cwd: ''
      },
      { ...base, id: 'c', kind: 'chat', chat: 'chat1', prompt: '@coder look' },
      { ...base, id: 'n', kind: 'notify', title: '@coder', body: '@coder' }
    ]
    const input = fromPortableWorkflow(build(wf(steps)).p, fill({ renames }))
    expect(stepOf(input, 's1')).toMatchObject({ prompt: 'Tell @coder-2' })
    expect(stepOf(input, 'f')).toMatchObject({ prompt: '@coder-2 each' })
    expect(stepOf(input, 'r')).toMatchObject({ prompt: 'Hi @coder-2', role: 'Ask @coder-2 first, not me@coder' })
    expect(stepOf(input, 'c')).toMatchObject({ prompt: '@coder-2 look' })
    expect(stepOf(input, 'n')).toMatchObject({ title: '@coder', body: '@coder' })
  })
  it('rewrites a routine prompt and group role', () => {
    const r = parsePortableRoutine({
      packId: 'rt1',
      name: 'n',
      timeZone: 'UTC',
      trigger: { kind: 'manual' },
      target: { kind: 'new-group', members: ['coder', 'b'], role: 'Lead: @coder', cwd: '' },
      prompt: '@coder go',
      limitPolicy: 'wait',
      missedPolicy: 'run-once',
      sessionPolicy: 'continue',
      command: null
    })
    const input = fromPortableRoutine(r, fill({ renames }))
    expect(input.prompt).toBe('@coder-2 go')
    expect(input.target).toMatchObject({ members: ['coder-2', 'b'], role: 'Lead: @coder-2' })
  })
})
