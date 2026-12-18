import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { SCREEN_ROW_NOT_SHARED, SCREEN_ROW_SHARED, SCREEN_TOOL_NAME } from '@zumibot/shared/screen'
import type { ChatItem, ChatPush } from '@zumibot/shared/types'
import { ChatStore } from '../../src/core/store/chatStore'
import { AttachmentStore } from '../../src/core/attachments/attachmentStore'
import { ChatService, privateToolOf, type ChatServiceDeps } from '../../src/core/chat/chatService'
import { allowResponse } from '../../src/core/chat/controlProtocol'
import { buildArgs, type RunHandle, type RunOptions, type RunOutcome } from '../../src/core/chat/claudeRunner'
import type { RunEvent } from '../../src/core/chat/streamParser'
import type { CodexRunOptions } from '../../src/core/codex/codexRunner'
import type { AuditSource } from '../../src/core/audit/auditService'
import type { AuditTap } from '../../src/core/audit/auditTap'
import type { McpServerSpec } from '../../src/core/ipc/mcpSpec'
import { RUN_SYSTEM } from '../../src/core/processes/processPrompt'
import { MINIAPP_SYSTEM } from '../../src/core/miniapps/miniAppPrompt'
import { WHITEBOARD_SYSTEM } from '@zumibot/shared/whiteboard'
import { SCREEN_SYSTEM } from '../../src/core/screen/screenPrompt'
import { ScreenRequests, type ScreenOwner } from '../../src/core/screen/screenRequests'
import type { ScreenTurn } from '../../src/core/screen/screenIpc'
import type { ScreenTurns } from '../../src/core/screen/screenApplication'
import { askSystem } from '../../src/core/asks/askPrompt'
import { chatHandoffSection } from '../../src/core/chat/groupPrompts'

// The screen bridge through ChatService, against a fake claude CLI (a script per run) and a fake bridge turn that wraps a real
// ScreenRequests, as app.ts wires them. See docs/architecture/screen-share.md.

interface Script {
  events?: RunEvent[]
  outcome?: Partial<RunOutcome>
  hang?: boolean
  end?: () => void
}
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
const baseOutcome = (o: Partial<RunOutcome> = {}): RunOutcome => ({
  exitCode: 0,
  signal: null,
  stderr: '',
  spawnError: null,
  result: okResult as RunOutcome['result'],
  stopped: false,
  ...o
})
const pong: RunEvent[] = [{ kind: 'init', sessionId: 's1' }, { kind: 'assistantText', text: 'pong' }, okResult]

const SCREEN_CONFIG = '{"mcpServers":{"zumibot_screen":{"type":"stdio"}}}'
const ASK_CONFIG = '{"mcpServers":{"zumibot_agents":{"type":"stdio"}}}'
const SCREEN_IPC = '/tmp/private-screen-ipc'
const screenSpec = (): McpServerSpec => ({
  name: 'zumibot_screen',
  command: '/usr/bin/node',
  args: ['/opt/cb/screenBridge.mjs'],
  passEnv: ['ZUMIBOT_SCREEN_CAPABILITY', 'ZUMIBOT_SCREEN_IPC'],
  fixedEnv: {},
  timeoutMs: 660_000
})
// A 24-byte PNG header: the size is all the server reads of a frame.
const png = (width: number, height: number): Buffer => {
  const b = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b)
  b.write('IHDR', 12, 'ascii')
  b.writeUInt32BE(width, 16)
  b.writeUInt32BE(height, 20)
  return b
}

let dir: string
let store: ChatStore
let files: AttachmentStore
let calls: RunOptions[]
let scripts: Script[]
let pushes: ChatPush[]
let sent: object[]
let n: number
let svc: ChatService
let requests: ScreenRequests
let owners: ScreenOwner[]
let disposed: number
let looks: AbortController[]
let stopped: string[]

const turns = (): ScreenTurns => ({
  create: (owner, onCard): ScreenTurn => {
    owners.push(owner)
    const unregister = requests.registerTurn(owner.turnId, onCard)
    const id = owners.length
    return {
      mcp: screenSpec(),
      args: ['--mcp-config', SCREEN_CONFIG],
      env: {
        ZUMIBOT_SCREEN_CAPABILITY: `screen-cap-${id}`,
        ZUMIBOT_SCREEN_IPC: SCREEN_IPC,
        CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0'
      },
      dispose: () => {
        disposed++
        unregister()
        // What the real turn does: a call still open is aborted, so its look ends interrupted.
        for (const look of looks) look.abort()
      }
    }
  }
})

