import { describe, expect, it } from 'vitest'
import {
  HUB_ROUTINE_METHODS,
  HUB_V,
  HUB_WORKFLOW_METHODS,
  HUB_MINIAPP_METHODS,
  hubAppToLocal,
  localPinToHub,
  checkHubStepRef,
  checkHubStepReport,
  hubWorkflowRunToLocal,
  hubWorkflowToLocal,
  localWorkflowToHub,
  checkHubAgentBody,
  checkHubCallBody,
  checkHubInfo,
  checkHubRunReport,
  checkHubTaskReport,
  hubItemToLocal,
  hubRoutineToLocal,
  hubRunToLocal,
  localRoutineToHub,
  routinePeer,
  hubToLocalName,
  localToHubName,
  peerAssignee
} from '@zumibot/shared/hub'
import type { Routine } from '@zumibot/shared/routines'
import type { Step, Workflow, WorkflowRun } from '@zumibot/shared/workflows'
import {
  ackOutbox,
  emptyTodos,
  peerCardOfChat,
  peerCards,
  queueOutbox,
  startTask,
  type TodoFile,
  type TodoItem
} from '@zumibot/shared/todos'

const item = (over: Partial<TodoItem> = {}): TodoItem => ({
  id: 't1',
  text: 'Fix it',
  group: null,
  from: { chatId: null, turn: 'u', itemId: null, label: '', at: 1 },
  addedBy: 'user',
  done: null,
  removed: null,
  last: { action: 'added', by: 'user', at: 1 },
  rev: 1,
  updatedAt: 1,
  ...over
})
const file = (...items: TodoItem[]): TodoFile => ({ ...emptyTodos(), rev: 1, items })

describe('hub names', () => {
  it("shows the hub's own agents with its label and ours plain", () => {
    expect(hubToLocalName('reviewer', 'office', 'laptop')).toBe('reviewer@office')
    expect(hubToLocalName('coder@laptop', 'office', 'laptop')).toBe('coder')
    expect(hubToLocalName('x@other', 'office', 'laptop')).toBe('x@other')
    expect(hubToLocalName('user', 'office', 'laptop')).toBe('user')
  })
  it('maps back to what the hub stores', () => {
    for (const n of ['reviewer@office', 'coder', 'x@other', 'user'])
      expect(hubToLocalName(localToHubName(n, 'office', 'laptop'), 'office', 'laptop')).toBe(n)
    expect(localToHubName('coder', 'office', 'laptop')).toBe('coder@laptop')
    expect(localToHubName('reviewer@office', 'office', 'laptop')).toBe('reviewer')
  })
  it('maps every name an item holds', () => {
    const i = hubItemToLocal(
      item({
        addedBy: 'coder@laptop',
        assignee: 'reviewer',
        task: { agent: 'reviewer', chatId: 'c', at: 1, review: null },
        comments: [{ id: 'k', text: 'hi', by: 'coder@laptop', at: 1, asked: ['reviewer'] }],
        questions: [{ id: 'q', text: '?', options: [], by: 'reviewer', at: 1, answer: null }]
      }),
      'office',
      'laptop'
    )
    expect(i.addedBy).toBe('coder')
    expect(i.assignee).toBe('reviewer@office')
    expect(i.task?.agent).toBe('reviewer@office')
    expect(i.comments?.[0]).toMatchObject({ by: 'coder', asked: ['reviewer@office'] })
    expect(i.questions?.[0]?.by).toBe('reviewer@office')
  })
  it('splits a peer assignee', () => {
    expect(peerAssignee('coder@laptop')).toEqual({ agent: 'coder', label: 'laptop' })
    expect(peerAssignee('coder')).toBeNull()
    expect(peerAssignee('@laptop')).toBeNull()
    expect(peerAssignee('coder@Bad Label')).toBeNull()
  })
})

