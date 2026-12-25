import { existsSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { engineCaps } from '@zumibot/shared/engine'
import { LOCAL_TEXT } from '@zumibot/shared/localModels'
import type { RunOptions } from '../../../src/core/chat/claudeRunner'
import type { RunEvent, ResultEvent } from '../../../src/core/chat/streamParser'
import type { EngineTurn, RunHandle, RunOutcome } from '../../../src/core/engines/engine'
import { localEngine, type LocalEngineDeps, type LocalTurnConfig } from '../../../src/core/engines/localEngine'

const result = (isError = false): ResultEvent => ({
  kind: 'result',
  subtype: 'success',
  isError,
  numTurns: 1,
  sessionId: 's1',
  denials: [],
  windows: { 'qwen3.5:4b': 200_000 },
  uuid: 'u',
  cost: { totalUsd: 2, models: { 'qwen3.5:4b': { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, costUsd: 2 } } }
})
const outcome = (o: Partial<RunOutcome> = {}): RunOutcome => ({
  exitCode: 0,
  signal: null,
  stderr: '',
  spawnError: null,
  result: result(),
  stopped: false,
  ...o
})

let events: RunEvent[]
let runs: RunOptions[]
let filesSeen: string[]
let steered: string[]
let closed: number
let failure: 'unreachable' | 'server' | null
let end: () => Promise<RunOutcome>
beforeEach(() => {
  events = []
  runs = []
  filesSeen = []
  steered = []
  closed = 0
  failure = null
  end = async () => outcome()
})
afterEach(() => vi.restoreAllMocks())

const READY = { ok: true as const, address: 'http://127.0.0.1:11434', token: 'server-token', context: 32_000 as number | null }
const engine = (over: Partial<LocalEngineDeps> = {}) =>
  localEngine({
    caps: () => engineCaps('local'),
    locate: async () => '/bin/claude',
    ready: async () => READY,
    relay: async () => ({
      address: 'http://127.0.0.1:5000',
      secret: 'relay-secret',
      failure: () => failure,
      close: async () => void closed++
    }),
    supports: async () => true,
    baseEnv: () => ({ PATH: '/bin', ANTHROPIC_API_KEY: 'sk-ant' }),
    run: (o): RunHandle => {
      runs.push(o)
      const file = o.args[o.args.indexOf('--settings') + 1]!
      filesSeen.push(dirname(file))
      expect(readFileSync(file, 'utf8')).toContain('relay-secret')
      return { done: end(), stop: () => {}, send: () => true, steer: (_, uuid) => steered.push(uuid) > 0 }
    },
    ...over
  })
const turn = (): EngineTurn => ({
  bin: '/bin/claude',
  cwd: '/w',
  env: { ZUMIBOT_PAUSE_FILE: '/p' },
  start: { kind: 'resume', sessionId: 's0' },
  action: { kind: 'turn', prompt: 'hi' },
  onEvent: (e) => events.push(e)
})
const config = (over: Partial<LocalTurnConfig> = {}): LocalTurnConfig => ({
  agentName: 'loc',
  model: 'qwen3.5:4b',
  permissionMode: 'manual',
  disallowedTools: [],
  extraArgs: [],
  appendSystemPrompt: '',
  agent: { name: 'loc', description: 'd', body: 'b' },
  tools: 'none',
  contextOverride: null,
  ...over
})

test('a ready server starts one run, pointed at the relay and marked local', async () => {
  const out = await engine().start(turn(), config()).done
  expect(out.spawnError).toBeNull()
  expect(runs).toHaveLength(1)
  expect(runs[0]).toMatchObject({ privacy: 'private-local', stdin: 'hi', cwd: '/w' })
  expect(runs[0]!.args[runs[0]!.args.indexOf('--resume') + 1]).toBe('s0')
  expect(runs[0]!.env).toMatchObject({
    PATH: '/bin',
    ZUMIBOT_PAUSE_FILE: '/p',
    ANTHROPIC_API_KEY: '',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:5000'
  })
  expect(JSON.stringify([runs[0]!.args, runs[0]!.env])).not.toContain('server-token')
})

test('nothing starts when the server, the model, the window or the CLI will not do', async () => {
  const run = async (over: Partial<LocalEngineDeps>, c: Partial<LocalTurnConfig> = {}) =>
    (await engine(over).start(turn(), config(c)).done).spawnError
  expect(await run({ ready: async () => ({ ok: false, error: LOCAL_TEXT.cloud }) })).toBe(LOCAL_TEXT.cloud)
  expect(await run({ supports: async () => false })).toBe(LOCAL_TEXT.oldCli)
  expect(await run({ ready: async () => ({ ...READY, context: 4_096 }) })).toBe(LOCAL_TEXT.small)
  expect(await run({ ready: async () => ({ ...READY, context: 16_000 }) }, { tools: 'core' })).toBe(LOCAL_TEXT.smallForTools)
  expect(await run({ ready: async () => ({ ...READY, context: null }) })).toBe(LOCAL_TEXT.unknownContext)
  expect(await run({}, { model: undefined })).toBe(LOCAL_TEXT.needsModel)
  expect(runs).toEqual([])
})

test("the agent file's window counts only when the server does not say", async () => {
  await engine().start(turn(), config({ contextOverride: 64_000 })).done
  await engine({ ready: async () => ({ ...READY, context: null }) }).start(turn(), config({ contextOverride: 64_000 })).done
  expect(runs.map((r) => r.env?.CLAUDE_CODE_MAX_CONTEXT_TOKENS)).toEqual(['32000', '64000'])
})

test('a stop while the model loads ends the wait, with no run', async () => {
  let aborted = false
  const handle = engine({
    ready: (_, signal) =>
      new Promise((resolve) =>
        signal.addEventListener('abort', () => {
          aborted = true
          resolve({ ok: false, error: LOCAL_TEXT.unreachable })
        })
      )
  }).start(turn(), config())
  await new Promise((r) => setTimeout(r, 5))
  handle.stop()
  expect(await handle.done).toMatchObject({ stopped: true, spawnError: null })
  expect(aborted).toBe(true)
  expect(runs).toEqual([])
  expect(handle.steer?.('late', 'x')).toBe(false)
})

test('a message sent while the model loads goes in once the run starts', async () => {
  const handle = engine().start(turn(), config())
  expect(handle.steer?.('more', 'm1')).toBe(true)
  await handle.done
  expect(steered).toEqual(['m1'])
})

test('a failed run says what went wrong with the server, and never when it was stopped', async () => {
  end = async () => outcome({ exitCode: 1, result: result(true), stderr: 'API Error' })
  failure = 'unreachable'
  expect((await engine().start(turn(), config()).done).spawnError).toBe(LOCAL_TEXT.unreachable)
  failure = 'server'
  expect((await engine().start(turn(), config()).done).spawnError).toBe(LOCAL_TEXT.failed)
  end = async () => outcome({ stopped: true, result: null })
  expect((await engine().start(turn(), config()).done).spawnError).toBeNull()
})

test('the relay and the run files are gone however the run ended', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await engine().start(turn(), config()).done
  end = async () => outcome({ spawnError: 'spawn ENOENT', result: null })
  await engine().start(turn(), config()).done
  end = () => Promise.reject(new Error('the chat text'))
  expect((await engine().start(turn(), config()).done).spawnError).toBe(LOCAL_TEXT.failed)
  expect(closed).toBe(3)
  expect(filesSeen.map((d) => existsSync(d))).toEqual([false, false, false])
  expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('the chat text')
})

test('the chat gets the tokens and the real window, never a price or the CLI’s own error text', async () => {
  const out = engine({
    run: (o) => {
      o.onEvent({ kind: 'assistantText', text: 'API Error: 400', synthetic: true })
      o.onEvent({ kind: 'spend', id: 'm', usd: 1 })
      o.onEvent({ kind: 'assistantText', text: 'hello' })
      o.onEvent(result())
      return { done: Promise.resolve(outcome()), stop: () => {}, send: () => true }
    }
  }).start(turn(), config())
  const own = (await out.done).result
  expect(events).toEqual([{ kind: 'assistantText', text: 'hello' }, own])
  expect(own).toMatchObject({
    windows: { 'qwen3.5:4b': 32_000 },
    cost: { totalUsd: 0, models: { 'qwen3.5:4b': { input: 10, output: 5, costUsd: null } } }
  })
})
