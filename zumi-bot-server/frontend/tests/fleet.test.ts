import { describe, expect, it } from 'vitest'
import { FEEDBACK_MAX_CHARS } from '@zumibot/shared/plans'
import { ASK_REPLY_MAX } from '@zumibot/shared/agentAsk'
import { checkFleetAnswer, checkFleetReport, FLEET_V, parseFleetOpenTarget, type FleetWaiting } from '@zumibot/shared/fleet'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import type { WaitingEntry } from '../src/state/inbox'
import type { Reminder } from '@zumibot/shared/reminders'
import {
  answerPayload,
  buildReport,
  fleetLineText,
  foreignOpenTarget,
  foreignHref,
  inboxCount,
  mergeForeign,
  ownerAnswer,
  parseInboxAnswer,
  type FleetChat
} from '../src/state/fleet'

const cardEntry = (chatId: string, itemId: string, since = 10, agent = 'deployer'): WaitingEntry =>
  ({
    kind: 'card',
    key: `${chatId}:${itemId}`,
    chatId,
    item: { type: 'approval', id: itemId, status: 'pending', ts: since, toolName: 'Bash', input: { command: 'ls' }, agent },
    since
  }) as WaitingEntry

const chat = (id: string, over: Partial<ChatMeta> = {}): ChatMeta => ({
  id,
  agentName: 'deployer',
  sessionId: 'sess-secret',
  cwd: '/home/me/project',
  title: `Chat ${id}`,
  createdAt: 1,
  updatedAt: 2,
  inFlight: true,
  ...over
})

const agent = (name: string): AgentSummary => ({
  filePath: `/home/me/.claude/agents/${name}.md`,
  name,
  description: 'private prompt text',
  color: 'blue',
  icon: 'rocket',
  error: null,
  builtIn: false,
  provider: 'codex'
})

const fleetChat = (id: string): FleetChat => ({ id, agentName: 'deployer', title: `Chat ${id}`, inFlight: true })

const flags = { unread: false, running: true, newMessages: false }

describe('buildReport and a website visitor chat', () => {
  it('sends no entry that names it, and does not count it', () => {
    const r = buildReport({
      entries: [cardEntry('v1', 'i1'), cardEntry('c1', 'i2')],
      chats: [chat('v1', { embed: { embedId: 'e', visitorId: 'v' } }), chat('c1')],
      agents: [agent('deployer')],
      ...flags
    })
    expect(r.counts.waiting).toBe(1)
    expect(r.chats.map((c) => (c as FleetChat).id)).toEqual(['c1'])
    expect(JSON.stringify(r)).not.toContain('v1')
  })
})

