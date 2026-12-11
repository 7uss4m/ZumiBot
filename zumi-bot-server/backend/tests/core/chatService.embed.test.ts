import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { EMBED_COPY } from '@zumibot/shared/embeds'
import { PLAN_TOOL } from '@zumibot/shared/plans'
import { QUESTION_TOOL } from '@zumibot/shared/questions'
import type { AuditRecord } from '@zumibot/shared/audit'
import type { ChatItem, ChatPush } from '@zumibot/shared/types'
import { AttachmentStore } from '../../src/core/attachments/attachmentStore'
import { AuditService } from '../../src/core/audit/auditService'
import { ChatService, type ChatServiceDeps } from '../../src/core/chat/chatService'
import type { RunHandle, RunOptions, RunOutcome } from '../../src/core/chat/claudeRunner'
import { denyResponse } from '../../src/core/chat/controlProtocol'
import type { RunEvent } from '../../src/core/chat/streamParser'
import type { EmbedRunSpec } from '../../src/core/embeds/embedRun'
import type { RunIsolation } from '../../src/core/isolation/isolationService'
import { ChatStore } from '../../src/core/store/chatStore'

const okResult: RunEvent = {
  kind: 'result',
  subtype: 'success',
  isError: false,
  numTurns: 1,
  sessionId: 's1',
  denials: [],
  windows: {},
  uuid: null,
  cost: null
}
const outcome = (o: Partial<RunOutcome> = {}): RunOutcome => ({
  exitCode: 0,
  signal: null,
  stderr: '',
  spawnError: null,
  result: okResult as RunOutcome['result'],
  stopped: false,
  ...o
})

interface Script {
  events?: RunEvent[]
  hang?: boolean
  ready?: () => void
  stopFinishes?: boolean // the run had already given its result when the stop reached it (the runner marks stopped, as it does between a result and the exit)
}

let dir: string
let folder: string
let store: ChatStore
let calls: RunOptions[]
let scripts: Script[]
let sent: object[]
let pushes: ChatPush[]
let records: Omit<AuditRecord, 'prev'>[]
let spec: EmbedRunSpec | null
let embedAsked: string[]
let n: number

const makeService = (extra: Partial<ChatServiceDeps> = {}) =>
  new ChatService({
    store,
    files: new AttachmentStore(join(dir, 'attachments'), () => 'unused'),
    locate: async () => '/bin/claude',
    run: (o) => {
      calls.push(o)
      const s = scripts.shift() ?? { events: [{ kind: 'init', sessionId: 's1' }, { kind: 'assistantText', text: 'hi' }, okResult] }
      let release: (o: RunOutcome) => void = () => {}
      const done = new Promise<RunOutcome>((resolve) => {
        release = resolve
        setImmediate(() => {
          s.events?.forEach((e) => o.onEvent(e))
          if (s.hang) s.ready?.()
          else resolve(outcome())
        })
      })
      return {
        stop: () =>
          release(s.stopFinishes ? outcome({ stopped: true }) : outcome({ exitCode: null, signal: 'SIGINT', result: null, stopped: true })),
        send: (m: object) => {
          sent.push(m)
          return true
        },
        done
      } as RunHandle
    },
    push: (p) => pushes.push(p),
    now: () => 1000 + n,
    newId: () => `x${++n}`,
    permissionMode: 'auto',
    disallowedToolsFor: () => ['Edit'],
    // The agent's own loadout: none of it may reach a visitor's run.
    agentRunConfig: async () => ({
      disallowedTools: ['mcp__own__tool'],
      extraArgs: ['--plugin-dir', '/own-plugin'],
      env: { OWN_ENV: '1' },
      dropped: [],
      connectorPrefixes: {},
      connectorsOff: []
    }),
    houseStyle: async () => true,
    embedRun: async (id) => {
      embedAsked.push(id)
      return spec
    },
    audit: new AuditService({
      machine: 'test0001',
      now: () => 1000 + n,
      newId: () => `a${++n}`,
      write: (r) => records.push(r)
    }),
    ...extra
  })

