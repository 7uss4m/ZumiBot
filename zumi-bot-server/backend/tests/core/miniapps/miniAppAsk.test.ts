import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { CODEX_SIDE_HOOK_UNCONFIRMED, SIDE_GUARD_SETTINGS } from '../../../src/core/btw/sideRun'
import { SideQuestions } from '../../../src/core/btw/sideQuestions'
import type { CodexRunOptions } from '../../../src/core/codex/codexRunner'
import type { RunHandle, RunOptions } from '../../../src/core/chat/claudeRunner'
import { ChatStore } from '../../../src/core/store/chatStore'

let dir: string
let store: ChatStore

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-miniapp-ask-'))
  store = new ChatStore(dir)
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('SideQuestions.ephemeralAsk', () => {
  it('runs a read-only side question with SIDE_GUARD_SETTINGS, writes no chat or btw items, and rejects when source chat is gone', async () => {
    const chat = await store.create('alice', dir, { title: 'Alice Chat' })
    const broadcasts: unknown[] = []
    const seenArgs: string[][] = []
    const side = new SideQuestions({
      store,
      chats: {
        sideBase: () => null,
        refreshSideBase: async (_a, b) => b,
        sideBrowser: async () => null,
        sideDesktop: async () => null,
        probePermission: () => false,
        probeConnectors: async () => ({ prefixes: {}, off: [] }),
        probeSetup: async () => ({ args: [] })
      },
      groups: {
        refuseCodex: async () => {},
        sideThread: async () => [],
        pickInput: async () => ({ members: [], question: '', messages: [], working: [] })
      },
      pick: async () => null,
      baseFor: async () => ({
        bin: '/fake/claude',
        cwd: dir,
        tmpDir: null,
        active: false,
        live: null,
        start: null,
        browser: false,
        asks: false,
        args: { agentName: 'alice', permissionMode: 'auto', disallowedTools: [], extraArgs: [], appendSystemPrompt: '' }
      }),
      run: (o: RunOptions): RunHandle => {
        seenArgs.push(o.args)
        setImmediate(() => {
          o.onEvent({ kind: 'assistantText', text: 'Here is the summary.' })
        })
        return {
          send: () => true,
          steer: () => true,
          stop: () => {},
          done: new Promise((resolve) =>
            setImmediate(() =>
              resolve({
                exitCode: 0,
                signal: null,
                stderr: '',
                spawnError: null,
                result: {
                  kind: 'result',
                  subtype: 'success',
                  isError: false,
                  numTurns: 1,
                  sessionId: 's-fork',
                  denials: [],
                  windows: {},
                  uuid: null,
                  cost: null
                },
                stopped: false
              })
            )
          )
        }
      },
      broadcast: (c, e) => broadcasts.push({ c, e }),
      recordCost: vi.fn(),
      now: () => 5000
    })

    const res = await side.ephemeralAsk(chat.id, 'Summarize status')
    expect(res).toEqual({ answer: 'Here is the summary.', agent: 'alice' })
    expect(seenArgs[0]).toContain(SIDE_GUARD_SETTINGS)
    expect(await store.loadItems(chat.id)).toEqual([])
    expect(await store.loadSide(chat.id)).toEqual([])
    expect(broadcasts).toEqual([])

    await store.remove(chat.id)
    await expect(side.ephemeralAsk(chat.id, 'Still there?')).rejects.toThrow(/source chat/i)
  })

  it('fails closed after two untrusted-hook attempts for native and continued Codex chats', async () => {
    const codexChat = await store.create('codex-agent', dir, { title: 'Codex Chat' })
    const continueCodexChat = await store.create('claude-agent', dir, { title: 'Continued on Codex', engine: 'codex' })
    const codexRun = vi.fn((_o: CodexRunOptions) => ({
      send: () => true,
      stop: () => {},
      done: Promise.resolve({
        exitCode: 1,
        signal: null,
        stderr: '',
        spawnError: null,
        result: null,
        stopped: false,
        hooksUntrusted: true as const
      })
    }))
    const claudeRun = vi.fn()

    const side = new SideQuestions({
      store,
      chats: {
        sideBase: () => null,
        refreshSideBase: async (_a, b) => b,
        sideBrowser: async () => null,
        sideDesktop: async () => null,
        probePermission: () => false,
        probeConnectors: async () => ({ prefixes: {}, off: [] }),
        probeSetup: async () => ({ args: [] })
      },
      groups: {
        refuseCodex: async () => {},
        sideThread: async () => [],
        pickInput: async () => ({ members: [], question: '', messages: [], working: [] })
      },
      pick: async () => null,
      engineOf: async (agent, chatId) => {
        if (agent === 'codex-agent') return 'codex'
        const meta = chatId ? await store.get(chatId) : null
        return meta?.engine === 'codex' ? 'codex' : 'claude'
      },
      baseFor: async () => ({
        bin: '/fake/codex',
        cwd: dir,
        tmpDir: null,
        active: false,
        live: null,
        start: null,
        browser: false,
        asks: false,
        codex: { threadId: 't1', at: null, baseInstructions: '' },
        args: { agentName: 'codex-agent', permissionMode: 'auto', disallowedTools: [], extraArgs: [], appendSystemPrompt: '' }
      }),
      run: claudeRun,
      codexRun,
      broadcast: () => {},
      recordCost: vi.fn(),
      now: () => 5000
    })

    await expect(side.ephemeralAsk(codexChat.id, 'Status?')).rejects.toThrow(CODEX_SIDE_HOOK_UNCONFIRMED)
    await expect(side.ephemeralAsk(continueCodexChat.id, 'Status?')).rejects.toThrow(CODEX_SIDE_HOOK_UNCONFIRMED)
    expect(codexRun).toHaveBeenCalledTimes(4)
    for (const [options] of codexRun.mock.calls) {
      expect(options).toMatchObject({ thread: { hooks: [expect.anything()], sandbox: 'read-only', mcpServers: [] } })
    }
    expect(claudeRun).not.toHaveBeenCalled()
  })

  it('answers as the creating room member when still in the room, falling back to members[0] otherwise', async () => {
    const room = await store.createGroup(['alice', 'bob'], dir, 'Team Room')
    const seenAgents: string[] = []
    const side = new SideQuestions({
      store,
      chats: {
        sideBase: () => null,
        refreshSideBase: async (_a, b) => b,
        sideBrowser: async () => null,
        sideDesktop: async () => null,
        probePermission: () => false,
        probeConnectors: async () => ({ prefixes: {}, off: [] }),
        probeSetup: async () => ({ args: [] })
      },
      groups: {
        refuseCodex: async () => {},
        sideThread: async () => [],
        pickInput: async () => ({ members: [], question: '', messages: [], working: [] })
      },
      pick: async () => null,
      baseFor: async (_chatId, agent) => ({
        bin: '/fake/claude',
        cwd: dir,
        tmpDir: null,
        active: false,
        live: null,
        start: null,
        browser: false,
        asks: false,
        args: { agentName: agent, permissionMode: 'auto', disallowedTools: [], extraArgs: [], appendSystemPrompt: '' }
      }),
      run: (o: RunOptions): RunHandle => {
        const agentIdx = o.args.indexOf('--agent')
        seenAgents.push(agentIdx >= 0 ? (o.args[agentIdx + 1] ?? '') : '')
        setImmediate(() => {
          o.onEvent({ kind: 'assistantText', text: `Answer from ${seenAgents.at(-1)}` })
        })
        return {
          send: () => true,
          steer: () => true,
          stop: () => {},
          done: new Promise((resolve) =>
            setImmediate(() =>
              resolve({
                exitCode: 0,
                signal: null,
                stderr: '',
                spawnError: null,
                result: {
                  kind: 'result',
                  subtype: 'success',
                  isError: false,
                  numTurns: 1,
                  sessionId: 's-room',
                  denials: [],
                  windows: {},
                  uuid: null,
                  cost: null
                },
                stopped: false
              })
            )
          )
        }
      },
      broadcast: () => {},
      recordCost: vi.fn(),
      now: () => 5000
    })

    // App created by bob in a room [alice, bob] -> answers as bob
    const resBob = await side.ephemeralAsk(room.id, 'Status?', { agent: 'bob' })
    expect(resBob).toEqual({ answer: 'Answer from bob', agent: 'bob' })

    // Creator removed from room -> falls back to members[0] (alice)
    const resFallback = await side.ephemeralAsk(room.id, 'Status?', { agent: 'charlie' })
    expect(resFallback).toEqual({ answer: 'Answer from alice', agent: 'alice' })
  })
})
