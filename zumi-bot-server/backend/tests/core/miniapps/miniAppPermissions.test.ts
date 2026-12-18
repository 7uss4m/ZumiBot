import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import {
  MINIAPP_GET_TOOL,
  MINIAPP_LIST_TOOL,
  MINIAPP_PROBE_REFUSAL,
  MINIAPP_SERVER,
  MINIAPP_SET_DATA_TOOL,
  MINIAPP_UPDATE_TOOL
} from '@zumibot/shared/miniApps'
import type { AuditRecord } from '@zumibot/shared/audit'
import type { ChatItem, ChatPush } from '@zumibot/shared/types'
import { AuditTap } from '../../../src/core/audit/auditTap'
import { ApprovalStore } from '../../../src/core/store/approvalStore'
import { AttachmentStore } from '../../../src/core/attachments/attachmentStore'
import { ChatStore } from '../../../src/core/store/chatStore'
import { ChatService } from '../../../src/core/chat/chatService'
import type { RunHandle, RunOptions } from '../../../src/core/chat/claudeRunner'
import type { BridgeApprove, BridgeApprovalVerdict } from '../../../src/core/ipc/bridgeApproval'
import { NO_MCP } from '../../../src/core/ipc/mcpSpec'
import { MINIAPP_ASK_SETTINGS } from '../../../src/core/miniapps/miniAppTools'

let dir: string
let store: ChatStore
let approvals: ApprovalStore

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-miniapp-perm-'))
  store = new ChatStore(dir)
  approvals = new ApprovalStore(dir)
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
})

interface FakeRunController {
  emit: RunOptions['onEvent']
  sent: object[]
  finish: () => void
}

function makeChatService(ownedByChatAgent: Record<string, string[]>, auditRecords?: Omit<AuditRecord, 'prev'>[]) {
  const runs: FakeRunController[] = []
  const pushes: ChatPush[] = []
  const pendingWrites: Promise<unknown>[] = []
  let seq = 0
  const files = new AttachmentStore(join(dir, 'attachments'), () => 'a1')
  const service = new ChatService({
    store,
    files,
    agentRules: {
      has: (agent, key) => approvals.has(agent, key),
      add: (agent, rule) => {
        pendingWrites.push(approvals.add(agent, rule))
      },
      cli: (agent) => approvals.cliRules(agent),
      addCli: async () => {}
    },
    ...(auditRecords
      ? {
          audit: {
            tap: (run, deps) =>
              new AuditTap(run, {
                now: () => 5000,
                newId: () => `aud-${++seq}`,
                machine: 'test',
                agent: deps.agent,
                scrub: deps.scrub,
                write: (rec) => auditRecords.push(rec)
              })
          }
        }
      : {}),
    locate: async () => '/fake/claude',
    newId: () => `id-${++seq}`,
    now: () => 1000 + seq,
    houseStyle: async () => false,
    disallowedToolsFor: () => [],
    run: (o): RunHandle => {
      const sent: object[] = []
      let resolveDone!: () => void
      const done = new Promise<void>((r) => {
        resolveDone = r
      })
      runs.push({ emit: o.onEvent, sent, finish: resolveDone })
      return {
        send: (msg: object) => {
          sent.push(msg)
          return true
        },
        steer: () => true,
        stop: () => resolveDone(),
        done: done.then(() => ({
          exitCode: 0,
          signal: null,
          stderr: '',
          spawnError: null,
          result: {
            kind: 'result',
            subtype: 'success',
            isError: false,
            numTurns: 1,
            sessionId: 's1',
            denials: [],
            windows: {},
            uuid: null,
            cost: null
          },
          stopped: false
        }))
      }
    },
    push: (p) => pushes.push(p),
    permissionMode: 'auto',
    miniAppTurns: {
      create: () => ({
        args: ['--mcp-config', JSON.stringify({ mcpServers: { [MINIAPP_SERVER]: {} } }), '--settings', MINIAPP_ASK_SETTINGS],
        mcp: NO_MCP,
        env: { ZUMIBOT_MINIAPPS_CAPABILITY: 'cap', ZUMIBOT_MINIAPPS_IPC: '/tmp/m.sock' },
        dispose: () => {}
      }),
      ownedAppIds: async (chatId: string, agent: string) => new Set(ownedByChatAgent[`${chatId}:${agent}`] ?? [])
    }
  })
  const waitRun = (index: number) =>
    vi.waitFor(() => {
      const r = runs[index]
      expect(r).toBeDefined()
      return r!
    })
  return { service, runs, waitRun, pushes, flushWrites: () => Promise.all(pendingWrites) }
}