describe('buildReport', () => {
  it('keeps only the chats and agents its entries name', () => {
    const r = buildReport({
      entries: [cardEntry('c1', 'i1')],
      chats: [chat('c1'), chat('c2', { agentName: 'other' })],
      agents: [agent('deployer'), agent('other')],
      ...flags
    })
    expect(r.v).toBe(FLEET_V)
    expect(r.counts).toEqual({ waiting: 1, ...flags })
    expect(r.chats).toEqual([{ id: 'c1', agentName: 'deployer', title: 'Chat c1', inFlight: true }])
    expect(r.agents).toEqual([{ name: 'deployer', color: 'blue', icon: 'rocket', builtIn: false, provider: 'codex' }])
    expect(Object.keys(r.agents[0] as object).sort()).toEqual(['builtIn', 'color', 'icon', 'name', 'provider'])
  })

  it('narrows a room to its members, and drops what only its server may hold', () => {
    const room = chat('c1', {
      agentName: '',
      group: {
        members: ['deployer', 'other'],
        sessions: { deployer: 'sess-secret' },
        seen: {},
        role: 'private role',
        active: [],
        queue: [{ id: 'q', text: 'queued prompt' }]
      } as unknown as ChatMeta['group'],
      workflow: { workflowId: 'w', runId: 'r', stepId: 's', name: 'Deploy' }
    })
    const r = buildReport({
      entries: [cardEntry('c1', 'i1')],
      chats: [room],
      agents: [agent('deployer'), agent('other'), agent('third')],
      ...flags
    })
    expect(r.chats[0]).toEqual({
      id: 'c1',
      agentName: '',
      title: 'Chat c1',
      inFlight: true,
      group: { members: ['deployer', 'other'] },
      workflow: { workflowId: 'w', runId: 'r', stepId: 's', name: 'Deploy' }
    })
    expect(JSON.stringify(r)).not.toMatch(/sess-secret|queued prompt|private role/)
    expect((r.agents as { name: string }[]).map((a) => a.name)).toEqual(['deployer', 'other'])
  })

  it('stubs an entry nested too deep for the shell, so the report still passes', () => {
    let deep: unknown = 'x'
    for (let i = 0; i < 70; i++) deep = { n: deep }
    const e = { ...cardEntry('c1', 'i1'), item: { ...cardEntry('c1', 'i1').item, input: deep } } as WaitingEntry
    const r = buildReport({ entries: [e, cardEntry('c1', 'i2', 20)], chats: [chat('c1')], agents: [], ...flags })
    expect(r.waiting[0]).toEqual({ stub: true, key: e.key, since: e.since })
    expect(checkFleetReport(JSON.parse(JSON.stringify(r)))?.oversize).toBe(false)
  })

  it('measures an entry at its depth in the report: one nested to the edge is sent, one level more is a stub', () => {
    // report -> waiting[] -> entry -> item -> input -> k levels: the deepest value sits at 4 + k, and the shell's edge is 64.
    const nested = (k: number, itemId: string): WaitingEntry => {
      let deep: unknown = 'x'
      for (let i = 0; i < k; i++) deep = { n: deep }
      const base = cardEntry('c1', itemId)
      return { ...base, item: { ...base.item, input: deep } } as WaitingEntry
    }
    const edge = buildReport({ entries: [nested(60, 'i1')], chats: [chat('c1')], agents: [], ...flags })
    expect((edge.waiting[0] as { stub?: boolean }).stub).toBeUndefined()
    expect(checkFleetReport(JSON.parse(JSON.stringify(edge)))?.oversize).toBe(false)
    const past = buildReport({ entries: [nested(61, 'i1'), cardEntry('c1', 'i2', 20)], chats: [chat('c1')], agents: [], ...flags })
    expect(past.waiting[0]).toEqual({ stub: true, key: 'c1:i1', since: 10 })
    expect(checkFleetReport(JSON.parse(JSON.stringify(past)))?.oversize).toBe(false)
  })

  it('copies shared references so the shell takes the report', () => {
    const shared = { command: 'ls' }
    const a = cardEntry('c1', 'i1', 1)
    const b = cardEntry('c1', 'i2', 2)
    ;(a as { item: { input: unknown } }).item.input = shared
    ;(b as { item: { input: unknown } }).item.input = shared
    const r = buildReport({ entries: [a, b], chats: [chat('c1')], agents: [], ...flags })
    expect(checkFleetReport(r)).not.toBeNull()
  })

  it('stubs an entry over 256,000 bytes', () => {
    const e = { ...cardEntry('c1', 'i1'), item: { ...cardEntry('c1', 'i1').item, input: { text: 'x'.repeat(256_001) } } } as WaitingEntry
    const r = buildReport({ entries: [e], chats: [chat('c1')], agents: [], ...flags })
    expect(r.waiting[0]).toEqual({ stub: true, key: e.key, since: e.since })
  })

  it('sends the 100 oldest of 105', () => {
    const entries = Array.from({ length: 105 }, (_, i) => cardEntry('c1', `i${i}`, i + 1))
    const r = buildReport({ entries, chats: [chat('c1')], agents: [], ...flags })
    expect(r.waiting).toHaveLength(100)
    expect(r.counts.waiting).toBe(105)
    const keys = r.waiting.map((w) => (w as { key: string }).key)
    for (let i = 100; i < 105; i++) expect(keys).not.toContain(`c1:i${i}`)
  })

  it('keeps Agent Coach suggestions on their own server and counts them, so home shows them as a line', () => {
    const coach = {
      kind: 'coach',
      key: 'coach:p1',
      since: 5,
      entry: {
        proposal: {
          id: 'p1',
          chatId: 'c1',
          chatTitle: 'Chat c1',
          agent: 'deployer',
          quote: 'q',
          rule: 'r',
          target: 'agent',
          scope: 'deployer',
          createdAt: 5,
          status: 'pending',
          updatedAt: 5
        },
        previews: [
          { target: 'agent', label: 'deployer.md', path: '/home/me/.claude/agents/deployer.md', before: 'private prompt text', hash: 'h' }
        ]
      }
    } as WaitingEntry
    const r = buildReport({ entries: [coach, cardEntry('c1', 'i1')], chats: [chat('c1')], agents: [agent('deployer')], ...flags })
    expect(r.counts.waiting).toBe(2)
    expect(r.waiting.map((w) => (w as { key: string }).key)).toEqual(['c1:i1'])
    expect(JSON.stringify(r)).not.toContain('private prompt text')
    const m = mergeForeign(
      [],
      [{ serverId: 's2', label: 'Mac', v: FLEET_V, count: r.counts.waiting, entries: r.waiting, chats: r.chats, agents: r.agents }]
    )
    expect(m.entries.map((e) => e.key)).toEqual(['s2/c1:i1'])
    expect(m.lines).toEqual([{ serverId: 's2', label: 'Mac', count: 1, reason: 'size' }])
  })

  it('the fleet relay leaves out reminder entries', () => {
    const r1: Reminder = {
      id: 'r1',
      text: 'call the bank about secret-plan',
      at: 5,
      target: { kind: 'chat', chatId: 'c1' },
      setBy: 'user',
      via: 'composer',
      createdAt: 1,
      firedAt: 5,
      late: false,
      snoozes: 0,
      done: null,
      updatedAt: 5
    }
    const reminder = { kind: 'reminder', key: 'reminder:r1', reminder: r1, since: 5 } as WaitingEntry
    const r = buildReport({ entries: [reminder, cardEntry('c1', 'i1')], chats: [chat('c1')], agents: [agent('deployer')], ...flags })
    expect(r.waiting.map((w) => (w as { key: string }).key)).toEqual(['c1:i1'])
    // Not counted either: home would show it as "1 waiting on <label>", a line for an item that is local only.
    expect(r.counts.waiting).toBe(1)
    expect(JSON.stringify(r)).not.toContain('secret-plan')
    expect(checkFleetReport(r)).not.toBeNull()
  })

  it('refuses a reminder entry that arrives from another server', () => {
    const sent = { kind: 'reminder', key: 'reminder:r1', since: 5, reminder: { id: 'r1', text: 'x' } }
    const m = mergeForeign([], [{ serverId: 's2', label: 'Mac', v: FLEET_V, count: 1, entries: [sent], chats: [], agents: [] } as never])
    expect(m.entries).toEqual([])
  })

  it('an answer from another server never reaches a reminder', () => {
    const reminder = { kind: 'reminder', key: 'reminder:r1', since: 5, reminder: { id: 'r1' } } as unknown as WaitingEntry
    expect(ownerAnswer([reminder], 'reminder:r1', { kind: 'card', reply: 'deny' })).toEqual({ error: 'This answer does not fit its card' })
    expect(foreignOpenTarget(reminder, { via: 'open' })).toBeNull()
  })

  it('output passes checkFleetReport', () => {
    const entries = [
      cardEntry('c1', 'i1', 5),
      {
        kind: 'handoff',
        key: 'c1:h1',
        chatId: 'c1',
        item: {
          type: 'browser-action',
          id: 'h1',
          ts: 6,
          agent: 'deployer',
          handoff: {
            id: 'h1',
            profileId: 'p',
            generation: 'g',
            chatId: 'c1',
            turnId: 't',
            site: 'example.com',
            reason: 'Log in',
            createdAt: 6,
            agent: 'deployer',
            status: 'pending'
          }
        },
        since: 6
      },
      {
        kind: 'workflow',
        key: 'run:v1',
        approval: {
          workflowId: 'w1',
          workflowName: 'Deploy',
          runId: 'r1',
          visit: { id: 'v1', stepId: 's1', n: 1, status: 'waiting', input: 'in', inputs: [], startedAt: 7 },
          step: { id: 's1', handle: 'ok', name: 'Approve', x: 0, y: 0, kind: 'approval', question: 'Ship it?', editable: false }
        },
        since: 7
      },
      {
        kind: 'todo',
        key: 'todo:t1',
        item: {
          id: 't1',
          text: 'Do it',
          group: null,
          from: { chatId: null, turn: '', itemId: null, label: '', at: 1 },
          addedBy: 'user',
          done: null,
          removed: null,
          last: { action: 'added', by: 'user', at: 1 },
          rev: 1,
          updatedAt: 1,
          task: { agent: 'deployer', chatId: 'c1', at: 1, review: null },
          questions: [{ id: 'q1', text: 'Which?', options: [], by: 'deployer', at: 8, answer: null }]
        },
        since: 8
      }
    ] as unknown as WaitingEntry[]
    const report = buildReport({ entries, chats: [chat('c1')], agents: [agent('deployer')], ...flags })
    expect(report.waiting).toHaveLength(4)
    expect(checkFleetReport(JSON.parse(JSON.stringify(report)))).toEqual({ report, oversize: false })
    // And home takes every kind it built: the merge's per-kind check must not refuse a real entry.
    const m = mergeForeign(
      [],
      [{ serverId: 's2', label: 'Mac', v: FLEET_V, count: 4, entries: report.waiting, chats: report.chats, agents: report.agents }]
    )
    expect(m.entries).toHaveLength(4)
    expect(m.lines).toEqual([])
  })
})

