import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, promises as fs, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { capRefusal, engineCaps, isolationRefusal, todoRefusal } from '@zumibot/shared/engine'
import { ChatStore } from '../../src/core/store/chatStore'
import { AttachmentStore } from '../../src/core/attachments/attachmentStore'
import { SnapshotStore } from '../../src/core/files/snapshotStore'
import { ChatService, COMPACT_EMPTY, MODEL_REFUSED, NOTHING_TO_COMPACT, type ChatServiceDeps } from '../../src/core/chat/chatService'
import { startAcp, type AcpRunOptions } from '../../src/core/acp/acpRunner'
import { CHECK_FAILED_REASON, createAgyJudge } from '../../src/core/agy/autoJudge'
import { acpRecord, LaunchTrust } from '../../src/core/acp/launchTrust'
import { TODO_SYSTEM } from '../../src/core/todos/todoPrompt'
import { VAULT_SYSTEM } from '../../src/core/vault/vaultPrompt'
import { SCREEN_SYSTEM } from '../../src/core/screen/screenPrompt'
import { recallSystem } from '../../src/core/recall/recallPrompt'
import { RUN_SYSTEM } from '../../src/core/processes/processPrompt'
import { MINIAPP_SYSTEM } from '../../src/core/miniapps/miniAppPrompt'
import { WHITEBOARD_SYSTEM } from '@zumibot/shared/whiteboard'
import type { McpServerSpec } from '../../src/core/ipc/mcpSpec'
import { IsolationService } from '../../src/core/isolation/isolationService'
import { AuditService } from '../../src/core/audit/auditService'
import type { AuditRecord } from '@zumibot/shared/audit'
import { ACP_TEXT, type AcpLaunch } from '@zumibot/shared/acp'
import type { Provider } from '@zumibot/shared/engine'
import type { AgentRule, ChatItem, ChatPush } from '@zumibot/shared/types'

// ACP agents through ChatService, against the fake agent (fake-acp-agent.mjs) spawned by the real runner, as app.ts wires it:
// the base env under the run's own. See docs/architecture/protocol-engines.md.

const FAKE = fileURLToPath(new URL('../fixtures/fake-acp-agent.mjs', import.meta.url))
const BODY = 'You are the Gemini helper.'
const KEY = 'sk-fake-acp-key-0123456789'

let dir: string
let store: ChatStore
let files: AttachmentStore
let trust: LaunchTrust
let pushes: ChatPush[]
let acpCalls: AcpRunOptions[]
let n: number
let launch: AcpLaunch | null
let provider: Provider | null
let located: (command: string) => string | null
let script: Record<string, unknown>
let rules: {
  has(agent: string, key: string): boolean
  add(agent: string, rule: AgentRule): void
  cli(agent: string): string[]
  addCli(agent: string, rule: string): Promise<void>
  added: [string, AgentRule][]
}
let svc: ChatService
const claudeRun = vi.fn()

