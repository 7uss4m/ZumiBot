import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { ServerMode } from '@zumibot/shared/chatRun'
import { ACP_TEXT } from '@zumibot/shared/acp'
import { AGY_REFUSALS, engineCaps } from '@zumibot/shared/engine'
import { createAgyInfo, listAgyModels, parseAgyModels, stripAgyEffortSuffix } from '../../src/core/agy/agyInfo'
import { agyAcpMode, agyArgs, agyEngine, agyFileModel, agyModel, agyStartOf, agyTurnMode } from '../../src/core/engines/agyEngine'
import { modelConfigSwitches, startAcp, thoughtSwitchFor, type AcpRunOptions } from '../../src/core/acp/acpRunner'
import { acpRememberable, classifyTool } from '../../src/core/acp/acpTools'
import { AttachmentStore } from '../../src/core/attachments/attachmentStore'
import { ChatService, EFFORT_REFUSED, type ChatServiceDeps } from '../../src/core/chat/chatService'
import { agentAllowKey, allowKey } from '../../src/core/chat/controlProtocol'
import type { RunHandle } from '../../src/core/engines/engine'
import type { McpServerSpec } from '../../src/core/ipc/mcpSpec'
import { recallSystem } from '../../src/core/recall/recallPrompt'
import { SCREEN_SYSTEM } from '../../src/core/screen/screenPrompt'
import { ChatStore } from '../../src/core/store/chatStore'
import { TODO_SYSTEM } from '../../src/core/todos/todoPrompt'
import { VAULT_SYSTEM } from '../../src/core/vault/vaultPrompt'
import { writeFakeNodeBin } from '../support/fakeBin'

const stubHandle = (): RunHandle => ({
  stop: () => {},
  send: () => false,
  done: Promise.resolve({ exitCode: 0, signal: null, stderr: '', spawnError: null, result: null, stopped: false })
})

const temps: string[] = []
function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'zumibot-agy-test-'))
  temps.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('stripAgyEffortSuffix', () => {
  test('strips trailing effort suffixes and preserves suffix-free IDs', () => {
    expect(stripAgyEffortSuffix('gemini-4-neon-low')).toBe('gemini-4-neon')
    expect(stripAgyEffortSuffix('gemini-4-neon-medium')).toBe('gemini-4-neon')
    expect(stripAgyEffortSuffix('gemini-4-neon-high')).toBe('gemini-4-neon')
    expect(stripAgyEffortSuffix('gemini-4-neon-xhigh')).toBe('gemini-4-neon')
    expect(stripAgyEffortSuffix('gemini-4-neon-max')).toBe('gemini-4-neon')
    expect(stripAgyEffortSuffix('claude-opus-5-5-high')).toBe('claude-opus-5-5')
    expect(stripAgyEffortSuffix('gemini-pro-orchestrator-neon')).toBe('gemini-pro-orchestrator-neon')
    expect(stripAgyEffortSuffix('gemini-pro-orchestrator')).toBe('gemini-pro-orchestrator')
    expect(stripAgyEffortSuffix('gemini-pro-orchestrator-argon')).toBe('gemini-pro-orchestrator-argon')
  })
})

describe('parseAgyModels', () => {
  test('parses model IDs, strips ANSI escapes/spinner frames, and deduplicates effort variants', () => {
    const raw = [
      '\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)',
      'gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)',
      '\x1b[32mgemini-4-neon-medium\x1b[0m           Gemini 4 Neon (Medium)',
      'gemini-4-neon-low              Gemini 4 Neon (Low)',
      'claude-opus-5-5-high           Claude Opus 5.5 (High)',
      'claude-opus-5-5-medium         Claude Opus 5.5 (Medium)',
      'gemini-pro-orchestrator-neon   Gemini Pro Orchestrator Neon',
      'gemini-pro-orchestrator        Gemini Pro Orchestrator',
      'gemini-pro-orchestrator-argon  Gemini Pro Orchestrator Argon',
      'gemini-4-neon-high             duplicate',
      'Models',
      ''
    ].join('\n')
    expect(parseAgyModels(raw)).toEqual([
      'gemini-4-neon',
      'claude-opus-5-5',
      'gemini-pro-orchestrator-neon',
      'gemini-pro-orchestrator',
      'gemini-pro-orchestrator-argon'
    ])
  })
})

describe('createAgyInfo & listAgyModels', () => {
  test('returns found: false when agy is not installed', async () => {
    const info = createAgyInfo({ locate: async () => null, list: async () => ['gemini-4-neon-high'] })
    expect(await info()).toEqual({ found: false, models: [] })
  })

  test('caches the first non-empty model list and shares inflight listings', async () => {
    const list = vi.fn(async () => ['gemini-4-neon-high', 'claude-opus-5-5-medium'])
    const info = createAgyInfo({ locate: async () => '/usr/local/bin/agy', list })
    const [a, b] = await Promise.all([info(), info()])
    expect(a).toEqual({ found: true, models: ['gemini-4-neon-high', 'claude-opus-5-5-medium'] })
    expect(b).toEqual(a)
    expect(await info()).toEqual(a)
    expect(list).toHaveBeenCalledTimes(1)
  })

  test('falls back to found: true with empty models if listing throws', async () => {
    const info = createAgyInfo({
      locate: async () => '/usr/local/bin/agy',
      list: async () => {
        throw new Error('boom')
      }
    })
    expect(await info()).toEqual({ found: true, models: [] })
  })

  test('listAgyModels drains stdout completely on close and returns deduplicated base IDs', async () => {
    const dir = makeTempDir()
    const bin = writeFakeNodeBin(
      dir,
      'fake-agy',
      'process.stdout.write("gemini-4-neon-high  Neon\\ngemini-4-neon-medium  Neon\\nclaude-opus-5-5-high  Opus\\n");\n'
    )
    expect(await listAgyModels(bin)).toEqual(['gemini-4-neon', 'claude-opus-5-5'])
  })
})

describe('agyFileModel', () => {
  test("drops a Claude agent file's model, as agyModel drops the rest", () => {
    for (const m of ['claude-opus-4-1', 'Claude-Sonnet-4-5', 'opus', 'sonnet', 'inherit', '', null, undefined, 'gpt-5']) {
      expect(agyFileModel(m), String(m)).toBeUndefined()
    }
    expect(agyFileModel('gemini-3-pro')).toBe('gemini-3-pro')
  })
})