const hang = (events: RunEvent[]) => new Promise<void>((ready) => scripts.push({ hang: true, events, ready }))
const embedChat = () => store.create('helper', folder, { embed: { embedId: 'e1', visitorId: 'abcdEFGHijklMNOPqrstuv' } })
const request = (requestId: string, toolName: string, input: object = {}): RunEvent => ({
  kind: 'permissionRequest',
  requestId,
  toolName,
  input,
  description: null,
  reason: null,
  toolUseId: null
})

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-embed-svc-'))
  folder = join(dir, 'site')
  await fs.mkdir(folder)
  store = new ChatStore(join(dir, 'data'))
  calls = []
  scripts = []
  sent = []
  pushes = []
  records = []
  embedAsked = []
  n = 0
  spec = {
    agent: 'sales',
    folder,
    env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
    extraArgs: ['--allowedTools', 'Read', 'Grep', 'Glob', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}'],
    disallowedTools: ['Bash', 'Write'],
    appendSystemPrompt: 'EMBED PROMPT',
    turnMs: 120_000
  }
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

// Any item a person would have to answer: every kind but the turn's own text, tool rows, notices and errors.
const PLAIN = ['user', 'assistant', 'tool', 'thinking', 'notice', 'error']
const hasCard = async (chatId: string) => (await store.loadItems(chatId)).some((i) => !PLAIN.includes(i.type))

