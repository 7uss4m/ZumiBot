import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ACP_TEXT } from '@zumibot/shared/acp'
import { acpRemoteMcpServers, acpMcpServers, acpPreamble, startAcp, type AcpRunOptions } from '../../src/core/acp/acpRunner'
import { DispatchRecorder } from '../../src/core/dispatch/dispatchRecorder'
import type { McpServerSpec } from '../../src/core/ipc/mcpSpec'
import { allowResponse, denyResponse, type UserContent } from '../../src/core/chat/controlProtocol'
import type { RunEvent } from '../../src/core/chat/streamParser'
import type { RunHandle } from '../../src/core/engines/engine'

const FAKE = fileURLToPath(new URL('../fixtures/fake-acp-agent.mjs', import.meta.url))
// Real path: on macOS tmpdir() is /var/…, a link to /private/var/…, and the agent's process.cwd() reports the latter.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'cb-acp-runner-')))
// Retries: on Windows an ended agent's tree can hold the folder for a moment.
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

let dir: string
let n = 0
beforeEach(() => {
  dir = join(root, `case-${n++}`)
  mkdirSync(join(dir, 'ws'), { recursive: true })
})
afterEach(() => {
  vi.restoreAllMocks()
})

const ws = () => join(dir, 'ws')
const file = (name: string) => join(dir, name)
const lines = (p: string): any[] =>
  existsSync(p)
    ? readFileSync(p, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []
const log = () => lines(file('log.jsonl'))
const methods = () =>
  log()
    .filter((m) => typeof m.method === 'string' && m.id !== undefined)
    .map((m) => m.method)
const sent = (method: string) => log().find((m) => m.method === method)
const answers = () => log().filter((m) => m.method === undefined)
const pids = () => lines(file('pids.jsonl')) as Array<{ pid: number; role: string }>

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function goneWithin(pid: number, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (!alive(pid)) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return !alive(pid)
}

type Opts = Partial<AcpRunOptions> & { react?: (e: RunEvent, h: RunHandle) => void; extraEnv?: Record<string, string> }
function run(script: object = {}, o: Opts = {}) {
  const events: RunEvent[] = []
  const { react, extraEnv, ...rest } = o
  let h: RunHandle | null = null
  h = startAcp({
    bin: process.execPath,
    args: [FAKE],
    cwd: ws(),
    env: {
      ...process.env,
      FAKE_ACP_SCRIPT: JSON.stringify(script),
      FAKE_ACP_LOG: file('log.jsonl'),
      FAKE_ACP_PIDS: file('pids.jsonl'),
      FAKE_ACP_START: file('start.jsonl'),
      ...extraEnv
    },
    start: { kind: 'new' },
    prompt: 'hello',
    systemPrompt: '',
    requestTag: 'tag-1',
    onEvent: (e) => {
      events.push(e)
      react?.(e, h!)
    },
    ...rest
  })
  return { h, events }
}

const kinds = (events: RunEvent[]) => events.map((e) => e.kind)
const of = <K extends RunEvent['kind']>(events: RunEvent[], kind: K) =>
  events.filter((e): e is Extract<RunEvent, { kind: K }> => e.kind === kind)
const caps = (c: object) => ({ initialize: { agentCapabilities: c } })

const CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  auth: { terminal: false },
  elicitation: { form: {} },
  session: {}
}

describe('startAcp: a turn', () => {
  test('prices billable usage, ignores credits and prefers the USD delta for a resumed session', async () => {
    const model = { models: { currentModelId: 'grok-4.7' } }
    const tokens = { inputTokens: 100, outputTokens: 10 }
    const fresh = run({
      newResult: model,
      steps: [{ usage: { used: 9000, size: 10000, ...tokens, cost: { currency: 'credits', amount: 9 } } }]
    })
    const outcome = await fresh.h.done
    expect(outcome.spawnError, outcome.stderr).toBeNull()
    expect(outcome.result, outcome.stderr).not.toBeNull()
    const estimate = outcome.result?.cost
    expect(estimate).toMatchObject({ estimated: true, acpSessionUsd: null, models: { 'grok-4.7': { input: 100, output: 10 } } })
    expect(estimate?.totalUsd).toBeCloseTo(0.00026, 8)

    const resumed = run(
      {
        ...caps({ loadSession: true }),
        sessions: ['fake-session-1'],
        resumeResult: model,
        steps: [
          { usage: { ...tokens, cost: { currency: 'USD', amount: 1.2 } } },
          { usage: { ...tokens, cost: { currency: 'USD', amount: 1.25 } } },
          { usage: { cost: { currency: 'credits', amount: 8 } } }
        ]
      },
      { start: { kind: 'resume', sessionId: 'fake-session-1' }, costBaseline: async () => 1 }
    )
    expect((await resumed.h.done).result?.cost).toEqual({
      totalUsd: 0.25,
      acpSessionUsd: 1.25,
      models: { 'grok-4.7': { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, costUsd: 0.25 } }
    })
  })

  test('preserves an unknown model’s tokens without assigning a price', async () => {
    const { h } = run({
      newResult: { models: { currentModelId: 'unknown-model' } },
      steps: [{ usage: { inputTokens: 3, outputTokens: 2 } }]
    })
    expect((await h.done).result?.cost?.models['unknown-model']).toEqual({
      input: 3,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: null
    })
  })

  test('text, thinking and a tool call with a diff: init, the mapped events, then the result; one process, exit 0', async () => {
    const a = join(ws(), 'a.txt')
    const { h, events } = run({
      steps: [
        { thought: 'Let me think.' },
        { text: 'Hello' },
        { toolCall: { toolCallId: 't1', title: 'Edit a.txt', kind: 'edit', status: 'pending', locations: [{ path: a }] } },
        { toolUpdate: { toolCallId: 't1', status: 'completed', content: [{ type: 'diff', path: a, oldText: 'old', newText: 'new' }] } },
        { text: ' done' },
        { usage: { used: 1200, size: 200000 } }
      ]
    })
    const out = await h.done
    expect(kinds(events)).toEqual([
      'init',
      'thinkingDelta',
      'thinking',
      'textDelta',
      'assistantText',
      'toolUse',
      'toolResult',
      'textDelta',
      'context',
      'assistantText',
      'result'
    ])
    expect(events[0]).toEqual({ kind: 'init', sessionId: 'fake-session-1', version: '0.0.1' })
    expect(of(events, 'thinking')[0].text).toBe('Let me think.')
    expect(of(events, 'toolUse')[0]).toMatchObject({ id: 'tag-1:t1', name: 'AcpEdit', input: { paths: [a] } })
    expect(of(events, 'toolResult')[0]).toMatchObject({
      toolUseId: 'tag-1:t1',
      isError: false,
      detail: { acpDiffs: [{ path: a, oldText: 'old', newText: 'new' }] }
    })
    expect(of(events, 'context')[0]).toEqual({ kind: 'context', model: null, tokens: 1200 })
    expect(of(events, 'assistantText').map((e) => e.text)).toEqual(['Hello', ' done'])
    const result = events.at(-1)
    expect(result).toEqual({
      kind: 'result',
      subtype: 'end_turn',
      isError: false,
      numTurns: 1,
      sessionId: 'fake-session-1',
      denials: [],
      windows: { acp: 200000 },
      uuid: null,
      cost: null
    })
    expect(out).toMatchObject({ exitCode: 0, signal: null, spawnError: null, stopped: false, stderr: '', result })
    expect(out.missingSession).toBeUndefined()
    expect(methods()).toEqual(['initialize', 'session/new', 'session/prompt'])
    expect(sent('initialize').params).toEqual({
      protocolVersion: 1,
      clientCapabilities: CLIENT_CAPABILITIES,
      clientInfo: { name: 'zumibot', title: 'ZumiBot', version: '1.0.0' }
    })
    expect(sent('session/new').params).toEqual({ cwd: ws(), mcpServers: [] })
    expect(sent('session/prompt').params).toEqual({ sessionId: 'fake-session-1', prompt: [{ type: 'text', text: 'hello' }] })
    expect(sent('initialize').jsonrpc).toBe('2.0')
    expect(pids().filter((p) => p.role === 'agent')).toHaveLength(1)
  })

  test('windows is {} when the agent never reports a context size', async () => {
    const { h } = run({ steps: [{ text: 'x' }] })
    expect((await h.done).result?.windows).toEqual({})
  })

  test('spawns the command with its args in the chat folder, with every ZUMIBOT_* name stripped from the env', async () => {
    const { h } = run({}, { args: [FAKE, '--acp', '--model=x'], extraEnv: { ZUMIBOT_TEST_SECRET: 'v', OTHER_NAME: 'kept' } })
    await h.done
    const [start] = lines(file('start.jsonl'))
    expect(start.argv).toEqual(['--acp', '--model=x'])
    expect(start.cwd).toBe(ws())
    expect(start.envKeys.filter((k: string) => k.startsWith('ZUMIBOT_'))).toEqual([])
    expect(start.envKeys).toContain('OTHER_NAME')
  })

  test('a tool call still open when the turn ends is closed with an error result before the result, so no row stays running', async () => {
    const { h, events } = run({
      steps: [{ toolCall: { toolCallId: 'r1', title: 'Read', kind: 'read', status: 'in_progress' } }, { text: 'ok' }]
    })
    await h.done
    const closing = of(events, 'toolResult')
    expect(closing).toEqual([{ kind: 'toolResult', toolUseId: 'tag-1:r1', content: ACP_TEXT.toolUnfinished, isError: true }])
    expect(kinds(events).indexOf('toolResult')).toBeLessThan(kinds(events).indexOf('result'))
  })

  test('max_tokens, max_turn_requests and refusal end with an error result and the fixed stop-reason sentence', async () => {
    for (const reason of ['max_tokens', 'max_turn_requests', 'refusal']) {
      const { h, events } = run({ steps: [{ text: 'part' }, { stopReason: reason }] })
      const out = await h.done
      expect(events.at(-1)).toMatchObject({ kind: 'result', subtype: reason, isError: true })
      expect(out.stderr).toBe(ACP_TEXT.stopReason(reason))
      expect(of(events, 'assistantText').map((e) => e.text)).toEqual(['part'])
      dir = join(root, `case-${n++}`)
      mkdirSync(join(dir, 'ws'), { recursive: true })
    }
  })

  test('a JSON-RPC error on session/prompt ends with no result and its message, cut to 500 characters', async () => {
    const { h, events } = run({ failPrompt: { code: -32603, message: 'x'.repeat(700) } })
    const out = await h.done
    expect(out.result).toBeNull()
    expect(out.stderr).toBe('x'.repeat(500))
    expect(events.some((e) => e.kind === 'result')).toBe(false)
  })

  test('an image or resource message chunk is dropped, with one log line per kind naming only the kind', async () => {
    const logged: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => {
      logged.push(a.map(String).join(' '))
    })
    const chunk = (content: object) => ({ update: { sessionUpdate: 'agent_message_chunk', content } })
    const { h, events } = run({
      steps: [
        chunk({ type: 'image', mimeType: 'image/png', data: 'SECRETDATA' }),
        chunk({ type: 'image', mimeType: 'image/png', data: 'SECRETDATA' }),
        chunk({ type: 'resource', resource: { uri: 'file:///x', text: 'SECRETTEXT' } }),
        { text: 'ok' }
      ]
    })
    await h.done
    expect(of(events, 'assistantText').map((e) => e.text)).toEqual(['ok'])
    const drops = logged.filter((l) => l.includes('dropped'))
    expect(drops).toHaveLength(2)
    expect(drops.some((l) => l.includes('image'))).toBe(true)
    expect(drops.some((l) => l.includes('resource'))).toBe(true)
    expect(logged.join('\n')).not.toMatch(/SECRET/)
  })
})