describe('agyTurnMode', () => {
  const chat = {}
  test('Auto is Turbo only for an attended native chat', () => {
    expect(agyTurnMode('auto', chat)).toBe('auto')
    for (const meta of [
      { group: {} as never },
      { workflow: {} as never },
      { workflowTest: 'w' },
      { autopilot: {} as never },
      { asked: {} as never },
      { task: {} as never },
      { attempt: {} as never },
      { cardComments: {} as never },
      null
    ]) {
      expect(agyTurnMode('auto', meta), JSON.stringify(meta)).toBe('manual')
    }
  })
  test("a moved Claude chat's Auto is Antigravity's reviewed auto, never Turbo, and Ask when no one watches", () => {
    expect(agyTurnMode('auto', { engine: 'agy' })).toBe('reviewed')
    expect(agyTurnMode('auto', { engine: 'agy', autopilot: {} as never })).toBe('manual')
    expect(agyTurnMode('auto', { engine: 'agy', task: {} as never })).toBe('manual')
  })
  test('other modes pass through', () => {
    for (const m of ['manual', 'acceptEdits', 'plan'] as const) {
      expect(agyTurnMode(m, { engine: 'agy' })).toBe(m)
      expect(agyTurnMode(m, null)).toBe(m)
    }
  })
})

describe('agyModel', () => {
  test('normalizes blank, inherit, Claude aliases, and Codex models to undefined', () => {
    expect(agyModel(null)).toBeUndefined()
    expect(agyModel('   ')).toBeUndefined()
    expect(agyModel('inherit')).toBeUndefined()
    expect(agyModel('Inherit')).toBeUndefined()
    expect(agyModel('opus')).toBeUndefined()
    expect(agyModel('gpt-5')).toBeUndefined()
    expect(agyModel('o3')).toBeUndefined()
    expect(agyModel('codex-mini')).toBeUndefined()
    expect(agyModel('  gemini-4-neon-high  ')).toBe('gemini-4-neon-high')
    expect(agyModel('claude-opus-5-5-medium')).toBe('claude-opus-5-5-medium')
  })
})

describe('agyEngine', () => {
  test('agyArgs builds acp subcommand with optional --add-dir flags and Turbo permission flag', () => {
    expect(agyArgs()).toEqual(['acp'])
    expect(agyArgs(['/tmp/a', '', '/tmp/b'])).toEqual(['acp', '--add-dir', '/tmp/a', '--add-dir', '/tmp/b'])
    expect(agyArgs(['/tmp/a'], 'auto')).toEqual(['acp', '--dangerously-skip-permissions', '--add-dir', '/tmp/a'])
    expect(agyArgs(['/tmp/a'], 'reviewed')).toEqual(['acp', '--add-dir', '/tmp/a'])
    expect(agyArgs(['/tmp/a'], 'manual')).toEqual(['acp', '--add-dir', '/tmp/a'])
    expect(agyArgs(undefined, 'acceptEdits')).toEqual(['acp'])
    expect(agyArgs(undefined, 'plan')).toEqual(['acp'])
  })

  test('agyAcpMode maps RunMode to agy acp session mode ids', () => {
    expect(agyAcpMode('acceptEdits')).toBe('accept-edits')
    expect(agyAcpMode('plan')).toBe('plan')
    expect(agyAcpMode('auto')).toBe('default')
    expect(agyAcpMode('reviewed')).toBe('auto')
    expect(agyAcpMode('manual')).toBe('default')
    expect(agyAcpMode(undefined)).toBe('default')
  })

  test('agyStartOf maps new and resume and refuses fork', () => {
    expect(agyStartOf({ kind: 'new' })).toEqual({ kind: 'new' })
    expect(agyStartOf({ kind: 'resume', sessionId: 's1' })).toEqual({ kind: 'resume', sessionId: 's1' })
    expect(() => agyStartOf({ kind: 'fork', sessionId: 's1', at: 'u1' })).toThrow(/fork/)
  })

  test('forwards model, addDirs, systemPrompt, signedOutText and modelFailedText to runner', () => {
    const seen: AcpRunOptions[] = []
    const engine = agyEngine({
      caps: () => engineCaps('agy'),
      locate: async () => '/usr/local/bin/agy',
      run: (o) => {
        seen.push(o)
        return stubHandle()
      }
    })
    engine.start(
      {
        bin: '/usr/local/bin/agy',
        cwd: '/work',
        start: { kind: 'resume', sessionId: 'conv-1' },
        action: { kind: 'turn', prompt: 'hello' },
        onEvent: () => {}
      },
      { model: 'gemini-4-neon-low', addDirs: ['/extra'], systemPrompt: 'be brief', requestTag: 'tag-1' }
    )
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      bin: '/usr/local/bin/agy',
      args: ['acp', '--add-dir', '/extra'],
      cwd: '/work',
      start: { kind: 'resume', sessionId: 'conv-1' },
      prompt: 'hello',
      systemPrompt: 'be brief',
      requestTag: 'tag-1',
      model: 'gemini-4-neon-low',
      signedOutText: AGY_REFUSALS.signedOut,
      modelFailedText: AGY_REFUSALS.modelFailed
    })
  })

  test('forwards effort and maps permissionMode to ACP mode and Turbo CLI flag', () => {
    const seen: AcpRunOptions[] = []
    const engine = agyEngine({
      caps: () => engineCaps('agy'),
      locate: async () => '/usr/local/bin/agy',
      run: (o) => {
        seen.push(o)
        return stubHandle()
      }
    })
    const baseTurn = {
      bin: '/usr/local/bin/agy',
      cwd: '/work',
      start: { kind: 'new' } as const,
      action: { kind: 'turn' as const, prompt: 'hello' },
      onEvent: () => {}
    }

    engine.start(baseTurn, { effort: 'low', permissionMode: 'acceptEdits', systemPrompt: '', requestTag: 't1' })
    engine.start(baseTurn, { effort: 'xhigh', permissionMode: 'plan', systemPrompt: '', requestTag: 't2' })
    engine.start(baseTurn, { effort: 'high', permissionMode: 'auto', addDirs: ['/extra'], systemPrompt: '', requestTag: 't3' })
    engine.start(baseTurn, { permissionMode: 'manual', systemPrompt: '', requestTag: 't4' })

    expect(seen).toHaveLength(4)
    expect(seen[0]).toMatchObject({ args: ['acp'], effort: 'low', mode: 'accept-edits' })
    expect(seen[1]).toMatchObject({ args: ['acp'], effort: 'xhigh', mode: 'plan' })
    expect(seen[2]).toMatchObject({
      args: ['acp', '--dangerously-skip-permissions', '--add-dir', '/extra'],
      effort: 'high',
      mode: 'default'
    })
    expect(seen[3]).toMatchObject({ args: ['acp'], mode: 'default' })
    expect(seen[3].effort).toBeUndefined()
  })

  test('forwards mcpServers when provided', () => {
    const seen: AcpRunOptions[] = []
    const mcpServers: McpServerSpec[] = [
      { name: 'zumibot_todos', command: '/usr/bin/node', args: ['/todo.mjs'], passEnv: ['ZUMIBOT_TODOS_IPC'], fixedEnv: {} }
    ]
    const engine = agyEngine({
      caps: () => engineCaps('agy'),
      locate: async () => '/usr/local/bin/agy',
      run: (o) => {
        seen.push(o)
        return stubHandle()
      }
    })
    engine.start(
      { bin: '/usr/local/bin/agy', cwd: '/work', start: { kind: 'new' }, action: { kind: 'turn', prompt: 'hello' }, onEvent: () => {} },
      { systemPrompt: '', mcpServers, requestTag: 't-mcp' }
    )
    expect(seen[0].mcpServers).toEqual(mcpServers)
  })

  test('translates compact turns into read-only summary runs, never passing Turbo or MCP bridges', () => {
    const seen: AcpRunOptions[] = []
    const mcpServers: McpServerSpec[] = [
      { name: 'zumibot_todos', command: '/usr/bin/node', args: ['/todo.mjs'], passEnv: ['ZUMIBOT_TODOS_IPC'], fixedEnv: {} }
    ]
    const engine = agyEngine({
      caps: () => engineCaps('agy'),
      locate: async () => '/usr/local/bin/agy',
      run: (o) => {
        seen.push(o)
        return stubHandle()
      }
    })
    engine.start(
      {
        bin: '/usr/local/bin/agy',
        cwd: '/work',
        start: { kind: 'resume', sessionId: 'conv-1' },
        action: { kind: 'compact', prompt: '/compact keep migration plan' },
        onEvent: () => {}
      },
      {
        model: 'gemini-4-neon',
        effort: 'high',
        permissionMode: 'auto',
        addDirs: ['/extra'],
        mcpServers,
        systemPrompt: 'be brief',
        requestTag: 't-compact'
      }
    )
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      args: ['acp'],
      start: { kind: 'resume', sessionId: 'conv-1' },
      model: 'gemini-4-neon',
      effort: 'high',
      readOnly: true,
      requireNonWritingMode: true,
      autoWriteModeText: ACP_TEXT.compactAutoMode
    })
    expect(seen[0].mode).toBeUndefined()
    expect(seen[0].args).not.toContain('--dangerously-skip-permissions')
    expect(seen[0].args).not.toContain('--add-dir')
    expect(seen[0].mcpServers).toBeUndefined()
    expect(seen[0].prompt).toContain('Do not call any tools')
    expect(seen[0].prompt).toContain('keep migration plan')
  })
})

