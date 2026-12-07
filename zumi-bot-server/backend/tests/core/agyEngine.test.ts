import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { AGY_REFUSALS, engineCaps } from '@zumibot/shared/engine'
import { createAgyInfo, listAgyModels, parseAgyModels } from '../../src/core/agy/agyInfo'
import { agyArgs, agyEngine, agyModel, agyStartOf } from '../../src/core/engines/agyEngine'
import { modelConfigSwitches, startAcp, type AcpRunOptions } from '../../src/core/acp/acpRunner'
import { acpRememberable, classifyTool } from '../../src/core/acp/acpTools'
import { agentAllowKey, allowKey } from '../../src/core/chat/controlProtocol'
import type { RunHandle } from '../../src/core/engines/engine'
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

describe('parseAgyModels', () => {
  test('parses model IDs and strips ANSI escapes and spinner frames', () => {
    const raw = [
      '\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)',
      '\x1b[32mgemini-4-neon-medium\x1b[0m           Gemini 4 Neon (Medium)',
      'claude-opus-5-5-high           Claude Opus 5.5 (High)',
      'gemini-4-neon-high             duplicate',
      'Models',
      ''
    ].join('\n')
    expect(parseAgyModels(raw)).toEqual(['gemini-4-neon-high', 'gemini-4-neon-medium', 'claude-opus-5-5-high'])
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

  test('listAgyModels drains stdout completely on close', async () => {
    const dir = makeTempDir()
    const bin = writeFakeNodeBin(dir, 'fake-agy', 'process.stdout.write("gemini-4-neon-high  Neon\\nclaude-opus-5-5-high  Opus\\n");\n')
    expect(await listAgyModels(bin)).toEqual(['gemini-4-neon-high', 'claude-opus-5-5-high'])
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
  test('agyArgs builds acp subcommand with optional --add-dir flags', () => {
    expect(agyArgs()).toEqual(['acp'])
    expect(agyArgs(['/tmp/a', '', '/tmp/b'])).toEqual(['acp', '--add-dir', '/tmp/a', '--add-dir', '/tmp/b'])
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

  test('refuses compact turns', () => {
    const engine = agyEngine({
      caps: () => engineCaps('agy'),
      locate: async () => '/usr/local/bin/agy',
      run: () => stubHandle()
    })
    expect(() =>
      engine.start(
        {
          bin: '/usr/local/bin/agy',
          cwd: '/work',
          start: { kind: 'resume', sessionId: 'conv-1' },
          action: { kind: 'compact', prompt: '/compact' },
          onEvent: () => {}
        },
        { systemPrompt: '', requestTag: 't' }
      )
    ).toThrow(/compact/)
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

describe('startAcp with fake agy acp process', () => {
  function writeFakeAgy(dir: string, behavior: 'normal' | 'authRequired'): string {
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
  { id: 'mode', category: 'mode', currentValue: curMode, options: [{ value: 'default' }, { value: 'accept-edits' }] }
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
