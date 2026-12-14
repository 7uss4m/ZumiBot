import { randomBytes, randomUUID } from 'node:crypto'
import { isArchived } from '@zumibot/shared/archive'
import type { AuditEngine } from '@zumibot/shared/audit'
import type { IsolationLevel } from '@zumibot/shared/isolation'
import {
  capUtf8Bytes,
  hasTrustedAskChat,
  MINIAPP_ASK_ANSWER_MAX,
  MINIAPP_ASK_PROMPT_MAX,
  MINIAPP_ASK_TIMEOUT_MS,
  type MiniAppAskResult,
  type MiniAppReadFileResult,
  type MiniAppRunWorkflowResult,
  type MiniAppSendPromptResult
} from '@zumibot/shared/miniApps'
import { NO_WORKFLOW_NAMED, sameNameText } from '@zumibot/shared/runWorkflow'
import type { SendResult } from '@zumibot/shared/types'
import { redactError, redactInput, type Scrub } from '../audit/auditRedact'
import type { AuditService } from '../audit/auditService'
import type { TaskQueue } from '../chat/taskQueue'
import type { ChatStore } from '../store/chatStore'
import { PROBLEMS_TEXT, type WorkflowRunner } from '../workflows/workflowRunner'
import type { WorkflowStore } from '../workflows/workflowStore'
import { readMiniAppFile } from './miniAppFiles'
import type { MiniAppStore } from './miniAppStore'

/** The tool name recorded in the audit log for Mini-App bridge actions. */
export const MINIAPP_AUDIT_TOOL = 'MiniApp'

export interface MiniAppBridgeDeps {
  apps: Pick<MiniAppStore, 'get'>
  chats: Pick<ChatStore, 'get'>
  tasks: Pick<TaskQueue, 'submit'>
  workflows: Pick<WorkflowStore, 'list'>
  workflowRunner: Pick<WorkflowRunner, 'run' | 'problems'>
  sideAsk?: (chatId: string, prompt: string, o?: { timeoutMs?: number; agent?: string }) => Promise<{ answer: string; agent: string }>
  audit: Pick<AuditService, 'record'>
  home: string
  now?: () => number
  newId?: () => string
  engineOf?: (agent: string) => Promise<AuditEngine>
  isolationOf?: (agent: string) => IsolationLevel
  permissionMode?: string
  scrubOf?: (agent: string) => Scrub
}

/**
 * Backend bridge for Live Mini-Apps: resolves scoped `readFile` folders, submits `sendPrompt` turns,
 * starts `runWorkflow` runs, and writes `MiniApp` audit records.
 */
const ASK_CONFIRM_TTL_MS = 60_000
const ASK_CONFIRM_MAX = 64

interface AskConfirmEntry {
  appId: string | null
  chatId: string
  prompt: string
  expiresAt: number
}

// An app on a hub whose chat is a paired server's (docs/architecture/hub.md): its files and agent are there.
export const elsewhere = (peer: string): string => `This app's chat is on ${peer}: open the app there.`

export class MiniAppBridge {
  private readonly inFlightAsks = new Set<string>()
  private readonly askConfirmTokens = new Map<string, AskConfirmEntry>()
  constructor(private readonly d: MiniAppBridgeDeps) {}

  private async chatCwd(chatId: string): Promise<{ ok: true; cwd: string } | { ok: false; error: string }> {
    const chat = await this.d.chats.get(chatId)
    if (!chat) return { ok: false, error: 'Chat not found' }
    if (isArchived(chat)) return { ok: false, error: 'Chat is archived' }
    if (!chat.cwd) return { ok: false, error: 'Chat has no working folder' }
    return { ok: true, cwd: chat.cwd }
  }