const logFile = () => join(dir, 'acp-log.jsonl')
const startFile = () => join(dir, 'acp-start.jsonl')
const lines = (p: string): any[] =>
  existsSync(p)
    ? readFileSync(p, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []
const methods = () =>
  lines(logFile())
    .filter((m) => typeof m.method === 'string')
    .map((m) => m.method as string)
// The fake's answers to its own requests, in order (a permission's selected option, an elicitation's action).
const answers = () =>
  lines(logFile())
    .filter((m) => m.method === undefined && m.result !== undefined)
    .map((m) => m.result)

// As app.ts does: the base env under the run's own.
const acpRun = (o: AcpRunOptions) => {
  acpCalls.push(o)
  writeFileSync(join(dir, 'acp-script.json'), JSON.stringify(script))
  const base = { ...process.env, FAKE_ACP_SCRIPT: join(dir, 'acp-script.json'), FAKE_ACP_LOG: logFile(), FAKE_ACP_START: startFile() }
  return startAcp({ ...o, env: { ...base, ...o.env }, killGraceMs: 200, killForceMs: 200 })
}

const makeService = (extra: Partial<ChatServiceDeps> = {}) =>
  new ChatService({
    store,
    files,
    locate: async () => '/bin/claude',
    run: (o) => {
      claudeRun(o)
      throw new Error('claude must not run for an ACP agent')
    },
    push: (p) => pushes.push(p),
    now: () => 1000 + n,
    newId: () => `x${++n}`,
    permissionMode: 'manual',
    disallowedToolsFor: () => [],
    agentRules: rules,
    engineOf: async (agent) => (agent === 'gem' ? 'acp' : 'claude'),
    acp: {
      definitionOf: async (agent) => (agent === 'gem' ? { provider, body: BODY, launch } : null),
      trust: (agent, l) => trust.check(agent, acpRecord(l)),
      locate: async (command) => located(command),
      run: acpRun
    },
    ...extra
  })

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-acp-svc-'))
  store = new ChatStore(dir)
  files = new AttachmentStore(join(dir, 'attachments'), () => 'unused')
  trust = new LaunchTrust(join(dir, 'data'))
  await trust.load()
  pushes = []
  acpCalls = []
  n = 0
  launch = { command: process.execPath, args: [FAKE], authEnv: [] }
  provider = 'acp'
  located = (command) => command
  script = { steps: [{ text: 'hello there' }] }
  claudeRun.mockClear()
  const stored = new Set<string>()
  rules = {
    added: [],
    cli: () => [],
    addCli: async () => {},
    has: (a, k) => stored.has(`${a}\n${k}`),
    add(a, r) {
      this.added.push([a, r])
      stored.add(`${a}\n${r.key}`)
    }
  }
  await trust.confirm('gem', acpRecord(launch))
  svc = makeService()
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const itemsOf = (id: string) => store.loadItems(id)
const kinds = (items: ChatItem[]) => items.map((i) => (i.type === 'notice' ? `notice:${i.kind}` : i.type))
const lastError = async (id: string) =>
  (await itemsOf(id)).filter((i): i is Extract<ChatItem, { type: 'error' }> => i.type === 'error').pop()
type Card = Extract<ChatItem, { type: 'approval' }>
// The newest pushed card of the chat, once one is pending.
const pendingCard = async (chatId: string): Promise<Card> => {
  let card: Card | undefined
  await vi.waitFor(
    () => {
      const p = [...pushes].reverse().find((x): x is Extract<ChatPush, { kind: 'items' }> => x.chatId === chatId && x.kind === 'items')
      card = p?.items.filter((i): i is Card => i.type === 'approval' && i.status === 'pending').pop()
      expect(card).toBeDefined()
    },
    { timeout: 10_000, interval: 20 }
  )
  return card!
}
const cards = async (chatId: string): Promise<Card[]> => (await itemsOf(chatId)).filter((i): i is Card => i.type === 'approval')

describe('ACP agents in ChatService', () => {
  it('stores a plain model id picked by hand, and refuses one that could not be an id', async () => {
    const c = await store.create('gem', dir)
    await expect(svc.setModel(c.id, 'has space')).rejects.toThrow(MODEL_REFUSED)
    await expect(svc.setModel(c.id, 'inherit')).rejects.toThrow(MODEL_REFUSED)
    expect((await store.get(c.id))?.model).toBeUndefined()
    await svc.setModel(c.id, 'gemini-2.5-pro')
    expect(await store.get(c.id)).toMatchObject({ model: 'gemini-2.5-pro', modelByHand: true })
    // Putting it back on the agent's own model is always allowed.
    await svc.setModel(c.id, null)
    expect((await store.get(c.id))?.model).toBeUndefined()
  })

  it('sets the hand-picked model on the session, stores what the session offers, and refuses a model it no longer lists', async () => {
    const modelOption = {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'gemini-2.5-flash',
      options: [
        { value: 'gemini-2.5-flash', name: 'Flash' },
        { value: 'gemini-2.5-pro', name: 'Pro' }
      ]
    }
    const thought = {
      id: 'thought_level',
      name: 'Thought',
      category: 'thought_level',
      type: 'select',
      currentValue: 'low',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' }
      ]
    }
    script = { newResult: { configOptions: [modelOption, thought] }, echoConfig: true, steps: [{ text: 'on pro' }] }
    const c = await store.create('gem', dir)
    await svc.setModel(c.id, 'gemini-2.5-pro')
    await svc.send(c.id, 'hi')
    const sent = lines(logFile()).filter((m) => m.method === 'session/set_config_option')
    expect(sent.map((m) => m.params)).toEqual([
      { sessionId: 'fake-session-1', configId: 'model', value: 'gemini-2.5-pro' },
      { sessionId: 'fake-session-1', configId: 'thought_level', value: 'medium' }
    ])
    expect(methods()).toContain('session/prompt')
    expect((await store.get(c.id))?.acpOffer).toEqual({
      models: [
        { id: 'gemini-2.5-flash', name: 'Flash' },
        { id: 'gemini-2.5-pro', name: 'Pro' }
      ],
      efforts: ['low', 'medium']
    })

    script = {
      newResult: { configOptions: [{ ...modelOption, options: [{ value: 'gemini-2.5-flash', name: 'Flash' }] }] },
      steps: [{ text: 'never' }]
    }
    const before = lines(logFile()).length
    await svc.send(c.id, 'again')
    const second = lines(logFile()).slice(before)
    expect((await lastError(c.id))?.text).toBe(ACP_TEXT.modelUnavailable('gemini-2.5-pro'))
    expect(second.some((m) => m.method === 'session/prompt')).toBe(false)
    expect(second.some((m) => m.method === 'session/set_model')).toBe(false)
    expect((await store.get(c.id))?.acpOffer).toEqual({
      models: [{ id: 'gemini-2.5-flash', name: 'Flash' }],
      efforts: []
    })
  }, 20_000)

  it("a send runs the ACP agent (never claude) on its file's launch and body, and records the session as acp", async () => {
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'hi')
    expect(claudeRun).not.toHaveBeenCalled()
    expect(acpCalls).toHaveLength(1)
    expect(acpCalls[0]).toMatchObject({
      bin: process.execPath,
      args: [FAKE],
      cwd: dir,
      start: { kind: 'new' },
      systemPrompt: `${BODY}\n\n${RUN_SYSTEM}\n\n${MINIAPP_SYSTEM}\n\n${WHITEBOARD_SYSTEM}`
    })
    expect(typeof acpCalls[0].requestTag).toBe('string')
    expect(methods()).toEqual(['initialize', 'session/new', 'session/prompt'])
    const items = await itemsOf(c.id)
    expect(kinds(items)).toEqual(['user', 'assistant'])
    expect(items[1]).toMatchObject({ type: 'assistant', text: 'hello there' })
    expect(await store.get(c.id)).toMatchObject({ sessionId: 'fake-session-1', sessionEngine: 'acp', inFlight: false })
    // No side questions for ACP: no base is kept.
    expect(svc.sideBase(c.id, 'gem')).toBeNull()
  }, 20_000)

  it('run paragraph reaches an ACP agent after its body', async () => {
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'hi')
    expect(acpCalls[0].systemPrompt).toBe([BODY, RUN_SYSTEM, MINIAPP_SYSTEM, WHITEBOARD_SYSTEM].join('\n\n'))
  }, 20_000)

  it('the next send resumes the session through the agent (load), with the same instructions', async () => {
    script = { initialize: { agentCapabilities: { loadSession: true } }, sessions: ['fake-session-1'], steps: [{ text: 'again' }] }
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'one')
    await svc.send(c.id, 'two')
    expect(acpCalls.map((o) => o.start)).toEqual([{ kind: 'new' }, { kind: 'resume', sessionId: 'fake-session-1' }])
    expect(methods()).toEqual(['initialize', 'session/new', 'session/prompt', 'initialize', 'session/load', 'session/prompt'])
    expect(acpCalls[1].systemPrompt).toBe(`${BODY}\n\n${RUN_SYSTEM}\n\n${MINIAPP_SYSTEM}\n\n${WHITEBOARD_SYSTEM}`)
    expect(kinds(await itemsOf(c.id))).toEqual(['user', 'assistant', 'user', 'assistant'])
  }, 20_000)

  it('a resume the agent cannot serve (missingSession) is followed by one reseed from the visible history', async () => {
    script = { initialize: { agentCapabilities: { loadSession: true } }, sessions: [], steps: [{ text: 'fresh' }] }
    const c = await store.create('gem', dir)
    await store.saveItems(c.id, [
      { type: 'user', id: 'u0', text: 'earlier question', ts: 1 },
      { type: 'assistant', id: 'a0', text: 'earlier answer', ts: 2 }
    ])
    await store.update(c.id, { sessionId: 'gone', sessionEngine: 'acp' })
    await svc.send(c.id, 'next')
    expect(acpCalls.map((o) => o.start)).toEqual([{ kind: 'resume', sessionId: 'gone' }, { kind: 'new' }])
    expect(methods()).toEqual(['initialize', 'session/load', 'initialize', 'session/new', 'session/prompt'])
    // The seed carries the visible history, and the expired notice says why.
    expect(JSON.stringify(acpCalls[1].prompt)).toContain('earlier answer')
    expect(kinds(await itemsOf(c.id))).toEqual(['user', 'assistant', 'user', 'notice:expired', 'assistant'])
    expect(await store.get(c.id)).toMatchObject({ sessionId: 'fake-session-1', sessionEngine: 'acp' })
  }, 20_000)

  it('an agent that resumes nothing reseeds every turn from the visible history, with no notice (a planned reseed)', async () => {
    script = { sessions: ['fake-session-1'], steps: [{ text: 'again' }] }
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'one')
    await svc.send(c.id, 'two')
    await svc.send(c.id, 'three')
    expect(acpCalls.map((o) => o.start.kind)).toEqual(['new', 'resume', 'new', 'resume', 'new'])
    // Each later turn is seeded with the chat so far.
    expect(JSON.stringify(acpCalls[4].prompt)).toContain('two')
    expect(kinds(await itemsOf(c.id))).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant'])
    expect(await store.get(c.id)).toMatchObject({ sessionId: 'fake-session-1', sessionEngine: 'acp' })
  }, 30_000)

  it('a session another engine made is never handed to the agent: the turn starts fresh', async () => {
    const c = await store.create('gem', dir)
    await store.update(c.id, { sessionId: 'claude-session' })
    await svc.send(c.id, 'hi')
    expect(acpCalls.map((o) => o.start)).toEqual([{ kind: 'new' }])
    expect(JSON.stringify(acpCalls)).not.toContain('claude-session')
  }, 20_000)

  describe("ZumiBot's MCP bridges on ACP runs", () => {
    it('passes to-do, vault, ask, browser, screen, recall, process and mini-app bridges over ACP stdio mcpServers, skips processes, and keeps ZUMIBOT_* and vault authEnv isolated', async () => {
      const spec = (name: string, key: string, fixedEnv: Record<string, string> = {}): McpServerSpec => ({
        name,
        command: process.execPath,
        args: [`/${name}.mjs`],
        passEnv: [`ZUMIBOT_${key}_CAPABILITY`, `ZUMIBOT_${key}_IPC`],
        fixedEnv
      })
      const made = {
        todo: vi.fn(),
        vault: vi.fn(),
        ask: vi.fn(),
        browser: vi.fn(),
        screen: vi.fn(),
        recall: vi.fn(),
        miniApp: vi.fn(),
        proc: vi.fn(),
        note: vi.fn()
      }
      launch = { command: process.execPath, args: [FAKE], authEnv: ['FAKE_ACP_KEY'] }
      await trust.confirm('gem', acpRecord(launch))
      svc = makeService({
        vaultEnv: () => ({
          env: { FAKE_ACP_KEY: KEY },
          scrub: new Map([[KEY, '[vault: Fake key]']])
        }),
        todoTurns: {
          create: (o) => {
            made.todo(o)
            return {
              mcp: spec('zumibot_todos', 'TODOS'),
              args: [],
              env: { ZUMIBOT_TODOS_CAPABILITY: 'cap-todo', ZUMIBOT_TODOS_IPC: '/tmp/t.sock' },
              dispose: () => {}
            }
          }
        },
        vaultTurns: {
          create: (o) => {
            made.vault(o)
            return {
              mcp: spec('zumibot_vault', 'VAULT'),
              args: [],
              env: { ZUMIBOT_VAULT_CAPABILITY: 'cap-vault', ZUMIBOT_VAULT_IPC: '/tmp/v.sock' },
              dispose: () => {}
            }
          }
        },
        askTurns: {
          create: (o) => {
            made.ask(o)
            return {
              mcp: spec('zumibot_agents', 'ASKS'),
              args: [],
              env: { ZUMIBOT_ASKS_CAPABILITY: 'cap-ask', ZUMIBOT_ASKS_IPC: '/tmp/a.sock' },
              dispose: () => {}
            }
          }
        },
        askRoster: async () => [{ name: 'b', description: 'x' }],
        browserTurns: {
          profileId: async () => 'p',
          create: async (o) => {
            made.browser(o)
            return {
              mcp: spec('zumibot_browser', 'BROWSER'),
              args: [],
              env: { ZUMIBOT_BROWSER_CAPABILITY: 'cap-browser', ZUMIBOT_BROWSER_IPC: '/tmp/b.sock' },
              prompt: 'Browser prompt',
              dispose: async () => {}
            }
          }
        },
        screenTurns: {
          create: (o) => {
            made.screen(o)
            return {
              mcp: spec('zumibot_screen', 'SCREEN'),
              args: [],
              env: { ZUMIBOT_SCREEN_CAPABILITY: 'cap-screen', ZUMIBOT_SCREEN_IPC: '/tmp/s.sock' },
              dispose: () => {}
            }
          }
        },
        recallTurns: {
          scopeOf: async () => 'agent',
          create: (o) => {
            made.recall(o)
            return {
              mcp: spec('zumibot_recall', 'RECALL'),
              args: [],
              env: { ZUMIBOT_RECALL_CAPABILITY: 'cap-recall', ZUMIBOT_RECALL_IPC: '/tmp/r.sock' },
              dispose: () => {}
            }
          }
        },
        miniAppTurns: {
          ownedAppIds: async () => new Set(),
          create: (o) => {
            made.miniApp(o)
            return {
              mcp: spec('zumibot_miniapps', 'MINIAPPS', o.readOnly ? { ZUMIBOT_MINIAPPS_READONLY: '1' } : {}),
              args: [],
              env: { ZUMIBOT_MINIAPPS_CAPABILITY: 'cap-mini', ZUMIBOT_MINIAPPS_IPC: '/tmp/m.sock' },
              dispose: () => {}
            }
          }
        },
        processTurns: {
          create: (o) => {
            made.proc(o)
            return {
              mcp: spec('zumibot_processes', 'PROCESSES'),
              args: [],
              env: { ZUMIBOT_PROCESSES_CAPABILITY: 'cap-proc', ZUMIBOT_PROCESSES_IPC: '/tmp/p.sock' },
              dispose: () => {}
            }
          }
        },
        todos: {
          note: async () => {
            made.note()
            return { text: 'BOARD NOTE', rev: 1 }
          },
          markSeen: async () => {},
          touch: () => null,
          settle: async () => {},
          endTurn: () => {}
        } as unknown as ChatServiceDeps['todos']
      })
      const c = await store.create('gem', dir)
      await svc.send(c.id, 'hi')
      for (const k of ['todo', 'vault', 'ask', 'browser', 'screen', 'recall', 'miniApp', 'note'] as const) {
        expect(made[k], k).toHaveBeenCalledTimes(1)
      }
      // An ACP agent may run a bridge tool without asking, so both hold their actions on the server until the user approves.
      expect(made.proc).toHaveBeenCalledWith(expect.objectContaining({ approve: expect.any(Function) }))
      expect(made.miniApp).toHaveBeenCalledWith(expect.objectContaining({ approve: expect.any(Function) }))
      expect(acpCalls[0].systemPrompt).toContain(TODO_SYSTEM)
      expect(acpCalls[0].systemPrompt).toContain(VAULT_SYSTEM)
      expect(acpCalls[0].systemPrompt).toContain(SCREEN_SYSTEM)
      expect(acpCalls[0].systemPrompt).toContain(recallSystem('agent'))
      expect(acpCalls[0].systemPrompt).toContain('Browser prompt')
      expect(JSON.stringify(acpCalls[0].prompt)).toContain('BOARD NOTE')
      const sessionNew = lines(logFile()).find((m) => m.method === 'session/new')
      expect(sessionNew.params.mcpServers.map((s: { name: string }) => s.name)).toEqual([
        'zumibot_browser',
        'zumibot_todos',
        'zumibot_vault',
        'zumibot_agents',
        'zumibot_screen',
        'zumibot_processes',
        'zumibot_recall',
        'zumibot_miniapps'
      ])
      expect(sessionNew.params.mcpServers.find((s: { name: string }) => s.name === 'zumibot_miniapps').env).toEqual([
        { name: 'ZUMIBOT_MINIAPPS_CAPABILITY', value: 'cap-mini' },
        { name: 'ZUMIBOT_MINIAPPS_IPC', value: '/tmp/m.sock' }
      ])
      // Vault authEnv keys never leak into any bridge's env.
      expect(JSON.stringify(sessionNew.params.mcpServers)).not.toContain(KEY)
      expect(JSON.stringify(sessionNew.params.mcpServers)).not.toContain('FAKE_ACP_KEY')
      // And no ZUMIBOT_* var enters the ACP agent process itself (only FAKE_ACP_KEY does).
      expect(lines(startFile())[0].envKeys.filter((k: string) => k.startsWith('ZUMIBOT_'))).toEqual([])
      expect(lines(startFile())[0].envKeys).toContain('FAKE_ACP_KEY')
    }, 20_000)

    it('Pause works for an ACP chat without a hook', async () => {
      const c = await store.create('gem', dir)
      expect(await svc.canPause(c.id)).toBe(true)
    })
  })

  describe('launch trust', () => {
    it('a launch never confirmed in Agent Studio is refused, and nothing is spawned', async () => {
      await trust.remove(['gem'])
      const c = await store.create('gem', dir)
      await svc.send(c.id, 'hi')
      expect(acpCalls).toHaveLength(0)
      expect(await lastError(c.id)).toMatchObject({ text: ACP_TEXT.untrusted })
      expect(await store.get(c.id)).toMatchObject({ inFlight: false })
    })

    it('a launch changed outside Agent Studio (the command, an argument or a sign-in key) is refused', async () => {
      const c = await store.create('gem', dir)
      for (const changed of [
        { command: '/tmp/other', args: [FAKE], authEnv: [] },
        { command: process.execPath, args: [FAKE, '--debug'], authEnv: [] },
        { command: process.execPath, args: [FAKE], authEnv: ['OTHER_KEY'] }
      ]) {
        launch = changed
        await svc.send(c.id, 'hi')
        expect(await lastError(c.id)).toMatchObject({ text: ACP_TEXT.untrusted })
      }
      expect(acpCalls).toHaveLength(0)
    })

    it('a file whose provider is no longer acp (edited after the engine was read) never runs the confirmed launch', async () => {
      const c = await store.create('gem', dir)
      for (const p of [null, 'codex', 'ag-ui'] as const) {
        provider = p
        await svc.send(c.id, 'hi')
        expect(await lastError(c.id)).toMatchObject({ text: ACP_TEXT.untrusted })
      }
      expect(acpCalls).toHaveLength(0)
    })

    it('a refused argument is refused even when confirmed', async () => {
      launch = { command: process.execPath, args: [FAKE, '--yolo'], authEnv: [] }
      await trust.confirm('gem', acpRecord(launch))
      const c = await store.create('gem', dir)
      await svc.send(c.id, 'hi')
      expect(acpCalls).toHaveLength(0)
      expect(await lastError(c.id)).toMatchObject({ text: ACP_TEXT.refusedArg('--yolo') })
    })

    it('a command not found names the command; an agent file with no launch says to set one', async () => {
      located = () => null
      const c = await store.create('gem', dir)
      await svc.send(c.id, 'hi')
      expect(await lastError(c.id)).toMatchObject({ text: ACP_TEXT.notFound(process.execPath) })
      located = (command) => command
      launch = null
      await svc.send(c.id, 'hi')
      expect(await lastError(c.id)).toMatchObject({ text: ACP_TEXT.noCommand })
      expect(acpCalls).toHaveLength(0)
    })

    it('the launch is read and checked again on each attempt: a reseed after an outside edit is refused', async () => {
      script = { initialize: { agentCapabilities: { loadSession: true } }, sessions: [], steps: [{ text: 'fresh' }] }
      const c = await store.create('gem', dir)
      await store.update(c.id, { sessionId: 'gone', sessionEngine: 'acp' })
      // The edit lands while the first attempt runs: its resume fails, and the reseed reads the file again.
      svc = makeService({
        acp: {
          definitionOf: async () => ({ provider, body: BODY, launch }),
          trust: (agent, l) => trust.check(agent, acpRecord(l)),
          locate: async (command) => command,
          run: (o) => {
            const h = acpRun(o)
            launch = { command: process.execPath, args: [FAKE, '--other'], authEnv: [] }
            return h
          }
        }
      })
      await svc.send(c.id, 'next')
      expect(acpCalls).toHaveLength(1)
      expect(await lastError(c.id)).toMatchObject({ text: ACP_TEXT.untrusted })
    }, 20_000)
  })

  describe('sign-in keys (authEnv)', () => {
    const vaultEnv = () => ({
      env: { FAKE_ACP_KEY: KEY, OTHER_KEY: 'other-secret-value' },
      scrub: new Map([
        [KEY, '[vault: Fake key]'],
        ['other-secret-value', '[vault: Other]']
      ])
    })

    it("a named key reaches the agent's env under its own name, no other granted key does, and its value is scrubbed", async () => {
      launch = { command: process.execPath, args: [FAKE], authEnv: ['FAKE_ACP_KEY'] }
      await trust.confirm('gem', acpRecord(launch))
      script = { steps: [{ text: `my key is ${KEY}.` }] }
      svc = makeService({ vaultEnv })
      const c = await store.create('gem', dir)
      await svc.send(c.id, 'hi')
      expect(acpCalls[0].env).toMatchObject({ FAKE_ACP_KEY: KEY })
      expect(acpCalls[0].env).not.toHaveProperty('OTHER_KEY')
      const keys: string[] = lines(startFile())[0].envKeys
      expect(keys).toContain('FAKE_ACP_KEY')
      expect(keys).not.toContain('OTHER_KEY')
      const items = await itemsOf(c.id)
      expect(items[1]).toMatchObject({ type: 'assistant', text: 'my key is [vault: Fake key].' })
      expect(JSON.stringify(items)).not.toContain(KEY)
      expect(JSON.stringify(pushes)).not.toContain(KEY)
    }, 20_000)

    it('without authEnv no granted key reaches the agent', async () => {
      svc = makeService({ vaultEnv })
      const c = await store.create('gem', dir)
      await svc.send(c.id, 'hi')
      expect(acpCalls[0].env).not.toHaveProperty('FAKE_ACP_KEY')
      expect(acpCalls[0].env).not.toHaveProperty('OTHER_KEY')
    }, 20_000)

    it('a named key that is not granted (or a Vault that cannot be opened) fails the send naming the env name, never a value', async () => {
      launch = { command: process.execPath, args: [FAKE], authEnv: ['MISSING_KEY'] }
      await trust.confirm('gem', acpRecord(launch))
      svc = makeService({ vaultEnv })
      const c = await store.create('gem', dir)
      await svc.send(c.id, 'hi')
      expect(acpCalls).toHaveLength(0)
      expect(await lastError(c.id)).toMatchObject({ text: ACP_TEXT.authEnvMissing('MISSING_KEY') })
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        svc = makeService({
          vaultEnv: () => {
            throw new Error('vault locked')
          }
        })
        launch = { command: process.execPath, args: [FAKE], authEnv: ['FAKE_ACP_KEY'] }
        await trust.confirm('gem', acpRecord(launch))
        await svc.send(c.id, 'hi')
        expect(acpCalls).toHaveLength(0)
        expect(await lastError(c.id)).toMatchObject({ text: ACP_TEXT.authEnvMissing('FAKE_ACP_KEY') })
      } finally {
        log.mockRestore()
      }
    })
  })

  describe('approval cards', () => {
    const permission = (toolCall: object) => ({ permission: { toolCall } })
    const READ = { toolCallId: 't1', kind: 'read', title: 'Read a.txt', locations: [{ path: 'a.txt' }] }

    it("a card goes through the agent's rules: Allow always for this agent auto-allows the next AcpRead, always with allow_once", async () => {
      script = { steps: [permission(READ), { text: 'read it' }] }
      const c = await store.create('gem', dir)
      const first = svc.send(c.id, 'read')
      const card = await pendingCard(c.id)
      expect(card).toMatchObject({ toolName: 'AcpRead', input: { paths: ['a.txt'] }, toolUseId: expect.stringMatching(/:t1$/) })
      expect(card.onceOnly).toBeUndefined()
      svc.answer(c.id, card.id, 'allow-agent')
      await first
      expect(rules.added).toEqual([['gem', { key: JSON.stringify(['AcpRead']), toolName: 'AcpRead', command: null }]])
      expect((await cards(c.id)).map((x) => x.status)).toEqual(['allowed-agent'])
      script = { steps: [permission({ ...READ, toolCallId: 't2', locations: [{ path: 'b.txt' }] }), { text: 'read it' }] }
      await svc.send(c.id, 'read again')
      expect((await cards(c.id)).map((x) => x.status)).toEqual(['allowed-agent', 'auto-allowed-agent'])
      // "Always" is ZumiBot's own rule: the agent is only ever told allow_once.
      expect(answers()).toEqual([
        { outcome: { outcome: 'selected', optionId: 'allow-once' } },
        { outcome: { outcome: 'selected', optionId: 'allow-once' } }
      ])
    }, 20_000)

    it('an unclassified call (AcpCall) is once-only: Allow always and Allow for this chat are kept as Allow once, and it asks again', async () => {
      const c = await store.create('gem', dir)
      for (const decision of ['allow-agent', 'allow-chat'] as const) {
        script = { steps: [permission({ toolCallId: `t-${decision}`, kind: 'think', title: 'Ponder' }), { text: 'done' }] }
        const turn = svc.send(c.id, 'go')
        const card = await pendingCard(c.id)
        expect(card).toMatchObject({ toolName: 'AcpCall', onceOnly: true })
        svc.answer(c.id, card.id, decision)
        await turn
      }
      expect(rules.added).toEqual([])
      expect((await cards(c.id)).map((x) => x.status)).toEqual(['allowed-once', 'allowed-once'])
    }, 20_000)

    it('an AcpCall never auto-allows, even with a rule for it already stored', async () => {
      rules.add('gem', { key: JSON.stringify(['AcpCall']), toolName: 'AcpCall', command: null })
      script = { steps: [permission({ toolCallId: 't9', kind: 'other', title: 'Something' }), { text: 'done' }] }
      const c = await store.create('gem', dir)
      const turn = svc.send(c.id, 'go')
      const card = await pendingCard(c.id)
      expect(card.onceOnly).toBe(true)
      svc.answer(c.id, card.id, 'deny')
      await turn
      expect((await cards(c.id)).map((x) => x.status)).toEqual(['denied'])
      expect(answers()).toEqual([{ outcome: { outcome: 'selected', optionId: 'reject-once' } }])
    }, 20_000)

    it('an AcpEdit inside the chat folder may be remembered; one whose path leaves it is once-only', async () => {
      let id = 0
      const edit = (path: string) =>
        permission({ toolCallId: `e${++id}`, kind: 'edit', title: 'Edit', content: [{ type: 'diff', path, oldText: 'a', newText: 'b' }] })
      script = { steps: [edit(join(dir, 'in.txt')), { text: 'ok' }] }
      const c = await store.create('gem', dir)
      let turn = svc.send(c.id, 'edit')
      let card = await pendingCard(c.id)
      expect(card.onceOnly).toBeUndefined()
      svc.answer(c.id, card.id, 'allow-agent')
      await turn
      // The rule holds for the next edit inside the folder...
      script = { steps: [edit(join(dir, 'in.txt')), { text: 'ok' }] }
      await svc.send(c.id, 'edit again')
      expect((await cards(c.id)).map((x) => x.status)).toEqual(['allowed-agent', 'auto-allowed-agent'])
      // ...but never for one outside it.
      script = { steps: [edit('/etc/hosts'), { text: 'ok' }] }
      turn = svc.send(c.id, 'edit outside')
      card = await pendingCard(c.id)
      expect(card).toMatchObject({ toolName: 'AcpEdit', onceOnly: true })
      svc.answer(c.id, card.id, 'deny')
      await turn
      expect((await cards(c.id)).map((x) => x.status)).toEqual(['allowed-agent', 'auto-allowed-agent', 'denied'])
    }, 30_000)

    it("the agent's prefix rules auto-allow a Bash call whose every part they cover; any other part still asks", async () => {
      rules.cli = () => ['Bash(git diff:*)', 'Bash(tail:*)']
      const run = (id: string, command: string) =>
        permission({ toolCallId: id, kind: 'execute', title: command, rawInput: { command } })
      script = { steps: [run('b1', "cd /tmp/review && git diff origin/master..HEAD -- 'dashboard/a b' | tail -n 5"), { text: 'ok' }] }
      const c = await store.create('gem', dir)
      await svc.send(c.id, 'diff')
      expect((await cards(c.id)).map((x) => x.status)).toEqual(['auto-allowed-agent'])
      script = { steps: [run('b2', 'git diff && git push'), { text: 'ok' }] }
      const turn = svc.send(c.id, 'push')
      const card = await pendingCard(c.id)
      expect(card).toMatchObject({ toolName: 'Bash', input: { command: 'git diff && git push' } })
      svc.answer(c.id, card.id, 'deny')
      await turn
      expect((await cards(c.id)).map((x) => x.status)).toEqual(['auto-allowed-agent', 'denied'])
      expect(answers()[0]).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
    }, 20_000)

    describe("Antigravity's Auto", () => {
      const run = (id: string, command: string) => permission({ toolCallId: id, kind: 'execute', title: command, rawInput: { command } })
      const native = () => ({
        locate: async () => process.execPath,
        definitionOf: async () => ({ body: BODY, model: null }),
        run: (o: AcpRunOptions) => acpRun({ ...o, bin: process.execPath, args: [FAKE] })
      })
      const judged = (
        permissionMode: 'auto' | 'manual',
        check: (chatId: string, call: unknown, signal: AbortSignal) => Promise<{ verdict: 'allow' | 'ask'; reason: string } | null> = vi.fn(
          async () => ({ verdict: 'allow' as const, reason: 'runs the tests' })
        )
      ) => {
        svc = makeService({ permissionMode, engineOf: async () => 'agy', agy: native(), agyJudge: createAgyJudge({ home: os.homedir(), check }) })
        return check
      }

      it('a read-only command runs with no card, marked auto-allowed with its reason', async () => {
        judged('auto')
        script = { steps: [run('j1', 'ls -la'), { text: 'ok' }] }
        const c = await store.create('gem', dir)
        await svc.send(c.id, 'list')
        expect((await cards(c.id)).map((x) => [x.status, x.autoReason])).toEqual([['auto-allowed-mode', 'read-only command']])
        expect(answers()[0]).toEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
      }, 20_000)

      it('a destructive command gets a card that says why', async () => {
        const check = judged('auto')
        script = { steps: [run('j2', 'rm -rf build'), { text: 'ok' }] }
        const c = await store.create('gem', dir)
        const turn = svc.send(c.id, 'clean')
        const card = await pendingCard(c.id)
        expect(card.autoReason).toBe('runs rm')
        svc.answer(c.id, card.id, 'deny')
        await turn
        expect(check).not.toHaveBeenCalled()
      }, 20_000)

      it('an unknown command goes to the check; a failed check is a card', async () => {
        const check = judged('auto', vi.fn(async () => null))
        script = { steps: [run('j3', 'npm test'), { text: 'ok' }] }
        const c = await store.create('gem', dir)
        const turn = svc.send(c.id, 'test')
        const card = await pendingCard(c.id)
        expect(card.autoReason).toBe(CHECK_FAILED_REASON)
        expect(check).toHaveBeenCalledTimes(1)
        svc.answer(c.id, card.id, 'deny')
        await turn
      }, 20_000)

      it('the check allowing it runs it with no card', async () => {
        judged('auto')
        script = { steps: [run('j4', 'npm test'), { text: 'ok' }] }
        const c = await store.create('gem', dir)
        await svc.send(c.id, 'test')
        expect((await cards(c.id)).map((x) => [x.status, x.autoReason])).toEqual([['auto-allowed-mode', 'runs the tests']])
      }, 20_000)

      it('neither the check nor the stored reason sees an API key', async () => {
        const KEY = 'sk-test-0123456789abcdef'
        const calls: unknown[] = []
        svc = makeService({
          permissionMode: 'auto',
          engineOf: async () => 'agy',
          agy: native(),
          vaultEnv: () => ({ env: {}, scrub: new Map([[KEY, '[vault: Token]']]) }),
          agyJudge: createAgyJudge({
            home: os.homedir(),
            check: async (_chatId, call) => {
              calls.push(call)
              return { verdict: 'allow', reason: `sends ${KEY}` }
            }
          })
        })
        script = { steps: [run('j11', `npm test --token=${KEY}`), run('j12', `echo x > /etc/${KEY}`), { text: 'ok' }] }
        const c = await store.create('gem', dir)
        const turn = svc.send(c.id, 'test')
        const card = await pendingCard(c.id)
        expect(card.autoReason).toBe('writes /etc/[vault: Token]')
        svc.answer(c.id, card.id, 'deny')
        await turn
        expect((await cards(c.id))[0]).toMatchObject({ status: 'auto-allowed-mode', autoReason: 'sends [vault: Token]' })
        expect(JSON.stringify(calls)).not.toContain(KEY)
        expect(calls).toHaveLength(1)
      }, 20_000)

      it('Ask permissions still asks, even for ls', async () => {
        const check = judged('manual')
        script = { steps: [run('j5', 'ls'), { text: 'ok' }] }
        const c = await store.create('gem', dir)
        const turn = svc.send(c.id, 'list')
        const card = await pendingCard(c.id)
        expect(card.autoReason).toBeUndefined()
        svc.answer(c.id, card.id, 'deny')
        await turn
        expect(check).not.toHaveBeenCalled()
      }, 20_000)

      it('Stop while the check runs aborts it: no card, no allow', async () => {
        let seen: AbortSignal | null = null
        judged(
          'auto',
          (_c, _call, signal) =>
            new Promise((resolve) => {
              seen = signal
              signal.addEventListener('abort', () => resolve({ verdict: 'allow', reason: 'too late' }))
            })
        )
        script = { steps: [run('j6', 'npm test'), { sleep: 30000 }] }
        const c = await store.create('gem', dir)
        const turn = svc.send(c.id, 'test')
        await vi.waitFor(() => expect(seen).not.toBeNull(), { timeout: 10_000, interval: 20 })
        svc.stop(c.id)
        await turn.catch(() => {})
        expect(seen!.aborted).toBe(true)
        expect(await cards(c.id)).toEqual([])
        expect(answers()).not.toContainEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
      }, 20_000)

      it('an allow the CLI cannot take any more leaves the row unanswered', async () => {
        // The CLI is gone by the time the verdict comes: every send fails.
        svc = makeService({
          permissionMode: 'auto',
          engineOf: async () => 'agy',
          agy: {
            ...native(),
            run: (o: AcpRunOptions) => ({ ...acpRun({ ...o, bin: process.execPath, args: [FAKE] }), send: () => false })
          },
          agyJudge: createAgyJudge({ home: os.homedir(), check: async () => null })
        })
        script = { steps: [run('j8', 'ls'), { sleep: 30000 }] }
        const c = await store.create('gem', dir)
        const turn = svc.send(c.id, 'list')
        await vi.waitFor(
          () => {
            const p = [...pushes].reverse().find((x): x is Extract<ChatPush, { kind: 'items' }> => x.chatId === c.id && x.kind === 'items')
            expect(p?.items.some((i) => i.type === 'approval')).toBe(true)
          },
          { timeout: 10_000, interval: 20 }
        )
        svc.stop(c.id)
        await turn.catch(() => {})
        expect((await cards(c.id)).map((x) => [x.status, x.autoReason])).toEqual([['unanswered', 'read-only command']])
        expect(answers()).not.toContainEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
      }, 20_000)

      it('a judged card gets the risk hint like any waiting card', async () => {
        const approvalRisk = vi.fn(async () => 'high' as const)
        svc = makeService({
          permissionMode: 'auto',
          engineOf: async () => 'agy',
          agy: native(),
          agyJudge: createAgyJudge({ home: os.homedir(), check: async () => null }),
          approvalRisk
        })
        script = { steps: [run('j9', 'rm -rf build'), { text: 'ok' }] }
        const c = await store.create('gem', dir)
        const turn = svc.send(c.id, 'clean')
        await vi.waitFor(
          () => {
            const p = [...pushes].reverse().find((x): x is Extract<ChatPush, { kind: 'items' }> => x.chatId === c.id && x.kind === 'items')
            expect(p?.items.find((i): i is Card => i.type === 'approval')?.risk).toBe('high')
          },
          { timeout: 10_000, interval: 20 }
        )
        expect(approvalRisk).toHaveBeenCalledTimes(1)
        const card = await pendingCard(c.id)
        expect(card.autoReason).toBe('runs rm')
        svc.answer(c.id, card.id, 'deny')
        await turn
      }, 20_000)

      it('a throw while placing a judged card still leaves the card waiting, never a held request', async () => {
        let thrown = false
        svc = makeService({
          permissionMode: 'auto',
          engineOf: async () => 'agy',
          agy: native(),
          agyJudge: createAgyJudge({ home: os.homedir(), check: async () => null }),
          push: (p) => {
            if (!thrown && p.kind === 'items' && p.items.some((i) => i.type === 'approval' && i.status === 'pending')) {
              thrown = true
              throw new Error('push failed')
            }
            pushes.push(p)
          }
        })
        script = { steps: [run('j10', 'rm -rf build'), { text: 'ok' }] }
        const c = await store.create('gem', dir)
        const turn = svc.send(c.id, 'clean')
        const card = await pendingCard(c.id)
        expect(thrown).toBe(true)
        expect(card.autoReason).toBe('runs rm')
        svc.answer(c.id, card.id, 'deny')
        await turn
        expect((await cards(c.id)).map((x) => x.status)).toEqual(['denied'])
      }, 20_000)

      it('a pause while the check runs aborts it: the request is denied, never allowed', async () => {
        // The verdict lands right after the pause, before the run has ended: it must not be acted on.
        let seen: AbortSignal | null = null
        let release: (v: { verdict: 'allow'; reason: string }) => void = () => {}
        judged(
          'auto',
          (_c, _call, signal) =>
            new Promise((resolve) => {
              seen = signal
              release = resolve
            })
        )
        script = { steps: [run('j7', 'npm test'), { sleep: 30000 }] }
        const c = await store.create('gem', dir)
        const turn = svc.send(c.id, 'test')
        await vi.waitFor(() => expect(seen).not.toBeNull(), { timeout: 10_000, interval: 20 })
        await store.patchInPlace(c.id, () => ({ pause: 'pausing', held: true }))
        await svc.setPauseFlag(c.id, true)
        release({ verdict: 'allow', reason: 'too late' })
        await turn
        expect(seen!.aborted).toBe(true)
        expect((await cards(c.id)).filter((x) => x.status === 'auto-allowed-mode')).toEqual([])
        expect(answers()).not.toContainEqual({ outcome: { outcome: 'selected', optionId: 'allow-once' } })
      }, 20_000)
    })
  })

  it("an agent that reuses a tool call id (and its plan ids) in a later turn never touches the earlier turn's rows", async () => {
    const turn = (result: string) => ({
      steps: [
        { update: { sessionUpdate: 'plan', entries: [{ content: `Plan for ${result}`, status: 'pending', priority: 'high' }] } },
        { toolCall: { toolCallId: 'same', kind: 'read', title: 'Read a', locations: [{ path: 'a.txt' }], status: 'in_progress' } },
        { permission: { toolCall: { toolCallId: 'same' } } },
        {
          toolUpdate: { toolCallId: 'same', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: result } }] }
        },
        { text: 'done' }
      ]
    })
    const c = await store.create('gem', dir)
    for (const result of ['first result', 'second result']) {
      script = turn(result)
      const sending = svc.send(c.id, 'read')
      const card = await pendingCard(c.id)
      svc.answer(c.id, card.id, 'allow-once')
      await sending
    }
    const items = await itemsOf(c.id)
    // The fake resumes no session, so the second turn is a (planned, unnoticed) reseed: a new session, whose ids count from
    // the start again.
    expect(items.map((i) => (i.type === 'tool' ? `tool:${i.name}` : i.type === 'notice' ? `notice:${i.kind}` : i.type))).toEqual([
      'user',
      'tool:Plan',
      'tool:AcpRead',
      'approval',
      'assistant',
      'user',
      'tool:Plan',
      'tool:AcpRead',
      'approval',
      'assistant'
    ])
    const tools = items.filter((i): i is Extract<ChatItem, { type: 'tool' }> => i.type === 'tool')
    expect(new Set(tools.map((t) => t.id)).size).toBe(4)
    // Each turn keeps its own plan and its own result.
    expect(tools.map((t) => t.result)).toEqual([
      expect.stringContaining('Plan for first result'),
      'first result',
      expect.stringContaining('Plan for second result'),
      'second result'
    ])
    // Each card sits right after its own turn's row and names it.
    const reads = items.flatMap((i, at) => (i.type === 'tool' && i.name === 'AcpRead' ? [at] : []))
    for (const at of reads) expect(items[at + 1]).toMatchObject({ type: 'approval', toolUseId: items[at].id, status: 'allowed-once' })
  }, 30_000)

  it('a move is once-only even inside the chat folder, and even with an AcpEdit rule stored', async () => {
    rules.add('gem', { key: JSON.stringify(['AcpEdit']), toolName: 'AcpEdit', command: null })
    script = {
      steps: [
        {
          permission: {
            toolCall: {
              toolCallId: 'm1',
              kind: 'move',
              title: 'Move',
              locations: [{ path: join(dir, 'a.txt') }],
              rawInput: { destination: '/etc/x' }
            }
          }
        },
        { text: 'ok' }
      ]
    }
    const c = await store.create('gem', dir)
    const turn = svc.send(c.id, 'move')
    const card = await pendingCard(c.id)
    expect(card).toMatchObject({ toolName: 'AcpEdit', onceOnly: true, input: { move: true } })
    svc.answer(c.id, card.id, 'allow-chat')
    await turn
    expect((await cards(c.id)).map((x) => x.status)).toEqual(['allowed-once'])
  }, 20_000)

  it("in a task chat the agent's question (an elicitation) is declined, with no card", async () => {
    script = {
      steps: [
        {
          elicitation: {
            message: 'Pick',
            requestedSchema: { type: 'object', properties: { color: { type: 'string', enum: ['red', 'blue'] } } }
          }
        },
        { text: 'ok' }
      ]
    }
    const c = await store.create('gem', dir)
    await store.update(c.id, { task: { todoId: 't1' } })
    await svc.send(c.id, 'go')
    expect(answers()).toEqual([{ action: 'decline' }])
    expect(await cards(c.id)).toEqual([])
  }, 20_000)

  it("in an A→B chat (another agent asked) the agent's question is declined, with no card, and the asked system text reaches it", async () => {
    script = {
      steps: [
        {
          elicitation: {
            message: 'Pick',
            requestedSchema: { type: 'object', properties: { color: { type: 'string', enum: ['red', 'blue'] } } }
          }
        },
        { text: 'here is my answer' }
      ]
    }
    const c = await store.create('gem', dir)
    await store.update(c.id, { asked: { by: 'boss', from: 'parent-chat', fromTitle: 'Plans', chain: [] } })
    const out = await svc.runAsked(c.id, {
      from: 'boss',
      message: 'which colour?',
      chain: [],
      parent: 'parent-chat',
      signal: new AbortController().signal
    })
    expect(out.kind).toBe('ok')
    expect(answers()).toEqual([{ action: 'decline' }])
    expect(await cards(c.id)).toEqual([])
    expect(acpCalls[0].systemPrompt).toContain('You are being asked by the agent @boss')
  }, 20_000)

  it("an edit's diff lands on its tool row as an exact file change", async () => {
    const path = join(dir, 'f.txt')
    script = {
      steps: [
        {
          toolCall: {
            toolCallId: 'e1',
            kind: 'edit',
            title: 'Edit f.txt',
            status: 'in_progress',
            content: [{ type: 'diff', path, oldText: 'old\n', newText: 'new\n' }]
          }
        },
        { toolUpdate: { toolCallId: 'e1', status: 'completed' } },
        { text: 'edited' }
      ]
    }
    // What the agent's edit left on disk: the diff's new text is the whole file.
    writeFileSync(path, 'new\n')
    const snapshots = new SnapshotStore(join(dir, 'snaps'))
    svc = makeService({ snapshots, readFile: async (p) => fs.readFile(p) })
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'edit')
    const tool = (await itemsOf(c.id)).find((i): i is Extract<ChatItem, { type: 'tool' }> => i.type === 'tool')!
    expect(tool).toMatchObject({ id: expect.stringMatching(/:e1$/), name: 'AcpEdit', isError: false })
    expect(tool.changes).toHaveLength(1)
    expect(tool.changes![0]).toMatchObject({ path, op: 'update' })
    expect(await snapshots.read(c.id, tool.changes![0].before!)).toBe('old\n')
    expect(await snapshots.read(c.id, tool.changes![0].after!)).toBe('new\n')
  }, 20_000)

  it('a call whose input arrives late (as claude-agent-acp sends it) is stored as Bash {command}, its card right after the row', async () => {
    script = {
      steps: [
        { toolCall: { toolCallId: 'b1', kind: 'execute', title: 'Terminal', status: 'pending', rawInput: {} } },
        { permission: { toolCall: { toolCallId: 'b1', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } } } },
        { toolUpdate: { toolCallId: 'b1', rawInput: { command: 'ls', description: 'List files' } } },
        { toolUpdate: { toolCallId: 'b1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'f.txt' } }] } },
        { text: 'listed' }
      ]
    }
    const c = await store.create('gem', dir)
    const turn = svc.send(c.id, 'list')
    const card = await pendingCard(c.id)
    expect(card).toMatchObject({ toolName: 'Bash', input: { command: 'ls' } })
    svc.answer(c.id, card.id, 'allow-once')
    await turn
    const items = await itemsOf(c.id)
    expect(kinds(items)).toEqual(['user', 'tool', 'approval', 'assistant'])
    expect(items[1]).toMatchObject({
      type: 'tool',
      id: expect.stringMatching(/:b1$/),
      name: 'Bash',
      input: { command: 'ls' },
      result: 'f.txt',
      isError: false
    })
    expect(items[2]).toMatchObject({ type: 'approval', toolUseId: items[1].id, status: 'allowed-once' })
  }, 20_000)
})