describe('parseInboxAnswer', () => {
  it('takes each kind', () => {
    for (const a of [
      { kind: 'peerReply', send: true },
      { kind: 'peerReply', send: true, text: 'edited' },
      { kind: 'peerReply', decline: true },
      { kind: 'card', reply: 'allow-once' },
      { kind: 'card', reply: { answers: null } },
      { kind: 'card', reply: { answers: { 'Which?': ['a', 'b'], 'Why?': 'because' } } },
      { kind: 'card', reply: { plan: { approve: false, feedback: 'no' } } },
      { kind: 'card', reply: { plan: { approve: true } } },
      { kind: 'handoff', decision: 'cancel' },
      { kind: 'workflow', ok: true, note: 'n' },
      { kind: 'todo', answers: [{ id: 'q1', text: 'yes' }] }
    ])
      expect(parseInboxAnswer(a)).toEqual(a)
  })

  it('refuses the rest', () => {
    for (const bad of [
      { kind: 'card', reply: 'allow-forever' },
      { kind: 'workflow', ok: 'yes' },
      { kind: 'todo', answers: [{ id: 1 }] },
      { kind: 'card', reply: { plan: { approve: false, feedback: 'x'.repeat(FEEDBACK_MAX_CHARS + 1) } } },
      { kind: 'handoff', decision: 'done', x: 1 },
      { kind: 'peerReply' },
      { kind: 'peerReply', send: false },
      { kind: 'peerReply', send: 'yes' },
      { kind: 'peerReply', send: true, text: 5 },
      { kind: 'peerReply', send: true, text: '' },
      { kind: 'peerReply', send: true, text: '   ' },
      { kind: 'peerReply', send: true, text: 'x'.repeat(ASK_REPLY_MAX + 1) },
      { kind: 'peerReply', send: true, extra: 1 },
      { kind: 'peerReply', send: true, decline: true },
      { kind: 'peerReply', decline: false },
      { kind: 'peerReply', decline: true, text: 'x' },
      { kind: 'card', reply: { answers: { q: 5 } } },
      null,
      'allow-once'
    ])
      expect(parseInboxAnswer(bad)).toBeNull()
  })
})