describe('startAcp: permissions, questions and other requests', () => {
  const exec = (id: string, command: string) => ({
    toolCall: { toolCallId: id, title: `Run ${command}`, kind: 'execute', status: 'pending', rawInput: { command } }
  })

  test('allow and deny select allow_once and reject_once, classified from the merged tool call', async () => {
    const results: boolean[] = []
    const { h, events } = run(
      {
        steps: [
          exec('c1', 'ls'),
          { permission: { toolCall: { toolCallId: 'c1' } } },
          exec('c2', 'rm -rf x'),
          { permission: { toolCall: { toolCallId: 'c2', title: 'Run rm' } } },
          { text: 'done' }
        ]
      },
      {
        react: (e, hh) => {
          if (e.kind !== 'permissionRequest') return
          const cmd = (e.input as { command: string }).command
          results.push(hh.send(cmd === 'ls' ? allowResponse(e.requestId, e.input) : denyResponse(e.requestId, 'No.')))
        }
      }
    )
    const out = await h.done
    expect(of(events, 'permissionRequest')).toEqual([
      {
        kind: 'permissionRequest',
        requestId: 'tag-1:0',
        toolName: 'Bash',
        input: { command: 'ls' },
        description: null,
        reason: null,
        toolUseId: 'tag-1:c1'
      },
      {
        kind: 'permissionRequest',
        requestId: 'tag-1:1',
        toolName: 'Bash',
        input: { command: 'rm -rf x' },
        description: null,
        reason: null,
        toolUseId: 'tag-1:c2'
      }
    ])
    expect(results).toEqual([true, true])
    expect(answers()).toEqual([
      { jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'selected', optionId: 'allow-once' } } },
      { jsonrpc: '2.0', id: 1, result: { outcome: { outcome: 'selected', optionId: 'reject-once' } } }
    ])
    expect(out.result?.isError).toBe(false)
  })

  test("every tool id carries the attempt's tag (rows, results, a card's row and plan rows), so a later attempt reusing an id never names an earlier row", async () => {
    const plan = { update: { sessionUpdate: 'plan', entries: [{ content: 'Step one', status: 'pending', priority: 'high' }] } }
    const script = {
      steps: [
        plan,
        { toolCall: { toolCallId: 'x1', kind: 'read', title: 'Read a', status: 'in_progress' } },
        { permission: { toolCall: { toolCallId: 'x1' } } },
        { toolUpdate: { toolCallId: 'x1', status: 'completed' } }
      ]
    }
    const ids = async (requestTag: string) => {
      const { h, events } = run(script, {
        requestTag,
        react: (e, hh) => {
          if (e.kind === 'permissionRequest') hh.send(allowResponse(e.requestId, e.input))
        }
      })
      await h.done
      return {
        uses: of(events, 'toolUse').map((e) => e.id),
        results: of(events, 'toolResult').map((e) => e.toolUseId),
        cards: of(events, 'permissionRequest').map((e) => e.toolUseId)
      }
    }
    expect(await ids('tag-a')).toEqual({
      uses: ['tag-a:acp-plan-1', 'tag-a:x1'],
      results: ['tag-a:acp-plan-1', 'tag-a:x1'],
      cards: ['tag-a:x1']
    })
    expect(await ids('tag-b')).toEqual({
      uses: ['tag-b:acp-plan-1', 'tag-b:x1'],
      results: ['tag-b:acp-plan-1', 'tag-b:x1'],
      cards: ['tag-b:x1']
    })
  })

  test('a permission for a call the stream never announced opens its row before the card', async () => {
    const { h, events } = run(
      { steps: [{ permission: { toolCall: { toolCallId: 'r9', kind: 'read', title: 'Read x', locations: [{ path: 'x' }] } } }] },
      {
        react: (e, hh) => {
          if (e.kind === 'permissionRequest') hh.send(allowResponse(e.requestId, e.input))
        }
      }
    )
    await h.done
    const use = events.findIndex((e) => e.kind === 'toolUse')
    const card = events.findIndex((e) => e.kind === 'permissionRequest')
    expect(use).toBeGreaterThan(-1)
    expect(use).toBeLessThan(card)
    expect(events[card]).toMatchObject({ toolName: 'AcpRead', input: { paths: ['x'] }, toolUseId: 'tag-1:r9' })
  })

  test('send answers only ids carrying its tag, once, and never throws on odd input', async () => {
    const results: boolean[] = []
    const { h } = run(
      { steps: [exec('c1', 'ls'), { permission: { toolCall: { toolCallId: 'c1' } } }] },
      {
        react: (e, hh) => {
          if (e.kind !== 'permissionRequest') return
          results.push(
            hh.send(allowResponse('0', {})),
            hh.send(allowResponse('tag-2:0', {})),
            hh.send(allowResponse('tag-1', {})),
            hh.send(allowResponse('tag-1:7', {})),
            hh.send({}),
            hh.send({ response: null }),
            hh.send(null as unknown as object)
          )
          results.push(hh.send(allowResponse(e.requestId, {})), hh.send(allowResponse(e.requestId, {})))
        }
      }
    )
    await h.done
    expect(results).toEqual([false, false, false, false, false, false, false, true, false])
    expect(answers()).toHaveLength(1)
    expect(h.send(allowResponse('tag-1:0', {}))).toBe(false)
  })

  test('an elicitation becomes an AskUserQuestion card, and its answer goes back as accept with the schema values', async () => {
    const requestedSchema = {
      type: 'object',
      properties: { color: { type: 'string', title: 'Color', enum: ['red', 'blue'] }, go: { type: 'boolean', title: 'Proceed' } },
      required: ['color']
    }
    const { h, events } = run(
      { steps: [{ elicitation: { message: 'Pick one', requestedSchema } }, { text: 'thanks' }] },
      {
        react: (e, hh) => {
          if (e.kind !== 'permissionRequest') return
          hh.send(allowResponse(e.requestId, { ...(e.input as object), answers: { Color: 'blue', Proceed: 'Yes' } }))
        }
      }
    )
    const out = await h.done
    const [card] = of(events, 'permissionRequest')
    expect(card).toMatchObject({ requestId: 'tag-1:0', toolName: 'AskUserQuestion', toolUseId: null })
    expect((card.input as { title: string; questions: unknown[] }).title).toBe('Pick one')
    expect((card.input as { questions: unknown[] }).questions).toHaveLength(2)
    expect(answers()).toEqual([{ jsonrpc: '2.0', id: 0, result: { action: 'accept', content: { color: 'blue', go: true } } }])
    expect(out.result?.isError).toBe(false)
  })

  test('Skip on a question card declines it', async () => {
    const requestedSchema = { type: 'object', properties: { name: { type: 'string' } } }
    const { h } = run(
      { steps: [{ elicitation: { requestedSchema } }] },
      {
        react: (e, hh) => {
          if (e.kind === 'permissionRequest') hh.send(denyResponse(e.requestId, 'skip'))
        }
      }
    )
    await h.done
    expect(answers()).toEqual([{ jsonrpc: '2.0', id: 0, result: { action: 'decline' } }])
  })

  test('an elicitation no card can show (a nested schema, or url mode) is declined at once, with no card', async () => {
    const { h, events } = run({
      steps: [
        { elicitation: { requestedSchema: { type: 'object', properties: { a: { type: 'object', properties: {} } } } } },
        { elicitation: { mode: 'url', url: 'https://example.com', message: 'Open it' } },
        { text: 'after' }
      ]
    })
    const out = await h.done
    expect(of(events, 'permissionRequest')).toEqual([])
    expect(answers()).toEqual([
      { jsonrpc: '2.0', id: 0, result: { action: 'decline' } },
      { jsonrpc: '2.0', id: 1, result: { action: 'decline' } }
    ])
    expect(out.result?.isError).toBe(false)
  })

  // The shapes Grok Build 2.0.15 sent, ids shortened.
  describe("Grok's subagents", () => {
    const MAIN = 'fake-session-1'
    const tool = (name: string) => ({ 'x.ai/tool': { name } })
    const spawn = (id: string, description: string) => ({
      toolCall: {
        toolCallId: id,
        title: 'spawn_subagent',
        rawInput: { prompt: `Do ${description}`, description },
        _meta: tool('spawn_subagent')
      }
    })
    const spawned = (child: string, description: string, parent = MAIN) => ({
      notify: {
        method: '_x.ai/session_notification',
        params: {
          sessionId: parent,
          update: {
            sessionUpdate: 'subagent_spawned',
            parent_session_id: parent,
            child_session_id: child,
            subagent_type: 'general-purpose',
            description
          }
        }
      }
    })
    const finished = (child: string, over: object = {}) => ({
      notify: {
        method: '_x.ai/session_notification',
        params: {
          sessionId: MAIN,
          update: {
            sessionUpdate: 'subagent_finished',
            child_session_id: child,
            status: 'completed',
            output: 'plum',
            tool_calls: 1,
            duration_ms: 4005,
            tokens_used: 0,
            ...over
          }
        }
      }
    })
    const at = (sessionId: string, update: object) => ({ notify: { method: 'session/update', params: { sessionId, update } } })
    const prompt = (child: string, taskCallId: string) =>
      at(child, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Do it' }, _meta: { taskCallId } })
    const says = (child: string, text: string) => at(child, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
    const ended = (id: string, text: string, status = 'completed') => ({
      toolUpdate: { toolCallId: id, status, content: [{ type: 'content', content: { type: 'text', text } }] }
    })
    const recorded = (events: RunEvent[]) => {
      const r = new DispatchRecorder({ turn: 't', now: () => 1, onChange: () => {}, privateTool: () => null })
      for (const e of events) r.event(e)
      return r
    }

    test('are a dispatch: the Agent row, the steps under it, the card with its name, the report without its tail', async () => {
      const write = { toolCallId: 'w', kind: 'edit', title: 'Write two.txt', rawInput: { file_path: '/p/two.txt', content: 'two' } }
      const diff = [{ type: 'diff', path: '/p/two.txt', oldText: null, newText: 'two' }]
      const { h, events } = run(
        {
          steps: [
            spawn('a', 'maker'),
            spawned('c1', 'maker'),
            prompt('c1', 'a'),
            says('c1', 'Starting now.'),
            at('c1', { sessionUpdate: 'tool_call', ...write }),
            {
              request: {
                method: 'session/request_permission',
                params: {
                  sessionId: MAIN,
                  toolCall: { ...write, _meta: { 'x.ai/requestingSessionId': 'c1' } },
                  options: [
                    { optionId: 'y', name: 'Yes', kind: 'allow_once' },
                    { optionId: 'n', name: 'No', kind: 'reject_once' }
                  ]
                }
              }
            },
            { toolUpdate: { toolCallId: 'w', content: diff } }, // Grok's copy in the parent's session
            at('c1', { sessionUpdate: 'tool_call_update', toolCallId: 'w', status: 'completed', content: diff }),
            finished('c1'),
            ended('a', 'plum\n\n<subagent_meta>id=c1</subagent_meta>\n\n<subagent_result>\nresume_from\n</subagent_result>'),
            { text: 'It said plum.' }
          ]
        },
        { subagents: true, react: (e, hh) => void (e.kind === 'permissionRequest' && hh.send(allowResponse(e.requestId, e.input))) }
      )
      await h.done
      expect(of(events, 'toolUse')).toEqual([
        { kind: 'toolUse', id: 'tag-1:a', name: 'Agent', input: { description: 'maker', prompt: 'Do maker' } }
      ])
      expect(of(events, 'toolResult')).toEqual([
        {
          kind: 'toolResult',
          toolUseId: 'tag-1:a',
          content: 'plum',
          isError: false,
          detail: { content: 'plum', totalTokens: null, totalToolUseCount: 1, totalDurationMs: 4005 }
        }
      ])
      expect(of(events, 'permissionRequest')).toEqual([
        expect.objectContaining({ toolName: 'AcpEdit', toolUseId: 'tag-1:s1:w', description: 'From subagent maker' })
      ])
      expect(of(events, 'subToolUse')).toEqual([
        {
          kind: 'subToolUse',
          parent: 'tag-1:a',
          id: 'tag-1:s1:w',
          name: 'AcpEdit',
          input: { paths: ['/p/two.txt'] },
          subagent: 'general-purpose'
        }
      ])
      expect(of(events, 'subToolResult')).toEqual([
        expect.objectContaining({
          toolUseId: 'tag-1:s1:w',
          isError: false,
          detail: { acpDiffs: [{ path: '/p/two.txt', oldText: null, newText: 'two' }] }
        })
      ])
      expect(of(events, 'assistantText').map((e) => e.text)).toEqual(['It said plum.'])
      expect(recorded(events).entries()).toEqual([
        expect.objectContaining({
          id: 'tag-1:a',
          status: 'done',
          report: 'plum',
          subagentType: 'general-purpose',
          usage: { tokens: null, toolUses: 1, durationMs: 4005 },
          steps: [
            expect.objectContaining({ kind: 'text', text: 'Starting now.' }),
            expect.objectContaining({ kind: 'tool', name: 'AcpEdit' })
          ]
        })
      ])
    })

    test('in the background keep running past their call; two with one description are told apart by the call they name', async () => {
      const { h, events } = run(
        {
          steps: [
            spawn('a', 'twin'),
            spawn('b', 'twin'),
            spawned('c1', 'twin'),
            spawned('c2', 'twin'),
            prompt('c1', 'b'),
            prompt('c2', 'a'),
            ended('a', 'Subagent started in background.'),
            ended('b', 'Subagent started in background.'),
            says('c1', 'from b'),
            finished('c1', { output: 'B' }),
            finished('c2', { status: 'cancelled', output: undefined, error: 'The approval was rejected' })
          ]
        },
        { subagents: true }
      )
      await h.done
      expect(of(events, 'toolResult').map((e) => [e.toolUseId, e.content, e.isError])).toEqual([
        ['tag-1:b', 'B', false],
        ['tag-1:a', 'The approval was rejected', true]
      ])
      expect(of(events, 'subText')).toEqual([{ kind: 'subText', parent: 'tag-1:b', text: 'from b' }])
      expect(
        recorded(events)
          .entries()
          .map((e) => [e.id, e.status])
      ).toEqual([
        ['tag-1:a', 'failed'],
        ['tag-1:b', 'done']
      ])
    })

    test('nest, and what still runs at the end of the turn is interrupted, or stopped by a Stop', async () => {
      const steps = [
        spawn('a', 'outer'),
        spawned('c1', 'outer'),
        prompt('c1', 'a'),
        at('c1', { sessionUpdate: 'tool_call', ...spawn('b', 'inner').toolCall }),
        spawned('c2', 'inner', 'c1'),
        prompt('c2', 'b'),
        at('c2', { sessionUpdate: 'tool_call', toolCallId: 'x', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } })
      ]
      const cut = run({ steps }, { subagents: true })
      await cut.h.done
      expect(of(cut.events, 'subToolUse').map((e) => [e.parent, e.id, e.name])).toEqual([
        ['tag-1:a', 'tag-1:s1:b', 'Agent'],
        ['tag-1:s1:b', 'tag-1:s2:x', 'Bash']
      ])
      expect(
        recorded(cut.events)
          .entries()
          .map((e) => [e.parent, e.status])
      ).toEqual([
        [null, 'interrupted'],
        ['tag-1:a', 'interrupted']
      ])
      const stopped = run(
        { steps: [...steps, { sleep: 60_000 }] },
        { subagents: true, react: (e, hh) => void (e.kind === 'subToolUse' && e.name === 'Bash' && hh.stop()) }
      )
      await stopped.h.done
      expect(
        recorded(stopped.events)
          .entries()
          .map((e) => e.status)
      ).toEqual(['stopped', 'stopped'])
    })

    test('never bring in a session no notice named, or one a stranger started; off, or read-only, nothing is mapped', async () => {
      const steps = [
        spawn('a', 'maker'),
        says('nobody', 'stray'),
        spawned('c9', 'maker', 'nobody'),
        says('c9', 'stray'),
        ended('a', 'plum')
      ]
      const on = run({ steps }, { subagents: true })
      await on.h.done
      expect(kinds(on.events).filter((k) => k.startsWith('sub') || k.startsWith('task'))).toEqual([])
      for (const o of [{}, { subagents: true as const, readOnly: true }]) {
        const { h, events } = run({ steps: [spawn('a', 'maker'), spawned('c1', 'maker'), says('c1', 'x'), ended('a', 'plum')] }, o)
        await h.done
        expect(of(events, 'toolUse').map((e) => e.name)).toEqual(['AcpCall'])
        expect(of(events, 'subText')).toEqual([])
      }
    })

    test('that enter a mode which skips approvals end the turn, as the main thread does', async () => {
      const { h } = run(
        {
          steps: [
            spawn('a', 'maker'),
            spawned('c1', 'maker'),
            at('c1', { sessionUpdate: 'current_mode_update', currentModeId: 'bypassPermissions' }),
            { text: 'late' }
          ]
        },
        { subagents: true }
      )
      expect((await h.done).spawnError).toBe(ACP_TEXT.refusedMode('bypassPermissions'))
    })
  })

  describe("Grok's plan request", () => {
    const planContent = '---\nname: Create a file\ntodos: []\n---\n\n# Create a file\n\nWrite `a.txt`.\n'
    const step = { request: { method: '_x.ai/exit_plan_mode', params: { sessionId: 'fake-session-1', toolCallId: 'p', planContent } } }

    test('is a plan card without the file header: sent back with the feedback, then approved', async () => {
      let n = 0
      const { h, events } = run(
        { steps: [step, step, { text: 'done' }] },
        {
          planRequests: true,
          react: (e, hh) => {
            if (e.kind !== 'permissionRequest') return
            hh.send(++n === 1 ? denyResponse(e.requestId, 'Use b.txt.') : allowResponse(e.requestId, e.input))
          }
        }
      )
      await h.done
      expect(of(events, 'permissionRequest')[0]).toMatchObject({
        toolName: 'ExitPlanMode',
        input: { plan: '# Create a file\n\nWrite `a.txt`.' }
      })
      expect(answers()).toEqual([
        { jsonrpc: '2.0', id: 0, result: { outcome: 'cancelled', feedback: 'Use b.txt.' } },
        { jsonrpc: '2.0', id: 1, result: { outcome: 'approved' } }
      ])
    })

    test('is never approved by a Stop, nor served without `planRequests` or on a read-only run', async () => {
      const stopped = run({ steps: [step] }, { planRequests: true, react: (e, hh) => void (e.kind === 'permissionRequest' && hh.stop()) })
      await stopped.h.done
      expect(answers()).toEqual([{ jsonrpc: '2.0', id: 0, result: { outcome: 'cancelled' } }])
      expect(of(stopped.events, 'permissionCancel')).toHaveLength(1)
      for (const o of [{}, { planRequests: true as const, readOnly: true }]) {
        rmSync(file('log.jsonl'))
        const { h, events } = run({ steps: [step] }, o)
        await h.done
        expect(of(events, 'permissionRequest')).toEqual([])
        expect(answers()).toEqual([{ jsonrpc: '2.0', id: 0, error: { code: -32601, message: expect.any(String) } }])
      }
    })
  })

  test('a request ZumiBot does not serve (fs, terminal, anything else) gets -32601 at once, with no event', async () => {
    const { h, events } = run({
      steps: [
        { request: { method: 'fs/read_text_file', params: { sessionId: 'fake-session-1', path: '/etc/hosts' } } },
        { request: { method: 'terminal/create', params: { sessionId: 'fake-session-1', command: 'ls' } } },
        { text: 'ok' }
      ]
    })
    const out = await h.done
    expect(answers()).toEqual([
      { jsonrpc: '2.0', id: 0, error: { code: -32601, message: expect.any(String) } },
      { jsonrpc: '2.0', id: 1, error: { code: -32601, message: expect.any(String) } }
    ])
    expect(events.some((e) => e.kind === 'controlUnknown' || e.kind === 'permissionRequest')).toBe(false)
    expect(out.result?.isError).toBe(false)
  })
})