const makeService = (extra: Partial<ChatServiceDeps> = {}) =>
  new ChatService({
    store,
    files,
    locate: async () => '/bin/claude',
    run: (o) => {
      calls.push(o)
      const s = scripts.shift() ?? { events: pong }
      let release: (x: RunOutcome) => void = () => {}
      const done = new Promise<RunOutcome>((resolve) => {
        release = resolve
        if (s.hang) {
          s.end = () => resolve(baseOutcome(s.outcome))
          setImmediate(() => s.events?.forEach((e) => o.onEvent(e)))
        } else
          setImmediate(() => {
            s.events?.forEach((e) => o.onEvent(e))
            resolve(baseOutcome(s.outcome))
          })
      })
      return {
        stop: () => release(baseOutcome({ exitCode: null, signal: 'SIGINT', result: null, stopped: true })),
        send: (m: object) => {
          sent.push(m)
          return true
        },
        steer: () => false,
        done
      } as RunHandle
    },
    push: (p) => pushes.push(p),
    now: () => 1000 + n,
    newId: () => `x${++n}`,
    permissionMode: 'auto',
    disallowedToolsFor: () => [],
    agentRules: { has: () => false, add: () => {}, cli: () => [], addCli: async () => {} },
    screenTurns: turns(),
    screenStopChat: (chatId) => {
      stopped.push(chatId)
      requests.stopChat(chatId)
    },
    ...extra
  })

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-screen-svc-'))
  store = new ChatStore(dir)
  files = new AttachmentStore(join(dir, 'attachments'), () => 'unused')
  calls = []
  scripts = []
  pushes = []
  sent = []
  n = 0
  owners = []
  disposed = 0
  looks = []
  stopped = []
  requests = new ScreenRequests({ waitMs: 60_000, now: () => 1, newId: () => 'look1' })
  svc = makeService()
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

const itemsOf = (id: string) => store.loadItems(id)
const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1]
const hasScreen = (o: RunOptions) => o.args.includes(SCREEN_CONFIG)
const approvals = () => pushes.filter((p): p is Extract<ChatPush, { kind: 'approvals' }> => p.kind === 'approvals').map((p) => p.pending)
const req = (requestId: string, toolName: string, input: unknown, toolUseId: string): RunEvent => ({
  kind: 'permissionRequest',
  requestId,
  toolName,
  input,
  description: null,
  reason: null,
  toolUseId
})
const lookOf = (items: ChatItem[]) => items.find((i): i is Extract<ChatItem, { type: 'screen-request' }> => i.type === 'screen-request')

