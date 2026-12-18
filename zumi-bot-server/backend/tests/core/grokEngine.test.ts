import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { ACP_TEXT } from '@zumibot/shared/acp'
import { GROK_REFUSALS, engineCaps } from '@zumibot/shared/engine'
import type { AcpRunOptions } from '../../src/core/acp/acpRunner'
import { AttachmentStore } from '../../src/core/attachments/attachmentStore'
import { ChatService, type ChatServiceDeps } from '../../src/core/chat/chatService'
import type { RunHandle } from '../../src/core/engines/engine'
import { grokAcpMode, grokArgs, grokEngine, grokFileModel, grokModel, grokStartOf } from '../../src/core/engines/grokEngine'
import type { McpServerSpec } from '../../src/core/ipc/mcpSpec'
import { ChatStore } from '../../src/core/store/chatStore'
import { TODO_SYSTEM } from '../../src/core/todos/todoPrompt'
import { VAULT_SYSTEM } from '../../src/core/vault/vaultPrompt'

const temps: string[] = []
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const stubHandle = (): RunHandle => ({
  stop: () => {},
  send: () => false,
  done: Promise.resolve({ exitCode: 0, signal: null, stderr: '', spawnError: null, result: null, stopped: false })
})

function make(seen: AcpRunOptions[] = [], locate: () => Promise<string | null> = async () => '/usr/bin/grok') {
  return grokEngine({
    caps: () => engineCaps('grok'),
    locate,
    run: (o) => {
      seen.push(o)
      return stubHandle()
    }
  })
}

const baseTurn = {
  bin: '/usr/bin/grok',
  cwd: '/work',
  start: { kind: 'new' } as const,
  action: { kind: 'turn' as const, prompt: 'hello' },
  onEvent: () => {}
}

describe('grokFileModel', () => {
  test("drops a Claude agent file's model, as grokModel drops the rest", () => {
    for (const m of ['claude-opus-5-5', 'Claude-Sonnet-4-5', 'opus', 'inherit', '', null, undefined, 'gpt-5', 'gemini-3-pro']) {
      expect(grokFileModel(m), String(m)).toBeUndefined()
    }
    expect(grokFileModel('grok-code-fast-1')).toBe('grok-code-fast-1')
  })
})