describe('isolation and the audit log for an ACP agent', () => {
  const isoService = async (level: 'sandbox' | 'container') => {
    const iso = new IsolationService({
      file: join(dir, 'audit', 'isolation.json'),
      home: dir,
      dataDir: join(dir, 'data'),
      keyDir: join(dir, 'key'),
      pathEnv: async () => '',
      fileHook: null,
      checkSupport: async () => ({ available: true })
    })
    await iso.start()
    await iso.set('gem', { level, write: [], read: [], network: [], webSearch: false, autoBash: false })
    return iso
  }

  it('an ACP agent set to Sandboxed or Container (it was a Claude agent then) is refused with a fixed line, never run as Off', async () => {
    for (const level of ['sandbox', 'container'] as const) {
      svc = makeService({ isolation: await isoService(level) })
      const c = await store.create('gem', dir)
      await svc.send(c.id, 'hi')
      expect(acpCalls).toHaveLength(0)
      expect(await lastError(c.id)).toMatchObject({ text: isolationRefusal('acp', level) })
    }
  })

  it('the belt: a level the isolation service let through for an ACP run is still refused before anything spawns', async () => {
    svc = makeService({ isolation: { levelOf: () => 'sandbox', runFor: async () => ({ level: 'sandbox', settings: '{}', network: [] }) } })
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'hi')
    expect(acpCalls).toHaveLength(0)
    expect(await lastError(c.id)).toMatchObject({ text: isolationRefusal('acp', 'sandbox') })
  })

  it("an ACP agent's call is audited like Claude's: its card's answer, under engine acp", async () => {
    const records: Omit<AuditRecord, 'prev'>[] = []
    svc = makeService({
      audit: new AuditService({
        machine: 'm1',
        now: () => 1,
        newId: () => `r${records.length}`,
        write: (r) => {
          records.push(r)
        }
      })
    })
    script = {
      steps: [
        { permission: { toolCall: { toolCallId: 'b1', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } } } },
        { text: 'listed' }
      ]
    }
    const c = await store.create('gem', dir)
    const turn = svc.send(c.id, 'list')
    const card = await pendingCard(c.id)
    svc.answer(c.id, card.id, 'allow-once')
    await turn
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({
      engine: 'acp',
      agent: 'gem',
      tool: 'Bash',
      decision: { kind: 'approvedByUser', scope: 'once' },
      isolation: 'off'
    })
  }, 20_000)
})