  async readFile(o: { appId?: string; chatId?: string; path: string }): Promise<MiniAppReadFileResult> {
    let cwd: string | null = null
    if (o.appId) {
      const app = await this.d.apps.get(o.appId)
      if (!app) return { ok: false, error: 'Mini-app not found' }
      if (app.peer) return { ok: false, error: elsewhere(app.peer) }
      if (app.cwd) {
        cwd = app.cwd
      } else {
        const fallbackChatId = app.chatId ?? o.chatId
        if (!fallbackChatId) return { ok: false, error: 'Mini-app has no working folder' }
        const res = await this.chatCwd(fallbackChatId)
        if (!res.ok) return res
        cwd = res.cwd
      }
    } else if (o.chatId) {
      const res = await this.chatCwd(o.chatId)
      if (!res.ok) return res
      cwd = res.cwd
    }

    if (!cwd) return { ok: false, error: 'No working folder for this mini-app' }
    return readMiniAppFile(cwd, this.d.home, o.path)
  }

  async sendPrompt(o: { appId?: string; chatId: string; prompt: string; trusted: boolean }): Promise<MiniAppSendPromptResult> {
    if (o.prompt.trim() === '') throw new Error('Prompt must not be empty')
    const meta = await this.d.chats.get(o.chatId)
    if (!meta) throw new Error('Chat not found')
    if (isArchived(meta)) throw new Error('Chat is archived')
    if (meta.asked) throw new Error('This chat is read-only')

    const app = o.appId ? await this.d.apps.get(o.appId) : null
    const messageId = (this.d.newId ?? randomUUID)()

    let committed: (r: SendResult | 'duplicate') => void = () => undefined
    const settled = new Promise<SendResult | 'duplicate'>((resolve) => {
      committed = resolve
    })
    const sent = this.d.tasks.submit(o.chatId, o.prompt, [], undefined, messageId, undefined, undefined, 'user', undefined, { committed })
    await Promise.race([settled, sent])
    void sent.catch((err) => {
      console.error('miniapp sendPrompt turn failed:', err instanceof Error ? err.message : 'error')
    })

    const agent = meta.agentName || meta.group?.members[0] || 'miniapp'
    const scrub = this.d.scrubOf?.(agent) ?? new Map<string, string>()
    const { input, inputCut } = redactInput(
      MINIAPP_AUDIT_TOOL,
      {
        action: 'sendPrompt',
        appId: o.appId ?? null,
        appTitle: app?.title ?? null,
        chatId: o.chatId,
        trusted: o.trusted,
        prompt: o.prompt
      },
      scrub
    )
    await this.d.audit.record({
      ts: (this.d.now ?? Date.now)(),
      durationMs: null,
      chatId: o.chatId,
      itemId: messageId,
      turnId: null,
      agent,
      subagent: null,
      parentToolUseId: null,
      engine: await (this.d.engineOf?.(agent) ?? Promise.resolve('claude')),
      runKind: meta.workflow ? 'workflow' : meta.group ? 'room' : 'chat',
      mode: this.d.permissionMode ?? 'auto',
      isolation: this.d.isolationOf?.(agent) ?? 'off',
      tool: MINIAPP_AUDIT_TOOL,
      input,
      inputCut,
      decision: { kind: 'runByUser' },
      outcome: 'ok',
      error: null
    })

    return { chatId: o.chatId, messageId }
  }