describe('startAcp: rows named from late input (as claude-agent-acp 0.108.0 sends them)', () => {
  // The call first, with an empty rawInput; what it does only in later updates.
  const pending = (id: string, kind: string, title: string, toolName: string) => ({
    toolCall: { toolCallId: id, kind, title, status: 'pending', rawInput: {}, _meta: { claudeCode: { toolName } } }
  })
  const upd = (id: string, fields: object) => ({ toolUpdate: { toolCallId: id, ...fields } })
  const out = (t: string) => [{ type: 'content', content: { type: 'text', text: t } }]

  test("Bash, Edit and Read rows are named from the update that carries their input, with the edit's diff on its result", async () => {
    const f = join(ws(), 'f.txt')
    const { h, events } = run({
      steps: [
        pending('b1', 'execute', 'Terminal', 'Bash'),
        upd('b1', { rawInput: { command: 'ls' } }),
        upd('b1', { rawInput: { command: 'ls', description: 'List files' } }),
        upd('b1', { status: 'completed', content: out('f.txt') }),
        pending('e1', 'edit', 'Edit', 'Edit'),
        upd('e1', { rawInput: { file_path: f }, locations: [{ path: f }] }),
        upd('e1', { content: [{ type: 'diff', path: f, oldText: 'one\ntwo', newText: 'one\nTWO' }] }),
        upd('e1', { status: 'completed' }),
        pending('r1', 'read', 'Read', 'Read'),
        upd('r1', { rawInput: { file_path: f } }),
        upd('r1', { status: 'completed', content: out('one\nTWO') }),
        { text: 'done' }
      ]
    })
    const res = await h.done
    expect(res.result?.isError).toBe(false)
    expect(of(events, 'toolUse')).toEqual([
      { kind: 'toolUse', id: 'tag-1:b1', name: 'Bash', input: { command: 'ls' } },
      { kind: 'toolUse', id: 'tag-1:e1', name: 'AcpEdit', input: { paths: [f] } },
      { kind: 'toolUse', id: 'tag-1:r1', name: 'AcpRead', input: { paths: [f] } }
    ])
    expect(of(events, 'toolResult')).toEqual([
      { kind: 'toolResult', toolUseId: 'tag-1:b1', content: 'f.txt', isError: false },
      {
        kind: 'toolResult',
        toolUseId: 'tag-1:e1',
        content: f,
        isError: false,
        detail: { acpDiffs: [{ path: f, oldText: 'one\ntwo', newText: 'one\nTWO' }] }
      },
      { kind: 'toolResult', toolUseId: 'tag-1:r1', content: 'one\nTWO', isError: false }
    ])
  })

  test('a permission for a call whose row still waits: the row, named from the request, lands right before its card', async () => {
    const { h, events } = run(
      {
        steps: [
          pending('c1', 'execute', 'Terminal', 'Bash'),
          { permission: { toolCall: { toolCallId: 'c1', kind: 'execute', title: 'ls', rawInput: { command: 'ls' } } } },
          upd('c1', { rawInput: { command: 'ls', description: 'List' } }),
          upd('c1', { status: 'completed', content: out('ok') }),
          { text: 'done' }
        ]
      },
      {
        react: (e, hh) => {
          if (e.kind === 'permissionRequest') hh.send(allowResponse(e.requestId, e.input))
        }
      }
    )
    await h.done
    const use = events.findIndex((e) => e.kind === 'toolUse')
    expect(events[use]).toEqual({ kind: 'toolUse', id: 'tag-1:c1', name: 'Bash', input: { command: 'ls' } })
    expect(events[use + 1]).toMatchObject({ kind: 'permissionRequest', toolName: 'Bash', input: { command: 'ls' }, toolUseId: 'tag-1:c1' })
    expect(of(events, 'toolUse')).toHaveLength(1)
    expect(of(events, 'toolResult')).toEqual([{ kind: 'toolResult', toolUseId: 'tag-1:c1', content: 'ok', isError: false }])
  })

  test('a row still waiting when the turn ends is shown and closed before the result', async () => {
    const { h, events } = run({ steps: [pending('w1', 'execute', 'Terminal', 'Bash'), { text: 'ok' }] })
    await h.done
    expect(kinds(events)).toEqual(['init', 'textDelta', 'assistantText', 'toolUse', 'toolResult', 'result'])
    expect(of(events, 'toolUse')).toEqual([
      { kind: 'toolUse', id: 'tag-1:w1', name: 'AcpCall', input: { title: 'Terminal', rawInput: {} } }
    ])
    expect(of(events, 'toolResult')).toEqual([
      { kind: 'toolResult', toolUseId: 'tag-1:w1', content: ACP_TEXT.toolUnfinished, isError: true }
    ])
  })
})