describe('/todo on ACP chats and when bridges are off', () => {
  const refusal = todoRefusal('acp', 'gem')
  const bridgesOff = () => makeService({ caps: (e) => ({ ...engineCaps(e), ...(e === 'acp' ? { bridges: false } : {}) }) })
  const history = async (id: string) => {
    await store.saveItems(id, [
      { type: 'user', id: 'u1', text: '/todo plan the day', ts: 1, todo: true },
      { type: 'assistant', id: 'a1', text: 'ok', ts: 2 }
    ] as ChatItem[])
  }

  it('allows /todo sends, commands that make to-dos and resends on an ACP chat now that bridges are on', async () => {
    const c = await store.create('gem', dir)
    await svc.send(c.id, '/todo plan', [], undefined, undefined, undefined, true)
    await svc.send(c.id, '/day', [], undefined, undefined, { agent: 'gem', name: 'day', prompt: 'Plan the day', todos: true })
    expect(acpCalls.filter((x) => x.start.kind === 'new')).toHaveLength(2)
    expect(JSON.stringify(acpCalls[0].prompt)).toContain('zumibot_todos')
    expect((await itemsOf(c.id)).some((i) => i.type === 'error' && i.text.includes(refusal))).toBe(false)
    const userId = (await itemsOf(c.id)).find((i) => i.type === 'user')!.id
    await svc.rerun(c.id, userId, null)
    expect(acpCalls.filter((x) => x.start.kind === 'new')).toHaveLength(3)
    expect((await itemsOf(c.id)).some((i) => i.type === 'error' && i.text.includes(refusal))).toBe(false)
  }, 30_000)

  it("when bridges is off, a resend of a /todo message is refused before any run, as the turn's error, and the chat keeps its items", async () => {
    svc = bridgesOff()
    const c = await store.create('gem', dir)
    await history(c.id)
    await svc.rerun(c.id, 'u1', null)
    expect(acpCalls).toHaveLength(0)
    expect(claudeRun).not.toHaveBeenCalled()
    expect((await lastError(c.id))?.text).toContain(refusal)
    expect(kinds(await itemsOf(c.id))).toEqual(['user', 'assistant', 'error'])
    expect((await store.get(c.id))?.inFlight).toBe(false)
  })

  it('when bridges is off, a send with the flag or a to-do command is refused, while a plain message still runs', async () => {
    svc = bridgesOff()
    const c = await store.create('gem', dir)
    await svc.send(c.id, '/todo plan', [], undefined, undefined, undefined, true)
    await svc.send(c.id, '/day', [], undefined, undefined, { agent: 'gem', name: 'day', prompt: 'Plan the day', todos: true })
    expect(acpCalls).toHaveLength(0)
    expect((await itemsOf(c.id)).filter((i) => i.type === 'error').map((i) => (i as { text: string }).text)).toEqual([refusal, refusal])
    expect((await itemsOf(c.id)).some((i) => i.type === 'user')).toBe(false)
    await svc.send(c.id, 'hi')
    await svc.send(c.id, '/check', [], undefined, undefined, { agent: 'gem', name: 'check', prompt: 'Check it' })
    expect(acpCalls.length).toBeGreaterThan(0)
  }, 20_000)
})

