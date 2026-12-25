import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LOCAL_TEXT } from '@zumibot/shared/localModels'
import { PRIVATE_REFUSAL } from '@zumibot/shared/privateChat'
import type { ChatItem, ChatPush } from '@zumibot/shared/types'
import { AttachmentStore } from '../../src/core/attachments/attachmentStore'
import { ChatService, type ChatServiceDeps, type LocalDefinition, type RunCostEvent } from '../../src/core/chat/chatService'
import type { RunOptions } from '../../src/core/chat/claudeRunner'
import type { ResultEvent } from '../../src/core/chat/streamParser'
import type { RunHandle, RunOutcome } from '../../src/core/engines/engine'
import { ChatStore } from '../../src/core/store/chatStore'

// A Local agent through ChatService and the real localEngine; only the CLI, the relay and the model server are stand-ins.

const MODEL = 'qwen3.5:4b'
const MCP = { name: 'b', command: '/bin/node', args: [], envVars: [], autoApprove: [], tools: [] }
let dir: string
let store: ChatStore
let pushes: ChatPush[]
let runs: (RunOptions & { settings: string })[]
let def: LocalDefinition | null
let engineNow: 'local' | 'claude'
let costs: RunCostEvent[]
let failure: 'unreachable' | 'server' | null
let play: (o: RunOptions, sent: object[]) => Promise<Partial<RunOutcome>>
const claudeRun = vi.fn()

const result = (isError = false): ResultEvent => ({
  kind: 'result',
  subtype: 'success',
  isError,
  numTurns: 1,
  sessionId: 'sess',
  denials: [],
  windows: {},
  uuid: 'u1',
  cost: { totalUsd: 3, models: { [MODEL]: { input: 7, output: 2, cacheRead: 0, cacheWrite: 0, costUsd: 3 } } }
})
const reply = async (o: RunOptions): Promise<Partial<RunOutcome>> => {
  o.onEvent({ kind: 'init', sessionId: 'sess' } as Parameters<RunOptions['onEvent']>[0])
  o.onEvent({ kind: 'entry', uuid: 'e1' })
  o.onEvent({ kind: 'assistantText', text: 'hello' })
  o.onEvent(result())
  return { result: result() }
}
const run = (o: RunOptions): RunHandle => {
  runs.push({ ...o, settings: readFileSync(o.args[o.args.indexOf('--settings') + 1]!, 'utf8') })
  const sent: object[] = []
  const done = play(o, sent).then((r) => ({
    exitCode: 0,
    signal: null,
    stderr: '',
    spawnError: null,
    result: null,
    stopped: false,
    ...r
  }))
  return { done, stop: () => {}, send: (m) => sent.push(m) > 0, steer: () => true }
}

const service = (over: Partial<ChatServiceDeps> = {}) => {
  let n = 0
  return new ChatService({
    store,
    files: new AttachmentStore(join(dir, 'files'), () => 'file'),
    locate: async () => '/bin/claude',
    run: (o) => {
      claudeRun(o)
      throw new Error('claude must not run for a Local agent')
    },
    push: (p) => pushes.push(p),
    now: () => 1000,
    newId: () => `x${++n}`,
    permissionMode: 'auto',
    disallowedToolsFor: () => [],
    engineOf: async () => engineNow,
    onRunCost: (e) => costs.push(e),
    todoTurns: { create: () => ({ args: ['--mcp-config', '{"mcpServers":{"zumibot_todos":{}}}'], env: {}, mcp: MCP, dispose() {} }) },
    vaultTurns: { create: () => ({ args: ['--mcp-config', '{"mcpServers":{"zumibot_vault":{}}}'], env: {}, mcp: MCP, dispose() {} }) },
    local: {
      locate: async () => '/bin/claude',
      ready: async () => ({ ok: true, address: 'http://127.0.0.1:11434', token: null, context: 32_000 }),
      relay: async () => ({ address: 'http://127.0.0.1:5000', secret: 's', failure: () => failure, close: async () => {} }),
      supports: async () => true,
      baseEnv: () => ({ PATH: '/bin' }),
      run,
      definitionOf: async () => def
    },
    ...over
  } as ChatServiceDeps)
}

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'local-chat-'))
  store = new ChatStore(dir)
  pushes = []
  runs = []
  costs = []
  failure = null
  engineNow = 'local'
  def = { description: 'd', body: 'You are Loc.', model: MODEL, tools: 'none', context: null }
  play = reply
  claudeRun.mockClear()
})
afterEach(() => fs.rm(dir, { recursive: true, force: true }))