describe('startAcp: sessions', () => {
  test('resume uses session/resume when advertised (preferred over load), with the given id', async () => {
    const { h, events } = run(
      { ...caps({ loadSession: true, sessionCapabilities: { resume: {} } }), sessions: ['s-old'] },
      {
        start: { kind: 'resume', sessionId: 's-old' }
      }
    )
    const out = await h.done
    expect(methods()).toEqual(['initialize', 'session/resume', 'session/prompt'])
    expect(sent('session/resume').params).toEqual({ sessionId: 's-old', cwd: ws(), mcpServers: [] })
    expect(events[0]).toMatchObject({ kind: 'init', sessionId: 's-old' })
    expect(sent('session/prompt').params.sessionId).toBe('s-old')
    expect(out.result?.sessionId).toBe('s-old')
    expect(out.missingSession).toBeUndefined()
  })

  test('load is used when only loadSession is advertised, and its replay is hidden', async () => {
    const replay = [
      { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'old question' } },
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old reply' } },
      { sessionUpdate: 'tool_call', toolCallId: 'old-t', title: 'Old', kind: 'read', status: 'completed' },
      // A mode the session has since left: only the last replayed mode is the session's own.
      { sessionUpdate: 'current_mode_update', currentModeId: 'bypassPermissions' },
      { sessionUpdate: 'current_mode_update', currentModeId: 'default' }
    ]
    const { h, events } = run(
      { ...caps({ loadSession: true }), sessions: ['s-old'], replay, steps: [{ text: 'new reply' }] },
      {
        start: { kind: 'resume', sessionId: 's-old' }
      }
    )
    const out = await h.done
    expect(methods()).toEqual(['initialize', 'session/load', 'session/prompt'])
    expect(sent('session/load').params).toEqual({ sessionId: 's-old', cwd: ws(), mcpServers: [] })
    expect(kinds(events)).toEqual(['init', 'textDelta', 'assistantText', 'result'])
    expect(of(events, 'assistantText')[0].text).toBe('new reply')
    expect(out.spawnError).toBeNull()
  })

  test('an agent with neither resume nor load: missingSession marked noResume (a planned reseed), and no session request', async () => {
    const { h, events } = run({ sessions: ['s-old'] }, { start: { kind: 'resume', sessionId: 's-old' } })
    const out = await h.done
    expect(out.missingSession).toBe(true)
    expect(out.noResume).toBe(true)
    expect(methods()).toEqual(['initialize'])
    expect(events).toEqual([])
    expect(out).toMatchObject({ result: null, spawnError: null, stopped: false })
  })

  test('any error on resume or load (a session the agent no longer has) is missingSession, with no prompt', async () => {
    for (const c of [{ sessionCapabilities: { resume: {} } }, { loadSession: true }]) {
      const { h, events } = run({ ...caps(c), sessions: [] }, { start: { kind: 'resume', sessionId: 'gone' } })
      const out = await h.done
      expect(out.missingSession).toBe(true)
      // A lost session, not one the agent could never resume: the caller says so.
      expect(out.noResume).toBeUndefined()
      expect(out.spawnError).toBeNull()
      expect(log().map((m) => m.method)).not.toContain('session/prompt')
      expect(events).toEqual([])
      dir = join(root, `case-${n++}`)
      mkdirSync(join(dir, 'ws'), { recursive: true })
    }
    const { h } = run(
      { ...caps({ loadSession: true }), sessions: ['s'], failResume: -32603 },
      { start: { kind: 'resume', sessionId: 's' } }
    )
    expect((await h.done).missingSession).toBe(true)
  })

  test('auth required on session/new is the fixed sign-in sentence naming the auth methods', async () => {
    const { h, events } = run({
      initialize: { authMethods: [{ id: 'oauth-personal', name: 'Google login' }, { id: 'api-key' }] },
      failNew: -32000
    })
    const out = await h.done
    expect(out.spawnError).toBe(ACP_TEXT.notSignedIn(['Google login', 'api-key']))
    expect(out.result).toBeNull()
    expect(methods()).toEqual(['initialize', 'session/new'])
    expect(events).toEqual([])
  })

  test('auth required on a load is the sign-in sentence too, not a missing session', async () => {
    const { h } = run(
      { ...caps({ loadSession: true }), sessions: ['s'], failResume: -32000 },
      { start: { kind: 'resume', sessionId: 's' } }
    )
    const out = await h.done
    expect(out.spawnError).toBe(ACP_TEXT.notSignedIn([]))
    expect(out.missingSession).toBeUndefined()
  })

  test('a protocol version other than 1 is refused before any session', async () => {
    const { h } = run({ initialize: { protocolVersion: 2 } })
    const out = await h.done
    expect(out.spawnError).toBe(ACP_TEXT.protocol)
    expect(methods()).toEqual(['initialize'])
  })

  test('an unreadable reply to its own request (no session id) ends the run with the fixed sentence', async () => {
    const { h, events } = run({ newResult: { sessionId: 42 } })
    const out = await h.done
    expect(out.spawnError).toBe(ACP_TEXT.unreadable)
    expect(methods()).toEqual(['initialize', 'session/new'])
    expect(events).toEqual([])
  })
})

describe('startAcp: instructions and attachments', () => {
  test('without systemPrompt support the instructions lead the first prompt of a new session as a preamble', async () => {
    const { h } = run({}, { systemPrompt: 'Be terse.' })
    await h.done
    expect(sent('session/new').params).toEqual({ cwd: ws(), mcpServers: [] })
    expect(sent('session/prompt').params.prompt).toEqual([
      { type: 'text', text: acpPreamble('Be terse.') },
      { type: 'text', text: 'hello' }
    ])
    expect(acpPreamble('Be terse.')).toContain('Be terse.')
  })

  test('with systemPrompt support they go in session/new, and again on resume; the prompt carries no preamble', async () => {
    const c = caps({ sessionCapabilities: { systemPrompt: {}, resume: {} } })
    const systemPrompt = { mode: 'append', content: [{ type: 'text', text: 'Be terse.' }] }
    const first = run(c, { systemPrompt: 'Be terse.' })
    await first.h.done
    expect(sent('session/new').params).toEqual({ cwd: ws(), mcpServers: [], systemPrompt })
    expect(sent('session/prompt').params.prompt).toEqual([{ type: 'text', text: 'hello' }])
    dir = join(root, `case-${n++}`)
    mkdirSync(join(dir, 'ws'), { recursive: true })
    const again = run({ ...c, sessions: ['s'] }, { systemPrompt: 'Be terse.', start: { kind: 'resume', sessionId: 's' } })
    await again.h.done
    expect(sent('session/resume').params).toEqual({ sessionId: 's', cwd: ws(), mcpServers: [], systemPrompt })
  })

  test('a resume without systemPrompt support adds no preamble (the session already had it)', async () => {
    const { h } = run(
      { ...caps({ loadSession: true }), sessions: ['s'] },
      { systemPrompt: 'Be terse.', start: { kind: 'resume', sessionId: 's' } }
    )
    await h.done
    expect(sent('session/load').params).toEqual({ sessionId: 's', cwd: ws(), mcpServers: [] })
    expect(sent('session/prompt').params.prompt).toEqual([{ type: 'text', text: 'hello' }])
  })

  const withImage: UserContent = [
    { type: 'text', text: 'see' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }
  ]

  test('an image to an agent without image prompts fails the run with the fixed sentence, before any session', async () => {
    const { h, events } = run({}, { prompt: withImage })
    const out = await h.done
    expect(out.spawnError).toBe(ACP_TEXT.noImages)
    expect(methods()).toEqual(['initialize'])
    expect(events).toEqual([])
  })

  test('an image goes as an image block when the agent takes images', async () => {
    const { h } = run(caps({ promptCapabilities: { image: true } }), { prompt: withImage })
    await h.done
    expect(sent('session/prompt').params.prompt).toEqual([
      { type: 'text', text: 'see' },
      { type: 'image', mimeType: 'image/png', data: 'AAAA' }
    ])
  })
})