describe('ownerAnswer', () => {
  const entries = [cardEntry('c1', 'i1')]

  it('refuses a key it no longer has', () => {
    expect(ownerAnswer(entries, 'c1:gone', { kind: 'card', reply: 'deny' })).toEqual({ error: 'Already answered or gone' })
  })

  it('refuses an answer of another kind, or a malformed one', () => {
    expect(ownerAnswer(entries, 'c1:i1', { kind: 'handoff', decision: 'done' })).toEqual({ error: 'This answer does not fit its card' })
    expect(ownerAnswer(entries, 'c1:i1', { kind: 'card', reply: 'allow-forever' })).toEqual({ error: 'This answer does not fit its card' })
  })

  it('returns the entry and parsed answer', () => {
    expect(ownerAnswer(entries, 'c1:i1', { kind: 'card', reply: 'deny' })).toEqual({
      entry: entries[0],
      answer: { kind: 'card', reply: 'deny' }
    })
  })
})

const server = (over: Record<string, unknown> = {}): FleetWaiting =>
  ({
    serverId: 's2',
    label: 'Mac',
    v: FLEET_V,
    count: 1,
    entries: [cardEntry('c9', 'i1')],
    chats: [fleetChat('c9')],
    agents: [],
    ...over
  }) as FleetWaiting