describe('modelConfigSwitches', () => {
  const sessionRes = {
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: 'gemini-4-neon',
        options: [{ value: 'gemini-4-neon' }, { value: 'claude-opus-5-5' }, { value: 'gemini-pro-orchestrator-neon' }]
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'high',
        options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }]
      }
    ]
  }

  test('splits combined model + thought level IDs into config switches', () => {
    expect(modelConfigSwitches(sessionRes, 'claude-opus-5-5-medium')).toEqual([
      { configId: 'model', value: 'claude-opus-5-5' },
      { configId: 'thought_level', value: 'medium' }
    ])
  })

  test('skips options that are already at the requested value', () => {
    expect(modelConfigSwitches(sessionRes, 'gemini-4-neon-high')).toEqual([])
    expect(modelConfigSwitches(sessionRes, 'gemini-4-neon-low')).toEqual([{ configId: 'thought_level', value: 'low' }])
  })

  test('matches direct model IDs without thought level suffix', () => {
    expect(modelConfigSwitches(sessionRes, 'gemini-pro-orchestrator-neon')).toEqual([
      { configId: 'model', value: 'gemini-pro-orchestrator-neon' }
    ])
  })

  test('returns empty array for unknown models', () => {
    expect(modelConfigSwitches(sessionRes, 'unknown-model-high')).toEqual([])
  })
})

describe('thoughtSwitchFor', () => {
  const withThought = (currentValue: string, values: string[]) => ({
    configOptions: [
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue,
        options: values.map((value) => ({ value }))
      }
    ]
  })

  test('returns exact match when supported and different from current', () => {
    expect(thoughtSwitchFor(withThought('high', ['low', 'medium', 'high']), 'low')).toEqual({
      configId: 'thought_level',
      value: 'low'
    })
    expect(thoughtSwitchFor(withThought('low', ['low', 'medium', 'high']), 'low')).toBeNull()
  })

  test('returns null for unknown levels and when only higher levels exist (never clamps upward)', () => {
    expect(thoughtSwitchFor(withThought('medium', ['low', 'medium', 'high']), 'bogus')).toBeNull()
    expect(thoughtSwitchFor(withThought('high', ['medium', 'high']), 'low')).toBeNull()
  })

  test('clamps downward to highest supported level <= requested when exact match is absent', () => {
    expect(thoughtSwitchFor(withThought('low', ['low', 'medium', 'high']), 'xhigh')).toEqual({
      configId: 'thought_level',
      value: 'high'
    })
    expect(thoughtSwitchFor(withThought('high', ['low', 'medium', 'high']), 'xhigh')).toBeNull()
    expect(thoughtSwitchFor(withThought('low', ['low', 'medium']), 'max')).toEqual({
      configId: 'thought_level',
      value: 'medium'
    })
    expect(thoughtSwitchFor(withThought('medium', ['medium', 'high']), 'low')).toBeNull()
  })

  test('returns null when model has no thought_level configOption', () => {
    expect(
      thoughtSwitchFor(
        {
          configOptions: [
            { id: 'model', category: 'model', currentValue: 'gemini-pro-orchestrator', options: [{ value: 'gemini-pro-orchestrator' }] }
          ]
        },
        'high'
      )
    ).toBeNull()
    expect(thoughtSwitchFor(null, 'high')).toBeNull()
  })
})