const items = (id: string) => store.loadItems(id)
const texts = async (id: string, type: ChatItem['type']) =>
  (await items(id)).flatMap((i) => (i.type === type && 'text' in i ? [i.text] : []))
const argAfter = (flag: string, at = 0) => runs[at]!.args[runs[at]!.args.indexOf(flag) + 1]

describe('Local agents in ChatService', () => {
  it('marks the chat private before the message is stored and before the run', async () => {
    const chat = await store.create('loc', dir)
    let atRun: boolean | undefined
    play = async (o) => {
      atRun = (await store.get(chat.id))?.private
      return reply(o)
    }
    await service().send(chat.id, 'hi')
    expect(atRun).toBe(true)
    const mark = pushes.findIndex((p) => p.kind === 'meta' && p.meta.private === true)
    expect(mark).toBeGreaterThanOrEqual(0)
    expect(mark).toBeLessThan(pushes.findIndex((p) => p.kind === 'items'))
    expect(await texts(chat.id, 'assistant')).toEqual(['hello'])
    expect(await store.get(chat.id)).toMatchObject({ sessionId: 'sess', sessionEngine: 'local', private: true })
    expect(claudeRun).not.toHaveBeenCalled()
  })

  it('runs the agent file as it is, in manual mode, with nothing of ZumiBot’s bridges', async () => {
    const chat = await store.create('loc', dir)
    await service().send(chat.id, 'hi')
    expect(argAfter('--model')).toBe(MODEL)
    expect(argAfter('--permission-mode')).toBe('manual')
    expect(argAfter('--tools')).toBe('')
    expect(runs[0]!.args).not.toContain('--mcp-config')
    const system = runs[0]!.args.includes('--append-system-prompt') ? argAfter('--append-system-prompt') : ''
    expect(system).not.toMatch(/zumibot_|mini-app|whiteboard/i)
  })

  it('resumes its session on the next message, and an Edit forks it at the reply’s point', async () => {
    const chat = await store.create('loc', dir)
    const svc = service()
    await svc.send(chat.id, 'one')
    await svc.send(chat.id, 'two')
    expect(argAfter('--resume', 1)).toBe('sess')
    const second = (await items(chat.id)).filter((i) => i.type === 'user')[1]!
    await svc.rerun(chat.id, second.id, 'two again')
    expect(argAfter('--resume-session-at', 2)).toBe('e1')
    expect(runs[2]!.args).toContain('--fork-session')
  })

  it('an old Claude chat turns private and starts afresh from its history', async () => {
    const chat = await store.create('loc', dir)
    await store.saveItems(chat.id, [
      { type: 'user', id: 'u1', text: 'the old question', ts: 1 },
      { type: 'assistant', id: 'a1', text: 'the old answer', ts: 2 }
    ])
    await store.update(chat.id, { sessionId: 'claude-session' })
    await service().send(chat.id, 'next')
    expect(runs[0]!.args).not.toContain('--resume')
    expect(JSON.stringify(runs[0]!.stdin)).toContain('the old answer')
    expect((await store.get(chat.id))?.private).toBe(true)
  })

  it('the mark outlives the engine: the agent back on Claude gets no message', async () => {
    const chat = await store.create('loc', dir)
    const svc = service()
    await svc.send(chat.id, 'hi')
    engineNow = 'claude'
    await svc.send(chat.id, 'secret')
    expect(claudeRun).not.toHaveBeenCalled()
    expect(await texts(chat.id, 'error')).toEqual([PRIVATE_REFUSAL])
  })

  it('a card’s chat with tools gets the to-dos, and only those', async () => {
    def = { ...def!, tools: 'core' }
    const chat = await store.create('loc', dir)
    await store.update(chat.id, { task: { todoId: 't1' } } as never)
    await service().send(chat.id, 'hi')
    expect(argAfter('--mcp-config')).toContain('zumibot_todos')
    expect(runs[0]!.args.join(' ')).not.toContain('zumibot_vault')
    expect(argAfter('--tools')).toContain('Bash')
  })

  it('no vault key and no provider key of the user reaches the run', async () => {
    const chat = await store.create('loc', dir)
    await service({ vaultEnv: () => ({ env: { MY_KEY: 'k-secret' }, scrub: new Map([['k-secret', '[key]']]) }) }).send(chat.id, 'hi')
    expect(JSON.stringify(runs[0]!.env)).not.toContain('k-secret')
  })

  it('keeps the vault guard and the pause hook', async () => {
    const chat = await store.create('loc', dir)
    const pauseFlagOf = () => join(dir, 'flag')
    await service({
      vaultGuard: '{"permissions":{"deny":["Read(/vault.key)"]}}',
      pauseHook: { settings: '{"hooks":{"PreToolUse":[{"pause":1}]}}' },
      tmp: { ensure: async () => dir, pauseFlagOf }
    } as unknown as Partial<ChatServiceDeps>).send(chat.id, 'hi')
    expect(runs[0]!.settings).toContain('Read(/vault.key)')
    expect(runs[0]!.settings).toContain('PreToolUse')
    expect(runs[0]!.env).toMatchObject({ CLAUDE_CODE_TMPDIR: dir, ZUMIBOT_PAUSE_FILE: join(dir, 'flag') })
  })

  it('a server lost mid-reply keeps the text so far', async () => {
    failure = 'unreachable'
    play = async (o) => {
      o.onEvent({ kind: 'textDelta', text: 'half an ans' })
      o.onEvent({ kind: 'assistantText', text: 'API Error: 400 raw', synthetic: true })
      return { result: result(true), exitCode: 1, stderr: 'raw' }
    }
    const chat = await store.create('loc', dir)
    await service().send(chat.id, 'hi')
    expect(await texts(chat.id, 'assistant')).toEqual(['half an ans'])
    expect(await texts(chat.id, 'error')).toEqual([LOCAL_TEXT.unreachable])
  })

  it('any other failure shows our own text, never the CLI’s', async () => {
    play = async () => ({ exitCode: 1, stderr: 'raw CLI output' })
    const chat = await store.create('loc', dir)
    await service().send(chat.id, 'hi')
    expect(await texts(chat.id, 'error')).toEqual([LOCAL_TEXT.failed])
  })

  it('a Bash call waits on a card, with no risk hint asked for', async () => {
    const approvalRisk = vi.fn(async () => null)
    const chat = await store.create('loc', dir)
    const svc = service({ approvalRisk })
    play = async (o, sent) => {
      o.onEvent({
        kind: 'permissionRequest',
        requestId: 'r1',
        toolName: 'Bash',
        input: { command: 'ls' },
        description: null,
        reason: null,
        toolUseId: 't1'
      })
      await vi.waitFor(() => expect(sent.length).toBe(1))
      return reply(o)
    }
    const turn = svc.send(chat.id, 'hi')
    await vi.waitFor(() => expect(svc.isPending(chat.id, 'r1')).toBe(true))
    svc.answer(chat.id, 'r1', 'deny')
    await turn
    expect((await items(chat.id)).find((i) => i.type === 'approval')).toMatchObject({ status: 'denied' })
    expect(approvalRisk).not.toHaveBeenCalled()
  })

  it('usage gets the tokens and no price', async () => {
    const chat = await store.create('loc', dir)
    await service().send(chat.id, 'hi')
    expect(costs).toHaveLength(1)
    expect(costs[0]!.cost).toMatchObject({ totalUsd: 0, models: { [MODEL]: { input: 7, output: 2, costUsd: null } } })
  })

  it('with no local runs wired, or a file that is no longer Local, nothing runs', async () => {
    const a = await store.create('loc', dir)
    await service({ local: undefined }).send(a.id, 'hi')
    def = null
    const b = await store.create('loc', dir)
    await service().send(b.id, 'hi')
    expect(runs).toEqual([])
    expect(claudeRun).not.toHaveBeenCalled()
    expect(await texts(b.id, 'error')).toEqual([LOCAL_TEXT.failed])
  })
})