describe('grokEngine', () => {
  test('argv pins the permission mode before agent stdio', () => {
    expect(grokArgs()).toEqual(['--permission-mode', 'default', 'agent', 'stdio'])
  })

  test('grokAcpMode: plan stays plan, everything else is default (never Turbo)', () => {
    expect(grokAcpMode('plan')).toBe('plan')
    for (const m of ['auto', 'acceptEdits', 'manual', undefined] as const) expect(grokAcpMode(m)).toBe('default')
  })

  test('grokModel drops blank and non-fitting models', () => {
    expect(grokModel('grok-4.7')).toBe('grok-4.7')
    expect(grokModel(' grok-4.6 ')).toBe('grok-4.6')
    expect(grokModel('opus')).toBeUndefined()
    expect(grokModel('inherit')).toBeUndefined()
    expect(grokModel('  ')).toBeUndefined()
    expect(grokModel(null)).toBeUndefined()
  })

  test('grokStartOf maps new and resume and refuses fork', () => {
    expect(grokStartOf({ kind: 'new' })).toEqual({ kind: 'new' })
    expect(grokStartOf({ kind: 'resume', sessionId: 's1' })).toEqual({ kind: 'resume', sessionId: 's1' })
    expect(() => grokStartOf({ kind: 'fork', sessionId: 's1', at: 'u1' })).toThrow(/fork/)
  })

  test('engine id and locate', async () => {
    const engine = make([], async () => null)
    expect(engine.engine).toBe('grok')
    expect(await engine.locate()).toBeNull()
  })

  test('start forwards options and has no effort key', () => {
    const seen: AcpRunOptions[] = []
    make(seen).start(
      { ...baseTurn, start: { kind: 'resume', sessionId: 'c1' } },
      { model: 'grok-4.7', permissionMode: 'plan', systemPrompt: 'be brief', requestTag: 't1' }
    )
    expect(seen[0]).toMatchObject({
      bin: '/usr/bin/grok',
      args: ['--permission-mode', 'default', 'agent', 'stdio'],
      cwd: '/work',
      start: { kind: 'resume', sessionId: 'c1' },
      prompt: 'hello',
      systemPrompt: 'be brief',
      requestTag: 't1',
      model: 'grok-4.7',
      mode: 'plan',
      planRequests: true,
      subagents: true,
      signedOutText: GROK_REFUSALS.signedOut,
      modelFailedText: GROK_REFUSALS.modelFailed
    })
    expect('effort' in seen[0]).toBe(false)
  })

  test('model key absent when unset; auto runs as default', () => {
    const seen: AcpRunOptions[] = []
    make(seen).start(baseTurn, { permissionMode: 'auto', systemPrompt: '', requestTag: 't2' })
    expect('model' in seen[0]).toBe(false)
    expect(seen[0].mode).toBe('default')
  })

  test('forwards mcpServers when provided', () => {
    const seen: AcpRunOptions[] = []
    const mcpServers: McpServerSpec[] = [
      { name: 'zumibot_todos', command: '/usr/bin/node', args: ['/todo.mjs'], passEnv: ['ZUMIBOT_TODOS_IPC'], fixedEnv: {} }
    ]
    make(seen).start(baseTurn, { systemPrompt: '', mcpServers, requestTag: 't-mcp' })
    expect(seen[0].mcpServers).toEqual(mcpServers)
  })

  test('translates compact turns into read-only summary runs without MCP bridges', () => {
    const seen: AcpRunOptions[] = []
    const mcpServers: McpServerSpec[] = [
      { name: 'zumibot_todos', command: '/usr/bin/node', args: ['/todo.mjs'], passEnv: ['ZUMIBOT_TODOS_IPC'], fixedEnv: {} }
    ]
    make(seen).start(
      { ...baseTurn, start: { kind: 'resume', sessionId: 'c1' }, action: { kind: 'compact', prompt: '/compact focus on auth' } },
      { model: 'grok-4.7', permissionMode: 'auto', mcpServers, systemPrompt: 'be brief', requestTag: 't-compact' }
    )
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({
      args: ['--permission-mode', 'default', 'agent', 'stdio'],
      start: { kind: 'resume', sessionId: 'c1' },
      model: 'grok-4.7',
      readOnly: true,
      requireNonWritingMode: true,
      autoWriteModeText: ACP_TEXT.compactAutoMode
    })
    expect(seen[0].mode).toBeUndefined()
    expect(seen[0].mcpServers).toBeUndefined()
    expect(seen[0].prompt).toContain('Do not call any tools')
    expect(seen[0].prompt).toContain('focus on auth')
  })
})