describe('startAcp with fake agy acp process', () => {
  function writeFakeAgy(dir: string, behavior: 'normal' | 'authRequired' | 'rejectThought'): string {
    return writeFakeNodeBin(
      dir,
      'fake-agy-acp',
      `import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
const log = [];
let curModel = 'gemini-4-neon';
let curThought = 'high';
let curMode = 'default';
const opts = () => [
  { id: 'model', category: 'model', currentValue: curModel, options: [{ value: 'gemini-4-neon' }, { value: 'claude-opus-5-5' }] },
  { id: 'thought_level', category: 'thought_level', currentValue: curThought, options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
  { id: 'mode', category: 'mode', currentValue: curMode, options: [{ value: 'default' }, { value: 'accept-edits' }, { value: 'plan' }] }
];
const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
rl.on('line', (line) => {
  const m = JSON.parse(line);
  log.push({ method: m.method, params: m.params });
  if (m.method === 'initialize') {
    send({ jsonrpc: '2.0', id: m.id, result: {
      protocolVersion: 1,
      agentInfo: { name: 'Antigravity ACP Server', version: '1.5.25' },
      agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} }, _meta: { antigravity: { systemPrompt: { append: true } } } }
    }});
  } else if (m.method === 'session/new' || m.method === 'session/resume') {
    if (${JSON.stringify(behavior)} === 'authRequired') {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Authentication required' } });
      return;
    }
    send({ jsonrpc: '2.0', id: m.id, result: { sessionId: m.params.sessionId || 'sess-1', configOptions: opts() } });
  } else if (m.method === 'session/set_config_option') {
    if (m.params.configId === 'model') {
      curModel = m.params.value;
      // Simulate switching model resetting thought_level to low and mode to accept-edits!
      curThought = 'low';
      curMode = 'accept-edits';
    } else if (m.params.configId === 'thought_level') {
      if (${JSON.stringify(behavior)} === 'rejectThought') {
        send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'Unsupported thought_level' } });
        return;
      }
      curThought = m.params.value;
    } else if (m.params.configId === 'mode') {
      curMode = m.params.value;
    }
    send({ jsonrpc: '2.0', id: m.id, result: { configOptions: opts() } });
  } else if (m.method === 'session/prompt') {
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify(log) } } } });
    send({ jsonrpc: '2.0', id: m.id, result: { stopReason: 'end_turn' } });
  }
});
`
    )
  }

  test('sends _meta systemPrompt on new only, recomputes thought_level after model switch, and enforces ask-first mode last', async () => {
    const dir = makeTempDir()
    const bin = writeFakeAgy(dir, 'normal')
    let reply = ''
    const h = startAcp({
      bin,
      args: [],
      cwd: dir,
      env: process.env,
      start: { kind: 'new' },
      prompt: 'hi',
      systemPrompt: 'be terse',
      requestTag: 't1',
      model: 'claude-opus-5-5-high',
      signedOutText: AGY_REFUSALS.signedOut,
      modelFailedText: AGY_REFUSALS.modelFailed,
      onEvent: (e) => {
        if (e.kind === 'assistantText') reply += e.text
      }
    })
    const out = await h.done
    expect(out.spawnError).toBeNull()
    const calls = JSON.parse(reply) as Array<{ method: string; params: Record<string, unknown> }>
    expect(calls.map((c) => c.method)).toEqual([
      'initialize',
      'session/new',
      'session/set_config_option', // model -> claude-opus-5-5 (resets thought_level & mode)
      'session/set_config_option', // thought_level -> high (recomputed after model switch!)
      'session/set_config_option', // mode -> default (enforced AFTER model switch!)
      'session/prompt'
    ])
    expect(calls[1].params._meta).toEqual({ antigravity: { systemPrompt: { append: 'be terse' } } })
    expect(calls[2].params).toMatchObject({ configId: 'model', value: 'claude-opus-5-5' })
    expect(calls[3].params).toMatchObject({ configId: 'thought_level', value: 'high' })
    expect(calls[4].params).toMatchObject({ configId: 'mode', value: 'default' })
    expect(calls[5].params.prompt).toEqual([{ type: 'text', text: 'hi' }])
  })

  test('does not resend _meta systemPrompt on session/resume', async () => {
    const dir = makeTempDir()
    const bin = writeFakeAgy(dir, 'normal')
    let reply = ''
    const h = startAcp({
      bin,
      args: [],
      cwd: dir,
      env: process.env,
      start: { kind: 'resume', sessionId: 'sess-1' },
      prompt: 'follow up',
      systemPrompt: 'be terse',
      requestTag: 't2',
      onEvent: (e) => {
        if (e.kind === 'assistantText') reply += e.text
      }
    })
    const out = await h.done
    expect(out.spawnError).toBeNull()
    const calls = JSON.parse(reply) as Array<{ method: string; params: Record<string, unknown> }>
    const resume = calls.find((c) => c.method === 'session/resume')
    expect(resume?.params._meta).toBeUndefined()
  })

  test('fails with modelFailedText when requested model is unavailable', async () => {
    const dir = makeTempDir()
    const bin = writeFakeAgy(dir, 'normal')
    const h = startAcp({
      bin,
      args: [],
      cwd: dir,
      env: process.env,
      start: { kind: 'new' },
      prompt: 'hi',
      systemPrompt: '',
      requestTag: 't3',
      model: 'nonexistent-model-high',
      modelFailedText: AGY_REFUSALS.modelFailed,
      onEvent: () => {}
    })
    const out = await h.done
    expect(out.spawnError).toBe(AGY_REFUSALS.modelFailed('nonexistent-model-high'))
  })

  test('maps authRequired to signedOutText', async () => {
    const dir = makeTempDir()
    const bin = writeFakeAgy(dir, 'authRequired')
    const h = startAcp({
      bin,
      args: [],
      cwd: dir,
      env: process.env,
      start: { kind: 'new' },
      prompt: 'hi',
      systemPrompt: '',
      requestTag: 't4',
      signedOutText: AGY_REFUSALS.signedOut,
      onEvent: () => {}
    })
    const out = await h.done
    expect(out.spawnError).toBe(AGY_REFUSALS.signedOut)
  })

  test('applies standalone effort even when no model is specified', async () => {
    const dir = makeTempDir()
    const bin = writeFakeAgy(dir, 'normal')
    let reply = ''
    const h = startAcp({
      bin,
      args: [],
      cwd: dir,
      env: process.env,
      start: { kind: 'new' },
      prompt: 'hi',
      systemPrompt: '',
      requestTag: 't5',
      effort: 'low',
      onEvent: (e) => {
        if (e.kind === 'assistantText') reply += e.text
      }
    })
    const out = await h.done
    expect(out.spawnError).toBeNull()
    const calls = JSON.parse(reply) as Array<{ method: string; params: Record<string, unknown> }>
    expect(calls.map((c) => c.method)).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/prompt'])
    expect(calls[2].params).toMatchObject({ configId: 'thought_level', value: 'low' })
  })

  test('switches base model then clamps effort downward when exact level is unavailable', async () => {
    const dir = makeTempDir()
    const bin = writeFakeAgy(dir, 'normal')
    let reply = ''
    const h = startAcp({
      bin,
      args: [],
      cwd: dir,
      env: process.env,
      start: { kind: 'new' },
      prompt: 'hi',
      systemPrompt: '',
      requestTag: 't6',
      model: 'claude-opus-5-5',
      effort: 'xhigh',
      onEvent: (e) => {
        if (e.kind === 'assistantText') reply += e.text
      }
    })
    const out = await h.done
    expect(out.spawnError).toBeNull()
    const calls = JSON.parse(reply) as Array<{ method: string; params: Record<string, unknown> }>
    expect(calls.map((c) => c.method)).toEqual([
      'initialize',
      'session/new',
      'session/set_config_option',
      'session/set_config_option',
      'session/set_config_option',
      'session/prompt'
    ])
    expect(calls[2].params).toMatchObject({ configId: 'model', value: 'claude-opus-5-5' })
    expect(calls[3].params).toMatchObject({ configId: 'thought_level', value: 'high' })
    expect(calls[4].params).toMatchObject({ configId: 'mode', value: 'default' })
  })

  test('enforces accept-edits and plan mode AFTER model switch', async () => {
    const dir = makeTempDir()
    const bin = writeFakeAgy(dir, 'normal')
    for (const targetMode of ['accept-edits', 'plan'] as const) {
      let reply = ''
      const h = startAcp({
        bin,
        args: [],
        cwd: dir,
        env: process.env,
        start: { kind: 'new' },
        prompt: 'hi',
        systemPrompt: '',
        requestTag: `mode-${targetMode}`,
        model: 'claude-opus-5-5',
        effort: 'medium',
        mode: targetMode,
        onEvent: (e) => {
          if (e.kind === 'assistantText') reply += e.text
        }
      })
      const out = await h.done
      expect(out.spawnError).toBeNull()
      const calls = JSON.parse(reply) as Array<{ method: string; params: Record<string, unknown> }>
      // Model switch resets mode to 'accept-edits', so for 'accept-edits' it is already at targetMode,
      // while for 'plan' an explicit set_config_option switches it after model + thought_level.
      if (targetMode === 'accept-edits') {
        expect(calls.map((c) => c.method)).toEqual([
          'initialize',
          'session/new',
          'session/set_config_option', // model
          'session/set_config_option', // thought_level -> medium
          'session/prompt'
        ])
      } else {
        expect(calls.map((c) => c.method)).toEqual([
          'initialize',
          'session/new',
          'session/set_config_option', // model
          'session/set_config_option', // thought_level -> medium
          'session/set_config_option', // mode -> plan
          'session/prompt'
        ])
        expect(calls[4].params).toMatchObject({ configId: 'mode', value: 'plan' })
      }
    }
  })

  test('accept-edits mode also switches when no model switch happens', async () => {
    const dir = makeTempDir()
    const bin = writeFakeAgy(dir, 'normal')
    let reply = ''
    const h = startAcp({
      bin,
      args: [],
      cwd: dir,
      env: process.env,
      start: { kind: 'new' },
      prompt: 'hi',
      systemPrompt: '',
      requestTag: 'mode-only-accept',
      mode: 'accept-edits',
      onEvent: (e) => {
        if (e.kind === 'assistantText') reply += e.text
      }
    })
    const out = await h.done
    expect(out.spawnError).toBeNull()
    const calls = JSON.parse(reply) as Array<{ method: string; params: Record<string, unknown> }>
    expect(calls.map((c) => c.method)).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/prompt'])
    expect(calls[2].params).toMatchObject({ configId: 'mode', value: 'accept-edits' })
  })

  test('explicit effort overrides legacy combined model suffix while preserving suffix fallback', async () => {
    const dir = makeTempDir()
    const bin = writeFakeAgy(dir, 'normal')
    let reply = ''
    // Explicit effort 'low' overrides '-high' suffix (and since model switch resets curThought to 'low', no extra thought_level RPC is needed;
    // test with 'medium' so we observe the explicit thought_level call overriding '-high').
    const h = startAcp({
      bin,
      args: [],
      cwd: dir,
      env: process.env,
      start: { kind: 'new' },
      prompt: 'hi',
      systemPrompt: '',
      requestTag: 't-override',
      model: 'claude-opus-5-5-high',
      effort: 'medium',
      onEvent: (e) => {
        if (e.kind === 'assistantText') reply += e.text
      }
    })
    const out = await h.done
    expect(out.spawnError).toBeNull()
    const calls = JSON.parse(reply) as Array<{ method: string; params: Record<string, unknown> }>
    expect(calls[2].params).toMatchObject({ configId: 'model', value: 'claude-opus-5-5' })
    expect(calls[3].params).toMatchObject({ configId: 'thought_level', value: 'medium' })
  })

  test('ignores non-auth RPC error when setting thought_level and continues the turn', async () => {
    const dir = makeTempDir()
    const bin = writeFakeAgy(dir, 'rejectThought')
    let reply = ''
    const h = startAcp({
      bin,
      args: [],
      cwd: dir,
      env: process.env,
      start: { kind: 'new' },
      prompt: 'hi',
      systemPrompt: '',
      requestTag: 't-reject-thought',
      effort: 'low',
      onEvent: (e) => {
        if (e.kind === 'assistantText') reply += e.text
      }
    })
    const out = await h.done
    expect(out.spawnError).toBeNull()
    const calls = JSON.parse(reply) as Array<{ method: string; params: Record<string, unknown> }>
    expect(calls.map((c) => c.method)).toEqual(['initialize', 'session/new', 'session/set_config_option', 'session/prompt'])
    expect(calls[2].params).toMatchObject({ configId: 'thought_level', value: 'low' })
  })
})