describe('hub validators', () => {
  it('checks the info answer', () => {
    expect(checkHubInfo({ v: HUB_V, modules: ['board'], you: 'laptop' })).toEqual({ v: HUB_V, modules: ['board'], you: 'laptop' })
    expect(checkHubInfo({ v: HUB_V, modules: ['nope'], you: 'laptop' })).toBeNull()
    expect(checkHubInfo({ v: HUB_V, modules: [], you: 'Laptop!' })).toBeNull()
    expect(checkHubInfo({ v: HUB_V, modules: [], you: 'x', extra: 1 })).toBeNull()
  })
  it('allows only the board methods', () => {
    expect(checkHubCallBody({ v: 1, method: 'move', args: ['t1', 'todo'] })).toMatchObject({ method: 'move' })
    expect(checkHubCallBody({ v: 1, method: 'setNightAttempts', args: [] })).toBeNull()
    expect(checkHubCallBody({ v: 1, method: 'board', args: [1, 2, 3, 4, 5] })).toBeNull()
    expect(checkHubCallBody({ v: 1, method: 'board' })).toBeNull()
  })
  it('takes a bare agent name and a strict link', () => {
    const ok = { v: 1, op: 'tool', chatId: 'abc-1', agent: 'coder', turn: 't', link: { task: 't1' }, args: {} }
    expect(checkHubAgentBody(ok)).toMatchObject({ agent: 'coder', link: { task: 't1' } })
    expect(checkHubAgentBody({ ...ok, agent: 'coder@office' })).toBeNull()
    expect(checkHubAgentBody({ ...ok, link: { other: 'x' } })).toBeNull()
    expect(checkHubAgentBody({ ...ok, chatId: '../x' })).toBeNull()
    expect(checkHubAgentBody({ ...ok, op: 'drop' })).toBeNull()
  })
  it('wants an outcome only on an end', () => {
    expect(checkHubTaskReport({ v: 1, event: 'ended', todoId: 't1', chatId: 'c1', outcome: 'ok' })).toMatchObject({ outcome: 'ok' })
    expect(checkHubTaskReport({ v: 1, event: 'ended', todoId: 't1', chatId: 'c1' })).toBeNull()
    expect(checkHubTaskReport({ v: 1, event: 'running', todoId: 't1', chatId: 'c1', outcome: 'ok' })).toBeNull()
  })
})

describe('peer task rules', () => {
  it("lists a paired server's cards by its label", () => {
    const f = file(
      item({ id: 'a', assignee: 'coder@laptop' }),
      item({ id: 'b', assignee: 'coder' }),
      item({ id: 'c', assignee: 'x@laptop', removed: { at: 1, by: 'user' } })
    )
    expect(peerCards(f, 'laptop').map((i) => i.id)).toEqual(['a'])
  })
  it("finds a peer's chat only on its own card", () => {
    let f = file(item({ assignee: 'coder@laptop', folder: '/w' }))
    f = startTask(f, 't1', { agent: 'coder@laptop', chatId: 'c1', at: 2, peer: 'P1' }, 2).file
    expect(peerCardOfChat(f, 'P1', 'c1')?.id).toBe('t1')
    expect(peerCardOfChat(f, 'P2', 'c1')).toBeNull()
  })
  it('holds messages until the peer acks them, and only its own', () => {
    let f = file(item({ assignee: 'coder@laptop', folder: '/w' }))
    f = startTask(f, 't1', { agent: 'coder@laptop', chatId: 'c1', at: 2, peer: 'P1' }, 2).file
    let n = 0
    f = queueOutbox(f, 't1', 'one', 3, () => `m${++n}`, 2).file
    f = queueOutbox(f, 't1', 'two', 4, () => `m${++n}`, 2).file
    f = queueOutbox(f, 't1', 'three', 5, () => `m${++n}`, 2).file
    expect(f.items[0]!.outbox?.map((m) => m.text)).toEqual(['two', 'three'])
    expect(ackOutbox(f, 'P2', ['m2'], 6).file.items[0]!.outbox).toHaveLength(2)
    f = ackOutbox(f, 'P1', ['m2', 'm3'], 6).file
    expect(f.items[0]!.outbox).toBeUndefined()
  })
  it('drops held messages when a new chat takes the card', () => {
    let f = file(item({ assignee: 'coder@laptop', folder: '/w', outbox: [{ id: 'm', text: 'old', at: 1 }] }))
    f = startTask(f, 't1', { agent: 'coder@laptop', chatId: 'c2', at: 2, peer: 'P1' }, 2).file
    expect(f.items[0]!.outbox).toBeUndefined()
  })
})