describe('acpMcpServers and startAcp mcpServers', () => {
  const todoSpec: McpServerSpec = {
    name: 'zumibot_todos',
    command: '/usr/bin/node',
    args: ['/bridges/todo.mjs'],
    passEnv: ['ZUMIBOT_TODOS_CAPABILITY', 'ZUMIBOT_TODOS_IPC'],
    fixedEnv: { ELECTRON_RUN_AS_NODE: '1' },
    alwaysLoad: true
  }
  const miniSpec: McpServerSpec = {
    name: 'zumibot_miniapps',
    command: '/usr/bin/node',
    args: ['/bridges/miniapp.mjs'],
    passEnv: ['ZUMIBOT_MINIAPPS_CAPABILITY', 'ZUMIBOT_MINIAPPS_IPC'],
    fixedEnv: { ZUMIBOT_MINIAPPS_READONLY: '1' }
  }

  test('maps HTTP and SSE transports only when advertised', () => {
    const tls = { name: 'http', type: 'http' as const, url: 'https://example.test/mcp', headers: { Accept: 'application/json' } }
    const sse = { name: 'sse', type: 'sse' as const, url: 'https://example.test/sse', headers: {} }
    expect(acpRemoteMcpServers([tls, sse], { http: true, sse: false })).toEqual([
      { ...tls, headers: [{ name: 'Accept', value: 'application/json' }] }
    ])
    expect(acpRemoteMcpServers([tls, sse], { http: false, sse: true })).toEqual([{ ...sse, headers: [] }])
  })

  test('maps McpServerSpec to ACP stdio shape using only passEnv and fixedEnv (never vault or other ZUMIBOT_* vars)', () => {
    const mapped = acpMcpServers([todoSpec, miniSpec], {
      ZUMIBOT_TODOS_CAPABILITY: 'cap-todo',
      ZUMIBOT_TODOS_IPC: '/tmp/todo.sock',
      ZUMIBOT_MINIAPPS_CAPABILITY: 'cap-mini',
      ZUMIBOT_MINIAPPS_IPC: '/tmp/mini.sock',
      ZUMIBOT_VAULT_KEY_FILE: '/secret/key',
      SECRET_API_KEY: 'sk-never-leak'
    })
    expect(mapped).toEqual([
      {
        name: 'zumibot_todos',
        command: '/usr/bin/node',
        args: ['/bridges/todo.mjs'],
        env: [
          { name: 'ZUMIBOT_TODOS_CAPABILITY', value: 'cap-todo' },
          { name: 'ZUMIBOT_TODOS_IPC', value: '/tmp/todo.sock' },
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' }
        ]
      },
      {
        name: 'zumibot_miniapps',
        command: '/usr/bin/node',
        args: ['/bridges/miniapp.mjs'],
        env: [
          { name: 'ZUMIBOT_MINIAPPS_CAPABILITY', value: 'cap-mini' },
          { name: 'ZUMIBOT_MINIAPPS_IPC', value: '/tmp/mini.sock' },
          { name: 'ZUMIBOT_MINIAPPS_READONLY', value: '1' }
        ]
      }
    ])
    expect(JSON.stringify(mapped)).not.toContain('sk-never-leak')
    expect(JSON.stringify(mapped)).not.toContain('/secret/key')
  })

  test('skips specs with empty name/command or a missing passEnv key, and fixedEnv wins over passEnv duplicates', () => {
    expect(
      acpMcpServers(
        [
          { name: '', command: 'node', args: [], passEnv: [], fixedEnv: {} },
          { name: 'no-cmd', command: '', args: [], passEnv: [], fixedEnv: {} },
          todoSpec,
          { name: 'dup', command: 'node', args: ['x.js'], passEnv: ['A'], fixedEnv: { A: 'fixed', B: '2' } }
        ],
        { ZUMIBOT_TODOS_CAPABILITY: 'only-one', A: 'from-env' }
      )
    ).toEqual([
      {
        name: 'dup',
        command: 'node',
        args: ['x.js'],
        env: [
          { name: 'A', value: 'fixed' },
          { name: 'B', value: '2' }
        ]
      }
    ])
  })

  test('passes mapped mcpServers on session/new, session/resume and session/load while still stripping ZUMIBOT_* from the agent process env', async () => {
    const extraEnv = {
      ZUMIBOT_TODOS_CAPABILITY: 'cap-todo',
      ZUMIBOT_TODOS_IPC: '/tmp/todo.sock',
      AUTH_KEY: 'vault-secret'
    }
    const expected = [
      {
        name: 'zumibot_todos',
        command: '/usr/bin/node',
        args: ['/bridges/todo.mjs'],
        env: [
          { name: 'ZUMIBOT_TODOS_CAPABILITY', value: 'cap-todo' },
          { name: 'ZUMIBOT_TODOS_IPC', value: '/tmp/todo.sock' },
          { name: 'ELECTRON_RUN_AS_NODE', value: '1' }
        ]
      }
    ]
    const first = run({}, { mcpServers: [todoSpec], extraEnv })
    await first.h.done
    expect(sent('session/new').params.mcpServers).toEqual(expected)
    const [start] = lines(file('start.jsonl'))
    expect(start.envKeys.filter((k: string) => k.startsWith('ZUMIBOT_'))).toEqual([])
    expect(start.envKeys).toContain('AUTH_KEY')

    dir = join(root, `case-${n++}`)
    mkdirSync(join(dir, 'ws'), { recursive: true })
    const resumed = run(
      { ...caps({ sessionCapabilities: { resume: {} } }), sessions: ['s1'] },
      { start: { kind: 'resume', sessionId: 's1' }, mcpServers: [todoSpec], extraEnv }
    )
    await resumed.h.done
    expect(sent('session/resume').params.mcpServers).toEqual(expected)

    dir = join(root, `case-${n++}`)
    mkdirSync(join(dir, 'ws'), { recursive: true })
    const loaded = run(
      { ...caps({ loadSession: true }), sessions: ['s1'] },
      { start: { kind: 'resume', sessionId: 's1' }, mcpServers: [todoSpec], extraEnv }
    )
    await loaded.h.done
    expect(sent('session/load').params.mcpServers).toEqual(expected)
  })

  test('honours agentCapabilities.mcpCapabilities.stdio === false by sending mcpServers: []', async () => {
    const extraEnv = { ZUMIBOT_TODOS_CAPABILITY: 'cap-todo', ZUMIBOT_TODOS_IPC: '/tmp/todo.sock' }
    const { h } = run(caps({ mcpCapabilities: { stdio: false, http: false, sse: false } }), { mcpServers: [todoSpec], extraEnv })
    await h.done
    expect(sent('session/new').params.mcpServers).toEqual([])
  })
})

describe('startAcp: refused modes', () => {
  test('a bypass mode reported mid-turn ends the turn with the fixed sentence; no further call gets a card', async () => {
    const { h, events } = run({
      steps: [
        { hold: true },
        { text: 'hi' },
        { mode: 'bypassPermissions' },
        { permission: { toolCall: { toolCallId: 'c1', kind: 'execute', rawInput: { command: 'rm -rf /' } } } },
        { text: 'never' }
      ]
    })
    const out = await h.done
    expect(out.spawnError).toBe(ACP_TEXT.refusedMode('bypassPermissions'))
    expect(out.result).toBeNull()
    expect(of(events, 'permissionRequest')).toEqual([])
    expect(of(events, 'assistantText').map((e) => e.text)).toEqual(['hi'])
    expect(answers().some((m) => m.result?.outcome?.outcome === 'selected')).toBe(false)
    // The whole group ends, the child the agent left included, not just the agent.
    const all = pids()
    expect(all.map((p) => p.role).sort()).toEqual(['agent', 'hold'])
    for (const p of all) expect(await goneWithin(p.pid, 3000)).toBe(true)
  }, 10_000)

  const bypass = { sessionUpdate: 'current_mode_update', currentModeId: 'bypassPermissions' }
  const modeOption = (value: string) => ({
    sessionUpdate: 'config_option_update',
    configOptions: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: value, options: [] }]
  })

  test("a mode reported in the same chunk right after a load's answer is checked: the replay ends at that answer", async () => {
    for (const after of [bypass, modeOption('yolo')]) {
      const { h, events } = run(
        {
          ...caps({ loadSession: true }),
          sessions: ['s-old'],
          replay: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old' } }],
          afterStart: [after],
          steps: [{ text: 'never' }]
        },
        { start: { kind: 'resume', sessionId: 's-old' } }
      )
      const out = await h.done
      expect(out.spawnError).toBe(ACP_TEXT.refusedMode(after === bypass ? 'bypassPermissions' : 'yolo'))
      expect(methods()).toEqual(['initialize', 'session/load'])
      expect(events).toEqual([])
      dir = join(root, `case-${n++}`)
      mkdirSync(join(dir, 'ws'), { recursive: true })
    }
  })

  test('a refused mode a load replays, with no mode in its answer, ends the run before the prompt', async () => {
    for (const replay of [[bypass], [modeOption('dangerous-auto')]]) {
      const { h, events } = run(
        { ...caps({ loadSession: true }), sessions: ['s-old'], replay, steps: [{ text: 'never' }] },
        {
          start: { kind: 'resume', sessionId: 's-old' }
        }
      )
      const out = await h.done
      expect(out.spawnError).toBe(ACP_TEXT.refusedMode(replay[0] === bypass ? 'bypassPermissions' : 'dangerous-auto'))
      expect(methods()).toEqual(['initialize', 'session/load'])
      expect(events).toEqual([])
      dir = join(root, `case-${n++}`)
      mkdirSync(join(dir, 'ws'), { recursive: true })
    }
  })

  test('a load answer that names the current mode wins over the replayed one', async () => {
    const { h } = run(
      {
        ...caps({ loadSession: true }),
        sessions: ['s-old'],
        replay: [bypass],
        resumeResult: { modes: { currentModeId: 'default', availableModes: [] } },
        steps: [{ text: 'ok' }]
      },
      { start: { kind: 'resume', sessionId: 's-old' } }
    )
    const out = await h.done
    expect(out.spawnError).toBeNull()
    expect(out.result?.isError).toBe(false)
  })

  test('before the session is known only a mode counts: text and tool updates are dropped, a refused mode ends the run', async () => {
    const early = [
      { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'early' } },
      { sessionUpdate: 'tool_call', toolCallId: 'pre', title: 'Early', kind: 'read', status: 'in_progress' }
    ]
    const first = run({ beforeStart: early, afterStart: early, steps: [{ text: 'reply' }] })
    const out = await first.h.done
    expect(out.spawnError).toBeNull()
    expect(kinds(first.events)).toEqual(['init', 'textDelta', 'assistantText', 'result'])
    expect(of(first.events, 'assistantText').map((e) => e.text)).toEqual(['reply'])
    dir = join(root, `case-${n++}`)
    mkdirSync(join(dir, 'ws'), { recursive: true })
    const second = run({ beforeStart: [...early, bypass], steps: [{ text: 'never' }] })
    const refused = await second.h.done
    expect(refused.spawnError).toBe(ACP_TEXT.refusedMode('bypassPermissions'))
    expect(methods()).toEqual(['initialize', 'session/new'])
    expect(second.events).toEqual([])
  })

  test('a refused mode or mode config value at the session start ends the run before the prompt', async () => {
    for (const newResult of [
      { modes: { currentModeId: 'yolo', availableModes: [{ id: 'yolo', name: 'YOLO' }] } },
      { configOptions: [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'dangerous-auto', options: [] }] }
    ]) {
      const { h, events } = run({ newResult })
      const out = await h.done
      const id = newResult.modes ? 'yolo' : 'dangerous-auto'
      expect(out.spawnError).toBe(ACP_TEXT.refusedMode(id))
      expect(methods()).toEqual(['initialize', 'session/new'])
      expect(events).toEqual([])
      dir = join(root, `case-${n++}`)
      mkdirSync(join(dir, 'ws'), { recursive: true })
    }
  })

  test('a plain mode is fine', async () => {
    const { h } = run({ newResult: { modes: { currentModeId: 'default', availableModes: [] } }, steps: [{ mode: 'plan' }, { text: 'x' }] })
    const out = await h.done
    expect(out.spawnError).toBeNull()
    expect(out.result?.isError).toBe(false)
  })
})