const pendingIds = async (chatId: string) =>
  (await store.loadItems(chatId))
    .filter((i): i is Extract<ChatItem, { type: 'approval' }> => i.type === 'approval' && i.status === 'pending')
    .map((i) => i.id)

describe('ChatService zumibot_miniapps permissions', () => {
  it('auto-allows list/get and owner set_data, asks for non-owner set_data, and always asks without remembering for update', async () => {
    const aliceChat = await store.create('alice', dir, { title: 'Alice' })
    const aliceOtherChat = await store.create('alice', dir, { title: 'Alice Other' })
    const bobChat = await store.create('bob', dir, { title: 'Bob' })
    const auditRecords: Omit<AuditRecord, 'prev'>[] = []
    const { service, waitRun, flushWrites } = makeChatService({ [`${aliceChat.id}:alice`]: ['app-1'] }, auditRecords)

    // 1. Alice (owner of app-1): list, get, set_data(app-1) auto-allowed; update(app-1) always asks and never remembers.
    const aliceTurn = service.send(aliceChat.id, 'refresh')
    const aliceRun = await waitRun(0)

    aliceRun.emit({
      kind: 'permissionRequest',
      requestId: 'r-list',
      toolUseId: 't-list',
      toolName: MINIAPP_LIST_TOOL,
      input: {},
      description: null,
      reason: null
    })
    aliceRun.emit({
      kind: 'permissionRequest',
      requestId: 'r-get',
      toolUseId: 't-get',
      toolName: MINIAPP_GET_TOOL,
      input: { id: 'app-1' },
      description: null,
      reason: null
    })
    aliceRun.emit({ kind: 'toolUse', id: 't-set-own', name: MINIAPP_SET_DATA_TOOL, input: { id: 'app-1', json: { x: 1 } } })
    aliceRun.emit({
      kind: 'permissionRequest',
      requestId: 'r-set-own',
      toolUseId: 't-set-own',
      toolName: MINIAPP_SET_DATA_TOOL,
      input: { id: 'app-1', json: { x: 1 } },
      description: null,
      reason: null
    })
    aliceRun.emit({ kind: 'toolResult', toolUseId: 't-set-own', content: '{"ok":true}', isError: false })
    await vi.waitFor(() => expect(aliceRun.sent).toHaveLength(3))
    expect(await pendingIds(aliceChat.id)).toEqual([])

    // update(app-1) creates a pending card; answering allow-agent must still NOT remember it
    aliceRun.emit({ kind: 'toolUse', id: 't-upd-1', name: MINIAPP_UPDATE_TOOL, input: { id: 'app-1', code: '<div>v2</div>' } })
    aliceRun.emit({
      kind: 'permissionRequest',
      requestId: 'r-upd-1',
      toolUseId: 't-upd-1',
      toolName: MINIAPP_UPDATE_TOOL,
      input: { id: 'app-1', code: '<div>v2</div>' },
      description: null,
      reason: null
    })
    await vi.waitFor(async () => expect(await pendingIds(aliceChat.id)).toEqual(['r-upd-1']))
    service.answer(aliceChat.id, 'r-upd-1', 'allow-agent')
    aliceRun.emit({ kind: 'toolResult', toolUseId: 't-upd-1', content: '{"ok":true}', isError: false })
    await vi.waitFor(() => expect(aliceRun.sent).toHaveLength(4))

    // Second update(app-1) STILL asks with a pending card (never auto-allowed or remembered)
    aliceRun.emit({
      kind: 'permissionRequest',
      requestId: 'r-upd-2',
      toolUseId: 't-upd-2',
      toolName: MINIAPP_UPDATE_TOOL,
      input: { id: 'app-1', code: '<div>v3</div>' },
      description: null,
      reason: null
    })
    await vi.waitFor(async () => expect(await pendingIds(aliceChat.id)).toEqual(['r-upd-2']))
    service.answer(aliceChat.id, 'r-upd-2', 'allow-chat')
    await vi.waitFor(() => expect(aliceRun.sent).toHaveLength(5))
    aliceRun.finish()
    await aliceTurn

    const aliceItems = await store.loadItems(aliceChat.id)
    const approvalItems = aliceItems.filter((i): i is Extract<ChatItem, { type: 'approval' }> => i.type === 'approval')
    expect(approvalItems.map((a) => ({ id: a.id, status: a.status }))).toEqual([
      { id: 'r-upd-1', status: 'allowed-once' },
      { id: 'r-upd-2', status: 'allowed-once' }
    ])

    // AuditTap records exact real decisions: allowedByZumiBot for creator set_data, approvedByUser(once) for update
    expect(auditRecords.find((r) => r.tool === MINIAPP_SET_DATA_TOOL)?.decision).toEqual({
      kind: 'allowedByZumiBot',
      why: 'miniapps'
    })
    expect(auditRecords.find((r) => r.tool === MINIAPP_UPDATE_TOOL)?.decision).toEqual({
      kind: 'approvedByUser',
      scope: 'once'
    })

    // 2. Same agent (Alice) in ANOTHER chat -> NOT owned, gets approval card
    const otherTurn = service.send(aliceOtherChat.id, 'write from other chat')
    const otherRun = await waitRun(1)
    otherRun.emit({
      kind: 'permissionRequest',
      requestId: 'r-other-set',
      toolUseId: 't-other-set',
      toolName: MINIAPP_SET_DATA_TOOL,
      input: { id: 'app-1', json: { x: 3 } },
      description: null,
      reason: null
    })
    await vi.waitFor(async () => expect(await pendingIds(aliceOtherChat.id)).toEqual(['r-other-set']))
    service.answer(aliceOtherChat.id, 'r-other-set', 'allow-once')
    otherRun.finish()
    await otherTurn

    // 3. Bob (not owner of app-1): set_data(app-1) must show a normal approval card
    const bobTurn = service.send(bobChat.id, 'write')
    const bobRun = await waitRun(2)
    bobRun.emit({
      kind: 'permissionRequest',
      requestId: 'r-bob-set',
      toolUseId: 't-bob-set',
      toolName: MINIAPP_SET_DATA_TOOL,
      input: { id: 'app-1', json: { x: 2 } },
      description: null,
      reason: null
    })
    await vi.waitFor(async () => expect(await pendingIds(bobChat.id)).toEqual(['r-bob-set']))
    service.answer(bobChat.id, 'r-bob-set', 'allow-once')
    bobRun.finish()
    await bobTurn
    await flushWrites()
  })

  it('does not auto-allow miniapps_set_data while the chat is in Plan mode', async () => {
    const planChat = await store.create('alice', dir, { title: 'Plan Chat' })
    const { service, waitRun, flushWrites } = makeChatService({ [`${planChat.id}:alice`]: ['app-1'] })
    await service.setPermissionMode(planChat.id, 'plan')

    const turn = service.send(planChat.id, 'plan refresh')
    const run = await waitRun(0)
    run.emit({
      kind: 'permissionRequest',
      requestId: 'r-plan-set',
      toolUseId: 't-plan-set',
      toolName: MINIAPP_SET_DATA_TOOL,
      input: { id: 'app-1', json: { x: 1 } },
      description: null,
      reason: null
    })
    // Even though alice owns app-1 in planChat, Plan mode forbids auto-allowing writes
    await vi.waitFor(async () => expect(await pendingIds(planChat.id)).toEqual(['r-plan-set']))
    expect(run.sent).toHaveLength(0)
    service.answer(planChat.id, 'r-plan-set', 'deny')
    run.finish()
    await turn
    await flushWrites()
  })

  it('probePermission allows list/get and owner set_data, denies non-owner set_data, and refuses update', async () => {
    const aliceChat = await store.create('alice', '/work', { title: 'Alice' })
    const { service } = makeChatService({ alice: ['app-1'] })
    const owned = new Set(['app-1'])

    expect(service.probePermission(aliceChat.id, 'alice', MINIAPP_LIST_TOOL, {}, { prefixes: {}, off: [] }, owned)).toBe(true)
    expect(service.probePermission(aliceChat.id, 'alice', MINIAPP_GET_TOOL, { id: 'app-1' }, { prefixes: {}, off: [] }, owned)).toBe(true)
    expect(
      service.probePermission(aliceChat.id, 'alice', MINIAPP_SET_DATA_TOOL, { id: 'app-1', json: {} }, { prefixes: {}, off: [] }, owned)
    ).toBe(true)
    expect(
      service.probePermission(aliceChat.id, 'alice', MINIAPP_SET_DATA_TOOL, { id: 'app-other', json: {} }, { prefixes: {}, off: [] }, owned)
    ).toBe(false)
    expect(
      service.probePermission(aliceChat.id, 'alice', MINIAPP_UPDATE_TOOL, { id: 'app-1', code: '<p/>' }, { prefixes: {}, off: [] }, owned)
    ).toEqual({ refuse: MINIAPP_PROBE_REFUSAL })
  })

  it('gives Codex runs a Mini-App bridge with server-side approval', async () => {
    const codexChat = await store.create('codex-agent', dir, { title: 'Codex Chat' })
    const createdOwners: Array<{ gated: boolean; readOnly?: true }> = []
    let approve: BridgeApprove | undefined
    let decision: Promise<BridgeApprovalVerdict> | undefined
    let card: Extract<ChatItem, { type: 'approval' }> | undefined
    const codexServersSeen: Array<readonly { name: string; fixedEnv: Record<string, string> }[]> = []
    const files = new AttachmentStore(join(dir, 'attachments'), () => 'a1')
    let seq = 0
    const service = new ChatService({
      store,
      files,
      locate: async () => '/fake/claude',
      engineOf: async () => 'codex',
      newId: () => `c-${++seq}`,
      now: () => 2000 + seq,
      houseStyle: async () => false,
      disallowedToolsFor: () => [],
      run: () => {
        throw new Error('claude should not run')
      },
      codex: {
        locate: async () => '/fake/codex',
        definitionOf: async () => ({ body: '', model: null }),
        run: (o): RunHandle => {
          codexServersSeen.push(o.thread.mcpServers ?? [])
          decision = approve?.({
            toolName: MINIAPP_UPDATE_TOOL,
            input: { id: 'app-1', code: '<p>Updated</p>' },
            signal: new AbortController().signal
          })
          return {
            send: () => true,
            steer: () => true,
            stop: () => {},
            done: Promise.resolve(decision).then(() => ({
              exitCode: 0,
              signal: null,
              stderr: '',
              spawnError: null,
              result: {
                kind: 'result',
                subtype: 'success',
                isError: false,
                numTurns: 1,
                sessionId: 'th-1',
                denials: [],
                windows: {},
                uuid: null,
                cost: null
              },
              stopped: false
            }))
          }
        }
      },
      push: (p) => {
        if (p.kind === 'items') card = p.items.find((i): i is Extract<ChatItem, { type: 'approval' }> => i.type === 'approval')
      },
      permissionMode: 'auto',
      miniAppTurns: {
        create: (owner) => {
          approve = owner.approve
          createdOwners.push({ gated: typeof owner.approve === 'function', ...(owner.readOnly ? { readOnly: true } : {}) })
          return {
            args: [],
            mcp: {
              name: MINIAPP_SERVER,
              command: process.execPath,
              args: ['/fake/miniAppBridge.mjs'],
              passEnv: ['ZUMIBOT_MINIAPPS_CAPABILITY', 'ZUMIBOT_MINIAPPS_IPC'],
              fixedEnv: owner.readOnly ? ({ ZUMIBOT_MINIAPPS_READONLY: '1' } as Record<string, string>) : ({} as Record<string, string>),
              alwaysLoad: true
            },
            env: { ZUMIBOT_MINIAPPS_CAPABILITY: 'cap', ZUMIBOT_MINIAPPS_IPC: '/tmp/m.sock' },
            dispose: () => {}
          }
        },
        ownedAppIds: async () => new Set()
      }
    })

    const turn = service.send(codexChat.id, 'hello')
    await vi.waitFor(() => expect(card).toMatchObject({ status: 'pending', onceOnly: true, toolName: MINIAPP_UPDATE_TOOL }))
    service.answer(codexChat.id, card!.id, 'allow-once')
    await expect(decision).resolves.toEqual({ allow: true })
    await turn
    expect(createdOwners).toEqual([{ gated: true }])
    const serverCfg = codexServersSeen[0]?.find((s) => s.name === MINIAPP_SERVER)
    expect(serverCfg?.fixedEnv.ZUMIBOT_MINIAPPS_READONLY).toBeUndefined()
  })

  it('provisions miniAppTurns with server-side approval and forwards Mini-App env on agy, grok and acp runs', async () => {
    const stubDone = {
      exitCode: 0,
      signal: null,
      stderr: '',
      spawnError: null,
      result: {
        kind: 'result' as const,
        subtype: 'end_turn',
        isError: false,
        numTurns: 1,
        sessionId: 's1',
        denials: [],
        windows: {},
        uuid: null,
        cost: null
      },
      stopped: false
    }
    for (const engine of ['agy', 'grok', 'acp'] as const) {
      const createdOwners: Array<{ gated: boolean; readOnly?: true }> = []
      const seen: Array<{ env: NodeJS.ProcessEnv; mcpServers?: readonly { name: string; fixedEnv: Record<string, string> }[] }> = []
      const files = new AttachmentStore(join(dir, `attachments-${engine}`), () => 'a1')
      let seq = 0
      const runStub = (o: {
        env: NodeJS.ProcessEnv
        mcpServers?: readonly { name: string; fixedEnv: Record<string, string> }[]
      }): RunHandle => {
        seen.push({ env: o.env, mcpServers: o.mcpServers })
        return { send: () => true, stop: () => {}, done: Promise.resolve(stubDone) }
      }
      const chat = await store.create(`${engine}-agent`, dir)
      const service = new ChatService({
        store,
        files,
        locate: async () => '/fake/claude',
        engineOf: async () => engine,
        newId: () => `c-${engine}-${++seq}`,
        now: () => 2000 + seq,
        houseStyle: async () => false,
        disallowedToolsFor: () => [],
        run: () => {
          throw new Error('claude should not run')
        },
        ...(engine === 'agy'
          ? { agy: { locate: async () => '/fake/agy', definitionOf: async () => ({ body: '', model: null }), run: runStub } }
          : engine === 'grok'
            ? { grok: { locate: async () => '/fake/grok', definitionOf: async () => ({ body: '', model: null }), run: runStub } }
            : {
                acp: {
                  locate: async () => '/fake/acp',
                  definitionOf: async () => ({
                    provider: 'acp' as const,
                    body: '',
                    launch: { command: '/fake/acp', args: [], authEnv: [] }
                  }),
                  trust: () => 'ok' as const,
                  run: runStub
                }
              }),
        push: () => {},
        permissionMode: 'auto',
        miniAppTurns: {
          create: (owner) => {
            createdOwners.push({ gated: typeof owner.approve === 'function', ...(owner.readOnly ? { readOnly: true } : {}) })
            return {
              args: [],
              mcp: {
                name: MINIAPP_SERVER,
                command: process.execPath,
                args: ['/fake/miniAppBridge.mjs'],
                passEnv: ['ZUMIBOT_MINIAPPS_CAPABILITY', 'ZUMIBOT_MINIAPPS_IPC'],
                fixedEnv: owner.readOnly ? ({ ZUMIBOT_MINIAPPS_READONLY: '1' } as Record<string, string>) : ({} as Record<string, string>),
                alwaysLoad: true
              },
              env: { ZUMIBOT_MINIAPPS_CAPABILITY: 'cap', ZUMIBOT_MINIAPPS_IPC: '/tmp/m.sock' },
              dispose: () => {}
            }
          },
          ownedAppIds: async () => new Set()
        }
      })
      await service.send(chat.id, 'hello')
      expect(createdOwners, engine).toEqual([{ gated: true }])
      expect(seen[0]?.mcpServers?.find((s) => s.name === MINIAPP_SERVER)?.fixedEnv.ZUMIBOT_MINIAPPS_READONLY, engine).toBeUndefined()
      // Even when miniAppTurns is the only bridge wired, envOf still forwards its env vars.
      expect(seen[0]?.env.ZUMIBOT_MINIAPPS_CAPABILITY, engine).toBe('cap')
      expect(seen[0]?.env.ZUMIBOT_MINIAPPS_IPC, engine).toBe('/tmp/m.sock')
    }
  })
})