describe('screen bridge in a run', () => {
  it("a continued chat's handoff leads the appended prompt on every turn", async () => {
    const handoff = { text: 'We picked SQLite.', from: { chatId: 'old', title: 'Old chat' }, at: 1 }
    const c = await store.create('helper', dir, { handoff })
    await svc.send(c.id, 'hello')
    await svc.send(c.id, 'again')
    for (const call of calls.slice(0, 2))
      expect(argAfter(call.args, '--append-system-prompt')).toBe(
        [chatHandoffSection(handoff), RUN_SYSTEM, MINIAPP_SYSTEM, WHITEBOARD_SYSTEM, SCREEN_SYSTEM].join('\n\n')
      )
  })

  it('an eligible single chat run gets --mcp-config for zumibot_screen and SCREEN_SYSTEM in the appended prompt', async () => {
    const c = await store.create('helper', dir)
    await svc.send(c.id, 'hello')
    expect(argAfter(calls[0].args, '--mcp-config')).toBe(SCREEN_CONFIG)
    expect(argAfter(calls[0].args, '--append-system-prompt')).toBe(
      [RUN_SYSTEM, MINIAPP_SYSTEM, WHITEBOARD_SYSTEM, SCREEN_SYSTEM].join('\n\n')
    )
    expect(calls[0].env).toMatchObject({ ZUMIBOT_SCREEN_CAPABILITY: 'screen-cap-1', ZUMIBOT_SCREEN_IPC: SCREEN_IPC })
    expect(owners[0]).toMatchObject({ chatId: c.id })
    expect(owners[0].agent()).toBe('helper')
    expect(disposed).toBe(1)
  })

  it('the screen bridge comes after the ask bridge, and its paragraph after the roster', async () => {
    svc = makeService({
      askTurns: { create: () => ({ mcp: screenSpec(), args: ['--mcp-config', ASK_CONFIG], env: {}, dispose: () => {} }) },
      askRoster: async () => [{ name: 'b', description: 'Makes cards' }]
    })
    const c = await store.create('helper', dir)
    await svc.send(c.id, 'hello')
    const args = calls[0].args
    expect(args.indexOf(ASK_CONFIG)).toBeLessThan(args.indexOf(SCREEN_CONFIG))
    expect(argAfter(args, '--append-system-prompt')).toBe(
      [RUN_SYSTEM, MINIAPP_SYSTEM, WHITEBOARD_SYSTEM, askSystem([{ name: 'b', description: 'Makes cards' }]), SCREEN_SYSTEM].join('\n\n')
    )
  })

  it('no screen bridge for Zumi Bot, spec.auto, a non-empty askChain, or compact', async () => {
    const zumi = await store.create('zumi-bot', dir)
    await svc.send(zumi.id, 'make an agent')
    expect(hasScreen(calls[0])).toBe(false)

    const routine = await store.create('helper', dir)
    await svc.send(routine.id, 'tick', [], undefined, undefined, undefined, undefined, true)
    expect(hasScreen(calls[1])).toBe(false)

    const asked = await store.create('helper', dir)
    let items: ChatItem[] = []
    const r = svc.claim(asked.id)
    await svc.agentTurn(
      asked.id,
      r,
      {
        agentName: 'helper',
        sessionId: null,
        prompt: 'go',
        seedPrompt: () => 'go',
        extraArgs: [],
        disallowedTools: [],
        allowScope: asked.id,
        askChain: ['a'],
        saveSession: async () => {}
      },
      { get: () => items, set: (next) => (items = next) }
    )
    svc.release(asked.id, r)
    expect(hasScreen(calls[2])).toBe(false)

    const c = await store.create('helper', dir)
    await svc.send(c.id, 'one')
    scripts.push({ events: [{ kind: 'init', sessionId: 's1' }, okResult] })
    await svc.compact(c.id, '')
    expect(calls).toHaveLength(5)
    expect(hasScreen(calls[3])).toBe(true)
    expect(hasScreen(calls[4])).toBe(false)
    for (const call of [calls[0], calls[1], calls[2], calls[4]]) {
      expect(argAfter(call.args, '--append-system-prompt') ?? '').not.toContain(SCREEN_SYSTEM)
      expect(call.env?.ZUMIBOT_SCREEN_CAPABILITY).toBeUndefined()
    }
    expect(owners).toHaveLength(1)
  })

  it('no screen bridge for a workflow step or an asked chat, whose turns nobody watches', async () => {
    for (const flag of [{ workflow: true as const }, { asked: true as const }]) {
      const c = await store.create('helper', dir)
      let items: ChatItem[] = []
      const r = svc.claim(c.id)
      await svc.agentTurn(
        c.id,
        r,
        {
          agentName: 'helper',
          sessionId: null,
          prompt: 'go',
          seedPrompt: () => 'go',
          extraArgs: [],
          disallowedTools: [],
          allowScope: c.id,
          saveSession: async () => {},
          ...flag
        },
        { get: () => items, set: (next) => (items = next) }
      )
      svc.release(c.id, r)
    }
    expect(calls).toHaveLength(2)
    for (const call of calls) expect(hasScreen(call)).toBe(false)
    expect(owners).toHaveLength(0)
  })

  it('a room member gets the screen bridge too', async () => {
    const room = await store.create('helper', dir)
    let items: ChatItem[] = []
    const r = svc.claim(room.id)
    await svc.agentTurn(
      room.id,
      r,
      {
        agentName: 'ui',
        author: 'ui',
        turnId: 't1',
        sessionId: null,
        prompt: 'go',
        seedPrompt: () => 'go',
        extraArgs: [],
        disallowedTools: [],
        allowScope: room.id,
        saveSession: async () => {}
      },
      { get: () => items, set: (next) => (items = next) }
    )
    svc.release(room.id, r)
    expect(hasScreen(calls[0])).toBe(true)
  })

  it('screen_look skips the CLI approval card, rule and risk hint', async () => {
    const risk = vi.fn(async () => null)
    const rules = { has: vi.fn(() => false), add: vi.fn(), cli: () => [], addCli: vi.fn(async () => {}) }
    const tap = { decided: vi.fn(), end: vi.fn(), event: vi.fn() }
    svc = makeService({
      approvalRisk: risk,
      agentRules: rules,
      audit: { tap: () => tap as unknown as AuditTap } as AuditSource
    })
    const c = await store.create('helper', dir)
    const input = { reason: 'what the dialog says' }
    scripts.push({
      hang: true,
      events: [
        { kind: 'toolUse', id: 'look-tool', name: SCREEN_TOOL_NAME, input },
        req('look-permission', SCREEN_TOOL_NAME, input, 'look-tool')
      ]
    })
    const done = svc.send(c.id, 'look')
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent).toEqual([allowResponse('look-permission', input)])
    expect(tap.decided).toHaveBeenCalledWith('look-permission', { kind: 'allowedByZumiBot', why: 'screen' })
    expect(svc.pendingCount(c.id)).toBe(0)
    svc.stop(c.id)
    await done
    expect((await itemsOf(c.id)).some((i) => i.type === 'approval')).toBe(false)
    expect(risk).not.toHaveBeenCalled()
    expect(rules.add).not.toHaveBeenCalled()
    expect(rules.addCli).not.toHaveBeenCalled()
  })

  it('without the screen bridge, a tool of that name asks like any other', async () => {
    svc = makeService({ screenTurns: undefined })
    const c = await store.create('helper', dir)
    scripts.push({
      hang: true,
      events: [{ kind: 'toolUse', id: 'o', name: SCREEN_TOOL_NAME, input: {} }, req('o-permission', SCREEN_TOOL_NAME, {}, 'o')]
    })
    const done = svc.send(c.id, 'go')
    await vi.waitFor(() => expect(svc.pendingCount(c.id)).toBe(1))
    expect(sent).toEqual([])
    svc.stop(c.id)
    await done
  })

  it('a look publishes a screen-request card that counts as waiting, and drops out once shared', async () => {
    const c = await store.create('helper', dir)
    const script: Script = { hang: true, events: [{ kind: 'init', sessionId: 's1' }] }
    scripts.push(script)
    const done = svc.send(c.id, 'look')
    await vi.waitFor(() => expect(owners).toHaveLength(1))
    const look = requests.request(owners[0], 'see the error', new AbortController().signal)
    await vi.waitFor(() => expect(approvals().at(-1)).toBe(1))
    expect(svc.pendingCount(c.id)).toBe(1)
    await vi.waitFor(async () => expect(lookOf(await itemsOf(c.id))).toMatchObject({ agent: 'helper', request: { status: 'pending' } }))
    expect(requests.frame(c.id, 'look1', png(40, 30))).toBe('ok')
    expect(await look).toMatchObject({ ok: true, width: 40, height: 30 })
    await vi.waitFor(() => expect(approvals().at(-1)).toBe(0))
    expect(svc.pendingCount(c.id)).toBe(0)
    await vi.waitFor(async () =>
      expect(lookOf(await itemsOf(c.id))).toMatchObject({ request: { status: 'shared', width: 40, height: 30, reason: 'see the error' } })
    )
    script.end!()
    await done
  })

  it('a pending look the turn outlives is stored as interrupted, never pending', async () => {
    const c = await store.create('helper', dir)
    const script: Script = { hang: true, events: [{ kind: 'init', sessionId: 's1' }] }
    scripts.push(script)
    const done = svc.send(c.id, 'look')
    await vi.waitFor(() => expect(owners).toHaveLength(1))
    void requests.request(owners[0], 'see it', new AbortController().signal)
    await vi.waitFor(() => expect(svc.pendingCount(c.id)).toBe(1))
    script.end!()
    await done
    expect(lookOf(await itemsOf(c.id))).toMatchObject({ request: { status: 'interrupted' } })
    expect(svc.pendingCount(c.id)).toBe(0)
    expect(approvals().at(-1)).toBe(0)
  })

  it('stored tool result is "Screen shared." and the stored item holds no base64', async () => {
    const c = await store.create('helper', dir)
    const blob = 'A'.repeat(600)
    scripts.push({
      events: [
        { kind: 'init', sessionId: 's1' },
        { kind: 'toolUse', id: 't1', name: SCREEN_TOOL_NAME, input: { reason: 'look' } },
        { kind: 'toolResult', toolUseId: 't1', content: '[image]\nScreen frame 8×8', isError: false },
        { kind: 'toolUse', id: 't2', name: SCREEN_TOOL_NAME, input: { reason: 'again' } },
        { kind: 'toolResult', toolUseId: 't2', content: 'The user did not share their screen.', isError: false },
        // Whatever else a result might carry, the row keeps only its fixed line.
        { kind: 'toolUse', id: 't3', name: SCREEN_TOOL_NAME, input: { reason: 'third' } },
        { kind: 'toolResult', toolUseId: 't3', content: `data:image/png;base64,${blob}`, isError: false },
        okResult
      ]
    })
    await svc.send(c.id, 'look')
    const items = await itemsOf(c.id)
    const rows = items.filter((i): i is Extract<ChatItem, { type: 'tool' }> => i.type === 'tool')
    expect(rows.map((r) => r.result)).toEqual([SCREEN_ROW_SHARED, SCREEN_ROW_NOT_SHARED, SCREEN_ROW_NOT_SHARED])
    const text = JSON.stringify(items)
    expect(text).not.toContain('data:')
    expect(text).not.toContain('base64')
    expect(text).not.toMatch(/[A-Za-z0-9+/]{100,}/)
    // The raw chat file, and the live pushes, too.
    const raw = await fs.readFile(join(dir, `${c.id}.json`), 'utf8').catch(() => '')
    expect(raw).not.toContain(blob)
    expect(JSON.stringify(pushes)).not.toContain(blob)
  })

  it('privateToolOf names the screen tool for dispatch records', () => {
    expect(privateToolOf(SCREEN_TOOL_NAME)).toBe('screen')
    expect(privateToolOf('mcp__other__screen_look')).toBeNull()
  })

  it('the capability and IPC path never appear in stored items', async () => {
    const c = await store.create('helper', dir)
    scripts.push({ outcome: { spawnError: `spawn failed: screen-cap-1 at ${SCREEN_IPC}`, result: null } })
    await expect(svc.send(c.id, 'go')).resolves.toBeUndefined()
    const text = JSON.stringify(await itemsOf(c.id))
    expect(text).toContain('spawn failed')
    for (const secret of ['screen-cap-1', SCREEN_IPC]) expect(text).not.toContain(secret)
  })

  it('a bridge that fails to start costs the run only the tool', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    svc = makeService({
      screenTurns: {
        create: () => {
          throw new Error('Screen sharing unavailable /tmp/secret')
        }
      }
    })
    const c = await store.create('helper', dir)
    await svc.send(c.id, 'go')
    expect(hasScreen(calls[0])).toBe(false)
    expect((await itemsOf(c.id)).map((i) => i.type)).toEqual(['user', 'assistant'])
    expect(log.mock.calls.flat().join(' ')).not.toContain('/tmp/secret')
    log.mockRestore()
  })

  it('a side run gets the same screen MCP args when the main run had them', async () => {
    const c = await store.create('helper', dir)
    await svc.send(c.id, 'hello')
    const base = svc.sideBase(c.id, 'helper')!
    expect(base).toMatchObject({ browser: true, screen: true })
    const turn = (await svc.sideBrowser(c.id, 'helper'))!
    expect(turn.args).toEqual(['--mcp-config', SCREEN_CONFIG])
    expect(turn.env.ZUMIBOT_SCREEN_CAPABILITY).toBe('screen-cap-2')
    expect(turn.servers).toEqual([screenSpec()])
    expect(owners[1]).toMatchObject({ chatId: c.id })
    expect(owners[1].turnId).not.toBe(owners[0].turnId)
    expect(
      buildArgs({
        ...base.args,
        resumeSessionId: null,
        extraArgs: [...base.args.extraArgs, ...turn.args],
        appendSystemPrompt: base.args.appendSystemPrompt
      })
    ).toEqual(calls[0].args)
    await turn.dispose()
    expect(disposed).toBe(2)
    // No screen on the main run: none on the side run.
    const z = await store.create('zumi-bot', dir)
    await svc.send(z.id, 'hi')
    expect(svc.sideBase(z.id, 'zumi-bot')).not.toHaveProperty('screen')
    expect(await svc.sideBrowser(z.id, 'zumi-bot')).toBeNull()
  })

  it('a fresh base (never stored) that has screen still gets the screen server in its side run', async () => {
    const c = await store.create('helper', dir)
    // No main run for this agent, as after a restart: the caller's base flag decides, as `asks` does.
    expect(svc.sideBase(c.id, 'newcomer')).toBeNull()
    const turn = (await svc.sideBrowser(c.id, 'newcomer', { chatId: c.id, entryId: 'e1' }, false, true))!
    expect(turn.args).toEqual(['--mcp-config', SCREEN_CONFIG])
    expect(turn.env.ZUMIBOT_SCREEN_CAPABILITY).toBe('screen-cap-1')
    expect(turn.servers).toEqual([screenSpec()])
    await turn.dispose()
    expect(disposed).toBe(1)
    // The caller's `false` wins over a live base that had it, and no flag from either means none.
    await svc.send(c.id, 'hello')
    expect(svc.sideBase(c.id, 'helper')).toMatchObject({ screen: true })
    expect(await svc.sideBrowser(c.id, 'helper', { chatId: c.id, entryId: 'e2' }, false, false)).toBeNull()
    expect(await svc.sideBrowser(c.id, 'newcomer', { chatId: c.id, entryId: 'e3' })).toBeNull()
  })

  it('Stop disposes the screen turn and a pending look resolves interrupted', async () => {
    const c = await store.create('helper', dir)
    scripts.push({ hang: true, events: [{ kind: 'init', sessionId: 's1' }] })
    const done = svc.send(c.id, 'look')
    await vi.waitFor(() => expect(owners).toHaveLength(1))
    const ac = new AbortController()
    looks.push(ac)
    const look = requests.request(owners[0], 'see it', ac.signal)
    await vi.waitFor(() => expect(svc.pendingCount(c.id)).toBe(1))
    svc.stop(c.id)
    await done
    expect(disposed).toBe(1)
    expect(await look).toEqual({ ok: false, status: 'interrupted' })
    expect(requests.pendingIds(c.id)).toEqual([])
    expect(lookOf(await itemsOf(c.id))).toMatchObject({ request: { status: 'interrupted' } })
    expect(svc.pendingCount(c.id)).toBe(0)
  })

  it("the chat leaving the running state calls requests.stopChat, after a room's last member", async () => {
    const room = await store.create('helper', dir)
    const member = (name: string, turnId: string) => {
      let items: ChatItem[] = []
      return svc.agentTurn(
        room.id,
        r,
        {
          agentName: name,
          author: name,
          turnId,
          sessionId: null,
          prompt: 'go',
          seedPrompt: () => 'go',
          extraArgs: [],
          disallowedTools: [],
          allowScope: room.id,
          saveSession: async () => {}
        },
        { get: () => items, set: (next) => (items = next) }
      )
    }
    const r = svc.claim(room.id)
    await member('ui', 't1')
    expect(stopped).toEqual([])
    await member('api', 't2')
    expect(stopped).toEqual([])
    svc.release(room.id, r)
    expect(stopped).toEqual([room.id])

    const c = await store.create('helper', dir)
    await svc.send(c.id, 'hello')
    expect(stopped).toEqual([room.id, c.id])
  })

  it('a look still pending when the chat stops running ends as stopped', async () => {
    const c = await store.create('helper', dir)
    const script: Script = { hang: true, events: [{ kind: 'init', sessionId: 's1' }] }
    scripts.push(script)
    const done = svc.send(c.id, 'look')
    await vi.waitFor(() => expect(owners).toHaveLength(1))
    // A look made through a stale owner: its turn's callback is gone, so only the chat's end can close it.
    const stale = requests.request({ chatId: c.id, turnId: 'gone', agent: () => 'helper' }, 'late', new AbortController().signal)
    script.end!()
    await done
    expect(await stale).toEqual({ ok: false, status: 'stopped' })
  })
})

describe('screen bridge on Codex', () => {
  it('a Codex run gets the screen server in codexServers, with its long tool timeout', async () => {
    const codexCalls: CodexRunOptions[] = []
    svc = makeService({
      engineOf: async () => 'codex',
      codex: {
        locate: async () => '/bin/codex',
        run: (o: CodexRunOptions): RunHandle => {
          codexCalls.push(o)
          return { stop: () => {}, send: () => false, done: Promise.resolve(baseOutcome()) } as RunHandle
        },
        definitionOf: async () => ({ body: 'You are the Codex helper.', model: null })
      }
    })
    const c = await store.create('cx', dir)
    await svc.send(c.id, 'hello')
    expect(calls).toHaveLength(0)
    expect(codexCalls[0].thread.mcpServers).toEqual([screenSpec()])
    expect(codexCalls[0].thread.mcpServers[0].timeoutMs).toBeGreaterThanOrEqual(660_000)
    expect(codexCalls[0].env).toMatchObject({ ZUMIBOT_SCREEN_CAPABILITY: 'screen-cap-1', ZUMIBOT_SCREEN_IPC: SCREEN_IPC })
    expect(codexCalls[0].thread.baseInstructions).toContain(SCREEN_SYSTEM)
  })
})