describe('hub routines', () => {
  const routine = (target: Routine['target']): Routine => ({
    id: 'r1',
    name: 'R',
    enabled: true,
    timeZone: 'UTC',
    trigger: { kind: 'manual' },
    target,
    prompt: 'p',
    nextRunAt: null,
    createdAt: 1,
    updatedAt: 1
  })

  it("maps agents and chat owners both ways: the hub's own read with its label, the caller's lose theirs", () => {
    expect(hubRoutineToLocal(routine({ kind: 'new-chat', agent: 'coder@laptop', cwd: '/w' }), 'office', 'laptop').target).toMatchObject({
      agent: 'coder'
    })
    expect(hubRoutineToLocal(routine({ kind: 'new-chat', agent: 'reviewer', cwd: '/w' }), 'office', 'laptop').target).toMatchObject({
      agent: 'reviewer@office'
    })
    expect(hubRoutineToLocal(routine({ kind: 'chat', chatId: 'c', peer: 'laptop' }), 'office', 'laptop').target).toEqual({
      kind: 'chat',
      chatId: 'c'
    })
    expect(hubRoutineToLocal(routine({ kind: 'chat', chatId: 'c' }), 'office', 'laptop').target).toEqual({
      kind: 'chat',
      chatId: 'c',
      peer: 'office'
    })
    for (const t of [
      { kind: 'new-chat', agent: 'coder', cwd: '/w' },
      { kind: 'chat', chatId: 'c' },
      { kind: 'chat', chatId: 'c', peer: 'office' }
    ] as Routine['target'][]) {
      const back = hubRoutineToLocal(localRoutineToHub(routine(t), 'office', 'laptop'), 'office', 'laptop')
      expect(back.target).toEqual(t)
    }
  })

  it('names the server a routine runs on', () => {
    expect(routinePeer(routine({ kind: 'new-chat', agent: 'coder@laptop', cwd: '/w' }))).toBe('laptop')
    expect(routinePeer(routine({ kind: 'chat', chatId: 'c', peer: 'laptop' }))).toBe('laptop')
    expect(routinePeer(routine({ kind: 'new-chat', agent: 'reviewer', cwd: '/w' }))).toBeNull()
  })

  it("drops a run's held webhook call when mapping, and checks a report's fields", () => {
    const run = hubRunToLocal(
      {
        id: 'x',
        routineId: 'r1',
        via: 'webhook',
        status: 'waiting',
        late: false,
        chatId: null,
        messageId: null,
        startedAt: 1,
        peer: 'laptop',
        call: { method: 'POST', query: {}, body: 1, receivedAt: 1 }
      },
      'office',
      'laptop'
    )
    expect(run.call).toBeUndefined()
    expect(run.peer).toBeUndefined()
    const ok = { v: 1, routineId: 'r1', runId: 'x', patch: { status: 'done', endedAt: 5, chatId: 'c-1' } }
    expect(checkHubRunReport(ok)).toEqual(ok)
    expect(checkHubRunReport({ ...ok, patch: { status: 'waiting' } })).toBeNull()
    expect(checkHubRunReport({ ...ok, patch: { peer: 'other' } })).toBeNull()
    expect(checkHubRunReport({ ...ok, patch: { status: 'nope' } })).toBeNull()
    expect(checkHubRunReport({ ...ok, extra: 1 })).toBeNull()
    expect(checkHubCallBody({ v: 1, method: 'runNow', args: ['r1'] }, HUB_ROUTINE_METHODS)).toEqual({
      v: 1,
      method: 'runNow',
      args: ['r1']
    })
    expect(checkHubCallBody({ v: 1, method: 'runNow', args: [] })).toBeNull()
  })
})