/** A session that offers a plan mode, which Compact asks for. */
const PLAN_MODES = {
  currentModeId: 'default',
  availableModes: [
    { id: 'default', name: 'Default' },
    { id: 'plan', name: 'Plan' }
  ]
}
describe('Compact on ACP chats', () => {
  it('runs a summary turn on a fresh session, rejects permissions & elicitations, keeps authEnv, stores summary, and seeds the next session silently', async () => {
    launch = { command: process.execPath, args: [FAKE], authEnv: ['ACP_KEY'] }
    await trust.confirm('gem', acpRecord(launch))
    svc = makeService({
      vaultEnv: () => ({
        env: { ACP_KEY: KEY, OTHER_KEY: 'other-secret' },
        scrub: new Map([
          [KEY, '[vault: ACP]'],
          ['other-secret', '[vault: Other]']
        ])
      })
    })
    script = {
      sessionId: 'acp-s1',
      sessions: ['acp-s1'],
      initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } },
      steps: [{ usage: { used: 42_000, size: 128_000 } }, { text: 'first reply' }]
    }
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'discuss architecture')
    const itemsBefore = await itemsOf(c.id)
    expect((await store.get(c.id))?.context).toMatchObject({ used: 42_000, window: 128_000 })

    // Compact: agent tries a tool permission AND an elicitation AND emits a usage_update — all guarded/suppressed.
    script = {
      newResult: { modes: PLAN_MODES },
      sessionId: 'acp-s1',
      sessions: ['acp-s1'],
      initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } },
      steps: [
        { permission: { toolCall: { toolCallId: 'c1', kind: 'execute', title: 'rm', rawInput: { command: 'rm -rf .' } } } },
        {
          elicitation: {
            message: 'Confirm?',
            requestedSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }
          }
        },
        { usage: { used: 60_000, size: 128_000 } },
        { text: 'Architecture summary: keep REST + SQLite.' }
      ]
    }
    await svc.compact(c.id, 'keep storage choice')
    expect(acpCalls[1]).toMatchObject({
      start: { kind: 'new' },
      readOnly: true,
      requireNonWritingMode: true,
      autoWriteModeText: ACP_TEXT.compactAutoMode
    })
    // Never the chat's own session, which may hold "always allow" grants: the visible history goes along instead.
    expect(acpCalls[1].prompt).toContain('first reply')
    expect(acpCalls[1].mcpServers).toBeUndefined()
    expect(acpCalls[1].prompt).toContain('keep storage choice')
    // Sign-in key reached the ACP agent, while general vault keys did not.
    const starts = lines(startFile())
    expect(starts[1].envKeys).toContain('ACP_KEY')
    expect(starts[1].envKeys).not.toContain('OTHER_KEY')
    // Both permission and elicitation were rejected automatically, with no cards or items added.
    expect(answers()).toEqual([{ outcome: { outcome: 'selected', optionId: 'reject-once' } }, { action: 'decline' }])
    expect(await itemsOf(c.id)).toEqual(itemsBefore)
    const metaAfter = await store.get(c.id)
    expect(metaAfter?.compact).toEqual({
      text: 'Architecture summary: keep REST + SQLite.',
      after: itemsBefore.at(-1)!.id
    })
    expect(metaAfter?.next).toEqual({ seed: true, compacted: true })
    expect(metaAfter?.context).toMatchObject({ used: null, window: 128_000 })
    expect(metaAfter?.compacting).toBeUndefined()
    // Cannot compact again before the new session starts.
    await expect(svc.compact(c.id, '')).rejects.toThrow(NOTHING_TO_COMPACT)

    // Next turn starts a brand-new session seeded from the summary, with no "expired" notice.
    script = {
      sessionId: 'acp-s2',
      sessions: ['acp-s2'],
      initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } },
      steps: [{ usage: { used: 3_000, size: 128_000 } }, { text: 'continued cleanly' }]
    }
    await svc.send(c.id, 'write migration')
    expect(acpCalls[2].start).toEqual({ kind: 'new' })
    expect(acpCalls[2].prompt).toContain('<conversation_summary>\nArchitecture summary: keep REST + SQLite.\n</conversation_summary>')
    expect(acpCalls[2].prompt).toContain('<new_message>\nwrite migration\n</new_message>')
    expect(acpCalls[2].prompt).not.toContain('first reply')
    expect(kinds(await itemsOf(c.id))).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(await store.get(c.id)).toMatchObject({
      sessionId: 'acp-s2',
      sessionEngine: 'acp',
      context: expect.objectContaining({ used: 3_000, window: 128_000 })
    })
    expect((await store.get(c.id))?.next).toBeUndefined()
  }, 30_000)

  it('on a noResume ACP agent (no resume/load), compact runs once, on a fresh read-only session', async () => {
    script = { sessionId: 'nr-1', steps: [{ text: 'answer one' }] }
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'question one')
    script = { newResult: { modes: PLAN_MODES }, sessionId: 'nr-2', steps: [{ text: 'Summary from visible history' }] }
    await svc.compact(c.id, 'keep question one')
    expect(acpCalls.slice(1).map((o) => [o.start.kind, o.readOnly])).toEqual([['new', true]])
    expect(acpCalls[1].prompt).toContain('question one')
    expect(acpCalls[1].prompt).toContain('answer one')
    expect(acpCalls[1].prompt).toContain('keep question one')
    expect((await store.get(c.id))?.compact?.text).toBe('Summary from visible history')
    expect((await store.get(c.id))?.next).toEqual({ seed: true, compacted: true })
  }, 30_000)

  it('a chat too long to compact whole says so once the summary is in; a short one adds nothing', async () => {
    script = { sessionId: 'cut-1', steps: [{ text: 'answer one' }] }
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'question one')
    const compact = async () => {
      script = { newResult: { modes: PLAN_MODES }, sessionId: 'cut-2', steps: [{ text: 'Summary' }] }
      await svc.compact(c.id, '')
      return (await store.loadItems(c.id)).filter((i) => i.type === 'notice' && i.kind === 'compactCut').length
    }
    expect(await compact()).toBe(0)
    script = { sessionId: 'cut-3', steps: [{ text: 'answer two' }] }
    await svc.send(c.id, 'x'.repeat(60_000))
    await svc.send(c.id, 'y'.repeat(60_000))
    expect(await compact()).toBe(1)
  }, 30_000)

  it('an empty summary and an agent with no read-only mode report clear errors and leave meta.compact and meta.next untouched', async () => {
    script = {
      sessionId: 'acp-s1',
      sessions: ['acp-s1'],
      initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } },
      steps: [{ text: 'hi' }]
    }
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'hello')

    // Empty summary
    script = {
      newResult: { modes: PLAN_MODES },
      sessionId: 'acp-s1',
      sessions: ['acp-s1'],
      initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } },
      steps: [{ text: '   ' }]
    }
    await svc.compact(c.id, '')
    expect((await lastError(c.id))?.text).toBe(COMPACT_EMPTY)
    expect((await store.get(c.id))?.compact).toBeUndefined()
    expect((await store.get(c.id))?.next).toBeUndefined()

    // An agent that offers no plan or read-only mode is never asked to summarize.
    script = { sessionId: 'acp-s1', steps: [{ text: 'never' }] }
    await svc.compact(c.id, '')
    expect((await lastError(c.id))?.text).toContain('read-only or plan mode')
    expect((await store.get(c.id))?.compact).toBeUndefined()
    expect((await store.get(c.id))?.next).toBeUndefined()
  }, 30_000)

  it('editing a message before compact.after drops the stale summary', async () => {
    script = {
      sessionId: 'acp-s1',
      sessions: ['acp-s1'],
      initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } },
      steps: [{ text: 'old reply' }]
    }
    const c = await store.create('gem', dir)
    await svc.send(c.id, 'old question')
    const firstUserId = (await itemsOf(c.id))[0].id
    script = {
      newResult: { modes: PLAN_MODES },
      sessionId: 'acp-s1',
      sessions: ['acp-s1'],
      initialize: { agentCapabilities: { sessionCapabilities: { resume: {} } } },
      steps: [{ text: 'Summary of old question' }]
    }
    await svc.compact(c.id, '')
    expect((await store.get(c.id))?.compact?.text).toBe('Summary of old question')

    script = { sessionId: 'acp-s2', steps: [{ text: 'edited reply' }] }
    await svc.rerun(c.id, firstUserId, 'completely different question')
    expect((await store.get(c.id))?.compact).toBeUndefined()
    expect(acpCalls.at(-1)!.prompt).not.toContain('Summary of old question')
  }, 30_000)

  it('refuses compact with capRefusal when injectable caps disable it', async () => {
    const capped = makeService({ caps: (e) => ({ ...engineCaps(e), ...(e === 'acp' ? { compact: false } : {}) }) })
    const c = await store.create('gem', dir)
    await store.update(c.id, { sessionId: 'acp-s1', sessionEngine: 'acp' })
    await expect(capped.compact(c.id, '')).rejects.toThrow(capRefusal('acp', 'compact'))
  })
})