describe('classifyTool & Bash Cwd security with Antigravity rawInput fields', () => {
  test('classifies run_command CommandLine + Cwd as Bash and scopes rememberable to workspace', () => {
    const inside = classifyTool({ kind: 'execute', title: 'echo hi', rawInput: { CommandLine: 'rm -rf build', Cwd: '/work/sub' } }, '/work')
    expect(inside).toEqual({
      toolName: 'Bash',
      input: { command: 'rm -rf build', cwd: '/work/sub' },
      rememberable: true
    })
    expect(acpRememberable('Bash', inside.input, '/work')).toBe(true)

    const outside = classifyTool(
      { kind: 'execute', title: 'echo hi', rawInput: { CommandLine: 'rm -rf build', Cwd: '/home/user' } },
      '/work'
    )
    expect(outside).toEqual({
      toolName: 'Bash',
      input: { command: 'rm -rf build', cwd: '/home/user' },
      rememberable: false
    })
    expect(acpRememberable('Bash', outside.input, '/work')).toBe(false)

    // Allow keys distinguish directories so an approval in /work/sub never approves /home/user.
    expect(allowKey('Bash', inside.input)).not.toBe(allowKey('Bash', outside.input))
    expect(agentAllowKey('Bash', inside.input)).not.toBe(agentAllowKey('Bash', outside.input))
  })

  test('classifies Path, TargetFile, AbsolutePath, DirectoryPath and SearchPath', () => {
    expect(classifyTool({ kind: 'edit', rawInput: { TargetFile: '/work/a.ts' } }, '/work')).toEqual({
      toolName: 'AcpEdit',
      input: { paths: ['/work/a.ts'], diffs: [] },
      rememberable: true
    })
    expect(classifyTool({ kind: 'read', rawInput: { AbsolutePath: '/work/b.ts' } }, '/work')).toEqual({
      toolName: 'AcpRead',
      input: { paths: ['/work/b.ts'] },
      rememberable: true
    })
    expect(classifyTool({ kind: 'search', rawInput: { SearchPath: '/work/src' } }, '/work')).toEqual({
      toolName: 'AcpRead',
      input: { paths: ['/work/src'] },
      rememberable: true
    })
  })
})