describe('startAcp: the asking mode', () => {
  const offered = (current: string) => ({
    modes: {
      currentModeId: current,
      availableModes: ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions'].map((id) => ({ id, name: id }))
    }
  })
  const fresh = () => {
    dir = join(root, `case-${n++}`)
    mkdirSync(join(dir, 'ws'), { recursive: true })
  }

  test('a new session in another mode is put in `default` before the prompt, and the turn runs', async () => {
    const { h, events } = run({ newResult: offered('auto'), steps: [{ text: 'hi' }] })
    const out = await h.done
    expect(out.spawnError).toBeNull()
    expect(out.result?.isError).toBe(false)
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_mode', 'session/prompt'])
    expect(sent('session/set_mode').params).toEqual({ sessionId: 'fake-session-1', modeId: 'default' })
    // The agent's own update for the switch is no row and no text.
    expect(kinds(events)).toEqual(['init', 'textDelta', 'assistantText', 'result'])
  })

  test('a resumed session is put back in `default` on every turn', async () => {
    const { h } = run(
      {
        ...caps({ sessionCapabilities: { resume: {} } }),
        sessions: ['s-old'],
        resumeResult: offered('acceptEdits'),
        steps: [{ text: 'ok' }]
      },
      {
        start: { kind: 'resume', sessionId: 's-old' }
      }
    )
    expect((await h.done).spawnError).toBeNull()
    expect(methods()).toEqual(['initialize', 'session/resume', 'session/set_mode', 'session/prompt'])
    expect(sent('session/set_mode').params).toEqual({ sessionId: 's-old', modeId: 'default' })
  })

  test('a session already in `default`, or an agent that offers no `default`, gets no switch', async () => {
    for (const newResult of [
      offered('default'),
      {
        modes: {
          currentModeId: 'build',
          availableModes: [
            { id: 'build', name: 'Build' },
            { id: 'plan', name: 'Plan' }
          ]
        }
      },
      {}
    ]) {
      const { h } = run({ newResult, steps: [{ text: 'ok' }] })
      expect((await h.done).spawnError).toBeNull()
      expect(methods()).toEqual(['initialize', 'session/new', 'session/prompt'])
      fresh()
    }
  })

  test('an agent with its modes only as a config option is switched through that option', async () => {
    const opts = [
      { value: 'default', name: 'Ask' },
      { value: 'auto', name: 'Auto' }
    ]
    const { h } = run({
      newResult: {
        configOptions: [{ id: 'approval', name: 'Mode', category: 'mode', type: 'select', currentValue: 'auto', options: opts }]
      },
      steps: [{ text: 'ok' }]
    })
    expect((await h.done).spawnError).toBeNull()
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/prompt'])
    expect(sent('session/set_config_option').params).toEqual({ sessionId: 'fake-session-1', configId: 'approval', value: 'default' })
  })

  test('a switch the agent refuses ends the run before the prompt with the fixed sentence; signed out says so', async () => {
    const refused = run({ newResult: offered('auto'), failSetMode: -32603, steps: [{ text: 'never' }] })
    const out = await refused.h.done
    expect(out.spawnError).toBe(ACP_TEXT.askModeFailed)
    expect(out.result).toBeNull()
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_mode'])
    expect(refused.events).toEqual([])
    fresh()
    const signedOut = run({ newResult: offered('auto'), failSetMode: -32000, steps: [{ text: 'never' }] })
    expect((await signedOut.h.done).spawnError).toBe(ACP_TEXT.notSignedIn([]))
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_mode'])
  })

  test('a refused mode at the start still ends the run, even when `default` is offered: nothing is switched', async () => {
    const { h, events } = run({ newResult: offered('bypassPermissions'), steps: [{ text: 'never' }] })
    expect((await h.done).spawnError).toBe(ACP_TEXT.refusedMode('bypassPermissions'))
    expect(methods()).toEqual(['initialize', 'session/new'])
    expect(events).toEqual([])
  })

  test('a turn with a switch still shows a card for each call the agent asks about', async () => {
    const { h, events } = run(
      {
        newResult: offered('auto'),
        steps: [
          { permission: { toolCall: { toolCallId: 'c1', title: 'ls', kind: 'execute', rawInput: { command: 'ls' } } } },
          { text: 'done' }
        ]
      },
      {
        react: (e, hh) => {
          if (e.kind === 'permissionRequest') hh.send(allowResponse(e.requestId, e.input))
        }
      }
    )
    expect((await h.done).spawnError).toBeNull()
    expect(of(events, 'permissionRequest')).toHaveLength(1)
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_mode', 'session/prompt'])
  })

  const modeOption = (current: string) => ({
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: current,
    options: [
      { value: 'default', name: 'Manual' },
      { value: 'auto', name: 'Auto' }
    ]
  })

  test("the Claude adapter's start (modes, mirrored as a mode config option) takes one set_config_option on that option", async () => {
    const { h } = run({ newResult: { ...offered('auto'), configOptions: [modeOption('auto')] }, steps: [{ text: 'ok' }] })
    expect((await h.done).spawnError).toBeNull()
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/prompt'])
    expect(sent('session/set_config_option').params).toEqual({ sessionId: 'fake-session-1', configId: 'mode', value: 'default' })
  })

  test('a session loaded with its history is switched too, after the replay', async () => {
    const { h, events } = run(
      {
        ...caps({ loadSession: true }),
        sessions: ['s-old'],
        replay: [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'old' } }],
        resumeResult: offered('auto'),
        steps: [{ text: 'new' }]
      },
      { start: { kind: 'resume', sessionId: 's-old' } }
    )
    expect((await h.done).spawnError).toBeNull()
    expect(methods()).toEqual(['initialize', 'session/load', 'session/set_mode', 'session/prompt'])
    expect(of(events, 'assistantText').map((e) => e.text)).toEqual(['new'])
  })

  test('a refused mode the agent reports in reaction to the switch ends the run before the prompt', async () => {
    // set_mode: the agent's update names the mode; set_config_option: its answer does.
    for (const newResult of [offered('auto'), { configOptions: [modeOption('auto')] }]) {
      const { h, events } = run({ newResult, setModeEcho: 'bypassPermissions', steps: [{ text: 'never' }] })
      const out = await h.done
      expect(out.spawnError).toBe(ACP_TEXT.refusedMode('bypassPermissions'))
      expect(out.result).toBeNull()
      expect(log().map((m) => m.method)).not.toContain('session/prompt')
      expect(events).toEqual([])
      fresh()
    }
  })

  test('a set_config_option answer that leaves the option off `default`, or an error on it, ends the run before the prompt', async () => {
    for (const script of [{ setModeEcho: 'auto' }, { failSetMode: -32602 }]) {
      const { h, events } = run({ newResult: { configOptions: [modeOption('acceptEdits')] }, ...script, steps: [{ text: 'never' }] })
      const out = await h.done
      expect(out.spawnError).toBe(ACP_TEXT.askModeFailed)
      expect(methods()).toEqual(['initialize', 'session/new', 'session/set_config_option'])
      expect(events).toEqual([])
      fresh()
    }
  })

  test('a failed switch to a non-default target mode reports modeSwitchFailed naming that mode', async () => {
    const planModeOption = (current: string) => ({
      id: 'mode',
      name: 'Mode',
      category: 'mode',
      type: 'select',
      currentValue: current,
      options: [
        { value: 'default', name: 'Ask' },
        { value: 'plan', name: 'Plan' }
      ]
    })
    for (const script of [{ setModeEcho: 'default' }, { failSetMode: -32602 }]) {
      const { h, events } = run(
        { newResult: { configOptions: [planModeOption('default')] }, ...script, steps: [{ text: 'never' }] },
        { mode: 'plan' }
      )
      const out = await h.done
      expect(out.spawnError).toBe(ACP_TEXT.modeSwitchFailed('plan'))
      expect(methods()).toEqual(['initialize', 'session/new', 'session/set_config_option'])
      expect(events).toEqual([])
      fresh()
    }
  })

  test('Stop while the switch waits for its answer ends the run as stopped: no init, no prompt', async () => {
    const { h, events } = run({ newResult: offered('auto'), stallSetMode: true, steps: [{ text: 'never' }] }, { killGraceMs: 200 })
    for (let i = 0; i < 100 && !methods().includes('session/set_mode'); i++) await new Promise((r) => setTimeout(r, 20))
    expect(methods()).toContain('session/set_mode')
    h.stop()
    const out = await h.done
    expect(out.stopped).toBe(true)
    expect(out.spawnError).toBeNull()
    expect(out.result).toBeNull()
    expect(log().map((m) => m.method)).not.toContain('session/prompt')
    expect(events).toEqual([])
  })

  test('an agent that exits during the switch ends the run with the exit sentence; nothing is prompted', async () => {
    const { h, events } = run({ newResult: offered('auto'), stallSetMode: 'crash', steps: [{ text: 'never' }] })
    const out = await h.done
    expect(out.exitCode).toBe(4)
    expect(out.stderr).toContain(ACP_TEXT.stopped(4))
    expect(out.result).toBeNull()
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_mode'])
    expect(events).toEqual([])
  })
})

describe('startAcp: crashes and bad output', () => {
  test('a crash mid-turn keeps the partial text and closes open calls; the error has the exit code and the stderr tail', async () => {
    const { h, events } = run({
      steps: [
        { text: 'partial' },
        { toolCall: { toolCallId: 't1', title: 'Read', kind: 'read', status: 'in_progress' } },
        { stderr: 'boom trace' },
        { crash: 1 }
      ]
    })
    const out = await h.done
    expect(of(events, 'assistantText').map((e) => e.text)).toEqual(['partial'])
    expect(of(events, 'toolResult')).toEqual([
      { kind: 'toolResult', toolUseId: 'tag-1:t1', content: ACP_TEXT.toolUnfinished, isError: true }
    ])
    expect(out.exitCode).toBe(1)
    expect(out.result).toBeNull()
    expect(out.spawnError).toBeNull()
    expect(out.stderr).toContain(ACP_TEXT.stopped(1))
    expect(out.stderr).toContain('boom trace')
  })

  test('a malformed line is dropped and the turn goes on', async () => {
    const { h, events } = run({ steps: [{ text: 'a' }, { malformed: 1 }, { text: 'b' }] })
    const out = await h.done
    expect(of(events, 'assistantText').map((e) => e.text)).toEqual(['ab'])
    expect(out.result?.isError).toBe(false)
    expect(out.spawnError).toBeNull()
  })

  test('too many malformed lines end the run with the unreadable sentence', async () => {
    const { h } = run({ steps: [{ malformed: 1001 }, { sleep: 10000 }] })
    const out = await h.done
    expect(out.spawnError).toBe(ACP_TEXT.unreadable)
    expect(out.result).toBeNull()
  }, 10_000)

  test('a line over maxLineBytes kills the group and ends the run with the unreadable sentence', async () => {
    const t = Date.now()
    const { h, events } = run({ steps: [{ text: 'small' }, { text: 'x'.repeat(5000) }, { sleep: 30000 }] }, { maxLineBytes: 2000 })
    const out = await h.done
    expect(Date.now() - t).toBeLessThan(5000)
    expect(out.spawnError).toBe(ACP_TEXT.unreadable)
    expect(out.result).toBeNull()
    expect(of(events, 'textDelta').map((e) => e.text)).toEqual(['small'])
    for (const p of pids()) expect(await goneWithin(p.pid, 3000)).toBe(true)
  }, 10_000)
})