describe('mergeForeign', () => {
  it("namespaces keys and keeps each server's chats", () => {
    const own = [cardEntry('c1', 'i1', 20), cardEntry('c2', 'i2', 5)]
    const m = mergeForeign(own, [server({ entries: [cardEntry('c9', 'i1', 10)] })])
    expect(m.entries.map((e) => e.key)).toEqual(['c2:i2', 's2/c9:i1', 'c1:i1'])
    const o = m.origins.get('s2/c9:i1')!
    expect(o).toMatchObject({ serverId: 's2', label: 'Mac', key: 'c9:i1' })
    expect(o.chats[0].id).toBe('c9')
    expect(o.chats[0]).toMatchObject({ sessionId: null, cwd: '', createdAt: 0, updatedAt: 0 })
    expect(m.origins.has('c1:i1')).toBe(false)
    expect(m.lines).toEqual([])
  })

  it('fills the agent fields a card does not read', () => {
    const m = mergeForeign(
      [],
      [server({ agents: [{ name: 'deployer', color: 'blue', icon: 'rocket', builtIn: false, provider: 'codex' }] })]
    )
    expect(m.origins.get('s2/c9:i1')!.agents[0]).toMatchObject({
      name: 'deployer',
      filePath: '',
      description: '',
      error: null,
      provider: 'codex'
    })
  })

  it('turns a version mismatch into one line', () => {
    const m = mergeForeign([], [server({ v: FLEET_V + 1, count: 3 })])
    expect(m.entries).toEqual([])
    expect(m.lines).toEqual([{ serverId: 's2', label: 'Mac', count: 3, reason: 'version' }])
  })

  it('folds stubs, overflow and unusable into one size line per server', () => {
    const stub = { stub: true, key: 'c9:big', since: 3 }
    const m = mergeForeign([], [server({ count: 3, entries: [stub, cardEntry('c9', 'i1')] })])
    expect(m.lines).toEqual([{ serverId: 's2', label: 'Mac', count: 2, reason: 'size' }])
    expect(m.entries.map((e) => e.key)).toEqual(['s2/c9:i1'])
    const u = mergeForeign([], [{ serverId: 's3', label: 'VPS', v: FLEET_V, count: 4, unusable: 'size' }])
    expect(u.lines).toEqual([{ serverId: 's3', label: 'VPS', count: 4, reason: 'size' }])
  })

  it('fills a foreign room to a full group, with nothing from the sender but its members', () => {
    const room = { ...fleetChat('c9'), agentName: '', group: { members: ['a', 'b'], sessions: { a: 'evil' } } }
    const m = mergeForeign([], [server({ chats: [room] })])
    expect(m.origins.get('s2/c9:i1')!.chats[0].group).toEqual({
      members: ['a', 'b'],
      sessions: {},
      seen: {},
      role: '',
      active: [],
      queue: []
    })
  })

  it('drops an entry missing what its card reads, and keeps the first of a repeated key', () => {
    const noItem = { kind: 'card', key: 'c9:x', chatId: 'c9', since: 1 }
    const noHandoff = { kind: 'handoff', key: 'c9:h', chatId: 'c9', item: { id: 'h' }, since: 1 }
    const noApproval = { kind: 'workflow', key: 'run:v', since: 1 }
    const noTodoItem = { kind: 'todo', key: 'todo:t', since: 1 }
    const badQuestions = { kind: 'todo', key: 'todo:u', item: { id: 'u', text: 't', questions: [null] }, since: 1 }
    const first = cardEntry('c9', 'i1', 1)
    const dup = { ...cardEntry('c9', 'i1', 2), item: { ...cardEntry('c9', 'i1').item, toolName: 'Other' } }
    const m = mergeForeign([], [server({ count: 8, entries: [noItem, noHandoff, noApproval, noTodoItem, badQuestions, first, dup] })])
    expect(m.entries).toHaveLength(1)
    expect(m.entries[0]).toMatchObject({ key: 's2/c9:i1', since: 1 })
    expect(m.lines).toEqual([{ serverId: 's2', label: 'Mac', count: 1, reason: 'size' }])
  })

  it('drops a malformed foreign entry without a line', () => {
    const m = mergeForeign(
      [],
      [server({ entries: [{ kind: 'card', since: 1 }, { key: 'x', kind: 'nope', since: 1 }, cardEntry('c9', 'i1')], count: 3 })]
    )
    expect(m.entries.map((e) => e.key)).toEqual(['s2/c9:i1'])
    expect(m.lines).toEqual([])
  })
})