  async runWorkflow(o: { appId?: string; workflow: string; input?: string; trusted: boolean }): Promise<MiniAppRunWorkflowResult> {
    const query = o.workflow.trim()
    if (!query) throw new Error('Workflow name or id is required')

    const all = await this.d.workflows.list()
    let workflow = all.find((w) => w.id === query)
    if (!workflow) {
      const lower = query.toLowerCase()
      const matches = all.filter((w) => w.name.trim().toLowerCase() === lower)
      if (matches.length === 0) throw new Error(NO_WORKFLOW_NAMED)
      if (matches.length > 1) throw new Error(sameNameText(matches[0]!.name.trim()))
      workflow = matches[0]!
    }

    const problems = await this.d.workflowRunner.problems(workflow)
    if (problems.length > 0) throw new Error(PROBLEMS_TEXT)

    const app = o.appId ? await this.d.apps.get(o.appId) : null
    const summary = await this.d.workflowRunner.run(workflow, 'manual', o.input !== undefined ? { input: o.input } : {})

    const { input, inputCut } = redactInput(
      MINIAPP_AUDIT_TOOL,
      {
        action: 'runWorkflow',
        appId: o.appId ?? null,
        appTitle: app?.title ?? null,
        workflowId: workflow.id,
        workflowName: workflow.name,
        runId: summary.id,
        trusted: o.trusted,
        ...(o.input !== undefined ? { input: o.input } : {})
      },
      new Map()
    )
    await this.d.audit.record({
      ts: (this.d.now ?? Date.now)(),
      durationMs: null,
      chatId: app?.chatId ?? '',
      itemId: null,
      turnId: null,
      agent: 'miniapp',
      subagent: null,
      parentToolUseId: null,
      engine: 'claude',
      runKind: 'workflow',
      mode: this.d.permissionMode ?? 'auto',
      isolation: 'off',
      tool: MINIAPP_AUDIT_TOOL,
      input,
      inputCut,
      decision: { kind: 'runByUser' },
      outcome: 'ok',
      error: null
    })

    return { runId: summary.id, workflowId: summary.workflowId }
  }

  private pruneAskTokens(now: number): void {
    for (const [k, v] of this.askConfirmTokens) {
      if (v.expiresAt <= now) this.askConfirmTokens.delete(k)
    }
    while (this.askConfirmTokens.size >= ASK_CONFIRM_MAX) {
      const oldest = this.askConfirmTokens.keys().next().value
      if (oldest === undefined) break
      this.askConfirmTokens.delete(oldest)
    }
  }

  /** Issues a short-lived, single-use confirmation token bound to one `(appId, chatId, prompt)` ask. */
  async confirmAsk(o: { appId?: string; chatId?: string; prompt: string }): Promise<{ token: string }> {
    if (o.prompt.trim() === '') throw new Error('Prompt must not be empty')
    if (o.prompt.length > MINIAPP_ASK_PROMPT_MAX) {
      throw new Error(`Prompt exceeds ${MINIAPP_ASK_PROMPT_MAX} characters`)
    }
    const app = o.appId ? await this.d.apps.get(o.appId) : null
    if (o.appId && !app) throw new Error('Mini-app not found')
    if (app?.peer) throw new Error(elsewhere(app.peer))
    const chatId = app?.chatId ?? o.chatId ?? null
    if (!chatId) throw new Error('Source chat not found')
    const now = (this.d.now ?? Date.now)()
    this.pruneAskTokens(now)
    const token = randomBytes(24).toString('hex')
    this.askConfirmTokens.set(token, {
      appId: o.appId ?? null,
      chatId,
      prompt: o.prompt,
      expiresAt: now + ASK_CONFIRM_TTL_MS
    })
    return { token }
  }

  private consumeAskToken(token: string | undefined, appId: string | null, chatId: string, prompt: string, now: number): boolean {
    if (!token) return false
    const entry = this.askConfirmTokens.get(token)
    if (!entry) return false
    if (entry.expiresAt <= now) {
      this.askConfirmTokens.delete(token)
      return false
    }
    if (entry.appId !== appId || entry.chatId !== chatId || entry.prompt !== prompt) return false
    this.askConfirmTokens.delete(token)
    return true
  }