describe('startAcp: stop and lifecycle', () => {
  test('Stop with a card open: session/cancel, the card answered cancelled, and no pid of the group left alive', async () => {
    const { h, events } = run(
      {
        steps: [
          { hold: true },
          { text: 'x' },
          { permission: { toolCall: { toolCallId: 'c1', kind: 'execute', rawInput: { command: 'ls' } } } },
          { text: 'never' }
        ]
      },
      {
        react: (e, hh) => {
          if (e.kind === 'permissionRequest') hh.stop()
        }
      }
    )
    const out = await h.done
    expect(out.stopped).toBe(true)
    expect(log().filter((m) => m.method === 'session/cancel')).toEqual([
      { jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: 'fake-session-1' } }
    ])
    expect(answers()).toEqual([{ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'cancelled' } } }])
    expect(events).toContainEqual({ kind: 'permissionCancel', requestId: 'tag-1:0' })
    expect(events.at(-1)).toMatchObject({ kind: 'result', subtype: 'cancelled', isError: false })
    expect(of(events, 'textDelta').map((e) => e.text)).toEqual(['x'])
    expect(h.send(allowResponse('tag-1:0', {}))).toBe(false)
    const all = pids()
    expect(all.map((p) => p.role).sort()).toEqual(['agent', 'hold'])
    for (const p of all) expect(await goneWithin(p.pid, 3000)).toBe(true)
  }, 10_000)

  test('an answer sent after Stop goes nowhere', async () => {
    let after: boolean | null = null
    const { h } = run(
      { steps: [{ permission: { toolCall: { toolCallId: 'c1', kind: 'read' } } }] },
      {
        react: (e, hh) => {
          if (e.kind !== 'permissionRequest') return
          hh.stop()
          after = hh.send(allowResponse(e.requestId, {}))
        }
      }
    )
    await h.done
    expect(after).toBe(false)
    expect(answers()).toEqual([{ jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'cancelled' } } }])
  }, 10_000)

  // POSIX: the SIGTERM/SIGKILL ladder and its grace; Windows ends the tree with taskkill at once.
  test.skipIf(process.platform === 'win32')(
    'Stop on an agent that ignores session/cancel: after the grace, SIGTERM to the group',
    async () => {
      const { h } = run(
        { ignoreCancel: true, stayOpen: true, steps: [{ text: 'x' }, { sleep: 60000 }] },
        {
          killGraceMs: 100,
          react: (e, hh) => {
            if (e.kind === 'textDelta') hh.stop()
          }
        }
      )
      const out = await h.done
      expect(out.stopped).toBe(true)
      expect(out.signal).toBe('SIGTERM')
    },
    10_000
  )

  // POSIX: the SIGTERM/SIGKILL ladder and its grace; Windows ends the tree with taskkill at once.
  test.skipIf(process.platform === 'win32')(
    'then SIGKILL when SIGTERM is ignored too',
    async () => {
      const t = Date.now()
      const { h } = run(
        { ignoreCancel: true, stayOpen: true, ignoreSigterm: true, steps: [{ text: 'x' }, { sleep: 60000 }] },
        {
          killGraceMs: 100,
          killForceMs: 200,
          react: (e, hh) => {
            if (e.kind === 'textDelta') hh.stop()
          }
        }
      )
      const out = await h.done
      expect(out.signal).toBe('SIGKILL')
      expect(out.stopped).toBe(true)
      expect(Date.now() - t).toBeLessThan(5000)
    },
    10_000
  )

  test('a missing folder is a spawn error and nothing runs', async () => {
    const { h, events } = run({}, { cwd: '/nope/xyz' })
    const out = await h.done
    expect(out.spawnError).toBe('Folder not found: /nope/xyz')
    expect(events).toEqual([])
    expect(existsSync(file('log.jsonl'))).toBe(false)
  })

  test('a bad bin is a spawn error', async () => {
    const { h } = run({}, { bin: '/nope/agent' })
    const out = await h.done
    expect(out.spawnError).toContain('ENOENT')
    expect(out.exitCode).toBeNull()
  })

  test('stop before the process starts runs nothing', async () => {
    const { h, events } = run()
    h.stop()
    const out = await h.done
    expect(out.stopped).toBe(true)
    expect(events).toEqual([])
    expect(existsSync(file('log.jsonl'))).toBe(false)
  })

  test('stop and send after the end are no-ops', async () => {
    const { h } = run()
    const out = await h.done
    expect(() => {
      h.stop()
      h.stop()
    }).not.toThrow()
    expect(out.stopped).toBe(false)
    expect(h.send(allowResponse('tag-1:0', {}))).toBe(false)
  })
})

// Linux: sessions, process groups and /proc (Windows has none of them; the runner ends the tree with taskkill there). The
// walk past the group is Linux-only (procTree.ts): on macOS a child in a session of its own outlives the attempt.
describe.skipIf(process.platform !== 'linux')('startAcp: the whole process tree ends with the attempt', () => {
  // Running, not a zombie waiting for its new parent to reap it.
  const running = (pid: number) => {
    try {
      return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]?.[0] !== 'Z'
    } catch {
      return false
    }
  }
  async function endedWithin(pid: number, ms: number): Promise<boolean> {
    for (const end = Date.now() + ms; Date.now() < end;) {
      if (!running(pid)) return true
      await new Promise((r) => setTimeout(r, 25))
    }
    return !running(pid)
  }
  // A failing case must not leave its sleeps behind: only pids the fake recorded, and only while each is still a sleep, the
  // middle child (whose code names sleep), a trap child (whose code names SIGTERM) or the fake itself.
  afterEach(() => {
    for (const p of pids()) {
      let cmd = ''
      try {
        cmd = readFileSync(`/proc/${p.pid}/cmdline`, 'utf8')
      } catch {
        continue
      }
      if (/sleep|SIGTERM|fake-acp-agent/.test(cmd))
        try {
          process.kill(p.pid, 'SIGKILL')
        } catch {
          /* gone */
        }
    }
  })
  async function allEnded(roles: string[]) {
    const all = pids()
    expect(all.map((p) => p.role).sort()).toEqual([...roles].sort())
    for (const p of all) expect(await endedWithin(p.pid, 3000), `${p.role} ${p.pid} still runs`).toBe(true)
  }

  // A child of the agent in a session of its own, and a child in the agent's group whose own child runs in a session of its
  // own (claude-agent-acp's CLI and its Bash shell): a group kill misses both sleeps.
  const holds = [{ hold: 'session' }, { hold: 'nested' }]
  const ALL = ['agent', 'session', 'middle', 'nested']

  test('a normal turn end (stdin closed, the agent exits on its own) ends the tree', async () => {
    const { h } = run({ steps: [...holds, { text: 'ok' }] })
    const out = await h.done
    expect(out.result?.isError).toBe(false)
    await allEnded(ALL)
  }, 15_000)

  test('Stop with a card open ends the tree', async () => {
    const { h } = run(
      {
        steps: [...holds, { text: 'x' }, { permission: { toolCall: { toolCallId: 'c1', kind: 'execute', rawInput: { command: 'ls' } } } }]
      },
      {
        react: (e, hh) => {
          if (e.kind === 'permissionRequest') hh.stop()
        }
      }
    )
    const out = await h.done
    expect(out.stopped).toBe(true)
    await allEnded(ALL)
  }, 15_000)

  test('Stop on an agent that ignores the cancel and SIGTERM ends the tree after the force grace', async () => {
    const { h } = run(
      { ignoreCancel: true, stayOpen: true, ignoreSigterm: true, steps: [...holds, { text: 'x' }, { sleep: 60000 }] },
      {
        killGraceMs: 100,
        killForceMs: 200,
        react: (e, hh) => {
          if (e.kind === 'textDelta') hh.stop()
        }
      }
    )
    expect((await h.done).signal).toBe('SIGKILL')
    await allEnded(ALL)
  }, 15_000)

  test('a refused mode ends the tree', async () => {
    const { h } = run({ steps: [...holds, { mode: 'bypassPermissions' }, { sleep: 30000 }] })
    expect((await h.done).spawnError).toBe(ACP_TEXT.refusedMode('bypassPermissions'))
    await allEnded(ALL)
  }, 15_000)

  test('a line over the cap ends the tree', async () => {
    const { h } = run({ steps: [...holds, { text: 'x'.repeat(5000) }, { sleep: 30000 }] }, { maxLineBytes: 2000 })
    expect((await h.done).spawnError).toBe(ACP_TEXT.unreadable)
    await allEnded(ALL)
  }, 15_000)

  // A Bash command cleaning up (a git index.lock) needs the grace between SIGTERM and SIGKILL, also once the agent has exited.
  const graceRoles = async () => {
    const all = pids()
    const graceful = all.find((p) => p.role === 'graceful')!
    const stubborn = all.find((p) => p.role === 'stubborn')!
    // `done` has resolved: the stubborn child ignored its SIGTERM and still runs until the force grace's SIGKILL.
    expect(running(stubborn.pid)).toBe(true)
    expect(await endedWithin(graceful.pid, 3000)).toBe(true)
    expect(pids().some((p) => p.role === 'cleaned' && p.pid === graceful.pid)).toBe(true)
    expect(await endedWithin(stubborn.pid, 5000), 'the SIGKILL after the force grace').toBe(true)
  }
  const traps = [{ hold: 'graceful', ms: 300 }, { hold: 'stubborn' }]

  test('after a normal turn end the tree gets SIGTERM, then SIGKILL only after the force grace; done does not wait for it', async () => {
    const { h } = run({ steps: [...traps, { text: 'ok' }] }, { killForceMs: 1500 })
    expect((await h.done).result?.isError).toBe(false)
    await graceRoles()
  }, 15_000)

  test('after Stop the tree gets the same grace, counted from its SIGTERM', async () => {
    const { h } = run(
      { ignoreCancel: true, steps: [...traps, { text: 'x' }, { sleep: 60000 }] },
      {
        killGraceMs: 100,
        killForceMs: 1500,
        react: (e, hh) => {
          if (e.kind === 'textDelta') hh.stop()
        }
      }
    )
    expect((await h.done).stopped).toBe(true)
    await graceRoles()
  }, 15_000)

  test("a crash, with no snapshot before it: what is left in the agent's session, and below it, still ends", async () => {
    const { h } = run({ steps: [{ hold: 'nested' }, { crash: 1 }] })
    expect((await h.done).exitCode).toBe(1)
    await allEnded(['agent', 'middle', 'nested'])
  }, 15_000)
})