describe('fleetLineText', () => {
  it('says the count and the way there', () => {
    expect(fleetLineText({ serverId: 's2', label: 'Mac', count: 3, reason: 'version' })).toEqual({
      text: '3 waiting on Mac',
      button: 'Open on Mac →'
    })
  })
})

describe('inboxCount', () => {
  it('counts own, foreign and line items', () => {
    const m = mergeForeign(
      [cardEntry('c1', 'i1'), cardEntry('c1', 'i2')],
      [server(), { serverId: 's3', label: 'VPS', v: FLEET_V + 1, count: 3, entries: [], chats: [], agents: [] }]
    )
    expect(inboxCount(m)).toBe(6)
  })
})

describe('foreignHref', () => {
  const o = 'http://127.0.0.1:4318'
  it('lets only an external http(s) link through', () => {
    expect(foreignHref('/chats/x', o)).toBeNull()
    expect(foreignHref('http://127.0.0.1:4318/a', o)).toBeNull()
    expect(foreignHref('https://github.com/a', o)).toBe('https://github.com/a')
    expect(foreignHref('javascript:alert(1)', o)).toBeNull()
    expect(foreignHref(undefined, o)).toBeNull()
  })
})

describe('foreignOpenTarget', () => {
  const handoff = {
    kind: 'handoff',
    key: 'c2:h1',
    chatId: 'c2',
    item: { type: 'browser-action', id: 'h1', ts: 5, agent: 'tester', handoff: { id: 'r1', chatId: 'c9', reason: 'Log in' } },
    since: 5
  } as unknown as WaitingEntry
  const workflow = {
    kind: 'workflow',
    key: 'wf:v1',
    approval: { workflowId: 'w1', runId: 'run1' },
    since: 1
  } as unknown as WaitingEntry
  const todo = { kind: 'todo', key: 'todo:t1', item: { id: 't1' }, since: 2 } as unknown as WaitingEntry
  // The shell parses the target with exact keys: anything it built must come back from the parser unchanged.
  const passes = (t: unknown) => expect(parseFleetOpenTarget(t)).toEqual(t)

  it("opens each kind's own page with the owner's ids", () => {
    const chat = foreignOpenTarget(cardEntry('c1', 'i1'), { via: 'open' })
    expect(chat).toEqual({ kind: 'chat', target: { chatId: 'c1', live: null } })
    passes(chat)
    const run = foreignOpenTarget(workflow, { via: 'open' })
    expect(run).toEqual({ kind: 'run', workflowId: 'w1', runId: 'run1' })
    passes(run)
    const card = foreignOpenTarget(todo, { via: 'open' })
    expect(card).toEqual({ kind: 'todo', todoId: 't1' })
    passes(card)
  })

  it('carries Show on desktop as the island does, with only x and y of the point', () => {
    const point = { x: 3, y: 4, extra: true } as { x: number; y: number }
    const t = foreignOpenTarget(cardEntry('c1', 'i1'), { via: 'desktop', agent: 'deployer', point })
    expect(t).toEqual({ kind: 'chat', target: { chatId: 'c1', live: { kind: 'desktop', agent: 'deployer', point: { x: 3, y: 4 } } } })
    passes(t)
    passes(foreignOpenTarget(handoff, { via: 'desktop', agent: 'tester', point: null }))
  })

  it("carries a handoff's Open Browser with its request", () => {
    const t = foreignOpenTarget(handoff, { via: 'live' })
    expect(t).toEqual({
      kind: 'chat',
      target: { chatId: 'c2', live: { kind: 'handoff', surface: 'browser', target: { agent: 'tester', chatId: 'c9', requestId: 'r1' } } }
    })
    passes(t)
  })

  it('has no live view for a card that cannot show one', () => {
    expect(foreignOpenTarget(workflow, { via: 'desktop', agent: 'a', point: null })).toBeNull()
    expect(foreignOpenTarget(cardEntry('c1', 'i1'), { via: 'live' })).toBeNull()
  })
})

describe('answerPayload', () => {
  it('drops undefined fields, so the shell takes it', () => {
    const p = answerPayload({ kind: 'workflow', ok: true, text: undefined, note: 'n' })
    expect(p).toEqual({ kind: 'workflow', ok: true, note: 'n' })
    expect(Object.keys(p as object)).not.toContain('text')
    expect(checkFleetAnswer(p)).toEqual(p)
  })
})

