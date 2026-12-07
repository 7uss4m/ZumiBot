import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FLEET_V } from '@zumibot/shared/fleet'
import type { InboxAnswer, WaitingEntry } from '../src/state/inbox'

// Each sample is typed with `satisfies`, so a required-field change breaks `npm run typecheck`; every optional field is
// filled, so the shape check below sees it. A shape another page would render or send wrongly is a FLEET_V bump.
const card = {
  kind: 'card',
  key: 'c1:i1',
  chatId: 'c1',
  item: {
    type: 'approval',
    id: 'i1',
    toolUseId: 'tu1',
    toolName: 'Bash',
    input: { command: 'ls' },
    description: 'List files',
    reason: 'Needs the shell',
    status: 'pending',
    answers: { 'Which?': ['a'] },
    feedback: 'note',
    ts: 10,
    agent: 'deployer',
    turn: 't1',
    risk: 'low',
    onceOnly: true,
    connector: { id: 'slack', tool: 'send_message', remember: true },
    end: { session: 's', at: 'a', engine: 'codex', agent: 'deployer', seen: null },
    sent: { session: 's', at: 'a', engine: 'codex' },
    memory: { saved: 1, updated: 2 },
    todos: { added: 1, ticked: [], unticked: [], removed: [], asked: [], review: true, commented: [] }
  },
  since: 10
} satisfies WaitingEntry

const handoff = {
  kind: 'handoff',
  key: 'c1:h1',
  chatId: 'c1',
  item: {
    type: 'browser-action',
    id: 'h1',
    ts: 11,
    agent: 'deployer',
    turn: 't1',
    surface: 'desktop',
    handoff: {
      id: 'h1',
      profileId: 'p1',
      generation: 'g1',
      chatId: 'c1',
      turnId: 't1',
      site: 'example.com',
      reason: 'Log in',
      createdAt: 11,
      agent: 'deployer',
      status: 'pending'
    }
  },
  since: 11
} satisfies WaitingEntry

const workflow = {
  kind: 'workflow',
  key: 'run:v1',
  approval: {
    workflowId: 'w1',
    workflowName: 'Deploy',
    runId: 'r1',
    visit: {
      id: 'v1',
      stepId: 's1',
      n: 1,
      status: 'waiting',
      input: 'in',
      inputs: [{ edgeId: 'e1', from: 's0', text: 'in' }],
      output: 'out',
      port: 'approved',
      reason: 'why',
      note: 'note',
      chatId: 'c1',
      messageId: 'm1',
      until: 20,
      missing: ['x'],
      error: 'err',
      paused: true,
      capPaused: true,
      resumes: 1,
      title: 'title',
      body: 'body',
      question: 'Ship it?',
      costUsd: 0.1,
      items: [
        {
          id: 'it1',
          n: 1,
          text: 'one',
          status: 'waiting',
          chatId: 'c1',
          messageId: 'm1',
          until: 20,
          paused: true,
          capPaused: true,
          resumes: 1
        }
      ],
      http: { method: 'GET', url: 'https://example.com', status: 200 },
      childRunId: 'r2',
      capped: true,
      startedAt: 12,
      endedAt: 13
    },
    step: { id: 's1', handle: 'ok', name: 'Approve', x: 0, y: 0, kind: 'approval', question: 'Ship it?', editable: true }
  },
  since: 12
} satisfies WaitingEntry

const todo = {
  kind: 'todo',
  key: 'todo:t1',
  item: {
    id: 't1',
    text: 'Do it',
    group: 'g',
    from: { chatId: 'c1', turn: 't1', itemId: 'i1', label: 'Chat', at: 1 },
    addedBy: 'user',
    done: { at: 2, by: 'user' },
    removed: { at: 3, by: 'user' },
    last: { action: 'added', by: 'user', at: 1 },
    rev: 1,
    updatedAt: 1,
    description: 'notes',
    files: [{ id: 'f1', name: 'a.png', mime: 'image/png', size: 1, kind: 'image' }],
    status: 'review',
    assignee: 'deployer',
    folder: '/tmp',
    task: { agent: 'deployer', chatId: 'c1', at: 1, review: { at: 2, summary: 'done' } },
    questions: [{ id: 'q1', text: 'Which?', options: ['a'], by: 'deployer', at: 8, answer: { text: 'a', at: 9 } }],
    attempts: {
      id: 'at1',
      at: 1,
      base: 'abc',
      folder: '/tmp',
      prompt: 'p',
      attempts: [{ n: 1, agent: 'deployer', engine: 'claude', chatId: 'c1' }],
      winner: 'c1',
      failed: [{ agent: 'other', why: 'no' }]
    },
    pr: { number: 1, url: 'https://example.com/pr/1', state: 'open', chatId: 'c1' },
    comments: [{ id: 'cm1', text: 'hi', by: 'user', at: 1, editedAt: 2, deletedAt: 3, replyTo: 'cm0', asked: ['deployer'], routing: true }]
  },
  since: 13
} satisfies WaitingEntry

const peerReply = {
  kind: 'peerReply',
  key: 'c1:r1',
  chatId: 'c1',
  item: { type: 'peerReply', id: 'r1', ts: 14, to: 'bob', text: 'The answer', state: 'pending', agent: 'reviewer' },
  since: 14
} satisfies WaitingEntry

const answers = [
  { kind: 'card', reply: 'allow-once' },
  { kind: 'card', reply: { answers: { 'Which?': ['a'], 'Why?': 'b' } } },
  { kind: 'card', reply: { plan: { approve: false, feedback: 'no' } } },
  { kind: 'handoff', decision: 'cancel' },
  { kind: 'workflow', ok: true, text: 't', note: 'n' },
  { kind: 'todo', answers: [{ id: 'q1', text: 'yes' }] },
  { kind: 'peerReply', send: true, text: 'edited' },
  { kind: 'peerReply', decline: true }
] satisfies InboxAnswer[]

const samples = { entries: [card, handoff, workflow, todo, peerReply], answers }

type Shape = string | Shape[] | { [k: string]: Shape }
/** Every key and the typeof of every value, recursively: values themselves do not matter, only what a page reads. */
function shapeOf(v: unknown): Shape {
  if (v === null) return 'null'
  if (Array.isArray(v)) return v.map(shapeOf)
  if (typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, shapeOf((v as Record<string, unknown>)[k])])
    )
  }
  return typeof v
}

describe('fleet shapes', () => {
  it(`match fixtures/fleet-v${FLEET_V}.json`, () => {
    const file = new URL(`./fixtures/fleet-v${FLEET_V}.json`, import.meta.url)
    if (!existsSync(file)) {
      throw new Error(
        `FLEET_V changed or the shapes changed: bump FLEET_V when an older page would render or send wrongly, then write fixtures/fleet-v${FLEET_V}.json`
      )
    }
    expect(shapeOf(samples)).toEqual(JSON.parse(readFileSync(file, 'utf8')))
  })
})