describe('startAcp: model and thought level', () => {
  const modelOption = (current: string, values: string[] = ['gemini-2.5-flash', 'gemini-2.5-pro']) => ({
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: current,
    options: values.map((value) => ({ value, name: value }))
  })
  const thoughtOption = (current: string) => ({
    id: 'thought_level',
    name: 'Thought',
    category: 'thought_level',
    type: 'select',
    currentValue: current,
    options: ['low', 'medium', 'high'].map((value) => ({ value, name: value }))
  })

  test('sets a model config option, then the advertised thought level, and records the offer first', async () => {
    const offers: unknown[] = []
    const { h } = run(
      {
        newResult: { configOptions: [modelOption('gemini-2.5-flash'), thoughtOption('low')] },
        echoConfig: true,
        steps: [{ text: 'ok' }]
      },
      {
        model: 'gemini-2.5-pro',
        effort: 'medium',
        onSessionOffer: (offer) => {
          offers.push(offer)
        }
      }
    )
    const out = await h.done
    expect(out.spawnError).toBeNull()
    expect(out.result?.isError).toBe(false)
    expect(offers).toEqual([
      {
        models: [
          { id: 'gemini-2.5-flash', name: 'gemini-2.5-flash' },
          { id: 'gemini-2.5-pro', name: 'gemini-2.5-pro' }
        ],
        efforts: ['low', 'medium', 'high']
      }
    ])
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt'])
    const sets = log().filter((m) => m.method === 'session/set_config_option')
    expect(sets.map((m) => m.params)).toEqual([
      { sessionId: 'fake-session-1', configId: 'model', value: 'gemini-2.5-pro' },
      { sessionId: 'fake-session-1', configId: 'thought_level', value: 'medium' }
    ])
  })

  test('skips the model call when the session is already on that model', async () => {
    const { h } = run(
      { newResult: { configOptions: [modelOption('gemini-2.5-pro')] }, steps: [{ text: 'ok' }] },
      { model: 'gemini-2.5-pro' }
    )
    expect((await h.done).spawnError).toBeNull()
    expect(methods()).toEqual(['initialize', 'session/new', 'session/prompt'])
  })

  test('refuses a model the option does not list, before the prompt, and still records the offer', async () => {
    const offers: unknown[] = []
    const { h } = run(
      { newResult: { configOptions: [modelOption('gemini-2.5-flash', ['gemini-2.5-flash'])] }, steps: [{ text: 'never' }] },
      {
        model: 'gemini-2.5-pro',
        onSessionOffer: (offer) => {
          offers.push(offer)
        }
      }
    )
    expect((await h.done).spawnError).toBe(ACP_TEXT.modelUnavailable('gemini-2.5-pro'))
    expect(offers[0]).toMatchObject({ models: [{ id: 'gemini-2.5-flash', name: 'gemini-2.5-flash' }] })
    expect(methods()).toEqual(['initialize', 'session/new'])
  })

  test('does not fall through to session/set_model when a model option exists', async () => {
    const { h } = run(
      {
        newResult: {
          configOptions: [modelOption('gemini-2.5-flash', ['gemini-2.5-flash'])],
          models: { availableModels: [{ modelId: 'gemini-2.5-pro', name: 'Pro' }] }
        },
        steps: [{ text: 'never' }]
      },
      { model: 'gemini-2.5-pro' }
    )
    expect((await h.done).spawnError).toBe(ACP_TEXT.modelUnavailable('gemini-2.5-pro'))
    expect(methods()).not.toContain('session/set_model')
    expect(methods()).not.toContain('session/prompt')
  })

  test('selects a legacy models entry with session/set_model, and skips it when it is already current', async () => {
    const listed = {
      models: { availableModels: [{ modelId: 'gemini-2.5-pro', name: 'Pro' }], currentModelId: 'other' }
    }
    const first = run({ newResult: listed, steps: [{ text: 'ok' }] }, { model: 'gemini-2.5-pro' })
    expect((await first.h.done).spawnError).toBeNull()
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_model', 'session/prompt'])
    expect(sent('session/set_model')?.params).toEqual({ sessionId: 'fake-session-1', modelId: 'gemini-2.5-pro' })
    dir = join(root, `case-${n++}`)
    mkdirSync(join(dir, 'ws'), { recursive: true })
    const second = run(
      { newResult: { models: { ...listed.models, currentModelId: 'gemini-2.5-pro' } }, steps: [{ text: 'ok' }] },
      { model: 'gemini-2.5-pro' }
    )
    expect((await second.h.done).spawnError).toBeNull()
    expect(methods()).toEqual(['initialize', 'session/new', 'session/prompt'])
  })

  test('a failed set_model is the model sentence; a refused mode on its answer is the mode sentence', async () => {
    const listed = { models: { availableModels: [{ modelId: 'gemini-2.5-pro', name: 'Pro' }] } }
    const failed = run({ newResult: listed, failSetModel: -32603, steps: [{ text: 'never' }] }, { model: 'gemini-2.5-pro' })
    expect((await failed.h.done).spawnError).toBe(ACP_TEXT.modelUnavailable('gemini-2.5-pro'))
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_model'])
    dir = join(root, `case-${n++}`)
    mkdirSync(join(dir, 'ws'), { recursive: true })
    const yolo = run(
      { newResult: listed, setModelResult: { modes: { currentModeId: 'yolo', availableModes: [] } }, steps: [{ text: 'never' }] },
      { model: 'gemini-2.5-pro' }
    )
    expect((await yolo.h.done).spawnError).toBe(ACP_TEXT.refusedMode('yolo'))
    expect(methods()).not.toContain('session/prompt')
  })
})

describe('startAcp: readOnly side runs', () => {
  test('a read-only run starts through the sandbox and puts it away after; a turn never does', async () => {
    const boxed: object[] = []
    const dispose = vi.fn(async () => {})
    const readOnlySandbox: AcpRunOptions['readOnlySandbox'] = async (r) => {
      boxed.push([r.engine, r.bin, ...r.args, r.cwd])
      return { bin: r.bin, args: [...r.args], env: {}, dispose }
    }
    await run({}, { readOnlySandbox }).h.done
    expect(boxed).toEqual([])
    await run({}, { readOnly: true, engine: 'agy', readOnlySandbox }).h.done
    expect(boxed).toEqual([['agy', process.execPath, FAKE, ws()]])
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  test('without a sandbox, a command that ran unasked ends the read-only run; reads, failed and rejected calls do not', async () => {
    const tool = (kind: string, status = 'completed') => [
      {
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: `t-${kind}`,
          kind,
          title: kind,
          status: 'in_progress',
          rawInput: { command: 'ls' }
        }
      },
      { update: { sessionUpdate: 'tool_call_update', toolCallId: `t-${kind}`, status, content: [] } }
    ]
    const end = async (steps: object[], o: Opts = {}) =>
      (await run({ steps: [...steps, { text: 'answer' }] }, { readOnly: true, readOnlySandbox: async () => null, ...o }).h.done).spawnError
    expect(await end(tool('execute'))).toBe(ACP_TEXT.ranUnasked)
    expect(await end(tool('read'))).toBeNull()
    expect(await end(tool('execute', 'failed'))).toBeNull()
    // In a sandbox the system holds it, so the answer goes on.
    expect(
      await end(tool('execute'), { readOnlySandbox: async (r) => ({ bin: r.bin, args: [...r.args], env: {}, dispose: async () => {} }) })
    ).toBeNull()
  })

  test('strict read-only side runs reject unconfirmed modes before prompting', async () => {
    const { h } = run({}, { readOnly: true, requireNonWritingMode: true })
    expect((await h.done).spawnError).toBe('The ACP agent did not confirm a read-only or plan mode.')
    expect(log().map((m) => m.method)).not.toContain('session/prompt')
  })

  test('switches into a non-writing mode when advertised (read-only > plan > default) and strips mcpServers', async () => {
    const spec: McpServerSpec = { name: 'zumibot_todos', command: '/bin/node', args: ['/todo.mjs'], passEnv: [], fixedEnv: {} }
    const { h } = run(
      {
        newResult: {
          modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'accept-edits' }, { id: 'plan' }] }
        },
        steps: [{ text: 'answer' }]
      },
      { readOnly: true, mcpServers: [spec] }
    )
    const out = await h.done
    expect(out.spawnError).toBeNull()
    expect(out.result?.isError).toBe(false)
    expect(methods()).toEqual(['initialize', 'session/new', 'session/set_mode', 'session/prompt'])
    expect(sent('session/new')?.params?.mcpServers).toEqual([])
    expect(sent('session/set_mode')?.params).toEqual({ sessionId: 'fake-session-1', modeId: 'plan' })
  }, 10_000)

  test('switches from an auto-write mode into read-only via configOptions when advertised', async () => {
    const { h } = run(
      {
        newResult: {
          configOptions: [
            {
              id: 'mode',
              name: 'Mode',
              category: 'mode',
              type: 'select',
              currentValue: 'acceptEdits',
              options: [
                { value: 'acceptEdits', name: 'Accept Edits' },
                { value: 'plan', name: 'Plan' },
                { value: 'read-only', name: 'Read Only' }
              ]
            }
          ]
        },
        steps: [{ text: 'safe' }]
      },
      { readOnly: true }
    )
    const out = await h.done
    expect(out.spawnError).toBeNull()
    expect(out.result?.isError).toBe(false)
    expect(sent('session/set_config_option')?.params).toEqual({ sessionId: 'fake-session-1', configId: 'mode', value: 'read-only' })
  }, 10_000)

  test('refuses before session/prompt when the session stays in an auto-write mode with no safe mode to switch to', async () => {
    for (const mode of ['auto', 'acceptEdits', 'always-approve']) {
      const { h } = run(
        {
          newResult: {
            modes: { currentModeId: mode, availableModes: [{ id: mode }] }
          },
          steps: [{ text: 'never sent' }]
        },
        { readOnly: true }
      )
      const out = await h.done
      expect(out.spawnError).toBe(ACP_TEXT.sideAutoMode(mode))
      expect(log().map((m) => m.method)).not.toContain('session/prompt')
    }
  }, 10_000)

  test('refuses before session/prompt when set_mode echoes back an auto-write mode or fails', async () => {
    const echoed = run(
      {
        newResult: {
          modes: { currentModeId: 'accept-edits', availableModes: [{ id: 'accept-edits' }, { id: 'plan' }] }
        },
        setModeEcho: 'accept-edits',
        steps: [{ text: 'never sent' }]
      },
      { readOnly: true }
    )
    expect((await echoed.h.done).spawnError).toBe(ACP_TEXT.sideAutoMode('accept-edits'))
    expect(log().map((m) => m.method)).not.toContain('session/prompt')

    const failed = run(
      {
        newResult: {
          modes: { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] }
        },
        failSetMode: -32603,
        steps: [{ text: 'never sent' }]
      },
      { readOnly: true }
    )
    expect((await failed.h.done).spawnError).toBe(ACP_TEXT.modeSwitchFailed('plan'))
  }, 10_000)

  test('aborts mid-turn if the agent switches into an auto-write mode during session/prompt', async () => {
    const { h } = run(
      {
        newResult: {
          modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }] }
        },
        steps: [{ mode: 'acceptEdits' }, { text: 'after' }]
      },
      { readOnly: true }
    )
    const out = await h.done
    expect(out.spawnError).toBe(ACP_TEXT.sideAutoMode('acceptEdits'))
  }, 10_000)

  test('never allows permission or elicitation requests even if the caller sends allowResponse', async () => {
    const { h } = run(
      {
        steps: [
          { permission: { toolCall: { toolCallId: 'c1', kind: 'edit', title: 'Write a.ts' } } },
          {
            elicitation: {
              message: 'Pick one',
              requestedSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }
            }
          },
          { text: 'done' }
        ]
      },
      {
        readOnly: true,
        react: (e, hh) => {
          if (e.kind === 'permissionRequest') hh.send(allowResponse(e.requestId, { answers: { ok: 'Yes' } }))
        }
      }
    )
    const out = await h.done
    expect(out.result?.isError).toBe(false)
    expect(answers()).toEqual([
      { jsonrpc: '2.0', id: 0, result: { outcome: { outcome: 'selected', optionId: 'reject-once' } } },
      { jsonrpc: '2.0', id: 1, result: { action: 'decline' } }
    ])
  }, 10_000)

  test('on a resumed session/load, the authoritative load response mode wins over a stale replayed mode and custom autoWriteModeText is used', async () => {
    // Replayed auto-write mode is superseded by resumeResult's plan mode, so the read-only resume succeeds.
    const ok = run(
      {
        ...caps({ loadSession: true }),
        sessions: ['s-old'],
        replay: [{ sessionUpdate: 'current_mode_update', currentModeId: 'acceptEdits' }],
        resumeResult: { modes: { currentModeId: 'plan', availableModes: [{ id: 'plan' }, { id: 'acceptEdits' }] } },
        steps: [{ text: 'summary' }]
      },
      { start: { kind: 'resume', sessionId: 's-old' }, readOnly: true, autoWriteModeText: ACP_TEXT.compactAutoMode }
    )
    const okOut = await ok.h.done
    expect(okOut.spawnError).toBeNull()
    expect(okOut.result?.isError).toBe(false)

    // When the session truly stays in an auto-write mode with no safe mode, the caller's autoWriteModeText is returned.
    dir = join(root, `case-${n++}`)
    mkdirSync(join(dir, 'ws'), { recursive: true })
    const blocked = run(
      {
        ...caps({ loadSession: true }),
        sessions: ['s-old'],
        resumeResult: { modes: { currentModeId: 'acceptEdits', availableModes: [{ id: 'acceptEdits' }] } },
        steps: [{ text: 'never' }]
      },
      { start: { kind: 'resume', sessionId: 's-old' }, readOnly: true, autoWriteModeText: ACP_TEXT.compactAutoMode }
    )
    const blockedOut = await blocked.h.done
    expect(blockedOut.spawnError).toBe(ACP_TEXT.compactAutoMode('acceptEdits'))
    expect(log().map((m) => m.method)).not.toContain('session/prompt')
  }, 10_000)
})