describe('grok in ChatService', () => {
  test('grok turns receive ZumiBot bridges (mini-app writes and processes held for approval), bridge prompts and the board note', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zumibot-grok-test-'))
    temps.push(dir)
    const store = new ChatStore(dir)
    const files = new AttachmentStore(join(dir, 'attachments'), () => 'unused')
    const grokCalls: AcpRunOptions[] = []
    const miniAppOwners: Array<{ readOnly?: boolean }> = []
    const procCreate = vi.fn(() => ({
      mcp: spec('zumibot_processes', 'PROCESSES'),
      args: [],
      env: { ZUMIBOT_PROCESSES_CAPABILITY: 'cp', ZUMIBOT_PROCESSES_IPC: '/p' },
      dispose: () => {}
    }))
    let n = 0
    const spec = (name: string, key: string, fixedEnv: Record<string, string> = {}): McpServerSpec => ({
      name,
      command: process.execPath,
      args: [`/${name}.mjs`],
      passEnv: [`ZUMIBOT_${key}_CAPABILITY`, `ZUMIBOT_${key}_IPC`],
      fixedEnv
    })
    const svc = new ChatService({
      store,
      files,
      locate: async () => '/bin/claude',
      run: () => {
        throw new Error('claude must not run for a grok agent')
      },
      push: () => {},
      now: () => 1000 + ++n,
      newId: () => `id-${++n}`,
      permissionMode: 'auto',
      disallowedToolsFor: () => [],
      engineOf: async (agent) => (agent === 'grok-agent' ? 'grok' : 'claude'),
      grok: {
        locate: async () => '/usr/bin/grok',
        definitionOf: async () => ({ body: 'You are a Grok agent.', model: null }),
        run: (o) => {
          grokCalls.push(o)
          return {
            stop: () => {},
            send: () => false,
            done: Promise.resolve().then(() => {
              o.onEvent({ kind: 'init', sessionId: 'grok-s1' })
              o.onEvent({ kind: 'assistantText', text: 'ok' })
              o.onEvent({
                kind: 'result',
                subtype: 'end_turn',
                isError: false,
                numTurns: 1,
                sessionId: 'grok-s1',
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
    const chat = await store.create('grok-agent', dir)
    await svc.send(chat.id, 'hi')
    // Both hold their actions on the server until the user approves.
    expect(procCreate).toHaveBeenCalledWith(expect.objectContaining({ approve: expect.any(Function) }))
    expect(miniAppOwners).toEqual([expect.objectContaining({ approve: expect.any(Function) })])
    expect(miniAppOwners[0]).not.toHaveProperty('readOnly', true)
    expect(grokCalls[0].mcpServers?.map((s) => s.name)).toEqual([
      'zumibot_browser',
      'zumibot_todos',
      'zumibot_vault',
      'zumibot_processes',
      'zumibot_miniapps'
    ])
    expect(grokCalls[0].systemPrompt).toContain(TODO_SYSTEM)
    expect(grokCalls[0].systemPrompt).toContain(VAULT_SYSTEM)
    expect(grokCalls[0].systemPrompt).toContain('BROWSER PROMPT')
    expect(JSON.stringify(grokCalls[0].prompt)).toContain('BOARD NOTE')
  })

  test('compact on a Grok chat summarizes silently, rejects permissions, and seeds the following turn on a new session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zumibot-grok-compact-'))
    temps.push(dir)
    const store = new ChatStore(dir)
    const files = new AttachmentStore(join(dir, 'attachments'), () => 'unused')
    const grokCalls: AcpRunOptions[] = []
    const sentReplies: object[] = []
    let n = 0
    let turnNo = 0
    const svc = new ChatService({
      store,
      files,
      locate: async () => '/bin/claude',
      run: () => {
        throw new Error('claude must not run for a grok agent')
      },
      push: () => {},
      now: () => 1000 + ++n,
      newId: () => `id-${++n}`,
      permissionMode: 'manual',
      disallowedToolsFor: () => [],
      engineOf: async (agent) => (agent === 'grok-agent' ? 'grok' : 'claude'),
      grok: {
        locate: async () => '/usr/bin/grok',
        definitionOf: async () => ({ body: 'You are a Grok agent.', model: null }),
        run: (o) => {
          grokCalls.push(o)
          const idx = ++turnNo
          const sid = idx <= 2 ? 'grok-s1' : 'grok-s2'
          const replyText = idx === 1 ? 'grok reply 1' : idx === 2 ? 'Grok compact summary' : 'grok reply 2'
          const result = {
            kind: 'result' as const,
            subtype: 'end_turn',
            isError: false,
            numTurns: 1,
            sessionId: sid,
            denials: [],
            windows: {},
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
                  requestId: 'gp-1',
                  toolName: 'Bash',
                  toolUseId: 'gt-1',
                  input: { command: 'whoami' },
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
    const chat = await store.create('grok-agent', dir)
    await svc.send(chat.id, 'first prompt')
    const itemsBefore = await store.loadItems(chat.id)
    await svc.compact(chat.id, 'keep error codes')
    expect(grokCalls[1]).toMatchObject({
      start: { kind: 'new' },
      readOnly: true,
      requireNonWritingMode: true,
      autoWriteModeText: ACP_TEXT.compactAutoMode
    })
    expect(grokCalls[1].mode).toBeUndefined()
    expect(JSON.stringify(sentReplies[0])).toContain('"behavior":"deny"')
    expect(await store.loadItems(chat.id)).toEqual(itemsBefore)
    expect((await store.get(chat.id))?.compact).toEqual({ text: 'Grok compact summary', after: itemsBefore.at(-1)!.id })
    expect((await store.get(chat.id))?.next).toEqual({ seed: true, compacted: true })
    expect((await store.get(chat.id))?.context).toMatchObject({ used: null, window: null })

    await svc.send(chat.id, 'second prompt')
    expect(grokCalls[2].start).toEqual({ kind: 'new' })
    expect(grokCalls[2].prompt).toContain('<conversation_summary>\nGrok compact summary\n</conversation_summary>')
    expect((await store.loadItems(chat.id)).map((i) => i.type)).toEqual(['user', 'assistant', 'user', 'assistant'])
    // Stale compacted context (window: null) cleared after the new turn finished without reporting context.
    expect((await store.get(chat.id))?.context).toBeUndefined()
  })
})
