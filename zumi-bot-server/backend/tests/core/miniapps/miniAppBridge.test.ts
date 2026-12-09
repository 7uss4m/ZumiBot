import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { MINIAPP_ASK_ANSWER_MAX, MINIAPP_ASK_PROMPT_MAX, MINIAPP_ASK_TIMEOUT_MS } from '@zumibot/shared/miniApps'
import type { ChatMeta } from '@zumibot/shared/types'
import type { Workflow, WorkflowRunSummary } from '@zumibot/shared/workflows'
import type { AuditService } from '../../../src/core/audit/auditService'
import { MINIAPP_AUDIT_TOOL, MiniAppBridge } from '../../../src/core/miniapps/miniAppBridge'
import { MiniAppStore } from '../../../src/core/miniapps/miniAppStore'

let dir: string
let cwdDir: string
let homeDir: string
let seq: number

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-miniapp-bridge-'))
  cwdDir = join(dir, 'project')
  homeDir = join(dir, 'home')
  await fs.mkdir(cwdDir, { recursive: true })
  await fs.mkdir(homeDir, { recursive: true })
  seq = 0
})

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

function makeChat(overrides: Partial<ChatMeta> = {}): ChatMeta {
  return {
    id: 'chat-1',
    agentName: 'helper',
    sessionId: null,
    cwd: cwdDir,
    title: 'Test Chat',
    createdAt: 1000,
    updatedAt: 1000,
    inFlight: false,
    ...overrides
  }
}

function makeWorkflow(overrides: Partial<Workflow> = {}): Workflow {
  return {
    id: 'wf-1',
    name: 'Daily Triage',
    enabled: false,
    timeZone: 'UTC',
    trigger: { kind: 'manual' },
    steps: [{ id: 'trig', kind: 'trigger', name: 'Start', handle: 'Start', x: 0, y: 0 }],
    edges: [],
    nextRunAt: null,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides
  }
}

function setup(opts?: {
  chats?: Record<string, ChatMeta>
  workflows?: Workflow[]
  sideAsk?: (chatId: string, prompt: string, o?: { timeoutMs?: number }) => Promise<{ answer: string; agent: string }>
}) {
  const store = new MiniAppStore(
    dir,
    () => 5000,
    () => `app-${++seq}`
  )
  const chatsMap = new Map<string, ChatMeta>(Object.entries(opts?.chats ?? { 'chat-1': makeChat() }))
  const workflowsList = opts?.workflows ?? [makeWorkflow()]

  const submit = vi.fn(
    async (
      _chatId: string,
      _text: string,
      _staged: string[],
      _replyTo?: string,
      _messageId?: string,
      _command?: unknown,
      _todo?: true,
      _from?: string,
      _workflowSent?: unknown,
      submitOpts?: { committed?: (r: 'sent' | 'queued' | 'steered' | 'duplicate') => void }
    ) => {
      submitOpts?.committed?.('sent')
      return 'sent' as const
    }
  )
  const problems = vi.fn(async () => [] as { stepId: string; text: string }[])
  const run = vi.fn(async (w: Workflow): Promise<WorkflowRunSummary> => {
    return {
      id: 'run-1',
      workflowId: w.id,
      via: 'manual',
      status: 'running',
      late: false,
      startedAt: 5000,
      waiting: [],
      failed: []
    }
  })
  const record = vi.fn<AuditService['record']>(async () => undefined)
  const sideAsk = vi.fn(opts?.sideAsk ?? (async (_chatId: string, _prompt: string) => ({ answer: '42', agent: 'helper' })))

  const bridge = new MiniAppBridge({
    apps: store,
    chats: { get: async (id) => chatsMap.get(id) ?? null },
    tasks: { submit },
    workflows: { list: async () => workflowsList },
    workflowRunner: { run, problems },
    sideAsk,
    audit: { record },
    home: homeDir,
    now: () => 5000,
    newId: () => `msg-${++seq}`,
    engineOf: async () => 'claude',
    isolationOf: () => 'off',
    permissionMode: 'auto',
    scrubOf: () => new Map([['secret-api-token-123', 'VAULT_KEY']])
  })

  return { store, bridge, submit, run, problems, record, chatsMap, sideAsk }
}