describe('ChatService: a website visitor turn', () => {
  it('runs on the embed spec alone: no loadout, no add-dir, no house style, manual mode, cwd = the folder', async () => {
    const c = await embedChat()
    const svc = makeService()
    await svc.send(c.id, 'where is the pricing page?')
    expect(embedAsked).toEqual([c.id])
    const o = calls[0]
    expect(o.cwd).toBe(folder)
    const a = o.args
    expect(a.slice(a.indexOf('--allowedTools'), a.indexOf('--allowedTools') + 4)).toEqual(['--allowedTools', 'Read', 'Grep', 'Glob'])
    expect(a).toContain('--strict-mcp-config')
    // The spec's denials first, then every claude.ai connector's: never the agent's own `Edit` or `mcp__own__tool`.
    const denied = a.slice(a.indexOf('--disallowedTools') + 1)
    expect(denied.slice(0, 2)).toEqual(['Bash', 'Write'])
    expect(denied).not.toContain('Edit')
    expect(a[a.indexOf('--append-system-prompt') + 1]).toBe('EMBED PROMPT')
    expect(a[a.indexOf('--permission-mode') + 1]).toBe('manual')
    expect(a).not.toContain('--add-dir')
    expect(a.join(' ')).not.toMatch(/mcp__zumibot|mcp__own|--plugin|dangerously|bypassPermissions|dontAsk/)
    expect(o.env?.OWN_ENV).toBeUndefined()
    expect(a.filter((x) => x === '--mcp-config')).toHaveLength(1) // only the empty one: no bridge adds a server
  })

  it("turns the project's auto memory off for a visitor's run only", async () => {
    const c = await embedChat()
    const plain = await store.create('helper', folder)
    const svc = makeService()
    await svc.send(c.id, 'hello')
    await svc.send(plain.id, 'hello')
    expect(calls[0].env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBe('1')
    expect(calls[1].env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY).toBeUndefined()
    // The plain chat still has the agent's own env, which the visitor's run does not.
    expect(calls[1].env?.OWN_ENV).toBe('1')
  })

  it("runs the embed's agent as of this turn, not the one the chat was made under", async () => {
    const c = await embedChat() // made for `helper`
    const svc = makeService()
    await svc.send(c.id, 'one')
    expect(calls[0].args[calls[0].args.indexOf('--agent') + 1]).toBe('sales')
    spec = { ...spec!, agent: 'support' } // the owner changed the embed's agent
    await svc.send(c.id, 'two')
    expect(calls[1].args[calls[1].args.indexOf('--agent') + 1]).toBe('support')
  })

  it('answers every tool request with a deny and no card, and the audit says why', async () => {
    const c = await embedChat()
    const svc = makeService()
    const up = hang([
      { kind: 'init', sessionId: 's1' },
      { kind: 'toolUse', id: 't1', name: 'Bash', input: { command: 'ls' } },
      { ...request('r1', 'Bash', { command: 'ls' }), toolUseId: 't1' } as RunEvent,
      request('r2', 'mcp__zumibot_todos__add', {}),
      request('r3', 'Read', { file_path: '/etc/passwd' })
    ])
    const done = svc.send(c.id, 'go')
    await up
    await new Promise((r) => setTimeout(r, 30))
    expect(sent).toEqual([
      denyResponse('r1', EMBED_COPY.denied),
      denyResponse('r2', EMBED_COPY.denied),
      denyResponse('r3', EMBED_COPY.denied)
    ])
    expect(await hasCard(c.id)).toBe(false)
    expect(pushes.flatMap((p) => (p.kind === 'items' ? p.items : []))).not.toContainEqual(expect.objectContaining({ type: 'approval' }))
    svc.stop(c.id)
    await done
    const denied = records.filter((r) => r.decision.kind === 'deniedByZumiBot')
    expect(denied.length).toBeGreaterThan(0)
    expect(denied.every((r) => r.decision.kind === 'deniedByZumiBot' && r.decision.why === 'embed')).toBe(true)
  })

  it('denies a question and a plan without any card either', async () => {
    const c = await embedChat()
    const svc = makeService()
    const up = hang([
      { kind: 'init', sessionId: 's1' },
      request('q1', QUESTION_TOOL, { questions: [{ question: 'Which?', header: 'H', options: [], multiSelect: false }] }),
      request('p1', PLAN_TOOL, { plan: 'do it' })
    ])
    const done = svc.send(c.id, 'go')
    await up
    await new Promise((r) => setTimeout(r, 30))
    expect(sent).toEqual([denyResponse('q1', EMBED_COPY.denied), denyResponse('p1', EMBED_COPY.denied)])
    expect(await hasCard(c.id)).toBe(false)
    svc.stop(c.id)
    await done
  })

  it('a plain chat in the same service still gets its approval card', async () => {
    const plain = await store.create('helper', folder)
    const svc = makeService()
    const up = hang([{ kind: 'init', sessionId: 's1' }, request('r1', 'Bash', { command: 'ls' })])
    const done = svc.send(plain.id, 'go')
    await up
    await new Promise((r) => setTimeout(r, 30))
    expect(sent).toEqual([])
    expect((await store.loadItems(plain.id)).some((i) => i.type === 'approval')).toBe(true)
    expect(embedAsked).toEqual([]) // a plain chat never asks for an embed spec
    svc.stop(plain.id)
    await done
  })

  it('asks for no acknowledge line for a visitor: that Haiku call would cost outside the embed cap', async () => {
    const acked: string[] = []
    const acknowledge: ChatServiceDeps['acknowledge'] = async (o) => (acked.push(o.chatId), 'On it.')
    const c = await embedChat()
    const plain = await store.create('helper', folder)
    const svc = makeService({ acknowledge })
    await svc.send(c.id, 'where is the pricing page?')
    await svc.send(plain.id, 'hello')
    await new Promise((r) => setTimeout(r, 30))
    expect(acked).toEqual([plain.id])
  })

  it('refuses before any spawn when the folder is gone', async () => {
    const c = await embedChat()
    spec = { ...spec!, folder: join(dir, 'gone') }
    await makeService().send(c.id, 'hi')
    expect(calls).toHaveLength(0)
    const items = await store.loadItems(c.id)
    expect(items.at(-1)).toMatchObject({ type: 'error', text: EMBED_COPY.error })
  })

  it('refuses when no spec comes back, or none can: an embed chat never runs as a plain one', async () => {
    const c = await embedChat()
    spec = null
    await makeService().send(c.id, 'hi')
    const bare = makeService({ embedRun: undefined })
    await bare.send(c.id, 'again')
    expect(calls).toHaveLength(0)
    const errors = (await store.loadItems(c.id)).filter((i) => i.type === 'error')
    expect(errors).toHaveLength(2)
    expect(errors.every((e) => e.type === 'error' && e.text === EMBED_COPY.error)).toBe(true)
  })

  it('stops a turn that runs past turnMs and shows the visitor the timeout copy', async () => {
    const c = await embedChat()
    spec = { ...spec!, turnMs: 40 }
    const svc = makeService()
    scripts.push({ hang: true, events: [{ kind: 'init', sessionId: 's1' }] })
    await svc.send(c.id, 'slow')
    const items = await store.loadItems(c.id)
    expect(items.at(-1)).toMatchObject({ type: 'error', text: EMBED_COPY.timeout })
    expect(items.some((i) => i.type === 'notice')).toBe(false)
    expect(svc.isRunning(c.id)).toBe(false)
  })

  it("a spend cap's stop ends the turn with the cap copy, never a Stop notice", async () => {
    const c = await embedChat()
    const svc = makeService()
    const started = hang([{ kind: 'init', sessionId: 's1' }])
    const done = svc.send(c.id, 'costly')
    await started
    svc.stopForEmbedCap(c.id)
    await done
    const items = await store.loadItems(c.id)
    expect(items.at(-1)).toMatchObject({ type: 'error', text: EMBED_COPY.cap })
    expect(items.some((i) => i.type === 'notice')).toBe(false)
    expect(svc.isRunning(c.id)).toBe(false)
  })

  it('a cap stop that lands after the reply finished keeps the answer: no cap error', async () => {
    const c = await embedChat()
    const svc = makeService()
    const started = new Promise<void>((ready) =>
      scripts.push({
        hang: true,
        stopFinishes: true,
        events: [
          { kind: 'init', sessionId: 's1' },
          { kind: 'assistantText', text: 'Good answer.' }
        ],
        ready
      })
    )
    const done = svc.send(c.id, 'costly')
    await started
    svc.stopForEmbedCap(c.id)
    await done
    const items = await store.loadItems(c.id)
    expect(items.some((i) => i.type === 'error')).toBe(false)
    expect(items.some((i) => i.type === 'assistant' && i.text === 'Good answer.')).toBe(true)
  })

  it("the owner's stop that lands after the reply finished keeps the answer and adds no Stop notice; one mid-reply does add it", async () => {
    const c = await embedChat()
    const svc = makeService()
    const done1 = new Promise<void>((ready) =>
      scripts.push({
        hang: true,
        stopFinishes: true,
        events: [
          { kind: 'init', sessionId: 's1' },
          { kind: 'assistantText', text: 'Complete answer.' }
        ],
        ready
      })
    )
    const turn1 = svc.send(c.id, 'one')
    await done1
    svc.stop(c.id)
    await turn1
    const first = await store.loadItems(c.id)
    expect(first.some((i) => i.type === 'notice')).toBe(false)
    expect(first.some((i) => i.type === 'assistant' && i.text === 'Complete answer.')).toBe(true)

    const done2 = new Promise<void>((ready) =>
      scripts.push({
        hang: true,
        events: [
          { kind: 'init', sessionId: 's1' },
          { kind: 'assistantText', text: 'Half an ans' }
        ],
        ready
      })
    )
    const turn2 = svc.send(c.id, 'two')
    await done2
    svc.stop(c.id)
    await turn2
    expect((await store.loadItems(c.id)).some((i) => i.type === 'notice' && i.kind === 'stopped')).toBe(true)
  })

  it('skips the OS sandbox of a Sandboxed agent (no Bash to hold), but keeps a Container agent in its container', async () => {
    const c = await embedChat()
    const asked: string[] = []
    const isolation = (level: 'sandbox' | 'container') => ({
      levelOf: () => level,
      runFor: async (): Promise<RunIsolation> => {
        asked.push(level)
        return level === 'sandbox' ? { level, refused: 'no sandbox here' } : { level, refused: 'no container here' }
      }
    })
    await makeService({ isolation: isolation('sandbox') }).send(c.id, 'one')
    expect(asked).toEqual([])
    expect(calls).toHaveLength(1) // the file guard alone holds it
    await makeService({ isolation: isolation('container') }).send(c.id, 'two')
    expect(asked).toEqual(['container'])
    expect(calls).toHaveLength(1) // refused where the container cannot run: never run outside it
  })
})

describe('ChatService: the owner jumping into a website chat', () => {
  const user = (id: string, text: string, by?: 'support'): Extract<ChatItem, { type: 'user' }> => ({
    type: 'user',
    id,
    text,
    ts: 5000,
    ...(by ? { by } : {})
  })

  it('stores user items in order with no turn, pushes them, and keeps the chat live', async () => {
    const c = await embedChat()
    const svc = makeService()
    await svc.addUserItems(c.id, [user('v1', 'hello?'), user('s1', 'a person here', 'support')])
    expect(calls).toHaveLength(0)
    expect((await store.loadItems(c.id)).map((i) => i.id)).toEqual(['v1', 's1'])
    const last = pushes.filter((p) => p.kind === 'items').at(-1)
    expect(last?.kind === 'items' && last.items.map((i) => i.id)).toEqual(['v1', 's1'])
    expect(pushes.some((p) => p.kind === 'meta')).toBe(true)
  })

  it('does not store an id twice', async () => {
    const c = await embedChat()
    const svc = makeService()
    await svc.addUserItems(c.id, [user('v1', 'hello?')])
    await svc.addUserItems(c.id, [user('v1', 'hello?'), user('v2', 'again')])
    expect((await store.loadItems(c.id)).map((i) => i.id)).toEqual(['v1', 'v2'])
  })

  it('waits for a running turn to end and lands after its items', async () => {
    const c = await embedChat()
    const svc = makeService()
    const up = hang([
      { kind: 'init', sessionId: 's1' },
      { kind: 'assistantText', text: 'working' }
    ])
    const turn = svc.send(c.id, 'first')
    await up
    let stored = false
    const add = svc.addUserItems(c.id, [user('s1', 'a person here', 'support')]).then(() => (stored = true))
    await new Promise((r) => setTimeout(r, 30))
    expect(stored).toBe(false)
    svc.stop(c.id)
    await turn
    await add
    const items = await store.loadItems(c.id)
    expect(items.at(-1)).toMatchObject({ id: 's1', by: 'support' })
    expect(items.filter((i) => i.type === 'user')).toHaveLength(2)
  })

  it('rejects an unknown chat', async () => {
    await expect(makeService().addUserItems('nope', [user('v1', 'x')])).rejects.toThrow(/not found/i)
  })

  it('a turn after the hand-back reads the support exchange first, and the bubble keeps the visitor text', async () => {
    const c = await embedChat()
    const svc = makeService()
    const note = 'Earlier, the support team said:\nSupport team: it is fixed'
    await svc.send(
      c.id,
      'thanks!',
      [],
      undefined,
      'm1',
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      note
    )
    expect(calls[0].stdin).toBe(`${note}\n\nThe visitor now writes:\nthanks!`)
    expect((await store.loadItems(c.id))[0]).toMatchObject({ type: 'user', id: 'm1', text: 'thanks!', handBack: note })
  })
})