describe('hub workflows', () => {
  const pos = (id: string) => ({ id, handle: id, name: id, x: 0, y: 0 })
  const steps: Step[] = [
    { ...pos('t'), kind: 'trigger' },
    { ...pos('a'), kind: 'agent', agent: 'coder', cwd: '', prompt: 'p' },
    { ...pos('b'), kind: 'foreach', agent: 'reviewer@office', cwd: '', prompt: '{{item}}' } as Step,
    { ...pos('r'), kind: 'room', members: ['coder', 'reviewer@office'], role: '', cwd: '', prompt: 'p' } as Step
  ]
  const flow = { id: 'w', name: 'W', steps, edges: [] } as unknown as Workflow
  const agentsOf = (w: Workflow) => w.steps.map((s) => ('agent' in s ? s.agent : 'members' in s ? s.members : null))

  it("maps every step's agents both ways", () => {
    const there = localWorkflowToHub(flow, 'office', 'laptop')
    expect(agentsOf(there)).toEqual([null, 'coder@laptop', 'reviewer', ['coder@laptop', 'reviewer']])
    expect(agentsOf(hubWorkflowToLocal(there, 'office', 'laptop'))).toEqual(agentsOf(flow))
  })

  it("shows a slot's chat as the caller's own or the hub's, and never its job", () => {
    const run = {
      id: 'run',
      snapshot: { steps: localWorkflowToHub(flow, 'office', 'laptop').steps, edges: [] },
      visits: [
        { id: 'v1', stepId: 'a', status: 'done', chatId: 'c-l', peer: 'laptop' },
        { id: 'v2', stepId: 'a', status: 'running', peer: 'laptop', job: { agent: 'coder@laptop', cwd: '', title: 't', prompt: 'p' } },
        { id: 'v3', stepId: 'b', status: 'done', chatId: 'c-h', items: [{ id: 'i1', status: 'done', chatId: 'c-x', peer: 'other' }] }
      ]
    } as unknown as WorkflowRun
    const local = hubWorkflowRunToLocal(run, 'office', 'laptop')
    expect(local.visits[0]).toEqual({ id: 'v1', stepId: 'a', status: 'done', chatId: 'c-l' })
    expect(local.visits[1]).toEqual({ id: 'v2', stepId: 'a', status: 'running' })
    expect(local.visits[2]).toMatchObject({ chatId: 'c-h', peer: 'office', items: [{ chatId: 'c-x', peer: 'other' }] })
    expect(local.snapshot.steps.map((s) => ('agent' in s ? s.agent : null))).toEqual([null, 'coder', 'reviewer@office', null])
  })

  it('checks step refs and reports', () => {
    expect(checkHubStepRef({ v: 1, runId: 'r', slotId: 's' })).toEqual({ v: 1, runId: 'r', slotId: 's' })
    expect(checkHubStepRef({ v: 1, runId: 'r' })).toBeNull()
    const ok = { v: 1, runId: 'r', slotId: 's', chatId: 'c', messageId: 'm', costUsd: 0.5, end: { status: 'done', output: 'x' } }
    expect(checkHubStepReport(ok)).toEqual(ok)
    expect(checkHubStepReport({ ...ok, end: { status: 'failed', error: 'e' } })).toMatchObject({ end: { status: 'failed', error: 'e' } })
    expect(checkHubStepReport({ ...ok, end: { status: 'waiting' } })).toBeNull()
    expect(checkHubStepReport({ ...ok, end: { status: 'done', output: 'x'.repeat(50_001) } })).toBeNull()
    expect(checkHubStepReport({ ...ok, peer: 'x' })).toBeNull()
    expect(checkHubCallBody({ v: 1, method: 'run', args: ['w'] }, HUB_WORKFLOW_METHODS)).toMatchObject({ method: 'run' })
    expect(checkHubCallBody({ v: 1, method: 'runFromChat', args: [] }, HUB_WORKFLOW_METHODS)).toBeNull()
  })
})

describe('hub apps', () => {
  it("flips the app's chat server and maps its creator", () => {
    const pin = { title: 't', format: 'html' as const, code: 'x', chatId: 'c-l', createdBy: { chatId: 'c-l', agent: 'coder' } }
    expect(localPinToHub(pin, 'office', 'laptop')).toMatchObject({ peer: 'laptop', createdBy: { agent: 'coder@laptop' } })
    const app = {
      id: 'a',
      title: 't',
      format: 'html' as const,
      code: 'x',
      chatId: 'c-h',
      messageId: null,
      cwd: null,
      createdBy: { chatId: 'c-h', agent: 'helper' },
      trust: {},
      createdAt: 1,
      updatedAt: 1,
      lastOpenedAt: null
    }
    expect(hubAppToLocal(app, 'office', 'laptop')).toMatchObject({ peer: 'office', createdBy: { agent: 'helper@office' } })
    expect(hubAppToLocal({ ...app, peer: 'laptop' }, 'office', 'laptop').peer).toBeUndefined()
    // No chat: nobody's.
    expect(hubAppToLocal({ ...app, chatId: null, createdBy: undefined }, 'office', 'laptop').peer).toBeUndefined()
    expect(checkHubCallBody({ v: 1, method: 'dataTimes', args: [] }, HUB_MINIAPP_METHODS)).toMatchObject({ method: 'dataTimes' })
    expect(checkHubCallBody({ v: 1, method: 'renameAgent', args: [] }, HUB_MINIAPP_METHODS)).toBeNull()
  })
})