  async ask(o: { appId?: string; chatId?: string; prompt: string; trusted: boolean; confirmToken?: string }): Promise<MiniAppAskResult> {
    if (o.prompt.trim() === '') throw new Error('Prompt must not be empty')
    if (o.prompt.length > MINIAPP_ASK_PROMPT_MAX) {
      throw new Error(`Prompt exceeds ${MINIAPP_ASK_PROMPT_MAX} characters`)
    }
    const app = o.appId ? await this.d.apps.get(o.appId) : null
    if (o.appId && !app) throw new Error('Mini-app not found')
    if (app?.peer) throw new Error(elsewhere(app.peer))

    const chatId = app?.chatId ?? o.chatId ?? null
    const now = (this.d.now ?? Date.now)()
    // Never trust a client-supplied `trusted` boolean alone: verify server-side trust or a one-time confirm token.
    const serverTrusted = app !== null && chatId !== null && hasTrustedAskChat(app.trust, chatId)
    const auditAsk = async (outcome: 'ok' | 'error', errText: string | null, agent: string): Promise<void> => {
      const scrub = this.d.scrubOf?.(agent) ?? new Map<string, string>()
      const { input, inputCut } = redactInput(
        MINIAPP_AUDIT_TOOL,
        {
          action: 'ask',
          appId: o.appId ?? null,
          appTitle: app?.title ?? null,
          chatId: chatId ?? '',
          trusted: serverTrusted,
          prompt: o.prompt
        },
        scrub
      )
      await this.d.audit.record({
        ts: (this.d.now ?? Date.now)(),
        durationMs: null,
        chatId: chatId ?? '',
        itemId: null,
        turnId: null,
        agent,
        subagent: null,
        parentToolUseId: null,
        engine: await (this.d.engineOf?.(agent) ?? Promise.resolve('claude')),
        runKind: 'side',
        mode: 'side',
        isolation: this.d.isolationOf?.(agent) ?? 'off',
        tool: MINIAPP_AUDIT_TOOL,
        input,
        inputCut,
        decision: { kind: 'runByUser' },
        outcome,
        error: errText === null ? null : redactError(MINIAPP_AUDIT_TOOL, errText, scrub)
      })
    }

    if (!chatId) {
      await auditAsk('error', 'Source chat not found', 'miniapp')
      throw new Error('Source chat not found')
    }
    if (!serverTrusted && !this.consumeAskToken(o.confirmToken, o.appId ?? null, chatId, o.prompt, now)) {
      await auditAsk('error', 'User confirmation is required for zumi.ask', app?.createdBy?.agent ?? 'miniapp')
      throw new Error('User confirmation is required for zumi.ask')
    }

    const meta = await this.d.chats.get(chatId)
    if (!meta) {
      await auditAsk('error', 'Source chat not found', 'miniapp')
      throw new Error('Source chat not found')
    }
    const preferredAgent = app?.createdBy?.agent
    const fallbackAgent = meta.group
      ? (preferredAgent && meta.group.members.includes(preferredAgent) ? preferredAgent : meta.group.members[0]) || 'miniapp'
      : meta.agentName || 'miniapp'
    if (isArchived(meta)) {
      await auditAsk('error', 'Source chat is archived', fallbackAgent)
      throw new Error('Source chat is archived')
    }
    if (!this.d.sideAsk) {
      await auditAsk('error', 'Side questions are not available', fallbackAgent)
      throw new Error('Side questions are not available')
    }

    const flightKey = o.appId ?? `inline:${chatId}`
    if (this.inFlightAsks.has(flightKey)) {
      await auditAsk('error', 'An ask is already in flight for this mini-app', fallbackAgent)
      throw new Error('An ask is already in flight for this mini-app')
    }
    this.inFlightAsks.add(flightKey)
    try {
      const { answer: rawAnswer, agent } = await this.d.sideAsk(chatId, o.prompt, {
        timeoutMs: MINIAPP_ASK_TIMEOUT_MS,
        ...(preferredAgent ? { agent: preferredAgent } : {})
      })
      const answer = capUtf8Bytes(rawAnswer, MINIAPP_ASK_ANSWER_MAX)
      await auditAsk('ok', null, agent)
      return { answer }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      await auditAsk('error', msg, fallbackAgent).catch(() => undefined)
      throw err
    } finally {
      this.inFlightAsks.delete(flightKey)
    }
  }
}