describe('MiniAppBridge', () => {
  describe('readFile', () => {
    it('resolves cwd from pinned app (appId)', async () => {
      await fs.writeFile(join(cwdDir, 'data.csv'), 'a,b\n1,2\n')
      await fs.writeFile(join(cwdDir, '.env'), 'SECRET=1\n')
      const { store, bridge } = setup()
      const app = await store.pin({ title: 'CSV', format: 'html', code: '<div/>', cwd: cwdDir })

      expect(await bridge.readFile({ appId: app.id, path: 'data.csv' })).toEqual({
        ok: true,
        content: 'a,b\n1,2\n',
        size: 8,
        name: 'data.csv'
      })
      expect(await bridge.readFile({ appId: app.id, path: '.env' })).toEqual({
        ok: false,
        error: expect.stringMatching(/secret/i)
      })
    })

    it('resolves cwd from originating chat (chatId) and rejects archived/missing chats with no cwd', async () => {
      await fs.writeFile(join(cwdDir, 'notes.txt'), 'hello')
      const { bridge } = setup({
        chats: {
          'chat-ok': makeChat({ id: 'chat-ok', cwd: cwdDir }),
          'chat-archived': makeChat({ id: 'chat-archived', cwd: cwdDir, archivedAt: 2000 }),
          'chat-nocwd': makeChat({ id: 'chat-nocwd', cwd: '' })
        }
      })

      expect(await bridge.readFile({ chatId: 'chat-ok', path: 'notes.txt' })).toEqual({
        ok: true,
        content: 'hello',
        size: 5,
        name: 'notes.txt'
      })
      expect(await bridge.readFile({ chatId: 'chat-archived', path: 'notes.txt' })).toEqual({
        ok: false,
        error: expect.stringMatching(/archived/i)
      })
      expect(await bridge.readFile({ chatId: 'missing', path: 'notes.txt' })).toEqual({
        ok: false,
        error: expect.stringMatching(/not found/i)
      })
      expect(await bridge.readFile({ chatId: 'chat-nocwd', path: 'notes.txt' })).toEqual({
        ok: false,
        error: expect.stringMatching(/folder/i)
      })
      expect(await bridge.readFile({ appId: 'missing-app', path: 'notes.txt' })).toEqual({
        ok: false,
        error: expect.stringMatching(/not found/i)
      })
    })
  })

  describe('sendPrompt', () => {
    it('submits via TaskQueue.submit with user, returns { chatId, messageId }, and records audit entry', async () => {
      const { store, bridge, submit, record } = setup()
      const app = await store.pin({ title: 'Triage Form', format: 'html', code: '<div/>', chatId: 'chat-1', cwd: cwdDir })

      // Simulate a long-running turn that does not settle immediately after commit.
      submit.mockImplementationOnce(
        async (_chatId, _text, _staged, _replyTo, _messageId, _command, _todo, _from, _workflowSent, submitOpts) => {
          submitOpts?.committed?.('sent')
          return new Promise<'sent'>(() => undefined)
        }
      )

      const res = await bridge.sendPrompt({
        appId: app.id,
        chatId: 'chat-1',
        prompt: 'Analyze secret-api-token-123 logs',
        trusted: false
      })

      expect(res).toEqual({ chatId: 'chat-1', messageId: 'msg-2' })
      expect(submit).toHaveBeenCalledWith(
        'chat-1',
        'Analyze secret-api-token-123 logs',
        [],
        undefined,
        'msg-2',
        undefined,
        undefined,
        'user',
        undefined,
        expect.objectContaining({ committed: expect.any(Function) })
      )
      expect(record).toHaveBeenCalledOnce()
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          ts: 5000,
          chatId: 'chat-1',
          itemId: 'msg-2',
          agent: 'helper',
          tool: MINIAPP_AUDIT_TOOL,
          decision: { kind: 'runByUser' },
          outcome: 'ok',
          error: null,
          input: expect.objectContaining({
            action: 'sendPrompt',
            appId: app.id,
            appTitle: 'Triage Form',
            chatId: 'chat-1',
            trusted: false
          })
        })
      )
      const recordedInput = record.mock.calls[0]![0]!.input as { prompt: string }
      expect(recordedInput.prompt).not.toContain('secret-api-token-123')
    })

    it('rejects missing, archived, or read-only chats and empty prompts', async () => {
      const { bridge, submit, record } = setup({
        chats: {
          archived: makeChat({ id: 'archived', archivedAt: 2000 }),
          readonly: makeChat({ id: 'readonly', asked: { by: 'a', from: 'p', fromTitle: 'Parent', chain: ['a'] } })
        }
      })

      await expect(bridge.sendPrompt({ chatId: 'missing', prompt: 'hi', trusted: false })).rejects.toThrow(/not found/i)
      await expect(bridge.sendPrompt({ chatId: 'archived', prompt: 'hi', trusted: false })).rejects.toThrow(/archived/i)
      await expect(bridge.sendPrompt({ chatId: 'readonly', prompt: 'hi', trusted: false })).rejects.toThrow(/read-only/i)
      await expect(bridge.sendPrompt({ chatId: 'archived', prompt: '   ', trusted: false })).rejects.toThrow(/empty/i)
      expect(submit).not.toHaveBeenCalled()
      expect(record).not.toHaveBeenCalled()
    })
  })

  describe('runWorkflow', () => {
    it('resolves workflow by ID or exact case-insensitive name, runs it, returns { runId, workflowId }, and records audit', async () => {
      const wf1 = makeWorkflow({ id: 'wf-1', name: 'Daily Triage' })
      const wf2 = makeWorkflow({ id: 'wf-2', name: 'Nightly Build' })
      const { store, bridge, run, record } = setup({ workflows: [wf1, wf2] })
      const app = await store.pin({ title: 'Launcher', format: 'html', code: '<div/>', chatId: 'chat-1', cwd: cwdDir })

      const byId = await bridge.runWorkflow({ appId: app.id, workflow: 'wf-1', input: 'go', trusted: true })
      expect(byId).toEqual({ runId: 'run-1', workflowId: 'wf-1' })
      expect(run).toHaveBeenCalledWith(wf1, 'manual', { input: 'go' })

      const byName = await bridge.runWorkflow({ workflow: '  nightly build ', trusted: false })
      expect(byName).toEqual({ runId: 'run-1', workflowId: 'wf-2' })
      expect(run).toHaveBeenCalledWith(wf2, 'manual', {})

      expect(record).toHaveBeenCalledTimes(2)
      expect(record).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          tool: MINIAPP_AUDIT_TOOL,
          decision: { kind: 'runByUser' },
          runKind: 'workflow',
          outcome: 'ok',
          input: expect.objectContaining({
            action: 'runWorkflow',
            appId: app.id,
            appTitle: 'Launcher',
            workflowId: 'wf-1',
            workflowName: 'Daily Triage',
            runId: 'run-1',
            trusted: true,
            input: 'go'
          })
        })
      )
    })

    it('rejects unknown names, ambiguous names, and workflows with problems', async () => {
      const wfA = makeWorkflow({ id: 'wf-a', name: 'Deploy' })
      const wfB = makeWorkflow({ id: 'wf-b', name: 'deploy' })
      const wfBroken = makeWorkflow({ id: 'wf-broken', name: 'Broken' })
      const { bridge, run, problems, record } = setup({ workflows: [wfA, wfB, wfBroken] })

      await expect(bridge.runWorkflow({ workflow: 'does-not-exist', trusted: false })).rejects.toThrow()
      await expect(bridge.runWorkflow({ workflow: 'Deploy', trusted: false })).rejects.toThrow(/several|ambiguous/i)

      problems.mockResolvedValueOnce([{ stepId: 'trig', text: 'Missing agent' }])
      await expect(bridge.runWorkflow({ workflow: 'wf-broken', trusted: false })).rejects.toThrow(/fix the problems|problem/i)

      expect(run).not.toHaveBeenCalled()
      expect(record).not.toHaveBeenCalled()
    })
  })

  describe('ask', () => {
    it('runs a side question on the source chat with 3-min timeout, caps answer at 64 KiB, verifies trust server-side, and records audit', async () => {
      const { store, bridge, sideAsk, record } = setup()
      const app = await store.pin({ title: 'Analyst', format: 'html', code: '<div/>', chatId: 'chat-1', cwd: cwdDir })

      // Without server-side trust or confirmToken, even trusted: true is rejected
      await expect(bridge.ask({ appId: app.id, prompt: 'Spoofed', trusted: true })).rejects.toThrow(/confirmation/i)

      // With server-side trust.askChatIds granted -> executes directly without confirmToken
      await store.update(app.id, { trust: { askChatIds: ['chat-1'] } })
      const res = await bridge.ask({
        appId: app.id,
        prompt: 'Explain secret-api-token-123 metric',
        trusted: false
      })
      expect(res).toEqual({ answer: '42' })
      expect(sideAsk).toHaveBeenCalledWith('chat-1', 'Explain secret-api-token-123 metric', { timeoutMs: MINIAPP_ASK_TIMEOUT_MS })
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          tool: MINIAPP_AUDIT_TOOL,
          chatId: 'chat-1',
          agent: 'helper',
          decision: { kind: 'runByUser' },
          outcome: 'ok',
          input: expect.objectContaining({
            action: 'ask',
            appId: app.id,
            appTitle: 'Analyst',
            chatId: 'chat-1',
            trusted: true
          })
        })
      )
      expect((record.mock.calls.at(-1)![0]!.input as { prompt: string }).prompt).not.toContain('secret-api-token-123')

      // Answer capped at 64 KiB UTF-8
      sideAsk.mockResolvedValueOnce({ answer: '€'.repeat(MINIAPP_ASK_ANSWER_MAX), agent: 'helper' })
      const capped = await bridge.ask({ appId: app.id, prompt: 'Long answer', trusted: false })
      expect(Buffer.byteLength(capped.answer, 'utf8')).toBeLessThanOrEqual(MINIAPP_ASK_ANSWER_MAX)

      // Unpinned or untrusted ask works once with a server-issued confirmToken, rejects reuse or mismatch
      const { token } = await bridge.confirmAsk({ chatId: 'chat-1', prompt: 'One-time ask' })
      await expect(bridge.ask({ chatId: 'chat-1', prompt: 'Different prompt', trusted: false, confirmToken: token })).rejects.toThrow(
        /confirmation/i
      )
      const confirmed = await bridge.ask({ chatId: 'chat-1', prompt: 'One-time ask', trusted: false, confirmToken: token })
      expect(confirmed).toEqual({ answer: '42' })
      // Single-use: reusing the token fails
      await expect(bridge.ask({ chatId: 'chat-1', prompt: 'One-time ask', trusted: false, confirmToken: token })).rejects.toThrow(
        /confirmation/i
      )
    })

    it('enforces prompt cap (4000 chars), one ask in flight per app, and audits failed asks (timeout, stop, run error, source gone)', async () => {
      let releaseAsk!: (v: { answer: string; agent: string }) => void
      const { store, bridge, sideAsk, chatsMap, record } = setup({
        sideAsk: () =>
          new Promise((resolve) => {
            releaseAsk = resolve
          })
      })
      const app1 = await store.pin({ title: 'App 1', format: 'html', code: '<div/>', chatId: 'chat-1' })
      const app2 = await store.pin({ title: 'App 2', format: 'html', code: '<div/>', chatId: 'chat-1' })
      await store.update(app1.id, { trust: { askChatIds: ['chat-1'] } })
      await store.update(app2.id, { trust: { askChatIds: ['chat-1'] } })

      await expect(bridge.ask({ appId: app1.id, prompt: '   ', trusted: false })).rejects.toThrow(/empty/i)
      await expect(bridge.ask({ appId: app1.id, prompt: 'a'.repeat(MINIAPP_ASK_PROMPT_MAX + 1), trusted: false })).rejects.toThrow(
        /4000|4 000|characters/i
      )

      const first = bridge.ask({ appId: app1.id, prompt: 'First?', trusted: true })
      await expect(bridge.ask({ appId: app1.id, prompt: 'Second?', trusted: true })).rejects.toThrow(/in flight/i)

      // Different app can run concurrently
      sideAsk.mockResolvedValueOnce({ answer: 'ok2', agent: 'helper' })
      const other = bridge.ask({ appId: app2.id, prompt: 'Other?', trusted: true })
      expect(await other).toEqual({ answer: 'ok2' })

      releaseAsk({ answer: 'done1', agent: 'helper' })
      expect(await first).toEqual({ answer: 'done1' })
      record.mockClear()

      // Failed asks: timeout, stop, run error (redacted), and source chat gone are all audited with outcome: 'error'
      sideAsk.mockRejectedValueOnce(new Error('Side question timed out'))
      await expect(bridge.ask({ appId: app1.id, prompt: 'Timeout?', trusted: true })).rejects.toThrow(/timed out/i)

      sideAsk.mockRejectedValueOnce(new Error('Side question stopped'))
      await expect(bridge.ask({ appId: app1.id, prompt: 'Stop?', trusted: true })).rejects.toThrow(/stopped/i)

      sideAsk.mockRejectedValueOnce(new Error('CLI failed with secret-api-token-123'))
      await expect(bridge.ask({ appId: app1.id, prompt: 'Err?', trusted: true })).rejects.toThrow(/CLI failed/i)

      chatsMap.delete('chat-1')
      await expect(bridge.ask({ appId: app1.id, prompt: 'After delete?', trusted: true })).rejects.toThrow(/source chat/i)

      expect(record).toHaveBeenCalledTimes(4)
      expect(record.mock.calls.map((c) => ({ outcome: c[0]!.outcome, error: c[0]!.error }))).toEqual([
        { outcome: 'error', error: 'Side question timed out' },
        { outcome: 'error', error: 'Side question stopped' },
        { outcome: 'error', error: expect.not.stringContaining('secret-api-token-123') },
        { outcome: 'error', error: 'Source chat not found' }
      ])
    })

    it('passes app.createdBy.agent to sideAsk for room apps and uses it as fallback audit agent when still a room member', async () => {
      const { store, bridge, sideAsk, chatsMap, record } = setup()
      chatsMap.set('room-1', {
        id: 'room-1',
        agentName: '',
        sessionId: null,
        cwd: cwdDir,
        title: 'Team Room',
        createdAt: 1000,
        updatedAt: 1000,
        inFlight: false,
        group: { members: ['alice', 'bob'], sessions: {}, seen: {}, role: '', active: [], queue: [] }
      })
      const roomApp = await store.pin({
        title: 'Room Board',
        format: 'html',
        code: '<div/>',
        chatId: 'room-1',
        createdBy: { chatId: 'room-1', agent: 'bob' }
      })
      await store.update(roomApp.id, { trust: { askChatIds: ['room-1'] } })
      sideAsk.mockResolvedValueOnce({ answer: 'from bob', agent: 'bob' })

      const res = await bridge.ask({ appId: roomApp.id, prompt: 'Summarize', trusted: true })
      expect(res).toEqual({ answer: 'from bob' })
      expect(sideAsk).toHaveBeenCalledWith('room-1', 'Summarize', { timeoutMs: MINIAPP_ASK_TIMEOUT_MS, agent: 'bob' })

      // On error, audit fallbackAgent should also be bob (not alice)
      record.mockClear()
      sideAsk.mockRejectedValueOnce(new Error('boom'))
      await expect(bridge.ask({ appId: roomApp.id, prompt: 'Fail', trusted: true })).rejects.toThrow('boom')
      expect(record).toHaveBeenCalledWith(expect.objectContaining({ agent: 'bob', outcome: 'error', error: 'boom' }))
    })

    it('audits confirmation-required and already-in-flight ask refusals with outcome error', async () => {
      let releaseAsk!: (v: { answer: string; agent: string }) => void
      const { store, bridge, record } = setup({
        sideAsk: () =>
          new Promise((resolve) => {
            releaseAsk = resolve
          })
      })
      const app = await store.pin({
        title: 'Guarded App',
        format: 'html',
        code: '<div/>',
        chatId: 'chat-1',
        createdBy: { chatId: 'chat-1', agent: 'helper' }
      })

      // Unconfirmed ask refusal is audited
      await expect(bridge.ask({ appId: app.id, prompt: 'Spoofed ask', trusted: true })).rejects.toThrow(/confirmation/i)
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          tool: MINIAPP_AUDIT_TOOL,
          chatId: 'chat-1',
          agent: 'helper',
          outcome: 'error',
          error: 'User confirmation is required for zumi.ask'
        })
      )

      // Already-in-flight refusal is audited
      record.mockClear()
      await store.update(app.id, { trust: { askChatIds: ['chat-1'] } })
      const first = bridge.ask({ appId: app.id, prompt: 'First?', trusted: true })
      await expect(bridge.ask({ appId: app.id, prompt: 'Second?', trusted: true })).rejects.toThrow(/in flight/i)
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          tool: MINIAPP_AUDIT_TOOL,
          chatId: 'chat-1',
          agent: 'helper',
          outcome: 'error',
          error: 'An ask is already in flight for this mini-app'
        })
      )

      releaseAsk({ answer: 'done', agent: 'helper' })
      await first
    })
  })
})