describe('agy in ChatService', () => {
  function setupChatService(permissionMode: ServerMode, fileModel: string | null = null, extra: Partial<ChatServiceDeps> = {}) {
    const dir = makeTempDir()
    const store = new ChatStore(dir)
    const files = new AttachmentStore(join(dir, 'attachments'), () => 'unused')
    const agyCalls: AcpRunOptions[] = []
    let n = 0
    const svc = new ChatService({
      store,
      files,
      locate: async () => '/bin/claude',
      run: () => {
        throw new Error('claude must not run for an agy agent')
      },
      push: () => {},
      now: () => 1000 + ++n,
      newId: () => `id-${++n}`,
      permissionMode,
      disallowedToolsFor: () => [],
      engineOf: async (agent) => (agent === 'agy-agent' ? 'agy' : 'claude'),
      agy: {
        locate: async () => '/usr/local/bin/agy',
        definitionOf: async () => ({ body: 'You are an Antigravity agent.', model: fileModel }),
        run: (o) => {
          agyCalls.push(o)
          return {
            stop: () => {},
            send: () => false,
            done: Promise.resolve().then(() => {
              o.onEvent({ kind: 'init', sessionId: 'agy-s1' })
              o.onEvent({ kind: 'assistantText', text: 'ok' })
              o.onEvent({
                kind: 'result',
                subtype: 'end_turn',
                isError: false,
                numTurns: 1,
                sessionId: 'agy-s1',
                denials: [],
                windows: {},
                uuid: null,
                cost: null
              })
              return { exitCode: 0, signal: null, stderr: '', spawnError: null, result: null, stopped: false }
            })
          }
        }
      },
      ...extra
    })
    return { dir, store, svc, agyCalls }
  }

  test('server permissionMode auto defaults agy to Turbo (--dangerously-skip-permissions, mode default)', async () => {
    const { dir, store, svc, agyCalls } = setupChatService('auto')
    const chat = await store.create('agy-agent', dir)
    await svc.send(chat.id, 'hi')
    expect(agyCalls).toHaveLength(1)
    expect(agyCalls[0]).toMatchObject({
      args: ['acp', '--dangerously-skip-permissions'],
      mode: 'default',
      effort: 'medium'
    })
  })

  test('server permissionMode manual defaults agy to Ask permissions (no --dangerously-skip-permissions, mode default)', async () => {
    const { dir, store, svc, agyCalls } = setupChatService('manual')
    const chat = await store.create('agy-agent', dir)
    await svc.send(chat.id, 'hi')
    expect(agyCalls).toHaveLength(1)
    expect(agyCalls[0]).toMatchObject({
      args: ['acp'],
      mode: 'default',
      effort: 'medium'
    })
    expect(agyCalls[0].args).not.toContain('--dangerously-skip-permissions')
  })

  test('setPermissionMode accepts acceptEdits and plan on agy and forwards accept-edits / plan', async () => {
    const { dir, store, svc, agyCalls } = setupChatService('auto')
    const chat = await store.create('agy-agent', dir)

    await svc.setPermissionMode(chat.id, 'acceptEdits')
    await svc.send(chat.id, 'first')
    expect(agyCalls[0]).toMatchObject({ args: ['acp'], mode: 'accept-edits' })
    expect(agyCalls[0].args).not.toContain('--dangerously-skip-permissions')

    await svc.setPermissionMode(chat.id, 'plan')
    await svc.send(chat.id, 'second')
    expect(agyCalls[1]).toMatchObject({ args: ['acp'], mode: 'plan' })
    expect(agyCalls[1].args).not.toContain('--dangerously-skip-permissions')
  })

  test('setEffort forwards high, refuses max with EFFORT_REFUSED, and falls back to medium if max was stored', async () => {
    const { dir, store, svc, agyCalls } = setupChatService('auto')
    const chat = await store.create('agy-agent', dir)

    await svc.setEffort(chat.id, 'high')
    await svc.send(chat.id, 'high turn')
    expect(agyCalls[0]).toMatchObject({ effort: 'high' })

    await expect(svc.setEffort(chat.id, 'max')).rejects.toThrow(EFFORT_REFUSED)
    expect((await store.get(chat.id))?.effort).toBe('high')

    await store.update(chat.id, { effort: 'max' })
    await svc.send(chat.id, 'stored max turn')
    expect(agyCalls[1]).toMatchObject({ effort: 'medium' })
  })

  test('a Claude agent chat moved to Antigravity runs there, reseeded, in its reviewed auto mode and never Turbo when the server runs auto', async () => {
    const { dir, store, svc, agyCalls } = setupChatService('auto')
    const chat = await store.create('claude-agent', dir)
    await store.update(chat.id, { engine: 'agy', engineReturn: { at: 999_999, once: true }, sessionId: null, next: { seed: true } })
    await svc.send(chat.id, 'carry on')
    expect(agyCalls).toHaveLength(1)
    expect(agyCalls[0]).toMatchObject({ args: ['acp'], mode: 'auto' })
    expect(agyCalls[0].args).not.toContain('--dangerously-skip-permissions')
    const meta = await store.get(chat.id)
    // The button's hold drops once the turn started; the return time stays, and the Antigravity session is kept.
    expect(meta).toMatchObject({ engine: 'agy', engineReturn: { at: 999_999 }, sessionId: 'agy-s1', sessionEngine: 'agy' })
    expect(meta?.engineReturn?.once).toBeUndefined()
  })

  test("a native agent keeps its file's Claude-hosted model; a moved Claude agent's Claude file model is dropped", async () => {
    const native = setupChatService('manual', 'claude-opus-5-5')
    const own = await native.store.create('agy-agent', native.dir)
    await native.svc.send(own.id, 'hi')
    expect(native.agyCalls[0]).toMatchObject({ model: 'claude-opus-5-5' })

    const moved = setupChatService('manual', 'claude-opus-5-5')
    const chat = await moved.store.create('claude-agent', moved.dir)
    await moved.store.update(chat.id, { engine: 'agy', engineReturn: { at: 999_999 }, sessionId: null, next: { seed: true } })
    await moved.svc.send(chat.id, 'hi')
    expect(moved.agyCalls).toHaveLength(1)
    expect(moved.agyCalls[0].model).toBeUndefined()
  })

  test('a command resolved for another engine never reaches a moved chat as typed text', async () => {
    const { dir, store, svc, agyCalls } = setupChatService('auto')
    const chat = await store.create('claude-agent', dir)
    await store.update(chat.id, { engine: 'agy', engineReturn: { at: 999_999 }, sessionId: null, next: { seed: true } })
    // A Claude Code command queued before the switch, and a Codex skill queued before a hop from Codex.
    for (const engine of ['claude', 'codex'] as const) {
      const command = { agent: 'claude-agent', name: 'review', prompt: '/review', engine }
      await svc.send(chat.id, '/review', [], undefined, undefined, command).catch(() => undefined)
    }
    expect(agyCalls).toHaveLength(0)
    const errors = (await store.loadItems(chat.id)).filter((i) => i.type === 'error').map((i) => (i as { text: string }).text)
    expect(errors).toEqual([
      'That command is not available while this chat runs on Antigravity.',
      'That command is not available while this chat runs on Antigravity.'
    ])
  })

  test('unattended agy chats (e.g. workflow) stay in Ask permissions even when server runs auto', async () => {
    const { dir, store, svc, agyCalls } = setupChatService('auto')
    const chat = await store.create('agy-agent', dir)
    await store.update(chat.id, { workflowTest: 'nightly' })
    await svc.send(chat.id, 'run step')
    expect(agyCalls).toHaveLength(1)
    expect(agyCalls[0]).toMatchObject({ args: ['acp'], mode: 'default' })
    expect(agyCalls[0].args).not.toContain('--dangerously-skip-permissions')
  })

  test('agy turns receive ZumiBot bridges (mini-app writes and processes held for approval), bridge prompts and the board note', async () => {
    const spec = (name: string, key: string, fixedEnv: Record<string, string> = {}): McpServerSpec => ({
      name,
      command: process.execPath,
      args: [`/${name}.mjs`],
      passEnv: [`ZUMIBOT_${key}_CAPABILITY`, `ZUMIBOT_${key}_IPC`],
      fixedEnv
    })
    const miniAppOwners: Array<{ readOnly?: boolean }> = []
    const procCreate = vi.fn(() => ({
      mcp: spec('zumibot_processes', 'PROCESSES'),
      args: [],
      env: { ZUMIBOT_PROCESSES_CAPABILITY: 'cp', ZUMIBOT_PROCESSES_IPC: '/p' },
      dispose: () => {}
    }))
    const { dir, store, svc, agyCalls } = setupChatService('auto', null, {
      browserTurns: {
        profileId: async () => 'p1',
        create: async () => ({
          mcp: spec('zumibot_browser', 'BROWSER'),
          args: [],
          env: { ZUMIBOT_BROWSER_CAPABILITY: 'cb', ZUMIBOT_BROWSER_IPC: '/b' },
          prompt: 'BROWSER PROMPT',
          dispose: async () => {}
        })
      },
      todoTurns: {
        create: () => ({
          mcp: spec('zumibot_todos', 'TODOS'),
          args: [],
          env: { ZUMIBOT_TODOS_CAPABILITY: 'ct', ZUMIBOT_TODOS_IPC: '/t' },
          dispose: () => {}
        })
      },
      vaultTurns: {
        create: () => ({
          mcp: spec('zumibot_vault', 'VAULT'),
          args: [],
          env: { ZUMIBOT_VAULT_CAPABILITY: 'cv', ZUMIBOT_VAULT_IPC: '/v' },
          dispose: () => {}
        })
      },
      askTurns: {
        create: () => ({
          mcp: spec('zumibot_agents', 'ASKS'),
          args: [],
          env: { ZUMIBOT_ASKS_CAPABILITY: 'ca', ZUMIBOT_ASKS_IPC: '/a' },
          dispose: () => {}
        })
      },
      askRoster: async () => [{ name: 'helper', description: 'helps' }],
      screenTurns: {
        create: () => ({
          mcp: spec('zumibot_screen', 'SCREEN'),
          args: [],
          env: { ZUMIBOT_SCREEN_CAPABILITY: 'cs', ZUMIBOT_SCREEN_IPC: '/s' },
          dispose: () => {}
        })
      },
      recallTurns: {
        scopeOf: async () => 'agent',
        create: () => ({
          mcp: spec('zumibot_recall', 'RECALL'),
          args: [],
          env: { ZUMIBOT_RECALL_CAPABILITY: 'cr', ZUMIBOT_RECALL_IPC: '/r' },
          dispose: () => {}
        })
      },
      miniAppTurns: {
        ownedAppIds: async () => new Set(),
        create: (o) => {
          miniAppOwners.push(o)
          return {
            mcp: spec('zumibot_miniapps', 'MINIAPPS', o.readOnly ? { ZUMIBOT_MINIAPPS_READONLY: '1' } : {}),
            args: [],
            env: { ZUMIBOT_MINIAPPS_CAPABILITY: 'cm', ZUMIBOT_MINIAPPS_IPC: '/m' },
            dispose: () => {}
          }
        }
      },
      processTurns: { create: procCreate },
      todos: {
        note: async () => ({ text: 'BOARD NOTE', rev: 1 }),
        markSeen: async () => {},
        touch: () => null,
        settle: async () => {},
        endTurn: () => {}
      } as unknown as ChatServiceDeps['todos']
    })
    const chat = await store.create('agy-agent', dir)
    await svc.send(chat.id, 'hi')
    // Both hold their actions on the server until the user approves.
    expect(procCreate).toHaveBeenCalledWith(expect.objectContaining({ approve: expect.any(Function) }))
    expect(miniAppOwners).toEqual([expect.objectContaining({ approve: expect.any(Function) })])
    expect(miniAppOwners[0]).not.toHaveProperty('readOnly', true)
    expect(agyCalls[0].mcpServers?.map((s) => s.name)).toEqual([
      'zumibot_browser',
      'zumibot_todos',
      'zumibot_vault',
      'zumibot_agents',
      'zumibot_screen',
      'zumibot_processes',
      'zumibot_recall',
      'zumibot_miniapps'
    ])
    expect(agyCalls[0].mcpServers?.find((s) => s.name === 'zumibot_miniapps')?.fixedEnv).toEqual({})
    expect(agyCalls[0].systemPrompt).toContain(TODO_SYSTEM)
    expect(agyCalls[0].systemPrompt).toContain(VAULT_SYSTEM)
    expect(agyCalls[0].systemPrompt).toContain(SCREEN_SYSTEM)
    expect(agyCalls[0].systemPrompt).toContain(recallSystem('agent'))
    expect(agyCalls[0].systemPrompt).toContain('BROWSER PROMPT')
    expect(agyCalls[0].systemPrompt).toContain('@helper')
    expect(JSON.stringify(agyCalls[0].prompt)).toContain('BOARD NOTE')
  })

  test('compact is refused while an Antigravity chat is in Turbo, then runs read-only in a fresh session, denies permissions, stores summary, and seeds the next session silently', async () => {
    const sentReplies: object[] = []
    let turnNo = 0
    const { dir, store, svc, agyCalls } = setupChatService('auto', null, {
      agy: {
        locate: async () => '/usr/local/bin/agy',
        definitionOf: async () => ({ body: 'You are an Antigravity agent.', model: null }),
        run: (o) => {
          agyCalls.push(o)
          const idx = ++turnNo
          const sid = idx <= 2 ? 'agy-s1' : 'agy-s2'
          const replyText = idx === 1 ? 'first answer' : idx === 2 ? 'Dense summary of turn 1' : 'second answer'
          const result = {
            kind: 'result' as const,
            subtype: 'end_turn',
            isError: false,
            numTurns: 1,
            sessionId: sid,
            denials: [],
            windows: { 'gemini-4-neon': 200_000 },
            uuid: null,
            cost: null
          }
          return {
            stop: () => {},
            send: (msg: object) => {
              sentReplies.push(msg)
              return true
            },
            done: Promise.resolve().then(() => {
              o.onEvent({ kind: 'init', sessionId: sid })
              if (idx === 2) {
                o.onEvent({
                  kind: 'permissionRequest',
                  requestId: 'p-1',
                  toolName: 'Bash',
                  toolUseId: 'tu-1',
                  input: { command: 'rm -rf .' },
                  description: null,
                  reason: null
                })
              }
              o.onEvent({ kind: 'assistantText', text: replyText })
              o.onEvent(result)
              return { exitCode: 0, signal: null, stderr: '', spawnError: null, result, stopped: false }
            })
          }
        }
      }
    })
    const chat = await store.create('agy-agent', dir)
    await svc.send(chat.id, 'build the widget')
    expect(agyCalls[0].args).toContain('--dangerously-skip-permissions')

    const beforeCompact = await store.loadItems(chat.id)
    // Auto (Turbo) lets it write without asking: refused before anything runs, as `/btw` is.
    await expect(svc.compact(chat.id, 'keep widget API')).rejects.toThrow(ACP_TEXT.compactTurboMode)
    expect(agyCalls).toHaveLength(1)
    await store.update(chat.id, { permissionMode: 'manual' })
    await svc.compact(chat.id, 'keep widget API')
    expect(agyCalls[1]).toMatchObject({
      args: ['acp'],
      start: { kind: 'new' },
      readOnly: true,
      requireNonWritingMode: true,
      autoWriteModeText: ACP_TEXT.compactAutoMode
    })
    expect(agyCalls[1].mode).toBeUndefined()
    expect(agyCalls[1].args).not.toContain('--dangerously-skip-permissions')
    expect(agyCalls[1].mcpServers).toBeUndefined()
    expect(agyCalls[1].prompt).toContain('keep widget API')
    // Permission request during compaction was denied immediately with no card added.
    expect(sentReplies).toEqual([
      expect.objectContaining({ type: 'control_response', response: expect.objectContaining({ request_id: 'p-1' }) })
    ])
    expect(JSON.stringify(sentReplies[0])).toContain('"behavior":"deny"')
    expect(await store.loadItems(chat.id)).toEqual(beforeCompact)
    const afterCompact = await store.get(chat.id)
    expect(afterCompact?.compact).toEqual({ text: 'Dense summary of turn 1', after: beforeCompact.at(-1)!.id })
    expect(afterCompact?.next).toEqual({ seed: true, compacted: true })
    expect(afterCompact?.context).toMatchObject({ used: null, window: 200_000 })
    // Cannot compact twice in a row before a new turn starts.
    await expect(svc.compact(chat.id, '')).rejects.toThrow(/Nothing to compact/)

    // Next turn starts a fresh session seeded from the summary, with no "expired" notice.
    await svc.send(chat.id, 'add tests')
    expect(agyCalls[2].start).toEqual({ kind: 'new' })
    expect(agyCalls[2].prompt).toContain('<conversation_summary>\nDense summary of turn 1\n</conversation_summary>')
    expect(agyCalls[2].prompt).toContain('<new_message>\nadd tests\n</new_message>')
    expect(agyCalls[2].prompt).not.toContain('first answer')
    const finalItems = await store.loadItems(chat.id)
    expect(finalItems.map((i) => i.type)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect((await store.get(chat.id))?.sessionId).toBe('agy-s2')
    expect((await store.get(chat.id))?.next).toBeUndefined()
  })
})