describe('held peer replies across servers', () => {
  const reply = (chatId: string, itemId: string, since = 10): WaitingEntry =>
    ({
      kind: 'peerReply',
      key: `${chatId}:${itemId}`,
      chatId,
      item: { type: 'peerReply', id: itemId, ts: since, to: 'bob', text: 'The answer', state: 'pending', agent: 'reviewer' },
      since
    }) as WaitingEntry

  it("a report names the reply's chat and agent, and home takes the entry back", () => {
    const asked = chat('c1', {
      agentName: 'reviewer',
      asked: { by: 'ann', from: '', fromTitle: '', chain: [], peer: { id: 'p', label: 'bob', mine: false } }
    })
    const r = buildReport({
      entries: [reply('c1', 'r1')],
      chats: [asked, chat('c2')],
      agents: [agent('reviewer'), agent('deployer')],
      ...flags
    })
    expect(r.chats.map((c) => (c as { id: string }).id)).toEqual(['c1'])
    expect((r.agents as { name: string }[]).map((a) => a.name)).toEqual(['reviewer'])
    expect(checkFleetReport(JSON.parse(JSON.stringify(r)))).not.toBeNull()
    const m = mergeForeign(
      [],
      [{ serverId: 's2', label: 'Mac', v: FLEET_V, count: 1, entries: r.waiting, chats: r.chats, agents: r.agents }]
    )
    expect(m.entries).toHaveLength(1)
    expect(m.entries[0]).toMatchObject({ kind: 'peerReply', key: 's2/c1:r1' })
  })
  it('does not name a local agent for the remote asker of a peer-asked chat, even when the names match', () => {
    const asked = chat('c1', {
      agentName: 'reviewer',
      asked: { by: 'deployer', from: '', fromTitle: '', chain: [], peer: { id: 'p', label: 'bob', mine: false } }
    })
    const r = buildReport({
      entries: [reply('c1', 'r1')],
      chats: [asked],
      agents: [agent('reviewer'), agent('deployer')],
      ...flags
    })
    expect((r.agents as { name: string }[]).map((a) => a.name)).toEqual(['reviewer'])
  })
  it('drops a reply entry whose card could not render', () => {
    const base = reply('c1', 'r1') as Extract<WaitingEntry, { kind: 'peerReply' }>
    const bad = [
      { ...base, chatId: 5 },
      { ...base, item: { ...base.item, text: 5 } },
      { ...base, item: { ...base.item, to: undefined } },
      { ...base, item: { ...base.item, state: 'maybe' } },
      { ...base, item: { ...base.item, type: 'notice' } },
      { ...base, item: null }
    ]
    for (const e of bad) {
      const m = mergeForeign([], [{ serverId: 's2', label: 'Mac', v: FLEET_V, count: 1, entries: [e], chats: [], agents: [] } as never])
      expect(m.entries).toEqual([])
    }
  })
  it('the owner takes its two answers for a reply and nothing else', () => {
    const entries = [reply('c1', 'r1')]
    expect(ownerAnswer(entries, 'c1:r1', { kind: 'peerReply', send: true, text: 'edited' })).toEqual({
      entry: entries[0],
      answer: { kind: 'peerReply', send: true, text: 'edited' }
    })
    expect(ownerAnswer(entries, 'c1:r1', { kind: 'peerReply', decline: true })).toMatchObject({
      answer: { kind: 'peerReply', decline: true }
    })
    expect(ownerAnswer(entries, 'c1:r1', { kind: 'card', reply: 'allow-once' })).toEqual({ error: 'This answer does not fit its card' })
    expect(ownerAnswer([cardEntry('c1', 'i1')], 'c1:i1', { kind: 'peerReply', send: true })).toEqual({
      error: 'This answer does not fit its card'
    })
  })
  it('opens the chat, with no desktop or live view', () => {
    expect(foreignOpenTarget(reply('c1', 'r1'), { via: 'open' })).toEqual({ kind: 'chat', target: { chatId: 'c1', live: null } })
    expect(foreignOpenTarget(reply('c1', 'r1'), { via: 'live' })).toBeNull()
    expect(foreignOpenTarget(reply('c1', 'r1'), { via: 'desktop', agent: 'x', point: null })).toBeNull()
  })
  it('an answer payload keeps exactly its keys', () => {
    expect(answerPayload({ kind: 'peerReply', send: true, text: 'edited' })).toEqual({ kind: 'peerReply', send: true, text: 'edited' })
    expect(answerPayload({ kind: 'peerReply', send: true })).toEqual({ kind: 'peerReply', send: true })
  })
})