describe('server-enforced pause', () => {
  it.each(['acp', 'agy', 'grok'] as const)(
    '%s cancels, holds, rejects permissions and resumes the session',
    async (engine) => {
      const replies: object[] = []
      const run = (o: AcpRunOptions) => {
        const h = acpRun({ ...o, bin: process.execPath, args: [FAKE] })
        return {
          ...h,
          stop: () => {
            o.onEvent({
              kind: 'permissionRequest',
              requestId: 'late',
              toolName: 'Bash',
              input: { command: 'echo late' },
              description: null,
              reason: null,
              toolUseId: null
            })
            h.stop()
          },
          send: (m: object) => {
            replies.push(m)
            return h.send(m)
          }
        }
      }
      const native = { locate: async () => process.execPath, definitionOf: async () => ({ body: BODY, model: null }), run }
      svc = makeService({
        engineOf: async () => engine,
        agy: native,
        grok: native,
        acp: {
          definitionOf: async () => ({ provider: 'acp', body: BODY, launch }),
          trust: (agent, l) => trust.check(agent, acpRecord(l)),
          locate: async (c) => c,
          run
        }
      })
      script = {
        steps: [
          { text: 'working' },
          { permission: { toolCall: { toolCallId: 'p1', kind: 'execute', title: 'rm', rawInput: { command: 'rm -rf .' } } } },
          { sleep: 30000 }
        ]
      }
      const c = await store.create('gem', dir)
      expect(await svc.canPause(c.id)).toBe(true)
      const turn = svc.send(c.id, 'start')
      await vi.waitFor(
        async () => {
          expect((await itemsOf(c.id)).some((i) => i.type === 'approval' && i.status === 'pending')).toBe(true)
        },
        { timeout: 10000 }
      )
      await store.patchInPlace(c.id, () => ({ pause: 'pausing', held: true }))
      await svc.setPauseFlag(c.id, true)
      await turn
      expect(methods()).toContain('session/cancel')
      expect(JSON.stringify(replies)).toContain('deny')
      expect(JSON.stringify(answers())).toContain('reject-once')
      const items = await itemsOf(c.id)
      expect(items.some((i) => i.type === 'approval' && i.status === 'denied')).toBe(true)
      expect(await store.get(c.id)).toMatchObject({ pause: 'paused', held: true })
      expect(kinds(items)).toContain('notice:userPaused')
      expect(kinds(items)).not.toContain('notice:stopped')
      expect(await lastError(c.id)).toBeUndefined()
      script = {
        initialize: { agentCapabilities: { loadSession: true } },
        sessions: ['fake-session-1'],
        steps: [{ text: 'continued' }]
      }
      await store.patchInPlace(c.id, () => ({ pause: undefined, held: undefined }))
      await svc.send(c.id, 'Continue')
      expect(acpCalls.at(-1)?.start).toEqual({ kind: 'resume', sessionId: 'fake-session-1' })
      expect(JSON.stringify(acpCalls.at(-1)?.prompt)).toContain('user paused this task')
    },
    20000
  )

  it('does not start a turn that is still preparing, and reseeds when the session is gone', async () => {
    script = { steps: [{ text: 'should not run' }, { sleep: 30000 }] }
    const c = await store.create('gem', dir)
    await store.patchInPlace(c.id, () => ({ pause: 'pausing', held: true }))
    await svc.setPauseFlag(c.id, true)
    await svc.send(c.id, 'start')
    expect(methods()).not.toContain('session/prompt')
    expect(await store.get(c.id)).toMatchObject({ pause: 'paused', held: true })
    expect(kinds(await itemsOf(c.id))).toEqual(['user', 'notice:userPaused'])

    script = { sessions: [], steps: [{ text: 'fresh' }] }
    await store.update(c.id, { sessionId: 'gone', sessionEngine: 'acp', pause: undefined, held: undefined })
    await svc.send(c.id, 'Continue')
    expect(acpCalls.map((o) => o.start)).toEqual([{ kind: 'resume', sessionId: 'gone' }, { kind: 'new' }])
    expect(JSON.stringify(acpCalls.at(-1)?.prompt)).toContain('user paused this task')
    expect(JSON.stringify(acpCalls.at(-1)?.prompt)).toContain('start')
  }, 20000)

  it('canPause is false when the pause cap is off', async () => {
    const capped = makeService({ caps: (e) => ({ ...engineCaps(e), ...(e === 'acp' ? { pause: false } : {}) }) })
    const c = await store.create('gem', dir)
    expect(await capped.canPause(c.id)).toBe(false)
  })
})
